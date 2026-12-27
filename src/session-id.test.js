'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { newSessionId } = require('./session-id');

test('two ids in the same millisecond differ', () => {
  const realNow = Date.now;
  Date.now = () => 1700000000000;
  try {
    const a = newSessionId([]);
    const b = newSessionId([{ id: a }]);
    assert.notStrictEqual(a, b);
    assert.match(a, /^session-1700000000000-[0-9a-f]{6}$/);
  } finally { Date.now = realNow; }
});

test('an id already in use is regenerated', () => {
  const realNow = Date.now;
  Date.now = () => 1700000000000;
  try {
    const ids = new Set();
    for (let i = 0; i < 200; i++) {
      const id = newSessionId(ids);
      assert.ok(!ids.has(id));
      ids.add(id);
    }
  } finally { Date.now = realNow; }
});
