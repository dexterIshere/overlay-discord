const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const bot = require('./bot');

let overlayWindow = null;
let configWindow = null;
let connected = false;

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
});

app.on('before-quit', async () => {
  if (connected) {
    try { await bot.stop(); } catch (_) {}
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
