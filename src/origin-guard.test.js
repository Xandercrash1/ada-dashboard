const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const og = require('./origin-guard');

async function withApp(fn, opts) {
  const app = express();
  app.use(express.json());
  app.use(og.create(opts));
  app.all('/x', (req, res) => res.json({ ok: true }));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const req = (method, headers = {}) => new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port: srv.address().port, path: '/x', method, headers: { 'content-type': 'application/json', ...headers } }, (m) => { let b = ''; m.on('data', (c) => (b += c)); m.on('end', () => res({ code: m.statusCode, body: b })); });
    r.on('error', rej); r.end('{}');
  });
  try { await fn(req); } finally { srv.close(); }
}
const REAL = 'https://303dashboard.duckdns.org';

test('POST with a foreign Origin is refused with 403 JSON', () => withApp(async (req) => {
  const r = await req('POST', { origin: 'https://n8n.303dashboard.duckdns.org' });
  assert.strictEqual(r.code, 403);
  assert.deepStrictEqual(JSON.parse(r.body), { error: 'Cross-site request refused.' });
  assert.strictEqual((await req('POST', { origin: 'null' })).code, 403);
  assert.strictEqual((await req('DELETE', { origin: 'https://evil.example' })).code, 403);
}));
test('POST with the real Origin passes', () => withApp(async (req) => {
  assert.strictEqual((await req('POST', { origin: REAL })).code, 200);
  assert.strictEqual((await req('PATCH', { origin: 'http://localhost:3001' })).code, 200);
}));
test('POST with neither Origin nor Referer passes', () => withApp(async (req) => {
  assert.strictEqual((await req('POST')).code, 200);
}));
test('GET with a foreign Origin passes', () => withApp(async (req) => {
  assert.strictEqual((await req('GET', { origin: 'https://evil.example' })).code, 200);
}));
test('foreign Referer without Origin is refused; real Referer passes; Origin wins over Referer', () => withApp(async (req) => {
  assert.strictEqual((await req('POST', { referer: 'https://evil.example/page' })).code, 403);
  assert.strictEqual((await req('POST', { referer: REAL + '/money?x=1' })).code, 200);
  assert.strictEqual((await req('POST', { referer: 'garbage' })).code, 403);
  assert.strictEqual((await req('POST', { origin: 'https://evil.example', referer: REAL + '/' })).code, 403);
}));
test('ALLOWED_ORIGINS env replaces the defaults; defaults cover live, staging and loopback', () => {
  assert.deepStrictEqual(og.allowedOrigins({ ALLOWED_ORIGINS: 'https://a.example, https://b.example/' }), ['https://a.example', 'https://b.example']);
  const d = og.allowedOrigins({ PORT: '3001' });
  for (const o of [REAL, 'http://localhost:3001', 'http://127.0.0.1:3001', 'http://localhost:3000']) assert.ok(d.includes(o), o);
});
test('server.js mounts the guard after body parsing and before auth', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'server.js'), 'utf8');
  const i = src.indexOf("require('./body-limit').create()"), g = src.indexOf("require('./origin-guard').create()"), a = src.indexOf('mountAuth(app');
  assert.ok(i > 0 && g > i && a > g);
});
