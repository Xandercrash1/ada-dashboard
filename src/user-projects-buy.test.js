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

test('cleanBuy drops a bad link, price or date instead of refusing the plan, and refuses only size limits', () => {
  const one = (o) => cleanBuy({ parts: [{ name: 'p', options: [opt(o)] }] }).parts[0].options[0];
  assert.strictEqual(one({ url: 'javascript:alert(1)' }).url, '');
  assert.strictEqual(one({ url: 'ftp://x.example' }).url, '');
  assert.strictEqual(one({ url: 'example.com' }).url, '');
  assert.strictEqual(one({ url: 'https://example.com/a' }).url, 'https://example.com/a');
  assert.strictEqual(one({ price: 'cheap' }).price, null);
  assert.strictEqual(one({ price: '12' }).price, null);
  assert.strictEqual(one({ price: -1 }).price, null);
  assert.strictEqual(one({ date: 'tomorrow' }).date, '');
  assert.throws(() => cleanBuy({ parts: Array.from({ length: 51 }, () => ({ name: 'p', options: [] })) }), /50/);
  assert.throws(() => cleanBuy({ parts: [{ name: 'p', options: Array.from({ length: 21 }, () => opt()) }] }), /20/);
  assert.throws(() => cleanBuy('nope'));
  const big = { parts: Array.from({ length: 50 }, () => ({ name: 'p', options: Array.from({ length: 20 }, () => opt({ notes: 'x'.repeat(1000), name: 'y'.repeat(200) })) })) };
  assert.throws(() => cleanBuy(big), /too large/);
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
  assert.strictEqual(cleanFields({ buy: { parts: [{ options: [opt({ url: 'javascript:1' })] }] } }).buy.parts[0].options[0].url, '');
});

test('a buying plan is created, saved through PATCH, shows its total, and only structure or size problems give 400', async () => {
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
  assert.strictEqual(bad.code, 200);   // a bad link is dropped, the plan still saves
  assert.strictEqual(bad.body.buy.parts[0].options[0].url, '');
  const neg = await call('patch /api/user-projects/:id', { id: made.id }, { buy: { parts: [{ name: 'g', options: [opt({ price: -5 })], pick: 0 }] } });
  assert.strictEqual(neg.code, 200);
  assert.strictEqual(neg.body.buy.parts[0].options[0].price, null);
  const many = { buy: { parts: Array.from({ length: 51 }, () => ({ name: 'p', options: [] })) } };
  assert.strictEqual((await call('patch /api/user-projects/:id', { id: made.id }, many)).code, 400);
  await call('patch /api/user-projects/:id', { id: made.id }, { buy: good });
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
