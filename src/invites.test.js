'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const invites = require('./invites');

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'invites-'));
  let t = 1_000_000_000_000;
  const created = [];
  const users = {
    find: (n) => (n === 'bob' ? { username: 'bob' } : null),
    create: (u) => {
      if (created.some(c => c.username === u.username)) throw new Error('Username taken');
      created.push(u); return { username: u.username };
    },
    update: () => {},
  };
  const inv = invites.create({ dataDir, users, baseUrl: 'http://x', pageFile: '/nope', now: () => t });
  const routes = {};
  const app = {};
  for (const m of ['get', 'post', 'delete']) app[m] = (p, h) => { routes[m + ' ' + p] = h; };
  inv.mountPublic(app, { getClientIp: () => '1.1.1.1' });
  inv.mountAdmin(app, { isAdminReq: (req) => req.isAdmin !== false, ownerName: () => 'alex' });
  const call = (key, { params = {}, body = {}, query = {}, admin = true } = {}) => {
    const res = { code: 200, body: null, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    routes[key]({ params, body, query, isAdmin: admin }, res);
    return res;
  };
  return { dataDir, inv, call, created, advance: (ms) => { t += ms; } };
}
const tokenOf = (url) => url.split('/invite/')[1];

test('admin creates an invite link; bad role refused', () => {
  const s = setup();
  const bad = s.call('post /api/invites', { body: { role: 'admin' } });
  assert.strictEqual(bad.code, 400);
  const r = s.call('post /api/invites', { body: { role: 'guest' } });
  assert.strictEqual(r.code, 201);
  assert.match(r.body.url, /^http:\/\/x\/invite\/[A-Za-z0-9_-]{43}$/);
  const stored = fs.readFileSync(path.join(s.dataDir, 'invites.json'), 'utf8');
  assert.ok(!stored.includes(tokenOf(r.body.url)), 'only a hash is stored');
  assert.strictEqual(s.call('get /api/invites').body.length, 1);
});

test('invite can be accepted once, then is refused', () => {
  const s = setup();
  const token = tokenOf(s.call('post /api/invites', { body: { role: '303' } }).body.url);
  const ok = s.call('post /api/invite/:token', { params: { token }, body: { username: 'amy', password: 'pw-long-enough' } });
  assert.strictEqual(ok.code, 200);
  assert.strictEqual(ok.body.username, 'amy');
  assert.strictEqual(s.created[0].role, '303');
  const again = s.call('post /api/invite/:token', { params: { token }, body: { username: 'amy2', password: 'pw-long-enough' } });
  assert.strictEqual(again.code, 404);
  assert.strictEqual(s.created.length, 1);
});

test('failed signup leaves the invite usable', () => {
  const s = setup();
  const token = tokenOf(s.call('post /api/invites', { body: { role: 'guest' } }).body.url);
  s.created.push({ username: 'amy' });   // name already taken
  const dup = s.call('post /api/invite/:token', { params: { token }, body: { username: 'amy', password: 'pw' } });
  assert.strictEqual(dup.code, 400);
  const ok = s.call('post /api/invite/:token', { params: { token }, body: { username: 'amy3', password: 'pw' } });
  assert.strictEqual(ok.code, 200);
});

test('expired invite is refused', () => {
  const s = setup();
  const token = tokenOf(s.call('post /api/invites', { body: { role: 'guest' } }).body.url);
  s.advance(s.inv.TTL_MS + 1000);
  assert.strictEqual(s.call('get /api/invite/:token', { params: { token } }).code, 404);
  const r = s.call('post /api/invite/:token', { params: { token }, body: { username: 'amy', password: 'pw' } });
  assert.strictEqual(r.code, 404);
  assert.strictEqual(s.created.length, 0);
});

test('malformed token is refused', () => {
  const s = setup();
  assert.strictEqual(s.call('get /api/invite/:token', { params: { token: 'short' } }).code, 404);
});

test('revoked invite is refused', () => {
  const s = setup();
  const r = s.call('post /api/invites', { body: { role: 'guest' } }).body;
  assert.strictEqual(s.call('delete /api/invites/:id', { params: { id: r.id } }).code, 200);
  assert.strictEqual(s.call('get /api/invite/:token', { params: { token: tokenOf(r.url) } }).code, 404);
});

test('recent=1 lists used links without token or hash; non-admin refused; default list stays live-only', () => {
  const s = setup();
  const token = tokenOf(s.call('post /api/invites', { body: { role: '303' } }).body.url);
  s.call('post /api/invites', { body: { role: 'guest' } });
  s.call('post /api/invite/:token', { params: { token }, body: { username: 'sam', password: 'pw-long-enough' } });
  const recent = s.call('get /api/invites', { query: { recent: '1' } });
  assert.strictEqual(recent.code, 200);
  assert.strictEqual(recent.body.length, 1);
  assert.strictEqual(recent.body[0].usedBy, 'sam');
  assert.ok(recent.body[0].usedAt);
  const json = JSON.stringify(recent.body);
  assert.ok(!json.includes(token) && !json.includes('tokenHash'));
  assert.strictEqual(s.call('get /api/invites', { query: { recent: '1' }, admin: false }).code, 403);
  const open = s.call('get /api/invites').body;
  assert.strictEqual(open.length, 1);
  assert.strictEqual(open[0].usedAt, null);
  assert.strictEqual(open[0].revoked, false);
  s.advance(8 * 24 * 3600 * 1000);
  assert.strictEqual(s.call('get /api/invites', { query: { recent: '1' } }).body.length, 0);
});

test('reset link: unknown user 404, new link replaces the old one', () => {
  const s = setup();
  assert.strictEqual(s.call('post /api/users/:username/reset-link', { params: { username: 'zed' } }).code, 404);
  const a = s.call('post /api/users/:username/reset-link', { params: { username: 'bob' } }).body;
  const b = s.call('post /api/users/:username/reset-link', { params: { username: 'bob' } }).body;
  assert.strictEqual(s.call('get /api/invite/:token', { params: { token: tokenOf(a.url) } }).code, 404);
  assert.strictEqual(s.call('get /api/invite/:token', { params: { token: tokenOf(b.url) } }).code, 200);
});
