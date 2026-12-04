'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openDialog: () => ipcRenderer.invoke('dialog:open'),
  readFile: (filePath) => ipcRenderer.invoke('file:read', filePath),
  saveFile: (payload) => ipcRenderer.invoke('file:save', payload),
  confirmDiscard: (name) => ipcRenderer.invoke('confirm-discard', name),
  watchFiles: (paths) => ipcRenderer.send('watch:set', paths),
  peekFile: (p) => ipcRenderer.invoke('file:peek', p),
  onFileChanged: (cb) => ipcRenderer.on('file-changed', (_e, info) => cb(info)),
  getRecent: () => ipcRenderer.invoke('recent:list'),
  removeRecent: (p) => ipcRenderer.invoke('recent:remove', p),
  clearRecent: () => ipcRenderer.invoke('recent:clear'),
  setDirty: (dirty) => ipcRenderer.send('set-dirty', dirty),
  setTitle: (title) => ipcRenderer.send('set-title', title),
  closeConfirmed: () => ipcRenderer.send('close-confirmed'),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  openPath: (p) => ipcRenderer.send('open-path', p),
  reveal: (p) => ipcRenderer.send('reveal', p),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action) => cb(action)),
  onOpenDoc: (cb) => ipcRenderer.on('open-doc', (_e, doc) => cb(doc)),
  onRequestOpenPath: (cb) => ipcRenderer.on('request-open-path', (_e, p) => cb(p)),
});
