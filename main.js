const { app, BrowserWindow, ipcMain, screen, dialog, Tray, Menu, nativeImage } = require('electron');
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const bot = require('./bot');
const { autoUpdater } = require('electron-updater');


const OVERLAY_TITLE = 'Discord Overlay - Overlay Layer';

// Hyprland : on balance les windowrules pour que l'overlay reste épinglé (visible
// sur tous les workspaces), flottant, pas focusable et sans bordure. Faut le faire
// AVANT que la fenêtre s'affiche, donc on l'appelle avant createOverlay().
function findOverlayAddress() {
  try {
    const res = spawnSync('hyprctl', ['clients', '-j'], { encoding: 'utf8', timeout: 2000 });
    if (res.status !== 0 || !res.stdout) return null;
    const list = JSON.parse(res.stdout);
    const match = list.find((c) => c.title === OVERLAY_TITLE);
    return match ? match.address : null;
  } catch (_) {
    return null;
  }
}

function placeOverlayOnHyprland(x, y, w, h) {
  const addr = findOverlayAddress();
  if (!addr) {
    console.warn('[Overlay] hyprctl: fenêtre introuvable pour placement');
    return;
  }
  const target = `address:${addr}`;
  const r1 = spawnSync('hyprctl', ['dispatch', 'resizewindowpixel',
    `exact ${w} ${h},${target}`], { encoding: 'utf8', timeout: 2000 });
  const r2 = spawnSync('hyprctl', ['dispatch', 'movewindowpixel',
    `exact ${x} ${y},${target}`], { encoding: 'utf8', timeout: 2000 });
  if ((r1.stdout && r1.stdout.trim() !== 'ok') || (r2.stdout && r2.stdout.trim() !== 'ok')) {
    console.warn('[Overlay] hyprctl resize:', r1.stdout?.trim(), '/ move:', r2.stdout?.trim());
  }
}

function applyHyprlandRules() {
  if (process.platform !== 'linux') return;
  if (!process.env.HYPRLAND_INSTANCE_SIGNATURE) return;

  const title = OVERLAY_TITLE.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const rules = [
    `pin,title:^(${title})$`,
    `float,title:^(${title})$`,
    `nofocus,title:^(${title})$`,
    `noinitialfocus,title:^(${title})$`,
    `noborder,title:^(${title})$`,
    `noshadow,title:^(${title})$`,
    `rounding 0,title:^(${title})$`,
    `noblur,title:^(${title})$`
  ];
  for (const rule of rules) {
    try {
      spawnSync('hyprctl', ['keyword', 'windowrulev2', rule], { timeout: 2000, stdio: 'ignore' });
    } catch (_) {}
  }
}

// ─── Lecteur de .env (fait maison, zéro dépendance) ──────────────────────────
function loadDotEnv() {
  const candidates = [
    path.join(process.cwd(), '.env'),
    path.join(__dirname, '.env'),
    path.join(app.getPath('userData'), '.env')
  ];
  // AppImage : le .env est posé à côté du fichier .AppImage
  if (process.env.APPIMAGE) {
    candidates.unshift(path.join(path.dirname(process.env.APPIMAGE), '.env'));
  }
  // App packagée : le .env est posé à côté de l'exécutable
  if (app.isPackaged) {
    candidates.unshift(path.join(path.dirname(app.getPath('exe')), '.env'));
  }
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
        if (!m) continue;
        let val = m[2];
        if ((val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (process.env[m[1]] === undefined) process.env[m[1]] = val;
      }
    } catch (_) {}
  }
}
loadDotEnv();

let overlayWindow = null;
let configWindow = null;
let tray = null;
let connected = false;
let isQuitting = false;
let updaterTimer = null;

// On verrouille pour avoir qu'une seule instance — sinon on se retrouve avec des doublons zombies
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (configWindow && !configWindow.isDestroyed()) {
      if (configWindow.isMinimized()) configWindow.restore();
      configWindow.show();
      configWindow.focus();
    }
  });
}

// ─── Mise en place de l'auto-update ──────────────────────────────────────────

function setupAutoUpdater() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  // Sur Linux on coupe l'auto-update (l'AppImage est pas publié sur ce repo + ça risque de faire des zombies)
  if (process.platform === 'linux') return;

  updaterTimer = setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 3000);

  autoUpdater.on('update-available', (info) => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:available', {
        version: info.version,
        releaseDate: info.releaseDate
      });
    }
  });

  autoUpdater.on('update-not-available', () => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:up-to-date', {
        version: app.getVersion()
      });
    }
  });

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

  autoUpdater.on('update-downloaded', (info) => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:downloaded', {
        version: info.version
      });
    }
  });

  autoUpdater.on('error', (err) => {
    console.error('[Updater] Erreur:', err.message);
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.webContents.send('updater:error', { message: err.message });
    }
  });
}

ipcMain.handle('updater:install', () => {
  autoUpdater.quitAndInstall();
});

ipcMain.handle('updater:check', async () => {
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('updater:version', () => app.getVersion());

// ─── Sauvegarde de la config ─────────────────────────────────────────────────

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  let cfg = {
    token: '',
    channelId: '',
    duration: 6,
    position: 'top-right',
    opacity: 90,
    muteVideos: false
  };
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      cfg = { ...cfg, ...saved };
    }
  } catch (_) {}
  // Les variables d'env passent devant la config sauvegardée (pratique pour lancer sans interface / en script)
  if (process.env.DISCORD_TOKEN) cfg.token = process.env.DISCORD_TOKEN;
  if (process.env.CHANNEL_ID) cfg.channelId = process.env.CHANNEL_ID;
  return cfg;
}

function saveConfig(cfg) {
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  } catch (e) {
    console.error('Failed to save config:', e.message);
  }
}

// ─── La fenêtre de l'overlay ─────────────────────────────────────────────────

function createOverlay() {
  const { bounds } = screen.getPrimaryDisplay();

  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    title: OVERLAY_TITLE,
    show: false, // on démarre caché — on l'affiche juste quand y'a des messages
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
      webSecurity: false
    }
  });

  overlayWindow.loadFile('overlay.html');
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  // Plan B pour X11 / macOS (ça fait rien sous Wayland ; sous Hyprland c'est la règle "pin" au-dessus qui gère)
  try { overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (_) {}

  overlayWindow.on('blur', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  });
}

// ─── La fenêtre de config / contrôle ─────────────────────────────────────────

function createConfigWindow() {
  configWindow = new BrowserWindow({
    width: 540,
    height: 720,
    minWidth: 360,
    minHeight: 240,
    title: 'Discord Overlay',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  configWindow.loadFile('config.html');
  configWindow.setMenuBarVisibility(false);

  configWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      configWindow.hide();
    }
  });

  // Dès que le renderer est prêt, on lui envoie l'état actuel du bot (utile quand on rouvre depuis le tray)
  configWindow.webContents.on('did-finish-load', () => {
    broadcastBotState();
  });
}

// ─── L'icône dans le tray (barre système) ───────────────────────────────────

function createTray() {
  const iconPath = path.join(__dirname, 'icon.png');
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) {
    img = nativeImage.createEmpty();
  } else {
    img = img.resize({ width: 22, height: 22 });
  }

  tray = new Tray(img);
  tray.setToolTip('Discord Overlay');

  const buildMenu = () => Menu.buildFromTemplate([
    {
      label: connected ? 'Statut: connecté ✓' : 'Statut: déconnecté',
      enabled: false
    },
    { type: 'separator' },
    {
      label: 'Afficher la config',
      click: () => {
        if (configWindow && !configWindow.isDestroyed()) {
          configWindow.show();
          configWindow.focus();
        } else {
          createConfigWindow();
        }
      }
    },
    {
      label: connected ? 'Reconnecter' : 'Connecter',
      click: () => autoConnect()
    },
    {
      label: 'Déconnecter',
      enabled: connected,
      click: async () => {
        if (connected) {
          try { await bot.stop(); } catch (_) {}
          setConnected(false);
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quitter',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(buildMenu());

  tray.on('click', () => {
    if (configWindow && !configWindow.isDestroyed()) {
      configWindow.isVisible() ? configWindow.hide() : configWindow.show();
    }
  });

  tray._rebuild = () => tray.setContextMenu(buildMenu());
}

function refreshTray() {
  if (tray && tray._rebuild) tray._rebuild();
}

function broadcastBotState() {
  if (configWindow && !configWindow.isDestroyed()) {
    configWindow.webContents.send('bot:state', { connected });
  }
}

function setConnected(value) {
  connected = value;
  refreshTray();
  broadcastBotState();
}

// ─── Les handlers IPC ────────────────────────────────────────────────────────

function setupIPC() {
  ipcMain.handle('config:load', () => loadConfig());

  // La fenêtre de l'overlay fait pile la taille de son contenu : le renderer nous
  // donne la taille des cartes visibles, et on redimensionne/place la fenêtre pour
  // qu'elle tienne exactement dans le coin de l'écran choisi. Quand y'a aucune carte
  // (taille = 0), on cache la fenêtre comme ça elle bloque plus les clics.
  ipcMain.on('overlay:set-content-size', (_e, { width, height, position }) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;

    if (!width || !height) {
      if (overlayWindow.isVisible()) overlayWindow.hide();
      return;
    }

    const { bounds } = screen.getPrimaryDisplay();
    const pad = 20;
    const w = Math.min(Math.ceil(width),  bounds.width  - pad * 2);
    const h = Math.min(Math.ceil(height), bounds.height - pad * 2);

    let x, y;
    switch (position) {
      case 'top-left':
        x = bounds.x + pad;
        y = bounds.y + pad;
        break;
      case 'bottom-right':
        x = bounds.x + bounds.width  - w - pad;
        y = bounds.y + bounds.height - h - pad;
        break;
      case 'bottom-left':
        x = bounds.x + pad;
        y = bounds.y + bounds.height - h - pad;
        break;
      case 'top-right':
      default:
        x = bounds.x + bounds.width - w - pad;
        y = bounds.y + pad;
        break;
    }

    overlayWindow.setBounds({ x, y, width: w, height: h });

    const wasHidden = !overlayWindow.isVisible();
    if (wasHidden) {
      overlayWindow.showInactive();
      overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    }

    // Wayland/Hyprland ignore la position demandée par xdg-toplevel et centre
    // les fenêtres flottantes par défaut. On force le placement via hyprctl,
    // ciblé par adresse Wayland (plus fiable que le matching par titre).
    if (process.env.HYPRLAND_INSTANCE_SIGNATURE) {
      // On laisse à Hyprland le temps de mapper la fenêtre si elle vient juste d'être montrée
      const delay = wasHidden ? 80 : 0;
      setTimeout(() => placeOverlayOnHyprland(x, y, w, h), delay);
    }
  });

  ipcMain.handle('config:save', (_event, cfg) => {
    saveConfig(cfg);
    return { ok: true };
  });

  ipcMain.handle('bot:connect', async (_event, cfg) => {
    saveConfig(cfg);

    if (connected) {
      try { await bot.stop(); } catch (_) {}
      setConnected(false);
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

      setConnected(true);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('bot:disconnect', async () => {
    if (connected) {
      try { await bot.stop(); } catch (_) {}
      setConnected(false);
    }
    return { ok: true };
  });

  ipcMain.handle('bot:status', () => connected);
}

// ─── Cycle de vie de l'app ───────────────────────────────────────────────────

async function autoConnect() {
  const cfg = loadConfig();
  if (!cfg.token || !cfg.channelId) {
    console.log('[Bot] Auto-connect skipped: token/channelId manquants (config UI ou .env requis).');
    return;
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
    setConnected(true);
    console.log('[Bot] Auto-connect OK');
  } catch (err) {
    console.error('[Bot] Auto-connect failed:', err.message);
    setConnected(false);
  }
}

app.whenReady().then(() => {
  applyHyprlandRules();
  createTray();
  createOverlay();
  createConfigWindow();
  setupIPC();
  setupAutoUpdater();
  autoConnect();
});

let cleanupDone = false;

async function gracefulShutdown() {
  if (cleanupDone) return;
  cleanupDone = true;
  isQuitting = true;

  if (updaterTimer) { clearTimeout(updaterTimer); updaterTimer = null; }

  try { await bot.stop(); } catch (_) {}
  connected = false;

  if (tray) { try { tray.destroy(); } catch (_) {} tray = null; }

  for (const w of BrowserWindow.getAllWindows()) {
    try { w.removeAllListeners('close'); w.destroy(); } catch (_) {}
  }
}

app.on('before-quit', (e) => {
  if (cleanupDone) return;
  e.preventDefault();
  gracefulShutdown().finally(() => app.exit(0));
});

app.on('window-all-closed', () => {
  // On garde l'app vivante dans le tray (surtout pas de app.quit ici)
});

// On chope les erreurs fatales pour pas que le process traîne en zombie
process.on('uncaughtException', (err) => {
  console.error('[Fatal] uncaughtException:', err);
  gracefulShutdown().finally(() => app.exit(1));
});
process.on('unhandledRejection', (err) => {
  console.error('[Fatal] unhandledRejection:', err);
});
process.on('SIGINT', () => { gracefulShutdown().finally(() => app.exit(0)); });
process.on('SIGTERM', () => { gracefulShutdown().finally(() => app.exit(0)); });
