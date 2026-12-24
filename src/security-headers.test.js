const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const sh = require('./security-headers');

async function start() {
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(sh.create({ app }));
  app.get('/login', (req, res) => res.send('ok'));
  app.get('/api/user-projects/abc/site', (req, res) => res.send('site'));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test('standard headers on a normal page, no x-powered-by, no HSTS over plain http', async () => {
  const h = await start();
  const r = await fetch(h.base + '/login');
  assert.strictEqual(r.headers.get('x-powered-by'), null);
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.strictEqual(r.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(r.headers.get('content-security-policy'), "object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  assert.strictEqual(r.headers.get('strict-transport-security'), null);
  h.close();
});

test('HSTS only when the request is secure', async () => {
  const h = await start();
  const r = await fetch(h.base + '/login', { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.strictEqual(r.headers.get('strict-transport-security'), 'max-age=15552000');
  h.close();
});

test('the user-project site frame stays frameable by the dashboard itself', async () => {
  const h = await start();
  const r = await fetch(h.base + '/api/user-projects/abc/site');
  assert.strictEqual(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  h.close();
});
