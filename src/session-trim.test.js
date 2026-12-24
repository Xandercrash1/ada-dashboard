'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { trimSession } = require('./session-trim');

function mk(n) {
  return { id: 's1', messages: Array.from({ length: n }, (_, i) => ({ role: 'user', text: 'm' + i })) };
}

test('below or at the cap nothing changes', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trim-')), 'arch');
  const s = mk(5);
  assert.strictEqual(trimSession(s, dir, 5), 0);
  assert.strictEqual(s.messages.length, 5);
  assert.strictEqual(fs.existsSync(dir), false);
});

test('above the cap the newest stay and older ones are archived in order', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trim-')), 'arch');
  const s = mk(7);
  assert.strictEqual(trimSession(s, dir, 3), 4);
  assert.deepStrictEqual(s.messages.map(m => m.text), ['m4', 'm5', 'm6']);
  s.messages.push({ role: 'user', text: 'm7' }, { role: 'user', text: 'm8' });
  trimSession(s, dir, 3);
  const lines = fs.readFileSync(path.join(dir, 's1.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).text);
  assert.deepStrictEqual(lines, ['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
});

test('an unsafe session id is left alone', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trim-')), 'arch');
  const s = mk(5); s.id = '../x';
  assert.strictEqual(trimSession(s, dir, 2), 0);
  assert.strictEqual(s.messages.length, 5);
});
