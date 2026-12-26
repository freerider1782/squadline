const { app, BrowserWindow, globalShortcut, desktopCapturer, dialog } = require('electron');
if (!app.requestSingleInstanceLock()) app.quit();
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 820, height: 640, minWidth: 640, autoHideMenuBar: true,
    webPreferences: { backgroundThrottling: false } });
  win.removeMenu();
  win.webContents.session.setDisplayMediaRequestHandler(async (request, done) => {
    const list = (await desktopCapturer.getSources({ types: ['screen', 'window'] })).slice(0, 8);
    const { response } = await dialog.showMessageBox(win, { message: 'What do you want to share?',
      buttons: [...list.map(s => s.name.slice(0, 40)), 'Cancel'], cancelId: list.length });
    try { done(list[response] ? { video: list[response] } : {}); } catch {}
  });
  win.loadFile('index.html');
  globalShortcut.register('CommandOrControl+Shift+M',
    () => win.webContents.executeJavaScript('window.toggleMute?.()'));
});
app.on('window-all-closed', () => app.quit());
