'use strict';
// Notchy - main process. Creates the window, the tray icon, talks to the
// Windows helper (helpers/winbridge.ps1),
// talks to Google Calendar (helpers\gcal.js) and collects system stats.

const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, shell, dialog, safeStorage, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');
const { createGcal } = require('./helpers/gcal.js');
const todayStore = require('./helpers/today-store.js');

// Pin the app identity before ready so userData is always %APPDATA%\notchy (never "Electron"),
// which keeps google-token.* / settings.json on a stable path across launches.
try { app.setName('notchy'); } catch (e) { /* ignore */ }
try { app.setPath('userData', path.join(app.getPath('appData'), 'notchy')); } catch (e) { /* ignore */ }

// Dev-only switches (NOTCHY_EXP=a,b) used while measuring. Not set in normal use.
const EXP = new Set(String(process.env.NOTCHY_EXP || '').split(',').filter(Boolean));
// Measured savings: software drawing (no hardware acceleration) uses about half the CPU for this tiny window,
// and the network service runs inside the main process instead of as an extra process (~10 MB).
if (!EXP.has('gpu')) app.disableHardwareAcceleration();
if (!EXP.has('nonetin')) app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');
// The (software) GPU work runs inside the main process too: one process less (~9 MB measured).
if (!EXP.has('nogpuin')) app.commandLine.appendSwitch('in-process-gpu');
// Windows would otherwise treat the pill as "covered" by other windows and switch its input window off.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion' + (EXP.has('nofeat') ? '' : ',MediaRouter,AutofillServerCommunication,HardwareMediaKeyHandling,SpellcheckService'));
// Dev aid for measuring memory: NOTCHY_SW="name=value;name2" adds Chromium switches (see README, developers).
for (const part of String(process.env.NOTCHY_SW || '').split(';').filter(Boolean)) {
  const i = part.indexOf('=');
  if (i < 0) app.commandLine.appendSwitch(part); else app.commandLine.appendSwitch(part.slice(0, i), part.slice(i + 1));
}

const WIN_W = 600;
const WIN_H = 270;
// Size of the visible shape per UI state (used to decide when the mouse is "on" Notchy).
const HIT = {
  collapsed: { w: 212, h: 36 },
  collapsedWide: { w: 312, h: 36 },
  peek: { w: 390, h: 76 },
  hud: { w: 332, h: 60 },
  thin: { w: 90, h: 6 }, // the slim line shown over a maximized window (see 'thin line' below)
  expanded: { w: 550, h: 246 }
};

// ---------------------------------------------------------------- battery saver
// "Battery saver" (setting: auto / always / off). Auto = on while the laptop runs on battery. When on, every timer slows down.
let onBattery = false;
let saver = false;
function computeSaver() {
  const m = settings.batterySaver;
  return m === 'always' ? true : m === 'off' ? false : onBattery;
}
const tune = {
  mouseFar: () => (uiState === 'thin' ? (saver ? 350 : 200) : saver ? 500 : 300), // ms between cursor checks while the cursor is far from the notch (thin line: a bit faster, it waits for a 300 ms rest)
  mouseNear: () => (saver ? 50 : 40),
  mouseOpen: () => (saver ? 150 : 100),
  statsOpen: () => (saver ? 3000 : 2000),
  statsClosed: () => (saver ? 20000 : 10000),
  topmost: () => (saver ? 30000 : 15000)
};

let win = null;
let tray = null;
let quitting = false;
let userHidden = false;
let fsActive = false; // full-screen app in front (Windows says so, or the foreground window is as big as the monitor)
let fsBridge = false;
let fgFull = false;
let fgCovering = false; // the foreground window covers the top of the primary screen (from the bridge)
let thin = false; // true while the collapsed pill should shrink to a slim line
let scaleF = 1; // display scale (1.5 = 150%), read when the window is placed
let dwellAt = 0; // when the cursor started resting on the thin line (0 = not resting)
const THIN_DWELL_MS = 300;
let uiState = 'collapsed';
let lastInside = false;
let ignoring = true;
let holdMouse = false; // true while a slider is being dragged (keeps the window listening even if the cursor leaves it)
let holdUntil = 0;
let nearUntil = 0; // the page saw the mouse over the window (forwarded move events): poll fast until then
let formOpen = false; // a text form is open (calendar event form): the window is focusable and never click-through

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => {
  userHidden = false;
  applyVisibility();
});

// Dev aid: NOTCHY_DEBUG=<file> appends state changes (ui state, click-through, thin line) to that file.
function dbg(msg) {
  const f = process.env.NOTCHY_DEBUG;
  if (!f) return;
  try { fs.appendFileSync(f, new Date().toISOString().slice(11, 23) + ' ' + msg + '\n'); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- storage
function storePath(name) {
  return path.join(app.getPath('userData'), name);
}
function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(storePath(name), 'utf8'));
  } catch (e) {
    return fallback;
  }
}
function writeJson(name, data) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(storePath(name), JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('Could not save ' + name, e.message);
  }
}

const DEFAULT_SETTINGS = { focus: 25, short: 5, long: 15, today: { date: '', count: 0 }, volumePopup: true, brightnessPopup: true, notifOnlyNotchy: true, shrinkOverFull: true, batterySaver: 'auto', openAtLogin: true };
let settings = Object.assign({}, DEFAULT_SETTINGS);

// ---------------------------------------------------------------- shelf
let shelfPaths = []; // plain list of file paths
const iconCache = new Map(); // path -> nativeImage

async function iconFor(p) {
  if (iconCache.has(p)) return iconCache.get(p);
  let img;
  try {
    img = await app.getFileIcon(p, { size: 'normal' });
  } catch (e) {
    img = null;
  }
  if (!img || img.isEmpty()) img = fallbackIcon();
  iconCache.set(p, img);
  return img;
}
function fallbackIcon() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    buf[i * 4] = 200; buf[i * 4 + 1] = 200; buf[i * 4 + 2] = 200; buf[i * 4 + 3] = 255;
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}
async function shelfItems() {
  const out = [];
  for (const p of shelfPaths) {
    const img = await iconFor(p);
    out.push({ path: p, name: path.basename(p) || p, icon: img.toDataURL() });
  }
  return out;
}
function saveShelf() {
  writeJson('shelf.json', { paths: shelfPaths });
}

// ---------------------------------------------------------------- window
function placeWindow() {
  if (!win) return;
  const b = screen.getPrimaryDisplay().bounds;
  win.setBounds({
    x: Math.round(b.x + (b.width - WIN_W) / 2),
    y: b.y,
    width: WIN_W,
    height: WIN_H
  });
  winBounds = win.getBounds();
  scaleF = screen.getPrimaryDisplay().scaleFactor || 1;
}

function createWindow() {
  win = new BrowserWindow({
    width: WIN_W,
    height: WIN_H,
    x: 0,
    y: 0,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false
    }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  placeWindow();
  setIgnore(true);
  ignoring = true;
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    placeWindow();
    win.showInactive();
  });
  win.on('closed', () => { win = null; });
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') { console.error('[renderer]', e.message); dbg('[renderer] ' + e.message); }
  });
  win.webContents.on('render-process-gone', (e, d) => console.error('Renderer gone:', d.reason));
}

// Click-through on/off. With the 'fwd' experiment the page still gets mouse-move events while click-through.
const FWD = EXP.has('fwd');
function setIgnore(v) {
  if (!win) return;
  if (v && FWD) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(!!v);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Typing: the window is normally NON-focusable (so Notchy never steals the keyboard). While a text form is open it becomes
// focusable and focused, stays click-through-free, and goes back to normal when the form closes. (Never win.hide() - see below.)
function setFormOpen(v) {
  v = !!v;
  if (v === formOpen || !win) return;
  formOpen = v;
  if (v) {
    win.setFocusable(true);
    win.setIgnoreMouseEvents(false);
    ignoring = false;
    win.focus();
    setTimeout(() => dbg('form open: focusable=' + (win && win.isFocusable()) + ' focused=' + (win && win.isFocused()) + ' click-through=' + ignoring), 300);
  } else {
    try { win.blur(); } catch (e) { /* ignore */ }
    win.setFocusable(false);
    dbg('form closed: focusable=' + win.isFocusable() + ' (click-through returns on the next cursor check)');
  }
}

// "Hidden" (full-screen app, tray Hide) must NOT use win.hide(): after hide()/showInactive() Windows stops delivering the
// mouse-DOWN of clicks to the window (hover still works, but the tab icons and buttons do nothing until Notchy restarts,
// and minimize/restore would steal the keyboard focus). So the window stays "shown" but is faded out by the page, click-through
// and no longer always-on-top, so a full-screen window simply covers it.
let softHidden = false;
function applyVisibility() {
  if (!win) return;
  const show = !userHidden && !fsActive;
  if (show) {
    if (!win.isVisible()) win.showInactive();
    if (softHidden) { softHidden = false; lastInside = false; dbg('shown again'); }
    win.setAlwaysOnTop(true, 'screen-saver');
    send('visibility', true);
  } else {
    send('visibility', false);
    if (formOpen) setFormOpen(false);
    setTimeout(() => {
      if (win && (userHidden || fsActive) && !softHidden) {
        softHidden = true;
        setIgnore(true);
        ignoring = true;
        win.setAlwaysOnTop(false);
        dbg('hidden (faded out, click-through)');
      }
    }, 380);
  }
}

// Poll the cursor: the window ignores the mouse over transparent areas, and
// only listens while the cursor is over the visible shape. This also makes
// drag-and-drop of files work onto the (otherwise click-through) window.
// To save CPU it checks only every 300 ms (500 ms in battery saver) while the cursor is far away and every 40 ms once it is
// near the notch or while the panel is open. With the 'fwd' experiment the page also reports mouse moves over the window.
let mouseTimer = null;
let winBounds = null;
function pollMouse() {
  let next = 250;
  try {
    if (win && win.isVisible() && !softHidden) {
      const p = screen.getCursorScreenPoint();
      const b = winBounds || (winBounds = win.getBounds());
      const r = HIT[uiState] || HIT.collapsed;
      const cx = b.x + b.width / 2;
      const held = (holdMouse && Date.now() < holdUntil) || formOpen;
      let inside;
      if (uiState === 'thin') {
        // Slim-line mode: the window stays click-through. Only RESTING the cursor on the line (about 300 ms) opens the panel,
        // so quickly passing over it on the way to a browser tab does nothing.
        const onLine = p.x >= cx - r.w / 2 && p.x <= cx + r.w / 2 && p.y >= b.y && p.y <= b.y + Math.max(4, 6 / scaleF);
        if (!onLine) dwellAt = 0;
        else if (!dwellAt) dwellAt = Date.now();
        inside = held || (dwellAt > 0 && Date.now() - dwellAt >= THIN_DWELL_MS);
      } else {
        dwellAt = 0;
        inside = held || (p.x >= cx - r.w / 2 && p.x <= cx + r.w / 2 && p.y >= b.y && p.y <= b.y + r.h);
      }
      if (inside === ignoring) {
        ignoring = !inside;
        setIgnore(!inside);
        dbg('click-through=' + ignoring + ' ui=' + uiState + (uiState === 'thin' && inside ? ' (dwell reached, opening)' : ''));
      }
      if (inside !== lastInside) {
        lastInside = inside;
        if (inside) { lastActiveAt = Date.now(); ecoWant(false); } // full speed before the panel grows
        send('hover', inside);
      }
      const near = inside || p.y <= b.y + r.h + 150 && Math.abs(p.x - cx) <= r.w / 2 + 150;
      const open = uiState !== 'collapsed' && uiState !== 'collapsedWide' && uiState !== 'thin';
      // 40 ms near the pill (hover must feel instant); while the panel is open only the "left it" check matters (and the page waits 250 ms before closing), so 100 ms is enough.
      next = uiState === 'expanded' ? tune.mouseOpen() : near || open || Date.now() < nearUntil || dwellAt ? tune.mouseNear() : tune.mouseFar();
    }
  } catch (e) { /* keep polling */ }
  mouseTimer = setTimeout(pollMouse, next);
}
// The page saw the mouse over the (click-through) window: check the cursor right away and often for a moment.
function mouseNear() {
  nearUntil = Date.now() + 2000;
  if (mouseTimer) { clearTimeout(mouseTimer); pollMouse(); }
}

// ---------------------------------------------------------------- thin line
// When a maximized (or otherwise full-width, top-flush) window is in front, the pill would cover browser tabs.
// The bridge reports that as foreground.covering; the pill then shrinks to a slim line (setting "Shrink over full windows").
const FORCE_THIN = process.env.NOTCHY_FORCE_THIN === '1'; // dev aid
function updateThin() {
  const t = (FORCE_THIN || fgCovering) && settings.shrinkOverFull !== false && !EXP.has('nothin'); // 'nothin' = measuring switch
  if (t === thin) return;
  thin = t;
  dbg('thin=' + thin);
  send('thin', thin);
}

// ---------------------------------------------------------------- tray
function makeTrayIcon() {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4); // BGRA
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      // a black rounded "notch" shape with a white dot
      const inShape = y >= 2 && y <= 9 && x >= 1 && x <= 14 &&
        !(y >= 8 && (x <= 2 || x >= 13)) && !(y === 9 && (x <= 3 || x >= 12));
      const dot = (x - 4) * (x - 4) + (y - 5) * (y - 5) <= 2;
      if (inShape) {
        const c = dot ? 255 : 30;
        buf[i] = c; buf[i + 1] = c; buf[i + 2] = c; buf[i + 3] = 255;
      }
    }
  }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size });
  return img.resize({ width: 16, height: 16 });
}

// Autostart: Startup-folder shortcut to Start Notchy.vbs (same silent launch as double-click).
// More reliable for unpackaged Electron than HKCU Run pointing at electron.exe with a spaced path.
function startupShortcutPath() {
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Notchy.lnk');
}
function startupVbsPath() {
  return path.join(__dirname, 'Start Notchy.vbs');
}
function isAutostartEnabled() {
  try { return fs.existsSync(startupShortcutPath()); } catch (e) { return false; }
}
function setAutostart(enabled) {
  const on = !!enabled;
  settings.openAtLogin = on;
  writeJson('settings.json', settings);
  const lnk = startupShortcutPath();
  const vbs = startupVbsPath();
  if (on) {
    if (!fs.existsSync(vbs)) {
      console.error('Start Notchy.vbs missing; cannot enable autostart');
      return false;
    }
    const ps = [
      '$ws = New-Object -ComObject WScript.Shell',
      '$s = $ws.CreateShortcut(' + JSON.stringify(lnk) + ')',
      '$s.TargetPath = "wscript.exe"',
      '$s.Arguments = ' + JSON.stringify('"' + vbs + '"'),
      '$s.WorkingDirectory = ' + JSON.stringify(path.dirname(vbs)),
      '$s.WindowStyle = 7',
      '$s.Description = "Notchy"',
      '$s.Save()'
    ].join('; ');
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
        windowsHide: true,
        timeout: 15000
      });
    } catch (e) {
      console.error('Autostart shortcut failed:', e.message);
      return false;
    }
  } else {
    try { fs.unlinkSync(lnk); } catch (e) { /* already gone */ }
  }
  // Clear any older Electron Run-key entry so we never double-launch.
  try {
    app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: [app.getAppPath()] });
  } catch (e) { /* ignore */ }
  return true;
}
function applyAutostartFromSettings() {
  const want = settings.openAtLogin !== false;
  if (want !== isAutostartEnabled()) setAutostart(want);
  else if (want) setAutostart(true); // refresh shortcut target if the folder moved
}

let refreshTray = () => {};
function buildTray() {
  tray = new Tray(makeTrayIcon());
  tray.setToolTip('Notchy');
  const refresh = refreshTray = () => {
    const openAtLogin = settings.openAtLogin !== false && isAutostartEnabled();
    tray.setContextMenu(Menu.buildFromTemplate([
      {
        label: userHidden ? 'Show Notchy' : 'Hide Notchy',
        click: () => { userHidden = !userHidden; applyVisibility(); refresh(); }
      },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: openAtLogin,
        click: (item) => {
          setAutostart(item.checked);
          refresh();
        }
      },
      {
        label: 'Show notifications only in Notchy',
        type: 'checkbox',
        checked: settings.notifOnlyNotchy !== false,
        click: (item) => {
          settings.notifOnlyNotchy = item.checked;
          writeJson('settings.json', settings);
          send('settings', { notifOnlyNotchy: settings.notifOnlyNotchy });
          refresh();
        }
      },
      { label: 'Open Windows notification settings', click: openNotifSettings },
      { label: 'Refresh calendar', click: () => { if (gcal) gcal.refresh(true); } },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ]));
  };
  refresh();
  tray.on('click', () => { userHidden = !userHidden; applyVisibility(); refresh(); });
}

// ---------------------------------------------------------------- bridge
let bridge = null;
let bridgeTimer = null;
let bridgeBuf = '';
const bridgeCache = { up: false, media: null, access: null, volume: null, brightness: null };

function scheduleBridgeRetry() {
  if (quitting || bridgeTimer) return;
  bridgeTimer = setTimeout(() => { bridgeTimer = null; spawnBridge(); }, 10000);
}

function updateFs() {
  const v = fsBridge || fgFull;
  if (v === fsActive) return;
  fsActive = v;
  dbg('fullscreen=' + v + ' (windows=' + fsBridge + ' window-size=' + fgFull + ')');
  applyVisibility();
}

function handleBridgeMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'ready': bridgeCache.up = true; bridgeCommand('power ' + (saver ? 'battery' : 'ac')); ecoOn = null; ecoWant(ecoWanted()); break;
    case 'media': bridgeCache.media = msg; break;
    case 'notif-access': bridgeCache.access = msg; break;
    case 'volume': bridgeCache.volume = msg; break;
    case 'brightness': bridgeCache.brightness = msg; break;
    case 'fullscreen':
      fsBridge = !!msg.value;
      updateFs();
      break;
    case 'foreground':
      fgCovering = !!msg.covering;
      fgFull = !!msg.fullscreen;
      updateThin();
      updateFs();
      trackerForeground(msg);
      break;
    case 'error':
      console.error('[bridge error]', msg.source, msg.message);
      return;
    default: break;
  }
  send('bridge', msg);
}

function spawnBridge() {
  if (quitting || bridge) return;
  const script = path.join(__dirname, 'helpers', 'winbridge.ps1');
  if (!fs.existsSync(script)) {
    scheduleBridgeRetry();
    return;
  }
  let child;
  try {
    child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, String(process.pid)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (e) {
    console.error('Could not start bridge:', e.message);
    scheduleBridgeRetry();
    return;
  }
  bridge = child;
  bridgeBuf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    bridgeBuf += chunk;
    let idx;
    while ((idx = bridgeBuf.indexOf('\n')) >= 0) {
      const line = bridgeBuf.slice(0, idx).replace(/\r$/, '').trim();
      bridgeBuf = bridgeBuf.slice(idx + 1);
      if (!line) continue;
      try { handleBridgeMessage(JSON.parse(line)); } catch (e) { /* not JSON: ignore */ }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => console.error('[bridge stderr]', String(d).trim()));
  child.stdin.on('error', () => { /* ignore EPIPE */ });
  const gone = () => {
    if (bridge === child) bridge = null;
    bridgeCache.up = false;
    bridgeCache.media = null;
    bridgeCache.volume = null;
    bridgeCache.brightness = null;
    send('bridge', { type: 'down' });
    fsBridge = false;
    fgFull = false;
    updateFs();
    fgCovering = false;
    updateThin();
    trackerForeground({ process: '', idle: true, locked: false });
    scheduleBridgeRetry();
  };
  child.on('error', (e) => { console.error('Bridge error:', e.message); gone(); });
  child.on('exit', () => gone());
}

function bridgeCommand(cmd) {
  if (!bridge || !bridge.stdin || bridge.stdin.destroyed) return;
  cmd = String(cmd || '');
  // Only these exact commands are passed on to the helper (numbers are 0-100).
  if (!['play-pause', 'next', 'previous', 'toggle-mute', 'power battery', 'power ac'].includes(cmd) && !/^set-(volume|brightness) \d{1,3}$/.test(cmd) &&
      !/^eco [01] \d{1,7}(,\d{1,7}){0,15}$/.test(cmd) && !/^trim \d{1,7}(,\d{1,7}){0,15}$/.test(cmd)) return;
  try { bridge.stdin.write(cmd + '\n'); } catch (e) { /* ignore */ }
}

function stopBridge() {
  if (bridgeTimer) { clearTimeout(bridgeTimer); bridgeTimer = null; }
  const b = bridge;
  if (!b) return;
  try { b.stdin.write('quit\n'); } catch (e) { /* ignore */ }
  setTimeout(() => { try { b.kill(); } catch (e) { /* ignore */ } }, 1000);
}

// ---------------------------------------------------------------- efficiency mode + memory trimming
// Windows "efficiency mode" (EcoQoS: runs on the slow, thrifty cores) for Notchy's own processes while the pill is idle.
// The bridge applies it (it is the one with the Win32 calls). Off while the panel is open or being used.
// Measured: efficiency mode on Electron's own processes did not lower CPU time (slow cores need longer) and its power effect cannot be
// measured here, so by default only the helper uses it. 'all' = also main/renderer/gpu while the pill is idle (opt-in).
const ECO_MODE = process.env.NOTCHY_ECO || 'bridge'; // none | bridge | all (dev aid)
let ecoOn = null; // null = unknown
let ecoTimer = null;
function ownPids() {
  const ids = new Set([process.pid]);
  try { for (const m of app.getAppMetrics()) ids.add(m.pid); } catch (e) { /* ignore */ }
  return [...ids].filter((n) => n > 0).slice(0, 16);
}
function ecoWanted() { return uiState === 'collapsed' || uiState === 'collapsedWide' || uiState === 'thin'; }
function ecoApply(v) {
  if (ECO_MODE === 'none' || ECO_MODE === 'bridge') return;
  if (v === ecoOn) return;
  ecoOn = v;
  bridgeCommand('eco ' + (v ? 1 : 0) + ' ' + ownPids().join(','));
  dbg('efficiency mode ' + (v ? 'on' : 'off'));
}
// v=false applies at once; v=true waits 4 s of calm first (so quick hover on/off does not flap).
function ecoWant(v) {
  clearTimeout(ecoTimer);
  ecoTimer = null;
  if (!v) { ecoApply(false); return; }
  ecoTimer = setTimeout(() => { ecoTimer = null; if (ecoWanted() && !formOpen && !lastInside) ecoApply(true); }, 4000);
}
// Every 2-3 minutes while idle (and once shortly after start): hand unused memory pages of all Notchy processes back to Windows (Task Manager shows less).
let trimTimer = null;
let lastActiveAt = 0; // last time the pointer was on Notchy
function scheduleTrim() {
  clearTimeout(trimTimer);
  trimTimer = setTimeout(() => {
    if (ecoWanted() && !formOpen && !lastInside && Date.now() - lastActiveAt > 30000 && !EXP.has('notrim')) bridgeCommand('trim ' + ownPids().join(','));
    scheduleTrim();
  }, Number(process.env.NOTCHY_TRIM_MS) || (saver ? 120000 : 180000));
}

function applySaver() {
  try { onBattery = powerMonitor.isOnBatteryPower(); } catch (e) { onBattery = false; }
  const was = saver;
  saver = computeSaver();
  if (saver === was && arguments[0] !== true) return;
  dbg('battery saver ' + (saver ? 'on' : 'off') + ' (on battery: ' + onBattery + ', setting: ' + settings.batterySaver + ')');
  bridgeCommand('power ' + (saver ? 'battery' : 'ac'));
  if (gcal && gcal.setSlow) gcal.setSlow(saver);
  scheduleStats();
  send('saver', { saver, onBattery });
}

// "Already alerted today" list, saved so a restart does not repeat alerts.
let alerted = { date: '', keys: [] };
function localDay() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// ---------------------------------------------------------------- stats
let prevCpu = cpuSample();
let cpuPct = 0;
let topApps = [];

function cpuSample() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function sendStats() {
  const cur = cpuSample();
  const dt = cur.total - prevCpu.total;
  const di = cur.idle - prevCpu.idle;
  if (dt > 0) cpuPct = Math.max(0, Math.min(100, Math.round((1 - di / dt) * 100)));
  prevCpu = cur;
  const total = os.totalmem();
  const used = total - os.freemem();
  // The "top apps" list is only needed in the open panel (and for the RAM warning), so it is refreshed only then.
  const age = Date.now() - topAt;
  if (uiState === 'expanded' ? age >= 9000 : used / total >= 0.8 && age >= 60000) refreshTopApps();
  send('stats', { ramUsed: used, ramTotal: total, cpu: cpuPct, top: topApps });
}

// Stats every 2 s while the panel is open, every 10 s otherwise (3 s / 20 s in battery saver), rarely while Notchy is hidden.
let statsTimer = null;
function scheduleStats() {
  clearTimeout(statsTimer);
  const hidden = !win || !win.isVisible() ;
  const ms = hidden ? 30000 : uiState === 'expanded' ? tune.statsOpen() : tune.statsClosed();
  statsTimer = setTimeout(() => { sendStats(); scheduleStats(); }, ms);
}

// Memory use per program, from "tasklist" (much lighter than starting PowerShell).
let topAt = 0;
let topBusy = false;
function refreshTopApps() {
  if (topBusy) return;
  topBusy = true;
  topAt = Date.now();
  execFile('tasklist.exe', ['/fo', 'csv', '/nh'], { timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
    topBusy = false;
    if (err) return;
    try {
      const by = new Map();
      for (const line of String(stdout).split('\n')) {
        const m = /^"([^"]*)","[^"]*","[^"]*","[^"]*","([^"]*)"/.exec(line);
        if (!m) continue;
        const name = m[1].replace(/\.exe$/i, '');
        const kb = parseInt(m[2].replace(/\D/g, ''), 10) || 0;
        by.set(name, (by.get(name) || 0) + kb * 1024);
      }
      topApps = [...by.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([name, bytes]) => ({ name, bytes }));
      if (uiState === 'expanded') sendStats();
    } catch (e) { /* ignore */ }
  });
}

// ---------------------------------------------------------------- AI usage
// a) Claude plan limits: a small file written by a Claude session (~/.claude/usage/claude-plan.json). Re-read when it changes.
// b) App time: how long the user actively uses certain apps (foreground + not idle + screen not locked), per day.
const CLAUDE_FILE = process.env.NOTCHY_CLAUDE_FILE || path.join(os.homedir(), '.claude', 'usage', 'claude-plan.json'); // (env var: dev aid)
const TRACKED_APPS = []; // apps whose active time is tracked, one line each, e.g. { name: 'Cursor', process: 'Cursor' }. Empty = no tracking at all.
const FAKE_FG = process.env.NOTCHY_FAKE_FG || ''; // dev aid: pretend this process is in front (time runs 60x, separate file)
const TIME_SCALE = FAKE_FG ? 60 : 1;
const TIME_FILE = FAKE_FG ? 'usage-time.test.json' : 'usage-time.json';
const KEEP_DAYS = 60;

let uiReady = false; // the page has loaded (peeks can be shown)
let claudeUsage = null; // parsed file, or null when missing/unreadable
let usageAlerts = {}; // { "<resetsAt>": { p80: true, p95: true } }

function readClaudeUsage() {
  let data = null;
  try {
    const j = JSON.parse(fs.readFileSync(CLAUDE_FILE, 'utf8'));
    if (j && typeof j === 'object' && Array.isArray(j.windows)) {
      data = {
        updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : '',
        status: String(j.status || 'ok'),
        plan: String(j.plan || ''),
        windows: j.windows.slice(0, 3).map((w) => ({
          label: String((w && w.label) || ''),
          percentUsed: Math.max(0, Math.min(100, Number(w && w.percentUsed) || 0)),
          resetsAt: String((w && w.resetsAt) || '')
        }))
      };
    }
  } catch (e) { /* missing or half-written: the page shows the "appears after..." message */ }
  claudeUsage = data;
  send('ai-usage', { claude: claudeUsage });
  checkClaudeAlerts();
}

// One small peek when the 5-hour window passes 80%, one at 95% (once per resetsAt value).
function checkClaudeAlerts() {
  const c = claudeUsage;
  if (!c || !uiReady) return; // before the page has loaded a peek would be lost
  const w = c.windows.find((x) => /5.?hour/i.test(x.label)) || c.windows[0];
  if (!w || !w.resetsAt) return;
  const reset = Date.parse(w.resetsAt);
  if (!isFinite(reset) || reset <= Date.now()) return; // stale number: never alert from it
  const rec = usageAlerts[w.resetsAt] || (usageAlerts[w.resetsAt] = {});
  let fire = null;
  if (w.percentUsed >= 95 && !rec.p95) { rec.p95 = true; rec.p80 = true; fire = 95; }
  else if (w.percentUsed >= 80 && !rec.p80) { rec.p80 = true; fire = 80; }
  if (!fire) return;
  for (const k of Object.keys(usageAlerts)) if (Date.parse(k) < Date.now() - 86400000) delete usageAlerts[k];
  writeJson('usage-alerts.json', usageAlerts);
  send('ai-peek', { pct: Math.round(w.percentUsed), level: fire, resetsAt: w.resetsAt });
}

let usageTime = { days: {} }; // { days: { "2026-11-26": { AppName: seconds } } }
let tFg = { process: '', idle: false, locked: false };
let tLastCredit = 0;
let tDirty = false;
let tLastSave = 0;

function dayKeyOf(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function trackedNow() {
  if (tFg.idle || tFg.locked || !tFg.process) return null;
  const a = TRACKED_APPS.find((x) => x.process.toLowerCase() === tFg.process.toLowerCase());
  return a ? a.name : null;
}
// Adds the time since the last check to the app that was in front (a long gap, e.g. sleep, counts at most 30 s).
function creditTime() {
  const now = Date.now();
  const app = trackedNow();
  if (app && tLastCredit) {
    const sec = Math.min(now - tLastCredit, 30000) / 1000 * TIME_SCALE;
    const k = dayKeyOf(new Date(now));
    const day = usageTime.days[k] || (usageTime.days[k] = {});
    day[app] = (day[app] || 0) + sec;
    tDirty = true;
  }
  tLastCredit = now;
  return app;
}
function saveUsageTime(force) {
  if (!tDirty || (!force && Date.now() - tLastSave < 60000)) return;
  tDirty = false;
  tLastSave = Date.now();
  const keys = Object.keys(usageTime.days).sort();
  while (keys.length > KEEP_DAYS) delete usageTime.days[keys.shift()];
  const out = { days: {} };
  for (const k of Object.keys(usageTime.days)) {
    out.days[k] = {};
    for (const a of Object.keys(usageTime.days[k])) out.days[k][a] = Math.round(usageTime.days[k][a]);
  }
  writeJson(TIME_FILE, out);
}
function usageTimeSummary() {
  const now = new Date();
  const mondayOffset = (now.getDay() + 6) % 7; // Monday = 0
  const keys = [];
  for (let i = 0; i < 7; i++) keys.push(dayKeyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset + i)));
  const today = dayKeyOf(now);
  return {
    todayIndex: mondayOffset,
    apps: TRACKED_APPS.map((a) => {
      const week = keys.map((k) => Math.round(((usageTime.days[k] || {})[a.name]) || 0));
      return { name: a.name, today: Math.round(((usageTime.days[today] || {})[a.name]) || 0), week, weekTotal: week.reduce((x, y) => x + y, 0) };
    })
  };
}
function sendUsageTime() { send('usage-time', usageTimeSummary()); }
function trackerForeground(msg, force) {
  if (!TRACKED_APPS.length) return; // nothing tracked: no work at all
  if (FAKE_FG && !force) return; // test mode: ignore the real foreground window
  creditTime();
  tFg = { process: String(msg.process || ''), idle: !!msg.idle, locked: !!msg.locked };
  saveUsageTime(false);
  sendUsageTime();
}
function startUsage() {
  const ua = readJson('usage-alerts.json', null);
  if (ua && typeof ua === 'object') usageAlerts = ua;
  readClaudeUsage();
  try { fs.watchFile(CLAUDE_FILE, { interval: 60000, persistent: false }, () => readClaudeUsage()); } catch (e) { /* ignore */ }
  if (!TRACKED_APPS.length) return; // no app tracked: no timer, no reading or writing of usage-time.json
  const ut = readJson(TIME_FILE, null);
  if (ut && ut.days && typeof ut.days === 'object') usageTime = ut;
  if (FAKE_FG) trackerForeground({ process: FAKE_FG, idle: false, locked: false }, true);
  // Every 15 s (1 s in the 60x test mode) the time in front is added up; nothing happens when no tracked app is active.
  setInterval(() => {
    const was = trackedNow();
    creditTime();
    if (was) { saveUsageTime(false); sendUsageTime(); }
  }, FAKE_FG ? 1000 : 15000);
}
function stopUsage() {
  if (!TRACKED_APPS.length) return;
  creditTime();
  saveUsageTime(true);
}

// ---------------------------------------------------------------- IPC
ipcMain.handle('init', async () => {
  if (!uiReady) { uiReady = true; setTimeout(checkClaudeAlerts, 3000); }
  return {
  settings,
  shelf: await shelfItems(),
  bridge: bridgeCache,
  forceExpanded: process.env.NOTCHY_FORCE_EXPANDED === '1',
  forceTab: process.env.NOTCHY_FORCE_TAB || '',
  testAlert: process.env.NOTCHY_TEST_ALERT === '1',
  testHud: process.env.NOTCHY_TEST_HUD || '',
  forceSettings: process.env.NOTCHY_FORCE_SETTINGS === '1',
  thin,
  claude: claudeUsage,
  cal: gcal ? gcal.snapshot() : null,
  forceCalForm: process.env.NOTCHY_FORCE_CAL_FORM === '1',
  usageTime: usageTimeSummary(),
  showDndPrompt: settings.notifOnlyNotchy !== false && !flags.dndPromptShown,
  saver: { saver, onBattery },
  exp: [...EXP]
  };
});
// Returns true the first time a given alert key is claimed on a given day.
ipcMain.handle('alert-claim', (e, key) => {
  key = String(key || '');
  const today = localDay();
  if (alerted.date !== today) alerted = { date: today, keys: [] };
  if (!key || alerted.keys.includes(key)) return false;
  alerted.keys.push(key);
  writeJson('alerts.json', alerted);
  return true;
});
ipcMain.on('ui-state', (e, s) => {
  if (!HIT[s]) return;
  const was = uiState;
  uiState = s;
  if (s !== was) { dbg('ui=' + s + ' click-through=' + ignoring); if (ecoWanted()) ecoWant(true); else ecoWant(false); }
  if (s === 'expanded' && was !== 'expanded') { refreshTopApps(); sendStats(); scheduleStats(); } // fresh numbers the moment the panel opens
  else if (s !== 'expanded' && was === 'expanded') scheduleStats();
});
ipcMain.on('bridge-cmd', (e, cmd) => bridgeCommand(cmd));
ipcMain.on('mouse-near', () => mouseNear());
ipcMain.on('hold-mouse', (e, v) => { holdMouse = !!v; holdUntil = Date.now() + 20000; });
ipcMain.on('save-settings', (e, s) => {
  if (!s || typeof s !== 'object') return;
  settings = {
    focus: clampInt(s.focus, 1, 120, 25),
    short: clampInt(s.short, 1, 60, 5),
    long: clampInt(s.long, 1, 120, 15),
    today: { date: String((s.today && s.today.date) || ''), count: clampInt(s.today && s.today.count, 0, 9999, 0) },
    volumePopup: s.volumePopup !== false,
    brightnessPopup: s.brightnessPopup !== false,
    notifOnlyNotchy: s.notifOnlyNotchy !== false,
    shrinkOverFull: s.shrinkOverFull !== false,
    batterySaver: ['auto', 'always', 'off'].includes(s.batterySaver) ? s.batterySaver : 'auto',
    openAtLogin: s.openAtLogin !== false
  };
  writeJson('settings.json', settings);
  applySaver();
  updateThin();
  if (tray) refreshTray();
});
// ---------------------------------------------------------------- Google Calendar
let gcal = null;
const SETUP_URLS = {
  console: 'https://console.cloud.google.com/',
  api: 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com',
  consent: 'https://console.cloud.google.com/apis/credentials/consent',
  creds: 'https://console.cloud.google.com/apis/credentials'
};
function startGcal() {
  const fakeOn = process.env.NOTCHY_FAKE_CAL === '1';
  gcal = createGcal({
    dir: app.getPath('userData'),
    safeStorage,
    fake: fakeOn,
    fakeSoon: process.env.NOTCHY_FAKE_CAL_SOON ? Number(process.env.NOTCHY_FAKE_CAL_SOON) : 12,
    openExternal: (u) => shell.openExternal(u),
    emit: (snap) => send('cal', snap),
    dbg
  });
  gcal.start();
}
ipcMain.on('cal-refresh', (e, force) => { if (gcal) gcal.refresh(!!force); });
ipcMain.handle('cal-sign-in', () => (gcal ? gcal.signIn() : { ok: false }));
ipcMain.on('cal-cancel-sign-in', () => { if (gcal) gcal.cancelSignIn(); });
ipcMain.handle('cal-sign-out', () => (gcal ? gcal.signOut() : { ok: false }));
ipcMain.handle('cal-choose-client', async () => {
  if (!gcal) return { ok: false };
  const r = await dialog.showOpenDialog({
    title: 'Choose the Google file you downloaded (client_secret...json)',
    defaultPath: app.getPath('downloads'),
    filters: [{ name: 'JSON file', extensions: ['json'] }],
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  return gcal.useClientFile(r.filePaths[0]);
});
ipcMain.handle('cal-create', (e, p) => (gcal ? gcal.createEvent(p) : { ok: false, error: 'Calendar is not ready.' }));
ipcMain.on('cal-open-event', (e, id) => {
  const u = gcal ? gcal.eventLink(String(id || '')) : '';
  if (!u) return;
  if (process.env.NOTCHY_FAKE_CAL === '1') { dbg('open event link (fake mode, not opened): ' + u); return; }
  shell.openExternal(u).catch((err) => console.error('Could not open link:', err.message));
});
ipcMain.on('cal-open-setup', (e, key) => {
  const u = SETUP_URLS[String(key)];
  if (u) shell.openExternal(u).catch((err) => console.error('Could not open link:', err.message));
});
ipcMain.on('cal-form', (e, v) => setFormOpen(!!v));

// "Show notifications only in Notchy": Windows has no supported switch for hiding its own banners (see README),
// so Notchy asks the user once to turn on Do Not Disturb, and keeps a button for it on the Notifications page.
function openNotifSettings() {
  shell.openExternal('ms-settings:notifications').catch((e) => console.error('Could not open Settings:', e.message));
}
ipcMain.on('open-notif-settings', openNotifSettings);
ipcMain.on('dnd-prompt-shown', () => {
  flags.dndPromptShown = true;
  writeJson('flags.json', flags);
});
let flags = { dndPromptShown: false };
function clampInt(v, lo, hi, def) {
  v = Math.round(Number(v));
  if (!isFinite(v)) return def;
  return Math.max(lo, Math.min(hi, v));
}

ipcMain.handle('shelf-add', async (e, paths) => {
  if (Array.isArray(paths)) {
    for (const p of paths) {
      if (typeof p === 'string' && p && !shelfPaths.includes(p)) shelfPaths.push(p);
    }
    saveShelf();
  }
  return shelfItems();
});
ipcMain.handle('shelf-remove', async (e, p) => {
  shelfPaths = shelfPaths.filter((x) => x !== p);
  saveShelf();
  return shelfItems();
});
ipcMain.handle('shelf-clear', async () => {
  shelfPaths = [];
  saveShelf();
  return [];
});
ipcMain.on('shelf-drag', async (e, p) => {
  if (!shelfPaths.includes(p)) return;
  const icon = await iconFor(p);
  try { e.sender.startDrag({ file: p, icon }); } catch (err) { console.error('startDrag failed', err.message); }
});

// ---------------------------------------------------------------- lifecycle
app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  stopBridge();
  stopUsage();
  if (gcal) gcal.stop();
  setTimeout(() => app.exit(0), 900);
});
app.on('window-all-closed', () => { /* keep running in tray */ });

app.whenReady().then(() => {
  const saved = readJson('settings.json', null);
  if (saved) settings = Object.assign({}, DEFAULT_SETTINGS, saved);
  // First run / missing key: default on. Explicit false in settings.json stays off.
  if (saved && !Object.prototype.hasOwnProperty.call(saved, 'openAtLogin')) settings.openAtLogin = true;
  const al = readJson('alerts.json', null);
  if (al && al.date === localDay() && Array.isArray(al.keys)) alerted = al;
  const fl = readJson('flags.json', null);
  if (fl && typeof fl === 'object') flags = Object.assign(flags, fl);
  const sh = readJson('shelf.json', { paths: [] });
  shelfPaths = Array.isArray(sh.paths) ? sh.paths.filter((p) => typeof p === 'string') : [];

  try { saver = (onBattery = powerMonitor.isOnBatteryPower()) && settings.batterySaver !== 'off'; } catch (e) { /* ignore */ }
  saver = computeSaver();
  powerMonitor.on('on-battery', () => applySaver());
  powerMonitor.on('on-ac', () => applySaver());
  applyAutostartFromSettings();
  createWindow();
  buildTray();
  pollMouse();
  scheduleTrim();
  setTimeout(() => { if (!EXP.has('notrim')) bridgeCommand('trim ' + ownPids().join(',')); }, 25000);
  setTimeout(() => { ecoApply(true); }, 8000);
  setTimeout(() => { sendStats(); scheduleStats(); }, 1500);
  spawnBridge();
  startUsage();
  startGcal();
  todayStore.register(ipcMain, app.getPath('userData'));
  screen.on('display-metrics-changed', placeWindow);
  screen.on('display-added', placeWindow);
  screen.on('display-removed', placeWindow);
  const keepOnTop = () => {
    if (win && win.isVisible() && !softHidden && !userHidden && !fsActive) win.setAlwaysOnTop(true, 'screen-saver');
    setTimeout(keepOnTop, tune.topmost());
  };
  setTimeout(keepOnTop, tune.topmost());
});
