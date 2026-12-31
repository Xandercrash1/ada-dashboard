// The Undo toast and the Recently completed list (fb-1797884397511): public/components/TaskUndo.js, run in a tiny fake DOM
// (jsdom is not installed), plus the wiring in HomeView.js, TodoWidget.js and index.html.
// Run: node --test src/task-undo-ui.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'public', p), 'utf8');
const SRC = read('components/TaskUndo.js');

class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.textContent = ''; this.className = ''; this.parent = null; this.open = false; this.disabled = false; }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } }
  appendChild(k) { this.append(k); return k; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  replaceChildren() { this.children = []; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(ev, fn) { this.listeners[ev] = fn; }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelector(sel) { return sel === 'details[open]' ? this.all().find((c) => c.tagName === 'DETAILS' && c.open) || null : null; }
  text() { return [this.textContent, ...this.children.map((c) => c.text())].join(' '); }
  buttons() { return this.all().filter((c) => c.tagName === 'BUTTON'); }
}

function load({ fetchAnswer = { ok: true, body: { task: {}, reversed: [], notReversed: [], notes: [] } }, completed = [], confirm = true } = {}) {
  const body = new El('body'), head = new El('head'), posts = [], asked = [], toasts = [], timers = [];
  const document = { body, head, createElement: (t) => new El(t), getElementById: (id) => head.all().find((c) => c.id === id) || null };
  const fetch = async (url, opts) => {
    if (url === '/api/todo/completed') return { ok: true, json: async () => completed };
    posts.push({ url, body: JSON.parse(opts.body) });
    return { ok: fetchAnswer.ok, json: async () => fetchAnswer.body };
  };
  const window = { adaConfirm: async (o) => { asked.push(o); return confirm; }, showAppToast: (t, l) => toasts.push([t, l]) };
  vm.runInNewContext(SRC, { window, document, fetch, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {}, Date, Promise, JSON, String, Array, encodeURIComponent });
  const toast = () => body.children.find((c) => c.className === 'undo-toast');
  return { window, body, posts, asked, toasts, timers, toast };
}

test('one-time tick: Undo posts the entry id to /reopen, refreshes, and says what stayed done', async () => {
  const w = load({ fetchAnswer: { ok: true, body: { reversed: [], notReversed: ['money-payback'], notes: ['The payback stays logged.'] } } });
  let refreshed = 0;
  w.window.showUndoToast({ id: 'task-ez', result: { success: true, completedEntry: { id: 'completed-1', taskId: 'task-ez', name: 'EZ Pass call' } }, onUndone: () => { refreshed++; } });
  const t = w.toast();
  assert.ok(t, 'toast shown'); assert.match(t.text(), /Checked off: EZ Pass call/);
  assert.strictEqual(w.timers[0].ms, 10000, '10 seconds');
  await t.buttons()[0].listeners.click();
  assert.deepStrictEqual(w.posts, [{ url: '/api/todo/tasks/task-ez/reopen', body: { entryId: 'completed-1' } }]);
  assert.strictEqual(refreshed, 1);
  assert.match(t.text(), /EZ Pass call is back on your list/); assert.match(t.text(), /The payback stays logged/);
});

test('repeating tick: Undo posts no entry id', async () => {
  const w = load();
  w.window.showUndoToast({ id: 'r1', result: { id: 'r1', type: 'recurring', name: 'Feed cats', nextDue: '2026-12-22' } });
  await w.toast().buttons()[0].listeners.click();
  assert.deepStrictEqual(w.posts[0].body, {});
});

test('no Undo for a Deploy task, a page-cleanup task, an automatic completion or an unknown response', () => {
  for (const result of [{ completedEntry: { id: 'c', autoKind: 'deploy' } }, { completedEntry: { id: 'c', autoKind: 'page-cleanup' } },
    { completedEntry: { id: 'c', source: 'automation:ticket-task' } }, { success: true }, null]) {
    const w = load();
    w.window.showUndoToast({ id: 'x', result });
    assert.strictEqual(w.toast(), undefined, JSON.stringify(result));
  }
});

test('a refused undo shows the server\'s reason and no second Undo button', async () => {
  const w = load({ fetchAnswer: { ok: false, body: { error: 'Its ticket was closed or answered separately, so the task would only close again.' } } });
  w.window.showUndoToast({ id: 'k', result: { completedEntry: { id: 'c1', name: 'Ticket: x' } } });
  await w.toast().buttons()[0].listeners.click();
  assert.match(w.toast().text(), /Couldn’t undo/); assert.match(w.toast().text(), /ticket was closed/);
  assert.strictEqual(w.toast().buttons().length, 0);
});

test('Recently completed: last 3 days only, Reopen only where canUndo, asks first, names stay text', async () => {
  const now = Date.now();
  const completed = [
    { id: 'c1', taskId: 't1', name: '<b>EZ</b> Pass call', completedAt: new Date(now - 3600e3).toISOString(), canUndo: true },
    { id: 'c2', taskId: 't2', name: 'Deploy: X', completedAt: new Date(now - 7200e3).toISOString(), canUndo: false, undoBlocked: 'Ticking a Deploy task started a deploy, so it can’t be undone.' },
    { id: 'c3', taskId: 't3', name: 'Old one', completedAt: new Date(now - 5 * 86400e3).toISOString(), canUndo: false },
  ];
  const w = load({ completed, confirm: false });
  const box = new El('div');
  await w.window.renderRecentCompleted(box, {});
  assert.match(box.text(), /Recently completed \(last 3 days\) · 2/);
  assert.doesNotMatch(box.text(), /Old one/);
  assert.match(box.text(), /<b>EZ<\/b> Pass call/, 'the name is set as text, tags and all');
  assert.match(box.text(), /started a deploy/);
  const btns = box.buttons();
  assert.strictEqual(btns.length, 1);
  await btns[0].listeners.click();
  assert.strictEqual(w.asked.length, 1); assert.deepStrictEqual(w.posts, [], 'cancelled: nothing posted');
});

test('Recently completed: confirming posts the entry id and refreshes the lists', async () => {
  const completed = [{ id: 'c1', taskId: 't1', name: 'EZ Pass call', completedAt: new Date().toISOString(), canUndo: true }];
  const w = load({ completed, confirm: true });
  let changed = 0;
  const box = new El('div');
  await w.window.renderRecentCompleted(box, { onChange: () => { changed++; } });
  await box.buttons()[0].listeners.click();
  assert.deepStrictEqual(w.posts, [{ url: '/api/todo/tasks/t1/reopen', body: { entryId: 'c1' } }]);
  assert.strictEqual(changed, 1);
  assert.match(w.toasts[0][0], /EZ Pass call is back on your list/);
});

test('TaskUndo.js never uses innerHTML, has thumb-sized buttons and a phone layout above the tab bar', () => {
  assert.doesNotMatch(SRC, /innerHTML/);
  assert.match(SRC, /min-height:44px/);
  assert.match(SRC, /@media \(max-width:767px\)\{\.undo-toast\{[^}]*bottom:calc\(76px/);
});

test('wiring: every tick handler on the homepage and Tasks page shows the toast; the list is drawn on the Tasks page', () => {
  const html = read('index.html');
  assert.match(html, /<script src="\/components\/TaskUndo\.js"><\/script>/);
  assert.match(html, /<div id="todo-recent-completed"><\/div>/);
  assert.match(html, /window\.renderRecentCompleted\(document\.getElementById\('todo-recent-completed'\), \{ onChange: refreshTodoAfterUndo \}\)/);
  const tick = html.slice(html.indexOf('async function completeTodoTask'), html.indexOf('// --- MANAGE SUB-VIEW ---'));
  assert.match(tick, /window\.showUndoToast\(\{ id, result: result\.data, onUndone: refreshTodoAfterUndo \}\)/);
  assert.match(read('components/TodoWidget.js'), /window\.showUndoToast\(\{ id, result: r\.data, onUndone: \(\) => this\.refreshAll\(\) \}\)/);
});

// HomeView's tick, run for real (same harness style as home-deploy-tick.test.js).
async function homeTick({ deploy = false } = {}) {
  let HomeView;
  const shown = [];
  const window = { ME: { username: 'alex', role: 'admin' }, adaConfirm: async () => true, showUndoToast: (o) => shown.push(o) };
  const fetch = async (url, opts) => {
    if (deploy && !(opts && opts.body)) return { ok: false, status: 409, json: async () => ({ needsConfirm: true, error: 'Deploy it?' }) };
    return { ok: true, status: 200, json: async () => ({ success: true, completedEntry: { id: 'completed-9', name: 'EZ Pass call' } }) };
  };
  vm.runInNewContext(read('components/HomeView.js'), { document: {}, window, fetch, HTMLElement: class {}, customElements: { define: (n, c) => { HomeView = c; } } });
  const home = new HomeView();
  const state = { loads: 0 };
  home.r = { sum: { textContent: '' } }; home.drawSummary = () => {}; home.loadTasks = () => { state.loads++; }; home.doneIds = new Set();
  await home.complete({ id: 't1', name: deploy ? 'Deploy: X' : 'EZ Pass call' }, { disabled: false, checked: true });
  return { shown, home, state };
}

test('homepage tick shows Undo with the completion result; undoing brings the row back', async () => {
  const r = await homeTick();
  assert.strictEqual(r.shown.length, 1);
  assert.strictEqual(r.shown[0].id, 't1'); assert.strictEqual(r.shown[0].result.completedEntry.id, 'completed-9');
  assert.ok(r.home.doneIds.has('t1'));
  await r.shown[0].onUndone();
  assert.ok(!r.home.doneIds.has('t1')); assert.strictEqual(r.state.loads, 1);
});

test('homepage Deploy tick never offers Undo', async () => {
  const r = await homeTick({ deploy: true });
  assert.strictEqual(r.shown.length, 0);
});
