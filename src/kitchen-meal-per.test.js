const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const kitchen = require('./kitchen');

test('eaten: calories typed for a title-only meal are remembered for the same title', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-mealper-'));
  const household = { members: () => [{ username: 'alex', name: 'Alex' }], optedIn: () => true,
    log: (a) => a.eaters.map((x) => ({ username: x.username, ok: true })) };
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
    const mk = async (date, title) => (await call('POST', '/plan', { date, meal: 'dinner', title })).body.state.plan.find((x) => x.title === title && x.date === date);
    const a = await mk('2026-11-22', 'Leftover pizza'), b = await mk('2026-11-23', 'leftover Pizza'), c = await mk('2026-11-23', 'Toast');
    assert.strictEqual((await call('GET', `/eaters?planId=${b.id}`)).body.per, null);
    const r = await call('POST', '/eaten', { planId: a.id, per: { calories: 450 }, date: '2026-11-22', meal: 'dinner', eaters: [{ username: 'alex' }] });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await call('GET', `/eaters?planId=${b.id}`)).body.per.calories, 450);
    assert.strictEqual((await call('GET', `/eaters?planId=${c.id}`)).body.per, null);
  } finally { s.close(); }
});
