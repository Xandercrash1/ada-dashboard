'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { normalizeTask } = require('./todo-validate');

const sched = (o) => normalizeTask({ type: 'scheduled', name: 'n', project: 'P', priority: 'Medium', dueDate: '2026-12-08', ...o }, null);
const recur = (o) => normalizeTask({ type: 'recurring', name: 'n', project: 'P', frequency: 'Daily', nextDue: '2026-12-08', ...o }, null);

test('name is capped at 200 and notes at 20000 when newly set', () => {
  assert.ok(sched({ name: 'x'.repeat(201) }).errors);
  assert.strictEqual(sched({ name: 'x'.repeat(200) }).task.name.length, 200);
  assert.ok(sched({ notes: 'x'.repeat(20001) }).errors);
  assert.strictEqual(sched({ notes: 'x'.repeat(20000) }).task.notes.length, 20000);
});

test('an existing long name or notes stays editable when unchanged', () => {
  const ex = { id: 'task-1', type: 'scheduled', name: 'x'.repeat(300), project: 'P', priority: 'Low', notes: 'y'.repeat(25000), dueDate: '2026-12-08' };
  assert.ok(normalizeTask({ priority: 'High' }, ex).task);
  assert.ok(normalizeTask({ name: ex.name, notes: ex.notes }, ex).task);
  assert.ok(normalizeTask({ name: 'x'.repeat(301) }, ex).errors);
});

test('priority must be High, Medium or Low', () => {
  for (const p of ['High', 'Medium', 'Low']) assert.strictEqual(sched({ priority: p }).task.priority, p);
  for (const p of ['urgent', 'high', 'Med']) assert.ok(sched({ priority: p }).errors, p);
  assert.strictEqual(sched({ priority: undefined }).task.priority, 'Low');
});

test('dueTime must be empty or like 3:30pm', () => {
  for (const t of ['3:30pm', '12:05am', '12:00pm', '1:00am', '11:59pm']) {
    assert.strictEqual(sched({ dueTime: t }).task.dueTime, t);
    assert.strictEqual(recur({ dueTime: t }).task.dueTime, t);
  }
  assert.strictEqual(sched({ dueTime: null }).task.dueTime, null);
  assert.strictEqual(sched({ dueTime: '' }).task.dueTime, '');
  for (const t of ['15:30', '3:30 pm', '13:00pm', '0:30am', '3:60pm', '3:30PM', 'noon']) {
    assert.ok(sched({ dueTime: t }).errors, t);
    assert.ok(recur({ dueTime: t }).errors, t);
  }
});

test('form time picker output passes', () => {
  // Same conversion as todoTimeInputToOpaque in public/index.html.
  const toOpaque = (hhmm) => { const [h, m] = hhmm.split(':'); const n = parseInt(h, 10); return `${n % 12 || 12}:${m}${n >= 12 ? 'pm' : 'am'}`; };
  for (const v of ['00:00', '00:05', '09:30', '12:00', '13:45', '23:59']) assert.ok(sched({ dueTime: toOpaque(v) }).task, v);
});

test('a task stored or sent with several computers in `device` can be edited', () => {
  const ex = { id: 'task-1', type: 'scheduled', name: 'n', project: 'P', priority: 'Low', dueDate: '2026-12-08', device: 'adaone,mac' };
  for (const patch of [{ notes: 'changed' }, { device: 'adaone,mac' }, { device: ['adaone', 'mac'] }]) {
    const r = normalizeTask(patch, ex);
    assert.ok(r.task, JSON.stringify(r.errors));
    assert.deepStrictEqual(r.task.devices, ['adaone', 'mac']);
    assert.strictEqual(r.task.device, null);
  }
  assert.ok(normalizeTask({ device: 'mac,toaster' }, ex).errors);
});

test('a task stored with priority null accepts a notes-only edit', () => {
  const ex = { id: 'task-2', type: 'scheduled', name: 'Deploy: x (tested)', project: 'AI Server', priority: null, notes: 'a', dueDate: '2026-12-24' };
  const r = normalizeTask({ notes: 'changed' }, ex);
  assert.ok(r.task, JSON.stringify(r.errors));
  assert.strictEqual(r.task.priority, 'Low');
});

test('stored legacy values do not block unrelated edits', () => {
  const ex = { id: 'task-1', type: 'scheduled', name: 'n', project: 'P', priority: 'high', notes: 'by 8pm', dueDate: '2026-12-08', dueTime: '8pm' };
  const r = normalizeTask({ notes: 'changed' }, ex);
  assert.ok(r.task, JSON.stringify(r.errors));
  assert.strictEqual(r.task.priority, 'high');
  assert.strictEqual(r.task.dueTime, '8pm');
  assert.ok(normalizeTask({ ...ex, name: 'renamed' }, ex).task, 'resending stored values is fine');
  assert.ok(normalizeTask({ priority: 'urgent' }, ex).errors);
  assert.ok(normalizeTask({ dueTime: '15:30' }, ex).errors);
});

test('then follow-up: valid values are kept and cleaned', () => {
  assert.strictEqual(sched({}).task.then, null);
  const r = sched({ then: { name: '  Install part ', dueInDays: '3', project: 'Home', notes: 'n' } });
  assert.deepStrictEqual(r.task.then, { name: 'Install part', project: 'Home', dueInDays: 3, notes: 'n' });
  assert.deepStrictEqual(sched({ then: { name: 'x', dueInDays: 0 } }).task.then, { name: 'x', dueInDays: 0 });
  assert.deepStrictEqual(sched({ then: { name: 'x', dueInDays: 365 } }).task.then, { name: 'x', dueInDays: 365 });
});

test('then follow-up: invalid values are refused', () => {
  assert.ok(sched({ then: {} }).errors);
  assert.ok(sched({ then: { name: '  ' } }).errors);
  assert.ok(sched({ then: { name: 'x'.repeat(201) } }).errors);
  assert.ok(sched({ then: { name: 'x'.repeat(200) } }).task);
  for (const d of [-1, 366, 1.5, 'soon']) assert.ok(sched({ then: { name: 'x', dueInDays: d } }).errors, String(d));
  assert.ok(sched({ then: 'Install part' }).errors);
});

test('then follow-up: null clears it on edit, and an unrelated edit keeps it', () => {
  const ex = { id: 'task-1', ...sched({ then: { name: 'Install part', dueInDays: 2 } }).task };
  assert.strictEqual(normalizeTask({ then: null }, ex).task.then, null);
  assert.deepStrictEqual(normalizeTask({ notes: 'x' }, ex).task.then, { name: 'Install part', dueInDays: 2 });
});

test('then follow-up: refused on recurring tasks', () => {
  assert.ok(recur({ then: { name: 'x' } }).errors);
  assert.strictEqual(recur({ then: null }).task.then, null);
});
