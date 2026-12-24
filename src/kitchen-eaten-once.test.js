const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const kitchen = require('./kitchen');

// A fake household whose log() just counts what it was asked to write.
test('eaten: a planned meal is logged once per person; repeats are reported as already logged', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-once-'));
  const calls = [];
  const household = { members: () => [{ username: 'alex', name: 'Alex' }, { username: 'paige', name: 'Paige' }], optedIn: () => true,
    log: (a) => { calls.push(a.eaters.map((x) => x.username)); return a.eaters.map((x) => ({ username: x.username, ok: true })); } };
  const NOW = new Date('2026-11-24T17:00:00Z');
  const k = kitchen.create({ dataDir, limits: null, clock: () => NOW, household, runAssistant: async () => '', classify: async () => null, propose: async () => [] });
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.user = { username: 'alex', role: 'admin' }; next(); });
  k.mount(app, { ownerName: (req) => req.user.username });
  const s = app.listen(0);
  const call = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/api/kitchen${p}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  try {
    const mkPlan = async (title) => (await call('POST', '/plan', { date: '2026-11-23', meal: 'dinner', title })).body.state.plan.find((x) => x.title === title);
    const a = await mkPlan('Soup'), b = await mkPlan('Stew');
    const per = { calories: 300 };
    const send = (extra) => call('POST', '/eaten', { per, date: '2026-11-23', meal: 'dinner', ...extra });

    const first = await send({ planId: a.id, eaters: [{ username: 'alex' }] });
    assert.deepStrictEqual(first.body.results.map((x) => [x.username, x.ok, !!x.already]), [['alex', true, false]]);
    assert.strictEqual(first.body.state.plan.find((x) => x.id === a.id).logged, true);
    assert.strictEqual(first.body.state.plan.find((x) => x.id === b.id).logged, false);
    assert.ok(!JSON.stringify(first.body.state).includes('loggedAs'));

    const second = await send({ planId: a.id, eaters: [{ username: 'alex' }] });
    assert.deepStrictEqual(second.body.results.map((x) => [x.username, x.ok, x.already]), [['alex', false, true]]);
    assert.strictEqual(calls.length, 1, 'the household log ran once');
    assert.deepStrictEqual((await call('GET', `/eaters?planId=${a.id}`)).body.logged, ['alex']);

    // a different person on the same plan item still logs
    const other = await send({ planId: a.id, eaters: [{ username: 'alex' }, { username: 'paige' }] });
    assert.deepStrictEqual(other.body.results.map((x) => [x.username, x.ok, !!x.already]), [['alex', false, true], ['paige', true, false]]);
    assert.deepStrictEqual(calls[1], ['paige']);

    // a different plan item still logs
    assert.strictEqual((await send({ planId: b.id, eaters: [{ username: 'alex' }] })).body.results[0].ok, true);
    assert.strictEqual(calls.length, 3);

    // a manual meal with no planId is never blocked
    await send({ title: 'Snack', eaters: [{ username: 'alex' }] });
    const again = await send({ title: 'Snack', eaters: [{ username: 'alex' }] });
    assert.strictEqual(again.body.results[0].ok, true);
    assert.strictEqual(calls.length, 5);
  } finally { s.close(); }
});
