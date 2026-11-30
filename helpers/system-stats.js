'use strict';
// Notchy CPU / RAM / top-apps stats for the renderer.

function createSystemStats({ os, execFile, send, getUiState, getWinVisible, tune }) {
  let prevCpu = cpuSample();
  let cpuPct = 0;
  let topApps = [];
  let statsTimer = null;
  let topAt = 0;
  let topBusy = false;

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
    if (getUiState() === 'expanded' ? age >= 9000 : used / total >= 0.8 && age >= 60000) refreshTopApps();
    send('stats', { ramUsed: used, ramTotal: total, cpu: cpuPct, top: topApps });
  }

  // Stats every 2 s while the panel is open, every 10 s otherwise (3 s / 20 s in battery saver), rarely while Notchy is hidden.
  function scheduleStats() {
    clearTimeout(statsTimer);
    const hidden = !getWinVisible();
    const ms = hidden ? 30000 : getUiState() === 'expanded' ? tune.statsOpen() : tune.statsClosed();
    statsTimer = setTimeout(() => { sendStats(); scheduleStats(); }, ms);
  }

  // Memory use per program, from "tasklist" (much lighter than starting PowerShell).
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
        if (getUiState() === 'expanded') sendStats();
      } catch (e) { /* ignore */ }
    });
  }

  return { sendStats, scheduleStats, refreshTopApps };
}

module.exports = { createSystemStats };
