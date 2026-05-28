const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Config
  loadConfig: () => ipcRenderer.invoke('config:load'),

  // Bot control
  connect: (cfg) => ipcRenderer.invoke('bot:connect', cfg),
  disconnect: () => ipcRenderer.invoke('bot:disconnect'),
  status: () => ipcRenderer.invoke('bot:status'),

  // Events: main → renderer
  onOverlayMessage: (cb) => ipcRenderer.on('overlay:message', (_, data) => cb(data)),
  onLogMessage: (cb) => ipcRenderer.on('log:message', (_, msg) => cb(msg))
});
