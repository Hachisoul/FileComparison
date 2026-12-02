'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('bulk', {
  pick: (side, mode) => ipcRenderer.invoke('pick', side, mode),
  sourceFromPaths: (paths) => ipcRenderer.invoke('source-from-paths', paths),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return null;
    }
  },
  compare: (left, right, opts) => ipcRenderer.invoke('compare', left, right, opts),
  detail: (id) => ipcRenderer.invoke('detail', id),
  pdfBytes: (id, side) => ipcRenderer.invoke('pdf-bytes', id, side),
  setVisual: (id, visual) => ipcRenderer.invoke('set-visual', id, visual),
  binaryDetail: (id) => ipcRenderer.invoke('binary-detail', id),
  compareText: (a, b, opts) => ipcRenderer.invoke('compare-text', a, b, opts),
  exportCsv: () => ipcRenderer.invoke('export-csv'),
  reveal: (p) => ipcRenderer.invoke('open-path', p),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, p) => cb(p)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action) => cb(action)),
});
