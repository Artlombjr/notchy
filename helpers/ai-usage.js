'use strict';
// Notchy Claude plan usage + tracked-app foreground time.

function createAiUsage({ path, fs, os, send, writeJson, readJson, getUiReady }) {
  // a) Claude plan limits: a small file written by a Claude session (~/.claude/usage/claude-plan.json). Re-read when it changes.
  // b) App time: how long the user actively uses certain apps (foreground + not idle + screen not locked), per day.
  const CLAUDE_FILE = process.env.NOTCHY_CLAUDE_FILE || path.join(os.homedir(), '.claude', 'usage', 'claude-plan.json'); // (env var: dev aid)
  const TRACKED_APPS = []; // apps whose active time is tracked, one line each, e.g. { name: 'Cursor', process: 'Cursor' }. Empty = no tracking at all.
  const FAKE_FG = process.env.NOTCHY_FAKE_FG || ''; // dev aid: pretend this process is in front (time runs 60x, separate file)
  const TIME_SCALE = FAKE_FG ? 60 : 1;
  const TIME_FILE = FAKE_FG ? 'usage-time.test.json' : 'usage-time.json';
  const KEEP_DAYS = 60;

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
    if (!c || !getUiReady()) return; // before the page has loaded a peek would be lost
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

  return {
    startUsage,
    stopUsage,
    trackerForeground,
    usageTimeSummary,
    checkClaudeAlerts,
    readClaudeUsage,
    getClaudeUsage: () => claudeUsage
  };
}

module.exports = { createAiUsage };
