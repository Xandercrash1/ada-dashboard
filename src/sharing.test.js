const test = require('node:test');
const assert = require('node:assert');
const sharing = require('./sharing');

test('change keeps non-person tags when the share list changes', () => {
  const item = { owner: 'alex', tags: ['bob', 'blocked', 'until 2026-12-30'] };
  const err = sharing.change({ username: 'alex', role: 'admin' }, item, ['carol'], ['bob', 'carol']);
  assert.strictEqual(err, null);
  assert.deepStrictEqual(item.sharedWith, ['carol']);
  assert.deepStrictEqual(item.tags, ['blocked', 'until 2026-12-30']);
});

test('a non-person tag does not share the task', () => {
  const item = { owner: 'alex', tags: ['blocked', 'until tomorrow'] };
  assert.deepStrictEqual(sharing.listOf(item), []);
  assert.strictEqual(sharing.canSee({ username: 'bob', role: '303' }, item), false);
});

test('a username tag still shares the task', () => {
  const item = { owner: 'alex', tags: ['bob'] };
  assert.strictEqual(sharing.canSee({ username: 'bob', role: '303' }, item), true);
});
