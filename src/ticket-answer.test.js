// Tests for ticket-answer.js and the question handling in ticket-tasks.js. Run: node --test src/ticket-answer.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engine = require('./todo-engine');
const A = require('./task-automation');
const T = require('./ticket-store');
const TT = require('./ticket-tasks');
const { validateAnswer } = require('./ticket-answer');

test('validateAnswer: choice must be listed, text trimmed and capped, one of the two required', () => {
  const tk = { choices: ['A', 'B'] };
  assert.deepStrictEqual(validateAnswer(tk, { choice: 'A' }), { text: '', choice: 'A' });
  assert.deepStrictEqual(validateAnswer(tk, { text: '  hi  ' }), { text: 'hi', choice: '' });
  assert.deepStrictEqual(validateAnswer(tk, { text: 'x', choice: 'B' }), { text: 'x', choice: 'B' });
  assert.ok(validateAnswer(tk, { choice: 'C' }).error);
  assert.ok(validateAnswer({}, { choice: 'A' }).error);
  assert.ok(validateAnswer(tk, {}).error);
  assert.ok(validateAnswer(tk, { text: '   ' }).error);
  assert.ok(validateAnswer(tk, null).error);
  assert.strictEqual(validateAnswer(tk, { text: 'y'.repeat(5000) }).text.length, 1000);
});

function world() {
  A.rules.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tans-'));
  const f = (n) => path.join(dir, n);
  const rd = (n) => { try { return JSON.parse(fs.readFileSync(f(n), 'utf8')); } catch (e) { return []; } };
  const wr = (n, v) => fs.writeFileSync(f(n), JSON.stringify(v));
  const store = { DATA_DIR: dir, withLock: (fn) => fn(), readTasks: () => rd('todo_tasks.json'), writeTasks: (t) => wr('todo_tasks.json', t), readCompleted: () => rd('todo_completed.json'), writeCompleted: (c) => wr('todo_completed.json', c) };
  const tickets = T.open(dir);
  A.register('ticket-task', { onComplete: TT.rule(tickets) });
  const automation = A.create({ store, engine, dataDir: dir });
  const sync = TT.create({ tickets, store, automation, upsertAutoTask: A.upsertAutoTask, engine }).sync;
  const taskFor = (id) => store.readTasks().find((t) => t.autoKind === 'ticket' && t.autoKey === id);
  return { store, tickets, automation, sync, taskFor };
}

test('task notes start with the question and numbered choices', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'improvement', title: 'Pick colours', body: 'Details here', needsAlex: true, question: 'Which colours?', choices: ['Red', 'Blue'] });
  w.sync();
  const notes = w.taskFor(item.id).notes;
  assert.ok(notes.startsWith('Question: Which colours?\n1. Red\n2. Blue\n'));
  assert.match(notes, /Answer it from this task/);
  assert.match(notes, /Details here/);
});

test('answering closes the task but not the ticket', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'improvement', title: 'Pick', needsAlex: true, question: 'Which?', choices: ['Red', 'Blue'] });
  w.sync();
  assert.ok(w.taskFor(item.id));
  const r = w.tickets.answer(item.id, { choice: 'Blue' });
  assert.ok(!r.error);
  assert.strictEqual(w.sync().closedTasks, 1);
  assert.strictEqual(w.taskFor(item.id), undefined);
  const tk = w.tickets.read().find((t) => t.id === item.id);
  assert.notStrictEqual(tk.status, 'done');
  assert.strictEqual(tk.answer.choice, 'Blue');
  assert.match(tk.notes, /Alex answered: Blue/);
  assert.doesNotMatch(tk.notes, /checked off its task/);
});

test('checking off the task of a plain ticket still closes it', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'bug', title: 'Plain', needsAlex: true });
  w.sync();
  const task = w.taskFor(item.id);
  assert.match(task.notes, /Checking this off closes the ticket\./);
  assert.doesNotMatch(task.notes, /Question:/);
  w.automation.completeLocked(w.store.readTasks(), task, { source: 'user' });
  const tk = w.tickets.read().find((t) => t.id === item.id);
  assert.strictEqual(tk.status, 'done');
  assert.match(tk.notes, /checked off its task/);
});
