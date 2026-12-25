import { joinRoom } from 'trystero';
const $ = id => document.getElementById(id);
let bitrate = 16000;
const setRemote = RTCPeerConnection.prototype.setRemoteDescription;
RTCPeerConnection.prototype.setRemoteDescription = function (d) {
  return setRemote.call(this, d?.sdp ? { type: d.type, sdp: slim(d.sdp) } : d);
};

// Ask the sender for mono Opus, silence suppression, loss repair and fewer, larger packets.
function slim(sdp) {
  const pt = sdp.match(/a=rtpmap:(\d+) opus/i)?.[1];
  if (!pt) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${pt} (.*)`),
    `a=fmtp:${pt} $1;maxaveragebitrate=${bitrate};usedtx=1;stereo=0;useinbandfec=1\r\na=ptime:40`);
}

// Online accounts through Firebase Authentication. No password is stored on this PC.
let creating = false;
const say = t => $('status').textContent = t;
const messages = {
  EMAIL_EXISTS: 'That email already has an account. Sign in instead.',
  INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.',
  TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Wait a while, then try again.'
};
async function firebase(action, body) {
  const key = window.FIREBASE_API_KEY;
  if (!key) throw new Error('Accounts are not set up yet. Add your Firebase key to config.js.');
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(key)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }).catch(() => { throw new Error('No connection. Check your internet and try again.'); });
  const data = await res.json();
  if (!res.ok) {
    const code = data.error?.message?.split(' ')[0];
    throw new Error(messages[code] || `Account service error: ${data.error?.message}`);
  }
  return data;
}
function authMode() {
  $('go').textContent = creating ? 'Create account' : 'Sign in';
  $('swap').textContent = creating ? 'I already have an account' : 'Create an account';
  $('pass2').hidden = !creating;
  $('pass2').required = creating;
  $('forgot').hidden = creating;
  say('');
}
authMode();
$('swap').onclick = () => { creating = !creating; authMode(); };
$('forgot').onclick = async () => {
  const email = $('email').value.trim();
  if (!email || !$('email').checkValidity()) return say('Type your email above, then select "Forgot password".');
  try {
    await firebase('sendOobCode', { requestType: 'PASSWORD_RESET', email });
    say('If that email has an account, a reset link is on its way. Check spam too.');
  } catch (err) { say(err.message); }
};
$('auth').onsubmit = async e => {
  e.preventDefault();
  const email = $('email').value.trim(), password = $('pass').value;
  if (creating && !(password.length >= 10 && /[a-z]/i.test(password) && /\d/.test(password))) return say('Use at least 10 characters with letters and numbers.');
  if (creating && password !== $('pass2').value) return say('The passwords do not match.');
  $('go').disabled = true;
  try {
    const d = await firebase(creating ? 'signUp' : 'signInWithPassword', { email, password, returnSecureToken: true });
    await signedIn({ uid: d.localId, email: d.email.toLowerCase(), token: d.idToken, refresh: d.refreshToken, expires: Date.now() + 3500000 });
    $('auth').reset();
  } catch (err) { say(err.message); }
  $('go').disabled = false;
};


let user, profile = {}, friends = {}, open = null, chatStream, streams = [], skew = 0;
let call = null, ringing = null, muted = false, held = false;
const fail = e => say(e.message);
const now = () => Date.now() + skew;
const pair = id => [user.uid, id].sort().join('/');

async function signedIn(u) {
  user = u;
  const info = await firebase('lookup', { idToken: u.token });
  if (!info.users[0].emailVerified) {
    await firebase('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: u.token }).catch(() => {});
    localStorage.removeItem('session');
    return say('Check your email (and spam), click the verification link, then sign in.');
  }
  localStorage.setItem('session', JSON.stringify({ email: u.email, refresh: u.refresh }));
  $('auth').hidden = true;
  say('');
  const nick = await db('GET', 'users/' + u.uid);
  if (nick) await enter(nick); else $('profile').hidden = false;
}
async function renew(saved) {
  const res = await fetch('https://securetoken.googleapis.com/v1/token?key=' + encodeURIComponent(window.FIREBASE_API_KEY), {
    method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: saved.refresh })
  });
  const d = await res.json();
  if (!res.ok) { localStorage.removeItem('session'); throw new Error('Please sign in again.'); }
  return { email: saved.email, uid: d.user_id, token: d.id_token, refresh: d.refresh_token, expires: Date.now() + 3500000 };
}

async function db(method, path, body, query = '') {
  if (!window.FIREBASE_DB_URL) throw new Error('Friends are not set up yet. Add your database URL to config.js.');
  if (Date.now() > user.expires) user = { ...user, ...await renew(user) };
  const res = await fetch(`${window.FIREBASE_DB_URL.replace(/\/$/, '')}/${path}.json?auth=${user.token}${query}`,
    { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error('Friend service refused the request. Check the database rules.');
  return res.json();
}
$('profile').onsubmit = async e => {
  e.preventDefault();
  const nick = $('nick').value.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(nick)) return say('Use 3 to 20 letters, numbers or underscores.');
  try {
    if (await db('GET', 'nicknames/' + nick)) return say('That nickname is taken.');
    await db('PATCH', '', { ['users/' + user.uid]: nick, ['nicknames/' + nick]: user.uid });
    await enter(nick);
  } catch (err) { fail(err); }
};

const isPhoto = p => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p || '');
const photos = {};
async function photoOf(id, version) {
  if (!version) return '';
  if (photos[id]?.version !== version) photos[id] = { version, data: await db('GET', 'photos/' + id) };
  return photos[id].data;
}
function paint(el, name, color, state, photo) {
  el.className = 'av ' + (state || '');
  el.textContent = (name || '?')[0].toUpperCase();
  el.style.background = /^#[0-9a-f]{6}$/i.test(color) ? color : '#7f68f0';
  if (isPhoto(photo)) { el.textContent = ''; el.style.background = `url("${photo}") center / cover`; }
}
function showMe() {
  $('myname').textContent = profile.name || user.nick;
  $('mynick').textContent = '@' + user.nick;
  paint($('myav'), profile.name || user.nick, profile.color, $('state').value, profile.photo);
}
async function beat() {
  const sent = Date.now();
  const r = await db('PUT', 'status/' + user.uid, { state: $('state').value, at: { '.sv': 'timestamp' } });
  skew = r.at - sent;
}
async function enter(nick) {
  user.nick = nick;
  say('');
  $('profile').hidden = true;
  $('app').hidden = false;
  profile = await db('GET', 'profiles/' + user.uid) || {};
  profile.photo = await photoOf(user.uid, profile.pv);
  $('state').value = localStorage.getItem('state') || 'online';
  showMe();
  await beat();
  await refresh();
  listen();
  setInterval(() => beat().then(refresh).catch(fail), 30000);
  setInterval(listen, 45 * 60000);
}
// Firebase pushes changes to us, so there is no constant polling.
async function watch(path, changed, query = '') {
  if (Date.now() > user.expires) user = { ...user, ...await renew(user) };
  const es = new EventSource(`${window.FIREBASE_DB_URL.replace(/\/$/, '')}/${path}.json?auth=${user.token}${query}`);
  const run = () => changed().catch(fail);
  es.addEventListener('put', run);
  es.addEventListener('patch', run);
  return es;
}
async function listen() {
  streams.forEach(s => s.close());
  streams = await Promise.all([watch('calls/' + user.uid, incoming), watch('requests/' + user.uid, refresh), watch('friends/' + user.uid, refresh)]);
  if (open) openChat(open);
}

async function refresh() {
  const [list, requests] = await Promise.all([db('GET', 'friends/' + user.uid), db('GET', 'requests/' + user.uid)]);
  const entries = await Promise.all(Object.entries(list || {}).map(async ([id, nick]) => {
    const [p, s] = await Promise.all([db('GET', 'profiles/' + id), db('GET', 'status/' + id)]);
    const state = s && now() - s.at < 75000 ? s.state : 'offline';
    return [id, { nick, name: p?.name || nick, about: p?.about || '', color: p?.color, photo: await photoOf(id, p?.pv), state }];
  }));
  friends = Object.fromEntries(entries);
  $('requests').replaceChildren(...Object.entries(requests || {}).map(([id, nick]) => {
    const row = document.createElement('div'), text = document.createElement('span');
    row.className = 'row';
    text.className = 'grow';
    text.textContent = nick + ' wants to be friends';
    const button = (label, action) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => action().then(refresh).catch(fail);
      return b;
    };
    row.append(text,
      button('✓', () => db('PATCH', '', { [`friends/${user.uid}/${id}`]: nick, [`friends/${id}/${user.uid}`]: user.nick, [`requests/${user.uid}/${id}`]: null })),
      button('✕', () => db('DELETE', `requests/${user.uid}/${id}`)));
    return row;
  }));
  draw();
}
function draw() {
  const q = $('search').value.toLowerCase();
  const order = { online: 0, busy: 1, offline: 2 };
  $('flist').replaceChildren(...Object.entries(friends)
    .filter(([, f]) => (f.name + f.nick).toLowerCase().includes(q))
    .sort((a, b) => order[a[1].state] - order[b[1].state])
    .map(([id, f]) => {
      const b = document.createElement('button'), av = document.createElement('span'), text = document.createElement('span'), sub = document.createElement('small');
      b.className = 'friend' + (id === open ? ' sel' : '');
      paint(av, f.name, f.color, f.state, f.photo);
      text.className = 'grow';
      text.textContent = f.name;
      sub.textContent = f.state;
      text.append(sub);
      b.append(av, text);
      b.onclick = () => openChat(id);
      return b;
    }));
  const f = friends[open];
  if (open && !f) { open = null; chatStream?.close(); $('log').replaceChildren(); }
  $('empty').hidden = !!f;
  $('head').hidden = $('chat').hidden = !f;
  if (f) { $('fname').textContent = f.name; $('fabout').textContent = f.about || '@' + f.nick; }
}
$('search').oninput = draw;
async function openChat(id) {
  open = id;
  chatStream?.close();
  $('log').replaceChildren();
  draw();
  const query = '&orderBy=%22%24key%22&limitToLast=50';
  const stream = await watch('chats/' + pair(id), async () => {
    const all = await db('GET', 'chats/' + pair(id), undefined, query);
    if (open !== id) return;
    $('log').replaceChildren(...Object.keys(all || {}).sort().map(k => {
      const d = document.createElement('div'), who = document.createElement('b');
      who.textContent = (all[k].from === user.uid ? 'You' : friends[id]?.name) + ': ';
      d.append(who, String(all[k].text));
      return d;
    }));
    $('log').scrollTop = $('log').scrollHeight;
  }, query);
  if (open === id) chatStream = stream; else stream.close();
}
$('chat').onsubmit = e => {
  e.preventDefault();
  const text = $('msg').value.trim();
  if (!text || !open) return;
  $('msg').value = '';
  db('POST', 'chats/' + pair(open), { from: user.uid, text }).catch(fail);
};
$('add').onsubmit = async e => {
  e.preventDefault();
  const nick = $('fnick').value.trim().toLowerCase();
  if (nick === user.nick || !/^[a-z0-9_]{3,20}$/.test(nick)) return say('Enter a friend’s nickname.');
  try {
    const id = await db('GET', 'nicknames/' + nick);
    if (!id) return say('No one has that nickname.');
    await db('PUT', `requests/${id}/${user.uid}`, user.nick);
    $('add').reset();
    say('Friend request sent.');
  } catch (err) { fail(err); }
};
$('remove').onclick = () => confirm('Remove this friend?') &&
  db('PATCH', '', { [`friends/${user.uid}/${open}`]: null, [`friends/${open}/${user.uid}`]: null }).then(refresh).catch(fail);
$('state').onchange = () => { localStorage.setItem('state', $('state').value); showMe(); beat().catch(fail); };

// Calls: an invite goes through Firebase, then voice flows directly.
const live = () => $('ptt').checked ? held : !muted;
function apply() {
  call?.mic.getAudioTracks().forEach(t => t.enabled = live());
  $('mute').textContent = $('ptt').checked ? (held ? 'Talking' : 'Hold Space') : muted ? 'Unmute' : 'Mute';
}
async function start(code, name) {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: {
    deviceId: $('mic').value ? { ideal: $('mic').value } : undefined, channelCount: 1,
    noiseSuppression: $('noise').checked, echoCancellation: $('echo').checked, autoGainControl: $('gain').checked } });
  bitrate = +$('quality').value;
  const room = joinRoom({ appId: 'squadline-voice-v2', password: code }, code);
  const mine = call = { room, mic, audio: new Audio() };
  muted = false;
  $('callbar').hidden = false;
  $('callinfo').textContent = 'Calling ' + name;
  apply();
  room.onPeerJoin(({ peerId }) => {
    clearTimeout(mine.timeout);
    $('callinfo').textContent = 'In call with ' + name;
    room.addStream(mic, { target: peerId });
    const limit = () => room.getPeers()[peerId]?.connection?.getSenders().forEach(s => {
      const p = s.getParameters();
      if (p.encodings?.[0]) { p.encodings[0].maxBitrate = bitrate; s.setParameters(p).catch(() => {}); }
    });
    setTimeout(limit, 2000);
  });
  room.onPeerStream(stream => {
    mine.audio.srcObject = stream;
    mine.audio.volume = +$('volume').value;
    mine.audio.setSinkId?.($('speaker').value).catch(() => {});
    mine.audio.play().catch(() => {});
  });
  room.onPeerLeave(() => hangUp('Call ended.'));
  mine.timeout = setTimeout(() => hangUp('No answer.'), 30000);
}
function hangUp(message = '') {
  if (!call) return;
  const c = call;
  call = null;
  clearTimeout(c.timeout);
  c.mic.getTracks().forEach(t => t.stop());
  c.audio.srcObject = null;
  c.room.leave();
  if (c.to) db('DELETE', 'calls/' + c.to).catch(() => {});
  $('callbar').hidden = true;
  say(message);
}
$('call').onclick = async () => {
  if (call) return say('Hang up first.');
  const id = open, f = friends[id];
  if (f.state !== 'online') return say(f.name + ' is not available.');
  const code = crypto.randomUUID();
  try {
    await db('PUT', 'calls/' + id, { from: user.uid, code, at: { '.sv': 'timestamp' } });
    await start(code, f.name);
    call.to = id;
  } catch { say('Could not start the call. They may be in another one.'); }
};
let tone;
function stopRing() { clearInterval(tone); clearTimeout(ringing?.timeout); ringing = null; $('ring').hidden = true; }
function beep() {
  const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
  g.gain.value = 0.08;
  o.connect(g).connect(ctx.destination);
  o.start();
  o.stop(ctx.currentTime + 0.3);
  o.onended = () => ctx.close();
}
async function incoming() {
  const c = await db('GET', 'calls/' + user.uid);
  stopRing();
  const f = c && friends[c.from], age = c && now() - c.at;
  if (!f || age > 30000 || call || $('state').value === 'busy') return;
  ringing = { ...c, name: f.name, timeout: setTimeout(stopRing, 30000 - age) };
  $('ring').hidden = false;
  $('caller').textContent = f.name + ' is calling';
  if ($('sound').checked) { beep(); tone = setInterval(beep, 1500); }
  if ($('notify').checked) new Notification('Squadline', { body: f.name + ' is calling', silent: true });
}
$('accept').onclick = () => {
  const r = ringing;
  stopRing();
  start(r.code, r.name).then(() => { $('callinfo').textContent = 'Connecting to ' + r.name; return db('DELETE', 'calls/' + user.uid); }).catch(fail);
};
$('decline').onclick = () => { stopRing(); db('DELETE', 'calls/' + user.uid).catch(fail); };
$('hang').onclick = () => hangUp();
$('mute').onclick = () => { if (!$('ptt').checked) { muted = !muted; apply(); } };
window.toggleMute = () => $('mute').onclick();
addEventListener('keydown', e => { if (e.code === 'Space' && $('ptt').checked && call && !/INPUT|SELECT|BUTTON/.test(e.target.tagName)) { e.preventDefault(); held = true; apply(); } });
addEventListener('keyup', e => { if (e.code === 'Space') { held = false; apply(); } });
addEventListener('blur', () => { held = false; apply(); });

// Settings and account
const saved_ids = ['mic', 'speaker', 'volume', 'quality', 'noise', 'echo', 'gain', 'ptt', 'notify', 'sound'];
let prefs = {};
try { prefs = JSON.parse(localStorage.getItem('prefs')) || {}; } catch {}
const key = id => $(id).type === 'checkbox' ? 'checked' : 'value';
async function loadSettings() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  for (const [id, kind] of [['mic', 'audioinput'], ['speaker', 'audiooutput']])
    $(id).replaceChildren(new Option('System default', ''), ...devices.filter(d => d.kind === kind && d.deviceId !== 'default')
      .map((d, i) => new Option(d.label || `Device ${i + 1}`, d.deviceId)));
  saved_ids.forEach(id => { if (prefs[id] !== undefined) $(id)[key(id)] = prefs[id]; });
}
loadSettings();
$('gear').onclick = async () => {
  await loadSettings();
  $('dname').value = profile.name || user.nick;
  $('about').value = profile.about || '';
  $('color').value = profile.color || '#7f68f0';
  $('dlg').showModal();
};
$('close').onclick = () => $('dlg').close();
$('account').onsubmit = async e => {
  e.preventDefault();
  prefs = Object.fromEntries(saved_ids.map(id => [id, $(id)[key(id)]]));
  localStorage.setItem('prefs', JSON.stringify(prefs));
  apply();
  if (call) { call.audio.volume = +$('volume').value; call.audio.setSinkId?.($('speaker').value).catch(() => {}); }
  try {
    const { photo, pv } = profile;
    profile = { ...(pv && { pv }), name: $('dname').value.trim() || user.nick, about: $('about').value.trim(), color: $('color').value };
    await db('PUT', 'profiles/' + user.uid, profile);
    profile.photo = photo;
    showMe();
    if ($('newpass').value) {
      const d = await firebase('update', { idToken: user.token, password: $('newpass').value, returnSecureToken: true });
      Object.assign(user, { token: d.idToken, refresh: d.refreshToken, expires: Date.now() + 3500000 });
      localStorage.setItem('session', JSON.stringify({ email: user.email, refresh: user.refresh }));
      $('newpass').value = '';
    }
    $('dlg').close();
    say('Saved.');
  } catch (err) { $('dlg').close(); say(err.message.includes('CREDENTIAL_TOO_OLD') ? 'Sign out and in again, then change your password.' : err.message); }
};
$('signout').onclick = async () => {
  hangUp();
  await db('PUT', 'status/' + user.uid, { state: 'offline', at: 0 }).catch(() => {});
  localStorage.removeItem('session');
  location.reload();
};
$('status').onclick = () => say('');

// Pictures and backgrounds
async function shrink(file, size, square) {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height), scale = Math.min(1, size / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = square ? size : img.width * scale;
  c.height = square ? size : img.height * scale;
  const g = c.getContext('2d');
  if (square) g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
  else g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.75);
}
$('photo').onchange = async () => {
  try {
    const data = await shrink($('photo').files[0], 128, true), pv = Date.now();
    await db('PUT', 'photos/' + user.uid, data);
    await db('PATCH', 'profiles/' + user.uid, { pv });
    Object.assign(profile, { pv, photo: data });
    showMe();
    say('Picture updated.');
  } catch { say('Could not use that picture.'); }
};
const themes = {
  default: 'radial-gradient(120% 90% at 80% 0, #3b2a86, #111024 65%)',
  midnight: 'linear-gradient(160deg, #05070f, #14213d)',
  aurora: 'linear-gradient(140deg, #07191f, #0f5c55 55%, #2b2470)',
  sunset: 'linear-gradient(150deg, #2a1033, #8a2f4f 60%, #b0633a)',
  forest: 'linear-gradient(160deg, #07130d, #1d4a2e)'
};
function background(id, el) {
  const choice = localStorage.getItem(id) || 'default', own = localStorage.getItem('img_' + id);
  el.style.background = choice === 'custom' && isPhoto(own)
    ? `linear-gradient(#0008, #0008), url("${own}") center / cover` : themes[choice] || themes.default;
  $(id).value = choice;
}
for (const [id, el] of [['bg', document.body], ['chatbg', $('log')]]) {
  $(id).replaceChildren(...[...Object.keys(themes), 'custom'].map(k => new Option(k === 'custom' ? 'My picture' : k[0].toUpperCase() + k.slice(1), k)));
  $(id).onchange = () => { localStorage.setItem(id, $(id).value); background(id, el); };
  $(id + 'file').onchange = async () => {
    try {
      localStorage.setItem('img_' + id, await shrink($(id + 'file').files[0], 1600));
      localStorage.setItem(id, 'custom');
      background(id, el);
    } catch { say('Could not use that picture.'); }
  };
  background(id, el);
}

// Firebase settings live on your website, so the installer never needs rebuilding.
async function configure() {
  let c;
  try {
    c = await (await fetch('https://freerider1782.github.io/squadline/config.json', { cache: 'no-store' })).json();
    if (c.apiKey && c.databaseURL) localStorage.setItem('config', JSON.stringify(c));
  } catch {}
  if (!c?.apiKey) try { c = JSON.parse(localStorage.getItem('config')); } catch {}
  window.FIREBASE_API_KEY = c?.apiKey;
  window.FIREBASE_DB_URL = c?.databaseURL;
}
configure().then(() => {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('session')); } catch {}
  if (saved && window.FIREBASE_API_KEY) renew(saved).then(signedIn).catch(fail);
});
