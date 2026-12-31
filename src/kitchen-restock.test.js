const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const kitchen = require('./kitchen');

const NOW = new Date('2026-11-24T17:00:00Z');   // 12:00 Eastern

function server() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-restock-'));
  const k = kitchen.create({ dataDir, clock: () => NOW });
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.user = { username: 'alex', role: 'admin' }; next(); });
  k.mount(app, { ownerName: (req) => req.user.username });
  const s = app.listen(0);
  const base = `http://127.0.0.1:${s.address().port}/api/kitchen`;
  const call = async (method, url, b) => { const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json() }; };
  return { s, call };
}
const line = (state, name) => state.shopping.find((x) => x.name === name);

test('ran out: a used-up item with a warn level stays on the list until it is added again', async () => {
  const { s, call } = server();
  try {
    let r = await call('POST', '/items', { name: 'Eggs', qty: 2, unit: '', lowAt: 2, expiresOn: '2026-12-30' });
    const id = r.body.item.id;
    r = await call('POST', `/items/${id}/use`, { qty: 2 });
    assert.strictEqual(r.body.state.items.length, 0);
    assert.deepStrictEqual(line(r.body.state, 'Eggs').why, ['ran out']);
    r = await call('POST', '/items', { name: 'Eggs', qty: 12, unit: '', expiresOn: '2026-12-30' });
    assert.strictEqual(line(r.body.state, 'Eggs'), undefined);
    // used up again, then dismissed: stays gone
    r = await call('POST', `/items/${r.body.item.id}/use`, { qty: 12 });
    assert.strictEqual(line(r.body.state, 'Eggs'), undefined);   // no warn level on the new row, so nothing saved
  } finally { s.close(); }
});

test('ran out: a dismissed line stays gone; an item without a warn level leaves nothing behind', async () => {
  const { s, call } = server();
  try {
    let r = await call('POST', '/items', { name: 'Eggs', qty: 1, unit: '', lowAt: 1, expiresOn: '2026-12-30' });
    r = await call('POST', `/items/${r.body.item.id}/use`, { qty: 1 });
    const l = line(r.body.state, 'Eggs'); assert.ok(l);
    r = await call('DELETE', `/restock/${encodeURIComponent(l.key)}`);
    assert.strictEqual(line(r.body.state, 'Eggs'), undefined);
    r = await call('GET', '/state');
    assert.strictEqual(line(r.body, 'Eggs'), undefined);
    r = await call('POST', '/items', { name: 'Salt', qty: 1, unit: '', expiresOn: '2026-12-30' });
    r = await call('POST', `/items/${r.body.item.id}/use`, { qty: 1 });
    assert.strictEqual(r.body.state.shopping.length, 0);
  } finally { s.close(); }
});

test('ran out: editing the amount to 0 or tossing as used up counts as used up', async () => {
  const { s, call } = server();
  try {
    let r = await call('POST', '/items', { name: 'Eggs', qty: 2, unit: '', lowAt: 2, expiresOn: '2026-12-30' });
    r = await call('PATCH', `/items/${r.body.item.id}`, { qty: 0 });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.state.items.length, 0);
    assert.deepStrictEqual(line(r.body.state, 'Eggs').why, ['ran out']);
    await call('DELETE', `/restock/${encodeURIComponent(line(r.body.state, 'Eggs').key)}`);
    r = await call('POST', '/items', { name: 'Milk', qty: 1, unit: '', lowAt: 1, expiresOn: '2026-12-30' });
    r = await call('DELETE', `/items/${r.body.item.id}?reason=used%20up`);
    assert.strictEqual(r.body.state.items.length, 0);
    assert.deepStrictEqual(line(r.body.state, 'Milk').why, ['ran out']);
    r = await call('POST', '/items', { name: 'Salt', qty: 1, unit: '', expiresOn: '2026-12-30' });
    r = await call('PATCH', `/items/${r.body.item.id}`, { qty: 0 });
    assert.strictEqual(r.body.state.items.length, 0);
    assert.strictEqual(line(r.body.state, 'Salt'), undefined);
    r = await call('POST', '/items', { name: 'Pepper', qty: 1, unit: '', lowAt: 1, expiresOn: '2026-12-30' });
    r = await call('DELETE', `/items/${r.body.item.id}?reason=spoiled`);
    assert.strictEqual(line(r.body.state, 'Pepper'), undefined);
  } finally { s.close(); }
});

test('keep in stock: below the amount is listed, enough is not, all-expired counts as zero', async () => {
  const { s, call } = server();
  try {
    let r = await call('PUT', '/keep', { name: 'Eggs', unit: '', amount: 12 });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.state.keep, { egg: { keep: 12, unit: '' } });
    assert.strictEqual(line(r.body.state, 'Eggs').qty, 12);   // nothing on hand yet
    r = await call('POST', '/items', { name: 'Eggs', qty: 6, unit: '', expiresOn: '2026-12-30' });
    assert.strictEqual(line(r.body.state, 'Eggs').qty, 6);
    assert.deepStrictEqual(line(r.body.state, 'Eggs').why, ['keep in stock']);
    r = await call('POST', '/items', { name: 'Eggs', qty: 6, unit: '', expiresOn: '2026-12-30' });
    assert.strictEqual(line(r.body.state, 'Eggs'), undefined);
  } finally { s.close(); }
  const b = server();
  try {
    await b.call('PUT', '/keep', { name: 'Eggs', unit: '', amount: 12 });
    const r = await b.call('POST', '/items', { name: 'Eggs', qty: 12, unit: '', expiresOn: '2026-11-20' });   // past its date
    assert.strictEqual(line(r.body.state, 'Eggs').qty, 12);
    // no date: never spoiled
    const c = await b.call('POST', '/items', { name: 'Flour', qty: 5, unit: 'lb' });
    await b.call('PUT', '/keep', { name: 'Flour', unit: 'lb', amount: 5 });
    assert.strictEqual(line((await b.call('GET', '/state')).body, 'Flour'), undefined);
    assert.ok(c.body.item);
  } finally { b.s.close(); }
});

test('keep in stock: the dialog saves, edits and removes; no keep-amount means no change', async () => {
  const { s, call } = server();
  try {
    let r = await call('POST', '/items', { name: 'Rice', qty: 1, unit: 'lb', expiresOn: '2026-12-30' });
    assert.deepStrictEqual(r.body.state.shopping, []);
    r = await call('PUT', '/keep', { name: 'Rice', unit: 'lb', amount: 3 });
    assert.strictEqual(line(r.body.state, 'Rice').qty, 2);
    r = await call('PUT', '/keep', { name: 'Rice', unit: 'lb', amount: 5 });
    assert.strictEqual(line(r.body.state, 'Rice').qty, 4);
    r = await call('PUT', '/keep', { name: 'Rice', unit: 'lb', amount: 0 });
    assert.deepStrictEqual(r.body.state.keep, {});
    assert.deepStrictEqual(r.body.state.shopping, []);
    r = await call('PUT', '/keep', { name: '', amount: 2 });
    assert.strictEqual(r.status, 400);
  } finally { s.close(); }
});
