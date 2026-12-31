// Undo of a tick (fb-1797884397511): task-automation.js reopenLocked, ticket-tasks.js reopenHooks, task-reopen.js routes.
// Run: node --test src/task-reopen.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engine = require('./todo-engine');
const A = require('./task-automation');
const T = require('./ticket-store');
const TT = require('./ticket-tasks');
const sharing = require('./sharing');

function world({ withTickets = false, realClock = false, hooks = null } = {}) {
  A.rules.clear();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reopen-test-'));
  const f = (n) => path.join(dir, n);
  const rd = (n, d = []) => { try { return JSON.parse(fs.readFileSync(f(n), 'utf8')); } catch (e) { return d; } };
  const wr = (n, v) => fs.writeFileSync(f(n), JSON.stringify(v));
  const store = { DATA_DIR: dir, withLock: (fn) => fn(), readTasks: () => rd('todo_tasks.json'), writeTasks: (t) => wr('todo_tasks.json', t), readCompleted: () => rd('todo_completed.json'), writeCompleted: (c) => wr('todo_completed.json', c) };
  let t = Date.parse('2026-12-21T15:00:00Z');
  const clock = realClock ? () => new Date() : () => new Date(t);
  const tickets = withTickets ? T.open(dir) : null;
  if (withTickets) A.register('ticket-task', { onComplete: TT.rule(tickets) });
  const auto = A.create({ store, engine, sharing, dataDir: dir, clock, reopenHooks: hooks || (withTickets ? TT.reopenHooks(tickets) : null) });
  const sync = withTickets ? TT.create({ tickets, store, automation: auto, upsertAutoTask: A.upsertAutoTask, engine }).sync : null;
  const tick = (id, opts) => auto.completeLocked(store.readTasks(), store.readTasks().find((x) => x.id === id), opts);
  return { dir, store, auto, rd, wr, tickets, sync, tick, advance: (ms) => { t += ms; } };
}
const ezpass = () => ({ id: 'task-ez', type: 'scheduled', name: 'EZ Pass call', project: 'Chores', dueDate: '2026-12-21', dueTime: '10:00', priority: 'High',
  notes: 'Ask about the toll', device: 'mac', owner: 'alex', sharedWith: ['paige'], tags: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' });

test('one-time tick: Reopen puts the task back exactly as it was and removes the completed entry', () => {
  const w = world();
  w.store.writeTasks([ezpass(), { id: 'other', type: 'backlog', name: 'Other' }]);
  const r = w.tick('task-ez');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.completedEntry.undo, undefined, 'the response never carries the saved copy');
  assert.strictEqual(w.store.readCompleted().length, 1);
  const back = w.auto.reopenLocked({ taskId: 'task-ez', entryId: r.body.completedEntry.id });
  assert.strictEqual(back.status, 200);
  assert.deepStrictEqual(w.store.readTasks().find((t) => t.id === 'task-ez'), ezpass());
  assert.deepStrictEqual(w.store.readCompleted(), []);
  assert.deepStrictEqual(back.body.notReversed, []);
  // without entryId the newest entry for the task is used
  w.tick('task-ez');
  assert.strictEqual(w.auto.reopenLocked({ taskId: 'task-ez' }).status, 200);
  assert.deepStrictEqual(w.store.readTasks().find((t) => t.id === 'task-ez'), ezpass());
});

test('review finding 1: rules that ran but changed nothing are NOT listed as "not reversed"', () => {
  const w = world();
  A.register('noop', { onComplete: () => undefined });
  A.register('same-list', { onComplete: (task, tasks) => tasks.map((t) => ({ ...t })) });   // a fresh array with the same content
  A.register('outside', { onComplete: (task, tasks, ctx) => { if (task.name === 'Pay back') ctx.markActed(); }, undoNote: 'The payback stays logged.' });
  w.store.writeTasks([ezpass(), { id: 'pb', type: 'scheduled', name: 'Pay back', dueDate: '2026-12-21' }]);
  const r = w.tick('task-ez');
  const back = w.auto.reopenLocked({ taskId: 'task-ez', entryId: r.body.completedEntry.id });
  assert.deepStrictEqual(back.body.notReversed, [], 'EZ Pass: nothing to report');
  const r2 = w.tick('pb');
  const back2 = w.auto.reopenLocked({ taskId: 'pb', entryId: r2.body.completedEntry.id });
  assert.deepStrictEqual(back2.body.notReversed, ['outside']);
  assert.deepStrictEqual(back2.body.notes, ['The payback stays logged.']);
});

test('a rule that acted and was not reversed never runs twice on a new tick; rules that did nothing run again', () => {
  const w = world();
  let outside = 0, noop = 0;
  A.register('outside', { onComplete: (task, tasks, ctx) => { outside++; ctx.markActed(); } });
  A.register('noop', { onComplete: () => { noop++; } });
  w.store.writeTasks([ezpass()]);
  w.tick('task-ez'); w.auto.reopenLocked({ taskId: 'task-ez' }); w.tick('task-ez');
  assert.strictEqual(outside, 1); assert.strictEqual(noop, 2);
});

test('then: an untouched follow-up is removed and comes back on the next tick; an edited one stays and is reported', () => {
  const w = world();
  w.store.writeTasks([{ ...ezpass(), then: { name: 'Check the refund', dueInDays: 7 } }]);
  w.tick('task-ez');
  assert.ok(w.store.readTasks().some((t) => t.autoKind === 'then' && t.autoKey === 'task-ez'));
  const back = w.auto.reopenLocked({ taskId: 'task-ez' });
  assert.deepStrictEqual(back.body.reversed, ['then']); assert.deepStrictEqual(back.body.notReversed, []);
  assert.deepStrictEqual(w.store.readTasks().map((t) => t.id), ['task-ez']);
  w.tick('task-ez');
  const follow = w.store.readTasks().find((t) => t.autoKind === 'then');
  assert.ok(follow, 'the follow-up is made again');
  w.store.writeTasks(w.store.readTasks().map((t) => (t.id === follow.id ? { ...t, notes: 'mine now', updatedAt: '2026-12-21T16:00:00.000Z' } : t)));
  const back2 = w.auto.reopenLocked({ taskId: 'task-ez' });
  assert.deepStrictEqual(back2.body.notReversed, ['then']);
  assert.strictEqual(w.store.readTasks().find((t) => t.id === follow.id).notes, 'mine now');
  w.tick('task-ez');
  assert.strictEqual(w.store.readTasks().find((t) => t.id === follow.id).notes, 'mine now', 'a kept follow-up is not overwritten by the next tick');
});

test('repeating tick: Undo restores the previous dates exactly; refuses when the task moved on since', () => {
  const w = world();
  const rep = { id: 'r', type: 'recurring', name: 'Feed cats', frequency: 'Daily', nextDue: '2026-12-21', updatedAt: '2026-12-01T00:00:00.000Z' };
  w.store.writeTasks([rep]);
  const r = w.tick('r');
  assert.strictEqual(r.body.nextDue, '2026-12-22');
  const back = w.auto.reopenLocked({ taskId: 'r' });
  assert.strictEqual(back.status, 200);
  assert.deepStrictEqual(w.store.readTasks()[0], rep, 'no lastCompleted, old nextDue, old updatedAt');
  // an edit after the tick is kept (only the dates go back)
  w.tick('r');
  w.store.writeTasks(w.store.readTasks().map((t) => ({ ...t, notes: 'edited', updatedAt: '2026-12-21T15:30:00.000Z' })));
  w.auto.reopenLocked({ taskId: 'r' });
  const t2 = w.store.readTasks()[0];
  assert.strictEqual(t2.notes, 'edited'); assert.strictEqual(t2.nextDue, '2026-12-21'); assert.strictEqual(t2.lastCompleted, undefined);
  assert.notStrictEqual(t2.updatedAt, rep.updatedAt);
  // moved on since the tick (someone changed the due date): left alone
  w.tick('r');
  w.store.writeTasks(w.store.readTasks().map((t) => ({ ...t, nextDue: '2026-12-30' })));
  assert.strictEqual(w.auto.reopenLocked({ taskId: 'r' }).status, 409);
  assert.strictEqual(w.store.readTasks()[0].nextDue, '2026-12-30');
});

test('Deploy tasks are never reopened, from the toast or the list', () => {
  const w = world();
  w.store.writeTasks([{ id: 'd', type: 'scheduled', name: 'Deploy: X (tested)', autoKind: 'deploy', autoKey: 'fb-1', dueDate: '2026-12-21' }]);
  const r = w.tick('d');
  const back = w.auto.reopenLocked({ taskId: 'd', entryId: r.body.completedEntry.id });
  assert.strictEqual(back.status, 400); assert.match(back.body.error, /deploy/i);
  assert.deepStrictEqual(w.store.readTasks(), []);
  assert.ok(w.auto.reopenBlocker(w.store.readCompleted()[0]));
});

test('review finding 3: a completion made by the system (resolveAuto, sync) is never offered or reopened', () => {
  const w = world();
  w.store.writeTasks([{ id: 'k', type: 'scheduled', name: 'Ticket: x', autoKind: 'ticket', autoKey: 'fb-9', dueDate: '2026-12-21' }]);
  w.auto.resolveAuto('ticket', 'fb-9', { rule: 'ticket-task' });
  const entry = w.store.readCompleted()[0];
  assert.strictEqual(entry.source, 'automation:ticket-task');
  assert.match(w.auto.reopenBlocker(entry).error, /automatically/);
  assert.strictEqual(w.auto.reopenLocked({ taskId: 'k' }).status, 409);
  assert.deepStrictEqual(w.store.readTasks(), []);
  // an automatic repeating tick too
  w.store.writeTasks([{ id: 'r', type: 'recurring', name: 'R', frequency: 'Daily', nextDue: '2026-12-21' }]);
  w.tick('r', { source: 'automation:x' });
  assert.strictEqual(w.auto.reopenLocked({ taskId: 'r' }).status, 409);
});

test('refused after 3 days; old snapshots are pruned from history; pre-undo entries say why', () => {
  const w = world();
  w.store.writeTasks([ezpass(), { id: 'b', type: 'backlog', name: 'B' }]);
  w.store.writeCompleted([{ id: 'old', taskId: 'gone', name: 'Old', completedAt: '2026-12-01T00:00:00.000Z' }]);
  assert.match(w.auto.reopenLocked({ taskId: 'gone' }).body.error, /before Undo existed/);
  w.tick('task-ez');
  w.advance(3 * 86400e3 + 60e3);
  assert.strictEqual(w.auto.reopenLocked({ taskId: 'task-ez' }).status, 410);
  w.advance(86400e3);
  w.tick('b');
  assert.strictEqual(w.store.readCompleted().find((c) => c.taskId === 'task-ez').undo, undefined, 'snapshot dropped after 4 days');
  assert.ok(w.store.readCompleted().find((c) => c.taskId === 'b').undo);
});

test('refused when the task, or a newer copy of the same automatic task, is already on the list', () => {
  const w = world();
  w.store.writeTasks([{ id: 'a1', type: 'scheduled', name: 'Autopay', autoKind: 'subcard-autopay', dueDate: '2026-12-21' }]);
  w.tick('a1');
  w.store.writeTasks([{ id: 'a2', type: 'scheduled', name: 'Autopay $40', autoKind: 'subcard-autopay', dueDate: '2026-12-22' }]);
  assert.match(w.auto.reopenLocked({ taskId: 'a1' }).body.error, /newer copy/);
  assert.deepStrictEqual(w.store.readTasks().map((t) => t.id), ['a2']);
});

test('a job of the undone tick still waiting to retry is cancelled, so it cannot act on the restored task', () => {
  const w = world();
  let fail = true, runs = 0;
  A.register('flaky', { onComplete: () => { runs++; if (fail) throw new Error('boom'); } });
  w.store.writeTasks([ezpass()]);
  w.tick('task-ez');
  assert.strictEqual(w.rd('automation-queue.json').length, 1);
  const back = w.auto.reopenLocked({ taskId: 'task-ez' });
  assert.deepStrictEqual(back.body.cancelled, ['flaky']);
  assert.deepStrictEqual(w.rd('automation-queue.json'), []);
  fail = false; w.advance(3600e3); w.auto.drain();
  assert.strictEqual(runs, 1);
});

test('a rule that finished later on the worker still counts toward "not reversed"', () => {
  const w = world();
  let fail = true;
  A.register('late', { onComplete: (task, tasks, ctx) => { if (fail) throw new Error('boom'); ctx.markActed(); } });
  w.store.writeTasks([ezpass()]);
  w.tick('task-ez');
  fail = false; w.advance(70e3); w.auto.drain();
  assert.deepStrictEqual(w.auto.reopenLocked({ taskId: 'task-ez' }).body.notReversed, ['late']);
});

test('review fix 1: a hook that throws changes nothing: queued retries stay queued, done keys stay, the tick stands', () => {
  const w = world({ hooks: { check: () => null, apply: () => { throw new Error('ticket lock timed out'); } } });
  let fail = true, runs = 0;
  A.register('flaky', { onComplete: () => { runs++; if (fail) throw new Error('boom'); } });
  A.register('outside', { onComplete: (task, tasks, ctx) => { ctx.markActed(); } });
  w.store.writeTasks([ezpass()]);
  w.tick('task-ez');
  const queue = w.rd('automation-queue.json'), done = w.rd('automation-done.json', {}), log = w.rd('automation-log.json');
  assert.strictEqual(queue.length, 1);
  assert.throws(() => w.auto.reopenLocked({ taskId: 'task-ez' }), /ticket lock timed out/);
  assert.deepStrictEqual(w.rd('automation-queue.json'), queue);
  assert.deepStrictEqual(w.rd('automation-done.json', {}), done);
  assert.deepStrictEqual(w.rd('automation-log.json'), log, 'nothing logged as cancelled');
  assert.deepStrictEqual(w.store.readTasks(), []); assert.strictEqual(w.store.readCompleted().length, 1);
  fail = false; w.advance(70e3); w.auto.drain();
  assert.strictEqual(runs, 2, 'the retry still runs');
});

test('review fix 2: a repeating task ticked twice the same day: undoing the second never reports or clears the first tick', () => {
  const w = world();
  let outside = 0;
  A.register('outside', { onComplete: (task, tasks, ctx) => { outside++; ctx.markActed(); } });
  A.register('noop', { onComplete: () => undefined });
  w.store.writeTasks([{ id: 'r', type: 'recurring', name: 'Feed cats', frequency: 'Daily', nextDue: '2026-12-21' }]);
  w.tick('r'); w.tick('r');   // the second (early) tick queues nothing: today's keys are done
  const recs = w.rd('automation-undo.json');
  assert.strictEqual(recs.length, 2);
  assert.strictEqual(recs[0].keys.length, 2); assert.deepStrictEqual(recs[1].keys, []);
  const doneBefore = Object.keys(w.rd('automation-done.json', {})).sort();
  const second = w.auto.reopenLocked({ taskId: 'r' });
  assert.strictEqual(second.status, 200);
  assert.deepStrictEqual(second.body.notReversed, [], 'the first tick\'s effect is not this tick\'s');
  assert.deepStrictEqual(Object.keys(w.rd('automation-done.json', {})).sort(), doneBefore, 'first tick\'s done keys untouched');
  assert.strictEqual(w.store.readTasks()[0].nextDue, '2026-12-22');
  const first = w.auto.reopenLocked({ taskId: 'r' });
  assert.deepStrictEqual(first.body.notReversed, ['outside']);
  assert.strictEqual(w.store.readTasks()[0].nextDue, '2026-12-21');
  w.tick('r');
  assert.strictEqual(outside, 1, 'what still stands never runs twice');
});

// --- Tickets (review finding 2 and the same bug class) ---
function ticketWorld() {
  const w = world({ withTickets: true, realClock: true });
  const { item } = w.tickets.create({ type: 'bug', title: 'Run the sudo step', needsAlex: true });
  w.tickets.update(item.id, { status: 'in-progress' });
  w.sync();
  const task = w.store.readTasks().find((t) => t.autoKind === 'ticket' && t.autoKey === item.id);
  return { ...w, item, task, ticket: () => w.tickets.read().find((t) => t.id === item.id) };
}

test('review finding 2: undoing a ticket task reopens its ticket first, so the sync does not tick the task again', () => {
  const w = ticketWorld();
  const before = w.ticket();
  const r = w.tick(w.task.id, { source: 'user' });
  assert.strictEqual(w.ticket().status, 'done');
  const back = w.auto.reopenLocked({ taskId: w.task.id, entryId: r.body.completedEntry.id });
  assert.strictEqual(back.status, 200);
  assert.deepStrictEqual(back.body.reversed, ['ticket-task']); assert.deepStrictEqual(back.body.notReversed, []);
  const tk = w.ticket();
  assert.strictEqual(tk.status, 'in-progress'); assert.strictEqual(tk.processedAt, before.processedAt); assert.strictEqual(tk.taskId, w.task.id);
  assert.match(tk.notes, /undid checking off/);
  w.sync();
  assert.deepStrictEqual(w.store.readTasks().map((t) => t.id), [w.task.id], 'still on the list after the sync');
  assert.deepStrictEqual(w.store.readCompleted(), []);
  // ticking it again closes the ticket again (its done key was cleared)
  w.tick(w.task.id, { source: 'user' });
  assert.strictEqual(w.ticket().status, 'done');
});

test('review finding 2b: the ticket-task rule counts as acted when it closes the ticket (and only then)', () => {
  const w = ticketWorld();
  w.tick(w.task.id, { source: 'user' });
  const entry = w.store.readCompleted()[0];
  assert.deepStrictEqual(entry.undo.acted.map((a) => a.rule), ['ticket-task']);
  assert.strictEqual(entry.undo.acted[0].detail.ticketId, w.item.id);
});

test('same bug class: a ticket task whose ticket was closed separately is not offered (it would close again at once)', () => {
  const w = ticketWorld();
  w.tickets.update(w.item.id, { status: 'done' });   // closed on the ticket page, task still open
  const r = w.tick(w.task.id, { source: 'user' });   // the rule finds the ticket closed and does nothing
  assert.deepStrictEqual(w.store.readCompleted()[0].undo.acted || [], []);
  const back = w.auto.reopenLocked({ taskId: w.task.id, entryId: r.body.completedEntry.id });
  assert.strictEqual(back.status, 409); assert.match(back.body.error, /ticket/i);
  assert.deepStrictEqual(w.store.readTasks(), []);
});

test('a ticket changed since the tick (reopened and answered elsewhere) is not touched', () => {
  const w = ticketWorld();
  w.tick(w.task.id, { source: 'user' });
  w.tickets.mutate((items) => { items.find((t) => t.id === w.item.id).needsAlex = false; });
  const back = w.auto.reopenLocked({ taskId: w.task.id });
  assert.strictEqual(back.status, 409);
  assert.strictEqual(w.ticket().status, 'done');
});

// --- Routes (task-reopen.js) ---
test('routes: visibility like /complete, 404s, the list carries canUndo and never the saved copy', async () => {
  const express = require('express');
  const w = world({ realClock: true });
  let synced = 0;
  const routes = require('./task-reopen').create({ store: w.store, automation: w.auto, canSee: sharing.canSee, view: (t) => ({ ...t, viewed: true }), sync: () => { synced++; } });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { username: req.get('x-user'), role: req.get('x-role') }; next(); });
  routes.mount(app);
  app.get('/api/todo/completed', (req, res) => res.json(routes.listCompleted(req)));
  w.store.writeTasks([{ ...ezpass(), sharedWith: [] }, { id: 'p', type: 'scheduled', name: 'Paige task', owner: 'paige', sharedWith: ['alex'], dueDate: '2026-12-21' },
    { id: 'd', type: 'scheduled', name: 'Deploy: X', autoKind: 'deploy', autoKey: 'fb-1', dueDate: '2026-12-21' }]);
  const ez = w.tick('task-ez').body.completedEntry, pg = w.tick('p').body.completedEntry;
  w.tick('d');
  // review fix 3: the list reads the automation log once, however many entries it has
  const origRead = fs.readFileSync; let logReads = 0;
  fs.readFileSync = function (f, ...rest) { if (String(f).endsWith('automation-log.json')) logReads++; return origRead.call(this, f, ...rest); };
  try { assert.strictEqual(routes.listCompleted({ user: { username: 'alex', role: 'admin' } }).length, 3); } finally { fs.readFileSync = origRead; }
  assert.strictEqual(logReads, 1);
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (id, user, role, body = {}) => fetch(`${base}/api/todo/tasks/${id}/reopen`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': user, 'x-role': role }, body: JSON.stringify(body) });
  try {
    const list = await (await fetch(`${base}/api/todo/completed`, { headers: { 'x-user': 'alex', 'x-role': 'admin' } })).json();
    assert.strictEqual(list.length, 3);
    assert.ok(list.every((c) => c.undo === undefined && c.snapshot === undefined));
    assert.deepStrictEqual(list.map((c) => [c.taskId, c.canUndo]).sort(), [['d', false], ['p', true], ['task-ez', true]]);
    assert.match(list.find((c) => c.taskId === 'd').undoBlocked, /Deploy/);
    const paigeList = await (await fetch(`${base}/api/todo/completed`, { headers: { 'x-user': 'paige', 'x-role': 'user' } })).json();
    assert.deepStrictEqual(paigeList.map((c) => c.taskId), ['p']);
    assert.strictEqual((await post('task-ez', 'paige', 'user')).status, 403, 'not hers');
    assert.strictEqual((await post('p', 'paige', 'user', { entryId: ez.id })).status, 403, 'someone else\'s entry through her own task id');
    assert.strictEqual((await post('nope', 'alex', 'admin')).status, 404);
    assert.strictEqual((await post('task-ez', 'alex', 'admin', { entryId: pg.id })).status, 404, 'entry of another task');
    const ok = await post('p', 'paige', 'user', { entryId: pg.id });
    assert.strictEqual(ok.status, 200);
    const body = await ok.json();
    assert.strictEqual(body.task.viewed, true); assert.strictEqual(synced, 1);
    assert.ok(w.store.readTasks().some((t) => t.id === 'p'));
    assert.strictEqual((await post('task-ez', 'alex', 'admin')).status, 200);
    assert.strictEqual((await post('d', 'alex', 'admin')).status, 400);
  } finally { srv.close(); }
});

test('server.js: the gate lets POST /reopen through with the same visibility check, and mounts task-reopen.js', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(src, /\(\\\/complete\|\\\/move\|\\\/reopen\)\?\$/);
  assert.match(src, /mm\[2\] === '\/reopen' \? todoStore\.readCompleted\(\)\.find\(c => c\.taskId === mm\[1\]\)/);
  assert.match(src, /require\('\.\/task-reopen'\)\.create\(\{[^}]*canSee[^}]*sync: syncTicketTasks/);
  assert.match(src, /reopenHooks: require\('\.\/ticket-tasks'\)\.reopenHooks\(tickets\)/);
  assert.match(src, /res\.json\(taskReopen\.listCompleted\(req\)\)/);
});

test('every registered rule that changes something outside the task list reports it (markActed) and has an undo note', () => {
  A.rules.clear();
  delete require.cache[require.resolve('./automation-rules')];
  require('./automation-rules');
  for (const [name, def] of A.rules) assert.ok(typeof def.undoNote === 'string' && def.undoNote.length > 5, `${name} needs an undoNote`);
  for (const f of ['money.js', 'device-reach.js', 'page-cleanup.js', 'ticket-tasks.js', 'loop.js']) assert.match(fs.readFileSync(path.join(__dirname, f), 'utf8'), /ctx\.markActed\(/, f);
  A.rules.clear();
});
