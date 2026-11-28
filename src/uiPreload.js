'use strict';
// Preload for the browser's own toolbar/tab strip (ui/index.html).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ui', {
  send: (name, ...args) => ipcRenderer.send('ui:' + name, ...args),
  invoke: (name, ...args) => ipcRenderer.invoke('ui:' + name, ...args),
  on: (name, fn) => ipcRenderer.on('ui:' + name, (_e, ...a) => fn(...a)),
});
