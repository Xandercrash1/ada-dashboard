// fb-1798092923264 phase A: X-Ada-Local token, loopback-without-token report.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const express = require('express');
const auth = require('./auth');

const TOKEN = 'a'.repeat(64);

async function setup(opts) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ltok-'));
  const tokenFile = path.join(d, 'tok');
  fs.writeFileSync(tokenFile, TOKEN + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(d, 'login.html'), 'x');
  const app = express();
  app.set('trust proxy', 'loopback');
  // Own credentials file: the real one isn't readable in the builder sandbox (same as system-user.test.js).
  const credFile = path.join(d, 'creds.json'); const salt = require('crypto').randomBytes(16);
  fs.writeFileSync(credFile, JSON.stringify({ salt: salt.toString('hex'), passwordHash: auth.hashPassword('pw', salt).toString('hex'), sessionSecret: require('crypto').randomBytes(32).toString('hex') }));
  const m = auth.mountAuth(app, { credentialsFile: credFile, usersFile: path.join(d, 'users.json'), loginHtmlFile: path.join(d, 'login.html'), behindProxy: true, localTokenFile: tokenFile, requireLocalToken: !!(opts && opts.require) });
  app.use(m.requireAuth);
  app.get('/api/local-trust-report', m.localTrustReport);
  app.get('/api/who', (req, res) => res.json(req.user));
  app.post('/api/thing', (req, res) => res.json({ ok: true }));
  app.get('/page', (req, res) => res.send('page'));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const req = (method, p, headers) => new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method, headers: headers || {} }, (x) => {
      let b = ''; x.on('data', (c) => (b += c)); x.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) {} res({ code: x.statusCode, body: j, loc: x.headers.location }); });
    });
    r.on('error', rej); r.end();
  });
  return { srv, req, tokenFile };
}

test('valid token is accepted as the system admin with localToken', async () => {
  const t = await setup();
  try {
    const r = await t.req('GET', '/api/who', { 'X-Ada-Local': TOKEN });
    assert.strictEqual(r.code, 200);
    assert.deepStrictEqual(r.body, { username: 'system', role: 'admin', loopback: true, localToken: true });
  } finally { t.srv.close(); }
});

test('valid token is not counted as a tokenless caller', async () => {
  const t = await setup();
  try {
    await t.req('GET', '/api/who', { 'X-Ada-Local': TOKEN });
    const rep = await t.req('GET', '/api/local-trust-report', { 'X-Ada-Local': TOKEN });
    assert.strictEqual(rep.code, 200);
    assert.strictEqual(rep.body.total, 0);
  } finally { t.srv.close(); }
});

test('wrong token is 401 even from loopback; pages redirect', async () => {
  const t = await setup();
  try {
    const r = await t.req('GET', '/api/who', { 'X-Ada-Local': 'b'.repeat(64) });
    assert.strictEqual(r.code, 401);
    const e = await t.req('GET', '/api/who', { 'X-Ada-Local': '' });
    assert.strictEqual(e.code, 401);
    const p = await t.req('GET', '/page', { 'X-Ada-Local': 'nope' });
    assert.strictEqual(p.code, 302);
  } finally { t.srv.close(); }
});

test('no token from loopback, REQUIRE off: passes and is counted by method+path, newest first', async () => {
  const t = await setup();
  try {
    assert.strictEqual((await t.req('GET', '/api/who')).code, 200);
    assert.strictEqual((await t.req('POST', '/api/thing')).code, 200);
    assert.strictEqual((await t.req('POST', '/api/thing')).code, 200);
    const rep = await t.req('GET', '/api/local-trust-report');
    assert.strictEqual(rep.code, 200);
    assert.strictEqual(rep.body.requireToken, false);
    assert.strictEqual(rep.body.tokenConfigured, true);
    assert.deepStrictEqual(rep.body.callers.map((c) => [c.method, c.path, c.count]), [['POST', '/api/thing', 2], ['GET', '/api/who', 1]]);
  } finally { t.srv.close(); }
});

test('no token with REQUIRE on is refused (401 API, redirect page)', async () => {
  const t = await setup({ require: true });
  try {
    assert.strictEqual((await t.req('GET', '/api/who')).code, 401);
    assert.strictEqual((await t.req('GET', '/page')).code, 302);
    assert.strictEqual((await t.req('GET', '/api/who', { 'X-Ada-Local': TOKEN })).code, 200);
  } finally { t.srv.close(); }
});

test('token from a non-loopback IP is accepted; no token from there is not; not counted', async () => {
  const t = await setup();
  try {
    const xff = { 'X-Forwarded-For': '8.8.8.8' };
    assert.strictEqual((await t.req('GET', '/api/who', { ...xff, 'X-Ada-Local': TOKEN })).code, 200);
    assert.strictEqual((await t.req('GET', '/api/who', xff)).code, 401);
    assert.strictEqual((await t.req('GET', '/api/who', { ...xff, 'X-Ada-Local': 'wrong' })).code, 401);
    const rep = await t.req('GET', '/api/local-trust-report');
    assert.strictEqual(rep.body.total, 0);
  } finally { t.srv.close(); }
});

test('token file is re-read after a change', async () => {
  const t = await setup();
  try {
    assert.strictEqual((await t.req('GET', '/api/who', { 'X-Ada-Local': TOKEN })).code, 200);
    const NEW = 'c'.repeat(64);
    fs.writeFileSync(t.tokenFile, NEW + '\n');
    fs.utimesSync(t.tokenFile, new Date(), new Date(Date.now() + 5000));
    assert.strictEqual((await t.req('GET', '/api/who', { 'X-Ada-Local': TOKEN })).code, 401);
    assert.strictEqual((await t.req('GET', '/api/who', { 'X-Ada-Local': NEW })).code, 200);
  } finally { t.srv.close(); }
});

test('missing token file: any presented token is refused, tokenless loopback still passes', async () => {
  const t = await setup();
  try {
    fs.unlinkSync(t.tokenFile);
    assert.strictEqual((await t.req('GET', '/api/who', { 'X-Ada-Local': TOKEN })).code, 401);
    assert.strictEqual((await t.req('GET', '/api/who')).code, 200);
  } finally { t.srv.close(); }
});
