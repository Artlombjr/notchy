'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('harnessApi', {
  todayGet: (d) => ipcRenderer.invoke('today:get', d),
  todayAdd: (t) => ipcRenderer.invoke('today:add', t),
  todayToggle: (id) => ipcRenderer.invoke('today:toggle', id),
  todayRemove: (id) => ipcRenderer.invoke('today:remove', id),
  todayClearDone: () => ipcRenderer.invoke('today:clearDone'),
  todaySetNotes: (d, t) => ipcRenderer.invoke('today:setNotes', d, t),
  requestTyping: (on) => console.log('requestTyping', on)
});
