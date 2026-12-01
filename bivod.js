// Bivod: deletes your own Discord messages by ID, from your data package (prepare.html).
// Sends only DELETE /channels/<c>/messages/<m>; Discord replies 204 with no body, so no message text is ever read.
(function bivod() {
  'use strict';
  if (typeof document !== 'undefined' && document.currentScript && document.currentScript.hasAttribute('data-source-only')) { window.__bivodSource = `(${bivod})();`; return; }  // prepare.html's Copy button
  const API = 'https://discord.com/api/v9';
  const MIN_DELAY = 500, MAX_DELAY = 10000, BASE_DELAY = 1000, START_DELAY = 1500;  // a real run settled at ~1.5-1.7 s; starting at 1 s only bought 11 early slowdowns
  const INVALID_LIMIT = 1000;  // Discord bans for 24 h at 10,000 401/403/429 per 10 min
  const WINDOW = 10 * 60 * 1000, SAMPLE_EVERY = 10 * 60 * 1000, LOG_MAX = 5000, FAILED_MAX = 2000, FAIL_STREAK_MAX = 25;
  const SNOWFLAKE = /^\d{15,21}$/;
  const isCount = n => Number.isInteger(n) && n >= 0;
  const KINDS = { dm: 'Direct messages', group: 'Group chats', server: 'Server', left: 'Left servers' };

  function fingerprint(json) {
    let h = 0x811c9dc5;
    const add = str => { for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193) >>> 0; };
    add(json.account + ':' + json.total);
    for (const [ch, ids] of json.channels) { add(ch + ':'); for (const id of ids) add(id + ','); }
    return h.toString(16).padStart(8, '0');
  }

  function createBivod({ fetchFn, sleep, now, store, getToken, onUpdate = () => {}, untilOnline = ms => sleep(ms) }) {
    const fresh = () => ({
      ci: 0, mi: 0, base: BASE_DELAY, delay: START_DELAY, streak: 0, blocks: 0, blockedUntil: 0,
      deleted: 0, alreadyGone: 0, systemSkipped: 0, failed: 0, rateLimits: 0,
      skippedChannels: {}, skippedAt: {}, failedIds: [], failedFrom: {}, pass: 1, pass1: null, retry: null, wasRunning: false,
    });
    let s = fresh(), running = false, stopReason = null, waiting = null, gen = 0;
    let data = null, meta = null, before = [], fp = '', invalid = [], started = 0, doneAtStart = 0, lastSample = 0;
    let log = [], recent = [], failStreak = 0, sameStreak = 0, lastFail = '', lastErrorSkip = '', outage = 0, discarded = false;
    const BLOCK_WAITS = [30, 60, 120, 240];  // minutes; one request after each, then stop
    const adopt = st => { const f = fresh(); for (const k of Object.keys(f)) if (st[k] !== undefined) f[k] = st[k]; f.skippedChannels = Object.assign(Object.create(null), st.skippedChannels); f.skippedAt = Object.assign(Object.create(null), st.skippedAt); f.failedFrom = Object.assign(Object.create(null), st.failedFrom); return f; };

    function validState(st) {
      if (!st || typeof st !== 'object') return false;
      const counts = ['ci', 'mi', 'base', 'delay', 'streak', 'deleted', 'alreadyGone', 'systemSkipped', 'failed', 'rateLimits'];
      if (!counts.every(k => isCount(st[k])) || !['blocks', 'blockedUntil'].every(k => st[k] === undefined || isCount(st[k]))) return false;
      if (st.ci > data.channels.length || (st.ci < data.channels.length && st.mi > data.channels[st.ci][1].length)) return false;
      if (st.base < MIN_DELAY || st.delay < MIN_DELAY || st.base > MAX_DELAY || st.delay > MAX_DELAY) return false;
      if (!st.skippedChannels || typeof st.skippedChannels !== 'object' || Array.isArray(st.skippedChannels)) return false;
      if (!Object.entries(st.skippedChannels).every(([k, v]) => SNOWFLAKE.test(k) && typeof v === 'string' && v.length <= 40)) return false;
      if (st.skippedAt !== undefined && (!st.skippedAt || typeof st.skippedAt !== 'object' || !Object.entries(st.skippedAt).every(([k, v]) => SNOWFLAKE.test(k) && isCount(v)))) return false;
      if (st.pass !== undefined && !(Number.isInteger(st.pass) && st.pass >= 1 && st.pass <= 1000)) return false;
      if (st.failedFrom !== undefined && (!st.failedFrom || typeof st.failedFrom !== 'object' || Array.isArray(st.failedFrom) || !Object.entries(st.failedFrom).every(([k, v]) => SNOWFLAKE.test(k) && isCount(v)))) return false;
      if (st.retry != null && (typeof st.retry !== 'object' || Array.isArray(st.retry) || !Object.entries(st.retry).every(([k, v]) => SNOWFLAKE.test(k) && isCount(v)))) return false;
      if (st.wasRunning !== undefined && typeof st.wasRunning !== 'boolean') return false;
      if (st.pass1 != null && (typeof st.pass1 !== 'object' || !Object.values(st.pass1).every(isCount))) return false;
      return Array.isArray(st.failedIds) && st.failedIds.length <= FAILED_MAX && st.failedIds.every(p => Array.isArray(p) && SNOWFLAKE.test(p[0]) && SNOWFLAKE.test(p[1]));
    }
    const validLog = l => Array.isArray(l) && l.length <= LOG_MAX && l.every(e => Array.isArray(e) && e.length <= 8 && isCount(e[0]) && typeof e[1] === 'string' && e[1].length === 1 && e.every(x => typeof x === 'string' ? x.length <= 40 : typeof x === 'number' && Number.isFinite(x)));

    function load(json) {
      if (running) throw new Error('pause before loading another file');
      if (!json || !SNOWFLAKE.test(json.account) || !Array.isArray(json.channels)) throw new Error('not an ID file');
      let total = 0;
      for (const c of json.channels) {
        if (!Array.isArray(c) || typeof c[0] !== 'string' || !SNOWFLAKE.test(c[0]) || !Array.isArray(c[1]) || !c[1].length || !c[1].every(id => typeof id === 'string' && SNOWFLAKE.test(id)))
          throw new Error('bad entry in ID file');
        total += c[1].length;
      }
      if (total !== json.total) throw new Error(`ID file says ${json.total} messages but has ${total}`);
      if (json.meta !== undefined && !(Array.isArray(json.meta) && json.meta.length === json.channels.length &&
        json.meta.every(m => m && Object.hasOwn(KINDS, m.kind) && (m.server === undefined || (typeof m.server === 'string' && m.server.length <= 100)))))
        throw new Error('bad meta in ID file');
      gen++; data = json; meta = json.meta || null; before = []; s = fresh(); log = []; fp = fingerprint(json); discarded = false;
      let n = 0;
      for (const c of json.channels) { before.push(n); n += c[1].length; }
      const saved = store.get(json.account);
      const legacy = saved && !saved.fp && json.meta === undefined;  // first version, before fingerprints; its lists had no phase info and no reordering UI
      if (saved && saved.account === json.account && saved.total === json.total && (legacy || saved.fp === fp) && validState(saved.state)) s = adopt(saved.state);
      else discarded = !!(saved && saved.account === json.account && saved.state && (saved.state.ci || saved.state.mi));
      const savedLog = store.getLog ? store.getLog(json.account) : null;
      if (savedLog && savedLog.fp === fp && validLog(savedLog.log)) log = savedLog.log;
      onUpdate(status());
      return status();
    }

    let storageError = null;
    const safely = fn => { try { fn(); } catch (e) { storageError = e; } };
    const save = () => safely(() => store.set({ account: data.account, total: data.total, fp, state: s }));
    const done = () => (s.ci < data.channels.length ? before[s.ci] + s.mi : data.total);
    const sec = () => Math.floor(now() / 1000);
    function note(...e) {
      log.push([sec(), ...e]);
      if (log.length > LOG_MAX) { const i = log.findIndex(x => !'SEC'.includes(x[1])); log.splice(i >= 0 ? i : 0, 1); }
      if (store.setLog) try { store.setLog({ fp, log }, data.account); } catch (e) { log.splice(0, log.length >> 1); }  // a full store costs log history, never progress
    }

    function stop(reason) {
      const was = running;
      running = false; stopReason = reason; waiting = null;
      if (was) { s.wasRunning = false; note('E', done(), reason.slice(0, 40)); save(); }  // a tab that is not running never overwrites saved progress
      onUpdate(status());
      return 'stop';
    }

    function countInvalid(res) {
      if (res.status === 429 && res.headers.get('x-ratelimit-scope') === 'shared') return false;
      const t = now();
      invalid.push(t);
      while (invalid.length && t - invalid[0] >= WINDOW) invalid.shift();
      return invalid.length >= INVALID_LIMIT;
    }

    const skipChannel = (ch, reason) => { s.skippedChannels[ch] = reason; s.skippedAt[ch] = s.mi; failStreak = 0; note('C', ch, reason); return 'skip-channel'; };
    const fail = (ch, id, status, code) => {
      s.failed++; if (s.failedIds.length < FAILED_MAX) s.failedIds.push([ch, id]);
      if (!(ch in s.failedFrom)) s.failedFrom[ch] = s.mi;  // one number per chat, so Retry reaches every failure, not just the listed ones
      const unfail = () => { s.failed--; if (s.failedIds.length && s.failedIds[s.failedIds.length - 1][1] === id) s.failedIds.pop(); if (s.failedFrom[ch] === s.mi) delete s.failedFrom[ch]; };
      note('F', status, Number.isInteger(code) ? code : 0);
      const err = status + ':' + code, key = ch + ':' + err, chatError = Number.isInteger(code) && code > 0 && status < 500;
      sameStreak = chatError && key === lastFail ? sameStreak + 1 : 1; lastFail = key;
      if (++failStreak < FAIL_STREAK_MAX) return 'next';
      if (sameStreak >= FAIL_STREAK_MAX && lastErrorSkip !== err) {
        failStreak = sameStreak = 0; lastErrorSkip = err;
        unfail();  // this one is listed with the chat
        return skipChannel(ch, `error ${status} code ${code}`);
      }
      unfail();  // the run stops on this message and retries it on Resume
      return stop(`${FAIL_STREAK_MAX} messages in a row could not be deleted (last: ${status}${code ? ' code ' + code : ''}); stopped to check. Press Resume to try again`);
    };
    const TOO_MANY = 'too many rejected requests in 10 minutes; stopped to protect the account';
    const wait = async (why, ms, alive, online) => { waiting = why; onUpdate(status()); await (online ? untilOnline(ms) : sleep(ms)); if (alive()) waiting = null; return alive(); };

    async function deleteOne(token, ch, id, alive) {
      let netSince = 0, serverTries = 0, cycles = 0;
      for (let attempt = 1; ; attempt++) {
        if (!alive()) return 'halt';
        let res;
        try {
          res = await fetchFn(`${API}/channels/${ch}/messages/${id}`, { method: 'DELETE', headers: { Authorization: token } });
        } catch (e) {
          netSince = netSince || now();
          if (!await wait('network', Math.min(60000, 5000 * 2 ** Math.min(attempt - 1, 4)), alive, true)) return 'halt';
          continue;
        }
        if (!alive()) { if ([401, 403, 429].includes(res.status)) countInvalid(res); return 'halt'; }  // late reply after Pause/restore: Discord still counts it; the message is re-checked next run
        if (netSince) { note('N', Math.round((now() - netSince) / 1000)); netSince = 0; }
        if (res.status === 204 || res.status === 200) {
          s.deleted++; failStreak = 0; outage = 0; s.blocks = 0; lastErrorSkip = '';
          if (++s.streak >= 100) { s.streak = 0; s.delay = Math.max(s.base, s.delay - 100); }
          const after = parseFloat(res.headers.get('x-ratelimit-reset-after'));
          if (res.headers.get('x-ratelimit-remaining') === '0' && after > 0) await wait('rate limit', Math.min(after, 60) * 1000, alive);
          return 'next';
        }
        let body = null;
        try { body = await res.json(); } catch (e) { }
        if (!body || typeof body !== 'object') body = {};
        const code = body.code;

        if (res.status === 429) {
          s.rateLimits++; s.streak = 0;
          if (countInvalid(res)) return stop(TOO_MANY);
          const given = body.retry_after ?? res.headers.get('retry-after'), n = given === null || given === undefined || given === '' ? NaN : Number(given), retry = n >= 0 ? Math.max(n, 1) : NaN;  // 0 means a short wait; negative or junk means no usable time
          if (!(retry > 0)) {
            if (s.blocks >= BLOCK_WAITS.length) { s.blocks = 0; return stop('Discord kept refusing for over 7 hours (possible block); stopped, try again tomorrow'); }
            note('B', BLOCK_WAITS[s.blocks]);
            s.blockedUntil = now() + BLOCK_WAITS[s.blocks++] * 60000; save();
            if (!await wait('possible block', s.blockedUntil - now(), alive)) return 'halt';
            s.blockedUntil = 0;
            continue;
          }
          if (res.headers.get('x-ratelimit-scope') !== 'shared') s.delay = Math.min(s.delay + 250, MAX_DELAY);
          note('R', Math.round(retry * 10) / 10, String(res.headers.get('x-ratelimit-scope') || '-').slice(0, 8), s.delay);
          if (!await wait('rate limit', Math.min(retry, 600) * 1000 + 500, alive)) return 'halt';
          continue;
        }
        if (res.status === 401) { countInvalid(res); return stop('Discord logged you out. Log in again, paste Bivod again and press Resume'); }
        if (res.status === 403 && countInvalid(res)) return stop(TOO_MANY);
        if (code === 40002) return stop('Discord wants you to verify your account (40002). Do that in Discord, then paste Bivod again and press Resume');
        if (code === 10008) { s.alreadyGone++; failStreak = 0; outage = 0; s.blocks = 0; lastErrorSkip = ''; return 'next'; }
        if (code === 50021) { s.systemSkipped++; failStreak = 0; outage = 0; s.blocks = 0; lastErrorSkip = ''; return 'next'; }  // Discord sends this with 400 or 403
        const channelGone = { 50001: 'no access', 50013: 'no permission', 10003: 'channel deleted', 50083: 'archived thread', 160005: 'locked thread' }[code];
        if (channelGone) return skipChannel(ch, channelGone);
        if (res.status >= 500) {
          note('X', res.status);
          if (++serverTries < 8) { if (!await wait('Discord trouble', Math.min(60000, 5000 * 2 ** (serverTries - 1)), alive)) return 'halt'; continue; }
          if (outage++ && ++cycles <= 3) { note('O', 10); serverTries = 0; if (!await wait('Discord outage', 600000, alive)) return 'halt'; continue; }
        }
        return fail(ch, id, res.status, code);
      }
    }

    async function run() {
      if (running) return 'already running';
      if (!data) throw new Error('load the ID file first');
      const token = getToken();
      if (!token) { stopReason = 'could not read your Discord login. Reload Discord, paste Bivod again and press Resume'; onUpdate(status()); return 'stop'; }
      running = true; stopReason = null; failStreak = 0; sameStreak = 0; outage = 0; lastErrorSkip = ''; s.wasRunning = true; storageError = null; recent = []; save();
      started = lastSample = now(); doneAtStart = done();
      const my = ++gen, alive = () => running && gen === my;
      note('S', done(), s.delay, s.pass);
      onUpdate(status());
      try {
        if (s.blockedUntil > now() && !await wait('possible block', s.blockedUntil - now(), alive)) return;  // a crash mid-backoff does not restart the ladder
        while (alive() && s.ci < data.channels.length) {
          const [ch, ids] = data.channels[s.ci];
          if (!s.skippedChannels[ch] && (!s.retry || Object.hasOwn(s.retry, ch))) {
            if (s.retry && s.mi < s.retry[ch]) s.mi = s.retry[ch];
            while (alive() && s.mi < ids.length) {
              const r = await deleteOne(token, ch, ids[s.mi], alive);
              if (gen !== my || r === 'stop' || r === 'halt') return;
              if (r === 'skip-channel') { save(); if (!await wait(null, Math.max(s.delay, 1000), alive)) return; break; }
              s.mi++;
              save();
              if (storageError) return stop('browser storage is full or blocked, so progress cannot be saved; free some space, then Resume');
              if (now() - lastSample >= SAMPLE_EVERY) {
                const d = done();
                note('P', d, s.deleted, s.alreadyGone, s.delay, d > doneAtStart ? Math.round((now() - started) / (d - doneAtStart)) : 0);
                lastSample = now();
              }
              recent.push([now(), shown()[0]]); while (recent.length > 2 && now() - recent[0][0] > 30 * 60000) recent.shift();
              onUpdate(status());
              if (!await wait(null, s.delay, alive)) return;
            }
            if (!alive()) return;
          }
          s.ci++; s.mi = 0; save();
        }
        if (alive()) stop('finished');
      } catch (e) {
        if (gen === my) stop('crashed: ' + e.message);
      }
    }

    function phase() {
      if (s.ci >= data.channels.length) return 'Done';
      if (!meta) return '';
      const m = meta[s.ci];
      return m.kind === 'server' ? (m.server || 'Server') : KINDS[m.kind];
    }

    const starts = () => Float64Array.from(before, b => b / Math.max(1, data.total));

    function channelMap() {
      if (!data) return new Uint8Array(0);
      return Uint8Array.from(data.channels, ([ch], i) => s.skippedChannels[ch] ? 2 : i < s.ci ? 1 : i === s.ci ? 3 : 0);
    }

    const firstPass = () => s.pass > 1 ? s.pass1 : { deleted: s.deleted, alreadyGone: s.alreadyGone, systemSkipped: s.systemSkipped, failed: s.failed, skippedChannels: Object.keys(s.skippedChannels).length };
    function startVerify() {
      if (running) throw new Error('pause before starting the verify pass');
      if (!data || s.ci < data.channels.length) throw new Error('finish the first pass before verifying');
      gen++; s = Object.assign(fresh(), { pass: s.pass + 1, pass1: firstPass(), base: s.base, delay: s.base });
      save();
      return run();
    }

    // a short pass over only the out-of-reach chats and failed messages, each from where it stopped
    function startRetry() {
      if (running) throw new Error('pause before retrying');
      if (!data || s.ci < data.channels.length) throw new Error('finish this pass before retrying');
      const from = {}, at = new Map(data.channels);
      for (const ch of Object.keys(s.skippedChannels)) from[ch] = s.skippedAt[ch] || 0;
      for (const [ch, i] of Object.entries(s.failedFrom)) if (at.has(ch)) from[ch] = Math.min(from[ch] ?? i, i);
      for (const [ch, id] of s.failedIds) { const i = at.has(ch) ? at.get(ch).indexOf(id) : -1; if (i >= 0) from[ch] = Math.min(from[ch] ?? i, i); }  // states saved before failedFrom existed
      if (!Object.keys(from).length) throw new Error('nothing is out of reach or failed');
      gen++; s = Object.assign(fresh(), { pass: s.pass + 1, pass1: firstPass(), retry: from, base: s.base, delay: s.base });
      save();
      return run();
    }

    // what a retry pass has done and has to do, counted in messages
    function shown() {
      if (!s.retry) return [done(), data.total];
      let d = 0, t = 0;
      data.channels.forEach(([ch, ids], i) => {
        if (!Object.hasOwn(s.retry, ch)) return;
        const n = ids.length - s.retry[ch]; t += n;
        if (i < s.ci) d += n; else if (i === s.ci) d += Math.max(0, s.mi - s.retry[ch]);
      });
      return [d, t];
    }

    function outOfReach() {
      if (!data) return [];
      const groups = new Map();
      data.channels.forEach(([ch, ids], i) => {
        const reason = s.skippedChannels[ch];
        if (!reason) return;
        const m = meta ? meta[i] : null, key = reason + '|' + (m ? m.kind + '|' + (m.server || '') : '');
        const g = groups.get(key) || { reason, kind: m ? m.kind : null, server: (m && m.server) || null, chats: 0, messages: 0 };
        g.chats++; g.messages += ids.length - (s.skippedAt[ch] || 0); groups.set(key, g);
      });
      return [...groups.values()].sort((a, b) => b.messages - a.messages);
    }

    function leftovers() {
      if (!data) return null;
      return {
        account: data.account, pass: s.pass, totalInFile: data.total,
        unreachableChannels: data.channels.filter(([ch]) => s.skippedChannels[ch]).map(([ch, ids]) => ({ channel: ch, reason: s.skippedChannels[ch], messageIds: ids.slice(s.skippedAt[ch] || 0) })),
        failedMessages: s.failedIds.map(([channel, message]) => ({ channel, message })),
        failedTotal: s.failed,  // the list keeps the first 2000
      };
    }

    function checkpoint() {
      if (!data) return null;
      return { bivod: 1, account: data.account, total: data.total, fp, savedAt: new Date(now()).toISOString(), state: JSON.parse(JSON.stringify(s)), log: log.slice() };
    }

    const rankOf = st => ((st.pass || 1) - 1) * (data.total + 1) + (st.ci < data.channels.length ? before[st.ci] + st.mi : data.total);
    function progressOf(cp) {  // how far along a copy is: pass first, then position; -1 if it is not for this list
      if (!data || !cp || cp.bivod !== 1 || cp.account !== data.account || cp.total !== data.total || cp.fp !== fp || !validState(cp.state)) return -1;
      return rankOf(cp.state);
    }

    function restore(cp) {
      if (running) throw new Error('pause before restoring progress');
      if (!data) throw new Error('load the ID file first');
      if (!cp || cp.bivod !== 1 || cp.account !== data.account || cp.total !== data.total || cp.fp !== fp) throw new Error('this progress file belongs to a different ID list');
      if (!validState(cp.state)) throw new Error('this progress file is damaged');
      gen++; s = adopt(cp.state); discarded = false; storageError = null;
      if (validLog(cp.log)) log = cp.log.slice();
      save(); if (store.setLog) try { store.setLog({ fp, log }, data.account); } catch (e) { }
      if (storageError) throw new Error('browser storage is full or blocked; the progress is loaded but not saved');
      onUpdate(status());
      return status();
    }

    function status() {
      if (!data) return { loaded: false };
      const [d, total] = shown(), left = total - d;
      const [a, b] = [recent[0], recent[recent.length - 1]];
      const rate = running && recent.length > 1 && b[1] > a[1] ? (b[0] - a[0]) / (b[1] - a[1]) : 0;
      let unreachable = 0;
      for (const [ch, ids] of data.channels) if (s.skippedChannels[ch]) unreachable += ids.length - (s.skippedAt[ch] || 0);
      return {
        running, stopReason, waiting,
        progress: `${(d / Math.max(1, total) * 100).toFixed(2)}% (${d}/${total})`,
        channel: `${Math.min(s.ci + 1, data.channels.length)}/${data.channels.length}`,
        inChannel: s.ci < data.channels.length ? `${s.mi}/${data.channels[s.ci][1].length}` : 'done',
        deleted: s.deleted, alreadyGone: s.alreadyGone, systemSkipped: s.systemSkipped, failed: s.failed,
        rateLimits: s.rateLimits, delayMs: s.delay,
        skippedChannels: Object.keys(s.skippedChannels).length, unreachableMessages: unreachable,
        eta: rate ? `${(left * rate / 3600000).toFixed(1)} h` : '-',
        pass: s.pass, phase: phase(), paceSec: rate ? +(rate / 1000).toFixed(1) : null,
        etaHours: rate ? left * rate / 3600000 : null, done: d, total, retrying: !!s.retry, logEvents: log.length, discardedProgress: discarded, rank: rankOf(s),
      };
    }

    return {
      load, run, status, channelMap, starts, startVerify, startRetry, outOfReach, leftovers, checkpoint, restore, progressOf,
      wasRunning: () => !!(data && s.wasRunning && s.ci < data.channels.length),
      mark: (...e) => { if (running) note(...e); },
      halt: reason => stop(reason),
      stayPaused: () => { if (data && !running && s.wasRunning) { s.wasRunning = false; save(); } },
      stop: () => stop('stopped by you'),
      setDelay: ms => { s.base = s.delay = Math.max(MIN_DELAY, Math.min(MAX_DELAY, Math.round(Number(ms) || BASE_DELAY))); if (running) save(); return s.delay; },  // a paused tab never overwrites saved progress
      report: () => ({ skippedChannels: { ...s.skippedChannels }, failedIds: s.failedIds.map(p => p.slice()) }),
    };
  }

  if (typeof module !== 'undefined') { module.exports = { createBivod, fingerprint }; return; }

  // Discord removes window.localStorage; a blank iframe still reaches the same storage
  const frame = Object.assign(document.createElement('iframe'), { hidden: true });
  const LS = document.body.appendChild(frame).contentWindow.localStorage;
  const getToken = () => {
    try { const t = JSON.parse(LS.token); if (typeof t === 'string' && t) return t; } catch (e) { }
    try {
      let m; window.webpackChunkdiscord_app.push([[''], {}, r => { m = Object.values(r.c); }]);
      return m.find(x => x?.exports?.default?.getToken !== void 0).exports.default.getToken();
    } catch (e) { return null; }
  };
  const getUserId = () => { try { return JSON.parse(LS.user_id_cache); } catch (e) { return null; } };
  const KEY = 'message-wiper-v1';  // kept from the first version so saved progress carries over
  const read = k => { try { return JSON.parse(LS.getItem(k)); } catch (e) { return null; } };
  // one slot per account, so a second account never overwrites the first; the old shared slot is still read once
  const store = {
    get: a => { const v = read(KEY + ':' + a), old = read(KEY); return v || (old && old.account === a ? old : null); },
    set: v => LS.setItem(KEY + ':' + v.account, JSON.stringify(v)),
    getLog: a => read('bivod-log-v1:' + a) || read('bivod-log-v1'),
    setLog: (v, a) => LS.setItem('bivod-log-v1:' + a, JSON.stringify(v)),
  };

  for (const old of new Set([window.__bivod, window.__wiper])) if (old) (old.dispose || old.stop)();
  document.getElementById('message-wiper')?.remove(); document.getElementById('bivod')?.remove();

  const SHELL = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round">' +
    '<path d="M12 19.5 4.4 9.6a8.6 8.6 0 0 1 15.2 0Z" stroke-width="1.6"/><path d="M12 19.5 8.1 6.6M12 19.5V4.9M12 19.5l3.9-12.9" stroke-width="1.3"/><path d="M10 21h4" stroke-width="1.6"/></svg>';
  const host = document.createElement('div');
  host.id = 'bivod';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    :host { all: initial; }
    .p { --kelp:#163a3f; --kelp2:#21494f; --foam:#eaf4f2; --mist:#9dbdb8; --glass:#7fc8b8; --sand:#c9b79c; --nacre:#e9b7a7; --sun:#e8c26a; --anemone:#ff8f8c;
      position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; width: 360px; max-width: calc(100vw - 32px); max-height: calc(100vh - 32px); overflow: auto; box-sizing: border-box;
      background: var(--kelp); color: var(--foam); border-radius: 16px; padding: 14px 18px 16px;
      box-shadow: 0 1px 0 #ffffff12 inset, 0 20px 44px #00141a99; font: 13px/1.45 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
    .num { font-family: Bahnschrift, "DIN Alternate", "Segoe UI", system-ui, sans-serif; font-variant-numeric: tabular-nums; }
    header { display: flex; align-items: center; gap: 7px; color: var(--glass); }
    .mark { font: 600 15px/1 Bahnschrift, "Segoe UI", system-ui, sans-serif; color: var(--foam); letter-spacing: .01em; }
    .min { all: unset; margin-left: auto; cursor: pointer; color: var(--mist); width: 22px; height: 22px; display: grid; place-items: center; border-radius: 6px; font-size: 16px; }
    .min:hover { background: var(--kelp2); }
    .intro { margin: 10px 0 0; color: var(--mist); }
    .big { font-size: 54px; line-height: 1; margin: 12px 0 2px; font-weight: 600; letter-spacing: -0.015em; }
    .big small { font-size: 22px; color: var(--mist); font-weight: 400; margin-left: 2px; }
    .sub { color: var(--mist); }
    canvas { display: block; width: 100%; height: 34px; margin: 14px 0 10px; border-radius: 6px; }
    .now { margin: 0 0 12px; }
    dl { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 2px 10px; margin: 0 0 12px; }
    dl div { display: flex; flex-direction: column-reverse; justify-content: flex-end; }
    dd { margin: 0; font-size: 17px; white-space: nowrap; }
    dd.long { font-size: 14px; }
    dt { color: var(--mist); font: 11.5px/1.35 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
    .pace { color: var(--mist); margin: 0 0 14px; }
    .pace:empty { display: none; }
    .note { margin: 0 0 12px; padding: 8px 10px; border-radius: 9px; background: #e8c26a1c; color: var(--sun); }
    .note.bad { background: #ff8f8c1c; color: var(--anemone); }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    button { font: inherit; font-weight: 600; border: 0; border-radius: 9px; padding: 7px 13px; cursor: pointer; background: var(--kelp2); color: var(--foam); }
    button:hover { filter: brightness(1.12); }
    button.go { background: var(--glass); color: #0f2d31; }
    button:disabled { opacity: .45; cursor: default; filter: none; }
    button:focus-visible, .min:focus-visible, label.file:focus-within { outline: 2px solid var(--glass); outline-offset: 2px; }
    label.file { display: block; padding: 14px; border: 1.5px dashed #9dbdb866; border-radius: 11px; text-align: center; cursor: pointer; color: var(--mist); margin: 12px 0 0; }
    label.file:hover { border-color: var(--glass); color: var(--foam); }
    label.file input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .p.empty .live { display: none; }
    .p:not(.empty) .intro { display: none; }
    .p.mini .body, .p.mini .intro { display: none; }
    .state { display: none; font: 600 12px/1 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; color: var(--mist); margin-left: 10px; vertical-align: middle; }
    .p.mini .state { display: inline; }
    .state.bad { color: var(--anemone); }
    .p.mini .big { font-size: 20px; margin: 6px 0 0; }
    label.link { color: var(--mist); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; font-size: 12px; }
    label.link:hover { color: var(--foam); }
    label.link input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    label.link:focus-within { outline: 2px solid var(--glass); outline-offset: 2px; border-radius: 3px; }
    .links { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 10px 0 0; }
    label.check { display: inline-flex; align-items: center; gap: 6px; color: var(--mist); font-size: 12px; cursor: pointer; }
    label.check input { accent-color: var(--glass); margin: 0; }
    .reach { margin: 0 0 12px; padding: 10px 12px; border-radius: 9px; background: var(--kelp2); }
    .reach h3 { margin: 0 0 6px; font-size: 13px; color: var(--sun); }
    .reach ul { list-style: none; margin: 0; padding: 0; }
    .reach li { margin: 0 0 8px; }
    .reach li b { font-weight: 600; }
    .reach li span, .reach p { display: block; color: var(--mist); font-size: 12px; }
    .reach p { margin: 4px 0 0; }
    .hidden { display: none !important; }
  </style>
  <section class="p empty" role="region" aria-label="Bivod">
    <header>${SHELL}<span class="mark">Bivod</span><button class="min" aria-label="Minimise" title="Minimise">–</button></header>
    <p class="intro">Deletes the messages in your ID list. It never reads or shows what they said. Make the list from your own data package with prepare.html.</p>
    <div class="big num live"><span class="pct">0</span><small>%</small><span class="state"></span></div>
    <div class="body">
      <div class="sub num live"><span class="done">0</span> of <span class="total">0</span> messages</div>
      <label class="file"><input type="file" class="ids" accept=".json,application/json"><span>Choose your ID list (ids-….json)</span></label>
      <div class="live">
        <canvas aria-hidden="true"></canvas>
        <p class="now"></p>
        <dl class="num">
          <div><dt>Deleted</dt><dd class="deleted">0</dd></div>
          <div><dt>Already gone</dt><dd class="gone">0</dd></div>
          <div><dt>Can't delete</dt><dd class="sys">0</dd></div>
          <div><dt>Out of reach</dt><dd class="unr">0</dd></div>
        </dl>
        <p class="pace num"></p>
        <p class="note hidden" role="status"></p>
        <div class="reach hidden"><h3>Out of reach</h3><ul></ul>
          <p>To see which chats these are by name: press Save leftovers report, then open prepare.html, choose your data package, then that report (last step, After a run). Fix what you can, then press Retry out-of-reach. It covers only these chats, each from where it stopped. Whatever stays out of reach: press Save leftovers report and send it to Discord through their support site's privacy request form.</p></div>
        <div class="row">
          <button class="go start" disabled>Start</button>
          <button class="go retry hidden">Retry out-of-reach</button>
          <button class="verify hidden">Verify</button>
          <button class="save hidden">Save progress</button>
          <button class="report hidden">Save leftovers report</button>
        </div>
        <p class="links hidden"><label class="link">Use a different ID list<input type="file" class="ids2" accept=".json,application/json"></label>
          <label class="link">Restore from a progress file<input type="file" class="cp" accept=".json,application/json"></label>
          <label class="check"><input type="checkbox" class="auto"> Save backup files automatically</label></p>
      </div>
    </div>
  </section>`;
  document.body.appendChild(host);
  const $ = sel => root.querySelector(sel);
  const fmt = n => Number(n).toLocaleString('en-US');
  const canvas = $('canvas');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  let account = null, ids = null, map = new Uint8Array(0), starts = new Float64Array(0), phaseT = 0, timer = null, owner = null;

  const grain = i => { const v = Math.sin(i * 12.9898) * 43758.5453; return v - Math.floor(v); };

  function draw() {
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !map.length) return;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const st = lastSt, xe = Math.min(w, st.done / Math.max(1, st.total) * w);
    g.fillStyle = '#c9b79c38'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 300; i++) { g.fillStyle = i % 3 ? '#c9b79c70' : '#eaf4f230'; g.fillRect(grain(i) * w, grain(i + 999) * h, 1.4, 1.4); }
    if (xe > 0) {
      const wave = y => xe + 2.6 * Math.sin(y / 4.5 + phaseT) + 1.3 * Math.sin(y / 2.1 - phaseT * 1.6);
      g.beginPath(); g.moveTo(0, 0);
      for (let y = 0; y <= h; y += 2) g.lineTo(wave(y), y);
      g.lineTo(0, h); g.closePath();
      g.fillStyle = '#7fc8b8'; g.globalAlpha = 0.42; g.fill(); g.globalAlpha = 1;
      g.beginPath();
      for (let y = 0; y <= h; y += 2) y ? g.lineTo(wave(y), y) : g.moveTo(wave(y), y);
      g.strokeStyle = '#eaf4f2cc'; g.lineWidth = 1.5; g.stroke();
    }
    for (let i = 0; i < map.length; i++) if (map[i] === 2) {
      g.fillStyle = '#e8c26a'; g.beginPath(); g.arc(Math.max(3, starts[i] * w), h * (0.3 + 0.4 * grain(i + 7)), 2.2, 0, 7); g.fill();
    }
    if (st.running && xe < w) { g.fillStyle = '#e9b7a7'; g.fillRect(xe + 4, h * 0.2, 2, h * 0.6); }
  }

  function animate(on) {
    if (on && !timer && !calm.matches) timer = setInterval(() => { if (!$('.p').classList.contains('mini')) { phaseT += 0.18; draw(); } }, 90);
    if ((!on || calm.matches) && timer) { clearInterval(timer); timer = null; }
  }

  let holdUntil = 0;
  function note(text, bad, hold) {  // hold: keep a message visible for that many ms even while progress updates
    if (!text && Date.now() < holdUntil) return;
    holdUntil = hold ? Date.now() + hold : 0;
    const n = $('.note'); n.textContent = text || ''; n.classList.toggle('hidden', !text); n.classList.toggle('bad', !!bad);
  }

  const WAITING = {
    network: 'Waiting for the internet to come back. Nothing is skipped.',
    'rate limit': 'Discord asked Bivod to slow down. Waiting, then carrying on.',
    'Discord trouble': 'Discord is having trouble. Retrying shortly.',
    'Discord outage': 'Discord seems to be down. Checking again every 10 minutes.',
    'possible block': 'Discord is refusing requests for now. Waiting a while before one careful retry.',
  };

  const WHERE = { dm: 'direct messages', group: 'group chats', left: 'servers you left' };
  const ADVICE = {
    'no access': { group: 'You left these group chats. Ask someone in each to add you back.', left: 'You left these servers. Rejoin them.', server: 'You can no longer see these channels. Ask a moderator for access.', dm: 'Discord no longer lets you into these chats. Only Discord can remove these.', '': 'You left these chats or servers, or lost access to them. Rejoin, or get added back.' },
    'no permission': 'Discord refused permission here. Ask a server moderator to delete them.',
    'channel deleted': 'These chats no longer exist. Only Discord can remove what is left.',
    'archived thread': 'These threads are archived. Reopen each one (sending any message reopens it, or ask a moderator). Delete the message you sent to reopen it yourself; it isn\'t in your list.',
    'locked thread': 'A moderator locked these threads. Ask one to unlock them.',
  };
  let reachKey = '';
  function showReach() {
    const groups = wiper.outOfReach(), st = wiper.status(), key = JSON.stringify(groups) + st.failed;
    if (key === reachKey) return;
    reachKey = key;
    const rows = groups.map(g => {
      const a = ADVICE[g.reason], advice = typeof a === 'object' ? a[g.kind || ''] || a[''] : a || 'Discord refused these with an unusual error. Press Retry out-of-reach later.';
      const where = g.kind === 'server' ? g.server || 'a server' : WHERE[g.kind] || '';
      const li = document.createElement('li');
      li.append(Object.assign(document.createElement('b'), { textContent: `${fmt(g.messages)} messages in ${fmt(g.chats)} chat${g.chats === 1 ? '' : 's'}${where ? ', ' + where : ''}` }),
        Object.assign(document.createElement('span'), { textContent: advice }));
      return li;
    });
    if (st.failed) rows.push(Object.assign(document.createElement('li'), { textContent: `${fmt(st.failed)} messages failed with an error. Retry out-of-reach tries each of those chats again from its first failed message.` }));
    $('.reach ul').replaceChildren(...rows);
  }

  let lastSt = null;
  function show(st) {
    if (!st || st.loaded === false) return;
    lastSt = st;
    const problem = st.stopReason && !['finished', 'stopped by you'].includes(st.stopReason);
    $('.state').textContent = problem ? 'stopped, open to see why' : st.running ? (st.waiting ? 'waiting' : 'running') : st.phase === 'Done' ? 'done' : 'paused';
    $('.state').classList.toggle('bad', !!problem);
    const finished = st.phase === 'Done';
    $('.pct').textContent = st.done && st.done < st.total ? (Math.floor(st.done / st.total * 1000) / 10).toFixed(1) : String(st.done ? 100 : 0);
    $('.done').textContent = fmt(st.done); $('.total').textContent = fmt(st.total);
    $('.deleted').textContent = fmt(st.deleted); $('.gone').textContent = fmt(st.alreadyGone);
    $('.sys').textContent = fmt(st.systemSkipped); $('.unr').textContent = fmt(st.unreachableMessages);
    for (const dd of root.querySelectorAll('dd')) dd.classList.toggle('long', dd.textContent.length > 7);
    const [c, n] = st.channel.split('/');
    const what = st.retrying ? 'Retry' : st.pass > 1 ? 'Verify' : 'First pass';
    $('.now').textContent = finished
      ? (st.pass === 1 ? 'First pass done.' : `${what} done. ${st.deleted ? fmt(st.deleted) + ' more were deleted on this pass.' : 'Nothing more was deleted.'}`) + (st.unreachableMessages || st.failed ? '' : ' Nothing left that Bivod can reach.')
      : st.retrying ? `Retrying out-of-reach chats${st.phase ? ': ' + st.phase : ''}` : `${st.pass > 1 ? 'Verifying: ' : ''}${st.phase ? st.phase + ', ' : ''}chat ${fmt(c)} of ${fmt(n)}`;
    const h = st.etaHours, plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
    const left = h >= 48 ? plural(Math.round(h / 24), 'day') : h >= 1 ? plural(Math.round(h), 'hour') : plural(Math.max(1, Math.round(h * 60)), 'minute');
    $('.pace').textContent = st.running && WAITING[st.waiting] ? WAITING[st.waiting]
      : st.running && st.paceSec ? `${st.paceSec} s per message, about ${left} left` : st.running ? 'Measuring pace…'
      : !finished && st.done && !countdown ? 'Paused. Progress is saved; you can close this tab and resume later.' : '';
    const start = $('.start');
    start.disabled = !account || finished;
    start.textContent = st.running || countdown ? 'Pause' : st.done > 0 && !finished ? 'Resume' : 'Start';
    start.classList.toggle('go', !(st.running || countdown));
    start.classList.toggle('hidden', finished && !st.running);
    const leftover = finished && !st.running && (st.unreachableMessages > 0 || st.failed > 0);
    $('.verify').classList.toggle('hidden', !(finished && !st.running));
    $('.retry').classList.toggle('hidden', !leftover);
    $('.reach').classList.toggle('hidden', !leftover);
    if (leftover) showReach();
    for (const sel of ['.save', '.report', '.links']) $(sel).classList.toggle('hidden', st.running || !account);
    if (st.stopReason && !['finished', 'stopped by you'].includes(st.stopReason)) note(st.stopReason[0].toUpperCase() + st.stopReason.slice(1) + '.', true);
    else if (countdown || Date.now() < holdUntil) { }
    else if (!st.running && st.discardedProgress) note('This is a different ID list from your saved progress. Choose the original file to go back to it. Pressing Start begins this list from the top and replaces that progress.', true);
    else if (st.failed && !st.running && !finished) note(`${fmt(st.failed)} messages failed. Retry out-of-reach tries them again at 100%.`);
    else if (st.running) note(null);
    map = wiper.channelMap(); draw(); animate(st.running);
    keepSafe(st);
  }

  const stored = read('bivod-prefs-v1') || {}, prefs = { backups: stored.backups !== false, told: stored.told === true };
  const savePrefs = () => { try { LS.setItem('bivod-prefs-v1', JSON.stringify(prefs)); } catch (e) { } };
  let ready = false, ranHere = false, mirrored = -1, lastStop = null, countdown = null, mark = null;
  const mirror = () => { mirrored = wiper.status().rank + (wiper.status().running ? 'r' : 'p'); return idb('readwrite', x => x.put(wiper.checkpoint(), 'progress:' + account)).catch(() => { }); };
  // only the tab that ran writes copies, and only after it has checked for a better one
  function keepSafe(st) {
    if (!ready || !ranHere || !account) return;
    if (st.running ? Math.abs(st.rank - parseInt(mirrored)) >= 10 || !String(mirrored).endsWith('r') : mirrored !== st.rank + 'p') mirror();
    if (st.running) lastStop = null;
    if (!prefs.backups) return;
    const bucket = Math.floor(st.done / st.total * 20);
    if (!mark) mark = read('bivod-backup-v1') || {};
    if (mark.account !== account || mark.pass !== st.pass || bucket < mark.bucket) mark = { account, pass: st.pass, bucket, at: Date.now() };
    const stopped = !st.running && st.stopReason && st.stopReason !== 'stopped by you' && st.stopReason !== lastStop;
    const gap = Date.now() - mark.at;  // never more than one routine backup per 10 minutes
    if (stopped || (st.running && ((bucket > mark.bucket && gap > 600e3) || gap > 6 * 3600e3))) {
      const pct = Math.floor(st.done / st.total * 100);
      download(wiper.checkpoint(), `bivod-backup-${account.slice(-4)}-${st.pass > 1 ? (st.retrying ? 'retry' : 'verify') + st.pass + '-' : ''}${String(pct).padStart(3, '0')}pct${st.stopReason === 'finished' ? '-finished' : ''}.json`);
      if (!prefs.told) { prefs.told = true; savePrefs(); note('Bivod saved a backup file to your Downloads, and will keep doing so as it goes. If the browser asks to allow downloads, choose Allow.', false, 30000); }
      Object.assign(mark, { bucket, at: Date.now() });
      if (stopped) lastStop = st.stopReason;
      try { LS.setItem('bivod-backup-v1', JSON.stringify(mark)); } catch (e) { }
    }
  }

  const untilOnline = ms => new Promise(r => {
    const done = () => { clearTimeout(t); window.removeEventListener('online', done); r(); };
    const t = setTimeout(done, ms); window.addEventListener('online', done);
  });
  const wiper = createBivod({
    fetchFn: (url, init) => {
      if (!frame.isConnected) { setTimeout(() => wiper.halt('something removed part of Bivod from the page; paste Bivod again and press Resume')); return Promise.reject(new Error('frame gone')); }
      return frame.contentWindow.fetch(url, { ...init, signal: AbortSignal.timeout(30000) });  // a stuck connection after sleep counts as a network drop
    },
    sleep: ms => new Promise(r => setTimeout(r, ms)),  // shortcut: browsers slow timers in hidden tabs; keep this tab in front
    now: () => Date.now(), store, getToken, untilOnline, onUpdate: st => show(st),
  });

  let dbp = null;
  const db = () => dbp || (dbp = new Promise((ok, no) => {
    const r = frame.contentWindow.indexedDB.open('bivod', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => ok(r.result); r.onerror = () => { dbp = null; no(r.error); };
  }));
  const idb = async (mode, fn) => { const d = await db(); return new Promise((ok, no) => { const tx = d.transaction('files', mode); const q = fn(tx.objectStore('files')); tx.oncomplete = () => ok(q && q.result); tx.onerror = () => no(tx.error); }); };

  let opened = 0;
  async function open(json, from) {
    clearTimeout(countdown); countdown = null;
    if (!getUserId()) throw new Error('Could not tell which account is logged in. Reload Discord and paste Bivod again.');
    if (json.account !== getUserId()) throw new Error('This ID list is for a different account than the one logged in.');
    const mine = ++opened;
    wiper.load(json);  // throws on a bad list, leaving the current one fully working
    ready = false; mirrored = -1; ranHere = false;
    account = json.account; ids = json; starts = wiper.starts();
    $('label.file').classList.add('hidden'); $('.p').classList.remove('empty');
    let msg = from === 'memory' && wiper.status().done ? `Picked up where you left off: ${fmt(wiper.status().done)} of ${fmt(wiper.status().total)} done.` : null, bad = false;
    const copy = await idb('readonly', x => x.get('progress:' + json.account)).catch(() => null) || await idb('readonly', x => x.get('progress')).catch(() => null);
    if (mine !== opened) return;  // a newer open took over
    if (wiper.progressOf(copy) > wiper.status().rank) {
      try { wiper.restore(copy); msg = `Recovered your progress from Bivod's backup copy: ${fmt(wiper.status().done)} of ${fmt(wiper.status().total)} done.`; }
      catch (e) { msg = `Found a newer backup copy but could not use it: ${e.message}.`; bad = true; }
    }
    ready = true;
    note(msg, bad, msg ? 12000 : 0); show(wiper.status());
    let writable = true;
    try { LS.setItem('bivod-probe', '1'); LS.removeItem('bivod-probe'); } catch (e) { writable = false; }
    if (!writable) note('Browser storage is full or blocked, so Bivod cannot save progress. Free some space, then reload.', true);
    else if (wiper.wasRunning()) {
      const held = navigator.locks && (await navigator.locks.query()).held.some(l => l.name === 'bivod-run');
      if (mine !== opened) return;
      if (held && !owner) note('Bivod is open in another tab. This one stays paused.', false, 12000); else autoResume();
    }
  }

  function autoResume() {
    if (countdown) return;
    let left = 15;
    const tick = () => {
      if (left === 0) { countdown = null; return start(); }
      if (left === 15) note('Bivod was interrupted. Resuming in 15 seconds. Press Pause to stay paused.', false, 16000);  // announced once, not every second
      left--; countdown = setTimeout(tick, 1000); show(wiper.status());
    };
    tick();
  }

  function download(obj, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: 'application/json' }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const remember = json => idb('readwrite', x => x.put(json, 'ids:' + json.account)).catch(() => note('Could not remember the ID list for next time; you may need to choose it again after a reload.'));
  $('.ids').onchange = $('.ids2').onchange = async ({ currentTarget: input }) => {
    try {
      if (wiper.status().running) throw new Error('Pause before choosing a different ID list.');
      const json = JSON.parse(await input.files[0].text());
      if (!json || typeof json !== 'object') throw new SyntaxError('not an ID list');
      picked = true;
      await open(json, 'file');
      if (!wiper.status().discardedProgress) remember(json);  // a list that set progress aside is only remembered once it is started
    } catch (err) { note(err instanceof SyntaxError ? 'That is not an ID list made by prepare.html.' : err.message, true); }
    input.value = '';
  };
  $('.cp').onchange = async ({ currentTarget: input }) => {
    clearTimeout(countdown); countdown = null;
    try {
      if (!await claim()) { input.value = ''; return; }
      const st = wiper.restore(JSON.parse(await input.files[0].text()));
      ranHere = true; await mirror();
      note(`Progress restored: ${fmt(st.done)} of ${fmt(st.total)} done.`);
    } catch (err) { note(err instanceof SyntaxError ? 'That is not a Bivod progress file.' : err.message[0].toUpperCase() + err.message.slice(1) + '.', true); }
    input.value = '';
  };
  let claiming = false, releaseLock = null;
  async function claim() {
    if (!account) { note('Choose your ID list first.', true); return false; }
    if (getUserId() !== account) { note('The logged-in account changed, so nothing was started.', true); return false; }
    if (owner || !navigator.locks) return true;
    if (claiming) return false;
    claiming = true;
    owner = await new Promise(got => navigator.locks.request('bivod-run', { ifAvailable: true }, lock => { got(!!lock); return lock ? new Promise(r => { releaseLock = r; }) : null; }));
    claiming = false;
    if (!owner) { note('Bivod is running in another tab. Pause it there, or use another browser or profile for a second account.', true); return false; }
    const mine = wiper.checkpoint();
    wiper.load(ids);  // another tab may have moved on since this one opened; keep whichever is further
    if (wiper.progressOf(mine) > wiper.status().rank) try { wiper.restore(mine); } catch (e) { }
    return true;
  }
  async function start() {
    if (!await claim()) return show(wiper.status());
    if (wiper.status().discardedProgress) remember(ids);
    note(null);
    const run = wiper.run();
    if (wiper.status().running) ranHere = true;
    run.catch(err => note(err.message[0].toUpperCase() + err.message.slice(1) + (/[.!?]$/.test(err.message) ? '' : '.'), true));
  }
  $('.start').onclick = () => {
    if (countdown) {
      clearTimeout(countdown); countdown = null; note('Staying paused.'); show(wiper.status());
      (navigator.locks ? navigator.locks.query() : Promise.resolve({ held: [] }))
        .then(q => { if (owner || !q.held.some(l => l.name === 'bivod-run')) wiper.stayPaused(); }, () => wiper.stayPaused());
      return;
    }
    if (wiper.status().running) return wiper.stop();
    start();
  };
  $('.retry').onclick = async () => {
    if (!await claim()) return;
    note(null); ranHere = true; mirrored = -1;
    Promise.resolve().then(() => wiper.startRetry()).catch(err => note(err.message[0].toUpperCase() + err.message.slice(1) + '.', true));
  };
  let verifyArmed = 0;
  $('.verify').onclick = async () => {
    if (Date.now() > verifyArmed) {  // Verify takes as long as the first pass, so it needs a second press
      verifyArmed = Date.now() + 10000;
      const h = ids.total * 2.3 / 3600, long = h >= 48 ? `${Math.round(h / 24)} days` : h >= 1 ? `${Math.round(h)} hours` : `${Math.max(1, Math.round(h * 60))} minutes`;
      return note(`Verify re-sends a delete for all ${fmt(ids.total)} messages, about ${long}. Retry out-of-reach is unavailable until it finishes. Press Verify again within 10 seconds to start.`, false, 10000);
    }
    verifyArmed = 0;
    if (!await claim()) return;
    note(null); ranHere = true; mirrored = -1;
    Promise.resolve().then(() => wiper.startVerify()).catch(err => note(err.message[0].toUpperCase() + err.message.slice(1) + (/[.!?]$/.test(err.message) ? '' : '.'), true));
  };
  $('.save').onclick = () => download(wiper.checkpoint(), `bivod-progress-${new Date().toISOString().slice(0, 16).replace(':', '')}.json`);
  $('.report').onclick = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); download(wiper.leftovers(), `bivod-leftovers-${account.slice(-4)}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.json`); };  // dated, so an older report is never mistaken for the newest
  $('.min').onclick = () => {
    const p = $('.p'), mini = p.classList.toggle('mini');
    $('.min').textContent = mini ? '+' : '–'; $('.min').setAttribute('aria-label', mini ? 'Expand' : 'Minimise'); $('.min').title = mini ? 'Expand' : 'Minimise';
  };
  let hiddenSince = 0;
  function onVisibility() {
    wiper.mark(document.hidden ? 'H' : 'V');
    if (document.hidden) { hiddenSince = Date.now(); return; }
    if (wiper.status().running && Date.now() - hiddenSince > 60000) note('This tab was hidden, so the browser may have slowed Bivod down. Keep it visible.', false, 20000);
    hiddenSince = 0;
  }
  const onLeave = e => { if (wiper.status().running) { e.preventDefault(); e.returnValue = ''; } };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('beforeunload', onLeave);

  for (const input of [$('.ids2'), $('.cp')]) input.addEventListener('click', () => { if (countdown) { clearTimeout(countdown); countdown = null; note(null); show(wiper.status()); } });
  const auto = $('.auto');
  auto.checked = prefs.backups;
  auto.onchange = () => { prefs.backups = auto.checked; savePrefs(); };
  let picked = false;
  idb('readonly', x => x.get('ids:' + getUserId())).then(json => json || idb('readonly', x => x.get('ids'))).then(json => { if (json && !account && !picked) return open(json, 'memory'); })
    .catch(err => { if (!picked) note(err.message, true); });

  function dispose() {
    wiper.stop(); clearTimeout(countdown); countdown = null; clearInterval(timer); timer = null;
    document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('beforeunload', onLeave);
    if (releaseLock) releaseLock(); releaseLock = null; owner = null;
    if (dbp) dbp.then(x => x.close(), () => { }); host.remove(); frame.remove();
  }
  window.__bivod = window.__wiper = Object.freeze({
    status: wiper.status, stop: wiper.stop, setDelay: wiper.setDelay, report: wiper.report, dispose,
    start: () => { if (countdown) { clearTimeout(countdown); countdown = null; start(); } else if (!wiper.status().running) start(); },
  });
})();
