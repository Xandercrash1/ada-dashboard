const test = require('node:test');
const assert = require('node:assert');
const sharing = require('./sharing');

test('no user is not admin (fails closed)', () => {
  assert.strictEqual(sharing.isAdminUser(undefined), false);
  assert.strictEqual(sharing.isAdminUser(null), false);
  assert.strictEqual(sharing.isAdminUser({}), false);
  assert.strictEqual(sharing.isAdminUser({ username: 'x', role: 'pages' }), false);
});
test('the loopback system user and real admins still pass', () => {
  assert.strictEqual(sharing.isAdminUser({ username: 'system', role: 'admin' }), true);
  assert.strictEqual(sharing.isAdminUser({ username: 'alex', role: 'admin' }), true);
});
test('ownerNameOf: no user is nobody, system acts as alex', () => {
  assert.strictEqual(sharing.ownerNameOf(undefined), null);
  assert.strictEqual(sharing.ownerNameOf(null), null);
  assert.strictEqual(sharing.ownerNameOf({ username: 'system', role: 'admin', loopback: true }), 'alex');
  assert.strictEqual(sharing.ownerNameOf({ username: 'paige', role: 'pages' }), 'paige');
});
test('sharing checks refuse a missing user instead of treating it as admin', () => {
  const item = { owner: 'alex' };
  assert.strictEqual(sharing.canSee(undefined, item), false);
  assert.strictEqual(sharing.canShare(undefined, item), false);
});
test('server.js wires the helpers through sharing (no inline !req.user)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'server.js'), 'utf8');
  assert.match(src, /const isAdminReq = \(req\) => sharing\.isAdminUser\(req\.user\)/);
  assert.match(src, /const ownerName = \(req\) => sharing\.ownerNameOf\(req\.user\)/);
  assert.doesNotMatch(src, /isAdminReq = \(req\) => !req\.user/);
});
