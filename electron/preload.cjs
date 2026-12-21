const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('folioDesktop', {
  openPdf: () => ipcRenderer.invoke('open-pdf'),
  savePdf: (bytes, opts) => ipcRenderer.invoke('save-pdf', bytes, opts),
  setDirty: (dirty) => ipcRenderer.send('set-dirty', dirty),
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || undefined; } catch { return undefined; }
  },
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, file) => cb(file)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
  ready: () => ipcRenderer.send('ready'),
});
