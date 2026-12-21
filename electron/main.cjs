// EraPDF — desktop shell. Licensed under AGPL-3.0-or-later (see LICENSE). Serves the built web app from a private app://
// scheme and blocks every network request, so documents stay on this computer.
const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, net, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const DIST = path.join(__dirname, '..', 'dist');
const SCHEME = 'app';
const ORIGIN = `${SCHEME}://erapdf`;

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let dirty = false;
let rendererReady = false;
const pendingFiles = [];

const pdfArg = (argv) => argv.slice(1).find((a) => /\.pdf$/i.test(a) && !a.startsWith('--'));

async function readPdf(filePath) {
  const bytes = await fs.readFile(filePath);
  return { name: path.basename(filePath), path: filePath, bytes: new Uint8Array(bytes) };
}

async function sendFile(filePath) {
  if (!filePath) return;
  if (!rendererReady) return pendingFiles.push(filePath);
  try {
    win.webContents.send('open-file', await readPdf(filePath));
  } catch (err) {
    dialog.showErrorBox('Could not open file', `${filePath}\n\n${err.message}`);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 760,
    minHeight: 520,
    title: 'EraPDF',
    backgroundColor: '#eceff4',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(`${ORIGIN}/index.html`);

  // No navigation away from the app, no pop-up windows.
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('close', (e) => {
    if (!dirty) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Discard changes', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'You have unsaved changes.',
      detail: 'Close EraPDF and discard them?',
    });
    if (choice !== 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; rendererReady = false; });
}

function buildMenu() {
  const send = (cmd) => () => win?.webContents.send('menu', cmd);
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { label: 'Close PDF', accelerator: 'CmdOrCtrl+W', click: send('close') },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'View',
      submenu: [{ role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }, { role: 'reload' }])],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle('open-pdf', async () => {
  const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (res.canceled || !res.filePaths[0]) return null;
  return readPdf(res.filePaths[0]);
});

ipcMain.handle('save-pdf', async (_e, bytes, opts = {}) => {
  let target = opts.path;
  if (!target) {
    const res = await dialog.showSaveDialog(win, {
      defaultPath: opts.name || 'document.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (res.canceled || !res.filePath) return null;
    target = /\.pdf$/i.test(res.filePath) ? res.filePath : `${res.filePath}.pdf`;
  }
  // write to a temp file first so a failed save never corrupts the original
  const tmp = `${target}.erapdf-tmp`;
  await fs.writeFile(tmp, Buffer.from(bytes));
  await fs.rename(tmp, target);
  return { name: path.basename(target), path: target };
});

ipcMain.on('set-dirty', (_e, d) => { dirty = !!d; win?.setDocumentEdited?.(dirty); });
ipcMain.on('ready', () => {
  rendererReady = true;
  pendingFiles.splice(0).forEach(sendFile);
});

app.on('second-instance', (_e, argv) => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  sendFile(pdfArg(argv));
});

app.whenReady().then(() => {
  // Serve dist/ from app://erapdf/ with path-traversal protection.
  protocol.handle(SCHEME, (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    const rel = path.relative(DIST, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });

  // Offline by design: refuse any request that isn't the app itself.
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const ok = /^(app|data|blob|devtools|chrome-extension):/.test(details.url) || details.url.startsWith('file:');
    cb({ cancel: !ok });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  buildMenu();
  createWindow();
  const initial = pdfArg(process.argv);
  if (initial) pendingFiles.push(initial);
});

app.on('window-all-closed', () => app.quit());
