'use strict';
// Standalone test harness for the Today module. Not part of the shipped app.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

const arg = process.argv.find(a => a.startsWith('--user-data-dir='));
const userDataDir = arg ? arg.slice('--user-data-dir='.length) : app.getPath('userData');
if (arg) app.setPath('userData', userDataDir);

require('../helpers/today-store').register(ipcMain, userDataDir);

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 560, height: 260, useContentSize: true, backgroundColor: '#1a1a1a', show: false, title: 'Today harness',
    webPreferences: { preload: path.join(__dirname, 'today-harness-preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'today-harness.html'));
  // keep it on top + focused so automated typing/screenshots work
  win.once('ready-to-show', () => { win.setAlwaysOnTop(true, 'screen-saver'); win.show(); win.focus(); });
});
app.on('window-all-closed', () => app.quit());
