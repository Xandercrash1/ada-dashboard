'use strict';
// The 'Waits for' picker in the task form (fb-1798517038232): a dropdown of open tasks (waitsFor) plus a 'Days after'
// number (releaseBusinessDays), sent on create and edit, prefilled on edit, cleared by "No wait" / a blank number, and the
// server's waits-for.check error shown in the form. The form code is run in a vm against a small fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const validate = require('./todo-validate');
const waitsFor = require('./waits-for');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');

// ---- fake DOM -------------------------------------------------------------------------------------------------------
function makeEl(id) {
  const el = {
    id, value: '', checked: false, required: false, textContent: '', dataset: {}, children: [], focused: false,
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); }, contains(c) { return this.set.has(c); } },
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; },
    get firstChild() { return this.children[0] || null; },
    querySelectorAll() { return []; },
    focus() { el.focused = true; },
    reset() {},
  };
  return el;
}
function makeSelect(id) {
  // Like a real <select>: setting a value no option has leaves it empty.
  const el = makeEl(id);
  let v = '';
  Object.defineProperty(el, 'value', { get: () => v, set: (x) => { v = el.children.some(o => o.value === x) ? x : ''; } });
  return el;
}

function load({ tasks = [], fetchTasks = null, saveResult = { ok: true, status: 200, data: {} } } = {}) {
  const els = {};
  const getEl = (id) => els[id] || (els[id] = id === 'todo-waits-for' ? makeSelect(id) : makeEl(id));
  getEl('todo-waits-for').appendChild({ value: '', textContent: 'No wait' });
  const calls = [];
  const ctx = {
    console,
    document: { getElementById: getEl, createElement: () => ({ value: '', textContent: '', dataset: {} }) },
    window: { dispatchEvent() {} },
    CustomEvent: function CustomEvent() {},
    alert() {},
    todayISO: () => '2026-12-31',
    renderTodoPeoplePicker() {}, populateTodoMonthDayOptions() {}, todoSetMonthDay() {},
    todoParseFrequencyIntoPicker: () => ({ type: 'Daily' }), todoOpaqueTimeToInput: () => '', todoTimeInputToOpaque: () => null,
    todoBuildFrequencyString: () => 'Daily', DEVICE_LABELS: { mac: 'Mac', adaone: 'AdaOne', adatwo: 'AdaTwo' }, devicesLabel: () => '',
    canShareItem: () => true, todoPickedShares: () => [],
    loadTodoManage: async () => {}, loadTodoDaily: async () => {},
    todoApiFetch: async (url, opts) => {
      calls.push({ url, opts, body: opts && opts.body ? JSON.parse(opts.body) : null });
      if (!opts) return fetchTasks ? { ok: true, data: fetchTasks } : { ok: false };
      return saveResult;
    },
  };
  vm.createContext(ctx);
  const start = html.indexOf('    function updateTodoTypeVisibility()');
  const end = html.indexOf('    window.openEditTodoModal = openEditTodoModal;');
  assert.ok(start > 0 && end > start, 'form code found in index.html');
  const code = 'var todoAllTasks = __tasks; var todoEditingId = null; var todoView = null;\n' + html.slice(start, end) +
    '\nthis.api = { openAddTodoModal, openEditTodoModal, submitTodoTask, todoWaitsHint, setTasks: (t) => { todoAllTasks = t; } };';
  ctx.__tasks = tasks;
  vm.runInContext(code, ctx);
  const opts = () => getEl('todo-waits-for').children.map(o => [o.value, o.textContent]);
  const submit = async () => { await ctx.api.submitTodoTask({ preventDefault() {} }); return calls.filter(c => c.opts).pop(); };
  return { api: ctx.api, el: getEl, opts, submit, calls };
}
const flush = () => new Promise(r => setImmediate(r));

const A = { id: 'task-a', name: 'Book the venue', project: 'Party', type: 'backlog', releaseBusinessDays: 2 };
const B = { id: 'task-b', name: 'Send invites', project: 'Party', type: 'backlog', waitsFor: 'task-a', releaseBusinessDays: null };
const C = { id: 'task-c', name: '<img src=x onerror=alert(1)>', project: 'X', type: 'scheduled' };
const DONE = { id: 'task-d', name: 'Old thing', project: 'X', type: 'backlog', completed: true };

// ---- markup -----------------------------------------------------------------------------------------------------------
test('the form has the Waits for dropdown and the Days after number, inside the form', () => {
  const form = html.slice(html.indexOf('id="add-todo-form"'), html.indexOf('</form>', html.indexOf('id="add-todo-form"')));
  assert.match(form, /<select id="todo-waits-for"[^>]*>\s*<option value="">No wait<\/option>/);
  assert.match(form, /<input type="number" id="todo-release-days" min="0" max="60" step="1" inputmode="numeric"/);
  assert.ok(form.indexOf('id="todo-waits-for"') < form.indexOf('id="todo-form-error"'));
});

test('the picker builds options with option elements and textContent, never innerHTML', () => {
  const fn = html.slice(html.indexOf('function populateTodoWaitsFor'), html.indexOf('function prepareTodoWaitsPicker'));
  const hint = html.slice(html.indexOf('function todoWaitsHint'), html.indexOf('function openAddTodoModal'));
  assert.match(fn, /document\.createElement\('option'\)/);
  assert.doesNotMatch(fn + hint, /innerHTML/);
});

// ---- picker behaviour -----------------------------------------------------------------------------------------------
test('options: open tasks sorted by name, without the task itself or completed ones; names kept as plain text', () => {
  const f = load({ tasks: [B, A, C, DONE] });
  f.api.openEditTodoModal('task-b');
  assert.deepStrictEqual(f.opts(), [
    ['', 'No wait'],
    ['task-c', '<img src=x onerror=alert(1)> (X)'],
    ['task-a', 'Book the venue (Party)'],
  ]);
  f.api.openAddTodoModal();
  assert.deepStrictEqual(f.opts().map(o => o[0]), ['', 'task-c', 'task-a', 'task-b'], 'a new task may wait for any open task');
});

test('edit prefills the dropdown and the number; the hint names the target and its release days', () => {
  const f = load({ tasks: [A, B] });
  f.api.openEditTodoModal('task-b');
  assert.strictEqual(f.el('todo-waits-for').value, 'task-a');
  assert.strictEqual(f.el('todo-release-days').value, '');
  assert.match(f.el('todo-waits-hint').textContent, /until "Book the venue" is checked off, then due 2 weekdays later/);
  f.api.openEditTodoModal('task-a');
  assert.strictEqual(f.el('todo-waits-for').value, '');
  assert.strictEqual(f.el('todo-release-days').value, '2');
  assert.match(f.el('todo-waits-hint').textContent, /^Hidden from the day view until that task is checked off\.$/);
});

test('New task starts empty after editing a waiting task', () => {
  const f = load({ tasks: [A, B] });
  f.api.openEditTodoModal('task-b');
  f.api.openEditTodoModal('task-a');
  f.api.openAddTodoModal();
  assert.strictEqual(f.el('todo-waits-for').value, '');
  assert.strictEqual(f.el('todo-release-days').value, '');
});

test('a target not in the list is kept as its own option, so saving does not drop it', () => {
  const f = load({ tasks: [B] });
  f.api.openEditTodoModal('task-b');
  assert.strictEqual(f.el('todo-waits-for').value, 'task-a');
  assert.deepStrictEqual(f.opts().pop(), ['task-a', 'Another task (task-a)']);
});

test('lists not loaded (editing from Home): the picker fetches the tasks and keeps the current choice', async () => {
  const f = load({ tasks: [], fetchTasks: [A, B, C] });
  f.api.openEditTodoModal('task-b', B);
  assert.strictEqual(f.el('todo-waits-for').value, 'task-a');
  await flush();
  assert.deepStrictEqual(f.opts().map(o => o[0]), ['', 'task-c', 'task-a']);
  assert.strictEqual(f.el('todo-waits-for').value, 'task-a');
});

// ---- what gets sent -------------------------------------------------------------------------------------------------
test('create sends waitsFor and releaseBusinessDays', async () => {
  const f = load({ tasks: [A] });
  f.api.openAddTodoModal();
  f.el('todo-name').value = 'Send invites'; f.el('todo-project').value = 'Party'; f.el('todo-type').value = 'backlog';
  f.el('todo-waits-for').value = 'task-a';
  f.el('todo-release-days').value = '3';
  const c = await f.submit();
  assert.strictEqual(c.url, '/api/todo/tasks');
  assert.strictEqual(c.opts.method, 'POST');
  assert.strictEqual(c.body.waitsFor, 'task-a');
  assert.strictEqual(c.body.releaseBusinessDays, 3);
});

test('create with nothing picked sends nulls', async () => {
  const f = load({ tasks: [A] });
  f.api.openAddTodoModal();
  f.el('todo-type').value = 'backlog';
  const c = await f.submit();
  assert.strictEqual(c.body.waitsFor, null);
  assert.strictEqual(c.body.releaseBusinessDays, null);
});

test('edit sends the values; "No wait" and a blank number clear them (null)', async () => {
  const f = load({ tasks: [{ ...A }, { ...B, releaseBusinessDays: 4 }] });
  f.api.openEditTodoModal('task-b');
  let c = await f.submit();
  assert.strictEqual(c.opts.method, 'PATCH');
  assert.strictEqual(c.url, '/api/todo/tasks/task-b');
  assert.strictEqual(c.body.waitsFor, 'task-a');
  assert.strictEqual(c.body.releaseBusinessDays, 4);
  f.api.openEditTodoModal('task-b');
  f.el('todo-waits-for').value = '';
  f.el('todo-release-days').value = '';
  c = await f.submit();
  assert.ok('waitsFor' in c.body && c.body.waitsFor === null);
  assert.ok('releaseBusinessDays' in c.body && c.body.releaseBusinessDays === null);
});

test('editing a task copy without the fields sends them only when changed', async () => {
  const f = load({ tasks: [] });
  const copy = { id: 'task-z', name: 'Z', project: 'X', type: 'backlog' };
  f.api.openEditTodoModal('task-z', copy);
  let c = await f.submit();
  assert.ok(!('waitsFor' in c.body) && !('releaseBusinessDays' in c.body), 'unknown values are left alone');
  f.api.openEditTodoModal('task-z', copy);
  f.el('todo-release-days').value = '1';
  c = await f.submit();
  assert.strictEqual(c.body.releaseBusinessDays, 1);
});

test("the server's waits-for error shows in the form and focuses the field", async () => {
  const err = 'waitsFor: no task with id "task-nope"';
  const f = load({ tasks: [A, B], saveResult: { ok: false, status: 400, data: { error: err } } });
  f.api.openEditTodoModal('task-b');
  await f.submit();
  assert.strictEqual(f.el('todo-form-error').textContent, err);
  assert.ok(!f.el('todo-form-error').classList.contains('hidden'));
  assert.ok(f.el('todo-waits-for').focused);
  const g = load({ tasks: [A], saveResult: { ok: false, status: 400, data: { error: 'releaseBusinessDays must be a whole number from 0 to 60 (or empty)' } } });
  g.api.openAddTodoModal();
  await g.submit();
  assert.ok(g.el('todo-release-days').focused);
});

// ---- server side: create and edit with waitsFor + releaseBusinessDays, including clearing ---------------------------
test('server routes check waitsFor and merge the normalized task (so null clears)', () => {
  assert.match(server, /app\.post\('\/api\/todo\/tasks'[\s\S]{0,600}require\('\.\/waits-for'\)\.check\(todoStore\.readTasks\(\), null, task\.waitsFor\)/);
  assert.match(server, /const waitsErr = require\('\.\/waits-for'\)\.check\(tasks, tasks\[idx\]\.id, task\.waitsFor\);/);
  assert.match(server, /const next = \{ \.\.\.tasks\[idx\], \.\.\.task,/);
});

test('create: waitsFor and releaseBusinessDays are stored; a bad id is refused by waits-for.check', () => {
  const { task, errors } = validate.normalizeTask({ type: 'backlog', name: 'Send invites', project: 'Party', waitsFor: 'task-a', releaseBusinessDays: 3 }, null);
  assert.strictEqual(errors, undefined);
  assert.strictEqual(task.waitsFor, 'task-a');
  assert.strictEqual(task.releaseBusinessDays, 3);
  assert.strictEqual(waitsFor.check([A], null, task.waitsFor), null);
  assert.match(waitsFor.check([A], null, 'task-nope'), /no task with id "task-nope"/);
});

test('edit: values are changed, kept when not sent, and cleared by null (as the PATCH route merges them)', () => {
  const stored = { ...B, releaseBusinessDays: 2, dueDate: null, added: '2026-12-01' };
  const patch = (body) => { const { task, errors } = validate.normalizeTask(body, stored); assert.strictEqual(errors, undefined); return { ...stored, ...task }; };
  let next = patch({ waitsFor: 'task-c', releaseBusinessDays: '5' });
  assert.strictEqual(next.waitsFor, 'task-c');
  assert.strictEqual(next.releaseBusinessDays, 5);
  next = patch({ name: 'Send invites now' });
  assert.strictEqual(next.waitsFor, 'task-a', 'not sent: kept');
  assert.strictEqual(next.releaseBusinessDays, 2);
  next = patch({ waitsFor: null, releaseBusinessDays: null });
  assert.strictEqual(next.waitsFor, null);
  assert.strictEqual(next.releaseBusinessDays, null);
});

test('edit: bad values are refused with messages the form shows', () => {
  const r = validate.normalizeTask({ waitsFor: 'task-b', releaseBusinessDays: 61 }, B);
  assert.ok(r.errors.some(e => /cannot wait for itself/.test(e)));
  assert.ok(r.errors.some(e => /releaseBusinessDays must be a whole number/.test(e)));
  assert.match(waitsFor.check([A, { ...B, waitsFor: null }, { id: 'task-x', waitsFor: 'task-b' }], 'task-b', 'task-x'), /loop/);
});
