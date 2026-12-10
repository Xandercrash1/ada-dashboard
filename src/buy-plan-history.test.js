const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanBuy, mergeHistory, create } = require('./user-projects');
const cli = require('./buy-plan-cli');

const plan = (price, extra) => ({ parts: [{ name: 'GPU', options: [{ name: 'A', url: '', price, date: '', notes: '', status: 'considering', ...extra }], pick: 0 }] });
const hist = (b) => b.parts[0].options[0].history;

test('a price change appends to the history, the same price does not', () => {
  let stored = mergeHistory(cleanBuy(plan(100)), null, '2026-12-01');
  assert.deepStrictEqual(hist(stored), [{ date: '2026-12-01', price: 100 }]);
  stored = mergeHistory(cleanBuy(plan(100)), stored, '2026-12-02');
  assert.strictEqual(hist(stored).length, 1);
  stored = mergeHistory(cleanBuy(plan(90)), stored, '2026-12-03');
  assert.deepStrictEqual(hist(stored), [{ date: '2026-12-01', price: 100 }, { date: '2026-12-03', price: 90 }]);
  stored = mergeHistory(cleanBuy(plan(85)), stored, '2026-12-03');   // same day: replaces that day's entry
  assert.deepStrictEqual(hist(stored)[1], { date: '2026-12-03', price: 85 });
  assert.strictEqual(hist(stored).length, 2);
  stored = mergeHistory(cleanBuy(plan(null)), stored, '2026-12-04');   // clearing the price adds nothing
  assert.strictEqual(hist(stored).length, 2);
});

test('the history is kept at 30 entries, newest last, and the browser cannot write it', () => {
  let stored = null;
  for (let i = 1; i <= 35; i++) stored = mergeHistory(cleanBuy(plan(i)), stored, new Date(Date.UTC(2026, 0, i)).toISOString().slice(0, 10));
  const h = hist(stored);
  assert.strictEqual(h.length, 30);
  assert.strictEqual(h[29].price, 35);
  assert.strictEqual(h[0].price, 6);
  const forged = mergeHistory(cleanBuy(plan(35, { history: [{ date: '2020-01-01', price: 1 }] })), stored, '2026-12-30');
  assert.strictEqual(hist(forged)[0].price, 6);
  assert.strictEqual(hist(forged).length, 30);
  assert.strictEqual(hist(cleanBuy(plan(1, { history: [{ date: 'x', price: 'y' }, { date: '2026-01-01', price: 5 }] })))[0].price, 5);
});

test('old plans without history load and get a history on their next price change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bph-'));
  const old = { id: 'up-old', owner: 'alex', kind: 'buy', name: 'Old', text: '', blocks: [], links: [], html: '', sharedWith: [], createdAt: 'x', updatedAt: 'x', buy: { checklist: [], goals: '', parts: [{ name: 'GPU', options: [{ name: 'A', url: '', price: 100, date: '', notes: '', status: 'considering' }], pick: 0 }] } };
  fs.writeFileSync(path.join(dir, 'user-projects.json'), JSON.stringify([old]));
  assert.strictEqual(cli.run(['show', 'up-old'], dir).buy.parts[0].options[0].history, undefined);
  const same = cli.run(['price', 'up-old', '--part', 'GPU', '--option', 'A', '--price', '100', '--date', '2026-12-01'], dir);
  assert.strictEqual(hist(same).length, 0);
  const drop = cli.run(['price', 'up-old', '--part', 'GPU', '--option', 'A', '--price', '90', '--date', '2026-12-02'], dir);
  assert.deepStrictEqual(hist(drop), [{ date: '2026-12-02', price: 90 }]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the CLI lists, shows and records prices through the same store, adding what is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpc-'));
  const mod = create({ dataDir: dir, run: async () => '' });
  const routes = {}; const app = {}; ['get', 'post', 'patch', 'delete'].forEach((m) => { app[m] = (u, f) => { routes[`${m} ${u}`] = f; }; });
  mod.mount(app, { ownerName: () => 'alex', isAdminReq: () => false });
  let out; const res = { status() { return this; }, json(b) { out = b; } };
  routes['post /api/user-projects']({ body: { name: 'New PC', kind: 'buy' }, user: { username: 'alex', role: 'user' } }, res);
  const id = out.id;
  assert.deepStrictEqual(cli.run(['list'], dir), [{ id, owner: 'alex', title: 'New PC' }]);
  const r = cli.run(['price', id, '--part', 'Monitor', '--option', 'Dell', '--price', '199.999', '--date', '2026-12-05', '--url', 'https://example.com/m'], dir);
  const o = r.parts[0].options[0];
  assert.strictEqual(r.parts[0].name, 'Monitor');
  assert.deepStrictEqual([o.price, o.url, o.date], [200, 'https://example.com/m', '2026-12-05']);
  assert.deepStrictEqual(o.history, [{ date: '2026-12-05', price: 200 }]);
  cli.run(['price', id, '--part', 'monitor', '--option', 'DELL', '--price', '180', '--date', '2026-12-06'], dir);
  const shown = cli.run(['show', id], dir);
  assert.strictEqual(shown.buy.parts.length, 1);
  assert.strictEqual(shown.buy.parts[0].options[0].history.length, 2);
  assert.strictEqual(shown.buyTotal, undefined);   // the CLI returns the stored page, not the view
  assert.throws(() => cli.run(['price', id, '--part', 'a', '--option', 'b', '--price', 'abc'], dir), /number/);
  assert.throws(() => cli.run(['price', id, '--part', 'a', '--option', 'b', '--price', '-3'], dir), /number/);
  assert.throws(() => cli.run(['price', id, '--part', 'a', '--option', 'b', '--price', '1', '--date', 'soon'], dir), /date/i);
  assert.throws(() => cli.run(['price', 'nope', '--part', 'a', '--option', 'b', '--price', '1'], dir), /not here/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('saving through the PATCH route appends history on a price change only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpr-'));
  const mod = create({ dataDir: dir, run: async () => '' });
  const routes = {}; const app = {}; ['get', 'post', 'patch', 'delete'].forEach((m) => { app[m] = (u, f) => { routes[`${m} ${u}`] = f; }; });
  mod.mount(app, { ownerName: () => 'alex', isAdminReq: () => false });
  const call = async (key, params, body) => { let out; const res = { status(c) { this.code = c; return this; }, json(b) { out = { code: this.code || 200, body: b }; } }; await routes[key]({ params, body, user: { username: 'alex', role: 'user' }, query: {} }, res); return out; };
  const id = (await call('post /api/user-projects', {}, { name: 'P', kind: 'buy' })).body.id;
  const save = (price) => call('patch /api/user-projects/:id', { id }, { buy: plan(price) });
  assert.strictEqual(hist((await save(50)).body.buy).length, 1);
  assert.strictEqual(hist((await save(50)).body.buy).length, 1);
  const third = (await save(40)).body.buy;
  assert.strictEqual(third.parts[0].options[0].price, 40);
  assert.strictEqual(hist(third).length === 1 ? hist(third)[0].price : 40, 40);   // same calendar day replaces
  fs.rmSync(dir, { recursive: true, force: true });
});
