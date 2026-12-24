const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const express = require('express');
const auth = require('./auth');
const sharing = require('./sharing');
const invitesMod = require('./invites');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sysuser-')); }
const creds = { salt: 'aa', passwordHash: 'bb', createdAt: null };

test('users.create refuses reserved usernames, but the seeded alex still exists', () => {
  const d = tmp();
  const users = auth.createUserStore(path.join(d, 'users.json'), creds);
  for (const n of ['system', 'alex', 'admin', 'root', 'SYSTEM']) {
    assert.throws(() => users.create({ username: n, password: 'longenough1', role: 'guest' }), /reserved|taken/, n);
  }
  assert.ok(users.find('alex'));
  assert.ok(users.create({ username: 'paige', password: 'longenough1', role: '303' }));
});

test('redeeming an invite as "system" returns 400 and leaves the invite usable', () => {
  const d = tmp();
  const users = auth.createUserStore(path.join(d, 'users.json'), creds);
  const inv = invitesMod.create({ dataDir: d, users, baseUrl: 'http://x', pageFile: __filename });
  const routes = {};
  const app = {}; ['get', 'post'].forEach((m) => { app[m] = (u, f) => { routes[`${m} ${u}`] = f; }; });
  inv.mountPublic(app, { getClientIp: () => '1.2.3.4' });
  let admin = true;
  inv.mountAdmin({ ...app, delete() {}, patch() {}, put() {} }, { isAdminReq: () => admin, ownerName: () => 'alex' });
  const made = (() => { let out; routes['post /api/invites'] && routes['post /api/invites']({ body: { role: 'guest' }, user: { username: 'alex', role: 'admin' } }, { status() { return this; }, json(b) { out = b; } }); return out; })();
  assert.ok(made && made.url, 'invite made');
  const token = made.url.split('/').pop();
  const call = (username) => { let o; routes['post /api/invite/:token']({ params: { token }, body: { username, password: 'longenough1' } }, { status(c) { this.code = c; return this; }, json(b) { o = { code: this.code || 200, body: b }; } }); return o; };
  assert.strictEqual(call('system').code, 400);
  assert.strictEqual(users.find('system'), null);
  assert.strictEqual(call('paige').code, 200);
});

test('a cookie user named "system" is not treated as alex; the loopback flag is', () => {
  assert.strictEqual(sharing.ownerNameOf({ username: 'system', role: 'guest' }), 'system');
  assert.strictEqual(sharing.ownerNameOf({ username: 'system', role: 'admin', loopback: true }), 'alex');
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(src, /isAlexReq = \(req\) => !!req\.user && \(req\.user\.loopback === true \|\| req\.user\.username === 'alex'\)/);
  assert.match(src, /isAlexAdminReq = \(req\) => isAdminReq\(req\) && !!req\.user && \(req\.user\.loopback === true/);
  assert.doesNotMatch(src, /username === 'system'\)/);
});

test('requireAuth sets loopback:true on the loopback branch only', async () => {
  const d = tmp();
  const app = express();
  app.set('trust proxy', 'loopback');
  fs.writeFileSync(path.join(d, 'login.html'), 'x');
  // Own credentials file: the real one (/home/ubuntu/.ada-dashboard-auth.json) isn't readable in the builder sandbox.
  const credFile = path.join(d, 'creds.json'); const salt = require('crypto').randomBytes(16);
  fs.writeFileSync(credFile, JSON.stringify({ salt: salt.toString('hex'), passwordHash: auth.hashPassword('pw', salt).toString('hex'), sessionSecret: require('crypto').randomBytes(32).toString('hex') }));
  const { requireAuth } = auth.mountAuth(app, { credentialsFile: credFile, usersFile: path.join(d, 'users.json'), loginHtmlFile: path.join(d, 'login.html'), behindProxy: true });
  app.use(requireAuth);
  app.get('/who', (req, res) => res.json(req.user));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const body = await new Promise((res, rej) => http.get({ host: '127.0.0.1', port: srv.address().port, path: '/who' }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(JSON.parse(b))); }).on('error', rej));
    assert.deepStrictEqual(body, { username: 'system', role: 'admin', loopback: true });
  } finally { srv.close(); }
});
