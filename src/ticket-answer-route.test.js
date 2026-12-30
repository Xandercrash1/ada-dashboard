'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeAnswerHandler } = require('./ticket-answer');

function fakeRes() {
  return { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
}
function setup({ admin = true, items } = {}) {
  const calls = { answer: [], sync: 0 };
  const tickets = {
    read: () => items || [{ id: 'fb-1', choices: ['A', 'B'] }],
    answer: (id, a) => { calls.answer.push([id, a]); return { item: { id, answer: a } }; },
  };
  const h = makeAnswerHandler({ tickets, isAdmin: () => admin, sync: () => { calls.sync++; } });
  return { h, calls };
}

test('non-admin gets 403 and nothing is saved', () => {
  const { h, calls } = setup({ admin: false });
  const res = fakeRes();
  h({ params: { id: 'fb-1' }, body: { choice: 'A' } }, res);
  assert.strictEqual(res.code, 403);
  assert.strictEqual(calls.answer.length, 0);
});

test('unknown id gives 404', () => {
  const { h } = setup();
  const res = fakeRes();
  h({ params: { id: 'nope' }, body: { choice: 'A' } }, res);
  assert.strictEqual(res.code, 404);
});

test('bad input gives 400', () => {
  const { h, calls } = setup();
  const r1 = fakeRes(); h({ params: { id: 'fb-1' }, body: {} }, r1);
  const r2 = fakeRes(); h({ params: { id: 'fb-1' }, body: { choice: 'Z' } }, r2);
  assert.strictEqual(r1.code, 400);
  assert.strictEqual(r2.code, 400);
  assert.strictEqual(calls.answer.length, 0);
});

test('a valid answer is saved, tasks are synced, and the item is returned', () => {
  const { h, calls } = setup();
  const res = fakeRes();
  h({ params: { id: 'fb-1' }, body: { choice: 'B', text: '  go  ' } }, res);
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(calls.answer, [['fb-1', { text: 'go', choice: 'B' }]]);
  assert.strictEqual(calls.sync, 1);
  assert.strictEqual(res.body.id, 'fb-1');
});

test('a store error becomes 400', () => {
  const tickets = { read: () => [{ id: 'fb-1' }], answer: () => ({ error: 'closed' }) };
  const h = makeAnswerHandler({ tickets, isAdmin: () => true, sync: () => {} });
  const res = fakeRes();
  h({ params: { id: 'fb-1' }, body: { text: 'hi' } }, res);
  assert.strictEqual(res.code, 400);
});
