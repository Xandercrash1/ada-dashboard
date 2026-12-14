'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDash } = require('./project-dash');

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pdash-'));

test('corrupt main file falls back to .bak and next update repairs it', () => {
  const root = tmpRoot();
  const d = createDash(root);
  d.init('demo', 'test');
  d.log('demo', 'test', 'second write');
  const f = path.join(root, 'demo.json');
  const before = JSON.parse(fs.readFileSync(`${f}.bak`, 'utf8'));
  fs.writeFileSync(f, '{"version": 2, "main": {');
  const s = d.read('demo');
  assert.strictEqual(s.version, before.version);
  d.log('demo', 'test', 'third write');
  const fixed = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.strictEqual(fixed.version, before.version + 1);
});

test('corrupt file with no backup gives a clear error naming the project', () => {
  const root = tmpRoot();
  const d = createDash(root);
  fs.writeFileSync(path.join(root, 'demo.json'), 'not json');
  assert.throws(() => d.read('demo'), (e) => e.status === 500 && /"demo"/.test(e.message));
});

test('old tmp files are removed on startup', () => {
  const root = tmpRoot();
  const old = path.join(root, 'demo.json.1.2.tmp');
  const fresh = path.join(root, 'demo.json.3.4.tmp');
  fs.writeFileSync(old, 'x'); fs.writeFileSync(fresh, 'x');
  const past = new Date(Date.now() - 2 * 3600000);
  fs.utimesSync(old, past, past);
  createDash(root);
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(fresh));
});
