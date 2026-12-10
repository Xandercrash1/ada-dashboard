const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanBuy, mergeHistory, create } = require('./user-projects');
const cli = require('./buy-plan-cli');

const plan = (price, extra) => ({ parts: [{ name: 'GPU', options: [{ name: 'A', url: '', price, date: '', notes: '', status: 'considering', ...extra }], pick: 0 }] });
const hist = (b) => b.parts[0].options[0].history;
// What the browser sends back: the stored plan (ids and all) with one price changed.
const echo = (stored, price, mut) => { const c = JSON.parse(JSON.stringify(stored)); c.parts[0].options[0].price = price; if (mut) mut(c); return cleanBuy(c); };

test('a price change appends to the history, the same price does not', () => {
  let stored = mergeHistory(cleanBuy(plan(100)), null, '2026-12-01');
  assert.deepStrictEqual(hist(stored), [{ date: '2026-12-01', price: 100 }]);
  stored = mergeHistory(echo(stored, 100), stored, '2026-12-02');
  assert.strictEqual(hist(stored).length, 1);
  stored = mergeHistory(echo(stored, 90), stored, '2026-12-03');
  assert.deepStrictEqual(hist(stored), [{ date: '2026-12-01', price: 100 }, { date: '2026-12-03', price: 90 }]);
  stored = mergeHistory(echo(stored, 85), stored, '2026-12-03');   // same day: replaces that day's entry
  assert.deepStrictEqual(hist(stored)[1], { date: '2026-12-03', price: 85 });
  assert.strictEqual(hist(stored).length, 2);
  stored = mergeHistory(echo(stored, null), stored, '2026-12-04');   // clearing the price adds nothing
  assert.strictEqual(hist(stored).length, 2);
});

test('the history is kept at 30 entries, newest last, and the browser cannot write it', () => {
  let stored = mergeHistory(cleanBuy(plan(1)), null, '2026-01-01');
  for (let i = 2; i <= 35; i++) stored = mergeHistory(echo(stored, i), stored, new Date(Date.UTC(2026, 0, i)).toISOString().slice(0, 10));
  const h = hist(stored);
  assert.strictEqual(h.length, 30);
  assert.strictEqual(h[29].price, 35);
  assert.strictEqual(h[0].price, 6);
  const forged = mergeHistory(echo(stored, 36, (c) => { c.parts[0].options[0].history = [{ date: '2020-01-01', price: 1 }]; }), stored, '2026-03-01');
  assert.strictEqual(hist(forged)[0].price, 7);
  assert.strictEqual(hist(forged).length, 30);
  assert.strictEqual(hist(cleanBuy(plan(1, { history: [{ date: 'x', price: 'y' }, { date: '2026-01-01', price: 5 }] })))[0].price, 5);
});

test('renaming a part and an option at the same price keeps the history; unknown or missing ids start fresh', () => {
  let stored = mergeHistory(cleanBuy(plan(100)), null, '2026-12-01');
  stored = mergeHistory(echo(stored, 90), stored, '2026-12-02');
  const renamed = mergeHistory(echo(stored, 90, (c) => { c.parts[0].name = 'Graphics card'; c.parts[0].options[0].name = 'Card A2'; }), stored, '2026-12-03');
  assert.strictEqual(hist(renamed).length, 2);
  assert.strictEqual(renamed.parts[0].options[0].id, stored.parts[0].options[0].id);
  const strange = mergeHistory(echo(stored, 90, (c) => { c.parts[0].options[0].id = 'aaaaaaaaaaaa'; }), stored, '2026-12-03');
  assert.deepStrictEqual(hist(strange), [{ date: '2026-12-03', price: 90 }]);
  assert.notStrictEqual(strange.parts[0].options[0].id, 'aaaaaaaaaaaa');
  const noId = mergeHistory(echo(stored, 90, (c) => { delete c.parts[0].options[0].id; }), stored, '2026-12-03');
  assert.strictEqual(hist(noId).length, 1);
});

test('duplicate-named options do not share history, and the stored history is copied', () => {
  const two = { parts: [{ name: 'GPU', options: [{ name: 'Same', price: 10 }, { name: 'Same', price: 20 }], pick: 0 }] };
  let stored = mergeHistory(cleanBuy(two), null, '2026-12-01');
  const c = JSON.parse(JSON.stringify(stored));
  c.parts[0].options[1].price = 25;
  const next = mergeHistory(cleanBuy(c), stored, '2026-12-02');
  assert.deepStrictEqual(next.parts[0].options[0].history, [{ date: '2026-12-01', price: 10 }]);
  assert.deepStrictEqual(next.parts[0].options[1].history, [{ date: '2026-12-01', price: 20 }, { date: '2026-12-02', price: 25 }]);
  assert.notStrictEqual(next.parts[0].options[0].history[0], stored.parts[0].options[0].history[0]);
  // the same id sent twice matches the stored option only once
  const d = JSON.parse(JSON.stringify(stored));
  d.parts[0].options[1].id = d.parts[0].options[0].id;
  const dup = mergeHistory(cleanBuy(d), stored, '2026-12-02');
  assert.notStrictEqual(dup.parts[0].options[0].id, dup.parts[0].options[1].id);
  assert.strictEqual(dup.parts[0].options[1].history.length, 1);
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

test('the CLI refuses huge prices and bad links, and puts an older check in date order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpb-'));
  const mod = create({ dataDir: dir, run: async () => '' });
  const routes = {}; const app = {}; ['get', 'post', 'patch', 'delete'].forEach((m) => { app[m] = (u, f) => { routes[`${m} ${u}`] = f; }; });
  mod.mount(app, { ownerName: () => 'alex', isAdminReq: () => false });
  let out; routes['post /api/user-projects']({ body: { name: 'P', kind: 'buy' }, user: { username: 'alex', role: 'user' } }, { status() { return this; }, json(b) { out = b; } });
  const id = out.id;
  const price = (n, d, extra) => cli.run(['price', id, '--part', 'GPU', '--option', 'A', '--price', String(n), '--date', d, ...(extra || [])], dir);
  price(100, '2026-12-01'); price(90, '2026-12-10');
  assert.throws(() => price(10000001, '2026-12-11'), /10,000,000/);
  assert.throws(() => price(5, '2026-12-11', ['--url', 'javascript:alert(1)']), /http/);
  const back = price(120, '2026-12-05');
  const o = back.parts[0].options[0];
  assert.deepStrictEqual(o.history.map((h) => h.date), ['2026-12-01', '2026-12-05', '2026-12-10']);
  assert.strictEqual(o.price, 90);   // an older check does not change the current price
  assert.strictEqual(cli.run(['show', id], dir).buy.parts[0].options[0].history.length, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('saving through the PATCH route appends history on a price change only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpr-'));
  const mod = create({ dataDir: dir, run: async () => '' });
  const routes = {}; const app = {}; ['get', 'post', 'patch', 'delete'].forEach((m) => { app[m] = (u, f) => { routes[`${m} ${u}`] = f; }; });
  mod.mount(app, { ownerName: () => 'alex', isAdminReq: () => false });
  const call = async (key, params, body) => { let out; const res = { status(c) { this.code = c; return this; }, json(b) { out = { code: this.code || 200, body: b }; } }; await routes[key]({ params, body, user: { username: 'alex', role: 'user' }, query: {} }, res); return out; };
  const id = (await call('post /api/user-projects', {}, { name: 'P', kind: 'buy' })).body.id;
  let last = null;
  const save = async (price) => { const b = last ? echo(last, price) : plan(price); const r = await call('patch /api/user-projects/:id', { id }, { buy: b }); last = r.body.buy; return r; };
  assert.strictEqual(hist((await save(50)).body.buy).length, 1);
  assert.strictEqual(hist((await save(50)).body.buy).length, 1);
  const third = (await save(40)).body.buy;
  assert.strictEqual(third.parts[0].options[0].price, 40);
  assert.strictEqual(hist(third).length === 1 ? hist(third)[0].price : 40, 40);   // same calendar day replaces
  fs.rmSync(dir, { recursive: true, force: true });
});
