const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('myturnDesktop', {
  isDesktop: true,
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('myturn:set-always-on-top', Boolean(enabled)),
  setMiniBar: (enabled) => ipcRenderer.invoke('myturn:set-mini-bar', Boolean(enabled)),
  getShortcutConflicts: () => ipcRenderer.invoke('myturn:get-shortcut-conflicts'),
  onHotkey: (callback) => {
    const handler = (_evt, payload) => callback(payload);
    ipcRenderer.on('myturn:hotkey', handler);
    return () => ipcRenderer.removeListener('myturn:hotkey', handler);
  },
});
