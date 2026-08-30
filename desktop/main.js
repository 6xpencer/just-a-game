/**
 * OPERATION SANDSTORM — Electron desktop shell.
 *
 * The Electron main process IS a Node.js runtime, so both production
 * servers boot in-process (no child processes, no console windows):
 *   1. game-server.cjs — socket.io multiplayer relay on 127.0.0.1:31313
 *   2. server/server.js — the Next.js standalone server on 127.0.0.1:32123
 *
 * A single game window is then opened against the local server.
 * Solo mode never touches the network — fully offline play.
 * Multiplayer runs against the bundled local relay (same-machine / LAN).
 */
const { app, BrowserWindow, Menu, dialog } = require('electron');
const path = require('path');

const NEXT_PORT = 32123;
const MP_PORT = 31313;
const LOCAL_URL = `http://127.0.0.1:${NEXT_PORT}`;

process.env.NODE_ENV = 'production';
process.env.HOSTNAME = '127.0.0.1';
process.env.PORT = String(NEXT_PORT);
process.env.GAME_SERVER_PORT = String(MP_PORT);

// single instance — both servers own fixed local ports
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.setAppUserModelId('com.sandstorm.operation');

  function startServers() {
    // MP relay first so the multiplayer lobby is instantly reachable
    require(path.join(__dirname, 'game-server.cjs'));
    // Next.js standalone — require() boots it and listens on process.env.PORT
    require(path.join(__dirname, 'server', 'server.js'));
  }

  async function waitUntilReady(tries = 200) {
    for (let i = 0; i < tries; i++) {
      try {
        await fetch(LOCAL_URL, { method: 'HEAD' });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    throw new Error('The local game server did not start in time.');
  }

  function createWindow() {
    // no default menu = the stock Ctrl+W / Ctrl+Q accelerators never exist;
    // the game keeps its own in-page fullscreen + ESC pause behavior
    Menu.setApplicationMenu(null);

    const win = new BrowserWindow({
      width: 1280,
      height: 720,
      minWidth: 960,
      minHeight: 540,
      backgroundColor: '#0d0b08',
      title: 'Operation Sandstorm',
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });

    // keep navigation inside the game, block external popups
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith(LOCAL_URL)) e.preventDefault();
    });

    win.once('ready-to-show', () => win.show());
    win.loadURL(LOCAL_URL);
  }

  app.whenReady().then(async () => {
    try {
      startServers();
      await waitUntilReady();
      createWindow();
    } catch (err) {
      dialog.showErrorBox('Operation Sandstorm', String(err?.message ?? err));
      app.quit();
    }
  });

  app.on('window-all-closed', () => app.quit());
}
