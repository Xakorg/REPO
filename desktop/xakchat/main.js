/**
 * Xakteir Chat — desktop shell
 * ───────────────────────────────────────────────────────────────────────────
 * A deliberately thin Electron app: it embeds Chromium and points it at the
 * online Xakteir Chat. There is no re-implemented UI here — the exact same
 * web app runs inside the frame, so it stays in lock-step with the browser
 * build.
 *
 * The only things this shell adds on top of the web app are:
 *   1. It stays resident in the tray, so the Firestore listeners keep running
 *      and messages arrive while the window is hidden  → "online messages".
 *   2. A polished, always-on-top quick-reply card (plus a native OS toast)
 *      that lets you answer a message without opening the full window.
 *
 * The web app talks to this shell through `window.xakchat` (see preload.js),
 * and the quick-reply card talks through `window.quickReplyHost`.
 */

const {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  shell,
  screen,
  Notification,
  nativeImage,
} = require('electron');
const path = require('path');
const fs = require('fs');

// Where the embedded browser points. Override with XAK_CHAT_URL at runtime
// (e.g. http://localhost:9002/chat during development).
const CHAT_URL = process.env.XAK_CHAT_URL || 'https://suite.xakteir.com/chat';

let mainWindow = null;
let replyWindow = null;
let tray = null;
let isQuitting = false;
let lastNotification = null;

// ───────────────────────────────────────────────────────────────────────────
// Helpers
// ───────────────────────────────────────────────────────────────────────────

function resolveIcon() {
  const candidates = [
    path.join(__dirname, 'icon.ico'),
    path.join(__dirname, '..', '..', 'public', 'favicon.ico'),
    path.join(process.resourcesPath || '', 'icon.ico'),
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

function isSameOriginAsChat(url) {
  try {
    return new URL(url).origin === new URL(CHAT_URL).origin;
  } catch {
    return false;
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Main window (the embedded browser)
// ───────────────────────────────────────────────────────────────────────────

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    show: false,
    backgroundColor: '#0b0b12',
    title: 'Xakteir Chat',
    autoHideMenuBar: true,
    icon: resolveIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });

  mainWindow.loadURL(CHAT_URL);

  mainWindow.once('ready-to-show', () => mainWindow.show());

  // Anything that isn't the chat itself opens in the user's real browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameOriginAsChat(url)) return { action: 'allow' };
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Closing the window hides it to the tray instead of quitting, which is what
  // keeps us "online" and able to receive messages.
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showMainWindow() {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ───────────────────────────────────────────────────────────────────────────
// Quick-reply card
// ───────────────────────────────────────────────────────────────────────────

function createReplyWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 384;
  const height = 224;

  replyWindow = new BrowserWindow({
    width,
    height,
    x: workArea.x + workArea.width - width - 18,
    y: workArea.y + workArea.height - height - 18,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  replyWindow.loadFile(path.join(__dirname, 'quick-reply.html'));
  replyWindow.on('closed', () => {
    replyWindow = null;
  });

  return replyWindow;
}

function pushToReplyWindow(payload) {
  const win = replyWindow;
  if (!win || win.isDestroyed()) return;
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send('xakchat:notification', payload);
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
}

function showQuickReply(payload) {
  lastNotification = payload;
  const win = replyWindow && !replyWindow.isDestroyed() ? replyWindow : createReplyWindow();
  pushToReplyWindow(payload);
  win.setAlwaysOnTop(true, 'screen-saver');

  if (win.isVisible()) return;
  // Show without stealing focus; the user clicks the card to reply.
  win.setPosition(
    screen.getPrimaryDisplay().workArea.x +
      screen.getPrimaryDisplay().workArea.width -
      win.getBounds().width -
      18,
    screen.getPrimaryDisplay().workArea.y +
      screen.getPrimaryDisplay().workArea.height -
      win.getBounds().height -
      18
  );
  win.showInactive();
  win.show();
}

// ───────────────────────────────────────────────────────────────────────────
// Tray
// ───────────────────────────────────────────────────────────────────────────

function createTray() {
  const icon = resolveIcon();
  tray = new Tray(icon ? nativeImage.createFromPath(icon) : nativeImage.createEmpty());
  tray.setToolTip('Xakteir Chat — online');

  const menu = Menu.buildFromTemplate([
    { label: 'Open Xakteir Chat', click: showMainWindow },
    { label: 'Stay online in tray', type: 'checkbox', checked: true, enabled: false },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
}

// ───────────────────────────────────────────────────────────────────────────
// IPC — the web app → shell
// ───────────────────────────────────────────────────────────────────────────

ipcMain.on('xakchat:notify', (_event, payload) => {
  if (!payload) return;

  // 1. The polished in-app card with inline reply.
  showQuickReply(payload);

  // 2. A native OS toast so it also lands in the Action Center.
  try {
    if (Notification.isSupported()) {
      const toast = new Notification({
        title: payload.title || 'Xakteir Chat',
        body: payload.body || '',
        icon: resolveIcon(),
      });
      toast.on('click', showMainWindow);
      toast.show();
    }
  } catch {
    /* notifications unavailable — the card still works */
  }
});

ipcMain.on('xakchat:quick-reply-submit', (_event, payload) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('xakchat:quick-reply', payload);
  }
  if (replyWindow && !replyWindow.isDestroyed()) replyWindow.hide();
});

ipcMain.on('xakchat:quick-reply-close', () => {
  if (replyWindow && !replyWindow.isDestroyed()) replyWindow.hide();
});

ipcMain.on('xakchat:open-app', () => showMainWindow());

ipcMain.handle('xakchat:get-notification', () => lastNotification);

ipcMain.handle('xakchat:open-external', async (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
    return { success: true };
  }
  return { success: false, error: 'Invalid URL' };
});

// ───────────────────────────────────────────────────────────────────────────
// Lifecycle
// ───────────────────────────────────────────────────────────────────────────

app.setAppUserModelId('com.xakteir.chat');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(() => {
    createMainWindow();
    createReplyWindow();
    createTray();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
      else showMainWindow();
    });
  });

  // Keep running in the tray even when the window is closed.
  app.on('window-all-closed', () => {
    if (process.platform === 'darwin') return;
    // Intentionally do not quit — the tray keeps us online.
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });
}
