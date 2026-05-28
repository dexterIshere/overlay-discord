const { app, BrowserWindow, ipcMain, screen, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const bot = require('./bot');
const { autoUpdater } = require('electron-updater');

let overlayWindow = null;
let configWindow = null;
let connected = false;

// ─── Auto-updater setup ───────────────────────────────────────────────────────

function setupAutoUpdater() {
  // Pas de popup automatique, on gère tout manuellement
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  // Vérifie silencieusement au démarrage (après 3s pour laisser l'app se charger)
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 3000);

  // Mise à jour disponible → notifier l'interface
  autoUpdater.on('update-available', (info) => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:available', {
        version: info.version,
        releaseDate: info.releaseDate
      });
    }
  });

  // Pas de mise à jour
  autoUpdater.on('update-not-available', () => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:up-to-date', {
        version: app.getVersion()
      });
    }
  });

  // Progression du téléchargement
  autoUpdater.on('download-progress', (progress) => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:progress', {
        percent: Math.round(progress.percent),
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond
      });
    }
  });

  // Téléchargement terminé → demander confirmation de redémarrage
  autoUpdater.on('update-downloaded', (info) => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:downloaded', {
        version: info.version
      });
    }
  });

  // Erreur de mise à jour (réseau, GitHub indisponible…)
  autoUpdater.on('error', (err) => {
    console.error('[Updater] Erreur:', err.message);
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:error', { message: err.message });
    }
  });
}

// IPC : l'utilisateur clique "Redémarrer maintenant"
ipcMain.handle('updater:install', () => {
  autoUpdater.quitAndInstall();
});

// IPC : vérification manuelle
ipcMain.handle('updater:check', async () => {
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// IPC : version actuelle
ipcMain.handle('updater:version', () => app.getVersion());

// ─── Config persistence ───────────────────────────────────────────────────────

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
  } catch (_) {}
  return {
    token: '',
    channelId: '',
    duration: 6,
    position: 'top-right',
    opacity: 90,
    muteVideos: false
  };
}

function saveConfig(cfg) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  } catch (e) {
    console.error('Failed to save config:', e.message);
  }
}

// ─── Overlay window ───────────────────────────────────────────────────────────

function createOverlay() {
  const { bounds } = screen.getPrimaryDisplay();

  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false // allow loading Discord CDN media (images/videos)
    }
  });

  overlayWindow.loadFile('overlay.html');
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');

  overlayWindow.on('blur', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  });
}

// ─── Config / control window ──────────────────────────────────────────────────

function createConfigWindow() {
  configWindow = new BrowserWindow({
    width: 540,
    height: 720,
    minWidth: 540,
    minHeight: 720,
    title: 'Discord Overlay',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  configWindow.loadFile('config.html');
  configWindow.setMenuBarVisibility(false);
}

// ─── IPC handlers ─────────────────────────────────────────────────────────────

function setupIPC() {
  ipcMain.handle('config:load', () => loadConfig());

  ipcMain.handle('bot:connect', async (_event, cfg) => {
    saveConfig(cfg);

    // Stop existing bot if running
    if (connected) {
      try { await bot.stop(); } catch (_) {}
      connected = false;
    }

    try {
      await bot.start(cfg.token, cfg.channelId, (msg) => {
        const payload = {
          message: msg,
          duration: cfg.duration * 1000,
          position: cfg.position,
          opacity: cfg.opacity / 100,
          muteVideos: cfg.muteVideos
        };

        if (overlayWindow && !overlayWindow.isDestroyed()) {
          overlayWindow.webContents.send('overlay:message', payload);
        }
        if (configWindow && !configWindow.isDestroyed()) {
          configWindow.webContents.send('log:message', msg);
        }
      });

      connected = true;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('bot:disconnect', async () => {
    if (connected) {
      try { await bot.stop(); } catch (_) {}
      connected = false;
    }
    return { ok: true };
  });

  ipcMain.handle('bot:status', () => connected);
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  createOverlay();
  createConfigWindow();
  setupIPC();
  setupAutoUpdater();
});

app.on('before-quit', async () => {
  if (connected) {
    try { await bot.stop(); } catch (_) {}
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
