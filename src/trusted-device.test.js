const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const auth = require('./auth');

// Real mountAuth over HTTP; X-Forwarded-For picks the "client IP" (trust proxy on).
async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trusted-'));
  const salt = require('crypto').randomBytes(16);
  const credsFile = path.join(dir, 'creds.json');
  fs.writeFileSync(credsFile, JSON.stringify({ salt: salt.toString('hex'), passwordHash: auth.hashPassword('alex-pass-1', salt).toString('hex'), sessionSecret: 'a'.repeat(64) }));
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  const m = auth.mountAuth(app, { credentialsFile: credsFile, usersFile: path.join(dir, 'users.json'), behindProxy: true, maxAttempts: 5, accountMaxAttempts: 20 });
  m.users.create({ username: 'bob', password: 'bob-pass-12', role: '303' });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = (username, password, ip, cookie, extra) => fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}), ...(extra || {}) },
    body: JSON.stringify({ username, password }),
  });
  const cookieOf = (res, name) => { const c = (res.headers.getSetCookie() || []).find((x) => x.startsWith(name + '=')); return c ? c.split(';')[0] : null; };
  return { m, login, cookieOf, secret: 'a'.repeat(64), stop: () => server.close() };
}

// Fail alex from many IPs (4 per IP stays under the per-IP limit of 5) until the account locks.
async function lockAlex(t) {
  for (let i = 0; i < 25; i++) await t.login('alex', 'wrong', `10.0.${Math.floor(i / 4)}.1`);
}

test('cookie is set on a successful login: HttpOnly, SameSite=Strict, 90 days', async () => {
  const t = await start();
  try {
    const res = await t.login('alex', 'alex-pass-1', '1.1.1.1');
    assert.equal(res.status, 200);
    const raw = res.headers.getSetCookie().find((x) => x.startsWith('ada_trusted='));
    assert.ok(raw);
    assert.match(raw, /HttpOnly/); assert.match(raw, /SameSite=Strict/); assert.match(raw, /Path=\//);
    assert.match(raw, new RegExp('Max-Age=' + 90 * 86400));
    assert.doesNotMatch(raw, /Secure/);
  } finally { t.stop(); }
});

test('over TLS the cookie is __Host-ada_trusted and Secure', async () => {
  const t = await start();
  try {
    const res = await t.login('alex', 'alex-pass-1', '1.1.1.1', null, { 'x-forwarded-proto': 'https' });
    const raw = res.headers.getSetCookie().find((x) => x.startsWith('__Host-ada_trusted='));
    assert.ok(raw); assert.match(raw, /Secure/); assert.match(raw, /Path=\//); assert.doesNotMatch(raw, /Domain/);
  } finally { t.stop(); }
});

test('a failed login sets no trusted cookie', async () => {
  const t = await start();
  try {
    const res = await t.login('alex', 'nope', '1.1.1.1');
    assert.equal(res.status, 401);
    assert.equal(t.cookieOf(res, 'ada_trusted'), null);
  } finally { t.stop(); }
});

test('20+ failures from several IPs lock untrusted logins, even with the right password', async () => {
  const t = await start();
  try {
    await lockAlex(t);
    const res = await t.login('alex', 'alex-pass-1', '7.7.7.7');
    assert.equal(res.status, 429);
    assert.match((await res.json()).error, /this account/);
  } finally { t.stop(); }
});

test('a valid trusted cookie logs in during the lock; its typos do not extend it; per-IP limit still applies', async () => {
  const t = await start();
  try {
    const first = await t.login('alex', 'alex-pass-1', '1.1.1.1');
    const cookie = t.cookieOf(first, 'ada_trusted');
    await lockAlex(t);
    assert.equal((await t.login('alex', 'alex-pass-1', '7.7.7.7')).status, 429);
    const ok = await t.login('alex', 'alex-pass-1', '7.7.7.7', cookie);
    assert.equal(ok.status, 200);
    assert.ok(t.cookieOf(ok, 'ada_session'));
    // trusted-device failures count per IP: 5 wrong then the IP is locked
    let last;
    for (let i = 0; i < 5; i++) last = await t.login('alex', 'wrong', '8.8.8.8', cookie);
    assert.equal(last.status, 401);
    const locked = await t.login('alex', 'alex-pass-1', '8.8.8.8', cookie);
    assert.equal(locked.status, 429);
    assert.match((await locked.json()).error, /^Too many failed attempts\. /);
  } finally { t.stop(); }
});

test("another user's trusted cookie does not help", async () => {
  const t = await start();
  try {
    const bob = await t.login('bob', 'bob-pass-12', '2.2.2.2');
    const bobCookie = t.cookieOf(bob, 'ada_trusted');
    await lockAlex(t);
    assert.equal((await t.login('alex', 'alex-pass-1', '7.7.7.7', bobCookie)).status, 429);
  } finally { t.stop(); }
});

test('expired, forged, or session-cookie-as-trusted cookies do not help', async () => {
  const t = await start();
  try {
    const good = auth.makeTrustedToken('alex', 0, t.secret);
    const old = auth.makeTrustedToken('alex', 0, t.secret, Date.now() - 91 * 86400 * 1000);
    const forged = good.split('.')[0] + '.' + 'A'.repeat(43);
    const sessionTok = auth.signToken({ u: 'alex', pv: 0, iat: Date.now(), exp: Date.now() + 1e6 }, t.secret);
    const wrongKey = auth.makeTrustedToken('alex', 0, 'b'.repeat(64));
    await lockAlex(t);
    for (const tok of [old, forged, sessionTok, wrongKey]) {
      const res = await t.login('alex', 'alex-pass-1', '7.7.7.7', 'ada_trusted=' + encodeURIComponent(tok));
      assert.equal(res.status, 429);
    }
    // sanity: the good one works
    assert.equal((await t.login('alex', 'alex-pass-1', '7.7.7.7', 'ada_trusted=' + encodeURIComponent(good))).status, 200);
  } finally { t.stop(); }
});

test('a password reset (pv bump) ends the trusted cookie', async () => {
  const t = await start();
  try {
    const bob = await t.login('bob', 'bob-pass-12', '2.2.2.2');
    const cookie = t.cookieOf(bob, 'ada_trusted');
    t.m.users.update('bob', { password: 'bob-new-pass-9' });
    for (let i = 0; i < 25; i++) await t.login('bob', 'wrong', `10.1.${Math.floor(i / 4)}.1`);
    assert.equal((await t.login('bob', 'bob-new-pass-9', '7.7.7.7', cookie)).status, 429);
  } finally { t.stop(); }
});

test('backoff: 1 min at the 20th failure, doubles per failure, caps at 15 min, forgets, resets on success', () => {
  const clock = { t: 1_000_000 };
  const lim = auth.createAccountLimiter(20, 60000, 15 * 60000, () => clock.t);
  const wait = () => { const w = lim.remainingLockMs('u:a'); clock.t += w; return w; };
  for (let i = 0; i < 19; i++) lim.recordFailure('u:a');
  assert.equal(lim.isLocked('u:a'), false);
  lim.recordFailure('u:a');
  assert.equal(lim.remainingLockMs('u:a'), 60000);
  const seen = [];
  seen.push(wait());
  for (let i = 0; i < 6; i++) { lim.recordFailure('u:a'); seen.push(wait()); }
  assert.deepEqual(seen, [60000, 120000, 240000, 480000, 900000, 900000, 900000]);
  lim.recordSuccess('u:a');
  assert.equal(lim.isLocked('u:a'), false);
  for (let i = 0; i < 19; i++) lim.recordFailure('u:a');
  lim.recordFailure('u:a');
  assert.equal(lim.remainingLockMs('u:a'), 60000);   // reset: back to the first step
  // quiet for long enough forgets the count
  clock.t += 3600000;
  lim.recordFailure('u:a');
  assert.equal(lim.isLocked('u:a'), false);
});

test('console unlock path still works: checker locks untrusted, wrong password counts, success clears', () => {
  const limiter = auth.createRateLimiter(50, 60000);
  const accountLimiter = auth.createAccountLimiter(3, 60000);
  const check = auth.createPasswordChecker({ limiter, accountLimiter, verify: (u, pw) => pw === 'right' });
  assert.equal(check('1.1.1.1', 'alex', 'right').ok, true);
  for (let i = 0; i < 3; i++) assert.equal(check('1.1.1.1', 'alex', 'bad').status, 401);
  assert.equal(check('1.1.1.1', 'alex', 'right').status, 429);                       // account locked
  assert.equal(check('1.1.1.1', 'alex', 'right', { trusted: true }).ok, true);        // trusted bypass
  assert.equal(check('1.1.1.1', 'alex', 'right').ok, true);                           // success cleared it
});
