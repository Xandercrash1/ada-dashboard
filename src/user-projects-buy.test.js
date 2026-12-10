const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanFields, cleanBuy, buyTotal, create } = require('./user-projects');

const opt = (o) => ({ name: 'Card', url: 'https://example.com/a', price: 100, date: '2026-12-01', notes: 'n', status: 'considering', ...o });

test('cleanBuy fixes the six steps, trims values and keeps a valid pick', () => {
  const out = cleanBuy({ checklist: [{ done: true, note: 'x' }], goals: 'Fast', parts: [{ name: ' GPU ', options: [opt({ name: 'A' }), opt({ name: 'B', price: '' })], pick: 1 }] });
  assert.strictEqual(out.checklist.length, 6);
  assert.deepStrictEqual(out.checklist[0], { done: true, note: 'x' });
  assert.strictEqual(out.checklist[5].done, false);
  assert.strictEqual(out.parts[0].name, 'GPU');
  assert.strictEqual(out.parts[0].pick, 1);
  assert.strictEqual(out.parts[0].options[1].price, null);
  assert.strictEqual(cleanBuy({ parts: [{ options: [opt()], pick: 5 }] }).parts[0].pick, -1);
});

test('cleanBuy rejects bad links, non-number prices, bad dates and too many parts or options', () => {
  const one = (o) => ({ parts: [{ name: 'p', options: [opt(o)] }] });
  assert.throws(() => cleanBuy(one({ url: 'javascript:alert(1)' })), /http/);
  assert.throws(() => cleanBuy(one({ url: 'ftp://x.example' })), /http/);
  assert.throws(() => cleanBuy(one({ price: 'cheap' })), /number/);
  assert.throws(() => cleanBuy(one({ price: '12' })), /number/);
  assert.throws(() => cleanBuy(one({ price: -1 })), /number/);
  assert.throws(() => cleanBuy(one({ date: 'tomorrow' })), /date/i);
  assert.throws(() => cleanBuy({ parts: Array.from({ length: 51 }, () => ({ name: 'p', options: [] })) }), /50/);
  assert.throws(() => cleanBuy({ parts: [{ name: 'p', options: Array.from({ length: 21 }, () => opt()) }] }), /20/);
  assert.throws(() => cleanBuy('nope'));
  assert.strictEqual(cleanBuy(one({ url: '' })).parts[0].options[0].url, '');
});

test('buyTotal sums only the picked options', () => {
  const buy = cleanBuy({ parts: [
    { name: 'a', options: [opt({ price: 10.1 }), opt({ price: 99 })], pick: 0 },
    { name: 'b', options: [opt({ price: 20.2 })], pick: 0 },
    { name: 'c', options: [opt({ price: 500 })], pick: -1 },
    { name: 'd', options: [opt({ price: null })], pick: 0 },
  ] });
  assert.strictEqual(buyTotal(buy), 30.3);
  assert.strictEqual(buyTotal(undefined), 0);
});

test('cleanFields only touches buy when it is sent, and existing fields still clean as before', () => {
  assert.strictEqual('buy' in cleanFields({ name: 'x' }), false);
  assert.strictEqual(cleanFields({ buy: { goals: 'g' } }).buy.goals, 'g');
  assert.throws(() => cleanFields({ buy: { parts: [{ options: [opt({ url: 'javascript:1' })] }] } }));
});

test('a buying plan is created, saved through PATCH, shows its total, and bad input is refused with 400', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upb-'));
  const mod = create({ dataDir: dir, run: async () => '' });
  const routes = {};
  const app = {}; ['get', 'post', 'patch', 'delete'].forEach((m) => { app[m] = (u, f) => { routes[`${m} ${u}`] = f; }; });
  let who = 'alex';
  mod.mount(app, { ownerName: () => who, isAdminReq: () => false });
  const call = async (key, params, body) => {
    let out; const res = { status(c) { this.code = c; return this; }, json(b) { out = { code: this.code || 200, body: b }; return out; } };
    await routes[key]({ params, body, user: { username: who, role: 'user' }, query: {} }, res);
    return out;
  };
  const made = (await call('post /api/user-projects', {}, { name: 'New PC', kind: 'buy' })).body;
  assert.strictEqual(made.kind, 'buy');
  assert.strictEqual(made.buy.checklist.length, 6);
  assert.strictEqual(made.buyTotal, 0);
  const good = { goals: 'Play games', parts: [{ name: 'GPU', options: [opt({ price: 400 }), opt({ price: 600 })], pick: 0 }] };
  const saved = await call('patch /api/user-projects/:id', { id: made.id }, { buy: { ...good, checklist: [{ done: true, note: 'ok' }] } });
  assert.strictEqual(saved.code, 200);
  assert.strictEqual(saved.body.buyTotal, 400);
  assert.strictEqual(saved.body.buy.checklist[0].done, true);
  const bad = await call('patch /api/user-projects/:id', { id: made.id }, { buy: { parts: [{ options: [opt({ url: 'javascript:alert(1)' })] }] } });
  assert.strictEqual(bad.code, 400);
  assert.strictEqual((await call('get /api/user-projects/:id', { id: made.id }, {})).body.buyTotal, 400);   // refused save changed nothing
  who = 'sam';
  assert.strictEqual((await call('patch /api/user-projects/:id', { id: made.id }, { buy: good })).code, 404);   // not shared: same rule as other kinds
  who = 'alex';
  const doc = (await call('post /api/user-projects', {}, { name: 'D', kind: 'doc' })).body;
  assert.strictEqual('buy' in doc, false);
  assert.strictEqual((await call('patch /api/user-projects/:id', { id: doc.id }, { buy: good })).code, 400);
  assert.strictEqual((await call('patch /api/user-projects/:id', { id: doc.id }, { html: '<p>hi</p>' })).code, 200);
  assert.strictEqual((await call('post /api/user-projects', {}, { name: 'X', kind: 'nope' })).code, 400);
  fs.rmSync(dir, { recursive: true, force: true });
});
