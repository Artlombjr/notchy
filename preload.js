'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (channel) => (cb) => ipcRenderer.on(channel, (e, data) => cb(data));

contextBridge.exposeInMainWorld('notchy', {
  init: () => ipcRenderer.invoke('init'),
  onBridge: on('bridge'),
  onStats: on('stats'),
  alertClaim: (key) => ipcRenderer.invoke('alert-claim', key),
  onVisibility: on('visibility'),
  onHover: on('hover'),
  onSettings: on('settings'),
  onThin: on('thin'),
  onAiUsage: on('ai-usage'),
  onUsageTime: on('usage-time'),
  onAiPeek: on('ai-peek'),
  onCal: on('cal'),
  calRefresh: (force) => ipcRenderer.send('cal-refresh', !!force),
  calSignIn: () => ipcRenderer.invoke('cal-sign-in'),
  calCancelSignIn: () => ipcRenderer.send('cal-cancel-sign-in'),
  calSignOut: () => ipcRenderer.invoke('cal-sign-out'),
  calChooseClient: () => ipcRenderer.invoke('cal-choose-client'),
  calCreate: (ev) => ipcRenderer.invoke('cal-create', ev),
  calOpenEvent: (id) => ipcRenderer.send('cal-open-event', String(id || '')),
  calOpenSetup: (key) => ipcRenderer.send('cal-open-setup', String(key || '')),
  calForm: (v) => ipcRenderer.send('cal-form', !!v),
  todayGet: (d) => ipcRenderer.invoke('today:get', d),
  todayAdd: (t) => ipcRenderer.invoke('today:add', t),
  todayToggle: (id) => ipcRenderer.invoke('today:toggle', id),
  todayRemove: (id) => ipcRenderer.invoke('today:remove', id),
  todayClearDone: () => ipcRenderer.invoke('today:clearDone'),
  todaySetNotes: (d, t) => ipcRenderer.invoke('today:setNotes', d, t),
  todaySummary: () => ipcRenderer.invoke('today:summary'),
  openNotifSettings: () => ipcRenderer.send('open-notif-settings'),
  dndPromptShown: () => ipcRenderer.send('dnd-prompt-shown'),
  sendCmd: (cmd) => ipcRenderer.send('bridge-cmd', cmd),
  mouseNear: () => ipcRenderer.send('mouse-near'),
  holdMouse: (v) => ipcRenderer.send('hold-mouse', !!v),
  setUiState: (s) => ipcRenderer.send('ui-state', s),
  saveSettings: (s) => ipcRenderer.send('save-settings', s),
  shelfAdd: (paths) => ipcRenderer.invoke('shelf-add', paths),
  shelfRemove: (p) => ipcRenderer.invoke('shelf-remove', p),
  shelfClear: () => ipcRenderer.invoke('shelf-clear'),
  shelfDrag: (p) => ipcRenderer.send('shelf-drag', p),
  pathFor: (file) => {
    try { return webUtils.getPathForFile(file); } catch (e) { return ''; }
  }
});
