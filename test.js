// Tests the Bivod engine against a fake Discord. Run: node test.js (no network).
const assert = require('assert');
const { createBivod } = require('./bivod.js');

const A = '100000000000000001';
const ch = n => String(200000000000000000n + BigInt(n));
const msg = n => String(300000000000000000n + BigInt(n));
const file = chans => ({ account: A, total: chans.reduce((n, c) => n + c[1].length, 0), channels: chans });

function res(status, body = null, headers = {}) {
  const h = new Map(Object.entries(headers));
  return { status, headers: { get: k => h.get(k.toLowerCase()) ?? null }, json: async () => { if (body === null) throw new Error('no body'); return body; } };
}

// fake Discord: `rule(channel, message, callNo)` returns a response, default 204
function setup(chans, rule = () => res(204), opts = {}) {
  const calls = [], sleeps = [];
  let t = opts.t0 ?? 0, saved = opts.saved ?? null, savedLog = opts.savedLog ?? null;
  const w = createBivod({
    fetchFn: async (url, init) => {
      assert.strictEqual(init.method, 'DELETE');
      assert.strictEqual(init.headers.Authorization, 'TOKEN');
      const m = url.match(/^https:\/\/discord\.com\/api\/v9\/channels\/(\d+)\/messages\/(\d+)$/);
      assert(m, 'unexpected url ' + url);
      calls.push([m[1], m[2]]);
      const r = rule(m[1], m[2], calls.length, w);
      if (r instanceof Error) throw r;
      return r;
    },
    sleep: async ms => { sleeps.push(ms); t += ms; },
    now: () => t,
    store: { get: () => saved, set: v => { saved = JSON.parse(JSON.stringify(v)); }, getLog: () => savedLog, setLog: v => { savedLog = JSON.parse(JSON.stringify(v)); } },
    getToken: () => opts.token === undefined ? 'TOKEN' : opts.token,
  });
  w.load(file(chans));
  return { w, calls, sleeps, getSaved: () => saved, getLog: () => savedLog };
}

function frozen(chans, rule) {  // a clock that never moves: a pure burst, to test the ban guard itself
  const calls = [];
  const w = createBivod({ fetchFn: async (url) => { calls.push(url); return rule(calls.length); }, sleep: async () => {}, now: () => 0,
    store: { get: () => null, set: () => {} }, getToken: () => 'TOKEN' });
  w.load(file(chans));
  return { w, calls };
}

const tests = {
  async 'a channel ID written as a number is refused, not rounded'() {
    const w = createBivod({ fetchFn: async () => res(204), sleep: async () => {}, now: () => 0, store: { get: () => null, set: () => {} }, getToken: () => 'TOKEN' });
    assert.throws(() => w.load({ account: A, total: 1, channels: [[123456789012345678, [msg(1)]]] }), /bad entry/);
    assert.throws(() => w.load({ account: A, total: 1, channels: [[[ch(1)], [msg(1)]]] }), /bad entry/);
  },
  async 'a meta kind that names a built-in property is refused'() {
    const w = createBivod({ fetchFn: async () => res(204), sleep: async () => {}, now: () => 0, store: { get: () => null, set: () => {} }, getToken: () => 'TOKEN' });
    for (const kind of ['constructor', 'toString', '__proto__'])
      assert.throws(() => w.load({ ...file([[ch(1), [msg(1)]]]), meta: [{ kind }] }), /bad meta/);
  },
  async 'deletes every id once, in order'() {
    const { w, calls } = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3)]]]);
    await w.run();
    assert.deepStrictEqual(calls, [[ch(1), msg(1)], [ch(1), msg(2)], [ch(2), msg(3)]]);
    const st = w.status();
    assert.strictEqual(st.deleted, 3); assert.strictEqual(st.stopReason, 'finished'); assert.strictEqual(st.progress, '100.00% (3/3)');
  },
  async 'already deleted message (10008) counts as gone, continues'() {
    const { w } = setup([[ch(1), [msg(1), msg(2)]]], (c, m) => m === msg(1) ? res(404, { code: 10008 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().alreadyGone, 1); assert.strictEqual(w.status().deleted, 1);
  },
  async 'no access (403 50001) skips the whole channel after ONE request'() {
    const big = Array.from({ length: 500 }, (_, i) => msg(i));
    const { w, calls } = setup([[ch(1), big], [ch(2), [msg(999)]]], c => c === ch(1) ? res(403, { code: 50001 }) : res(204));
    await w.run();
    assert.strictEqual(calls.filter(x => x[0] === ch(1)).length, 1);
    assert.strictEqual(w.status().deleted, 1);
    assert.strictEqual(w.status().unreachableMessages, 500);
    assert.strictEqual(w.report().skippedChannels[ch(1)], 'no access');
  },
  async 'deleted channel (404 10003) and archived thread (400 50083) skip the channel'() {
    const { w } = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3), msg(4)]], [ch(3), [msg(5)]]],
      c => c === ch(1) ? res(404, { code: 10003 }) : c === ch(2) ? res(400, { code: 50083 }) : res(204));
    await w.run();
    assert.deepStrictEqual(w.report().skippedChannels, { [ch(1)]: 'channel deleted', [ch(2)]: 'archived thread' });
    assert.strictEqual(w.status().deleted, 1);
  },
  async 'system message (50021) is skipped, not failed'() {
    const { w } = setup([[ch(1), [msg(1), msg(2)]]], (c, m) => m === msg(1) ? res(400, { code: 50021 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().systemSkipped, 1); assert.strictEqual(w.status().failed, 0); assert.strictEqual(w.status().deleted, 1);
  },
  async 'system message answered with 403 50021 skips only that message'() {
    const { w } = setup([[ch(1), [msg(1), msg(2), msg(3)]]], (c, m) => m === msg(1) ? res(403, { code: 50021 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().systemSkipped, 1); assert.strictEqual(w.status().deleted, 2); assert.strictEqual(w.status().skippedChannels, 0);
  },
  async 'unknown 403/404 codes fail one message, never a whole channel'() {
    const { w } = setup([[ch(1), [msg(1), msg(2), msg(3)]]], (c, m) => m === msg(1) ? res(403, { code: 12345 }) : m === msg(2) ? res(404, { code: 0 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().failed, 2); assert.strictEqual(w.status().deleted, 1); assert.strictEqual(w.status().skippedChannels, 0);
  },
  async '429 waits retry_after (seconds), retries the same message, slows down'() {
    const { w, calls, sleeps } = setup([[ch(1), [msg(1), msg(2)]]], (c, m, n) => n === 1 ? res(429, { retry_after: 2.5, global: false }) : res(204));
    await w.run();
    assert.deepStrictEqual(calls.map(x => x[1]), [msg(1), msg(1), msg(2)]);
    assert(sleeps.includes(3000), 'should wait 2.5s + 0.5s margin');
    assert.strictEqual(w.status().rateLimits, 1); assert.strictEqual(w.status().delayMs, 1750); assert.strictEqual(w.status().deleted, 2);
  },
  async 'empty rate bucket on success waits reset-after'() {
    const { w, sleeps } = setup([[ch(1), [msg(1)]]], () => res(204, null, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '4.2' }));
    await w.run();
    assert(sleeps.includes(4200));
  },
  async '401 stops and keeps the position; resume continues at the same message'() {
    let loggedOut = true;
    const { w, calls } = setup([[ch(1), [msg(1), msg(2), msg(3)]]], (c, m) => (m === msg(2) && loggedOut) ? res(401, { code: 0 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().running, false); assert.match(w.status().stopReason, /logged you out/);
    assert.strictEqual(w.status().inChannel, '1/3');
    loggedOut = false;
    await w.run();
    assert.deepStrictEqual(calls.map(x => x[1]), [msg(1), msg(2), msg(2), msg(3)]);
    assert.strictEqual(w.status().deleted, 3);
  },
  async 'verify-account (403 40002) stops everything'() {
    const { w, calls } = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3)]]], () => res(403, { code: 40002 }));
    await w.run();
    assert.strictEqual(calls.length, 1); assert.match(w.status().stopReason, /verify/);
  },
  async 'network error retries, then succeeds'() {
    const { w, calls } = setup([[ch(1), [msg(1)]]], (c, m, n) => n < 3 ? new Error('offline') : res(204));
    await w.run();
    assert.strictEqual(calls.length, 3); assert.strictEqual(w.status().deleted, 1);
  },
  async 'a server error that never clears: 8 tries, then that message is noted and the run moves on'() {
    const { w, calls } = setup([[ch(1), [msg(1), msg(2)]]], (c, m) => m === msg(1) ? res(502, null) : res(204));
    await w.run();
    assert.strictEqual(calls.filter(x => x[1] === msg(1)).length, 8);
    assert.strictEqual(w.status().failed, 1); assert.deepStrictEqual(w.report().failedIds, [[ch(1), msg(1)]]); assert.strictEqual(w.status().deleted, 1);
  },
  async 'flood of rejected requests stops before Discord blocks the IP'() {
    const chans = Array.from({ length: 1200 }, (_, i) => [ch(i), [msg(i)]]);
    const { w, calls } = frozen(chans, () => res(403, { code: 50001 }));
    await w.run();
    assert.match(w.status().stopReason, /too many rejected/);
    assert.strictEqual(calls.length, 1000);
  },
  async 'unreachable chats are paced, so normal runs never get near the ban limit'() {
    const chans = Array.from({ length: 1200 }, (_, i) => [ch(i), [msg(i)]]);
    const { w, calls, sleeps } = setup(chans, () => res(403, { code: 50001 }));
    await w.run();
    assert.strictEqual(w.status().stopReason, 'finished'); assert.strictEqual(calls.length, 1200);
    assert(sleeps.filter(x => x >= 1000).length >= 1199, 'a pause after every skipped chat');
  },
  async 'shared-scope 429 is not counted toward the block limit'() {
    let n = 0;
    const { w } = setup([[ch(1), [msg(1)]]], () => (++n <= 1100) ? res(429, { retry_after: 0.01 }, { 'x-ratelimit-scope': 'shared' }) : res(204));
    await w.run();
    assert.strictEqual(w.status().deleted, 1); assert.strictEqual(w.status().stopReason, 'finished');
  },
  async 'stop mid-channel then start: no message skipped, no double loop'() {
    let w2;
    const s = setup([[ch(1), [msg(1), msg(2), msg(3), msg(4)]]], (c, m, n, w) => { if (n === 2) w.stop(); return res(204); });
    w2 = s.w;
    await w2.run();
    assert.strictEqual(w2.status().inChannel, '1/4', 'the reply that landed after Pause is not counted');
    const p1 = w2.run(), p2 = w2.run();          // double click
    assert.strictEqual(await p2, 'already running');
    await p1;
    assert.deepStrictEqual(s.calls.map(x => x[1]), [msg(1), msg(2), msg(2), msg(3), msg(4)], 'message 2 is re-checked, none skipped');
  },
  async 'stop then immediate start while old loop sleeps: old loop never deletes again'() {
    const gates = [], calls = [];
    const w = createBivod({
      fetchFn: async (url) => { calls.push(url.split('/').pop()); return res(204); },
      sleep: () => new Promise(r => gates.push(r)),    // every sleep waits until we release it
      now: () => 0, store: { get: () => null, set: () => { } }, getToken: () => 'TOKEN',
    });
    w.load(file([[ch(1), [msg(1), msg(2), msg(3), msg(4)]]]));
    const tick = () => new Promise(r => setImmediate(r));
    const old = w.run(); await tick();                 // old: deleted msg1, asleep (gate 0)
    w.stop();
    const fresh = w.run(); await tick();               // fresh: deleted msg2, asleep (gate 1)
    gates[0](); gates[1](); await tick();              // old and fresh wake at the same moment
    while (calls.length < 4 || gates.length > 2) { const g = gates.pop(); if (g) g(); await tick(); if (calls.length > 10) break; }
    gates.forEach(g => g()); await fresh; await old;
    assert.deepStrictEqual(calls, [msg(1), msg(2), msg(3), msg(4)]);
  },
  async 'stop + start while a delete is in flight: next message is not skipped'() {
    let release; const hang = new Promise(r => { release = r; });
    const calls = []; let first = true;
    const w = createBivod({
      fetchFn: async (url) => {
        const id = url.split('/').pop(); calls.push(id);
        if (id === msg(2) && first) { first = false; await hang; return res(204); }   // old run's request is slow
        return res(calls.filter(x => x === id).length > 1 ? 404 : 204, { code: 10008 });
      },
      sleep: async () => { }, now: () => 0, store: { get: () => null, set: () => { } }, getToken: () => 'TOKEN',
    });
    w.load(file([[ch(1), [msg(1), msg(2), msg(3), msg(4)]]]));
    const old = w.run(); await new Promise(r => setImmediate(r));   // old is waiting on msg2
    w.stop();
    const fresh = w.run();                                           // fresh retries msg2 (gets "already gone" later)
    release(); await old; await fresh;
    assert(calls.includes(msg(3)) && calls.includes(msg(4)), 'msg3/msg4 must be attempted: ' + calls);
    assert.strictEqual(w.status().progress, '100.00% (4/4)');
  },
  async 'server error twice then success: retried, deleted, not failed'() {
    const { w, calls } = setup([[ch(1), [msg(1)]]], (c, m, n) => n <= 2 ? res(502, null) : res(204));
    await w.run();
    assert.strictEqual(calls.length, 3); assert.strictEqual(w.status().deleted, 1); assert.strictEqual(w.status().failed, 0);
  },
  async 'saved state can never restart by itself'() {
    const saved = { account: A, total: 1, state: { running: true, stopReason: null, ci: 0, mi: 0 } };
    const { w, calls } = setup([[ch(1), [msg(1)]]], () => res(204), { saved });
    assert.strictEqual(w.status().running, false);
    assert.strictEqual(await w.run() === 'already running', false);
    assert.strictEqual(calls.length, 1);
  },
  async 'resumes from saved state after a page reload'() {
    const a = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3)]]], (c, m, n, w) => { if (n === 2) w.stop(); return res(204); });
    await a.w.run();
    const b = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3)]]], () => res(204), { saved: a.getSaved() });
    assert.strictEqual(b.w.status().running, false);
    await b.w.run();
    assert.deepStrictEqual(b.calls, [[ch(1), msg(2)], [ch(2), msg(3)]]);
  },
  async '429 with no usable wait time: long backoff (30, 60, 120, 240 min), one try each, then stop'() {
    for (const bad of [{ retry_after: -5 }, null]) {
      const { w, calls, sleeps } = setup([[ch(1), [msg(1)]]], () => res(429, bad));
      await w.run();
      assert.strictEqual(calls.length, 5, 'one request per wait, never a burst');
      assert.deepStrictEqual(sleeps.filter(x => x >= 1800000), [1800000, 3600000, 7200000, 14400000]);
      assert.match(w.status().stopReason, /over 7 hours/);
    }
  },
  async 'a block that lifts is ridden out without help'() {
    const { w } = setup([[ch(1), [msg(1), msg(2)]]], (c, m, n) => n <= 2 ? res(429, null) : res(204));
    await w.run();
    assert.strictEqual(w.status().deleted, 2); assert.strictEqual(w.status().stopReason, 'finished');
  },
  async 'Discord down for hours: waits in 10-minute steps and carries on'() {
    let n = 0;
    const ids = Array.from({ length: 5 }, (_, i) => msg(i));
    const { w, sleeps } = setup([[ch(1), ids]], () => (++n <= 60 ? res(503, null) : res(204)));
    await w.run();
    const st = w.status();
    assert.strictEqual(st.stopReason, 'finished'); assert(st.failed <= 2, 'a few messages noted for Verify, none lost: ' + st.failed);
    assert(sleeps.filter(x => x === 600000).length >= 3, 'outage waits used');
  },
  async 'one message that always errors is noted once, the rest continue'() {
    const { w } = setup([[ch(1), [msg(1), msg(2), msg(3)]]], (c, m) => m === msg(2) ? res(503, null) : res(204));
    await w.run();
    assert.strictEqual(w.status().failed, 1); assert.strictEqual(w.status().deleted, 2);
  },
  async 'only an unexpected death leaves "was running" set'() {
    let w;
    const a = setup([[ch(1), [msg(1), msg(2), msg(3)]]], (c, m, n) => { if (n === 2) a.crash = JSON.parse(JSON.stringify(a.getSaved())); return res(204); });
    w = a.w;
    const b0 = setup([[ch(1), [msg(1), msg(2), msg(3)]]], () => res(204));
    await w.run();
    const crashed = setup([[ch(1), [msg(1), msg(2), msg(3)]]], () => res(204), { saved: a.crash });
    assert.strictEqual(crashed.w.wasRunning(), true, 'snapshot taken mid-run');
    const done = setup([[ch(1), [msg(1), msg(2), msg(3)]]], () => res(204), { saved: a.getSaved() });
    assert.strictEqual(done.w.wasRunning(), false, 'finished run');
    let p;
    const paused = setup([[ch(1), [msg(1), msg(2), msg(3)]]], (c, m, n, ww) => { if (n === 1) ww.stop(); return res(204); });
    await paused.w.run();
    p = setup([[ch(1), [msg(1), msg(2), msg(3)]]], () => res(204), { saved: paused.getSaved() });
    assert.strictEqual(p.w.wasRunning(), false, 'deliberate pause stays paused');
    const e = setup([[ch(1), [msg(1), msg(2)]]], () => res(401, { code: 0 }));
    await e.w.run();
    assert.strictEqual(setup([[ch(1), [msg(1), msg(2)]]], () => res(204), { saved: e.getSaved() }).w.wasRunning(), false, 'error stops do not auto-resume');
  },
  async 'progressOf compares a backup without applying it'() {
    const ids = [msg(1), msg(2), msg(3)];
    const a = setup([[ch(1), ids]], (c, m, n, w) => { if (n === 2) w.stop(); return res(204); });
    await a.w.run();
    const cp = a.w.checkpoint();
    const b = setup([[ch(1), ids]], () => res(204));
    assert.strictEqual(b.w.progressOf(cp), 1); assert.strictEqual(b.w.status().done, 0);
    assert.strictEqual(b.w.progressOf({ ...cp, fp: 'x' }), -1); assert.strictEqual(b.w.progressOf(null), -1);
  },
  async 'huge retry_after is capped at 10 minutes'() {
    const { w, sleeps } = setup([[ch(1), [msg(1)]]], (c, m, n) => n === 1 ? res(429, { retry_after: 1e9 }) : res(204));
    await w.run();
    assert(sleeps.includes(600500)); assert.strictEqual(w.status().deleted, 1);
  },
  async 'null / garbage error bodies do not crash'() {
    const { w } = setup([[ch(1), [msg(1)]], [ch(2), [msg(2)]], [ch(3), [msg(3)]]],
      c => c === ch(1) ? res(403, null) : c === ch(2) ? { status: 404, headers: { get: () => null }, json: async () => 'oops' } : res(204));
    await w.run();
    assert.strictEqual(w.status().stopReason, 'finished'); assert.strictEqual(w.status().failed, 2); assert.strictEqual(w.status().skippedChannels, 0); assert.strictEqual(w.status().deleted, 1);
  },
  async 'tampered saved progress is ignored, starts from the top'() {
    const bad = [
      { ci: 99, mi: 0 }, { ci: 0, mi: 50 }, { ci: -1, mi: 0 }, { ci: '0', mi: 0 },
      { ci: 0, mi: 0, delay: 1 }, { ci: 0, mi: 0, skippedChannels: { '__proto__': 'x' } },
      { ci: 0, mi: 0, skippedChannels: { ['../x']: 'x' } }, { ci: 0, mi: 0, failedIds: [['a', 'b']] }, null, 'x',
    ];
    for (const patch of bad) {
      const base = { ci: 0, mi: 0, base: 1000, delay: 1000, streak: 0, deleted: 0, alreadyGone: 0, systemSkipped: 0, failed: 0, rateLimits: 0, skippedChannels: {}, failedIds: [] };
      const state = patch && typeof patch === 'object' ? { ...base, ...patch } : patch;
      const { w, calls } = setup([[ch(1), [msg(1), msg(2)]]], () => res(204), { saved: { account: A, total: 2, state } });
      assert.strictEqual(w.status().progress, '0.00% (0/2)', JSON.stringify(patch));
      await w.run();
      assert.strictEqual(calls.length, 2, JSON.stringify(patch));
    }
  },
  async 'progress saved for another account or file is ignored'() {
    const state = { ci: 1, mi: 0, base: 1000, delay: 1000, streak: 0, deleted: 5, alreadyGone: 0, systemSkipped: 0, failed: 0, rateLimits: 0, skippedChannels: {}, failedIds: [] };
    const a = setup([[ch(1), [msg(1)]], [ch(2), [msg(2)]]], () => res(204), { saved: { account: '100000000000000009', total: 2, state } });
    assert.strictEqual(a.w.status().deleted, 0);
    const b = setup([[ch(1), [msg(1)]], [ch(2), [msg(2)]]], () => res(204), { saved: { account: A, total: 3, state } });
    assert.strictEqual(b.w.status().deleted, 0);
  },
  async 'cannot load a new file while running'() {
    let w; const s = setup([[ch(1), [msg(1)]]], (c, m, n, ww) => { w = ww; assert.throws(() => ww.load(file([[ch(9), [msg(9)]]])), /pause before/); return res(204); });
    await s.w.run();
    assert.strictEqual(s.w.status().deleted, 1);
  },
  async 'delay recovers after a slowdown (100 ms per 100 clean deletes)'() {
    const ids = Array.from({ length: 401 }, (_, i) => msg(i));
    const { w } = setup([[ch(1), ids]], (c, m, n) => n === 1 ? res(429, { retry_after: 1 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().rateLimits, 1); assert.strictEqual(w.status().delayMs, 1350);
  },
  async 'setDelay with garbage falls back to 1000'() {
    const { w } = setup([[ch(1), [msg(1)]]]);
    assert.strictEqual(w.setDelay('abc'), 1000); assert.strictEqual(w.setDelay(NaN), 1000); assert.strictEqual(w.setDelay(-50), 500);
  },
  async 'ID file with a channel id that is not a number is rejected'() {
    const { w } = setup([[ch(1), [msg(1)]]]);
    assert.throws(() => w.load({ account: A, total: 1, channels: [['123/../../users/@me', [msg(1)]]] }), /bad entry/);
    assert.throws(() => w.load({ account: A, total: 1, channels: [[ch(1), [msg(1) + '?x=1']]] }), /bad entry/);
  },
  async 'progress saved by the previous version (no pass field) still resumes'() {
    const old = { ci: 1, mi: 0, base: 1000, delay: 3750, streak: 0, deleted: 9, alreadyGone: 172, systemSkipped: 2, failed: 0, rateLimits: 11, skippedChannels: {}, failedIds: [] };
    const { w, calls } = setup([[ch(1), [msg(1)]], [ch(2), [msg(2)]]], () => res(204), { saved: { account: A, total: 2, state: old } });
    assert.strictEqual(w.status().deleted, 9); assert.strictEqual(w.status().delayMs, 3750); assert.strictEqual(w.status().pass, 1);
    await w.run();
    assert.deepStrictEqual(calls, [[ch(2), msg(2)]]);
  },
  async 'verify pass: re-checks every id, proves they are gone, keeps pass-1 totals'() {
    const gone = new Set();
    const { w, calls } = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3)]]], (c, m) => gone.has(m) ? res(404, { code: 10008 }) : (gone.add(m), res(204)));
    assert.throws(() => w.startVerify(), /finish the first pass/);
    await w.run();
    await w.startVerify();
    const st = w.status();
    assert.strictEqual(st.pass, 2); assert.strictEqual(st.alreadyGone, 3); assert.strictEqual(st.deleted, 0); assert.strictEqual(st.stopReason, 'finished');
    assert.strictEqual(calls.length, 6);
  },
  async 'leftovers report lists unreachable channels with their ids, and failed messages'() {
    const { w } = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3), msg(4)]]], (c, m) => c === ch(1) ? res(403, { code: 50001 }) : m === msg(3) ? res(400, { code: 1 }) : res(204));
    await w.run();
    const r = w.leftovers();
    assert.deepStrictEqual(r.unreachableChannels, [{ channel: ch(1), reason: 'no access', messageIds: [msg(1), msg(2)] }]);
    assert.deepStrictEqual(r.failedMessages, [{ channel: ch(2), message: msg(3) }]);
    assert(!/TOKEN/.test(JSON.stringify(r)));
  },
  async 'phase names and channel map follow progress'() {
    const meta = [{ kind: 'dm' }, { kind: 'server', server: 'Book club' }, { kind: 'left' }];
    let w;
    const seen = [];
    const s = setup([[ch(1), [msg(1)]], [ch(2), [msg(2)]], [ch(3), [msg(3)]]], (c) => { seen.push([w.status().phase, Array.from(w.channelMap()).join('')]); return c === ch(3) ? res(403, { code: 50001 }) : res(204); });
    w = s.w;
    w.load({ ...file([[ch(1), [msg(1)]], [ch(2), [msg(2)]], [ch(3), [msg(3)]]]), meta });
    await w.run();
    assert.deepStrictEqual(seen, [['Direct messages', '300'], ['Book club', '130'], ['Left servers', '113']]);
    assert.strictEqual(w.status().phase, 'Done'); assert.strictEqual(Array.from(w.channelMap()).join(''), '112');
    assert.deepStrictEqual(Array.from(w.starts()), [0, 1 / 3, 2 / 3]);
  },
  async 'bad meta is rejected'() {
    const { w } = setup([[ch(1), [msg(1)]]]);
    const f = file([[ch(1), [msg(1)]]]);
    assert.throws(() => w.load({ ...f, meta: [{ kind: 'evil' }] }), /bad meta/);
    assert.throws(() => w.load({ ...f, meta: [] }), /bad meta/);
    assert.throws(() => w.load({ ...f, meta: [{ kind: 'server', server: 'x'.repeat(101) }] }), /bad meta/);
    assert.throws(() => w.load({ ...f, meta: [{ kind: 'server', server: 5 }] }), /bad meta/);
    w.load({ ...f, meta: [{ kind: 'server', server: '<img src=x onerror=alert(1)>' }] });  // allowed: the panel only ever sets textContent
  },
  async 'Retry visits only out-of-reach chats and failed messages, from where each stopped'() {
    let cut = true;  // chat 2 has no access and message 5 fails on the first pass; both work later
    const { w, calls } = setup([[ch(1), [msg(1), msg(2)]], [ch(2), [msg(3), msg(4)]], [ch(3), [msg(5), msg(6)]]],
      (c, m) => cut && c === ch(2) && m === msg(4) ? res(403, { code: 50001 }) : cut && m === msg(5) ? res(400, { code: 50035 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().unreachableMessages, 1); assert.strictEqual(w.status().failed, 1);
    const groups = w.outOfReach();
    assert.deepStrictEqual(groups, [{ reason: 'no access', kind: null, server: null, chats: 1, messages: 1 }]);
    cut = false; calls.length = 0;
    await w.startRetry();
    assert.deepStrictEqual(calls, [[ch(2), msg(4)], [ch(3), msg(5)], [ch(3), msg(6)]], 'only the leftovers, from where each stopped');
    const st = w.status();
    assert.strictEqual(st.retrying, true); assert.strictEqual(st.pass, 2); assert.strictEqual(st.stopReason, 'finished');
    assert.strictEqual(st.total, 3); assert.strictEqual(st.done, 3); assert.strictEqual(st.deleted, 3); assert.strictEqual(st.unreachableMessages, 0);
    assert.throws(() => w.startRetry(), /nothing is out of reach/);
  },
  async 'a retry interrupted midway resumes inside the retry, not from the top'() {
    let phase = 'first', retried = 0;
    const chans = [[ch(1), [msg(1)]], [ch(2), [msg(2), msg(3), msg(4)]], [ch(3), [msg(5)]]];
    const first = setup(chans, (c, m, n, w) => {
      if (phase === 'first') return c === ch(2) ? res(403, { code: 50001 }) : res(204);
      if (++retried === 2) w.stop();  // pause during the second retry request
      return res(204);
    });
    await first.w.run(); phase = 'retry';
    await first.w.startRetry();
    assert.strictEqual(first.w.status().done, 1, 'paused after one retried message');
    const again = setup(chans, () => res(204), { saved: first.getSaved() });
    assert.strictEqual(again.w.status().retrying, true); assert.strictEqual(again.w.status().done, 1);
    await again.w.run();
    assert.deepStrictEqual(again.calls, [[ch(2), msg(3)], [ch(2), msg(4)]], 'continues inside the retry only');
    assert.strictEqual(again.w.status().stopReason, 'finished');
  },
  async 'Retry reaches every failure, even past the 2000-entry list'() {
    const chans = Array.from({ length: 10 }, (_, i) => [ch(i), Array.from({ length: 500 }, (_, j) => msg(i * 1000 + j))]);
    let fail = true;
    const { w, calls } = setup(chans, (c, m) => fail && BigInt(m) % 2n ? res(400, { code: 50035 }) : res(204));
    await w.run();
    assert(w.status().failed > 2000);
    fail = false; calls.length = 0;
    await w.startRetry();
    assert.strictEqual(w.status().stopReason, 'finished'); assert.strictEqual(w.status().failed, 0);
    assert.strictEqual(calls.length, 10 * 499, 'each chat from its first failed message (index 1) to the end');
    assert.throws(() => w.startRetry(), /nothing is out of reach/);
  },
  async 'a finished run saved by the old version can be retried'() {
    const old = { ci: 2, mi: 0, base: 1500, delay: 1500, streak: 0, deleted: 2, alreadyGone: 0, systemSkipped: 0, failed: 0, rateLimits: 0,
      skippedChannels: { [ch(2)]: 'archived thread' }, skippedAt: { [ch(2)]: 1 }, failedIds: [], pass: 1, pass1: null, wasRunning: false };
    const { w, calls } = setup([[ch(1), [msg(1)]], [ch(2), [msg(2), msg(3)]]], () => res(204), { saved: { account: A, total: 3, state: old } });
    assert.deepStrictEqual(w.outOfReach(), [{ reason: 'archived thread', kind: null, server: null, chats: 1, messages: 1 }]);
    await w.startRetry();
    assert.deepStrictEqual(calls, [[ch(2), msg(3)]]);
  },
  async 'tampered pass / pass1 in saved progress is ignored'() {
    const base = { ci: 0, mi: 1, base: 1000, delay: 1000, streak: 0, deleted: 1, alreadyGone: 0, systemSkipped: 0, failed: 0, rateLimits: 0, skippedChannels: {}, failedIds: [] };
    for (const patch of [{ pass: 0 }, { pass: 2.5 }, { pass: 1001 }, { pass: '2' }, { pass1: { deleted: -1 } }, { pass1: 'x' }, { retry: [] }, { retry: { x: 1 } }, { retry: { [ch(1)]: -1 } }]) {
      const { w } = setup([[ch(1), [msg(1), msg(2)]]], () => res(204), { saved: { account: A, total: 2, state: { ...base, ...patch } } });
      assert.strictEqual(w.status().deleted, 0, JSON.stringify(patch));
    }
  },
  async 'internet down for a long time: waits, never skips, logs the gap'() {
    let down = 40;
    const { w, calls, sleeps, getLog } = setup([[ch(1), [msg(1), msg(2)]]], () => down-- > 0 ? new Error('offline') : res(204));
    await w.run();
    const st = w.status();
    assert.strictEqual(st.deleted, 2); assert.strictEqual(st.failed, 0); assert.strictEqual(st.stopReason, 'finished');
    assert.strictEqual(Math.max(...sleeps), 60000, 'waits grow but cap at 1 minute');
    const gap = getLog().log.find(e => e[1] === 'N');
    assert(gap && gap[2] > 30 * 60, 'logs the outage length in seconds: ' + JSON.stringify(gap));
    assert.deepStrictEqual([...new Set(calls.map(c => c[1]))], [msg(1), msg(2)]);
  },
  async 'pause during an internet outage stops retrying'() {
    let w;
    const s = setup([[ch(1), [msg(1)]]], (c, m, n) => { if (n === 3) w.stop(); return new Error('offline'); });
    w = s.w;
    await w.run();
    assert.strictEqual(s.calls.length, 3); assert.strictEqual(w.status().running, false); assert.strictEqual(w.status().failed, 0);
  },
  async 'pause during a rate-limit wait sends nothing more'() {
    let w;
    const s = setup([[ch(1), [msg(1)]]], () => { w.stop(); return res(429, { retry_after: 30 }); });
    w = s.w;
    await w.run();
    assert.strictEqual(s.calls.length, 1, 'no extra delete after pausing');
    assert.strictEqual(w.status().inChannel, '0/1', 'the message is still to do');
  },
  async 'Discord server errors: retried up to 8 times, then that one message is noted'() {
    const a = setup([[ch(1), [msg(1)]]], (c, m, n) => n <= 7 ? res(503, null) : res(204));
    await a.w.run();
    assert.strictEqual(a.w.status().deleted, 1); assert.strictEqual(a.w.status().failed, 0);
    const b = setup([[ch(1), [msg(1), msg(2)]]], (c, m) => m === msg(1) ? res(503, null) : res(204));
    await b.w.run();
    assert.strictEqual(b.calls.filter(x => x[1] === msg(1)).length, 8); assert.strictEqual(b.w.status().failed, 1); assert.strictEqual(b.w.status().deleted, 1);
  },
  async 'status says what it is waiting for'() {
    const seen = [];
    let w;
    const calls = [];
    w = createBivod({
      fetchFn: async () => { calls.push(1); return calls.length === 1 ? Promise.reject(new Error('x')) : calls.length === 2 ? res(429, { retry_after: 1 }) : calls.length === 3 ? res(502, null) : res(204); },
      sleep: async () => { seen.push(w.status().waiting); }, now: () => 0, store: { get: () => null, set: () => { } }, getToken: () => 'TOKEN',
    });
    w.load(file([[ch(1), [msg(1)]]]));
    await w.run();
    assert.deepStrictEqual(seen.slice(0, 3), ['network', 'rate limit', 'Discord trouble']);
    assert.strictEqual(w.status().waiting, null);
  },
  async 'compact events for start, rate limit, skipped chat, failure, samples and stop'() {
    const ids = Array.from({ length: 80 }, (_, i) => msg(i));
    const s = setup([[ch(1), ids], [ch(2), [msg(99)]], [ch(3), [msg(98)]]], (c, m, n) => {
      if (c === ch(2)) return res(403, { code: 50001 });
      if (c === ch(3)) return res(400, { code: 77777 });
      if (n === 5) return res(429, { retry_after: 2.5 }, { 'x-ratelimit-scope': 'user' });
      return res(204);
    }, { t0: 1700000000000 });
    s.w.setDelay(10000);
    await s.w.run();
    const log = s.getLog().log, types = log.map(e => e[1]).join('');
    assert.match(types, /^S/); assert.match(types, /R/); assert.match(types, /C/); assert.match(types, /F/); assert.match(types, /P/); assert.match(types, /E$/);
    assert.deepStrictEqual(log.find(e => e[1] === 'R').slice(2), [2.5, 'user', 10000]);
    assert.deepStrictEqual(log.find(e => e[1] === 'C').slice(2), [ch(2), 'no access']);
    assert.deepStrictEqual(log.find(e => e[1] === 'F').slice(2), [400, 77777]);
    assert(log.every(e => e[0] >= 1700000000), 'timestamps in seconds');
    assert(JSON.stringify(log).length < 2000, 'small');
  },
  async 'survives a reload and is kept within its size limit'() {
    const a = setup([[ch(1), [msg(1)]]], () => res(204));
    await a.w.run();
    const b = setup([[ch(1), [msg(1)]]], () => res(204), { saved: a.getSaved(), savedLog: a.getLog() });
    assert.strictEqual(b.w.status().logEvents, a.getLog().log.length);
    const ids = Array.from({ length: 6000 }, (_, i) => msg(i));
    let flip = 0;
    const big = setup([[ch(1), ids]], () => (flip++ % 2 ? res(204) : res(429, { retry_after: 0.01 }, { 'x-ratelimit-scope': 'shared' })));
    await big.w.run();
    assert(big.getLog().log.length <= 5000); assert.strictEqual(big.getLog().log[0][1], 'S', 'first start kept');
  },
  async 'progress file restores exactly, on a fresh browser'() {
    const ids = [msg(1), msg(2), msg(3), msg(4)];
    let w;
    const a = setup([[ch(1), ids]], (c, m, n) => { if (n === 2) w.stop(); return res(204); });
    w = a.w; await w.run();
    const cp = JSON.parse(JSON.stringify(w.checkpoint()));
    const b = setup([[ch(1), ids]], () => res(204));
    assert.strictEqual(b.w.status().done, 0);
    b.w.restore(cp);
    assert.strictEqual(b.w.status().done, 1); assert.strictEqual(b.w.status().deleted, 1);
    await b.w.run();
    assert.deepStrictEqual(b.calls.map(c => c[1]), [msg(2), msg(3), msg(4)]);
  },
  async 'wrong list, damaged or hostile progress files are refused'() {
    const ids = [msg(1), msg(2)];
    const a = setup([[ch(1), ids]], () => res(204)); await a.w.run();
    const cp = JSON.parse(JSON.stringify(a.w.checkpoint()));
    const other = setup([[ch(1), [msg(1), msg(3)]]], () => res(204));
    assert.throws(() => other.w.restore(cp), /different ID list/);
    const b = setup([[ch(1), ids]], () => res(204));
    assert.throws(() => b.w.restore({ ...cp, state: { ...cp.state, ci: 9 } }), /damaged/);
    assert.throws(() => b.w.restore({ ...cp, state: { ...cp.state, skippedChannels: { [ch(1)]: 'x'.repeat(500) } } }), /damaged/);
    assert.throws(() => b.w.restore(null), /different ID list/);
    b.w.restore({ ...cp, log: [[1, '<script>', 'x']] });
    assert.strictEqual(b.w.status().logEvents, 0, 'bad log ignored, progress kept');
    assert.strictEqual(b.w.status().done, 2);
  },
  async 'empty chat in an ID file is rejected'() {
    const { w } = setup([[ch(1), [msg(1)]]]);
    assert.throws(() => w.load({ account: A, total: 1, channels: [[ch(1), [msg(1)]], [ch(2), []]] }), /bad entry/);
  },
  async 'restoring progress while a request is still in flight skips nothing'() {
    let release; const hang = new Promise(r => { release = r; });
    const calls = [];
    let saved = null;
    const store = { get: () => saved, set: v => { saved = JSON.parse(JSON.stringify(v)); } };
    const w = createBivod({
      fetchFn: async url => { const id = url.split('/').pop(); calls.push(id); if (calls.length === 1) await hang; return res(204); },
      sleep: async () => {}, now: () => 0, store, getToken: () => 'TOKEN',
    });
    w.load(file([[ch(1), [msg(1), msg(2), msg(3)]]]));
    const cp = w.checkpoint();
    const old = w.run(); await new Promise(r => setImmediate(r));
    w.stop(); w.restore(cp);
    release(); await old;
    assert.strictEqual(w.status().inChannel, '0/3', 'restored position untouched by the late reply');
    await w.run();
    assert.deepStrictEqual(calls.slice(1), [msg(1), msg(2), msg(3)]);
  },
  async 'progress saved for a reordered list is set aside, and not overwritten until Start'() {
    const a = setup([[ch(1), [msg(1)]], [ch(2), [msg(2)]]], (c, m, n, w) => { if (n === 2) w.stop(); return res(204); });
    await a.w.run();
    const b = setup([[ch(2), [msg(2)]], [ch(1), [msg(1)]]], () => res(204), { saved: a.getSaved() });
    assert.strictEqual(b.w.status().done, 0); assert.strictEqual(b.w.status().discardedProgress, true);
    b.w.stop(); b.w.setDelay(2000);
    assert.deepStrictEqual(b.getSaved(), a.getSaved(), 'idle tab did not overwrite the old progress');
  },
  async 'progress from the first version (no fingerprint) still resumes'() {
    const old = { ci: 0, mi: 1, base: 1000, delay: 1000, streak: 0, deleted: 1, alreadyGone: 0, systemSkipped: 0, failed: 0, rateLimits: 0, skippedChannels: {}, failedIds: [] };
    const { w, calls } = setup([[ch(1), [msg(1), msg(2)]]], () => res(204), { saved: { account: A, total: 2, state: old } });
    assert.strictEqual(w.status().discardedProgress, false);
    await w.run();
    assert.deepStrictEqual(calls.map(c => c[1]), [msg(2)]);
  },
  async 'full browser storage stops cleanly instead of hanging as "running"'() {
    let full = false, n = 0;
    const w = createBivod({
      fetchFn: async () => { if (++n === 2) full = true; return res(204); }, sleep: async () => {}, now: () => 0, getToken: () => 'TOKEN',
      store: { get: () => null, set: () => { if (full) throw new Error('QuotaExceededError'); }, getLog: () => null, setLog: () => { if (full) throw new Error('QuotaExceededError'); } },
    });
    w.load(file([[ch(1), [msg(1), msg(2), msg(3)]]]));
    await w.run();
    assert.strictEqual(w.status().running, false); assert.match(w.status().stopReason, /storage is full/);
  },
  async '25 failures in a row stop the run instead of failing the whole list'() {
    const chans = Array.from({ length: 60 }, (_, i) => [ch(i), [msg(i)]]);
    const { w, calls } = setup(chans, () => res(403, { code: 12345 }));
    await w.run();
    assert.strictEqual(calls.length, 25); assert.match(w.status().stopReason, /25 messages in a row/);
    const ids = Array.from({ length: 100 }, (_, i) => msg(i));
    const ok = setup([[ch(1), ids]], (c, m, n) => n % 10 ? res(403, { code: 12345 }) : res(204));
    await ok.w.run();
    assert.strictEqual(ok.w.status().stopReason, 'finished', 'scattered failures do not stop it');
  },
  async 'server errors keep their own retries after a long outage and rate limits'() {
    let n = 0;
    const { w } = setup([[ch(1), [msg(1)]]], () => { n++; return n <= 10 ? new Error('offline') : n <= 13 ? res(429, { retry_after: 1 }) : n <= 19 ? res(503, null) : res(204); });
    await w.run();
    assert.strictEqual(w.status().deleted, 1); assert.strictEqual(w.status().failed, 0);
  },
  async 'the 10-minute ban guard is not reset by pausing and resuming'() {
    const chans = Array.from({ length: 1100 }, (_, i) => [ch(i), [msg(i)]]);
    let w;
    const s = frozen(chans, n => { if (n % 300 === 0) w.stop(); return res(403, { code: 50001 }); });
    w = s.w;
    for (let i = 0; i < 6 && !/too many/.test(String(w.status().stopReason)); i++) await w.run();
    assert.match(w.status().stopReason, /too many rejected/); assert.strictEqual(s.calls.length, 1000);
  },
  async 'a hostile progress file cannot change object prototypes or smuggle keys'() {
    const a = setup([[ch(1), [msg(1), msg(2)]]], () => res(204)); await a.w.run();
    const cp = JSON.parse(JSON.stringify(a.w.checkpoint()));
    const evil = JSON.parse(JSON.stringify(cp).replace('"state":{', '"state":{"__proto__":{"polluted":true},"junk":"' + 'x'.repeat(50) + '",'));
    const b = setup([[ch(1), [msg(1), msg(2)]]], () => res(204));
    b.w.restore(evil);
    assert.strictEqual({}.polluted, undefined);
    assert(!JSON.stringify(b.getSaved()).includes('junk'), 'unknown keys are not stored');
  },
  async 'after freeing storage, Resume keeps going (no one-message-per-Resume trap)'() {
    let full = false, n = 0;
    const w = createBivod({
      fetchFn: async () => { if (++n === 2) full = true; return res(204); }, sleep: async () => {}, now: () => 0, getToken: () => 'TOKEN',
      store: { get: () => null, set: () => { if (full) throw new Error('QuotaExceededError'); } },
    });
    w.load(file([[ch(1), [msg(1), msg(2), msg(3), msg(4)]]]));
    await w.run();
    assert.match(w.status().stopReason, /storage is full/);
    full = false;
    await w.run();
    assert.strictEqual(w.status().stopReason, 'finished'); assert.strictEqual(w.status().done, 4);
  },
  async 'a full store only costs log history, never the run'() {
    let n = 0;
    const w = createBivod({
      fetchFn: async () => res(204), sleep: async () => {}, now: () => (n += 700000), getToken: () => 'TOKEN',
      store: { get: () => null, set: () => {}, getLog: () => null, setLog: () => { throw new Error('QuotaExceededError'); } },
    });
    w.load(file([[ch(1), [msg(1), msg(2), msg(3)]]]));
    await w.run();
    assert.strictEqual(w.status().stopReason, 'finished');
  },
  async 'progress without a fingerprint is not trusted for a list with phase info'() {
    const old = { ci: 1, mi: 0, base: 1000, delay: 1000, streak: 0, deleted: 1, alreadyGone: 0, systemSkipped: 0, failed: 0, rateLimits: 0, skippedChannels: {}, failedIds: [] };
    const chans = [[ch(1), [msg(1)]], [ch(2), [msg(2)]]];
    const { w } = setup(chans, () => res(204), { saved: { account: A, total: 2, state: old } });
    w.load({ ...file(chans), meta: [{ kind: 'dm' }, { kind: 'dm' }] });
    assert.strictEqual(w.status().done, 0); assert.strictEqual(w.status().discardedProgress, true);
  },
  async 'time estimate ignores a long pause'() {
    let t = 0;
    const ids = Array.from({ length: 50 }, (_, i) => msg(i));
    let w;
    w = createBivod({
      fetchFn: async (url) => { if (url.endsWith(msg(10))) t += 8 * 3600000; return res(204); },
      sleep: async ms => { t += ms; }, now: () => t, store: { get: () => null, set: () => {} }, getToken: () => 'TOKEN',
      onUpdate: st => { if (st.done === 40) w.last = st.paceSec; },
    });
    w.load(file([[ch(1), ids]]));
    await w.run();
    assert(w.last > 0 && w.last < 5, 'pace reflects recent speed, not the 8-hour gap: ' + w.last);
  },
  async 'hidden/visible marks are recorded only while running'() {
    const s = setup([[ch(1), [msg(1), msg(2)]]], (c, m, n, w) => { if (n === 1) { w.mark('H'); } return res(204); });
    s.w.mark('V');
    await s.w.run();
    const types = s.getLog().log.map(e => e[1]).join('');
    assert.strictEqual(types, 'SHE');
  },
  async 'a copy from the verify pass outranks the finished first pass'() {
    const ids = [msg(1), msg(2), msg(3), msg(4)];
    const gone = new Set();
    const a = setup([[ch(1), ids]], (c, m) => gone.has(m) ? res(404, { code: 10008 }) : (gone.add(m), res(204)));
    await a.w.run();
    const pass1Done = JSON.parse(JSON.stringify(a.w.checkpoint()));
    let w2;
    const b = setup([[ch(1), ids]], (c, m, n) => { if (n === 6) w2.stop(); return res(404, { code: 10008 }); }, { saved: a.getSaved() });
    w2 = b.w; await w2.startVerify();
    const verifyMid = JSON.parse(JSON.stringify(w2.checkpoint()));
    assert.strictEqual(verifyMid.state.pass, 2);
    assert(w2.progressOf(verifyMid) > w2.progressOf(pass1Done), 'verify-in-progress ranks higher than pass 1 finished');
    const fresh = setup([[ch(1), ids]], () => res(204), { saved: { account: A, total: 4, fp: pass1Done.fp, state: pass1Done.state } });
    assert(fresh.w.progressOf(verifyMid) > fresh.w.status().rank, 'opening with the pass-1 save, the verify copy wins');
  },
  async 'one chat that always gives the same unknown error is skipped, the run goes on'() {
    const ids = Array.from({ length: 40 }, (_, i) => msg(i));
    const { w, calls } = setup([[ch(1), ids], [ch(2), [msg(99)]]], c => c === ch(1) ? res(400, { code: 50024 }) : res(204));
    await w.run();
    assert.strictEqual(w.status().stopReason, 'finished'); assert.strictEqual(w.report().skippedChannels[ch(1)], 'error 400 code 50024');
    assert.strictEqual(calls.filter(c => c[0] === ch(1)).length, 25); assert.strictEqual(w.status().deleted, 1);
  },
  async 'a crash during a long block wait does not restart the backoff'() {
    const a = setup([[ch(1), [msg(1)]]], (c, m, n, w) => { if (n === 2) a.snap = JSON.parse(JSON.stringify(a.getSaved())); return res(429, null); }, { t0: 1000 });
    a.w.run(); await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
    const snap = a.snap || a.getSaved();
    assert(snap.state.blockedUntil > 0, 'block end time is saved');
    const b = setup([[ch(1), [msg(1)]]], () => res(204), { saved: snap, t0: 1000 });
    await b.w.run();
    assert(b.sleeps[0] >= 29 * 60000, 'waits out the rest of the block before sending anything: ' + b.sleeps[0]);
  },
  async 'broken messages that always error while Discord is up never hang the run'() {
    const { w } = setup([[ch(1), [msg(1), msg(2), msg(3)]]], (c, m) => m === msg(3) ? res(204) : res(500, null));
    await w.run();
    assert.strictEqual(w.status().stopReason, 'finished'); assert.strictEqual(w.status().failed, 2); assert.strictEqual(w.status().deleted, 1);
  },
  async 'shared-scope slowdowns wait but do not slow the whole run'() {
    const { w } = setup([[ch(1), [msg(1), msg(2)]]], (c, m, n) => n <= 3 ? res(429, { retry_after: 2 }, { 'x-ratelimit-scope': 'shared' }) : res(204));
    await w.run();
    assert.strictEqual(w.status().delayMs, 1500); assert.strictEqual(w.status().rateLimits, 3);
  },
  async 'retry_after 0 is a short wait, not a block'() {
    const { w, sleeps } = setup([[ch(1), [msg(1)]]], (c, m, n) => n === 1 ? res(429, { retry_after: 0 }) : res(204));
    await w.run();
    assert(sleeps.includes(1500)); assert(!sleeps.some(x => x >= 1800000));
  },
  async 'choosing to stay paused sticks across a reload'() {
    const a = setup([[ch(1), [msg(1), msg(2)]]], (c, m, n) => { if (n === 1) a.snap = JSON.parse(JSON.stringify(a.getSaved())); return res(204); });
    await a.w.run();
    const b = setup([[ch(1), [msg(1), msg(2)]]], () => res(204), { saved: a.snap });
    assert.strictEqual(b.w.wasRunning(), true);
    b.w.stayPaused();
    const c = setup([[ch(1), [msg(1), msg(2)]]], () => res(204), { saved: b.getSaved() });
    assert.strictEqual(c.w.wasRunning(), false);
  },
  async 'a chat skipped partway counts and reports only its remaining messages'() {
    const ids = [msg(1), msg(2), msg(3), msg(4), msg(5)];
    const { w } = setup([[ch(1), ids]], (c, m) => [msg(1), msg(2), msg(3)].includes(m) ? res(204) : res(403, { code: 50001 }));
    await w.run();
    assert.strictEqual(w.status().deleted, 3); assert.strictEqual(w.status().unreachableMessages, 2);
    assert.deepStrictEqual(w.leftovers().unreachableChannels[0].messageIds, [msg(4), msg(5)]);
  },
  async 'the same coded error in chat after chat stops instead of skipping everything'() {
    const chans = Array.from({ length: 10 }, (_, i) => [ch(i), Array.from({ length: 30 }, (_, j) => msg(i * 100 + j))]);
    const { w, calls } = setup(chans, () => res(400, { code: 50024 }));
    await w.run();
    assert.match(w.status().stopReason, /25 messages in a row/); assert.strictEqual(w.status().skippedChannels, 1);
    assert.strictEqual(calls.length, 50);
  },
  async 'Resume after a repeated-error stop gets past it'() {
    const chans = Array.from({ length: 10 }, (_, i) => [ch(i), Array.from({ length: 60 }, (_, j) => msg(i * 100 + j))]);
    const { w } = setup(chans, () => res(400, { code: 50024 }));
    await w.run(); await w.run();
    assert.strictEqual(w.status().skippedChannels, 2, 'the second run skips the next chat instead of stopping on the same message');
  },
  async 'saved progress is looked up per account'() {
    const asked = [];
    const w = createBivod({ fetchFn: async () => res(204), sleep: async () => {}, now: () => 0, getToken: () => 'TOKEN',
      store: { get: a => { asked.push(a); return null; }, set: () => {}, getLog: a => { asked.push(a); return null; }, setLog: (v, a) => asked.push(a) } });
    w.load(file([[ch(1), [msg(1)]]])); await w.run();
    assert(asked.length >= 3 && asked.every(a => a === A), 'every read and log write names the account');
  },
  async 'an error page with no Discord code never skips chats, it stops'() {
    const chans = Array.from({ length: 10 }, (_, i) => [ch(i), Array.from({ length: 30 }, (_, j) => msg(i * 100 + j))]);
    const { w, calls } = setup(chans, () => ({ status: 403, headers: { get: () => null }, json: async () => { throw new Error('html'); } }));
    await w.run();
    assert.match(w.status().stopReason, /25 messages in a row/); assert.strictEqual(w.status().skippedChannels, 0); assert.strictEqual(calls.length, 25);
  },
  async 'a chat skipped for a repeated error lists each ID once'() {
    const ids = Array.from({ length: 30 }, (_, i) => msg(i));
    const { w } = setup([[ch(1), ids], [ch(2), [msg(99)]]], c => c === ch(1) ? res(400, { code: 50024 }) : res(204));
    await w.run();
    const r = w.leftovers(), listed = [...r.failedMessages.map(f => f.message), ...r.unreachableChannels[0].messageIds];
    assert.strictEqual(new Set(listed).size, listed.length); assert.strictEqual(listed.length, 30);
  },
  async 'unreachable chats reset the failure streak; already-gone clears the repeated-error guard'() {
    const a = setup([[ch(1), Array.from({ length: 24 }, (_, i) => msg(i))], [ch(2), [msg(50)]], [ch(3), [msg(60), msg(61)]]],
      (c, m) => c === ch(1) ? res(400, { code: 1 }) : c === ch(2) ? res(403, { code: 50001 }) : m === msg(60) ? res(400, { code: 2 }) : res(204));
    await a.w.run();
    assert.strictEqual(a.w.status().stopReason, 'finished', 'no misleading 25-in-a-row stop');
    const ids = Array.from({ length: 30 }, (_, i) => msg(i));
    const b = setup([[ch(1), ids], [ch(2), [msg(100), ...ids.map(x => x + '1')]]],
      (c, m) => c === ch(1) ? res(400, { code: 50024 }) : m === msg(100) ? res(404, { code: 10008 }) : res(400, { code: 50024 }));
    await b.w.run();
    assert.strictEqual(b.w.status().skippedChannels, 2, 'an already-gone reply between the two chats means they were not in a row');
  },
  async 'shared-scope 429s never count toward the ban guard, even in a burst'() {
    let n = 0;
    const { w, calls } = frozen([[ch(1), [msg(1)]]], () => (++n <= 1100 ? res(429, { retry_after: 1 }, { 'x-ratelimit-scope': 'shared' }) : res(204)));
    await w.run();
    assert.strictEqual(w.status().stopReason, 'finished'); assert.strictEqual(calls.length, 1101);
  },
  async 'rejects bad ID files'() {
    const mk = () => setup([[ch(1), [msg(1)]]]).w;
    assert.throws(() => mk().load({ account: A, total: 2, channels: [[ch(1), [msg(1)]]] }), /says 2/);
    assert.throws(() => mk().load({ account: A, total: 1, channels: [[ch(1), ['12; DROP']]] }), /bad entry/);
    assert.throws(() => mk().load({ account: A, total: 1, channels: [[ch(1), [1]]] }), /bad entry/);  // numbers lose precision
    assert.throws(() => mk().load({ account: A, total: 1, channels: [[ch(1), [300000000000000001]]] }), /bad entry/);  // rounds to a DIFFERENT id
    assert.throws(() => mk().load({ account: 'x', total: 0, channels: [] }), /not an ID file/);
  },
  async 'no token: does not send anything'() {
    const { w, calls } = setup([[ch(1), [msg(1)]]], () => res(204), { token: null });
    await w.run();
    assert.strictEqual(calls.length, 0); assert.match(w.status().stopReason, /could not read your Discord login/);
  },
  async 'setDelay is clamped to 500..10000 ms'() {
    const { w } = setup([[ch(1), [msg(1)]]]);
    assert.strictEqual(w.setDelay(100), 500); assert.strictEqual(w.setDelay(99999), 10000); assert.strictEqual(w.setDelay(700), 700);
  },
  async 'nothing saved or downloadable contains the token or any text from Discord'() {
    const { w, getSaved, getLog } = setup([[ch(1), [msg(1)]], [ch(2), [msg(2)]]], c => c === ch(1) ? res(403, { code: 50001, message: 'Missing Access' }) : res(400, { code: 7, message: 'Some Discord text' }));
    await w.run();
    const text = JSON.stringify([w.status(), w.report(), w.checkpoint(), w.leftovers(), getSaved(), getLog()]);
    assert(!/TOKEN|Missing Access|Some Discord text/.test(text), text);
  },
  async 'a 25-failure stop with a full failed list keeps every listed ID'() {
    const ids = Array.from({ length: 2300 }, (_, i) => msg(i)), failed = [];
    let n = 0;
    const { w } = frozen([[ch(1), ids]], () => {
      n++;
      if (failed.length < 2000 && n % 25 === 0) return res(204);  // a success now and then while the list fills
      failed.push(n);
      return res(400, { code: 3 + (n % 2) });
    });
    await w.run();
    assert.match(w.status().stopReason, /25 messages in a row/);
    const listed = w.report().failedIds.map(p => p[1]);
    assert.strictEqual(listed.length, 2000);
    assert.deepStrictEqual(listed, ids.filter((_, i) => failed.includes(i + 1)).slice(0, 2000), 'the first 2000 failures are all still listed');
  },
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try { await Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error('hung for 5 s')), 5000))]); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
  }
  console.log(failed ? `${failed} failed` : `all ${Object.keys(tests).length} passed`);
  process.exit(failed ? 1 : 0);
})();
