'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { check } = require('./waits-for');

const T = (id, waitsFor) => ({ id, waitsFor: waitsFor || null });

test('empty waitsFor is accepted', () => {
  assert.strictEqual(check([T('task-a')], 'task-a', null), null);
  assert.strictEqual(check([T('task-a')], null, ''), null);
});

test('unknown id is rejected', () => {
  assert.match(check([T('task-a')], 'task-a', 'task-zzz'), /no task/);
  assert.match(check([], null, 'task-zzz'), /no task/);
});

test('A->B->A is rejected', () => {
  const tasks = [T('task-a'), T('task-b', 'task-a')];
  assert.match(check(tasks, 'task-a', 'task-b'), /loop/);
});

test('a longer loop is rejected', () => {
  const tasks = [T('task-a'), T('task-b', 'task-c'), T('task-c', 'task-d'), T('task-d', 'task-a')];
  assert.match(check(tasks, 'task-a', 'task-b'), /loop/);
});

test('a valid chain is accepted, and an existing loop elsewhere does not hang', () => {
  const tasks = [T('task-a'), T('task-b', 'task-c'), T('task-c'), T('task-x', 'task-y'), T('task-y', 'task-x')];
  assert.strictEqual(check(tasks, 'task-a', 'task-b'), null);
  assert.strictEqual(check(tasks, 'task-a', 'task-x'), null);
});
