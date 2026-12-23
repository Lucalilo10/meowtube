const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const http = require('node:http');

const PORT = 3000;
const APP_URL = `http://localhost:${PORT}/#/`;

// Only one Meowtube window at a time
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// server.js reads process.env.PORT, so set it before requiring it
process.env.PORT = String(PORT);

let win = null;

// Resolves true if something answers on our port
function ping() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: PORT, path: '/', timeout: 3000 },
      (res) => { res.resume(); resolve(true); }
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

async function waitForServer(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await ping()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f0f0f',
    autoHideMenuBar: true,
    title: 'Meowtube',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Links to other sites open in the normal browser, not inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://localhost:${PORT}`)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  // F12 = DevTools, F5 / Ctrl+R = reload (the default menu is removed)
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12') win.webContents.toggleDevTools();
    else if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
      win.webContents.reload();
      e.preventDefault();
    }
  });

  win.loadURL(APP_URL);
  win.on('closed', () => { win = null; });
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  try {
    // If the server is already running (e.g. via "npm start"), just reuse it.
    if (!(await ping())) {
      require('./server.js'); // starts Express in this same process
      if (!(await waitForServer())) throw new Error(`Server did not start on port ${PORT}`);
    }
    createWindow();
  } catch (err) {
    dialog.showErrorBox('Meowtube failed to start', String((err && err.stack) || err));
    app.quit();
  }
});

app.on('window-all-closed', async () => {
  // Clear the Discord activity and close the pipe before exiting (bounded wait).
  try { await require('./lib/presence').shutdown(); } catch {}
  app.quit();
});