'use strict';
// Notchy - Google Calendar (runs inside the main process, no extra npm packages).
// - Sign-in: OAuth for an installed app (loopback redirect on 127.0.0.1 + PKCE S256).
// - Tokens: encrypted google-token.bin via Electron safeStorage, plus google-token.json mirror so restarts
//   still restore the session if Chromium's encryption key is reset. Tokens and the client secret are never logged.
// - Reads events (events.list) from the calendars the user ticked in Google, and can create events (events.insert).
// - NOTCHY_FAKE_CAL=1 (dev aid) feeds fake calendars and events with no network at all.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCOPE_EVENTS = 'https://www.googleapis.com/auth/calendar.events';
const SCOPE_LIST = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const SCOPES = [SCOPE_EVENTS, SCOPE_LIST];
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';
const SIGNIN_TIMEOUT_MS = 5 * 60 * 1000;
const REFRESH_EVERY_MS = 5 * 60 * 1000;
const MIN_AGE_MS = 60 * 1000;
const DAYS = 7;

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// ---------------------------------------------------------------- pure helpers (also used by the tests)
function parseClientJson(text) {
  let j;
  try { j = JSON.parse(String(text).replace(/^﻿/, '')); } catch (e) { return { ok: false, error: 'That file could not be read. Please choose the .json file you downloaded from Google.' }; }
  if (j && j.web && !j.installed) return { ok: false, error: 'That file is for a "Web application". Create a new OAuth client and choose "Desktop app" as the type.' };
  const c = j && j.installed;
  if (!c || typeof c.client_id !== 'string' || !c.client_id.trim()) return { ok: false, error: 'That does not look like a Google client file (it should contain "installed" and a client_id). Download it again from the Credentials page.' };
  return { ok: true, client: { client_id: c.client_id.trim(), client_secret: typeof c.client_secret === 'string' ? c.client_secret : '' } };
}

function buildAuthUrl(o) {
  const p = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    state: o.state,
    code_challenge: o.challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent'
  });
  return AUTH_ENDPOINT + '?' + p.toString();
}

function pkcePair() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

const PAGE_STYLE = 'body{font-family:Segoe UI,system-ui,sans-serif;background:#111;color:#f5f5f7;display:grid;place-items:center;height:100vh;margin:0}div{text-align:center;max-width:420px;padding:24px}h1{font-size:22px;margin:0 0 10px}p{color:#aaa;line-height:1.5}';
function page(title, msg) {
  return '<!doctype html><meta charset="utf-8"><title>Notchy</title><style>' + PAGE_STYLE + '</style><div><h1>' + title + '</h1><p>' + msg + '</p></div>';
}

// Starts the one-shot local server that receives Google's redirect. Resolves with the code; a request with a wrong `state` is rejected (400) and ignored.
function createLoopback(state, timeoutMs) {
  return new Promise((resolveStart, rejectStart) => {
    let finish;
    let fail;
    const result = new Promise((res, rej) => { finish = res; fail = rej; });
    result.catch(() => {});
    let done = false;
    let timer = null;
    const server = http.createServer((req, res) => {
      const port = server.address() && server.address().port;
      const send = (code, html) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' }); res.end(html); };
      let u;
      try { u = new URL(req.url, 'http://127.0.0.1'); } catch (e) { send(400, page('Bad request', 'Please go back to Notchy.')); return; }
      if (req.headers.host !== '127.0.0.1:' + port) { send(400, page('Bad request', 'Please go back to Notchy.')); return; }
      if (u.pathname !== '/') { send(404, page('Not found', '')); return; }
      if (req.method !== 'GET') { send(405, page('Not allowed', '')); return; }
      const got = String(u.searchParams.get('state') || '');
      const a = Buffer.from(got);
      const b = Buffer.from(state);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        send(400, page('That link is not from this sign-in', 'Go back to Notchy and click &ldquo;Sign in with Google&rdquo; again.'));
        return;
      }
      if (done) { send(400, page('Already done', 'You can close this tab and go back to Notchy.')); return; }
      const err = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      if (err) {
        done = true;
        send(200, page('Sign-in was cancelled', 'Google said: ' + String(err).replace(/[^\w .-]/g, '') + '. You can close this tab and go back to Notchy.'));
        finish({ error: String(err) });
      } else if (code) {
        done = true;
        send(200, page('You are connected', 'You can close this tab and go back to Notchy.'));
        finish({ code });
      } else {
        send(400, page('Missing code', 'Go back to Notchy and try again.'));
      }
      setTimeout(close, 300);
    });
    function close() {
      clearTimeout(timer);
      try { server.close(); } catch (e) { /* ignore */ }
      try { server.closeAllConnections(); } catch (e) { /* ignore */ }
    }
    server.on('error', (e) => rejectStart(e));
    server.listen(0, '127.0.0.1', () => {
      timer = setTimeout(() => { done = true; fail(new Error('timeout')); close(); }, timeoutMs);
      resolveStart({
        port: server.address().port,
        result,
        listening: () => server.listening,
        cancel: () => { if (!done) { done = true; fail(new Error('cancelled')); } close(); },
        close
      });
    });
  });
}

// ---------------------------------------------------------------- fake data (dev aid)
function fakeCalendars() {
  return [
    { id: 'personal', name: 'Personal', color: '#4285f4', role: 'owner', primary: true, selected: true },
    { id: 'class', name: 'Finance class', color: '#33b679', role: 'writer', primary: false, selected: true },
    { id: 'work', name: 'Side project', color: '#f4511e', role: 'owner', primary: false, selected: true },
    { id: 'holidays', name: 'Holidays', color: '#8e24aa', role: 'reader', primary: false, selected: true }
  ];
}
function fakeEvents(soonMin, extra) {
  const now = new Date();
  const day = (n, hm) => {
    const [h, m] = hm ? hm.split(':').map(Number) : [0, 0];
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, h, m, 0, 0).getTime();
  };
  const cals = {};
  fakeCalendars().forEach((c) => { cals[c.id] = c; });
  const E = (cal, t, s, e, loc, ad) => ({ id: cal + '|' + t.slice(0, 8) + s, t, loc: loc || '', url: 'https://calendar.google.com/', ad: !!ad, s, e, c: cals[cal].color, cal: cals[cal].name });
  const soon = Math.round((Date.now() + soonMin * 60000) / 1000) * 1000;
  const list = [
    E('class', 'Project proposal due', day(0), day(1), '', true),
    E('personal', 'Morning run', day(0, '07:00'), day(0, '08:00'), 'Riverside trail'),
    E('class', 'Design review with the whole team', soon, soon + 3600000, 'Room 3.14'),
    E('work', 'Quarterly financial statement analysis group presentation rehearsal', day(0, '16:00'), day(0, '17:30'), 'Rotman School of Management, 105 St George St, Toronto'),
    E('personal', 'Dinner with Sam', day(0, '19:30'), day(0, '21:00'), 'Pasta Place'),
    E('class', 'Valuation lecture', day(1, '09:00'), day(1, '10:30'), 'Hall B'),
    E('personal', 'Dentist', day(1, '14:15'), day(1, '15:00'), ''),
    E('holidays', 'Winter solstice', day(2), day(3), '', true),
    E('work', 'Conference: Toronto', day(2), day(5), 'Metro Convention Centre', true),
    E('personal', 'Call with Mom', day(3, '18:00'), day(3, '18:30'), ''),
    E('class', 'Group project meeting', day(4, '11:00'), day(4, '12:00'), 'Library, room 2'),
    E('personal', 'Birthday party', day(5, '20:00'), day(5, '23:30'), "Alex's place"),
    E('work', 'Ship Notchy update', day(6, '10:00'), day(6, '10:45'), '')
  ];
  return list.concat(extra || []).sort((a, b) => a.s - b.s || (b.ad ? 1 : 0) - (a.ad ? 1 : 0));
}

// ---------------------------------------------------------------- the module
// deps: { dir, safeStorage, openExternal(url), emit(snapshot), dbg(msg), fake, fakeSoon, fetch?, tokenUrl? }
function createGcal(deps) {
  const dir = deps.dir;
  const clientFile = path.join(dir, 'google-client.json');
  const tokenFile = path.join(dir, 'google-token.bin'); // safeStorage-encrypted
  const tokenFallbackFile = path.join(dir, 'google-token.json'); // durable fallback (userData is per-user)
  const safeStorage = deps.safeStorage;
  const fetchFn = deps.fetch || ((...a) => fetch(...a));
  const tokenUrl = deps.tokenUrl || TOKEN_ENDPOINT;
  const dbg = deps.dbg || (() => {});
  const fake = !!deps.fake;

  let client = null;
  let token = null; // { refresh_token, access_token, expires_at, scope }
  let status = 'no-client'; // no-client | signed-out | signing-in | signed-in
  let lastError = '';
  let encOk = true;
  let tokenLoadError = ''; // set when a saved token exists but cannot be read
  let flow = null;
  let timer = null;
  let busy = null;
  let refreshingToken = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let reconnecting = false;
  let stopped = false;
  let cache = { calendars: [], events: [], at: 0, offline: false, error: '', errorKind: '' };
  let fakeExtra = [];

  const emit = () => { try { deps.emit(snapshot()); } catch (e) { /* ignore */ } };
  function setStatus(s) { status = s; dbg('gcal status=' + s); }

  function snapshot() {
    return {
      status, error: lastError, fake, encOk, reconnecting,
      calendars: cache.calendars, events: cache.events, at: cache.at,
      offline: cache.offline, refreshError: cache.error, refreshErrorKind: cache.errorKind
    };
  }

  function atomicWrite(file, data, encoding) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    if (encoding) fs.writeFileSync(tmp, data, { encoding, mode: 0o600 });
    else fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }

  function stopReconnect() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    reconnecting = false;
  }
  function scheduleReconnect(reason) {
    if (stopped || fake || status === 'signing-in') return;
    if (!client || !(token && token.refresh_token)) return;
    if (reconnectTimer) return;
    const delay = Math.min(5 * 60 * 1000, Math.round(5000 * Math.pow(1.8, Math.min(reconnectAttempt, 8))));
    reconnectAttempt += 1;
    reconnecting = true;
    dbg('gcal reconnect in ' + delay + 'ms (' + reason + ', attempt ' + reconnectAttempt + ')');
    emit();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      attemptReconnect(reason).catch(() => {});
    }, delay);
    if (reconnectTimer.unref) reconnectTimer.unref();
  }
  async function attemptReconnect(reason) {
    if (stopped || fake) return false;
    reconnecting = true;
    emit();
    dbg('gcal reconnect try (' + (reason || '') + ')');
    try {
      evaluate();
      if (status !== 'signed-in' || !token) {
        reconnecting = false;
        emit();
        return false;
      }
      await refreshAccess();
      startTimer();
      await doRefresh();
      if (!cache.offline && !cache.error) {
        reconnectAttempt = 0;
        reconnecting = false;
        lastError = '';
        emit();
        return true;
      }
      scheduleReconnect(cache.offline ? 'offline' : 'refresh-error');
      return false;
    } catch (e) {
      if (e && e.signedOut) {
        stopReconnect();
        emit();
        return false;
      }
      scheduleReconnect((e && e.offline) ? 'offline' : 'error');
      return false;
    }
  }

  function parseStoredToken(raw) {
    const t = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (t && typeof t.refresh_token === 'string' && t.refresh_token) return t;
    return null;
  }

  // ---- client file + token file
  function loadClient() {
    try {
      const r = parseClientJson(fs.readFileSync(clientFile, 'utf8'));
      client = r.ok ? r.client : null;
      if (!r.ok) lastError = r.error;
    } catch (e) { client = null; }
    return client;
  }
  // Persist with Electron safeStorage when possible, and always mirror to a JSON fallback so a
  // Chromium/Local State key reset cannot wipe the Google refresh token on the next launch.
  function saveToken() {
    if (!token || !token.refresh_token) return false;
    const payload = JSON.stringify(token);
    let wroteBin = false;
    let wroteFallback = false;
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      dbg('gcal saveToken mkdir failed: ' + e.message);
      encOk = false;
      return false;
    }
    try {
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        atomicWrite(tokenFile, safeStorage.encryptString(payload));
        wroteBin = true;
        encOk = true;
      } else {
        encOk = false;
        dbg('gcal saveToken: safeStorage encryption not available');
      }
    } catch (e) {
      encOk = false;
      dbg('gcal saveToken encrypt failed: ' + e.message);
    }
    try {
      atomicWrite(tokenFallbackFile, payload, 'utf8');
      wroteFallback = true;
    } catch (e) {
      dbg('gcal saveToken fallback failed: ' + e.message);
    }
    if (!wroteBin && !wroteFallback) {
      encOk = false;
      return false;
    }
    // Round-trip check so we never report signed-in without a restorable token.
    const again = loadToken();
    if (!again || again.refresh_token !== token.refresh_token) {
      dbg('gcal saveToken: round-trip restore failed');
      encOk = false;
      return false;
    }
    if (!wroteBin) encOk = false;
    return true;
  }
  function loadToken() {
    tokenLoadError = '';
    const binExists = fs.existsSync(tokenFile);
    const jsonExists = fs.existsSync(tokenFallbackFile);

    if (binExists) {
      try {
        if (!safeStorage || !safeStorage.isEncryptionAvailable()) throw new Error('encryption unavailable');
        const t = parseStoredToken(safeStorage.decryptString(fs.readFileSync(tokenFile)));
        if (t) {
          // Keep the JSON mirror in sync when decrypt still works.
          try { fs.writeFileSync(tokenFallbackFile, JSON.stringify(t), { encoding: 'utf8', mode: 0o600 }); } catch (e) { /* ignore */ }
          return t;
        }
      } catch (e) {
        tokenLoadError = 'Could not decrypt the saved Google sign-in (Windows encryption key may have changed).';
        dbg('gcal loadToken decrypt failed: ' + e.message);
      }
    }

    if (jsonExists) {
      try {
        const t = parseStoredToken(fs.readFileSync(tokenFallbackFile, 'utf8').replace(/^\uFEFF/, ''));
        if (t) {
          encOk = false; // restored from fallback, not safeStorage
          // Re-encrypt into .bin when possible so future launches prefer the encrypted copy.
          try {
            if (safeStorage && safeStorage.isEncryptionAvailable()) {
              fs.writeFileSync(tokenFile, safeStorage.encryptString(JSON.stringify(t)));
              encOk = true;
            }
          } catch (e) { /* keep fallback */ }
          return t;
        }
      } catch (e) {
        tokenLoadError = tokenLoadError || 'Could not read the saved Google sign-in file.';
        dbg('gcal loadToken fallback failed: ' + e.message);
      }
    }

    if ((binExists || jsonExists) && !tokenLoadError) {
      tokenLoadError = 'The saved Google sign-in file is incomplete. Please sign in again.';
    }
    return null;
  }
  function deleteToken() {
    try { fs.unlinkSync(tokenFile); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(tokenFallbackFile); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(tokenFile + '.tmp'); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(tokenFallbackFile + '.tmp'); } catch (e) { /* ignore */ }
  }
  function clearCache() { cache = { calendars: [], events: [], at: 0, offline: false, error: '', errorKind: '' }; }

  function evaluate() {
    if (fake) { setStatus('signed-in'); return; }
    loadClient();
    const loaded = loadToken();
    token = client ? loaded : null;
    if (!client) {
      setStatus('no-client');
      return;
    }
    if (token) {
      lastError = '';
      setStatus('signed-in');
      return;
    }
    setStatus('signed-out');
    if (tokenLoadError) lastError = tokenLoadError + ' Please sign in again.';
  }

  // ---- OAuth
  async function postForm(url, params) {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15000)
    });
    let json = {};
    try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json };
  }
  const netError = (e) => { const err = new Error('offline'); err.offline = true; err.cause = e; return err; };

  async function markSignedOut(msg) {
    stopReconnect();
    token = null;
    deleteToken();
    clearCache();
    stopTimer();
    lastError = msg || '';
    setStatus(client ? 'signed-out' : 'no-client');
    emit();
  }

  function refreshAccess() {
    if (refreshingToken) return refreshingToken;
    refreshingToken = (async () => {
      let r;
      try {
        r = await postForm(tokenUrl, { client_id: client.client_id, client_secret: client.client_secret, refresh_token: token.refresh_token, grant_type: 'refresh_token' });
      } catch (e) {
        scheduleReconnect('token-offline');
        throw netError(e);
      }
      if (r.status === 200 && r.json.access_token) {
        token.access_token = r.json.access_token;
        token.expires_at = Date.now() + (Number(r.json.expires_in) || 3600) * 1000;
        if (r.json.refresh_token) token.refresh_token = r.json.refresh_token;
        if (!saveToken()) dbg('gcal refreshAccess: token persist failed (kept in memory)');
        return;
      }
      if (r.json && r.json.error === 'invalid_grant') {
        await markSignedOut('Google signed Notchy out (the permission ran out or was removed). Please sign in again.');
        const err = new Error('signed-out');
        err.signedOut = true;
        throw err;
      }
      scheduleReconnect('token-renew');
      throw new Error('Could not renew the Google sign-in (' + String((r.json && r.json.error) || r.status) + ').');
    })().finally(() => { refreshingToken = null; });
    return refreshingToken;
  }
  async function accessToken() {
    if (!token) { const e = new Error('signed-out'); e.signedOut = true; throw e; }
    if (!token.access_token || !token.expires_at || token.expires_at < Date.now() + 60000) await refreshAccess();
    return token.access_token;
  }

  async function signIn() {
    if (fake) { setStatus('signed-in'); await doRefresh(); return { ok: true }; }
    if (status === 'signing-in') return { ok: true };
    lastError = '';
    loadClient();
    if (!client) { evaluate(); lastError = lastError || 'Choose the downloaded Google file first (step 5).'; emit(); return { ok: false, error: lastError }; }
    const { verifier, challenge } = pkcePair();
    const state = b64url(crypto.randomBytes(24));
    let lb;
    try { lb = await createLoopback(state, SIGNIN_TIMEOUT_MS); } catch (e) {
      lastError = 'Notchy could not start its local sign-in listener. Is a firewall blocking it?';
      emit();
      return { ok: false, error: lastError };
    }
    flow = lb;
    setStatus('signing-in');
    emit();
    const redirectUri = 'http://127.0.0.1:' + lb.port + '/';
    try {
      await deps.openExternal(buildAuthUrl({ clientId: client.client_id, redirectUri, state, challenge }));
    } catch (e) {
      lb.cancel();
      flow = null;
      lastError = 'Notchy could not open your web browser.';
      evaluate();
      emit();
      return { ok: false, error: lastError };
    }
    try {
      const r = await lb.result;
      if (r.error) throw Object.assign(new Error('denied'), { denied: r.error });
      let x;
      try {
        x = await postForm(tokenUrl, { code: r.code, client_id: client.client_id, client_secret: client.client_secret, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri });
      } catch (e) { throw netError(e); }
      if (x.status !== 200 || !x.json.access_token || !x.json.refresh_token) throw Object.assign(new Error('exchange'), { detail: String((x.json && x.json.error) || x.status) });
      const granted = String(x.json.scope || '');
      if (!granted.includes(SCOPE_EVENTS) || !granted.includes(SCOPE_LIST)) throw Object.assign(new Error('scope'), {});
      token = { refresh_token: x.json.refresh_token, access_token: x.json.access_token, expires_at: Date.now() + (Number(x.json.expires_in) || 3600) * 1000, scope: granted };
      if (!saveToken()) throw Object.assign(new Error('persist'), {});
      flow = null;
      setStatus('signed-in');
      lastError = encOk ? '' : 'Signed in, but Windows could not encrypt the saved sign-in. Notchy still saved it for this Windows user so it should survive restarts.';
      emit();
      startTimer();
      refresh(true);
      return { ok: true };
    } catch (e) {
      flow = null;
      if (e.message === 'cancelled') lastError = '';
      else if (e.message === 'timeout') lastError = 'Sign-in timed out after 5 minutes. Click "Sign in with Google" to try again.';
      else if (e.denied) lastError = 'Google did not let you in (' + e.denied + '). Check that your Gmail is a test user (step 3), then try again and click Allow.';
      else if (e.message === 'scope') lastError = 'Notchy needs both Calendar permissions. Sign in again and leave every Calendar box ticked.';
      else if (e.message === 'persist') lastError = 'Google signed you in, but Notchy could not save the sign-in to disk. Check that %APPDATA%\\notchy is writable, then try again.';
      else if (e.offline) lastError = 'No internet connection. Try again when you are online.';
      else lastError = 'Google did not accept the sign-in' + (e.detail ? ' (' + e.detail + ')' : '') + '. Check the Desktop app file (steps 4-5).';
      token = null;
      evaluate();
      emit();
      return { ok: false, error: lastError };
    }
  }
  function cancelSignIn() { if (flow) flow.cancel(); }

  async function signOut() {
    const rt = token && token.refresh_token;
    if (fake) { clearCache(); setStatus('signed-out'); emit(); return { ok: true }; }
    if (rt) {
      postForm(REVOKE_ENDPOINT, { token: rt }).catch(() => {}); // best effort
    }
    await markSignedOut('');
    return { ok: true };
  }

  function useClientFile(src) {
    try {
      const r = parseClientJson(fs.readFileSync(src, 'utf8'));
      if (!r.ok) return { ok: false, error: r.error };
      const old = client || (() => { try { const o = parseClientJson(fs.readFileSync(clientFile, 'utf8')); return o.ok ? o.client : null; } catch (e) { return null; } })();
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(src, clientFile);
      if (old && old.client_id !== r.client.client_id) { deleteToken(); token = null; }
      lastError = '';
      evaluate();
      emit();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'Could not copy that file: ' + e.message };
    }
  }

  // ---- Calendar API
  function friendly(status, reason, message) {
    const m = String(message || '');
    if (status === 403 && (reason === 'accessNotConfigured' || /has not been used|is disabled|SERVICE_DISABLED/i.test(m))) return { kind: 'api-disabled', text: 'The Google Calendar API is not switched on for your project yet. Do step 2 (Enable), then wait a minute.' };
    if (status === 403 && /insufficient/i.test(reason + m)) return { kind: 'scope', text: 'Notchy does not have calendar permission. Sign out, sign in again and leave every Calendar box ticked.' };
    if (status === 403 && /rate|quota/i.test(reason + m)) return { kind: '', text: 'Google says too many requests right now. Notchy will try again in a few minutes.' };
    return { kind: '', text: 'Google returned an error (HTTP ' + status + (m ? ': ' + m.slice(0, 120) : '') + ').' };
  }
  async function gapi(method, pathAndQuery, body, retry) {
    const at = await accessToken();
    let res;
    try {
      res = await fetchFn(API + pathAndQuery, {
        method,
        headers: Object.assign({ Authorization: 'Bearer ' + at }, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000)
      });
    } catch (e) { throw netError(e); }
    if (res.status === 401 && retry !== false) { token.expires_at = 0; return gapi(method, pathAndQuery, body, false); }
    let json = {};
    try { json = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok) {
      const er = (json && json.error) || {};
      const f = friendly(res.status, er.errors && er.errors[0] && er.errors[0].reason, er.message);
      const err = new Error(f.text);
      err.status = res.status;
      err.kind = f.kind;
      throw err;
    }
    return json;
  }

  const localMidnight = (ymd) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd)); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : NaN; };
  function normEvent(it, cal) {
    if (!it || it.status === 'cancelled') return null;
    if (Array.isArray(it.attendees) && it.attendees.some((a) => a && a.self && a.responseStatus === 'declined')) return null;
    const s = it.start || {};
    const e = it.end || {};
    const ad = !!s.date;
    let sMs = ad ? localMidnight(s.date) : Date.parse(s.dateTime);
    let eMs = ad ? (e.date ? localMidnight(e.date) : sMs + 86400000) : Date.parse(e.dateTime);
    if (!isFinite(sMs)) return null;
    if (!isFinite(eMs)) eMs = sMs;
    return { id: cal.id + '|' + String(it.id || ''), t: String(it.summary || '(No title)').slice(0, 200), loc: String(it.location || '').slice(0, 200), url: String(it.htmlLink || ''), ad, s: sMs, e: eMs, c: cal.color, cal: cal.name };
  }

  async function doRefresh() {
    if (fake) {
      cache = { calendars: fakeCalendars(), events: fakeEvents(deps.fakeSoon != null ? deps.fakeSoon : 12, fakeExtra), at: Date.now(), offline: false, error: '', errorKind: '' };
      emit();
      return;
    }
    const now = new Date();
    const timeMin = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const timeMax = new Date(now.getFullYear(), now.getMonth(), now.getDate() + DAYS).toISOString();
    try {
      const cl = await gapi('GET', '/users/me/calendarList?minAccessRole=freeBusyReader&maxResults=100&fields=' + encodeURIComponent('items(id,summary,summaryOverride,backgroundColor,accessRole,selected,primary)'), null);
      const cals = (cl.items || []).map((c) => ({ id: String(c.id), name: String(c.summaryOverride || c.summary || c.id), color: /^#[0-9a-fA-F]{6}$/.test(c.backgroundColor || '') ? c.backgroundColor : '#4285f4', role: String(c.accessRole || ''), primary: !!c.primary, selected: !!c.selected }));
      const chosen = cals.filter((c) => c.selected).slice(0, 12);
      const fields = encodeURIComponent('items(id,summary,location,htmlLink,status,start,end,attendees(self,responseStatus))');
      const results = await Promise.allSettled(chosen.map((c) => gapi('GET', '/calendars/' + encodeURIComponent(c.id) + '/events?singleEvents=true&orderBy=startTime&maxResults=100&timeMin=' + encodeURIComponent(timeMin) + '&timeMax=' + encodeURIComponent(timeMax) + '&fields=' + fields, null)));
      if (chosen.length && results.every((r) => r.status === 'rejected')) throw results[0].reason;
      const events = [];
      results.forEach((r, i) => {
        if (r.status !== 'fulfilled') return;
        (r.value.items || []).forEach((it) => { const n = normEvent(it, chosen[i]); if (n) events.push(n); });
      });
      events.sort((a, b) => a.s - b.s || (b.ad ? 1 : 0) - (a.ad ? 1 : 0));
      cache = { calendars: cals, events, at: Date.now(), offline: false, error: '', errorKind: '' };
      reconnectAttempt = 0;
      if (reconnecting) { reconnecting = false; stopReconnect(); }
    } catch (e) {
      if (e.signedOut) return;
      if (e.offline) {
        cache.offline = true;
        scheduleReconnect('offline');
      } else {
        cache.error = e.message || 'Could not load the calendar.';
        cache.errorKind = e.kind || '';
        cache.offline = false;
        // Auth-scope / API-disabled need the user; everything else can self-heal.
        if (e.kind !== 'api-disabled' && e.kind !== 'scope') scheduleReconnect('api-error');
      }
      cache.at = cache.at || 0;
    }
    emit();
  }
  // If the key file or the saved sign-in could not be read when Notchy started (e.g. right after
  // Windows logs in), the status would stay no-client / signed-out until a restart. Look again.
  function recheck() {
    if (fake || (status !== 'no-client' && status !== 'signed-out')) return false;
    const was = status;
    const err = lastError;
    evaluate();
    if (status === was) { lastError = err; return false; }
    dbg('gcal recovered: ' + was + ' -> ' + status);
    lastError = '';
    if (status === 'signed-in') startTimer();
    emit();
    return status === 'signed-in';
  }
  function refresh(force) {
    if (recheck()) force = true;
    if (status !== 'signed-in') return Promise.resolve();
    if (busy) return busy;
    if (!force && cache.at && Date.now() - cache.at < MIN_AGE_MS) return Promise.resolve();
    busy = doRefresh().catch(() => {}).finally(() => { busy = null; });
    return busy;
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  async function createEvent(p) {
    p = p || {};
    const title = String(p.title || '').trim();
    const location = String(p.location || '').trim().slice(0, 300);
    const date = String(p.date || '');
    if (!title) return { ok: false, error: 'Please type a title.' };
    if (title.length > 300) return { ok: false, error: 'That title is too long.' };
    const d0 = localMidnight(date);
    if (!isFinite(d0)) return { ok: false, error: 'Please pick a date.' };
    const cal = cache.calendars.find((c) => c.id === p.calId && (c.role === 'owner' || c.role === 'writer'));
    if (!cal) return { ok: false, error: 'Please pick a calendar you can add events to.' };
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let body;
    if (p.allDay) {
      const nx = new Date(d0);
      nx.setDate(nx.getDate() + 1);
      body = { summary: title, start: { date }, end: { date: nx.getFullYear() + '-' + pad2(nx.getMonth() + 1) + '-' + pad2(nx.getDate()) } };
    } else {
      const st = /^(\d{2}):(\d{2})$/.exec(String(p.startTime || ''));
      const et = /^(\d{2}):(\d{2})$/.exec(String(p.endTime || ''));
      if (!st || !et) return { ok: false, error: 'Please set a start and an end time.' };
      if (+et[1] * 60 + +et[2] <= +st[1] * 60 + +st[2]) return { ok: false, error: 'The end time must be after the start time.' };
      body = { summary: title, start: { dateTime: date + 'T' + st[0] + ':00', timeZone: tz }, end: { dateTime: date + 'T' + et[0] + ':00', timeZone: tz } };
    }
    if (location) body.location = location;
    if (fake) {
      const s = p.allDay ? d0 : new Date(d0 + (+body.start.dateTime.slice(11, 13) * 60 + +body.start.dateTime.slice(14, 16)) * 60000).getTime();
      const e = p.allDay ? d0 + 86400000 : new Date(d0 + (+body.end.dateTime.slice(11, 13) * 60 + +body.end.dateTime.slice(14, 16)) * 60000).getTime();
      fakeExtra.push({ id: cal.id + '|new' + Date.now(), t: title, loc: location, url: 'https://calendar.google.com/', ad: !!p.allDay, s, e, c: cal.color, cal: cal.name });
      await doRefresh();
      return { ok: true };
    }
    try {
      await gapi('POST', '/calendars/' + encodeURIComponent(cal.id) + '/events?fields=id', body);
    } catch (e) {
      return { ok: false, error: e.offline ? 'No internet connection. The event was not added.' : e.signedOut ? 'You were signed out. Please sign in again.' : (e.message || 'Google would not add the event.') };
    }
    refresh(true);
    return { ok: true };
  }

  function eventLink(id) {
    const ev = cache.events.find((e) => e.id === id);
    if (!ev || !ev.url) return '';
    try {
      const u = new URL(ev.url);
      if (u.protocol === 'https:' && /(^|\.)google\.com$/.test(u.hostname)) return u.toString();
    } catch (e) { /* ignore */ }
    return '';
  }

  let refreshEvery = REFRESH_EVERY_MS;
  function startTimer() { if (!timer) timer = setInterval(() => refresh(true), refreshEvery); }
  // Battery saver: look at the calendar every 10 minutes instead of every 5.
  function setSlow(on) { refreshEvery = on ? 2 * REFRESH_EVERY_MS : REFRESH_EVERY_MS; if (timer) { stopTimer(); startTimer(); } }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  function start() {
    stopped = false;
    evaluate();
    if (status === 'signed-in') {
      startTimer();
      setTimeout(() => refresh(true), 1500);
    } else if (!fake && (fs.existsSync(clientFile) || fs.existsSync(tokenFile) || fs.existsSync(tokenFallbackFile))) {
      // Files are there but could not be used yet (e.g. right after Windows logon): try again soon.
      // Also surfaces tokenLoadError via emit so the Calendar page is not silently empty.
      [5e3, 30e3, 120e3, 300e3].forEach((ms) => {
        const t = setTimeout(() => {
          if (recheck()) refresh(true);
          else if (token && token.refresh_token) scheduleReconnect('startup');
          else refresh(true);
        }, ms);
        if (t.unref) t.unref();
      });
    }
    emit();
  }
  function stop() {
    stopped = true;
    stopReconnect();
    stopTimer();
    cancelSignIn();
  }

  return { start, stop, setSlow, snapshot, refresh, signIn, cancelSignIn, signOut, useClientFile, createEvent, eventLink, _evaluate: evaluate };
}

module.exports = { createGcal, parseClientJson, buildAuthUrl, pkcePair, createLoopback, SCOPES };
