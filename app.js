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
    `a=fmtp:${pt} $1;maxaveragebitrate=${bitrate};usedtx=${bitrate < 20000 ? 1 : 0};stereo=0;useinbandfec=1\r\na=ptime:${bitrate < 20000 ? 40 : 20}`);
}

// Online accounts through Firebase Authentication. No password is stored on this PC.
let creating = false;
const toastIcons = {
  success: '<path d="M5 13l4 4L19 7"/>',
  error: '<path d="M12 7v6M12 17v.01"/>',
  message: '<path d="M4 5h16v11H9l-5 4z"/>',
  info: '<path d="M12 11v6M12 7v.01"/>'
};
const kindOf = text => /^(Saved|Picture updated|Status updated|Friend request sent|Chat deleted|Blocked|Unblocked|🔕|🔔)/.test(text) ? 'success' : 'info';
const say = (t, action, kind) => {
  if (!t) return;
  const box = $('status'), d = document.createElement('div'), icon = document.createElement('i'), text = document.createElement('span'), bar = document.createElement('u');
  kind ||= action ? 'message' : kindOf(t);
  d.className = 'toast ' + kind;
  icon.innerHTML = `<svg viewBox="0 0 24 24">${toastIcons[kind]}</svg>`;
  text.textContent = t.replace(/^(🔕|🔔|💬) /u, '');
  d.append(icon, text, bar);
  const leave = () => { d.classList.add('leaving'); setTimeout(() => d.remove(), 350); };
  // The countdown bar is the timer, so it pauses while the pointer is over the notice.
  bar.onanimationend = leave;
  d.onclick = () => { action?.(); leave(); };
  box.append(d);
  while (box.childElementCount > 4) box.firstChild.remove();
  // Re-open so notices also sit above the settings window.
  if (box.matches(':popover-open')) box.hidePopover();
  box.showPopover();
};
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
  $('authtitle').textContent = creating ? 'Create your account' : 'Welcome back';
  $('pass').autocomplete = creating ? 'new-password' : 'current-password';
  $('pass2').value = '';
  $('authnote').textContent = creating ? 'At least 10 characters, with letters and numbers.' : '';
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
  } catch (err) { say(err.message, null, 'error'); }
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
    if (creating) {
      const note = [...$('status').children].pop()?.textContent;
      creating = false;
      authMode();
      $('email').value = email;
      $('authnote').textContent = user ? note || '' : '';
    }
  } catch (err) { say(err.message, null, 'error'); }
  $('go').disabled = false;
};


let user, profile = {}, friends = {}, open = null, chatStream, streams = [], skew = 0;
let call = null, ringing = null, muted = false, held = false;
const fail = e => say(e.message, null, 'error');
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
  const r = await db('PUT', 'status/' + user.uid, { state: $('state').value, at: { '.sv': 'timestamp' }, ...($('state').value !== 'offline' && $('note').value.trim() && { note: $('note').value.trim() }), ...(game && $('showgame').checked && $('state').value !== 'offline' && game) });
  skew = r.at - sent;
}
async function enter(nick) {
  user.nick = nick;
  say('');
  $('profile').hidden = true;
  $('app').hidden = false;
  profile = await db('GET', 'profiles/' + user.uid) || {};
  profile.photo = await photoOf(user.uid, profile.pv);
  $('note').value = localStorage.getItem('note') || '';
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
  streams = await Promise.all([watch('calls/' + user.uid, incoming), watch('inbox/' + user.uid, inbox)]);
  if (open) openChat(open);
}

async function refresh() {
  const [list, requests] = await Promise.all([db('GET', 'friends/' + user.uid), db('GET', 'requests/' + user.uid)]);
  const entries = await Promise.all(Object.entries(list || {}).map(async ([id, nick]) => {
    const [p, s] = await Promise.all([db('GET', 'profiles/' + id), db('GET', 'status/' + id).catch(() => null)]);
    const state = s && now() - s.at < 75000 ? s.state : 'offline';
    return [id, { nick, name: p?.name || nick, about: p?.about || '', color: p?.color, photo: await photoOf(id, p?.pv), state, game: state !== 'offline' && s.game, since: s?.since, note: state !== 'offline' && s.note }];
  }));
  friends = Object.fromEntries(entries);
  blocked = await db('GET', 'blocks/' + user.uid).catch(() => null) || {};
  cleared = await db('GET', 'cleared/' + user.uid).catch(() => null) || {};
  showBlocked();
  const mine = await db('GET', 'userGroups/' + user.uid);
  groups = Object.fromEntries((await Promise.all(Object.keys(mine || {}).map(async g => [g, await db('GET', 'groups/' + g).catch(() => null)]))).filter(x => x[1]));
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
let groups = {}, typeStream, typeTimer, lastTyped = 0;
const names = {}, media = {};
const chatPath = id => groups[id] ? 'gchats/' + id : 'chats/' + pair(id);
function entry(id, name, note, color, state, photo) {
  const b = document.createElement('button'), av = document.createElement('span'), text = document.createElement('span'), sub = document.createElement('small');
  b.className = 'friend' + (id === open ? ' sel' : '');
  paint(av, name, color, state, photo);
  text.className = 'grow';
  text.textContent = name;
  sub.textContent = note;
  text.append(sub);
  b.append(av, text);
  b.onclick = () => openChat(id).catch(fail);
  return b;
}
function draw() {
  const q = $('search').value.toLowerCase(), order = { online: 0, busy: 1, offline: 2 };
  const heading = text => Object.assign(document.createElement('h4'), { textContent: text });
  const mine = Object.entries(groups).filter(([, g]) => g.name.toLowerCase().includes(q))
    .map(([id, g]) => entry(id, g.name, '👥 group', '', ''));
  $('flist').replaceChildren(
    ...Object.entries(friends).filter(([, f]) => (f.name + f.nick).toLowerCase().includes(q))
      .sort((x, y) => order[x[1].state] - order[y[1].state])
      .map(([id, f]) => entry(id, f.name, f.game ? `🎮 ${String(f.game).slice(0, 30)} · ${ago(f.since)}` : f.note ? `${f.state} · ${String(f.note).slice(0, 60)}` : f.state, f.color, f.state, f.photo)),
    ...(mine.length ? [heading('Groups'), ...mine] : []));
  const f = friends[open], g = groups[open];
  if (open && !f && !g) { open = null; chatStream?.close(); typeStream?.close(); $('log').replaceChildren(); }
  $('empty').hidden = !!(f || g);
  $('head').hidden = $('chat').hidden = !(f || g);
  $('call').hidden = $('vcall').hidden = !f;
  if (f || g) { $('fname').textContent = (f || g).name; $('fabout').textContent = f?.game ? `🎮 Playing ${f.game} for ${ago(f.since)}` : f ? f.about || '@' + f.nick : Object.keys(g.members || {}).length + ' members'; }
}
$('search').oninput = draw;
async function bubble(path, m) {
  const d = document.createElement('div'), who = document.createElement('b');
  if (m.sys) {
    d.className = 'sys';
    d.textContent = `${m.text} · ${new Date(m.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    return d;
  }
  names[m.from] ??= (await db('GET', 'profiles/' + m.from))?.name || friends[m.from]?.nick || 'Member';
  d.className = m.from === user.uid ? 'msg own' : 'msg';
  who.textContent = m.from === user.uid ? 'You' : names[m.from];
  const answer = document.createElement('button');
  answer.type = 'button';
  answer.className = 'answer';
  answer.textContent = '↩';
  answer.title = 'Reply';
  answer.onclick = () => setReply({ name: names[m.from], text: (m.text || '📎 Attachment').slice(0, 80) });
  const av = document.createElement('span'), when = document.createElement('time');
  const mine = m.from === user.uid, f = friends[m.from];
  paint(av, names[m.from], mine ? profile.color : f?.color, '', mine ? profile.photo : f?.photo);
  av.classList.add('mini');
  av.title = 'View profile';
  av.onclick = () => showProfile(m.from).catch(fail);
  if (m.at) when.textContent = new Date(m.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  d.prepend(av);
  d.append(who, when, answer, document.createElement('br'));
  if (m.reply) {
    const q = document.createElement('blockquote');
    q.textContent = `${m.reply.name}: ${m.reply.text}`;
    d.append(q);
  }
  d.append(String(m.text));
  if (m.from === user.uid && m.at) {
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.dataset.at = m.at;
    d.append(tick);
  }
  if (m.media && /^[\w-]{1,40}$/.test(m.media)) {
    const src = media[m.media] ??= await db('GET', `media/${path}/${m.media}`);
    if (/^data:(image\/(jpeg|png|gif|webp)|video\/(mp4|webm));base64,/.test(src)) {
      const el = document.createElement(src.startsWith('data:video') ? 'video' : 'img');
      el.src = src;
      el.controls = true;
      if (el.tagName === 'IMG') el.onclick = () => zoom(src);
      d.append(el);
    }
  }
  return d;
}
async function openChat(id) {
  open = id;
  seen = 0;
  setReply(null);
  chatStream?.close();
  typeStream?.close();
  $('typing').hidden = true;
  $('log').replaceChildren();
  draw();
  const path = chatPath(id), query = '&orderBy=%22%24key%22&limitToLast=40';
  let version = 0;
  const stream = await watch(path, async () => {
    const v = ++version, all = await db('GET', path, undefined, query) || {};
    const rows = await Promise.all(Object.keys(all).sort().filter(k => !blocked[all[k].from] && (all[k].at || 0) > (cleared[id] || 0)).map(k => bubble(path, all[k])));
    if (open !== id || v !== version) return;
    $('log').replaceChildren(...rows);
    ticks();
    markRead();
    $('log').scrollTop = $('log').scrollHeight;
  }, query);
  const typing = await watch('typing/' + path, async () => {
    const t = await db('GET', 'typing/' + path) || {};
    if (open !== id) return;
    const others = Object.entries(t).filter(([u]) => u !== user.uid).map(x => x[1]);
    seen = Math.max(0, ...others.map(x => x.r || 0));
    ticks();
    $('typing').hidden = !others.some(x => now() - x.t < 4000);
    clearTimeout(typeTimer);
    typeTimer = setTimeout(() => $('typing').hidden = true, 4000);
  });
  if (open === id) { chatStream = stream; typeStream = typing; } else { stream.close(); typing.close(); }
}
$('msg').oninput = () => {
  if (Date.now() - lastTyped < 2500) return;
  lastTyped = Date.now();
  db('PATCH', `typing/${chatPath(open)}/${user.uid}`, { t: { '.sv': 'timestamp' } }).catch(() => {});
};
$('chat').onsubmit = e => {
  e.preventDefault();
  const text = $('msg').value.trim();
  if (!text || !open) return;
  $('msg').value = '';
  $('emojis').hidden = true;
  db('POST', chatPath(open), { from: user.uid, at: { '.sv': 'timestamp' }, text, ...(reply && { reply }) }).then(ping(open)).catch(fail);
  setReply(null);
};
const sets = {
  '😀': '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😜 🤪 🤗 🤭 🤫 🤔 😐 😏 🙄 😬 😴 🤤 😷 🤒 🤯 🥳 😎 🤓 😕 😮 😳 🥺 😢 😭 😱 😤 😡 🤬 💀 🤡 👻 👽 🤖',
  '👍': '👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ✋ 👋 👏 🙌 🤝 🙏 💪 👀 🧠 🫡 🫠 🤷',
  '🎮': '🎮 🕹️ 🎧 🎯 🏆 🥇 ⚔️ 🛡️ 🔫 💣 🧨 🐉 🚗 ⚽ 🏀 🎲 ♟️ 🎉 🔥 💯 ⚡ 💥 ✨ 🚀',
  '❤️': '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💕 🍕 🍔 🍟 🌮 🍿 ☕ 🥤 🍺 🐶 🐱 🦊 🐸 🌙 ⭐'
};
function showSet(key) {
  const button = (x, action) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = x;
    b.onclick = action;
    return b;
  };
  const nav = document.createElement('nav');
  nav.append(...Object.keys(sets).map(k => button(k, () => showSet(k))));
  $('emojis').replaceChildren(nav, ...sets[key].split(' ').map(x => button(x, () => { $('msg').value += x; $('msg').focus(); })));
}
showSet('😀');
$('emoji').onclick = () => $('emojis').hidden = !$('emojis').hidden;
const dataUrl = file => new Promise(done => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsDataURL(file); });
$('file').onchange = async () => {
  const file = $('file').files[0], id = open;
  $('file').value = '';
  if (!file || !id) return;
  try {
    const still = /^image\/(jpeg|png|webp)$/.test(file.type);
    if (!still && !/^(image\/gif|video\/(mp4|webm))$/.test(file.type)) return say('Use a picture, GIF, MP4 or WebM.');
    if (!still && file.size > 2e6) return say('GIFs and videos must be under 2 MB.');
    say('Sending…');
    if (still) { say(''); return edit(await shrink(file, 1920), id); }
    await sendMedia(await dataUrl(file), id);
  } catch (err) { fail(err); }
};
$('newgroup').onclick = () => {
  $('members').replaceChildren(...Object.entries(friends).map(([id, f]) => {
    const label = document.createElement('label'), box = document.createElement('input');
    box.type = 'checkbox';
    box.value = id;
    label.append(box, ' ' + f.name);
    return label;
  }));
  $('gdlg').showModal();
};
$('gclose').onclick = () => $('gdlg').close();
$('gform').onsubmit = async e => {
  e.preventDefault();
  const ids = [user.uid, ...[...$('members').querySelectorAll(':checked')].map(x => x.value)];
  const gid = crypto.randomUUID();
  try {
    await db('PUT', 'groups/' + gid, { name: $('gname').value.trim(), owner: user.uid, members: Object.fromEntries(ids.map(i => [i, true])) });
    await db('PATCH', '', Object.fromEntries(ids.map(i => [`userGroups/${i}/${gid}`, true])));
    $('gdlg').close();
    $('gform').reset();
    await refresh();
  } catch (err) { $('gdlg').close(); fail(err); }
};

// Camera and screen sharing
async function share(kind) {
  const c = call;
  if (!c?.peer) return say('Wait until the call connects.');
  const same = c.kind === kind;
  if (c.video) {
    c.video.getTracks().forEach(t => t.stop());
    c.room.removeStream(c.video, { target: c.peer });
    c.video = c.kind = null;
    $('self').hidden = true;
    c.vid.send(false, { target: c.peer });
  }
  if (same) return;
  try {
    const v = kind === 'cam'
      ? await navigator.mediaDevices.getUserMedia({ video: $('vquality').value === 'hd' ? { width: 1280, height: 720, frameRate: 30 } : { width: 640, height: 360, frameRate: 24 } })
      : await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: $('vquality').value === 'hd' ? 30 : 15 } });
    if (kind === 'screen') v.getVideoTracks()[0].contentHint = 'detail';
    if (call !== c) return v.getTracks().forEach(t => t.stop());
    c.video = v;
    c.kind = kind;
    $('self').srcObject = v;
    $('self').hidden = false;
    c.room.addStream(v, { target: c.peer });
    c.vid.send(true, { target: c.peer });
    setTimeout(() => c.room.getPeers()[c.peer]?.connection?.getSenders().filter(s => s.track?.kind === 'video').forEach(s => {
      const p = s.getParameters();
      if (p.encodings?.[0]) { p.encodings[0].maxBitrate = $('vquality').value === 'hd' ? 4e6 : 8e5; s.setParameters(p).catch(() => {}); }
    }), 1500);
  } catch { say(kind === 'cam' ? 'No camera available.' : 'Screen sharing was cancelled.'); }
}
$('cambtn').onclick = () => share('cam');
$('screen').onclick = () => share('screen');
$('ringtest').onclick = () => beep();
$('ringfile').onchange = async () => {
  const file = $('ringfile').files[0];
  if (!file || file.size > 1e6) return say('Choose a sound under 1 MB.');
  localStorage.setItem('ringfile', await dataUrl(file));
  $('ringtone').value = 'custom';
};
$('add').onsubmit = async e => {
  e.preventDefault();
  const nick = $('fnick').value.trim().toLowerCase();
  if (nick === user.nick || !/^[a-z0-9_]{3,20}$/.test(nick)) return say('Enter a friend’s nickname.');
  try {
    const id = await db('GET', 'nicknames/' + nick);
    if (!id) return say('No one has that nickname.', null, 'error');
    await db('PUT', `requests/${id}/${user.uid}`, user.nick);
    $('add').reset();
    say('Friend request sent.');
  } catch (err) { fail(err); }
};
$('remove').onclick = () => confirm(groups[open] ? 'Leave this group?' : 'Remove this friend?') &&
  db('PATCH', '', groups[open] ? { [`groups/${open}/members/${user.uid}`]: null, [`userGroups/${user.uid}/${open}`]: null } : { [`friends/${user.uid}/${open}`]: null, [`friends/${open}/${user.uid}`]: null }).then(refresh).catch(fail);
$('state').onchange = () => { localStorage.setItem('state', $('state').value); showMe(); beat().catch(fail); };

// Calls: an invite goes through Firebase, then voice flows directly.
const live = () => $('ptt').checked ? held : !muted;
function apply() {
  call?.mic.getAudioTracks().forEach(t => t.enabled = live());
  label('mute', muted && !$('ptt').checked ? 'micoff' : 'mic', $('ptt').checked ? (held ? 'Talking' : 'Hold Space') : muted ? 'Unmute' : 'Mute');
}
async function start(code, name) {
  const raw = await navigator.mediaDevices.getUserMedia({ audio: {
    deviceId: $('mic').value ? { ideal: $('mic').value } : undefined, channelCount: 1, sampleRate: 48000,
    noiseSuppression: $('noise').checked, echoCancellation: $('echo').checked, autoGainControl: $('gain').checked } });
  const chain = processMic(raw), mic = chain.stream;
  bitrate = +$('quality').value;
  const room = joinRoom({ appId: 'squadline-voice-v2', password: code }, code);
  const mine = call = { room, mic, clean: chain.stop, audio: new Audio() };
  muted = false;
  $('callbar').classList.add('pulse');
  $('callbar').hidden = false;
  $('callinfo').textContent = 'Calling ' + name;
  const who = Object.values(friends).find(f => f.name === name);
  paint($('callav'), name, who?.color, '', who?.photo);
  $('timer').textContent = '';
  apply();
  room.onPeerJoin(({ peerId }) => {
    clearTimeout(mine.timeout);
    $('callinfo').textContent = 'In call with ' + name;
    room.addStream(mic, { target: peerId });
    const limit = () => room.getPeers()[peerId]?.connection?.getSenders().filter(s => s.track?.kind === 'audio').forEach(s => {
      const p = s.getParameters();
      if (p.encodings?.[0]) { p.encodings[0].maxBitrate = bitrate; s.setParameters(p).catch(() => {}); }
    });
    setTimeout(limit, 2000);
    mine.peer = peerId;
    mine.since = Date.now();
    if (mine.to) logCall(mine.to, '📞 Call started');
    $('callbar').classList.remove('pulse');
    if (mine.wantCam) share('cam');
  });
  mine.vid = room.makeAction('vid');
  mine.vid.onMessage(on => { $('video').hidden = !on; });
  room.onPeerStream(stream => {
    if (stream.getVideoTracks().length) { $('video').srcObject = stream; $('video').hidden = false; return; }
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
  if (c.to && c.since) logCall(c.to, `📵 Call ended, lasted ${clock(Date.now() - c.since)}`);
  else if (c.to) logCall(c.to, '📞 Missed call');
  $('self').hidden = true;
  $('self').srcObject = null;
  clearTimeout(c.timeout);
  c.clean();
  c.audio.srcObject = null;
  c.video?.getTracks().forEach(t => t.stop());
  $('video').hidden = true;
  $('video').srcObject = null;
  c.room.leave();
  if (c.to) db('DELETE', 'calls/' + c.to).catch(() => {});
  $('callbar').hidden = true;
  say(message);
}
let cam = false;
$('vcall').onclick = () => { cam = true; $('call').onclick(); };
$('call').onclick = async () => {
  const wantCam = cam;
  cam = false;
  if (call) return say('Hang up first.');
  const id = open, f = friends[id];
  const code = crypto.randomUUID();
  try {
    await db('PUT', 'calls/' + id, { from: user.uid, code, at: { '.sv': 'timestamp' } });
    await start(code, f.name);
    call.to = id;
    call.wantCam = wantCam;
  } catch { say('Could not start the call. They may be in another one.', null, 'error'); }
};
let tone;
function stopRing() { clearInterval(tone); clearTimeout(ringing?.timeout); ringing = null; $('ring').hidden = true; }
const tones = {
  classic: [[880, 0], [1109, .14], [880, .28], [1109, .42], [880, .9], [1109, 1.04]],
  marimba: [[659, 0], [784, .15], [988, .3], [1319, .45], [988, .7], [784, .85]],
  crystal: [[1047, 0], [1568, .22], [2093, .44], [1568, .8]],
  pulse: [[440, 0], [440, .25], [554, .7], [554, .95]],
  arcade: [[523, 0], [659, .09], [784, .18], [1047, .27], [784, .45], [1047, .54]],
  calm: [[392, 0], [494, .35], [587, .7]]
};
function beep() {
  const name = $('ringtone').value, level = +$('ringvol').value, own = localStorage.getItem('ringfile');
  if (name === 'custom' && own) {
    const x = new Audio(own);
    x.volume = level;
    x.play().catch(() => {});
    return setTimeout(() => x.pause(), 2100);
  }
  const ctx = new AudioContext();
  for (const [freq, at] of tones[name] || tones.classic)
    for (const [mult, part] of [[1, 1], [2, .25]]) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
      o.type = name === 'arcade' ? 'square' : name === 'pulse' ? 'triangle' : 'sine';
      o.frequency.value = freq * mult;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, level * part * (name === 'arcade' ? .12 : .3)), t + .02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + .5);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + .55);
    }
  setTimeout(() => ctx.close(), 2100);
}
async function incoming() {
  const c = await db('GET', 'calls/' + user.uid);
  stopRing();
  const f = c && friends[c.from], age = c && now() - c.at;
  if (!f || age > 30000 || call) return;
  const quiet = isSilenced(c.from) || $('state').value === 'busy';
  ringing = { ...c, name: f.name, timeout: setTimeout(stopRing, 30000 - age) };
  $('ring').hidden = false;
  $('caller').textContent = f.name + ' is calling';
  if (!quiet && $('sound').checked) { beep(); tone = setInterval(beep, 2300); }
  if (!quiet && $('notify').checked) new Notification('Squadline', { body: f.name + ' is calling', silent: true });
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
const saved_ids = ['mic', 'speaker', 'volume', 'quality', 'noise', 'echo', 'gain', 'ptt', 'notify', 'sound', 'ringtone', 'vquality', 'showgame', 'games', 'ringvol', 'micgain', 'gate'];
let prefs = {};
try { prefs = JSON.parse(localStorage.getItem('prefs')) || {}; } catch {}
const key = id => $(id).type === 'checkbox' ? 'checked' : 'value';
async function loadSettings() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  for (const [id, kind] of [['mic', 'audioinput'], ['speaker', 'audiooutput']])
    $(id).replaceChildren(new Option('System default', ''), ...devices.filter(d => d.kind === kind && d.deviceId !== 'default')
      .map((d, i) => new Option(d.label || `Device ${i + 1}`, d.deviceId)));
  saved_ids.forEach(id => { if (prefs[id] !== undefined) $(id)[key(id)] = prefs[id]; });
  if (!$('quality').value) $('quality').value = '64000';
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
  return c.toDataURL('image/jpeg', size > 500 ? 0.88 : 0.8);
}
$('photo').onchange = async () => {
  try {
    let data = await shrink($('photo').files[0], 384, true);
    if (data.length >= 60000) data = await shrink($('photo').files[0], 192, true);
    const pv = Date.now();
    await db('PUT', 'photos/' + user.uid, data);
    await db('PATCH', 'profiles/' + user.uid, { pv });
    Object.assign(profile, { pv, photo: data });
    showMe();
    say('Picture updated.');
  } catch { say('Could not use that picture.', null, 'error'); }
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
  if (id === 'bg') document.body.classList.toggle('aurora', choice === 'default');
}
for (const [id, el] of [['bg', document.body], ['chatbg', $('log')]]) {
  $(id).replaceChildren(...[...Object.keys(themes), 'custom'].map(k => new Option(k === 'custom' ? 'My picture' : k[0].toUpperCase() + k.slice(1), k)));
  $(id).onchange = () => { localStorage.setItem(id, $(id).value); background(id, el); };
  $(id + 'file').onchange = async () => {
    try {
      localStorage.setItem('img_' + id, await shrink($(id + 'file').files[0], 1600));
      localStorage.setItem(id, 'custom');
      background(id, el);
    } catch { say('Could not use that picture.', null, 'error'); }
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

// Game activity: the app looks for known game processes on this PC.
const known = { 'valorant-win64-shipping.exe': 'VALORANT', 'cs2.exe': 'Counter-Strike 2', 'fortniteclient-win64-shipping.exe': 'Fortnite',
  'league of legends.exe': 'League of Legends', 'gta5.exe': 'GTA V', 'gta5_enhanced.exe': 'GTA V', 'robloxplayerbeta.exe': 'Roblox',
  'minecraft.windows.exe': 'Minecraft', 'rocketleague.exe': 'Rocket League', 'dota2.exe': 'Dota 2', 'r5apex.exe': 'Apex Legends',
  'r5apex_dx12.exe': 'Apex Legends', 'overwatch.exe': 'Overwatch 2', 'tslgame.exe': 'PUBG', 'eldenring.exe': 'Elden Ring', 'rainbowsix.exe': 'Rainbow Six Siege' };
let game = null;
window.setProcesses = list => {
  const all = { ...known };
  $('games').value.split('\n').forEach(row => { const [exe, name] = row.split('='); if (name) all[exe.trim().toLowerCase()] = name.trim(); });
  const found = list.map(exe => all[exe]).find(Boolean)?.slice(0, 60);
  if (found === game?.game) return;
  game = found ? { game: found, since: now() } : null;
  if (user?.nick) beat().catch(() => {});
};
const ago = since => { const m = Math.max(0, Math.floor((now() - since) / 60000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };

setInterval(() => {
  if (!call?.since) return;
  const s = Math.floor((Date.now() - call.since) / 1000);
  $('timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}, 1000);

let reply = null;
function setReply(r) {
  reply = r;
  $('replying').hidden = !r;
  if (r) { $('replytext').textContent = `↩ ${r.name}: ${r.text}`; $('msg').focus(); }
}
$('noreply').onclick = () => setReply(null);

async function sendMedia(src, id) {
  const path = chatPath(id);
  const saved = await db('POST', `media/${path}`, src);
  await db('POST', path, { from: user.uid, at: { '.sv': 'timestamp' }, text: '', media: saved.name, ...(reply && { reply }) });
  setReply(null);
  ping(id)();
}

// Zoom: wheel to zoom, drag to move.
let view = { s: 1, x: 0, y: 0 };
const place = () => $('zimg').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
function zoom(src, editable = true) { $('zedit').hidden = !editable; $('zimg').src = src; view = { s: 1, x: 0, y: 0 }; place(); $('zoom').showModal(); }
$('zoom').onwheel = e => { e.preventDefault(); view.s = Math.min(8, Math.max(1, view.s * (e.deltaY < 0 ? 1.2 : 0.83))); if (view.s === 1) view.x = view.y = 0; place(); };
$('zimg').onpointermove = e => { if (e.buttons) { view.x += e.movementX; view.y += e.movementY; place(); } };
$('zimg').ondblclick = () => { view = { s: view.s > 1 ? 1 : 2.5, x: 0, y: 0 }; place(); };
$('zclose').onclick = () => $('zoom').close();
$('zedit').onclick = () => { $('zoom').close(); edit($('zimg').src, open); };

// Photo editor
const canvas = $('canvas'), pen = canvas.getContext('2d');
let original, work, target;
const filters = () => `brightness(${$('bright').value}) contrast(${$('contrast').value}) ${$('filter').value}`;
function render() {
  canvas.width = work.width;
  canvas.height = work.height;
  pen.filter = filters();
  pen.drawImage(work, 0, 0);
}
function load(img, turn) {
  const c = document.createElement('canvas'), g = c.getContext('2d');
  c.width = turn ? img.height : img.width;
  c.height = turn ? img.width : img.height;
  if (turn) { g.translate(c.width, 0); g.rotate(Math.PI / 2); }
  g.drawImage(img, 0, 0);
  work = c;
  render();
}
function edit(src, id) {
  target = id;
  history = [];
  $('caption').value = '';
  original = new Image();
  original.onload = () => { $('bright').value = $('contrast').value = 1; $('filter').value = ''; load(original); $('editor').showModal(); };
  original.src = src;
}
let last = null;
const point = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height]; };
let history = [];
canvas.onpointerdown = e => {
  const copy = document.createElement('canvas');
  copy.width = work.width;
  copy.height = work.height;
  copy.getContext('2d').drawImage(work, 0, 0);
  history = [...history.slice(-9), copy];
  const text = $('caption').value.trim();
  if (!text) return void (last = point(e));
  const g = work.getContext('2d');
  g.font = `bold ${Math.round(work.width / 16)}px "Segoe UI", sans-serif`;
  g.textAlign = 'center';
  g.lineWidth = work.width / 120;
  g.strokeStyle = '#000';
  g.fillStyle = $('ink').value;
  g.strokeText(text, ...point(e));
  g.fillText(text, ...point(e));
  $('caption').value = '';
  render();
};
$('undo').onclick = () => { if (history.length) { work = history.pop(); render(); } };
canvas.onpointerup = canvas.onpointerleave = () => { if (last) { last = null; render(); } };
canvas.onpointermove = e => {
  if (!last) return;
  const next = point(e);
  for (const g of [work.getContext('2d'), pen]) {
    g.filter = 'none';
    g.strokeStyle = $('ink').value;
    g.lineWidth = Math.max(3, work.width / 150);
    g.lineCap = 'round';
    g.beginPath(); g.moveTo(...last); g.lineTo(...next); g.stroke();
  }
  last = next;
};
$('bright').oninput = $('contrast').oninput = $('filter').onchange = render;
$('rotate').onclick = () => load(work, true);
$('reset').onclick = () => edit(original.src, target);
$('ecancel').onclick = () => $('editor').close();
$('send').onclick = () => {
  render();
  $('editor').close();
  say('Sending…');
  sendMedia(canvas.toDataURL('image/jpeg', 0.9), target).catch(fail);
};

// Add friend window, request badge and settings tabs
$('addbtn').onclick = () => $('adlg').showModal();
$('aclose').onclick = () => $('adlg').close();
new MutationObserver(() => $('badge').textContent = $('requests').childElementCount || '').observe($('requests'), { childList: true });
const pages = [...$('account').querySelectorAll('details')];
$('tabs').replaceChildren(...pages.map((page, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = page.querySelector('summary').textContent;
  b.onclick = () => { pages.forEach(p => p.open = p === page); [...$('tabs').children].forEach(x => x.classList.toggle('main', x === b)); };
  page.removeAttribute('name');
  if (!i) setTimeout(b.onclick);
  return b;
}));

// Download, paste and drag-and-drop pictures
$('zsave').onclick = () => {
  const link = document.createElement('a');
  link.href = $('zimg').src;
  link.download = 'squadline-photo.' + (link.href.slice(11).split(';')[0] || 'jpg');
  link.click();
};
async function takePicture(file) {
  if (!open || !/^image\/(jpeg|png|webp)$/.test(file?.type)) return;
  try { edit(await shrink(file, 1920), open); } catch { say('Could not use that picture.', null, 'error'); }
}
addEventListener('paste', e => takePicture(e.clipboardData.files[0]));
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); takePicture(e.dataTransfer.files[0]); });
$('reqbtn').onclick = () => $('rdlg').showModal();
$('rclose').onclick = () => $('rdlg').close();

let seen = 0, inboxSeen = null;
const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
function logCall(id, text) {
  db('POST', chatPath(id), { from: user.uid, at: { '.sv': 'timestamp' }, text, sys: true }).catch(() => {});
}
function ticks() {
  for (const t of $('log').querySelectorAll('.tick')) {
    const read = seen >= +t.dataset.at;
    t.textContent = read ? '✓✓' : '✓';
    t.title = read ? 'Read' : 'Sent';
    t.classList.toggle('read', read);
  }
}
function markRead() {
  if (open && document.hasFocus()) db('PATCH', `typing/${chatPath(open)}/${user.uid}`, { r: { '.sv': 'timestamp' } }).catch(() => {});
}
addEventListener('focus', markRead);
// Tell friends a new message is waiting.
const ping = id => () => {
  const to = groups[id] ? Object.keys(groups[id].members || {}).filter(x => x !== user.uid && friends[x]) : [id];
  to.forEach(x => db('PUT', `inbox/${x}/${user.uid}`, { at: { '.sv': 'timestamp' }, ...(groups[id] && { group: id }) }).catch(() => {}));
};
async function inbox() {
  const all = await db('GET', 'inbox/' + user.uid) || {};
  for (const [from, m] of Object.entries(all)) {
    const chat = m.group || from, f = friends[from];
    if (inboxSeen && inboxSeen[from] !== m.at && f && !isSilenced(from) && !isSilenced(chat) && !(open === chat && document.hasFocus())) {
      const text = `💬 New message from ${f.name}${groups[m.group] ? ' in ' + groups[m.group].name : ''}`;
      say(text, () => openChat(chat));
      if (!document.hasFocus() && $('state').value !== 'busy') new Notification('Squadline', { body: text });
    }
  }
  inboxSeen = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.at]));
}

// Icons
const shapes = {
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
  micoff: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3M4 4l16 16"/>',
  video: '<rect x="3" y="6" width="12" height="12" rx="3"/><path d="M15 10l6-3v10l-6-3"/>',
  screen: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  phone: '<path d="M5 4h4l2 5-3 2a12 12 0 005 5l2-3 5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2"/>',
  gear: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20a6 6 0 0112 0M16 5a3 3 0 010 6M17 14a6 6 0 014 6"/>',
  userplus: '<circle cx="10" cy="8" r="4"/><path d="M3 21a7 7 0 0114 0M19 8v6M16 11h6"/>',
  inbox: '<path d="M3 13l3-8h12l3 8v6H3zM3 13h5l2 3h4l2-3h5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8 14q4 4 8 0M9 9v1M15 9v1"/>',
  clip: '<path d="M20 11l-8 8a5 5 0 01-7-7l9-9a3.5 3.5 0 015 5l-9 9a2 2 0 01-3-3l8-8"/>',
  send: '<path d="M3 11l18-8-8 18-2-8z"/>'
};
const svg = name => `<svg class="ico" viewBox="0 0 24 24">${shapes[name]}</svg>`;
function label(id, name, text = '') { $(id).innerHTML = svg(name) + (text && `<span>${text}</span>`); }
[['gear', 'gear'], ['newgroup', 'users'], ['addbtn', 'userplus', 'Add friend'], ['accept', 'phone', 'Answer'], ['decline', 'phone', 'Decline'],
  ['cambtn', 'video', 'Camera'], ['screen', 'screen', 'Share'], ['hang', 'phone', 'Hang up'], ['call', 'phone', 'Call'], ['vcall', 'video', 'Video'],
  ['remove', 'trash', 'Remove friend'], ['emoji', 'smile'], ['sendbtn', 'send']].forEach(x => label(...x));
label('mute', 'mic', 'Mute');
label('reqbtn', 'inbox', 'Friend requests');
$('reqbtn').insertAdjacentHTML('beforeend', '<b id="badge"></b>');
$('attach').firstChild.replaceWith(document.createRange().createContextualFragment(svg('clip')));

// Profiles
async function showProfile(id) {
  const p = id === user.uid ? profile : await db('GET', 'profiles/' + id) || {}, f = friends[id];
  const name = p.name || f?.nick || 'Member';
  const picture = await photoOf(id, p.pv);
  paint($('pav'), name, p.color, '', picture);
  $('pav').onclick = isPhoto(picture) ? () => zoom(picture, false) : null;
  $('pav').style.cursor = isPhoto(picture) ? 'zoom-in' : 'default';
  $('pedit').hidden = id !== user.uid;
  $('pname').textContent = name;
  $('pnick').textContent = id === user.uid ? '@' + user.nick : f ? '@' + f.nick : 'Not in your friends';
  $('pabout').textContent = p.about || 'No description yet.';
  $('pgame').textContent = f?.game ? `Playing ${f.game} for ${ago(f.since)}` : f ? f.state : '';
  $('pdlg').showModal();
}
$('pclose').onclick = () => $('pdlg').close();
$('fname').onclick = () => friends[open] && showProfile(open).catch(fail);
$('video').ondblclick = () => document.fullscreenElement ? document.exitFullscreen() : $('video').requestFullscreen();

// Microphone processing: rumble filter, mic volume and a noise gate.
function processMic(raw) {
  const ctx = new AudioContext({ sampleRate: 48000 });
  const source = ctx.createMediaStreamSource(raw), low = ctx.createBiquadFilter(), gain = ctx.createGain();
  const meter = ctx.createAnalyser(), ahead = ctx.createDelay(), gate = ctx.createGain(), level = ctx.createDynamicsCompressor(), out = ctx.createMediaStreamDestination();
  low.type = 'highpass';
  low.frequency.value = 90;
  ahead.delayTime.value = 0.03;
  level.threshold.value = -14;
  level.ratio.value = 4;
  level.knee.value = 12;
  level.attack.value = 0.005;
  level.release.value = 0.2;
  source.connect(low).connect(gain);
  gain.connect(meter);
  gain.connect(ahead).connect(gate).connect(level).connect(out);
  const data = new Float32Array(meter.fftSize = 1024);
  let openUntil = 0;
  const timer = setInterval(() => {
    gain.gain.setTargetAtTime(+$('micgain').value, ctx.currentTime, 0.05);
    meter.getFloatTimeDomainData(data);
    const db = 10 * Math.log10(data.reduce((sum, x) => sum + x * x, 0) / data.length + 1e-10);
    const loud = Math.max(0, Math.min(100, (db + 70) * 2)), limit = +$('gate').value;
    // Opens at the limit, and stays open a little below it so words are not chopped.
    if (!limit || loud > limit || (Date.now() < openUntil && loud > limit - 8)) openUntil = Date.now() + 300;
    const speaking = Date.now() < openUntil;
    gate.gain.setTargetAtTime(speaking ? 1 : 0, ctx.currentTime, speaking ? 0.008 : 0.08);
    $('level').value = loud;
    $('level').classList.toggle('open', speaking);
  }, 20);
  return { stream: out.stream, stop() { clearInterval(timer); raw.getTracks().forEach(t => t.stop()); ctx.close(); $('level').value = 0; } };
}
let test = null;
function stopTest() {
  if (!test) return;
  test.player.srcObject = null;
  test.chain.stop();
  test = null;
  $('mictest').textContent = 'Test microphone';
}
$('mictest').onclick = async () => {
  if (test) return stopTest();
  try {
    const raw = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: $('mic').value ? { ideal: $('mic').value } : undefined,
      noiseSuppression: $('noise').checked, echoCancellation: $('echo').checked, autoGainControl: $('gain').checked } });
    const chain = processMic(raw), player = new Audio();
    player.srcObject = chain.stream;
    player.setSinkId?.($('speaker').value).catch(() => {});
    player.play();
    test = { chain, player };
    $('mictest').textContent = 'Stop test';
  } catch { say('Could not open the microphone.', null, 'error'); }
};
$('dlg').addEventListener('close', stopTest);

// Click your own picture to edit your profile
async function editProfile() {
  $('pdlg').close();
  await $('gear').onclick();
  $('tabs').children[0].click();
}
$('myav').onclick = $('pedit').onclick = () => editProfile().catch(fail);
$('myav').title = 'Edit profile';

// Custom status
$('note').onchange = () => { localStorage.setItem('note', $('note').value.trim()); beat().then(() => say('Status updated.')).catch(fail); };

// Three-dot menu: profile, mute, delete chat, block
let blocked = {}, cleared = {}, mutes = {};
try { mutes = JSON.parse(localStorage.getItem('mutes')) || {}; } catch {}
function isSilenced(id) { return mutes[id] === -1 || mutes[id] > Date.now(); }
function setMute(minutes) {
  if (minutes === 0) delete mutes[open];
  else mutes[open] = minutes < 0 ? -1 : Date.now() + minutes * 60000;
  localStorage.setItem('mutes', JSON.stringify(mutes));
  say(minutes ? '🔕 Notifications muted.' : '🔔 Notifications on.');
}
$('more').onclick = e => {
  e.stopPropagation();
  const person = !!friends[open];
  $('mprofile').hidden = $('mblock').hidden = !person;
  $('unmute').hidden = !isSilenced(open);
  $('mutestate').textContent = !isSilenced(open) ? 'Mute notifications' : mutes[open] === -1 ? 'Muted until you turn it on' : 'Muted until ' + new Date(mutes[open]).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  label('remove', 'trash', person ? 'Remove friend' : 'Leave group');
  $('menu').hidden = !$('menu').hidden;
};
addEventListener('click', e => { if (!e.target.closest('#mutetime')) $('menu').hidden = true; });
$('mprofile').onclick = () => showProfile(open).catch(fail);
$('mutetime').onchange = () => { if ($('mutetime').value) setMute(+$('mutetime').value); $('mutetime').value = ''; $('menu').hidden = true; };
$('unmute').onclick = () => setMute(0);
$('mdelete').onclick = async () => {
  const id = open;
  if (!confirm('Delete this chat for you? Other people keep their copy.')) return;
  try {
    const sent = Date.now() + skew;
    await db('PUT', `cleared/${user.uid}/${id}`, sent);
    cleared[id] = sent;
    await openChat(id);
    say('Chat deleted.');
  } catch (err) { fail(err); }
};
$('mblock').onclick = async () => {
  const id = open, f = friends[id];
  if (!f || !confirm(`Block ${f.name}? They are removed from your friends and cannot message, call or add you.`)) return;
  try {
    await db('PUT', `blocks/${user.uid}/${id}`, f.nick);
    await db('PATCH', '', { [`friends/${user.uid}/${id}`]: null, [`friends/${id}/${user.uid}`]: null });
    await refresh();
    say('Blocked.');
  } catch (err) { fail(err); }
};
function showBlocked() {
  const rows = Object.entries(blocked).map(([id, nick]) => {
    const row = document.createElement('div'), text = document.createElement('span'), b = document.createElement('button');
    row.className = 'row';
    text.className = 'grow';
    text.textContent = '@' + nick;
    b.type = 'button';
    b.textContent = 'Unblock';
    b.onclick = () => db('DELETE', `blocks/${user.uid}/${id}`).then(refresh).then(() => say('Unblocked. Add them again to chat.')).catch(fail);
    row.append(text, b);
    return row;
  });
  $('blocked').replaceChildren(...(rows.length ? rows : ['Nobody is blocked.']));
}

// Nicer group member picker
$('newgroup').onclick = () => {
  const count = () => $('gcount').textContent = `${$('members').querySelectorAll(':checked').length} selected`;
  $('members').replaceChildren(...Object.entries(friends).map(([id, f]) => {
    const row = document.createElement('label'), av = document.createElement('span'), text = document.createElement('span'), sub = document.createElement('small'), box = document.createElement('input');
    row.className = 'pick';
    paint(av, f.name, f.color, f.state, f.photo);
    text.className = 'grow';
    text.textContent = f.name;
    sub.textContent = `@${f.nick} · ${f.state}`;
    text.append(sub);
    box.type = 'checkbox';
    box.value = id;
    box.onchange = count;
    row.append(av, text, box);
    return row;
  }));
  count();
  $('gdlg').showModal();
};

// Friendlier file buttons
for (const [id, text] of [['photo', '📷 Choose profile picture'], ['bgfile', '🖼️ Choose app background'], ['chatbgfile', '🖼️ Choose chat background'], ['ringfile', '🎵 Choose ringtone']]) {
  const input = $(id), b = document.createElement('button');
  b.type = 'button';
  b.className = 'pickfile';
  b.textContent = text;
  b.onclick = e => { e.preventDefault(); input.click(); };
  input.hidden = true;
  input.after(b);
}

$('passbtn').onclick = async () => {
  const old = $('oldpass').value, next = $('newpass').value;
  const fail2 = t => $('passmsg').textContent = t;
  if (!old) return fail2('Enter your current password.');
  if (next.length < 10 || !/[a-z]/i.test(next) || !/\d/.test(next)) return fail2('New password needs 10+ characters with letters and numbers.');
  if (next === old) return fail2('Choose a different password.');
  if (next !== $('newpass2').value) return fail2('The new passwords do not match.');
  $('passbtn').disabled = true;
  try {
    const proof = await firebase('signInWithPassword', { email: user.email, password: old, returnSecureToken: true });
    const d = await firebase('update', { idToken: proof.idToken, password: next, returnSecureToken: true });
    Object.assign(user, { token: d.idToken, refresh: d.refreshToken, expires: Date.now() + 3500000 });
    localStorage.setItem('session', JSON.stringify({ email: user.email, refresh: user.refresh }));
    $('oldpass').value = $('newpass').value = $('newpass2').value = '';
    fail2('✅ Password changed. Other devices will need to sign in again.');
  } catch (err) { fail2(err.message); }
  $('passbtn').disabled = false;
};
$('dlg').addEventListener('close', () => { $('oldpass').value = $('newpass').value = $('newpass2').value = $('passmsg').textContent = ''; });

// Sliders show their value
const formats = { micgain: v => Math.round(v * 100) + '%', volume: v => Math.round(v * 100) + '%', ringvol: v => Math.round(v * 100) + '%',
  gate: v => +v ? v + ' / 80' : 'Off', bright: v => Math.round(v * 100) + '%', contrast: v => Math.round(v * 100) + '%' };
function paintRange(input) {
  input.style.setProperty('--p', (input.value - input.min) / (input.max - input.min) * 100 + '%');
  const out = $(input.id + '-out');
  if (out) out.textContent = formats[input.id](input.value);
}
for (const id of ['micgain', 'volume', 'ringvol', 'gate']) {
  const out = document.createElement('output');
  out.id = id + '-out';
  $(id).before(out);
}
const paintRanges = () => document.querySelectorAll('input[type=range]').forEach(paintRange);
addEventListener('input', e => { if (e.target.type === 'range') paintRange(e.target); if (e.target.id === 'volume' && call) call.audio.volume = +e.target.value; });
$('gear').addEventListener('click', () => setTimeout(paintRanges, 100));

// One status panel: presence and custom text together
const presence = { online: '🟢 Online', busy: '🟠 Busy', offline: '⚪ Invisible' };
function showStatus() {
  $('statustitle').textContent = presence[$('state').value] + ($('note').value.trim() ? ' · ' + $('note').value.trim() : '');
  document.querySelectorAll('[data-state]').forEach(b => b.classList.toggle('main', b.dataset.state === $('state').value));
}
document.querySelectorAll('[data-state]').forEach(b => b.onclick = () => { $('state').value = b.dataset.state; $('state').onchange(); showStatus(); });
document.querySelectorAll('[data-note]').forEach(b => b.onclick = () => { $('note').value = b.dataset.note; $('note').onchange(); showStatus(); });
$('note').addEventListener('change', showStatus);
$('statusbox').ontoggle = showStatus;
new MutationObserver(showStatus).observe($('mynick'), { childList: true });

$('eye').onclick = () => {
  const type = $('pass').type === 'password' ? 'text' : 'password';
  $('pass').type = $('pass2').type = type;
};
