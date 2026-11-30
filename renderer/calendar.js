'use strict';
// Notchy Google Calendar UI - renderer side. window.NotchyCalendar.init(ctx)
(function () {
  function init(ctx) {
    const api = ctx.api;
    const S = ctx.S;
    const $ = ctx.$;
    const esc = ctx.esc;
    const pushPeek = ctx.pushPeek;
    const updateMode = ctx.updateMode;
    const renderCollapsedRight = ctx.renderCollapsedRight;

    const pad = (n) => String(n).padStart(2, '0');
    const MON = ctx.MON || ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const WDAY = ctx.WDAY || ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const hm = ctx.hm || ((ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); });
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
      if (ctx.clearRightCache) ctx.clearRightCache();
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

    return { calSoon, renderCalendar, calTick, calLive, closeCalForm, calSchedule };
  }

  window.NotchyCalendar = { init };
})();
