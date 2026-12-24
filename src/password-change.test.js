const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const auth = require('./auth');
const pc = require('./password-change');

async function start() {
  const limiter = auth.createRateLimiter(5, 60000);
  const accountLimiter = auth.createAccountLimiter(5, 60000);
  const checkPassword = auth.createPasswordChecker({ limiter, accountLimiter, verify: (u, pw) => pw === 'right-pass' });
  const updates = [];
  const userStore = { update: (n, o) => updates.push([n, o]) };
  const app = express();
  app.use(express.json());
  app.post('/api/me/password', pc.create({ checkPassword, getClientIp: () => '9.9.9.9', ownerName: () => 'alex', userStore }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const call = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/me/password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { call, updates, close: () => server.close() };
}

test('wrong current password 5 times gives 400, the 6th attempt is 429 even with the right password', async () => {
  const h = await start();
  for (let i = 0; i < 5; i++) assert.strictEqual((await h.call({ current: 'bad', next: 'newpass123' })).status, 400);
  assert.strictEqual((await h.call({ current: 'bad', next: 'newpass123' })).status, 429);
  assert.strictEqual((await h.call({ current: 'right-pass', next: 'newpass123' })).status, 429);
  assert.strictEqual(h.updates.length, 0);
  h.close();
});

test('the right current password changes the password', async () => {
  const h = await start();
  const r = await h.call({ current: 'right-pass', next: 'newpass123' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(h.updates, [['alex', { password: 'newpass123' }]]);
  h.close();
});
