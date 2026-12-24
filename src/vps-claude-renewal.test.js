// Run: node --test src/vps-claude-renewal.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engine = require('./todo-engine');
const A = require('./task-automation');
const R = require('./vps-claude-renewal');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renew-test-'));
  const f = (n) => path.join(dir, n);
  const rd = (n) => { try { return JSON.parse(fs.readFileSync(f(n), 'utf8')); } catch (e) { return []; } };
  const wr = (n, v) => fs.writeFileSync(f(n), JSON.stringify(v));
  const store = { DATA_DIR: dir, readTasks: () => rd('todo_tasks.json'), writeTasks: (t) => wr('todo_tasks.json', t), readCompleted: () => rd('todo_completed.json'), writeCompleted: (c) => wr('todo_completed.json', c) };
  const auto = A.create({ store, engine, dataDir: dir, clock: () => new Date('2027-01-12T15:00:00Z') });
  A.rules.clear(); A.register('vps-claude-renewal', { onComplete: R.rule });
  return { store, auto };
}
const NOTES = 'CRITICAL (Alex): raise first. It needs Alex at a computer. On finishing: add the next one of these, due 5 days before the new expiry, with the same name pattern, devices any, High, and these notes.';
const current = (extra = {}) => ({ id: 'cur', type: 'scheduled', name: 'CRITICAL: renew the VPS Claude sign-in (ends 2027-01-19 20:32 UTC)', project: 'AI Server', priority: 'High', devices: ['adaone', 'mac'], notes: NOTES, dueDate: '2027-01-14', ...extra });
const nexts = (s) => s.store.readTasks().filter((t) => t.autoKind === 'vps-claude-renewal');

test('completing a name-matched task creates exactly one next task, due completion + 23 days', () => {
  const s = setup();
  s.store.writeTasks([current()]);
  s.auto.completeLocked(s.store.readTasks(), s.store.readTasks()[0]);
  const n = nexts(s);
  assert.strictEqual(n.length, 1);
  assert.strictEqual(n[0].dueDate, '2027-02-04');
  assert.strictEqual(n[0].name, 'CRITICAL: renew the VPS Claude sign-in (ends about 2027-02-09)');
  assert.strictEqual(n[0].project, 'AI Server'); assert.strictEqual(n[0].priority, 'High'); assert.deepStrictEqual(n[0].devices, ['any']);
  assert.ok(!/add the next one/i.test(n[0].notes)); assert.ok(/Do NOT add one by hand/.test(n[0].notes)); assert.ok(/loginExpiresAt/.test(n[0].notes));
  assert.ok(/It needs Alex at a computer/.test(n[0].notes));
});

test('completing the next one (autoKind) chains again with one estimate line, and a second completion never duplicates', () => {
  const s = setup();
  s.store.writeTasks([current({ autoKind: 'vps-claude-renewal', name: 'Anything' })]);
  s.auto.completeLocked(s.store.readTasks(), s.store.readTasks()[0]);
  const first = nexts(s); assert.strictEqual(first.length, 1);
  // a hand-made twin completed again: the open autoKind task is updated in place, not duplicated
  s.store.writeTasks(s.store.readTasks().concat(current({ id: 'cur2' })));
  s.auto.completeLocked(s.store.readTasks(), s.store.readTasks().find((t) => t.id === 'cur2'));
  const again = nexts(s); assert.strictEqual(again.length, 1); assert.strictEqual(again[0].id, first[0].id);
  assert.strictEqual((again[0].notes.match(/^Estimate:/gm) || []).length, 1);
  assert.strictEqual((again[0].notes.match(/On finishing:/g) || []).length, 1);
  // re-running the same job key does nothing
  assert.deepStrictEqual(s.auto.enqueue([{ key: 'vps-claude-renewal:cur2', rule: 'vps-claude-renewal', task: current({ id: 'cur2' }), depth: 0 }]), []);
});

test('an unrelated task does not fire the rule', () => {
  const s = setup();
  s.store.writeTasks([{ id: 'x', type: 'scheduled', name: 'Renew the car registration', project: 'Chores', dueDate: '2027-01-12' }]);
  s.auto.completeLocked(s.store.readTasks(), s.store.readTasks()[0]);
  assert.deepStrictEqual(s.store.readTasks(), []);
  assert.strictEqual(R.matches(undefined), false);
});
