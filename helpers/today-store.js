'use strict';
// Notchy "Today" module - main-process store. No dependencies.
const fs = require('fs');
const path = require('path');

const RETENTION_DAYS = 90;
let file = null, tmpFile = null, data = { todos: [], notes: {} };
let timer = null, dirty = false;

function pad(n) { return String(n).padStart(2, '0'); }
function dateStr(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function today() { return dateStr(new Date()); }
function validDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
function cutoff() { const d = new Date(); d.setDate(d.getDate() - RETENTION_DAYS); return dateStr(d); }
function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

function load() {
  data = { todos: [], notes: {} };
  if (!file) return;
  let raw = null;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  try {
    const j = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('bad shape');
    if (Array.isArray(j.todos)) {
      data.todos = j.todos.filter(t => t && typeof t.text === 'string' && validDate(t.date)).map(t => ({
        id: String(t.id || newId()), text: t.text.slice(0, 300), done: !!t.done, date: t.date,
        doneAt: t.done && t.doneAt ? t.doneAt : null
      }));
    }
    if (j.notes && typeof j.notes === 'object') {
      for (const k of Object.keys(j.notes)) if (validDate(k) && typeof j.notes[k] === 'string') data.notes[k] = j.notes[k];
    }
  } catch (e) {
    try { fs.renameSync(file, path.join(path.dirname(file), 'today.corrupt-' + Date.now() + '.json')); } catch (e2) {}
    data = { todos: [], notes: {} };
    return;
  }
  const c = cutoff();
  const before = data.todos.length + Object.keys(data.notes).length;
  data.todos = data.todos.filter(t => !(t.done && t.date < c));
  for (const k of Object.keys(data.notes)) if (k < c) delete data.notes[k];
  if (data.todos.length + Object.keys(data.notes).length !== before) schedule();
}

function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!dirty || !file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmpFile, JSON.stringify(data), 'utf8');
    fs.renameSync(tmpFile, file);
    dirty = false;
  } catch (e) { /* keep dirty, retry on next change */ }
}
function schedule() {
  dirty = true;
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, 300);
}

function view(dStr) {
  const t = today();
  const date = validDate(dStr) ? dStr : t;
  const isToday = date === t;
  let items;
  if (isToday) {
    items = data.todos.filter(x => x.date === t || (x.date < t && (!x.done || (x.doneAt && dateStr(new Date(x.doneAt)) === t))));
  } else {
    items = data.todos.filter(x => x.date === date);
  }
  items = items.map(x => {
    const o = { id: x.id, text: x.text, done: x.done };
    if (isToday && x.date < t) o.from = x.date;
    return o;
  });
  // open first (carried-over before new, oldest first), done after
  items = items.map((o, i) => [o, i]).sort((a, b) => (a[0].done - b[0].done) || (a[1] - b[1])).map(p => p[0]);
  const doneCount = items.filter(x => x.done).length;
  return { date, isToday, todos: items, notes: data.notes[date] || '', doneCount, total: items.length };
}

function register(ipcMain, userDataDir) {
  file = path.join(userDataDir, 'today.json');
  tmpFile = file + '.tmp';
  load();
  ipcMain.handle('today:get', (_e, d) => view(d || null));
  ipcMain.handle('today:add', (_e, text) => {
    text = String(text == null ? '' : text).trim().slice(0, 300);
    if (text) { data.todos.push({ id: newId(), text, done: false, date: today(), doneAt: null }); schedule(); }
    return view(null);
  });
  ipcMain.handle('today:toggle', (_e, id) => {
    const t = data.todos.find(x => x.id === id);
    if (t) {
      t.done = !t.done; t.doneAt = t.done ? new Date().toISOString() : null;
      // finishing a carried-over item keeps its original date (per spec)
      schedule();
    }
    return view(null);
  });
  ipcMain.handle('today:remove', (_e, id) => {
    const n = data.todos.length;
    data.todos = data.todos.filter(x => x.id !== id);
    if (data.todos.length !== n) schedule();
    return view(null);
  });
  ipcMain.handle('today:clearDone', () => {
    const t = today();
    const shown = view(null).todos.filter(x => x.done).map(x => x.id);
    const set = new Set(shown);
    data.todos = data.todos.filter(x => !set.has(x.id));
    if (set.size) schedule();
    return view(null);
  });
  ipcMain.handle('today:setNotes', (_e, d, text) => {
    if (!validDate(d)) return { ok: false };
    text = String(text == null ? '' : text).slice(0, 20000);
    if (text) data.notes[d] = text; else delete data.notes[d];
    schedule();
    return { ok: true };
  });
  ipcMain.handle('today:summary', () => ({ open: view(null).todos.filter(x => !x.done).length }));
  try { require('electron').app.on('before-quit', flush); } catch (e) {}
  process.on('exit', flush);
}

module.exports = { register, flush };
