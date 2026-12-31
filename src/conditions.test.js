// Tests for conditions.js, outside feeds as self-closing conditions (fb-1798084984645). Run: node --test src/conditions.test.js
// Each test gets its own temp data dir (conditions + tickets); routes run on a small express app with an x-role header.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const T = require('./ticket-store');
const C = require('./conditions');

const H = 3600 * 1000;
const T0 = Date.parse('2026-12-30T12:00:00Z');
function stores() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cond-'));
  return { dir, conds: C.open(dir), tickets: T.open(dir) };
}
const condTickets = (tickets) => tickets.read().filter((t) => String(t.dedupeKey || '').startsWith('cond:'));
const rep = (s, ok, reason, at, extra = {}) => C.report(s.conds, s.tickets, { project: '303 Home', source: 'fetch_alerts', ok, reason, ...extra }, at);

// --- step 1: the key ---------------------------------------------------------------------------------------------

test('conditionKey: every wording of one feed gives the same key; other feeds and other titles differ', () => {
  const k = 'cond:303-home:fetch_alerts';
  for (const w of ['status 500', 'status 502', 'status 503', 'URLError', 'TimeoutError', ''])
    assert.strictEqual(C.conditionKey(`303 Home: error: alerts fetch failed: ${w} (fetch_alerts)`), k, w);
  assert.strictEqual(C.conditionKey('303 Home: error: weather fetch failed: status 502 (fetch_weather)'), 'cond:303-home:fetch_weather');
  assert.strictEqual(C.conditionKey('303 Home: error: lights fetch failed: (fetch_lights)'), 'cond:303-home:fetch_lights');
  assert.strictEqual(C.conditionKey('Browser error: Uncaught ReferenceError: tailwind is not defined (/:127)'), null);
  assert.strictEqual(C.conditionKey('303 Home: error: something else (render)'), null);
  assert.strictEqual(C.conditionKey(undefined), null);
});

test('the feedback key and the /api/conditions key for one feed are the same (underscores kept)', () => {
  assert.strictEqual(C.keyFor('303 Home', 'fetch_alerts'), C.conditionKey('303 Home: error: alerts fetch failed: URLError (fetch_alerts)'));
});

test('cond: tickets are never offered to the builder, even approved (like nightly-loop.py buildable())', () => {
  const { canBuild } = require('./loop');
  assert.strictEqual(canBuild({ status: 'new', type: 'bug', dedupeKey: 'cond:303-home:fetch_alerts' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'bug', stage: 'approved', dedupeKey: 'cond:303-home:fetch_alerts' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'bug', dedupeKey: 'loop:err303:abc' }), true);
});

test('server.js folds feed-error titles over the reporter\'s own key and resolves folded keys', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(src, /dedupeKey: condKey \|\| \(trusted \? dedupeKey : undefined\)/);
  assert.match(src, /conditions\.rememberAlias\(tickets, condKey, dedupeKey, out\.outcome\)/);
  assert.match(src, /const a = conditions\.resolveAlias\(tickets, String\(dedupeKey\), why\);[^\n]*\n\s*if \(!r\.item\) r = a;/);
  assert.match(src, /conditions\.routes\(\{ conds: conditions\.open\(DATA_DIR\), tickets, isAdminReq/);
});

// The /api/feedback path, as server.js runs it (create under the cond: key, then remember the reporter's key).
function feedback(tickets, title, reporterKey, body = title) {
  const condKey = C.conditionKey(title);
  return tickets.withLock(() => {
    const out = tickets.create({ type: 'bug', title, body, dedupeKey: condKey || reporterKey, source: 'loop' });
    if (condKey && !out.error) C.rememberAlias(tickets, condKey, reporterKey, out.outcome);
    return out;
  });
}

test('old-style reports with the reporter\'s own wording keys fold into one ticket per feed', () => {
  const { tickets } = stores();
  feedback(tickets, '303 Home: error: alerts fetch failed: status 502 (fetch_alerts)', 'loop:err303:aaa');
  feedback(tickets, '303 Home: error: alerts fetch failed: TimeoutError (fetch_alerts)', 'loop:err303:bbb');
  feedback(tickets, '303 Home: error: alerts fetch failed: status 502 (fetch_alerts)', 'loop:err303:aaa');
  feedback(tickets, '303 Home: error: weather fetch failed: status 503 (fetch_weather)', 'loop:err303:ccc');
  const all = condTickets(tickets);
  assert.strictEqual(all.length, 2);
  const alerts = all.find((t) => t.dedupeKey === 'cond:303-home:fetch_alerts');
  assert.deepStrictEqual(alerts.condAliases, ['loop:err303:aaa', 'loop:err303:bbb']);
  assert.strictEqual(alerts.repeats, 3);
  assert.match(alerts.notes, /Seen again .*TimeoutError/);
});

test('a folded ticket closes itself once every folded wording has gone quiet, not before', () => {
  const { tickets } = stores();
  feedback(tickets, '303 Home: error: alerts fetch failed: status 502 (fetch_alerts)', 'loop:err303:aaa');
  feedback(tickets, '303 Home: error: alerts fetch failed: URLError (fetch_alerts)', 'loop:err303:bbb');
  let r = C.resolveAlias(tickets, 'loop:err303:aaa', 'quiet 14 days');
  assert.strictEqual(r.item, null);
  assert.strictEqual(condTickets(tickets)[0].status, 'new');
  r = C.resolveAlias(tickets, 'loop:err303:bbb', 'quiet 14 days');
  assert.strictEqual(r.item.status, 'done');
  const t = condTickets(tickets)[0];
  assert.strictEqual(t.status, 'done');
  assert.strictEqual(t.condAliases, undefined);
  assert.strictEqual(C.resolveAlias(tickets, 'loop:err303:zzz').item, null);   // unknown key: nothing happens
});

// The /api/feedback/resolve path, as server.js runs it: resolve the key itself, and always drop it from a cond: ticket too.
function resolveRoute(tickets, key, why) {
  let r = tickets.resolve(key, { note: why });
  const a = C.resolveAlias(tickets, key, why);
  if (!r.item) r = a;
  return r;
}

test('resolving a key that also has an old per-wording ticket still clears it from the cond: ticket (review 2026-12-31)', () => {
  const { tickets } = stores();
  tickets.create({ type: 'bug', title: 'old 303 error', body: 'x', dedupeKey: 'loop:err303:old', source: 'loop' });   // pre-deploy ticket
  feedback(tickets, '303 Home: error: alerts fetch failed: status 502 (fetch_alerts)', 'loop:err303:old');
  assert.deepStrictEqual(condTickets(tickets)[0].condAliases, ['loop:err303:old']);
  const r = resolveRoute(tickets, 'loop:err303:old', 'quiet 14 days');
  assert.strictEqual(r.item.dedupeKey, 'loop:err303:old');   // the old ticket closed
  assert.strictEqual(condTickets(tickets)[0].status, 'done');   // and the cond: ticket closed too: its only alias is gone
});

test('a reopened folded ticket starts a fresh alias list (stale keys from the last round can\'t hold it open)', () => {
  const { tickets } = stores();
  feedback(tickets, '303 Home: error: alerts fetch failed: status 502 (fetch_alerts)', 'loop:err303:aaa');
  feedback(tickets, '303 Home: error: alerts fetch failed: URLError (fetch_alerts)', 'loop:err303:bbb');
  const id = condTickets(tickets)[0].id;
  tickets.update(id, { status: 'done' });   // closed by hand, aliases left behind
  feedback(tickets, '303 Home: error: alerts fetch failed: TimeoutError (fetch_alerts)', 'loop:err303:ccc');
  const t = condTickets(tickets)[0];
  assert.strictEqual(t.status, 'new');
  assert.deepStrictEqual(t.condAliases, ['loop:err303:ccc']);
  assert.strictEqual(C.resolveAlias(tickets, 'loop:err303:ccc').item.status, 'done');
});

// --- step 2: the store and the threshold -------------------------------------------------------------------------

test('record: times are stored as ms; a failure then an ok resets downSince; checks older than 24h are pruned', () => {
  const { conds } = stores();
  let e = conds.record('303 Home', 'fetch_alerts', false, 'status 502', T0);
  assert.strictEqual(e.state, 'down'); assert.strictEqual(e.downSince, T0); assert.strictEqual(e.lastReason, 'status 502');
  e = conds.record('303 Home', 'fetch_alerts', false, 'URLError', T0 + H);
  assert.strictEqual(e.downSince, T0);   // still the first failure
  e = conds.record('303 Home', 'fetch_alerts', true, null, '2026-12-30T14:00:00Z');   // an ISO string works too
  assert.strictEqual(e.state, 'ok'); assert.strictEqual(e.downSince, null); assert.strictEqual(e.lastOkAt, T0 + 2 * H);
  assert.strictEqual(typeof e.lastOkAt, 'number');
  e = conds.record('303 Home', 'fetch_alerts', true, null, T0 + 27 * H);
  assert.deepStrictEqual(e.checks.map((c) => c.at), [T0 + 27 * H]);
  assert.throws(() => conds.record('303 Home', 'fetch_alerts', true, null, 'not a time'), /bad time/);
});

test('a corrupt conditions.json is never overwritten', () => {
  const { dir, conds } = stores();
  fs.writeFileSync(path.join(dir, 'conditions.json'), '{oops');
  assert.throws(() => conds.record('a', 'b', true, null, T0), /not valid JSON/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'conditions.json'), 'utf8'), '{oops');
});

test('decide: opens after 6h down or more than a quarter of the day\'s checks failed (at least 4 checks)', () => {
  const down = (since, checks) => ({ state: 'down', downSince: since, checks });
  const now = T0 + 6 * H;
  assert.strictEqual(C.decide(down(T0, [{ at: T0, ok: false }]), now, null, false), 'open');
  assert.strictEqual(C.decide(down(T0, [{ at: T0, ok: false }]), now - 1, null, false), 'none');
  assert.strictEqual(C.decide(down(T0, [{ at: T0, ok: false }]), now, null, true), 'note');
  const flaky = [{ at: T0, ok: true }, { at: T0 + 1, ok: false }, { at: T0 + 2, ok: true }, { at: T0 + 3, ok: false }];
  assert.strictEqual(C.decide(down(T0 + 3, flaky), T0 + 4, null, false), 'open');   // 2 of 4 failed
  assert.strictEqual(C.decide(down(T0 + 3, flaky.slice(1)), T0 + 4, null, false), 'none');   // only 3 checks
  const mostlyOk = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ at: T0 + i, ok: true })).concat([{ at: T0 + 8, ok: false }]);
  assert.strictEqual(C.decide(down(T0 + 8, mostlyOk), T0 + 9, null, false), 'none');   // 1 of 8 = 12.5%
  assert.strictEqual(C.decide(undefined, now, null, false), 'none');
});

test('decide: a single ok between failures is not a recovery; 3 oks in a row or an hour ok is', () => {
  const ok = (streak, okSince) => ({ state: 'ok', okStreak: streak, okSince, checks: [] });
  assert.strictEqual(C.decide(ok(1, T0), T0, null, true), 'none');
  assert.strictEqual(C.decide(ok(2, T0), T0 + 59 * 60000, null, true), 'none');
  assert.strictEqual(C.decide(ok(3, T0), T0 + 1, null, true), 'resolve');
  assert.strictEqual(C.decide(ok(2, T0), T0 + H, null, true), 'resolve');
  assert.strictEqual(C.decide(ok(3, T0), T0 + 1, null, false), 'recovered');
});

// --- step 3: report() -> one ticket ------------------------------------------------------------------------------

test('a short blip opens nothing', () => {
  const s = stores();
  assert.strictEqual(rep(s, false, 'status 502', T0).action, 'none');
  assert.strictEqual(rep(s, true, null, T0 + 10 * 60000).action, 'none');
  assert.strictEqual(condTickets(s.tickets).length, 0);
});

test('the condition opens once after 6h, merges repeats, notes each new wording once, and closes itself on recovery', () => {
  const s = stores();
  // checks 3h apart: fewer than 4 checks, so only the 6h rule can open it
  for (const h of [0, 3, 5.9]) assert.strictEqual(rep(s, false, 'status 502', T0 + h * H).action, 'none');
  const opened = rep(s, false, 'status 502', T0 + 6 * H);
  assert.strictEqual(opened.action, 'open'); assert.strictEqual(opened.key, 'cond:303-home:fetch_alerts');
  let all = condTickets(s.tickets);
  assert.strictEqual(all.length, 1);
  assert.strictEqual(all[0].title, '303 Home: fetch_alerts is down');
  assert.strictEqual(all[0].source, 'conditions');
  const before = JSON.stringify(all[0]);
  for (let i = 1; i <= 5; i++) assert.strictEqual(rep(s, false, 'status 502', T0 + 6 * H + i * 60000).action, 'none');
  assert.strictEqual(JSON.stringify(condTickets(s.tickets)[0]), before, 'a repeated wording writes nothing');
  assert.strictEqual(rep(s, false, 'TimeoutError', T0 + 7 * H).action, 'note');
  assert.strictEqual(rep(s, false, 'TimeoutError', T0 + 7.5 * H).action, 'none');
  all = condTickets(s.tickets);
  assert.strictEqual(all.length, 1);
  assert.strictEqual((all[0].notes.match(/Seen again/g) || []).length, 1);
  assert.match(all[0].notes, /TimeoutError/);
  // recovery: one ok is not enough, the third in a row closes it
  assert.strictEqual(rep(s, true, null, T0 + 8 * H).action, 'none');
  assert.strictEqual(rep(s, true, null, T0 + 8 * H + 60000).action, 'none');
  assert.strictEqual(condTickets(s.tickets)[0].status, 'new');
  assert.strictEqual(rep(s, true, null, T0 + 8 * H + 120000).action, 'resolve');
  all = condTickets(s.tickets);
  assert.strictEqual(all.length, 1);
  assert.strictEqual(all[0].status, 'done');
  assert.match(all[0].notes, /Closed .*fetch_alerts recovered/);
  assert.strictEqual(rep(s, true, null, T0 + 9 * H).action, 'none');   // stays closed, nothing more to do
});

test('one ok between failures does not close the ticket (no open/close/reopen churn)', () => {
  const s = stores();
  rep(s, false, 'status 502', T0); rep(s, false, 'status 502', T0 + 6 * H);
  assert.strictEqual(condTickets(s.tickets).length, 1);
  assert.strictEqual(rep(s, true, null, T0 + 6.2 * H).action, 'none');
  assert.strictEqual(rep(s, false, 'status 502', T0 + 6.4 * H).action, 'none');
  const t = condTickets(s.tickets)[0];
  assert.strictEqual(t.status, 'new');
  assert.doesNotMatch(t.notes || '', /Closed|reopened/);
});

test('a flaky feed (more than a quarter of checks failing) opens one ticket without 6h down', () => {
  const s = stores();
  const seq = [true, false, true, false];
  const actions = seq.map((ok, i) => rep(s, ok, ok ? null : 'URLError', T0 + i * 15 * 60000).action);
  assert.deepStrictEqual(actions, ['none', 'none', 'none', 'open']);
  assert.strictEqual(condTickets(s.tickets).length, 1);
});

test('a later outage reopens the same ticket instead of a new one, and notes afresh', () => {
  const s = stores();
  rep(s, false, 'status 502', T0); rep(s, false, 'status 502', T0 + 6 * H);
  rep(s, true, null, T0 + 7 * H); rep(s, true, null, T0 + 8 * H);   // ok for an hour: closed
  assert.strictEqual(condTickets(s.tickets)[0].status, 'done');
  const t2 = T0 + 40 * H;
  rep(s, false, 'status 502', t2);
  assert.strictEqual(rep(s, false, 'status 502', t2 + 6 * H).action, 'open');
  const all = condTickets(s.tickets);
  assert.strictEqual(all.length, 1);
  assert.strictEqual(all[0].status, 'new');
  assert.match(all[0].notes, /reopened/);
});

test('a ticket Alex marked won\'t-do is told once per outage, not on every report', () => {
  const s = stores();
  rep(s, false, 'status 502', T0); rep(s, false, 'status 502', T0 + 6 * H);
  const id = condTickets(s.tickets)[0].id;
  s.tickets.update(id, { status: 'wont-do' });
  rep(s, false, 'URLError', T0 + 7 * H);
  const notes1 = condTickets(s.tickets)[0].notes;
  for (let i = 1; i <= 5; i++) rep(s, false, `TimeoutError ${i}`, T0 + 7 * H + i * 60000);
  const t = condTickets(s.tickets)[0];
  assert.strictEqual(t.status, 'wont-do');
  assert.strictEqual(t.notes, notes1);
});

test('recovery also closes a ticket folded in from old-style feedback reports', () => {
  const s = stores();
  feedback(s.tickets, '303 Home: error: alerts fetch failed: status 502 (fetch_alerts)', 'loop:err303:aaa');
  rep(s, false, 'status 502', T0);
  for (let i = 1; i <= 3; i++) rep(s, true, null, T0 + i * 60000);
  const t = condTickets(s.tickets)[0];
  assert.strictEqual(t.status, 'done');
  assert.strictEqual(t.condAliases, undefined);
});

test('malformed reports are refused and record nothing', () => {
  const s = stores();
  const bad = [null, [], 'x', {}, { project: '303 Home', source: 'fetch_alerts' }, { project: '303 Home', source: 'fetch_alerts', ok: 'yes' },
    { project: '', source: 'x', ok: true }, { project: 'x'.repeat(61), source: 'x', ok: true }, { project: '!!!', source: 'x', ok: true },
    { project: 'a', source: 'b', ok: false, reason: 42 }, { project: 'a', source: 'b', ok: false, reason: 'r'.repeat(2001) }, { project: 5, source: 'b', ok: true }];
  for (const b of bad) assert.ok(C.report(s.conds, s.tickets, b, T0).error, JSON.stringify(b));
  assert.deepStrictEqual(s.conds.read(), {});
});

// --- routes ------------------------------------------------------------------------------------------------------

const servers = new Set();
test.after(() => { for (const sv of servers) { sv.closeAllConnections(); if (sv.listening) sv.close(); } });
async function harness() {
  const s = stores();
  let now = T0, synced = 0;
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { const r = req.get('x-role'); req.user = { username: r === 'admin' ? 'alex' : 'amy', role: r || '303' }; next(); });
  C.routes({ conds: s.conds, tickets: s.tickets, isAdminReq: (req) => req.user.role === 'admin', clock: () => now, sync: () => { synced++; } }).mount(app);
  const server = await new Promise((ok) => { const sv = app.listen(0, '127.0.0.1', () => ok(sv)); });
  servers.add(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, role = 'admin') => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-role': role }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { ...s, call, tick: (ms) => { now += ms; }, synced: () => synced };
}

test('POST/GET /api/conditions are admins only', async () => {
  const h = await harness();
  for (const role of ['303', 'pages', 'guest']) {
    assert.strictEqual((await h.call('POST', '/api/conditions', { project: 'a', source: 'b', ok: false }, role)).status, 403);
    assert.strictEqual((await h.call('GET', '/api/conditions', undefined, role)).status, 403);
  }
  assert.deepStrictEqual(h.conds.read(), {});
});

test('POST /api/conditions: malformed input gets a 400', async () => {
  const h = await harness();
  assert.strictEqual((await h.call('POST', '/api/conditions', { project: '303 Home', source: 'fetch_alerts', ok: 'no' })).status, 400);
  assert.strictEqual((await h.call('POST', '/api/conditions', [1, 2])).status, 400);
  assert.strictEqual((await h.call('POST', '/api/conditions', { source: 'fetch_alerts', ok: true })).status, 400);
});

test('POST /api/conditions: repeated reports update one ticket and recovery closes it; GET gives ISO times', async () => {
  const h = await harness();
  const body = (ok, reason) => ({ project: '303 Home', source: 'fetch_alerts', ok, reason });
  assert.strictEqual((await h.call('POST', '/api/conditions', body(true))).json.action, 'none');
  h.tick(H);
  await h.call('POST', '/api/conditions', body(false, 'status 502'));
  h.tick(6 * H);
  assert.strictEqual((await h.call('POST', '/api/conditions', body(false, 'status 502'))).json.action, 'open');
  for (let i = 0; i < 4; i++) { h.tick(10 * 60000); await h.call('POST', '/api/conditions', body(false, i % 2 ? 'status 503' : 'status 502')); }
  assert.strictEqual(condTickets(h.tickets).length, 1);
  const g = (await h.call('GET', '/api/conditions')).json;
  assert.strictEqual(g.length, 1);
  assert.strictEqual(g[0].state, 'down');
  assert.strictEqual(g[0].downSince, new Date(T0 + H).toISOString());
  assert.strictEqual(g[0].lastOkAt, new Date(T0).toISOString());
  assert.strictEqual(g[0].lastReason, 'status 503');
  assert.strictEqual(g[0].checks, undefined);
  for (let i = 0; i < 3; i++) { h.tick(60000); await h.call('POST', '/api/conditions', body(true)); }
  assert.strictEqual(condTickets(h.tickets)[0].status, 'done');
  assert.strictEqual((await h.call('GET', '/api/conditions')).json[0].downSince, null);
  assert.ok(h.synced() >= 2);
});
