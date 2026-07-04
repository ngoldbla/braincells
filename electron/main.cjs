/**
 * Electron main process for the Brain Cells desktop app.
 *
 * The app is the unmodified static export (`out/`) served from an embedded
 * localhost HTTP server (see static-server.cjs) and loaded into a Chromium
 * window. Electron's bundled Chromium is what makes on-device WebLLM (WebGPU)
 * reliable across macOS, Windows, and Linux.
 */
const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');
const { startStaticServer } = require('./static-server.cjs');

// WebGPU is required by WebLLM's on-device models. Modern Chromium exposes it on
// macOS/Windows out of the box; Linux frequently needs these switches to surface
// a WebGPU adapter. Harmless where WebGPU already works.
app.commandLine.appendSwitch('enable-unsafe-webgpu');
app.commandLine.appendSwitch('enable-features', 'Vulkan');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

// Packaged builds ship the export via extraResources (real files on disk under
// resourcesPath/out). In dev we serve the project's ./out.
const STATIC_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, 'out')
  : path.join(__dirname, '..', 'out');

let mainWindow = null;
let serverHandle = null;
let appOrigin = null;

function isAppOrigin(url) {
  try {
    return new URL(url).origin === appOrigin;
  } catch {
    return false;
  }
}

/**
 * External links in the app open with target="_blank"/window.open — send those
 * to the system browser and never spawn a child Electron window. Top-level
 * navigations (will-navigate) are allowed to proceed in-window so the OpenRouter
 * OAuth redirect — and any identity-provider hop it makes — can complete and
 * return to the localhost callback.
 */
function applyNavigationPolicy(webContents) {
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !isAppOrigin(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#ffffff',
    title: 'Brain Cells',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  applyNavigationPolicy(mainWindow.webContents);
  mainWindow.loadURL(`${appOrigin}/`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Single-instance lock: focus the existing window instead of opening a second.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    serverHandle = await startStaticServer(STATIC_ROOT);
    appOrigin = serverHandle.origin;
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    if (serverHandle) serverHandle.server.close();
  });
}
