// fb-1798094977148: __Host- session cookie over TLS, old name accepted for one release, robust parseCookies.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const auth = require('./auth');

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sesscookie-'));
  const salt = require('crypto').randomBytes(16);
  const credsFile = path.join(dir, 'creds.json');
  fs.writeFileSync(credsFile, JSON.stringify({ salt: salt.toString('hex'), passwordHash: auth.hashPassword('alex-pass-1', salt).toString('hex'), sessionSecret: 'a'.repeat(64) }));
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  const m = auth.mountAuth(app, { credentialsFile: credsFile, usersFile: path.join(dir, 'users.json'), behindProxy: true, maxAttempts: 50, accountMaxAttempts: 50, requireLocalToken: true });
  app.get('/api/secret', m.requireAuth, (req, res) => res.json({ ok: true }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = (tls) => fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '1.1.1.1', ...(tls ? { 'x-forwarded-proto': 'https' } : {}) }, body: JSON.stringify({ username: 'alex', password: 'alex-pass-1' }) });
  const secret = (cookie, tls) => fetch(base + '/api/secret', { headers: { 'x-forwarded-for': '1.1.1.1', ...(tls ? { 'x-forwarded-proto': 'https' } : {}), ...(cookie ? { cookie } : {}) }, redirect: 'manual' });
  const logout = (cookie) => fetch(base + '/api/logout', { method: 'POST', headers: { 'x-forwarded-for': '1.1.1.1', 'x-forwarded-proto': 'https', cookie } });
  const rawOf = (res, name) => (res.headers.getSetCookie() || []).find((x) => x.startsWith(name + '='));
  return { login, secret, logout, rawOf, stop: () => server.close() };
}

test('new logins over TLS set __Host-ada_session: Secure, Path=/, no Domain; old name is cleared', async () => {
  const t = await start();
  try {
    const res = await t.login(true);
    assert.equal(res.status, 200);
    const raw = t.rawOf(res, '__Host-ada_session');
    assert.ok(raw);
    assert.match(raw, /; Secure/); assert.match(raw, /Path=\//); assert.match(raw, /HttpOnly/); assert.match(raw, /SameSite=Strict/);
    assert.doesNotMatch(raw, /Domain/i);
    const old = t.rawOf(res, 'ada_session');
    assert.match(old, /Max-Age=0/);
    assert.ok(!old.split(';')[0].slice('ada_session='.length));
    assert.equal((await t.secret(raw.split(';')[0], true)).status, 200);
  } finally { t.stop(); }
});

test('plain http (localhost, tests) keeps the old name', async () => {
  const t = await start();
  try {
    const res = await t.login(false);
    const raw = t.rawOf(res, 'ada_session');
    assert.ok(raw);
    assert.doesNotMatch(raw, /Secure/);
    assert.equal(t.rawOf(res, '__Host-ada_session'), undefined);
    assert.equal((await t.secret(raw.split(';')[0], false)).status, 200);
  } finally { t.stop(); }
});

test('an old-name cookie is still accepted over TLS (one-release fallback)', async () => {
  const t = await start();
  try {
    const old = t.rawOf(await t.login(false), 'ada_session').split(';')[0];
    assert.equal((await t.secret(old, true)).status, 200);
    assert.equal((await t.secret('', true)).status, 401);
  } finally { t.stop(); }
});

test('a bad __Host- value does not block a valid old-name one', async () => {
  const t = await start();
  try {
    const old = t.rawOf(await t.login(false), 'ada_session').split(';')[0];
    assert.equal((await t.secret('__Host-ada_session=garbage; ' + old, true)).status, 200);
  } finally { t.stop(); }
});

test('logout over TLS revokes the session and clears both names', async () => {
  const t = await start();
  try {
    const c = t.rawOf(await t.login(true), '__Host-ada_session').split(';')[0];
    const out = await t.logout(c);
    assert.ok(t.rawOf(out, '__Host-ada_session')); assert.ok(t.rawOf(out, 'ada_session'));
    assert.equal((await t.secret(c, true)).status, 401);
  } finally { t.stop(); }
});

test('parseCookies skips bad escapes and keeps the first duplicate', () => {
  const p = auth.parseCookies({ headers: { cookie: 'a=%E0%A4%A; b=1; b=2; c=hello%20x; =x; noeq' } });
  assert.equal(p.a, undefined);
  assert.equal(p.b, '1');
  assert.equal(p.c, 'hello x');
  assert.deepStrictEqual(Object.keys(p).sort(), ['b', 'c']);
  assert.deepStrictEqual(Object.keys(auth.parseCookies({ headers: {} })), []);
});
