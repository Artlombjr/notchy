'use strict';
// Notchy "Today" module - renderer side. Defines window.NotchyToday.mount(containerEl, api)
(function () {
  function pad(n) { return String(n).padStart(2, '0'); }
  function fmt(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parse(s) { const p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function shift(s, n) { const d = parse(s); d.setDate(d.getDate() + n); return fmt(d); }
  function localToday() { return fmt(new Date()); }
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dayLabel(s) {
    const t = localToday();
    if (s === t) return 'Today';
    if (s === shift(t, -1)) return 'Yesterday';
    if (s === shift(t, 1)) return 'Tomorrow';
    const d = parse(s);
    return WD[d.getDay()] + ', ' + MO[d.getMonth()] + ' ' + d.getDate();
  }
  function fromLabel(s) {
    const t = localToday();
    if (s === shift(t, -1)) return 'Yesterday';
    const diff = Math.round((parse(t) - parse(s)) / 86400000);
    if (diff < 7) return WD[parse(s).getDay()];
    return MO[parse(s).getMonth()] + ' ' + parse(s).getDate();
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function mount(container, api) {
    const noop = function () {};
    const rawTyping = api.requestTyping || noop;
    let typingOn = false, typingTimer = null;
    // requestTyping(true) immediately; requestTyping(false) after a short delay so moving between the
    // input and the notes box does not flip the window focusable state off and on.
    function typing(on) {
      if (on) {
        if (typingTimer) { clearTimeout(typingTimer); typingTimer = null; }
        if (!typingOn) { typingOn = true; try { rawTyping(true); } catch (e) {} }
      } else if (typingOn && !typingTimer) {
        typingTimer = setTimeout(function () { typingTimer = null; typingOn = false; try { rawTyping(false); } catch (e) {} }, 150);
      }
    }
    container.innerHTML =
      '<div class="today-root">' +
        '<div class="td-col td-todos">' +
          '<div class="td-head"><span class="td-title">To-do</span><span class="td-count"></span>' +
            '<button class="td-pill td-clear" type="button" title="Remove finished tasks">Clear done</button></div>' +
          '<input class="td-input" type="text" maxlength="300" placeholder="Add a task…" spellcheck="false" autocomplete="off">' +
          '<div class="td-list"></div>' +
        '</div>' +
        '<div class="td-col td-notes">' +
          '<div class="td-head">' +
            '<button class="td-nav td-prev" type="button" title="Previous day">‹</button>' +
            '<span class="td-day"></span>' +
            '<button class="td-nav td-next" type="button" title="Next day">›</button>' +
            '<button class="td-pill td-today" type="button">Today</button>' +
          '</div>' +
          '<textarea class="td-text" spellcheck="false" placeholder="Notes for today…"></textarea>' +
        '</div>' +
      '</div>';
    const $ = function (s) { return container.querySelector(s); };
    const elCount = $('.td-count'), elClear = $('.td-clear'), elInput = $('.td-input'), elList = $('.td-list');
    const elDay = $('.td-day'), elPrev = $('.td-prev'), elNext = $('.td-next'), elTodayBtn = $('.td-today'), elText = $('.td-text');

    let lastToday = localToday();
    let viewDate = lastToday;       // date shown in the notes column
    let notesDate = lastToday;      // date the textarea content belongs to
    let saveTimer = null, pendingText = null;
    let seq = 0;

    function flushNotes() {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      if (pendingText !== null) {
        const t = pendingText, d = notesDate;
        pendingText = null;
        try { api.todaySetNotes(d, t); } catch (e) {}
      }
    }

    function renderTodos(v) {
      elCount.textContent = '· ' + v.doneCount + ' of ' + v.total + ' done';
      elClear.style.visibility = v.doneCount ? 'visible' : 'hidden';
      if (!v.todos.length) {
        elList.innerHTML = '<div class="td-empty">Nothing planned yet.<br>Add your first task above.</div>';
        return;
      }
      elList.innerHTML = v.todos.map(function (t) {
        return '<div class="td-item' + (t.done ? ' done' : '') + '" data-id="' + esc(t.id) + '">' +
          '<button class="td-check" type="button" aria-label="Toggle"></button>' +
          '<span class="td-txt" title="' + esc(t.text) + '">' + esc(t.text) + '</span>' +
          (t.from ? '<span class="td-from">from ' + esc(fromLabel(t.from)) + '</span>' : '') +
          '<button class="td-del" type="button" title="Delete" aria-label="Delete">×</button>' +
        '</div>';
      }).join('');
    }

    function renderNotes(v) {
      notesDate = v.date; viewDate = v.date;
      const isToday = v.date === localToday();
      elDay.textContent = dayLabel(v.date);
      elTodayBtn.style.display = isToday ? 'none' : '';
      elText.placeholder = isToday ? 'Notes for today…' : 'Notes for ' + dayLabel(v.date).toLowerCase() + '…';
      if (pendingText === null && elText.value !== v.notes) elText.value = v.notes;
    }

    async function loadNotesFor(d) {
      flushNotes();
      const v = await api.todayGet(d === localToday() ? null : d);
      renderNotes(v);
    }

    async function refresh() {
      const my = ++seq;
      const t = localToday();
      if (t !== lastToday) { // day rolled over
        flushNotes();
        if (viewDate === lastToday) viewDate = t;
        lastToday = t;
      }
      try {
        const v = await api.todayGet(null);
        if (my !== seq) return;
        renderTodos(v);
        if (viewDate === v.date) renderNotes(v);
        else {
          const nv = await api.todayGet(viewDate);
          if (my === seq) renderNotes(nv);
        }
      } catch (e) { /* ignore */ }
    }

    async function act(fn) {
      try { const v = await fn(); renderTodos(v); } catch (e) {}
    }

    function addFromInput() {
      const text = elInput.value.trim();
      if (!text) return;
      elInput.value = '';
      act(function () { return api.todayAdd(text); }).then(function () { elList.scrollTop = 0; });
    }
    elInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addFromInput(); }
      else if (e.key === 'Escape') { e.preventDefault(); elInput.blur(); }
      e.stopPropagation();
    });
    elText.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); elText.blur(); }
      e.stopPropagation();
    });
    // mousedown too: in a non-focusable window the DOM focus event may not fire until the host makes it focusable
    elInput.addEventListener('mousedown', function () { typing(true); });
    elText.addEventListener('mousedown', function () { typing(true); });
    elInput.addEventListener('focus', function () { typing(true); });
    elInput.addEventListener('blur', function () { typing(false); });
    elText.addEventListener('focus', function () { typing(true); });
    elText.addEventListener('blur', function () { flushNotes(); typing(false); });

    elText.addEventListener('input', function () {
      pendingText = elText.value;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(function () { saveTimer = null; flushNotes(); }, 500);
    });

    elList.addEventListener('click', function (e) {
      const item = e.target.closest('.td-item');
      if (!item) return;
      const id = item.getAttribute('data-id');
      if (e.target.closest('.td-del')) act(function () { return api.todayRemove(id); });
      else act(function () { return api.todayToggle(id); });
    });
    elClear.addEventListener('click', function () { act(function () { return api.todayClearDone(); }); });
    elPrev.addEventListener('click', function () { loadNotesFor(shift(viewDate, -1)); });
    elNext.addEventListener('click', function () { loadNotesFor(shift(viewDate, 1)); });
    elTodayBtn.addEventListener('click', function () { loadNotesFor(localToday()); });
    window.addEventListener('beforeunload', flushNotes);

    refresh();
    return {
      refresh: refresh,
      onShow: function () {
        if (localToday() !== lastToday && viewDate === lastToday) viewDate = localToday();
        refresh();
      }
    };
  }

  window.NotchyToday = { mount: mount };
})();
