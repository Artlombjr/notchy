'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.notchy;

  const S = {
    mode: 'collapsed',
    hover: false,
    thin: false, // a maximized window is in front: the collapsed pill shrinks to a slim line
    ai: { claude: null, time: null },
    dragging: 0,
    forced: false,
    visible: true,
    tab: 'home',
    bridgeUp: false,
    media: { status: 'none' },
    lastTrack: undefined,
    access: null,
    notifs: [],
    stats: null,
    battery: null,
    shelf: [],
    settings: { focus: 25, short: 5, long: 15, today: { date: '', count: 0 }, volumePopup: true, brightnessPopup: true, notifOnlyNotchy: true, shrinkOverFull: true, batterySaver: 'auto' },
    wide: false, // the collapsed pill is wider than normal (calendar countdown)
    pomo: { phase: 'focus', running: false, remaining: 1500, endAt: 0, cycle: 0 },
    vol: null,
    bri: null,
    briSupported: null,
    setAt: { volume: 0, brightness: 0 },
    hudKind: null,
    hudTimer: null,
    hudHover: false,
    sliding: null,
    peekQueue: [],
    currentPeek: null,
    peekTimer: null,
    collapseTimer: null,
    cal: null,
    calForm: false
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (s) => pad(Math.floor(s / 60)) + ':' + pad(s % 60);
  const level = (pct) => (pct >= 85 ? 'red' : pct >= 60 ? 'amber' : '');
  const todayKey = () => { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };

  // ================================================================ mode / peek
  function computeMode() {
    if (!S.visible) return 'collapsed';
    if (S.forced || S.hover || S.dragging > 0 || S.calForm) return 'expanded';
    if (S.hudKind) return 'hud';
    if (S.currentPeek) return 'peek';
    return 'collapsed';
  }
  function updateMode() {
    const m = computeMode();
    if (m === S.mode) return;
    S.mode = m;
    document.body.classList.remove('mode-collapsed', 'mode-peek', 'mode-hud', 'mode-expanded');
    document.body.classList.add('mode-' + m);
    syncUi();
    if (m === 'expanded') { renderSys(); updateTodayBadge(); }
    aiLive();
    calLive();
    if (m === 'collapsed') pumpPeek(); // a waiting peek shows as soon as the pill is idle again (no polling timer)
    if (m !== 'expanded') { $('settings').classList.remove('on'); if (S.tab === 'today' && document.activeElement && document.activeElement.blur) document.activeElement.blur(); updateTodayBadge(); }
  }
  let lastUiName = '';
  function syncUi() {
    document.body.classList.toggle('has-wide', S.wide);
    document.body.classList.toggle('thin', S.thin);
    const name = S.mode === 'collapsed' ? (S.thin ? 'thin' : S.wide ? 'collapsedWide' : 'collapsed') : S.mode;
    if (name !== lastUiName) { lastUiName = name; api.setUiState(name); }
  }
  function endPeek() {
    clearTimeout(S.peekTimer);
    S.currentPeek = null;
  }
  function pushPeek(p) {
    if (S.peekQueue.length >= 6) S.peekQueue.shift();
    S.peekQueue.push(p);
    pumpPeek();
  }
  function pumpPeek() {
    if (S.currentPeek || S.hudKind || !S.visible || S.mode === 'expanded' || S.hover || S.forced || S.dragging) return;
    const p = S.peekQueue.shift();
    if (!p) return;
    S.currentPeek = p;
    $('pkKicker').textContent = p.kicker || '';
    $('pkTitle').textContent = p.title || '';
    $('pkSub').textContent = p.sub || '';
    const ic = $('pkIcon');
    ic.textContent = '';
    ic.style.backgroundImage = '';
    ic.style.backgroundColor = p.tint || '';
    if (p.image) ic.style.backgroundImage = 'url("' + p.image.replace(/"/g, '%22') + '")';
    else ic.textContent = p.glyph || '';
    updateMode();
    S.peekTimer = setTimeout(() => {
      S.currentPeek = null;
      updateMode();
    }, p.ms || 4000);
  }

  api.onHover((inside) => {
  // While the volume/brightness popup is up, the mouse only keeps it open; it does not expand the panel.
  if (S.hudKind && !S.hover && !S.forced) {
    S.hudHover = inside;
    clearTimeout(S.hudTimer);
    if (!inside) hudTouch();
    return;
  }
    if (inside) {
      clearTimeout(S.collapseTimer);
      S.hover = true;
      endPeek();
      updateMode();
    } else {
      clearTimeout(S.collapseTimer);
      S.collapseTimer = setTimeout(() => {
        S.hover = false;
        S.dragging = 0;
        document.body.classList.remove('dragging-files');
        updateMode();
      }, 250);
    }
  });
  api.onThin((v) => { S.thin = !!v; syncUi(); });
  let lastNear = 0;
  document.addEventListener('mousemove', () => {
    const t = performance.now();
    if (t - lastNear < 400 || S.mode === 'expanded') return;
    lastNear = t;
    api.mouseNear();
  }, { passive: true });
  api.onVisibility((v) => {
    S.visible = v;
    document.body.classList.toggle('hidden', !v);
    if (!v) { endPeek(); S.hover = false; if (S.hudKind) hideHud(); if (S.calForm) closeCalForm(); }
    updateMode();
  });

  // ================================================================ clock
  let lastClock = '';
  function tickClock() {
    const d = new Date();
    const t = pad(d.getHours()) + ':' + pad(d.getMinutes());
    if (t !== lastClock) {
      lastClock = t;
      $('cClock').textContent = t;
      $('xDate').textContent = d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    }
  }
  // The clock only shows hours:minutes, so wake up once a minute (right after the minute changes).
  function scheduleClock() {
    tickClock();
    setTimeout(scheduleClock, 60000 - (Date.now() % 60000) + 50);
  }

  // ================================================================ collapsed status
  let lastRightKey = '';
  function renderCollapsedRight() {
    const P = S.pomo;
    const m = S.media;
    const bat = S.battery;
    let key;
    let html;
    let cl = false;
    const soon = !P.running && !(S.bridgeUp && m.status === 'playing') ? calSoon() : null;
    if (P.running) {
      const total = phaseSecs(P.phase);
      const frac = Math.max(0, Math.min(1, 1 - P.remaining / total));
      const C = 2 * Math.PI * 6;
      const col = P.phase === 'focus' ? 'var(--red)' : 'var(--green)';
      key = 'p' + P.remaining + P.phase;
      html = '<span>' + fmtTime(P.remaining) + '</span><svg class="mini-ring" viewBox="0 0 16 16"><circle class="bg" cx="8" cy="8" r="6"/><circle class="fg" cx="8" cy="8" r="6" stroke="' + col + '" stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + (C * (1 - frac)).toFixed(2) + '"/></svg>';
    } else if (S.bridgeUp && m.status === 'playing') {
      key = 'm' + (m.thumbnail ? m.thumbnail.length : 0);
      const art = m.thumbnail ? '<span class="mini-art" style="background-image:url(&quot;' + esc(m.thumbnail) + '&quot;)"></span>' : '';
      html = art + '<span class="eq"><i></i><i></i><i></i><i></i></span>';
    } else if (soon) {
      cl = true;
      const mins = Math.max(1, Math.ceil((soon.s - Date.now()) / 60000));
      key = 'c' + mins + soon.id;
      html = '<span class="cdot" style="background:' + esc(soon.c) + '"></span><span class="cin">in ' + mins + ' min</span><span class="ctt">\u00B7 ' + esc(soon.t) + '</span>';
    } else {
      const pct = bat ? Math.round(bat.level * 100) : 100;
      const col = pct <= 20 && !(bat && bat.charging) ? 'var(--red)' : 'var(--green)';
      key = 'b' + pct + (bat && bat.charging ? 'c' : '');
      html = '<span>' + (bat && bat.charging ? '&#9889;' : '') + pct + '%</span><span class="bat-ico"><i style="width:' + pct + '%;background:' + col + '"></i></span>';
    }
    if (key !== lastRightKey) {
      lastRightKey = key;
      $('cRight').classList.toggle('cal', cl);
      $('cRight').innerHTML = html;
    }
    if (cl !== S.wide) { S.wide = cl; syncUi(); }
    const warn = (S.stats && S.stats.ramUsed / S.stats.ramTotal >= 0.85) || (bat && bat.level <= 0.2 && !bat.charging);
    $('cWarn').classList.toggle('on', !!warn);
  }

  // ================================================================ media
  api.onBridge((msg) => {
    switch (msg.type) {
      case 'ready': S.bridgeUp = true; renderBridgeDependent(); break;
      case 'down':
        S.bridgeUp = false;
        S.media = { status: 'none' };
        renderBridgeDependent();
        break;
      case 'media': S.bridgeUp = true; onMedia(msg); break;
      case 'notif-access': S.bridgeUp = true; S.access = msg; renderNotifs(); break;
      case 'notification': S.bridgeUp = true; onNotification(msg); break;
      case 'volume': S.bridgeUp = true; onVolume(msg); break;
      case 'brightness': S.bridgeUp = true; onBrightness(msg); break;
      default: break;
    }
  });

  function onMedia(m) {
    if (typeof m.thumbnail !== 'string') m.thumbnail = null; // (a failed artwork lookup must never break the page)
    const prevTitle = S.lastTrack;
    S.media = m;
    if (m.status === 'playing' && m.title) {
      if (prevTitle !== undefined && prevTitle !== m.title) {
        pushPeek({ kicker: 'Now playing', title: m.title, sub: m.artist || m.app || '', image: m.thumbnail || null, glyph: '♫', ms: 4000 });
      }
    }
    if (m.title) S.lastTrack = m.title;
    else if (S.lastTrack === undefined) S.lastTrack = '';
    renderMedia();
    lastRightKey = '';
    renderCollapsedRight();
  }

  function renderMedia() {
    const m = S.media;
    const col = $('colMedia');
    col.classList.toggle('off', !S.bridgeUp || m.status === 'none');
    const art = $('art');
    if (m.thumbnail && S.bridgeUp && m.status !== 'none') {
      art.style.backgroundImage = 'url("' + m.thumbnail.replace(/"/g, '%22') + '")';
      art.classList.add('has');
    } else {
      art.style.backgroundImage = '';
      art.classList.remove('has');
    }
    if (!S.bridgeUp) {
      $('mTitle').textContent = 'Media unavailable';
      $('mArtist').textContent = 'Helper not running';
    } else if (m.status === 'none' || (!m.title && m.status === 'stopped')) {
      $('mTitle').textContent = 'Nothing playing';
      $('mArtist').textContent = '';
    } else {
      $('mTitle').textContent = m.title || 'Unknown title';
      $('mArtist').textContent = m.artist || m.app || '';
    }
    $('bPlay').innerHTML = m.status === 'playing' ? '&#9208;' : '&#9654;';
  }

  function renderBridgeDependent() {
    renderMedia();
    $('tabNotifs').classList.toggle('hidden', !S.bridgeUp);
    if (!S.bridgeUp && S.tab === 'notifs') setTab('home');
    lastRightKey = '';
    renderCollapsedRight();
  }

  $('bPrev').onclick = () => api.sendCmd('previous');
  $('bNext').onclick = () => api.sendCmd('next');
  $('bPlay').onclick = () => api.sendCmd('play-pause');

  // ================================================================ notifications
  function onNotification(n) {
    if (n.id != null && S.notifs.some((x) => x.id === n.id && x.title === n.title)) return;
    S.notifs.unshift(n);
    if (S.notifs.length > 30) S.notifs.length = 30;
    renderNotifs();
    pushPeek({ kicker: n.app || 'Notification', title: n.title || '', sub: n.body || '', glyph: '🔔', ms: 6000 });
  }
  function renderNotifs() {
    const notice = $('notifNotice');
    const a = S.access;
    if (a && a.status !== 'allowed') {
      notice.classList.add('on');
      notice.innerHTML = '<b>Windows didn’t let Notchy read notifications</b>' + esc(a.message || 'Access status: ' + a.status);
    } else {
      notice.classList.remove('on');
    }
    $('notifList').innerHTML = S.notifs.map((n, i) =>
      '<div class="notif"><div class="n-app">' + esc(n.app) + '</div><div class="n-title">' + esc(n.title) + '</div><div class="n-body">' + esc(n.body) + '</div><button class="x-del" data-i="' + i + '" title="Remove">×</button></div>'
    ).join('');
    $('notifEmpty').style.display = S.notifs.length ? 'none' : 'block';
    const b = $('notifBadge');
    b.textContent = S.notifs.length;
    b.classList.toggle('on', S.notifs.length > 0);
  }
  $('notifList').addEventListener('click', (e) => {
    const t = e.target.closest('.x-del');
    if (!t) return;
    S.notifs.splice(Number(t.dataset.i), 1);
    renderNotifs();
  });
  $('notifClear').onclick = () => { S.notifs = []; renderNotifs(); };

  // ================================================================ pomodoro
  let audioCtx = null;
  function chime() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      [659.25, 880, 1318.5].forEach((f, i) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = f;
        const t = now + i * 0.18;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t); o.stop(t + 1);
      });
    } catch (e) { /* no audio, fine */ }
  }

  function phaseSecs(p) { return S.settings[p === 'focus' ? 'focus' : p === 'short' ? 'short' : 'long'] * 60; }
  function todayCount() {
    const t = S.settings.today;
    return t && t.date === todayKey() ? t.count : 0;
  }
  function saveSettings() { api.saveSettings(S.settings); }

  function pomoToggle() {
    const P = S.pomo;
    if (P.running) {
      P.remaining = Math.max(0, Math.ceil((P.endAt - Date.now()) / 1000));
      P.running = false;
    } else {
      P.endAt = Date.now() + P.remaining * 1000;
      P.running = true;
      try { audioCtx = audioCtx || new AudioContext(); audioCtx.resume(); } catch (e) { /* ignore */ }
    }
    renderPomo();
  }
  function pomoReset() {
    S.pomo = { phase: 'focus', running: false, remaining: phaseSecs('focus'), endAt: 0, cycle: 0 };
    renderPomo();
  }
  function gotoNext(fromEnd) {
    const P = S.pomo;
    if (P.phase === 'focus') {
      if (fromEnd) {
        P.cycle++;
        const t = S.settings.today;
        if (!t || t.date !== todayKey()) S.settings.today = { date: todayKey(), count: 0 };
        S.settings.today.count++;
        saveSettings();
      }
      P.phase = P.cycle >= 4 ? 'long' : 'short';
    } else {
      if (P.phase === 'long') P.cycle = 0;
      P.phase = 'focus';
    }
    P.remaining = phaseSecs(P.phase);
    P.endAt = Date.now() + P.remaining * 1000;
  }
  function phaseEnded() {
    const P = S.pomo;
    const was = P.phase;
    chime();
    gotoNext(true);
    P.running = true; // auto-start the next phase
    const msg = was === 'focus'
      ? { title: 'Focus round done', sub: (P.phase === 'long' ? 'Long' : 'Short') + ' break: ' + Math.round(P.remaining / 60) + ' min', glyph: '🍅' }
      : { title: 'Break is over', sub: 'Time to focus: ' + Math.round(P.remaining / 60) + ' min', glyph: '🍅' };
    pushPeek({ kicker: 'Pomodoro', title: msg.title, sub: msg.sub, glyph: msg.glyph, ms: 4000 });
    renderPomo();
  }
  // The timer only wakes up while it is running, once per displayed second.
  let pomoTimer = null;
  function armPomo() {
    if (pomoTimer || !S.pomo.running) return;
    const left = S.pomo.endAt - Date.now();
    pomoTimer = setTimeout(pomoTick, Math.max(30, (left % 1000 || 1000) + 15));
  }
  function pomoTick() {
    pomoTimer = null;
    const P = S.pomo;
    if (!P.running) return;
    const rem = Math.ceil((P.endAt - Date.now()) / 1000);
    if (rem <= 0) { phaseEnded(); return; }
    if (rem !== P.remaining) { P.remaining = rem; renderPomo(); return; }
    armPomo();
  }
  function renderPomo() {
    const P = S.pomo;
    const total = phaseSecs(P.phase);
    const frac = Math.max(0, Math.min(1, 1 - P.remaining / total));
    const C = 276.46;
    $('pRing').style.strokeDashoffset = String(C * (1 - frac));
    $('pTime').textContent = fmtTime(P.remaining);
    $('colPomo').classList.toggle('break', P.phase !== 'focus');
    $('pPhase').textContent = P.phase === 'focus' ? 'Focus' : P.phase === 'short' ? 'Short break' : 'Long break';
    $('pStart').textContent = P.running ? 'Pause' : (P.remaining < total ? 'Resume' : 'Start');
    let dots = '';
    for (let i = 0; i < 4; i++) dots += i < P.cycle ? '●' : '○';
    $('pDots').textContent = dots;
    $('pToday').textContent = 'Today: ' + todayCount() + ' done';
    renderCollapsedRight();
    armPomo();
  }
  $('pStart').onclick = pomoToggle;
  $('pReset').onclick = pomoReset;
  $('pSkip').onclick = () => { gotoNext(false); if (!S.pomo.running) S.pomo.endAt = 0; renderPomo(); };

  // settings popover
  function renderSettingsPop() {
    $('setFocus').textContent = S.settings.focus;
    $('setShort').textContent = S.settings.short;
    $('setLong').textContent = S.settings.long;
    $('setVolPop').classList.toggle('on', S.settings.volumePopup !== false);
    $('setBriPop').classList.toggle('on', S.settings.brightnessPopup !== false);
    $('setNotifOnly').classList.toggle('on', S.settings.notifOnlyNotchy !== false);
    $('setThin').classList.toggle('on', S.settings.shrinkOverFull !== false);
    $('setSaver').textContent = ({ always: 'Always', off: 'Off' })[S.settings.batterySaver] || 'Auto';
    $('notifTip').style.display = S.settings.notifOnlyNotchy !== false ? '' : 'none';
  }
  $('setNotifOnly').onclick = () => { S.settings.notifOnlyNotchy = S.settings.notifOnlyNotchy === false; saveSettings(); renderSettingsPop(); };
  $('setSaver').onclick = () => { const o = ['auto', 'always', 'off']; S.settings.batterySaver = o[(o.indexOf(S.settings.batterySaver) + 1) % 3] || 'auto'; saveSettings(); renderSettingsPop(); };
  $('setThin').onclick = () => { S.settings.shrinkOverFull = S.settings.shrinkOverFull === false; saveSettings(); renderSettingsPop(); };
  $('notifOpenSet').onclick = () => api.openNotifSettings();
  api.onSettings((s) => { Object.assign(S.settings, s); renderSettingsPop(); });
  $('setVolPop').onclick = () => { S.settings.volumePopup = S.settings.volumePopup === false; saveSettings(); renderSettingsPop(); };
  $('setBriPop').onclick = () => { S.settings.brightnessPopup = S.settings.brightnessPopup === false; saveSettings(); renderSettingsPop(); };
  $('bGear').onclick = () => { renderSettingsPop(); $('settings').classList.toggle('on'); };
  $('setDone').onclick = () => $('settings').classList.remove('on');
  $('settings').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    const k = b.dataset.k;
    const max = k === 'short' ? 60 : 120;
    S.settings[k] = Math.max(1, Math.min(max, S.settings[k] + Number(b.dataset.d)));
    saveSettings();
    renderSettingsPop();
    if (!S.pomo.running) {
      S.pomo.remaining = phaseSecs(S.pomo.phase);
      renderPomo();
    }
  });

  // ================================================================ system
  api.onStats((st) => {
    S.stats = st;
    if (S.mode === 'expanded') renderSys();
    else renderCollapsedRight(); // (the panel's bars are drawn when it opens)
    const ramPct = (st.ramUsed / st.ramTotal) * 100;
    if (ramPct >= 85 && !S.ramAlerted && (!S.ramAlertAt || Date.now() - S.ramAlertAt > 600000)) {
      S.ramAlerted = true;
      S.ramAlertAt = Date.now();
      pushPeek({ kicker: 'Memory', title: 'RAM is at ' + Math.round(ramPct) + '%', sub: st.top && st.top[0] ? 'Biggest: ' + st.top[0].name : 'Your computer may feel slow', glyph: '⚠️', ms: 4000 });
    } else if (ramPct < 80) {
      S.ramAlerted = false;
    }
  });

  function setBar(id, pct) {
    const el = $(id);
    el.style.width = Math.max(0, Math.min(100, pct)) + '%';
    el.className = level(pct);
  }
  function fmtDur(sec) {
    if (!isFinite(sec) || sec <= 0) return '—';
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return h ? h + 'h ' + pad(m) + 'm' : m + ' min';
  }
  function renderSys() {
    const st = S.stats;
    if (st) {
      const gb = (b) => (b / 1073741824).toFixed(1);
      const rp = Math.round((st.ramUsed / st.ramTotal) * 100);
      $('sRamPct').textContent = rp + '%';
      setBar('sRamBar', rp);
      $('sRamTxt').textContent = gb(st.ramUsed) + ' / ' + gb(st.ramTotal) + ' GB';
      $('sCpuPct').textContent = st.cpu + '%';
      setBar('sCpuBar', st.cpu);
      $('sTop').innerHTML = (st.top || []).map((a) =>
        '<div class="ta"><span>' + esc(a.name) + '</span><b>' + (a.bytes >= 1073741824 ? (a.bytes / 1073741824).toFixed(1) + ' GB' : Math.round(a.bytes / 1048576) + ' MB') + '</b></div>'
      ).join('');
    }
    const b = S.battery;
    if (b) {
      const pct = Math.round(b.level * 100);
      $('sBatLabel').textContent = 'Battery';
      $('sBatPct').textContent = pct + '%';
      const el = $('sBatBar');
      el.style.width = pct + '%';
      el.className = pct <= 20 && !b.charging ? 'red' : pct <= 40 && !b.charging ? 'amber' : '';
      const left = b.charging ? b.chargingTime : b.dischargingTime;
      $('sBatTxt').textContent = (b.charging ? '\u26A1 ' : '') + fmtDur(left);
    }
    renderCollapsedRight();
  }

  // battery
  const batState = { charging: null, warned20: false, warned10: false };
  function checkBattery(initial) {
    const b = S.battery;
    if (!b) return;
    const pct = Math.round(b.level * 100);
    if (batState.charging !== null && batState.charging !== b.charging && !initial) {
      pushPeek({ kicker: 'Power', title: b.charging ? 'Charger connected' : 'Charger unplugged', sub: pct + '% battery', glyph: b.charging ? '🔌' : '🔋', ms: 4000 });
    }
    batState.charging = b.charging;
    if (b.charging || pct > 20) batState.warned20 = false;
    if (b.charging || pct > 10) batState.warned10 = false;
    if (!b.charging) {
      if (pct <= 10 && !batState.warned10) {
        batState.warned10 = batState.warned20 = true;
        pushPeek({ kicker: 'Battery', title: 'Battery very low: ' + pct + '%', sub: 'Plug in your charger now', glyph: '🪫', ms: 4000 });
      } else if (pct <= 20 && !batState.warned20) {
        batState.warned20 = true;
        pushPeek({ kicker: 'Battery', title: 'Battery low: ' + pct + '%', sub: 'Consider plugging in', glyph: '🔋', ms: 4000 });
      }
    }
    renderSys();
  }
  if (navigator.getBattery) {
    navigator.getBattery().then((b) => {
      S.battery = b;
      ['levelchange', 'chargingchange', 'chargingtimechange', 'dischargingtimechange'].forEach((ev) => b.addEventListener(ev, () => checkBattery(false)));
      checkBattery(true);
    }).catch(() => {});
  }

  function fmtMins(n) {
    n = Math.max(0, Math.round(n));
    const h = Math.floor(n / 60);
    return h ? h + 'h ' + pad(n % 60) + 'm' : n + 'm';
  }

  // ================================================================ volume + brightness
  const ICON = {
    spk: '<path fill="currentColor" d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/>',
    w1: '<path d="M15.5 9.5a3.5 3.5 0 0 1 0 5"/>',
    w2: '<path d="M18.2 7a7 7 0 0 1 0 10"/>',
    x: '<path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>'
  };
  const volIcon = (lv, muted) => ICON.spk + (muted ? ICON.x : lv <= 0 ? '' : lv <= 50 ? ICON.w1 : ICON.w1 + ICON.w2);
  let hudMs = 1500; // how long the popup stays after the last change
  const popupOn = (kind) => S.settings[kind === 'volume' ? 'volumePopup' : 'brightnessPopup'] !== false;
  const levelOf = (kind) => { const v = kind === 'volume' ? S.vol : S.bri; return v ? v.level : 0; };

  function renderLevels() {
    const v = S.vol;
    const b = S.bri;
    $('rowVol').classList.toggle('off', !v);
    $('rowBri').classList.toggle('off', !b || S.briSupported === false);
    if (v) {
      $('sVolFill').style.width = v.level + '%';
      $('sVolNum').textContent = v.level;
      $('sVolSvg').innerHTML = volIcon(v.level, v.muted);
      $('rowVol').classList.toggle('muted', !!v.muted);
    }
    if (b) {
      $('sBriFill').style.width = b.level + '%';
      $('sBriNum').textContent = b.level;
      $('sBriSvg').innerHTML = ICON.sun;
    }
    renderHud();
  }
  function renderHud() {
    const k = S.hudKind;
    if (!k) return;
    const v = k === 'volume' ? S.vol : S.bri;
    if (!v) return;
    const muted = k === 'volume' && !!v.muted;
    $('hudFill').style.width = v.level + '%';
    $('hudNum').textContent = v.level;
    $('hudSvg').innerHTML = k === 'volume' ? volIcon(v.level, muted) : ICON.sun;
    $('L-hud').classList.toggle('hud-muted', muted);
    $('hudIcon').disabled = k !== 'volume';
    $('hudBar').title = k === 'volume' ? 'Volume' : 'Brightness';
  }

  function hudTouch() {
    clearTimeout(S.hudTimer);
    if (!S.hudKind || S.hudHover || S.sliding) return;
    S.hudTimer = setTimeout(hideHud, hudMs);
  }
  function hideHud() {
    clearTimeout(S.hudTimer);
    S.hudKind = null;
    S.hudHover = false;
    updateMode();
    pumpPeek();
  }
  function showHud(kind) {
    if (!popupOn(kind) || !S.visible) return;
    if (S.mode === 'expanded' || S.hover || S.forced || S.dragging) return; // the panel's own sliders show it
    // A peek that was on screen goes back to the front of the queue and shows after the popup.
    if (S.currentPeek) {
      clearTimeout(S.peekTimer);
      S.peekQueue.unshift(S.currentPeek);
      S.currentPeek = null;
    }
    const changed = S.hudKind !== kind;
    S.hudKind = kind;
    if (changed) {
      const bar = $('hudBar');
      bar.classList.add('nt');
      renderHud();
      void bar.offsetWidth;
      bar.classList.remove('nt');
    } else {
      renderHud();
    }
    updateMode();
    hudTouch();
  }

  function onVolume(m) {
    const echo = m.source === 'notchy';
    const mine = S.sliding === 'volume' || (echo && performance.now() - S.setAt.volume < 500);
    if (!S.vol || !mine) S.vol = { level: m.level, muted: !!m.muted };
    else S.vol.muted = !!m.muted; // keep the level the user is dragging to
    renderLevels();
    if (!m.initial && !echo && S.sliding !== 'volume') showHud('volume');
  }
  function onBrightness(m) {
    if (m.supported === false) { S.briSupported = false; renderLevels(); return; }
    S.briSupported = true;
    const echo = m.source === 'notchy';
    const mine = S.sliding === 'brightness' || (echo && performance.now() - S.setAt.brightness < 500);
    if (!S.bri || !mine) S.bri = { level: m.level };
    renderLevels();
    if (!m.initial && !echo && S.sliding !== 'brightness') showHud('brightness');
  }

  // Sending to the helper: at most ~20 per second, the newest value always goes out last.
  const out = { volume: { t: 0, timer: null, val: null }, brightness: { t: 0, timer: null, val: null } };
  function sendLevel(kind, pct) {
    const o = out[kind];
    o.val = pct;
    const flush = () => { o.timer = null; o.t = performance.now(); api.sendCmd('set-' + kind + ' ' + o.val); };
    const wait = 50 - (performance.now() - o.t);
    if (wait <= 0) { clearTimeout(o.timer); flush(); } else if (!o.timer) o.timer = setTimeout(flush, wait);
  }
  function setLevel(kind, pct) {
    pct = Math.max(kind === 'brightness' ? 1 : 0, Math.min(100, Math.round(pct))); // never drag the screen fully dark
    if (kind === 'volume') {
      S.vol = S.vol || { level: 0, muted: false };
      if (S.vol.muted && pct > 0 && pct !== S.vol.level) S.vol.muted = false; // moving it un-mutes
      S.vol.level = pct;
    } else {
      S.bri = S.bri || { level: 0 };
      S.bri.level = pct;
    }
    S.setAt[kind] = performance.now();
    sendLevel(kind, pct);
    renderLevels();
    if (S.hudKind === kind) hudTouch();
  }
  function toggleMute() {
    if (!S.vol) return;
    S.vol.muted = !S.vol.muted;
    S.setAt.volume = performance.now();
    api.sendCmd('toggle-mute');
    renderLevels();
    if (S.hudKind === 'volume') hudTouch();
  }

  // Click or drag on a bar to set the level.
  function bindSlider(track, getKind) {
    let active = false;
    const apply = (e) => {
      const kind = getKind();
      if (!kind) return;
      const r = track.getBoundingClientRect();
      setLevel(kind, ((e.clientX - r.left) / r.width) * 100);
    };
    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !getKind()) return;
      active = true;
      S.sliding = getKind();
      try { track.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      api.holdMouse(true);
      document.body.classList.add('sliding');
      clearTimeout(S.hudTimer);
      apply(e);
      e.preventDefault();
    });
    track.addEventListener('pointermove', (e) => { if (active) apply(e); });
    const end = () => {
      if (!active) return;
      active = false;
      S.sliding = null;
      api.holdMouse(false);
      document.body.classList.remove('sliding');
      hudTouch();
    };
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    track.addEventListener('lostpointercapture', end);
  }
  bindSlider($('hudBar'), () => S.hudKind);
  bindSlider($('sVolTrack'), () => 'volume');
  bindSlider($('sBriTrack'), () => 'brightness');
  // Mouse wheel: 2 points per notch.
  function bindWheel(el, getKind) {
    el.addEventListener('wheel', (e) => {
      const kind = getKind();
      if (!kind) return;
      e.preventDefault();
      if (e.deltaY) setLevel(kind, levelOf(kind) + (e.deltaY < 0 ? 2 : -2));
    }, { passive: false });
  }
  bindWheel($('L-hud'), () => S.hudKind);
  bindWheel($('rowVol'), () => 'volume');
  bindWheel($('rowBri'), () => 'brightness');
  $('hudIcon').onclick = toggleMute;
  $('sVolIc').onclick = toggleMute;

  // ================================================================ AI usage (Claude plan limits + app time)
  const fmtLeft = (ms) => {
    const m = Math.floor(ms / 60000);
    if (m < 1) return '<1m';
    const d = Math.floor(m / 1440);
    const h = Math.floor((m % 1440) / 60);
    if (d) return d + 'd ' + h + 'h';
    return h ? h + 'h ' + pad(m % 60) + 'm' : m + 'm';
  };
  const fmtAgo = (ms) => {
    const m = Math.floor(ms / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    return h < 48 ? h + 'h ago' : Math.floor(h / 24) + 'd ago';
  };
  function aiLabel(l) {
    if (/5.?hour/i.test(l)) return '5-hour';
    if (/week/i.test(l) && /all/i.test(l)) return 'This week';
    if (/week/i.test(l)) return String(l).replace(/^weekly\s*[^\w]*\s*/i, 'Week · ');
    return l || 'Limit';
  }
  function renderAi() {
    const c = S.ai.claude;
    const rows = $('aiClRows');
    const upd = $('aiClUpd');
    $('aiClTitle').textContent = c && c.plan ? 'Claude · ' + c.plan : 'Claude';
    if (!c || !c.windows.length) {
      rows.innerHTML = '';
      $('aiClEmpty').style.display = 'block';
      upd.textContent = '';
    } else {
      $('aiClEmpty').style.display = 'none';
      const now = Date.now();
      rows.innerHTML = c.windows.map((w) => {
        // A window without "resetsAt" (e.g. a 5-hour window that has not started) is a normal, valid reading: show its percent, no countdown.
        const reset = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
        const stale = isFinite(reset) && reset <= now;
        const pct = stale ? 0 : Math.round(Number(w.percentUsed) || 0);
        const note = stale ? 'reset — waiting for update' : isFinite(reset) ? 'resets in ' + fmtLeft(reset - now) : '';
        return '<div class="meter' + (stale ? ' stale' : '') + '"><div class="m-row"><span>' + esc(aiLabel(w.label)) + ' <small>' + note + '</small></span><b>' + pct + '%</b></div><div class="bar"><i class="' + (stale ? '' : level(pct)) + '" style="width:' + pct + '%"></i></div></div>';
      }).join('');
      const t = Date.parse(c.updatedAt);
      upd.classList.remove('warn-old');
      if (isFinite(t)) {
        const age = now - t;
        const old = age > 12 * 3600000;
        upd.textContent = 'Updated ' + fmtAgo(age) + (old ? ' · may be behind' : '');
        if (old) upd.classList.add('warn-old');
      } else {
        upd.textContent = '';
      }
      if (c.status && c.status !== 'ok') { upd.textContent = 'Status: ' + c.status; upd.classList.add('warn-old'); }
    }

    const tm = S.ai.time;
    const box = $('aiTime');
    if (!box) return; // (the "time in app" card is not in the page while no app is tracked)
    if (!tm || !tm.apps.length) { box.innerHTML = ''; return; }
    const letters = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    box.innerHTML = tm.apps.map((a) => {
      const max = Math.max.apply(null, a.week.concat([60]));
      const bars = a.week.map((s, i) => {
        const h = s > 0 ? Math.max(2, Math.round((s / max) * 40)) : 2;
        return '<div class="d' + (i === tm.todayIndex ? ' today' : '') + '" title="' + names[i] + ' ' + fmtMins(s / 60) + '"><i style="height:' + h + 'px' + (s > 0 ? '' : ';opacity:0.35') + '"></i><span>' + letters[i] + '</span></div>';
      }).join('');
      return '<div class="ai-app"><div class="col-title"><span>' + esc(a.name) + ' · time in app</span></div>' +
        '<div class="ai-big">' + fmtMins(a.today / 60) + '<small>today</small></div>' +
        '<div class="ai-line"><b>' + fmtMins(a.weekTotal / 60) + '</b> this week</div>' +
        '<div class="ai-chart">' + bars + '</div></div>';
    }).join('');
  }
  api.onAiUsage((m) => { S.ai.claude = m && m.claude; renderAi(); });
  api.onUsageTime((m) => { S.ai.time = m; if (S.mode === 'expanded' && S.tab === 'ai') renderAi(); });
  api.onAiPeek((m) => {
    const left = fmtLeft(Date.parse(m.resetsAt) - Date.now());
    pushPeek(m.level >= 95
      ? { kicker: 'Claude usage', title: '5-hour limit at ' + m.pct + '%', sub: 'Almost out. Resets in ' + left, glyph: '✨', tint: 'rgba(255,90,79,0.25)', ms: 5000 }
      : { kicker: 'Claude usage', title: '5-hour limit at ' + m.pct + '%', sub: 'Resets in ' + left, glyph: '✨', tint: 'rgba(251,191,36,0.25)', ms: 5000 });
  });
  // Countdowns stay live, but only while this page is on screen.
  let aiTimer = null;
  function aiLive() {
    clearTimeout(aiTimer);
    aiTimer = null;
    if (S.mode === 'expanded' && S.tab === 'ai') aiTimer = setTimeout(() => { renderAi(); aiLive(); }, 30000);
  }

  // ================================================================ Google Calendar
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const hm = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const calEvents = () => (S.cal && S.cal.status === 'signed-in' ? S.cal.events || [] : []);

  // The next timed event that starts within 15 minutes (shown in the collapsed pill).
  function calSoon() {
    const now = Date.now();
    return calEvents().find((e) => !e.ad && e.s > now && e.s - now <= 15 * 60000) || null;
  }

  function calView() {
    const c = S.cal;
    if (S.calForm) return 'form';
    if (!c || c.status === 'no-client') return 'setup';
    if (c.status === 'signed-out') return 'signin';
    if (c.status === 'signing-in') return 'wait';
    return 'agenda';
  }

  function renderCalendar() {
    const c = S.cal;
    const v = calView();
    ['agenda', 'form', 'setup', 'signin', 'wait'].forEach((n) => $('cv-' + n).classList.toggle('on', n === v));
    const agenda = v === 'agenda';
    $('calNew').style.display = agenda ? '' : 'none';
    $('calSignOut').style.display = agenda ? '' : 'none';
    $('calStat').style.display = agenda ? '' : 'none';
    $('calTitle').textContent = v === 'form' ? 'New event' : v === 'setup' ? 'Connect Google Calendar' : 'Calendar';
    if (!c) return;
    if (v === 'setup') $('setupErr').textContent = c.error || '';
    if (v === 'signin') $('signinErr').textContent = c.error || '';
    if (!agenda) return;

    const stat = $('calStat');
    stat.classList.remove('warn-old');
    if (c.reconnecting) { stat.textContent = 'Reconnecting…'; stat.classList.add('warn-old'); }
    else if (c.offline) { stat.textContent = 'Offline — showing last update'; stat.classList.add('warn-old'); }
    else if (c.at) stat.textContent = 'Updated ' + hm(c.at);
    else stat.textContent = 'Loading…';

    const note = $('calNote');
    let nt = '';
    if (c.refreshError) nt = '<span>' + esc(c.refreshError) + '</span>' + (c.refreshErrorKind === 'api-disabled' ? ' <button class="pill-btn small" data-open="api">Open Calendar API page</button>' : '');
    else if (c.reconnecting && c.offline) nt = 'Connection dropped — Notchy is trying to reconnect on its own.';
    else if (c.error) nt = '<span>' + esc(c.error) + '</span>';
    else if (c.encOk === false) nt = 'Sign-in is saved for this Windows user (fallback store). It should survive restarts even if Windows encryption is unavailable.';
    note.innerHTML = nt;
    note.classList.toggle('on', !!nt);

    const now = Date.now();
    const t0 = new Date();
    const days = [];
    for (let i = 0; i < 7; i++) {
      const a = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + i);
      const b = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + i + 1);
      days.push({ d: a, start: a.getTime(), end: b.getTime(), items: [] });
    }
    for (const e of c.events || []) {
      if (e.ad) days.forEach((dy) => { if (e.s < dy.end && e.e > dy.start) dy.items.push(e); });
      else {
        let dy = days.find((x) => e.s >= x.start && e.s < x.end);
        if (!dy && e.s < days[0].start && e.e > now) dy = days[0];
        if (dy) dy.items.push(e);
      }
    }
    let html = '';
    let total = 0;
    days.forEach((dy, i) => {
      if (!dy.items.length) return;
      total += dy.items.length;
      const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : WDAY[dy.d.getDay()] + ' ' + dy.d.getDate() + ' ' + MON[dy.d.getMonth()];
      html += '<div class="cal-day' + (i === 0 ? ' today' : '') + '">' + label + '</div>';
      dy.items.forEach((e) => {
        const past = !e.ad && e.e <= now && i === 0;
        const cur = !e.ad && e.s <= now && e.e > now;
        html += '<div class="cal-ev' + (past ? ' past' : '') + (cur ? ' now' : '') + '" data-id="' + esc(e.id) + '" title="' + esc(e.t + (e.loc ? ' — ' + e.loc : '') + '\n' + e.cal) + '">' +
          '<span class="dot" style="background:' + esc(e.c) + '"></span>' +
          '<span class="tm">' + (e.ad ? 'All day' : hm(e.s) + '–' + hm(e.e)) + '</span>' +
          '<span class="ti">' + esc(e.t) + '</span>' +
          (e.loc ? '<span class="lo">' + esc(e.loc) + '</span>' : '<span></span>') + '</div>';
      });
    });
    $('calList').innerHTML = html;
    const empty = $('calEmpty');
    empty.textContent = c.at ? 'Nothing on your calendar this week' : c.refreshError ? '' : 'Loading your calendar…';
    empty.classList.toggle('on', !total && !(c.refreshError && !c.at));
  }

  $('calList').addEventListener('click', (e) => {
    const r = e.target.closest('.cal-ev');
    if (r) api.calOpenEvent(r.dataset.id);
  });
  document.getElementById('p-calendar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]');
    if (b) api.calOpenSetup(b.dataset.open);
  });
  $('chooseClient').onclick = async () => {
    $('setupErr').textContent = '';
    const r = await api.calChooseClient();
    if (r && !r.ok && !r.canceled) $('setupErr').textContent = r.error || 'That file did not work.';
  };
  $('calSignIn').onclick = () => api.calSignIn();
  $('calCancelSign').onclick = () => api.calCancelSignIn();
  $('calRedo').onclick = () => { S.cal = Object.assign({}, S.cal, { status: 'no-client', error: '' }); renderCalendar(); };
  $('calSignOut').onclick = () => api.calSignOut();

  const calClaiming = new Set();
  async function calClaimPeek(key, peek) {
    if (calClaiming.has(key)) return;
    calClaiming.add(key);
    let ok = false;
    try { ok = await api.alertClaim(key); } catch (e) { ok = false; }
    if (ok) pushPeek(peek);
  }
  // Peeks: once 10 minutes before an event and once when it starts (remembered across restarts by the main process).
  function calTick() {
    if (!S.cal || S.cal.status !== 'signed-in') return;
    const now = Date.now();
    let n = 0;
    for (const e of calEvents()) {
      if (e.ad || n >= 3) continue;
      const d = e.s - now;
      const sub = hm(e.s) + '–' + hm(e.e) + (e.loc ? ' · ' + e.loc : '');
      if (d > 0 && d <= 600000) {
        n++;
        calClaimPeek('cal|' + e.id + '|' + e.s + '|pre', { kicker: 'Calendar · starts in ' + Math.ceil(d / 60000) + ' min', title: e.t, sub, glyph: '📅', tint: e.c + '55', ms: 6000 });
      } else if (d <= 0 && d > -120000) {
        n++;
        calClaimPeek('cal|' + e.id + '|' + e.s + '|start', { kicker: 'Calendar · starting now', title: e.t, sub, glyph: '📅', tint: e.c + '55', ms: 6000 });
      }
    }
    renderCollapsedRight();
    calSchedule();
  }
  // The calendar check wakes up once a minute while an event is near (pill countdown, peeks), otherwise only when the
  // first event gets close, and always when a new calendar snapshot arrives. Nothing else runs on a timer.
  let calTimer = null;
  function calSchedule() {
    clearTimeout(calTimer);
    let wait = 5 * 60000;
    if (S.cal && S.cal.status === 'signed-in') {
      const now = Date.now();
      for (const e of calEvents()) {
        if (e.ad) continue;
        const d = e.s - now;
        if (d > -120000 && d <= 16 * 60000) { wait = 60000 - (now % 60000) + 100; break; }
        if (d > 16 * 60000) wait = Math.min(wait, d - 15 * 60000);
      }
    }
    calTimer = setTimeout(() => { calTick(); }, Math.max(1000, wait));
  }

  let calLiveTimer = null;
  function calLive() {
    clearTimeout(calLiveTimer);
    calLiveTimer = null;
    if (S.mode === 'expanded' && S.tab === 'calendar') calLiveTimer = setTimeout(() => { if (!S.calForm) renderCalendar(); calLive(); }, 30000);
  }
  api.onCal((snap) => {
    S.cal = snap;
    if (snap.status !== 'signed-in' && S.calForm) closeCalForm();
    renderCalendar();
    lastRightKey = '';
    calTick();
  });

  // ---- new event form
  function defaultTimes() {
    const d = new Date();
    d.setSeconds(0, 0);
    d.setMinutes(d.getMinutes() < 30 ? 30 : 60);
    const e = new Date(d.getTime() + 3600000);
    return { date: ymd(d), start: hm(d.getTime()), end: e.getDate() === d.getDate() ? hm(e.getTime()) : '23:59' };
  }
  function setAllDay(on) {
    $('fAllDay').classList.toggle('on', on);
    $('fStart').disabled = on;
    $('fEnd').disabled = on;
  }
  function openCalForm() {
    const c = S.cal;
    if (!c || c.status !== 'signed-in' || S.calForm) return;
    const cals = (c.calendars || []).filter((x) => x.role === 'owner' || x.role === 'writer');
    if (!cals.length) {
      $('calNote').innerHTML = 'Your calendars have not loaded yet. Try again in a moment.';
      $('calNote').classList.add('on');
      api.calRefresh(true);
      return;
    }
    const prim = cals.find((x) => x.primary) || cals[0];
    $('fCal').innerHTML = cals.map((x) => '<option value="' + esc(x.id) + '"' + (x.id === prim.id ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('');
    const t = defaultTimes();
    $('fTitle').value = '';
    $('fLoc').value = '';
    $('fDate').value = t.date;
    $('fStart').value = t.start;
    $('fEnd').value = t.end;
    setAllDay(false);
    $('fErr').textContent = '';
    $('fSave').disabled = false;
    S.calForm = true;
    api.calForm(true);
    renderCalendar();
    updateMode();
    setTimeout(() => $('fTitle').focus(), 150);
  }
  function closeCalForm() {
    if (!S.calForm) return;
    S.calForm = false;
    api.calForm(false);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    renderCalendar();
    updateMode();
  }
  async function saveCalForm() {
    if ($('fSave').disabled) return;
    const title = $('fTitle').value.trim();
    const date = $('fDate').value;
    const allDay = $('fAllDay').classList.contains('on');
    const st = $('fStart').value;
    const en = $('fEnd').value;
    const err = (m, focus) => { $('fErr').textContent = m; if (focus) $(focus).focus(); };
    if (!title) return err('Please type a title.', 'fTitle');
    if (!date) return err('Please pick a date.', 'fDate');
    if (!allDay) {
      if (!st || !en) return err('Please set a start and an end time.', st ? 'fEnd' : 'fStart');
      if (en <= st) return err('The end time must be after the start time.', 'fEnd');
    }
    $('fErr').textContent = '';
    $('fSave').disabled = true;
    const r = await api.calCreate({ title, date, allDay, startTime: st, endTime: en, calId: $('fCal').value, location: $('fLoc').value.trim() });
    if (r && r.ok) {
      closeCalForm();
      pushPeek({ kicker: 'Calendar', title: 'Event added', sub: title, glyph: '📅', tint: 'rgba(52,211,153,0.25)', ms: 4000 });
    } else {
      $('fSave').disabled = false;
      $('fErr').textContent = (r && r.error) || 'The event could not be added.';
    }
  }
  $('calNew').onclick = openCalForm;
  $('fCancel').onclick = closeCalForm;
  $('fSave').onclick = saveCalForm;
  $('fAllDay').onclick = () => setAllDay(!$('fAllDay').classList.contains('on'));
  document.addEventListener('keydown', (e) => {
    if (!S.calForm) return;
    if (e.key === 'Escape') { e.preventDefault(); closeCalForm(); }
    else if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') { e.preventDefault(); saveCalForm(); }
  });
  window.addEventListener('focus', () => {
    if (S.calForm && !(document.activeElement && /INPUT|SELECT/.test(document.activeElement.tagName))) $('fTitle').focus();
  });

  // ================================================================ Today (to-dos + notes, renderer/today.js)
  let lastTab = 'home';
  const todayInst = window.NotchyToday ? window.NotchyToday.mount($('todayHost'), {
    todayGet: (d) => api.todayGet(d), todayAdd: (t) => api.todayAdd(t),
    todayToggle: (id) => api.todayToggle(id), todayRemove: (id) => api.todayRemove(id),
    todayClearDone: () => api.todayClearDone(), todaySetNotes: (d, t) => api.todaySetNotes(d, t),
    requestTyping: (on) => api.calForm(on) // same focusable mechanism as the calendar form (setFormOpen in main.js)
  }) : null;
  async function updateTodayBadge() {
    try {
      const r = await api.todaySummary();
      $('todayBadge').textContent = r.open;
      $('todayBadge').classList.toggle('on', r.open > 0);
    } catch (e) { /* ignore */ }
  }

  // ================================================================ tabs
  function setTab(t) {
    S.tab = t;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === 'p-' + t));
    $('settings').classList.remove('on');
    if (t === 'ai') renderAi();
    if (t !== 'calendar') closeCalForm();
    if (S.tab !== lastTab && document.activeElement && document.activeElement.blur) document.activeElement.blur(); // stops typing mode
    lastTab = S.tab;
    if (t === 'today' && todayInst) { todayInst.onShow(); }
    if (t !== 'today') updateTodayBadge();
    if (t === 'calendar') { renderCalendar(); api.calRefresh(false); }
    aiLive();
    calLive();
  }
  document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });

  // ================================================================ shelf
  function renderShelf() {
    $('shelfList').innerHTML = S.shelf.map((f, i) =>
      '<div class="shelf-item" draggable="true" data-i="' + i + '" title="' + esc(f.path) + '"><img src="' + esc(f.icon) + '" alt=""><div class="nm">' + esc(f.name) + '</div><button class="x-del" data-i="' + i + '" title="Remove">×</button></div>'
    ).join('');
    $('shelfEmpty').style.display = S.shelf.length ? 'none' : 'block';
    const b = $('shelfBadge');
    b.textContent = S.shelf.length;
    b.classList.toggle('on', S.shelf.length > 0);
  }
  $('shelfList').addEventListener('click', async (e) => {
    const t = e.target.closest('.x-del');
    if (!t) return;
    const f = S.shelf[Number(t.dataset.i)];
    if (f) { S.shelf = await api.shelfRemove(f.path); renderShelf(); }
  });
  $('shelfList').addEventListener('dragstart', (e) => {
    const it = e.target.closest('.shelf-item');
    if (!it) return;
    e.preventDefault();
    const f = S.shelf[Number(it.dataset.i)];
    if (f) api.shelfDrag(f.path);
  });
  $('shelfClear').onclick = async () => { S.shelf = await api.shelfClear(); renderShelf(); };

  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    S.dragging++;
    document.body.classList.add('dragging-files');
    clearTimeout(S.collapseTimer);
    S.hover = true;
    endPeek();
    setTab('shelf');
    updateMode();
  });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    S.dragging = Math.max(0, S.dragging - 1);
    if (!S.dragging) document.body.classList.remove('dragging-files');
  });
  document.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    S.dragging = 0;
    document.body.classList.remove('dragging-files');
    const paths = Array.from(e.dataTransfer.files).map((f) => api.pathFor(f)).filter(Boolean);
    if (paths.length) { S.shelf = await api.shelfAdd(paths); renderShelf(); }
    updateMode();
  });

  // ================================================================ init
  async function init() {
    const init = await api.init();
    S.forced = !!init.forceExpanded;
    if (init.settings) S.settings = Object.assign(S.settings, init.settings);
    S.shelf = init.shelf || [];
    S.thin = !!init.thin;
    S.ai.claude = init.claude || null;
    S.cal = init.cal || null;
    S.ai.time = init.usageTime || null;
    if (init.bridge) {
      S.bridgeUp = !!init.bridge.up;
      if (init.bridge.media) { if (typeof init.bridge.media.thumbnail !== 'string') init.bridge.media.thumbnail = null; S.media = init.bridge.media; S.lastTrack = init.bridge.media.title || ''; }
      if (init.bridge.access) S.access = init.bridge.access;
      if (init.bridge.volume) onVolume(Object.assign({}, init.bridge.volume, { initial: true, source: '' }));
      if (init.bridge.brightness) onBrightness(Object.assign({}, init.bridge.brightness, { initial: true, source: '' }));
    }
    S.pomo.remaining = phaseSecs('focus');
    if (init.forceTab && document.getElementById('p-' + init.forceTab)) setTab(init.forceTab);
    if (init.forceSettings) { renderSettingsPop(); $('settings').classList.add('on'); }
    if (init.testAlert) {
      setTimeout(() => pushPeek({
        kicker: 'Class portfolio \u00B7 price alert', title: 'SHOP.TO up 4.2% today',
        sub: '123.45 CAD \u00B7 +4.97 (+4.20%)', glyph: '\uD83D\uDCC8', tint: 'rgba(52,211,153,0.25)', ms: 8000
      }), 5000);
    }
    if (init.testHud === 'volume' || init.testHud === 'brightness') {
      // Dev aid: fake one popup event at level 60 after 4 seconds and keep it up for 12 seconds.
      setTimeout(() => {
        hudMs = 12000;
        if (init.testHud === 'volume') onVolume({ type: 'volume', level: 60, muted: false });
        else onBrightness({ type: 'brightness', level: 60 });
      }, 4000);
    }
    tickClock();
    renderShelf();
    renderLevels();
    renderNotifs();
    renderMedia();
    renderPomo();
    renderSys();
    renderBridgeDependent();
    renderSettingsPop();
    renderAi();
    renderCalendar();
    syncUi();
    calTick();
    updateTodayBadge();
    if (init.showDndPrompt) {
      // One-time friendly prompt: Windows' own popups can only be silenced with Do Not Disturb, which the user must switch on.
      setTimeout(() => {
        if (S.bridgeUp) setTab('notifs');
        pushPeek({ kicker: 'Tip', title: 'Silence Windows popups', sub: 'Hover here, open the bell page and click Open settings', glyph: '🔕', ms: 9000 });
        api.dndPromptShown();
      }, 6000);
    }
    if (S.forced) { document.body.classList.remove('mode-collapsed'); S.mode = ''; updateMode(); }
    scheduleClock();
  }
  init();
})();
