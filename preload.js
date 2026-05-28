const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // La config
  loadConfig: () => ipcRenderer.invoke('config:load'),
  saveConfig: (cfg) => ipcRenderer.invoke('config:save', cfg),

  // Le contrôle du bot
  connect: (cfg) => ipcRenderer.invoke('bot:connect', cfg),
  disconnect: () => ipcRenderer.invoke('bot:disconnect'),
  status: () => ipcRenderer.invoke('bot:status'),

  // L'auto-update
  updaterVersion: () => ipcRenderer.invoke('updater:version'),
  updaterCheck:   () => ipcRenderer.invoke('updater:check'),
  updaterInstall: () => ipcRenderer.invoke('updater:install'),
  onUpdaterAvailable:  (cb) => ipcRenderer.on('updater:available',  (_, d) => cb(d)),
  onUpdaterUpToDate:   (cb) => ipcRenderer.on('updater:up-to-date', (_, d) => cb(d)),
  onUpdaterProgress:   (cb) => ipcRenderer.on('updater:progress',   (_, d) => cb(d)),
  onUpdaterDownloaded: (cb) => ipcRenderer.on('updater:downloaded', (_, d) => cb(d)),
  onUpdaterError:      (cb) => ipcRenderer.on('updater:error',      (_, d) => cb(d)),

  // Les events : du main vers le renderer
  onOverlayMessage: (cb) => ipcRenderer.on('overlay:message', (_, data) => cb(data)),
  onLogMessage:     (cb) => ipcRenderer.on('log:message',     (_, msg)  => cb(msg)),
  onBotState:       (cb) => ipcRenderer.on('bot:state',       (_, s)    => cb(s)),

  // La taille de l'overlay (renderer → main) : ça pilote la taille de la fenêtre + si elle est visible
  overlaySetContentSize: (data) => ipcRenderer.send('overlay:set-content-size', data)
});
