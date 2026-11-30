# Integrating the Today module

New files (already in place, do not edit): `helpers/today-store.js`, `renderer/today.js`, `renderer/today.css`.
Test harness only: `dev/today-harness*.{js,html}` (not needed by the app).

## 1. index.html
In `<head>` after style.css:
```html
<link rel="stylesheet" href="today.css">
```
Before `app.js` (CSP is `script-src 'self'`, so no inline script):
```html
<script src="today.js"></script>
```
Tab button (inside `.tabs`, e.g. before the shelf tab; the optional badge shows open count):
```html
<button class="tab" data-tab="today" title="Today">
  <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/></svg>
  <span class="badge" id="todayBadge"></span>
</button>
```
Page (inside `.x-body`). The existing `.page` rules apply (`display:none` / `.active{display:grid}`); the module fills 100% of it:
```html
<section class="page" id="p-today"><div id="todayHost" style="width:100%;height:100%"></div></section>
```
`.page.active` is `display:grid`; if the single child does not stretch, add `#p-today.active{display:block}`.
The module's root is `.today-root` (grid, 11fr / 9fr columns, fills 100% width/height of the host; designed for ~500x170).

## 2. preload.js (add to the exposed object)
```js
todayGet:       (d)    => ipcRenderer.invoke('today:get', d),
todayAdd:       (t)    => ipcRenderer.invoke('today:add', t),
todayToggle:    (id)   => ipcRenderer.invoke('today:toggle', id),
todayRemove:    (id)   => ipcRenderer.invoke('today:remove', id),
todayClearDone: ()     => ipcRenderer.invoke('today:clearDone'),
todaySetNotes:  (d, t) => ipcRenderer.invoke('today:setNotes', d, t),
todaySummary:   ()     => ipcRenderer.invoke('today:summary'),
```
(`calForm: (v) => ipcRenderer.send('cal-form', !!v)` already exists and is what requestTyping uses.)

## 3. main.js
Near the top (after `app`/`ipcMain` are available):
```js
const todayStore = require('./helpers/today-store');
```
After `app.whenReady()` (or anywhere `app.getPath` works, once, before the window loads):
```js
todayStore.register(ipcMain, app.getPath('userData'));
```
`register` writes `<userData>\today.json` atomically (debounced 300 ms) and flushes on app `before-quit` and process `exit`.
Handlers: `today:get today:add today:toggle today:remove today:clearDone today:setNotes today:summary`.

## 4. renderer/app.js
```js
let todayInst = null;
const todayApi = {
  todayGet: d => window.notchy.todayGet(d), todayAdd: t => window.notchy.todayAdd(t),
  todayToggle: id => window.notchy.todayToggle(id), todayRemove: id => window.notchy.todayRemove(id),
  todayClearDone: () => window.notchy.todayClearDone(), todaySetNotes: (d, t) => window.notchy.todaySetNotes(d, t),
  requestTyping: on => window.notchy.calForm(on)      // same mechanism the calendar form uses (setFormOpen in main.js)
};
// once, at startup:
todayInst = window.NotchyToday.mount(document.getElementById('todayHost'), todayApi);
// in the tab-switch code, when tab === 'today':  todayInst.onShow();
// when leaving the tab or collapsing the panel while typing: document.activeElement.blur() (this triggers requestTyping(false))
```
(Replace `window.notchy` with whatever name preload.js exposes.)

### Typing / focus
Notchy's window is normally non-focusable. The module calls `api.requestTyping(true)` on mousedown/focus of the input or notes
box and `requestTyping(false)` ~150 ms after blur / Esc (debounced so jumping between the two fields does not flicker).
Mapping it to `calForm` -> `setFormOpen()` makes the window focusable + non-click-through while typing. Make sure the panel does
not auto-collapse while `formOpen` is true (main.js line ~253 already treats `formOpen` as "held"). Also blur the field when the
tab is switched or the panel closes so `requestTyping(false)` fires. Pending notes are saved on blur (flushNotes), so no data is lost.
The module stops propagation of keydown from its two fields so global key handlers do not see typed characters.

## 5. Optional: open-count pill / badge
```js
async function updateTodayBadge() {
  const { open } = await window.notchy.todaySummary();
  const b = document.getElementById('todayBadge');
  b.textContent = open; b.classList.toggle('on', open > 0);
}
```
Call it at startup, on each `todayInst` change (e.g. after `onShow`/tab leave) and every few minutes (carry-over changes at midnight).
`today:summary` returns `{ open }` = unfinished tasks for today including carried-over ones.

## Behaviour notes
- Dates are local (YYYY-MM-DD). Unfinished tasks from earlier days show in today's list with a "from Tue" tag (stored date unchanged).
  If a carried-over task is ticked today it stays visible today (by `doneAt`) and then belongs to its original day afterwards.
- Retention: notes and finished tasks older than 90 days are dropped on load.
- Corrupt `today.json` is renamed `today.corrupt-<ts>.json` and a fresh one started.
- Notes column: ‹ › browse other days (past and future), editable; "Today" pill returns.
- Max 300 chars per task, 20000 per day of notes.
- Clicking a task's text or its circle toggles it; the x on hover deletes.
