const { app, BrowserWindow, globalShortcut, ipcMain } = require('electron');
const path = require('node:path');

const STUDIO_URL = process.env.MYTURN_STUDIO_URL || 'http://127.0.0.1:5173/?mirror=1';
const ALLOWED_ORIGIN = new URL(STUDIO_URL).origin;
let mainWindow = null;
const shortcutConflicts = [];

function isTrustedSender(event) {
  try {
    const url = event.senderFrame && event.senderFrame.url;
    return Boolean(url) && new URL(url).origin === ALLOWED_ORIGIN;
  } catch {
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 420,
    minHeight: 300,
    title: 'MyTurn · Real-You Call Bridge',
    backgroundColor: '#092336',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Restrict navigation and popups strictly to approved loopback origin.
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      if (new URL(targetUrl).origin !== ALLOWED_ORIGIN) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') return { action: 'allow' };
    try {
      return new URL(url).origin === ALLOWED_ORIGIN ? { action: 'allow' } : { action: 'deny' };
    } catch {
      return { action: 'deny' };
    }
  });

  void mainWindow.loadURL(STUDIO_URL);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerHotkeys() {
  shortcutConflicts.length = 0;
  for (let n = 1; n <= 9; n += 1) {
    const accel = `Alt+${n}`;
    if (!globalShortcut.register(accel, () => {
      mainWindow?.webContents.send('myturn:hotkey', { type: 'voice-bank', slot: n });
    })) {
      shortcutConflicts.push(accel);
    }
  }
  if (!globalShortcut.register('F9', () => {
    mainWindow?.webContents.send('myturn:hotkey', { type: 'vsr-toggle' });
  })) {
    shortcutConflicts.push('F9');
  }
  if (shortcutConflicts.length > 0) {
    console.warn('[MyTurn desktop] Global shortcut conflicts:', shortcutConflicts.join(', '));
  }
}

ipcMain.handle('myturn:get-shortcut-conflicts', (event) => {
  if (!isTrustedSender(event)) return [];
  return [...shortcutConflicts];
});

ipcMain.handle('myturn:set-always-on-top', (event, enabled) => {
  if (!isTrustedSender(event) || !mainWindow) return false;
  mainWindow.setAlwaysOnTop(Boolean(enabled), 'floating');
  return mainWindow.isAlwaysOnTop();
});

ipcMain.handle('myturn:set-mini-bar', (event, enabled) => {
  if (!isTrustedSender(event) || !mainWindow) return false;
  if (enabled) {
    mainWindow.setSize(460, 320);
    mainWindow.setAlwaysOnTop(true, 'floating');
  } else {
    mainWindow.setSize(1180, 780);
    mainWindow.setAlwaysOnTop(false);
  }
  return Boolean(enabled);
});

app.whenReady().then(() => {
  createWindow();
  registerHotkeys();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
