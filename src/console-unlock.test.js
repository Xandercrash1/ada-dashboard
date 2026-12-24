const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const express = require('express');
const auth = require('./auth');
const unlockMod = require('./console-unlock');
const securityHeaders = require('./security-headers');

const PASSWORDS = { alex: 'right-horse', bob: 'other-pass', kid: 'kid-pass' };
const ROLES = { alex: 'admin', bob: 'admin', kid: 'guest' };

// Fake auth: X-Test-User names the user, X-Test-Sid the session; X-Test-Loopback marks the system caller.
async function start({ clock = { t: 1000 }, maxAttempts = 3 } = {}) {
  const limiter = auth.createRateLimiter(maxAttempts, 60000);
  const accountLimiter = auth.createAccountLimiter(maxAttempts, 60000);
  const checkPassword = auth.createPasswordChecker({ limiter, accountLimiter, verify: (u, pw) => PASSWORDS[u] === pw });
  const cu = unlockMod.create({ checkPassword, isAdmin: (u) => u.role === 'admin', getClientIp: () => '9.9.9.9', now: () => clock.t });
  const app = express();
  app.use(securityHeaders.create());
  app.use(express.json());
  app.use((req, res, next) => {
    if (req.get('x-test-loopback')) { req.user = { username: 'system', role: 'admin', loopback: true }; return next(); }
    const u = req.get('x-test-user');
    if (u) { req.user = { username: u, role: ROLES[u] }; req.session = { sid: req.get('x-test-sid') || 's-' + u }; }
    next();
  });
  app.post('/api/console/unlock', cu.unlock);
  app.post('/api/terminal/exec', cu.requireUnlock, (req, res) => res.json({ ran: true }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (p, { user, headers = {}, body } = {}) => fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Test-User': user } : {}), ...headers },
    body: JSON.stringify(body || {}),
  });
  return { call, close: () => server.close(), clock };
}
const unlock = async (h, user, password) => h.call('/api/console/unlock', { user, body: { password } });
const exec = (h, user, token, extra = {}) => h.call('/api/terminal/exec', { user, headers: { ...(token ? { 'X-Console-Unlock': token } : {}), ...extra } });

test('a guarded route without a token returns 428', async () => {
  const h = await start();
  const r = await exec(h, 'alex');
  assert.strictEqual(r.status, 428);
  assert.deepStrictEqual(await r.json(), { error: 'Unlock needed', unlock: true });
  h.close();
});

test('a wrong password is refused and counts toward the rate limit', async () => {
  const h = await start({ maxAttempts: 3 });
  for (let i = 0; i < 3; i++) assert.strictEqual((await unlock(h, 'alex', 'nope')).status, 401);
  // Locked now: even the right password is refused.
  assert.strictEqual((await unlock(h, 'alex', PASSWORDS.alex)).status, 429);
  h.close();
});

test('the right password returns a token and the guarded route then passes', async () => {
  const h = await start();
  const r = await unlock(h, 'alex', PASSWORDS.alex);
  assert.strictEqual(r.status, 200);
  const { token, expiresAt } = await r.json();
  assert.ok(token && token.length >= 32);
  assert.strictEqual(expiresAt, 1000 + unlockMod.TTL_MS);
  const ok = await exec(h, 'alex', token);
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual(await ok.json(), { ran: true });
  h.close();
});

test('a token for user A does not work for user B, nor for another session of A', async () => {
  const h = await start();
  const { token } = await (await unlock(h, 'alex', PASSWORDS.alex)).json();
  assert.strictEqual((await exec(h, 'bob', token)).status, 428);
  assert.strictEqual((await exec(h, 'alex', token, { 'X-Test-Sid': 'another-session' })).status, 428);
  assert.strictEqual((await exec(h, 'alex', token)).status, 200);
  h.close();
});

test('an expired token returns 428; use slides it but never past the 30 minute cap', async () => {
  const h = await start();
  const { token } = await (await unlock(h, 'alex', PASSWORDS.alex)).json();
  h.clock.t += unlockMod.TTL_MS - 1;
  assert.strictEqual((await exec(h, 'alex', token)).status, 200);   // slides to now + 10 min
  h.clock.t += unlockMod.TTL_MS - 1;
  assert.strictEqual((await exec(h, 'alex', token)).status, 200);
  h.clock.t += unlockMod.TTL_MS - 1;
  assert.strictEqual((await exec(h, 'alex', token)).status, 200);   // 30 min - 3 ms after issue: still inside the cap
  h.clock.t += 5;   // now past issue + 30 min
  assert.strictEqual((await exec(h, 'alex', token)).status, 428);
  const { token: t2 } = await (await unlock(h, 'alex', PASSWORDS.alex)).json();
  h.clock.t += unlockMod.TTL_MS + 1;
  assert.strictEqual((await exec(h, 'alex', t2)).status, 428);
  h.close();
});

test('loopback callers are exempt', async () => {
  const h = await start();
  const r = await h.call('/api/terminal/exec', { headers: { 'X-Test-Loopback': '1' } });
  assert.strictEqual(r.status, 200);
  // ...but the loopback system user cannot mint tokens.
  assert.strictEqual((await h.call('/api/console/unlock', { headers: { 'X-Test-Loopback': '1' }, body: { password: 'x' } })).status, 403);
  h.close();
});

test('non-admins cannot unlock', async () => {
  const h = await start();
  assert.strictEqual((await unlock(h, 'kid', PASSWORDS.kid)).status, 403);
  assert.strictEqual((await unlock(h, null, PASSWORDS.alex)).status, 403);
  h.close();
});

test('the CSP header is sent', async () => {
  const h = await start();
  const r = await exec(h, 'alex');
  assert.strictEqual(r.headers.get('content-security-policy'), "object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  h.close();
});

test('server.js guards every power route', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  for (const route of ['/api/terminal/exec', '/api/scripts/run', '/api/staging/promote']) {
    assert.match(src, new RegExp(`app\\.post\\('${route.replace(/\//g, '\\/')}', requireUnlock,`), route);
  }
  assert.match(src, /app\.use\('\/api\/users'.*requireUnlock/);
  assert.match(src, /app\.post\('\/api\/devices\/:id\/approve', requireUnlock\)/);
  assert.match(src, /app\.post\('\/api\/console\/unlock'/);
  assert.match(src, /require\('\.\/security-headers'\)/);
});
