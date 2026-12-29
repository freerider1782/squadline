const fs = require('fs');
const { execFile } = require('child_process');
const path = require('path');
const { spawn } = require('child_process');
const { createHash } = require('crypto');
const { app, BrowserWindow, globalShortcut, desktopCapturer, dialog, Tray, Menu, nativeImage } = require('electron');
if (!app.requestSingleInstanceLock()) app.quit();
let tray;
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 820, height: 640, minWidth: 640, autoHideMenuBar: true,
    webPreferences: { backgroundThrottling: false } });
  win.removeMenu();
  // The window only ever shows the app itself, and only gets the permissions it uses.
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((contents, permission, allow) =>
    allow(['media', 'display-capture', 'notifications', 'fullscreen', 'speaker-selection'].includes(permission)));
  // Closing the window keeps Squadline running next to the clock.
  let quitting = false;
  app.on('before-quit', () => quitting = true);
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });
  const show = () => { win.show(); win.focus(); };
  app.on('second-instance', show);
  tray = new Tray(nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAeUlEQVR4nO3WMRKAIAxEUY7LLbyyN4DOGUclIRJ2iy1Skv8qTTnqWZATedSMSQFY0TAmM+5CZIZdkF3xT8TO+CuCDpAdfyAQ8RtCAFT8QggggAA0APiHSACK3zHFQUIBgB+lFGf5SshwvwfwB2Hu9gJmMFP7IoCl0wGKpCXLSWvrhwAAAABJRU5ErkJggg==').resize({ width: 16, height: 16 }));
  app.getFileIcon(process.execPath, { size: 'small' }).then(icon => tray.setImage(icon)).catch(() => {});
  tray.setToolTip('Squadline');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Squadline', click: show }, { label: 'Quit', click: () => app.quit() }]));
  tray.on('click', show);
  win.webContents.session.setDisplayMediaRequestHandler(async (request, done) => {
    const list = (await desktopCapturer.getSources({ types: ['screen', 'window'] })).slice(0, 8);
    const { response } = await dialog.showMessageBox(win, { message: 'What do you want to share?',
      buttons: [...list.map(s => s.name.slice(0, 40)), 'Cancel'], cancelId: list.length });
    try { done(list[response] ? { video: list[response] } : {}); } catch {}
  });
  win.loadFile('index.html');
  win.webContents.on('did-finish-load', () => win.webContents.insertCSS('#remove .ico path{d:path("M14 8a4 4 0 11-8 0 4 4 0 018 0M3 21a7 7 0 0114 0M16 11h6")}'));
  win.webContents.once('did-finish-load', () => {
    checkUpdate(win);
    scan(win);
    setInterval(() => scan(win), 20000);
    setInterval(() => checkUpdate(win), 30 * 60000);
  });
  globalShortcut.register('CommandOrControl+Shift+M',
    () => win.webContents.executeJavaScript('window.toggleMute?.()'));
});
app.on('window-all-closed', () => app.quit());

let offering = false;
async function checkUpdate(win) {
  if (offering) return;
  try {
    const release = await (await fetch('https://api.github.com/repos/freerider1782/squadline/releases/latest')).json();
    const [major, minor] = app.getVersion().split('.').map(Number);
    const [newMajor, newMinor] = release.tag_name.slice(1).split('.').map(Number);
    const asset = release.assets.find(a => a.name === 'Squadline-Setup.exe');
    if (!asset || !(newMajor > major || (newMajor === major && newMinor > minor))) return;
    offering = true;
    // Resolves when the person clicks the button.
    await win.webContents.executeJavaScript(`new Promise(done => {
      const b = document.createElement('button');
      b.id = 'update';
      b.textContent = '⬇️ Update available';
      b.onclick = () => { b.disabled = true; b.textContent = 'Downloading update…'; done(); };
      document.body.append(b);
    })`);
    const data = Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer());
    const sum = 'sha256:' + createHash('sha256').update(data).digest('hex');
    if (data.length !== asset.size || asset.digest !== sum) throw new Error('bad download');
    const file = path.join(fs.mkdtempSync(path.join(app.getPath('temp'), 'squadline-')), 'Squadline-Setup.exe');
    fs.writeFileSync(file, data);
    spawn(file, ['/S'], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
  } catch {
    offering = false;
    win.webContents.executeJavaScript("document.getElementById('update')?.remove()").catch(() => {});
  }
}

// Lists running program names so the page can recognise games.
function scan(win) {
  execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 4e6 }, (error, out) => {
    if (error || win.isDestroyed()) return;
    const names = out.split('\n').map(row => row.split('","')[0].replace(/^"/, '').toLowerCase());
    win.webContents.executeJavaScript(`window.setProcesses?.(${JSON.stringify(names)})`).catch(() => {});
  });
}
