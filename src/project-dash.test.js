'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDash, DashError } = require('./project-dash');

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pdash-'));

function setup() {
  const root = tmpRoot();
  const d = createDash(root);
  d.init('demo', 'test');
  return { d, file: path.join(root, 'demo.json') };
}
const status = (fn) => { try { fn(); } catch (e) { return e instanceof DashError ? e.status : 'other'; } return null; };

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

test('read flags a backup-copy load and an update heals it', () => {
  const root = tmpRoot();
  const d = createDash(root);
  d.init('demo', 'test');
  d.log('demo', 'test', 'second write');
  const f = path.join(root, 'demo.json');
  fs.writeFileSync(f, '{"version": 2, "main": {');
  assert.strictEqual(d.read('demo')._recovered, true);
  d.log('demo', 'test', 'third write');
  assert.strictEqual(d.read('demo')._recovered, undefined);
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8'))._recovered, undefined);
});

test('pending lists unanswered queries across projects, oldest first, capped', () => {
  const root = tmpRoot();
  const d = createDash(root);
  d.init('aaa', 'test');
  d.init('bbb', 'test');
  const q1 = d.ask('aaa', { q: 'first?' });
  d.ask('bbb', { q: 'second?' });
  const q3 = d.ask('aaa', { q: 'third?' });
  d.answer('aaa', q1.id, 'yes');
  // make ordering deterministic: backdate bbb's question
  const f = path.join(root, 'bbb.json');
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  s.queries[0].createdAt = '2020-01-01T00:00:00.000Z';
  fs.writeFileSync(f, JSON.stringify(s));
  const p = d.pending();
  assert.strictEqual(p.total, 2);
  assert.deepStrictEqual(p.items.map((x) => x.slug), ['bbb', 'aaa']);
  assert.strictEqual(p.items[1].id, q3.id);
  assert.ok(p.items[0].ageMs > p.items[1].ageMs);
  const capped = d.pending(1);
  assert.strictEqual(capped.total, 2);
  assert.strictEqual(capped.items.length, 1);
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

test('oversized detail/context/session/tags are rejected with 400', () => {
  const { d } = setup();
  const big = 'x'.repeat(5000);
  assert.strictEqual(status(() => d.ask('demo', { q: 'hi', context: big })), 400);
  assert.strictEqual(status(() => d.addTodo('demo', { t: 'a', detail: big })), 400);
  assert.strictEqual(status(() => d.status('demo', { task: 'a', detail: big })), 400);
  assert.strictEqual(status(() => d.status('demo', { task: 'a', session: big })), 400);
  assert.strictEqual(status(() => d.addTask('demo', { t: 'a', tags: Array(11).fill('t') })), 400);
  assert.strictEqual(status(() => d.addTask('demo', { t: 'a', tags: [big] })), 400);
});

test('normal inputs behave as before', () => {
  const { d } = setup();
  assert.strictEqual(d.ask('demo', { q: 'hi' }).context, '');
  assert.strictEqual(d.addTodo('demo', { t: 'a', detail: ' ok ' }).detail, 'ok');
  assert.strictEqual(d.addTask('demo', { t: 'a', who: 'alex', tags: ['x', 'y'] }).who, 'alex');
  assert.strictEqual(d.addTask('demo', { t: 'a' }).who, 'ada');
});

test('a working status older than 6 hours reads as stale, a fresh one does not', () => {
  const { d, file } = setup();
  d.status('demo', { task: 'Doing a thing' });
  assert.ok(!d.read('demo').claude.stale);
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  s.claude.since = new Date(Date.now() - 7 * 3600 * 1000).toISOString();
  fs.writeFileSync(file, JSON.stringify(s));
  const r = d.read('demo');
  assert.strictEqual(r.claude.stale, true);
  assert.strictEqual(r.claude.active, true);
  assert.ok(!JSON.parse(fs.readFileSync(file, 'utf8')).claude.stale);
});

test('a huge setMain payload is rejected with 413 and the file is unchanged', () => {
  const { d, file } = setup();
  const before = fs.readFileSync(file, 'utf8');
  assert.strictEqual(status(() => d.setMain('demo', 'summary', 'x'.repeat(2 * 1024 * 1024), 'test')), 413);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
});
