const { app, BrowserWindow, globalShortcut } = require('electron');
if (!app.requestSingleInstanceLock()) app.quit();
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 820, height: 640, minWidth: 640, autoHideMenuBar: true,
    webPreferences: { backgroundThrottling: false } });
  win.removeMenu();
  win.loadFile('index.html');
  globalShortcut.register('CommandOrControl+Shift+M',
    () => win.webContents.executeJavaScript('window.toggleMute?.()'));
});
app.on('window-all-closed', () => app.quit());
