const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const { mountGrimoirePreview } = require('./grimoire-proxy');

const listen = (srv) => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const close = (srv) => new Promise(r => srv.close(() => r()));
function request(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function setup({ user = { username: 'alex' }, admin = true, upstream, target } = {}) {
  const seen = [];
  let up = null, upPort = null;
  if (upstream !== false) {
    up = http.createServer((req, res) => {
      seen.push({ url: req.url, headers: req.headers });
      if (upstream) return upstream(req, res);
      res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'a=b', 'x-up': '1' });
      res.end('hello');
    });
    upPort = await listen(up);
  }
  const app = express();
  app.use((req, res, next) => { req.user = user; next(); });
  mountGrimoirePreview(app, { isAdminReq: () => admin, target: target || `http://127.0.0.1:${upPort || 1}` });
  const srv = http.createServer(app);
  const port = await listen(srv);
  return { port, seen, done: async () => { await close(srv); if (up) await close(up); } };
}

test('non-admin gets 404 and nothing reaches the app', async () => {
  const s = await setup({ admin: false });
  try {
    const r = await request(s.port, '/grimoire-next/x');
    assert.strictEqual(r.status, 404);
    assert.strictEqual(s.seen.length, 0);
  } finally { await s.done(); }
});

test('the system user gets 404 even when admin', async () => {
  const s = await setup({ user: { username: 'system' } });
  try {
    assert.strictEqual((await request(s.port, '/grimoire-next/')).status, 404);
    assert.strictEqual(s.seen.length, 0);
  } finally { await s.done(); }
});

test('paths outside /grimoire-next are not forwarded', async () => {
  const s = await setup();
  try {
    const r = await request(s.port, '/other');
    assert.strictEqual(r.status, 404);
    assert.strictEqual(s.seen.length, 0);
  } finally { await s.done(); }
});

test('bare /grimoire-next redirects to the trailing slash', async () => {
  const s = await setup();
  try {
    const r = await request(s.port, '/grimoire-next');
    assert.strictEqual(r.status, 301);
    assert.strictEqual(r.headers.location, '/grimoire-next/');
  } finally { await s.done(); }
});

test('admin request is forwarded, cookies stripped, forwarding headers set', async () => {
  const s = await setup();
  try {
    const r = await request(s.port, '/grimoire-next/page?x=1', { headers: { 'x-real-ip': '9.9.9.9', connection: 'keep-alive' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body, 'hello');
    assert.strictEqual(r.headers['x-up'], '1');
    assert.strictEqual(r.headers['set-cookie'], undefined);
    assert.strictEqual(s.seen[0].url, '/page?x=1');
    assert.strictEqual(s.seen[0].headers['x-forwarded-prefix'], '/grimoire-next');
    assert.strictEqual(s.seen[0].headers['x-real-ip'], undefined);
  } finally { await s.done(); }
});

test('upstream error status passes through unchanged', async () => {
  const s = await setup({ upstream: (req, res) => { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('boom'); } });
  try {
    const r = await request(s.port, '/grimoire-next/x');
    assert.strictEqual(r.status, 500);
    assert.strictEqual(r.body, 'boom');
  } finally { await s.done(); }
});

test('app not running gives a clean 502 JSON error', async () => {
  // Grab a free port, then close it so nothing is listening.
  const tmp = http.createServer();
  const dead = await listen(tmp);
  await close(tmp);
  const s = await setup({ upstream: false, target: `http://127.0.0.1:${dead}` });
  try {
    const r = await request(s.port, '/grimoire-next/x');
    assert.strictEqual(r.status, 502);
    assert.match(JSON.parse(r.body).error, /isn't running/);
  } finally { await s.done(); }
});
