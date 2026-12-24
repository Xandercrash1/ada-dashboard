// Tests for ticket-store.js and ticket-tasks.js (task automation phase 2). Run: node --test src/ticket-store.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const engine = require('./todo-engine');
const A = require('./task-automation');
const T = require('./ticket-store');
const TT = require('./ticket-tasks');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ticket-test-'));

test('create, then the same key: open -> updated (no second ticket), closed -> reopened', () => {
  const s = T.open(tmp());
  const a = s.create({ type: 'bug', title: 'Health check: disk', body: 'x', dedupeKey: 'health:disk' });
  assert.strictEqual(a.outcome, 'created');
  const b = s.create({ type: 'bug', title: 'Health check: disk', body: 'y', dedupeKey: 'health:disk' });
  assert.strictEqual(b.outcome, 'updated'); assert.strictEqual(b.item.id, a.item.id); assert.strictEqual(b.item.repeats, 2);
  assert.strictEqual(s.read().length, 1);
  assert.strictEqual(s.resolve('health:disk', { note: 'passed again' }).item.status, 'done');
  assert.ok(s.read()[0].processedAt);
  assert.strictEqual(s.resolve('health:disk').item, null, 'resolving twice does nothing');
  const c = s.create({ type: 'bug', title: 'Health check: disk', body: 'z', dedupeKey: 'health:disk' });
  assert.strictEqual(c.outcome, 'reopened'); assert.strictEqual(c.item.status, 'new'); assert.strictEqual(c.item.repeats, 3);
  assert.match(c.item.notes, /reopened/);
  assert.strictEqual(s.read().length, 1);
  // no key: always a new ticket, unique ids
  s.create({ type: 'idea', title: 'one' }); s.create({ type: 'idea', title: 'two' });
  const ids = s.read().map((i) => i.id); assert.strictEqual(new Set(ids).size, ids.length);
});

test('processedBy must be a string and is trimmed and clipped to 100 chars', () => {
  const s = T.open(tmp());
  const { item } = s.create({ type: 'bug', title: 'x' });
  assert.strictEqual(s.update(item.id, { processedBy: '  nightly  ' }).item.processedBy, 'nightly');
  assert.strictEqual(s.update(item.id, { processedBy: 'a'.repeat(10000) }).item.processedBy.length, 100);
  assert.ok(s.update(item.id, { status: 'done', processedBy: { evil: true } }).error);
  const after = s.get ? s.get(item.id) : null;
  if (after) { assert.strictEqual(after.processedBy, 'a'.repeat(100)); assert.notStrictEqual(after.status, 'done'); }
});

test('validation, update, remove, and a broken file is never overwritten', () => {
  const dir = tmp(), s = T.open(dir);
  assert.ok(s.create({ type: 'nope', title: 'x' }).error);
  assert.ok(s.create({ type: 'bug', title: '  ' }).error);
  const { item } = s.create({ type: 'bug', title: 'x' });
  assert.ok(s.update(item.id, { status: 'bogus' }).error);
  assert.strictEqual(s.update(item.id, { status: 'in-progress', needsAlex: true }).item.needsAlex, true);
  assert.ok(s.update('fb-missing', { status: 'done' }).notFound);
  assert.ok(s.remove('fb-missing').notFound);
  s.remove(item.id); assert.strictEqual(s.read().length, 0);
  fs.writeFileSync(path.join(dir, 'feedback.json'), '{broken');
  assert.throws(() => s.create({ type: 'bug', title: 'y' }), /not valid JSON/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'feedback.json'), 'utf8'), '{broken');
  assert.ok(!fs.existsSync(path.join(dir, '.feedback.lock')), 'lock released after a throw');
});

test('urgency: the Feedback form values are kept, anything else is dropped', () => {
  const s = T.open(tmp());
  for (const urgency of ['low', 'normal', 'high', 'critical']) {
    assert.strictEqual(s.create({ type: 'bug', title: urgency, urgency }).item.urgency, urgency);
  }
  for (const urgency of ['urgent', 'HIGH', '<b>x</b>', 5, ['high'], { level: 'high' }]) {
    const r = s.create({ type: 'bug', title: 'odd', urgency });
    assert.strictEqual(r.outcome, 'created', 'the ticket is still filed');
    assert.ok(!('urgency' in r.item));
  }
});

test('urgency: a repeat report raises it, never lowers it, also when reopened', () => {
  const s = T.open(tmp());
  const mk = (urgency) => s.create({ type: 'bug', title: 'u', dedupeKey: 'k:urg', urgency });
  assert.strictEqual(mk('low').item.urgency, 'low');
  const up = mk('critical').item;
  assert.strictEqual(up.urgency, 'critical');
  assert.match(up.notes, /Urgency raised/);
  assert.strictEqual(mk('low').item.urgency, 'critical');
  s.update(up.id, { status: 'done' });
  assert.strictEqual(mk('high').item.urgency, 'critical');
  s.update(up.id, { status: 'done' });
  const s2 = T.open(tmp());
  const a = s2.create({ type: 'bug', title: 'u', dedupeKey: 'k2', urgency: 'low' }).item;
  s2.update(a.id, { status: 'done' });
  const r = s2.create({ type: 'bug', title: 'u', dedupeKey: 'k2', urgency: 'high' });
  assert.strictEqual(r.outcome, 'reopened');
  assert.strictEqual(r.item.urgency, 'high');
});

test('size caps: title, body and notes are truncated with a marker; normal tickets are unchanged', () => {
  const s = T.open(tmp());
  const big = 'x'.repeat(10000);
  const { item } = s.create({ type: 'bug', title: big, body: big, notes: big });
  assert.ok(item.title.length <= 200 && item.title.endsWith('…[truncated]'));
  assert.ok(item.body.length <= 5000 && item.body.endsWith('…[truncated]'));
  assert.ok(item.notes.length <= 5000 && item.notes.includes('…[truncated]'));
  const small = s.create({ type: 'idea', title: 'Short title', body: 'Short body', notes: 'a note' }).item;
  assert.strictEqual(small.title, 'Short title'); assert.strictEqual(small.body, 'Short body'); assert.strictEqual(small.notes, 'a note');
  // a note sent as old notes + a new line keeps the newest end
  const upd = s.update(small.id, { notes: big + '\nNEWEST LINE' }).item;
  assert.ok(upd.notes.length <= 5000 && upd.notes.endsWith('NEWEST LINE'));
});

test('size caps: "Seen again" notes stay short', () => {
  const s = T.open(tmp());
  const a = s.create({ type: 'bug', title: 't', body: 'first', dedupeKey: 'k:big' }).item;
  const before = s.read()[0].notes || '';
  const b = s.create({ type: 'bug', title: 't', body: 'y'.repeat(10000), dedupeKey: 'k:big' });
  assert.strictEqual(b.outcome, 'updated');
  const added = b.item.notes.slice(before.length);
  assert.ok(added.length > 0 && added.length <= 300, `added ${added.length}`);
  s.update(a.id, { status: 'wont-do' });
  const len = s.read()[0].notes.length;
  const c = s.create({ type: 'bug', title: 't', body: 'z'.repeat(10000), dedupeKey: 'k:big' });
  assert.ok(c.item.notes.length - len <= 300);
});

test('two processes writing at once lose nothing (the lock)', () => {
  const dir = tmp();
  const script = `const s=require(${JSON.stringify(path.join(__dirname, 'ticket-store'))}).open(${JSON.stringify(dir)});for(let i=0;i<40;i++)s.create({type:'bug',title:process.argv[1]+i});`;
  const { spawn } = require('child_process');
  return Promise.all(['a', 'b', 'c'].map((tag) => new Promise((res, rej) => {
    const p = spawn(process.execPath, ['-e', script, tag]); p.on('exit', (c) => (c === 0 ? res() : rej(new Error('exit ' + c))));
  }))).then(() => {
    const items = T.open(dir).read();
    assert.strictEqual(items.length, 120);
    assert.strictEqual(new Set(items.map((i) => i.id)).size, 120);
  });
});

function world() {
  A.rules.clear();
  const dir = tmp();
  const f = (n) => path.join(dir, n);
  const rd = (n) => { try { return JSON.parse(fs.readFileSync(f(n), 'utf8')); } catch (e) { return []; } };
  const wr = (n, v) => fs.writeFileSync(f(n), JSON.stringify(v));
  const store = { DATA_DIR: dir, withLock: (fn) => fn(), readTasks: () => rd('todo_tasks.json'), writeTasks: (t) => wr('todo_tasks.json', t), readCompleted: () => rd('todo_completed.json'), writeCompleted: (c) => wr('todo_completed.json', c) };
  const tickets = T.open(dir);
  A.register('ticket-task', { onComplete: TT.rule(tickets) });
  const automation = A.create({ store, engine, dataDir: dir });
  const sync = TT.create({ tickets, store, automation, upsertAutoTask: A.upsertAutoTask, engine }).sync;
  const taskFor = (id) => store.readTasks().find((t) => t.autoKind === 'ticket' && t.autoKey === id);
  return { store, tickets, automation, sync, taskFor, rd };
}

test('needs Alex -> exactly one task; checking it off closes the ticket', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'bug', title: 'Run the sudo step', needsAlex: true });
  w.tickets.create({ type: 'bug', title: 'Plain ticket' });
  assert.strictEqual(w.sync().created, 1);
  assert.strictEqual(w.sync().created, 0, 'sync is idempotent');
  const task = w.taskFor(item.id);
  assert.ok(task); assert.strictEqual(task.name, 'Ticket: Run the sudo step'); assert.strictEqual(task.owner, 'alex');
  assert.strictEqual(w.store.readTasks().length, 1);
  assert.strictEqual(w.tickets.read().find((t) => t.id === item.id).taskId, task.id);
  w.automation.completeLocked(w.store.readTasks(), task, { source: 'user' });
  const tk = w.tickets.read().find((t) => t.id === item.id);
  assert.strictEqual(tk.status, 'done'); assert.match(tk.notes, /checked off its task/);
  assert.strictEqual(w.sync().created, 0, 'a closed ticket never gets a new task');
});

test('ticket closed elsewhere -> its task closes; the rule does not touch the ticket again', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'bug', title: 'x', needsAlex: true });
  w.sync();
  w.tickets.update(item.id, { status: 'wont-do', notes: 'decided against it' });
  assert.strictEqual(w.sync().closedTasks, 1);
  assert.strictEqual(w.taskFor(item.id), undefined);
  const tk = w.tickets.read()[0];
  assert.strictEqual(tk.status, 'wont-do'); assert.strictEqual(tk.notes, 'decided against it');
  assert.strictEqual(w.store.readCompleted()[0].source, 'automation:ticket-task');
});

test('unflag closes the task but leaves the ticket open; flag again -> a fresh task', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'bug', title: 'x', needsAlex: true });
  w.sync(); const first = w.taskFor(item.id).id;
  w.tickets.update(item.id, { needsAlex: false }); w.sync();
  assert.strictEqual(w.taskFor(item.id), undefined); assert.strictEqual(w.tickets.read()[0].status, 'new');
  w.tickets.update(item.id, { needsAlex: true }); w.sync();
  assert.ok(w.taskFor(item.id)); assert.notStrictEqual(w.taskFor(item.id).id, first);
  assert.strictEqual(w.tickets.read()[0].status, 'new');
});

test('re-flag after the task was resolved by sync (not via update) makes a new task, not an unflag', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'bug', title: 'x', needsAlex: true });
  w.sync(); const first = w.taskFor(item.id).id;
  w.tickets.mutate((items) => { items[0].needsAlex = false; });   // card answered
  w.sync();
  assert.strictEqual(w.taskFor(item.id), undefined);
  w.tickets.mutate((items) => { items[0].needsAlex = true; });    // follow-up question, taskId not cleared by the writer
  const r = w.sync();
  assert.strictEqual(r.unflagged, 0); assert.strictEqual(r.created, 1);
  assert.strictEqual(w.tickets.read()[0].needsAlex, true);
  assert.notStrictEqual(w.taskFor(item.id).id, first);
});

test('repair paths: a lost rule run still closes the ticket; a deleted task unflags instead of looping', () => {
  const w = world();
  const a = w.tickets.create({ type: 'bug', title: 'a', needsAlex: true }).item;
  const b = w.tickets.create({ type: 'bug', title: 'b', needsAlex: true }).item;
  w.sync();
  // a: completed while the rule was missing (e.g. a crash): history has it, the ticket is still open
  A.rules.clear();
  w.automation.completeLocked(w.store.readTasks(), w.taskFor(a.id), { source: 'user' });
  assert.strictEqual(w.tickets.read().find((t) => t.id === a.id).status, 'new');
  // b: task deleted by hand
  w.store.writeTasks(w.store.readTasks().filter((t) => t.autoKey !== b.id));
  const r = w.sync();
  assert.strictEqual(r.closedTickets, 1); assert.strictEqual(r.unflagged, 1); assert.strictEqual(r.created, 0);
  assert.strictEqual(w.tickets.read().find((t) => t.id === a.id).status, 'done');
  const tb = w.tickets.read().find((t) => t.id === b.id);
  assert.strictEqual(tb.needsAlex, false); assert.strictEqual(tb.status, 'new');
  assert.strictEqual(w.sync().created, 0, 'nothing comes back');
});

test('a reopened ticket that needs Alex gets a new task', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'bug', title: 'x', needsAlex: true, dedupeKey: 'k' });
  w.sync();
  w.automation.completeLocked(w.store.readTasks(), w.taskFor(item.id), { source: 'user' });
  assert.strictEqual(w.tickets.read()[0].status, 'done');
  assert.strictEqual(w.tickets.create({ type: 'bug', title: 'x', dedupeKey: 'k' }).outcome, 'reopened');
  assert.strictEqual(w.sync().created, 1);
});

test('review fixes: hand-reopen and refile-with-flag are not closed again; reopen drops stage/session, keeps body; wont-do stays', () => {
  const w = world();
  // #1 reopened by hand after Alex finished its task
  const a = w.tickets.create({ type: 'bug', title: 'a', needsAlex: true }).item;
  w.sync(); w.automation.completeLocked(w.store.readTasks(), w.taskFor(a.id), { source: 'user' });
  w.tickets.update(a.id, { status: 'new' }); w.sync();
  assert.strictEqual(w.tickets.read().find((t) => t.id === a.id).status, 'new');
  assert.ok(w.taskFor(a.id), 'a fresh task instead');
  // #2 unflag, then the same key filed again with the flag
  const b = w.tickets.create({ type: 'bug', title: 'b', needsAlex: true, dedupeKey: 'kb' }).item;
  w.sync(); w.tickets.update(b.id, { needsAlex: false }); w.sync();
  w.tickets.create({ type: 'bug', title: 'b', needsAlex: true, dedupeKey: 'kb' }); w.sync();
  assert.strictEqual(w.tickets.read().find((t) => t.id === b.id).status, 'new');
  assert.ok(w.taskFor(b.id));
  // #3/#4 reopen clears stagedAt/sessionId and keeps the original body
  const c = w.tickets.create({ type: 'bug', title: 'c', body: 'original', dedupeKey: 'kc' }).item;
  w.tickets.mutate((items) => { const t = items.find((i) => i.id === c.id); t.stagedAt = 'x'; t.sessionId = 's'; });
  w.tickets.update(c.id, { status: 'done' });
  const r = w.tickets.create({ type: 'bug', title: 'c', body: 'different', dedupeKey: 'kc' });
  assert.strictEqual(r.outcome, 'reopened'); assert.strictEqual(r.item.body, 'original');
  assert.strictEqual(r.item.stagedAt, undefined); assert.strictEqual(r.item.sessionId, undefined); assert.match(r.item.notes, /different/);
  // wont-do is counted, not reopened
  const d = w.tickets.create({ type: 'bug', title: 'd', dedupeKey: 'kd' }).item;
  w.tickets.update(d.id, { status: 'wont-do' });
  assert.strictEqual(w.tickets.create({ type: 'bug', title: 'd', dedupeKey: 'kd' }).item.status, 'wont-do');
});

test('review fix: a missing ticket file closes no tasks', () => {
  const w = world();
  w.tickets.create({ type: 'bug', title: 'x', needsAlex: true }); w.sync();
  fs.renameSync(w.tickets.FILE, w.tickets.FILE + '.away');
  assert.strictEqual(w.sync().closedTasks, 0);
  assert.strictEqual(w.store.readTasks().length, 1);
});

test('a stale "Ticket:" task ticked after Alex already answered does not close the ticket (fb-1798097687853)', () => {
  const w = world();
  const { item } = w.tickets.create({ type: 'feature', title: 'Build it?', needsAlex: true, stage: 'proposed' });
  w.sync();
  const task = w.taskFor(item.id); assert.ok(task);
  w.tickets.mutate((items) => { const t = items.find((i) => i.id === item.id); t.needsAlex = false; t.stage = 'approved'; });   // answered; sync has not run yet
  w.automation.completeLocked(w.store.readTasks(), task, { source: 'user' });
  const tk = w.tickets.read().find((t) => t.id === item.id);
  assert.strictEqual(tk.status, 'new'); assert.strictEqual(tk.stage, 'approved'); assert.ok(!/checked off its task/.test(tk.notes || ''));
});

test('a purged won\'t-do ticket leaves a tombstone: the same key is counted, never raised as new (fb-1798097687883)', () => {
  const dir = tmp(); const s = T.open(dir);
  const a = s.create({ type: 'idea', title: 'Loop idea', dedupeKey: 'loop:idea-1' }).item;
  s.update(a.id, { status: 'wont-do' });
  const d = s.create({ type: 'idea', title: 'Done one', dedupeKey: 'loop:idea-2' }).item; s.update(d.id, { status: 'done' });
  // what the server's 30-day purge does: take them out of feedback.json, then record the tombstones
  const purged = s.read().filter((i) => i.status === 'wont-do' || i.status === 'done');
  s.mutate((items) => { items.splice(0, items.length); }); s.addTombstones(purged);
  assert.deepStrictEqual(s.read(), [], 'tombstones are not tickets: no list or card sees them');
  const tomb = JSON.parse(fs.readFileSync(path.join(dir, 'feedback-tombstones.json'), 'utf8'));
  assert.deepStrictEqual(tomb.map((t) => t.dedupeKey), ['loop:idea-1'], 'only won\'t-do ones with a key');
  assert.strictEqual(tomb[0].purged, true);
  const again = s.create({ type: 'idea', title: 'Loop idea', body: 'back', dedupeKey: 'loop:idea-1' });
  assert.strictEqual(again.outcome, 'updated'); assert.strictEqual(again.item.status, 'wont-do');
  assert.deepStrictEqual(s.read(), [], 'no new ticket');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'feedback-tombstones.json'), 'utf8'))[0].repeats, 2);
  assert.strictEqual(s.create({ type: 'idea', title: 'Done one', dedupeKey: 'loop:idea-2' }).outcome, 'created', 'a purged done ticket behaves as before');
  assert.strictEqual(s.create({ type: 'idea', title: 'Other', dedupeKey: 'loop:other' }).outcome, 'created');
});

test('ticket lock: a holder slower than 5 s keeps its lock; release never deletes another holder\'s lock (fb-1798097687997)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-lock-'));
  const s = T.open(dir);
  const lock = path.join(dir, '.feedback.lock');
  // a live lock held 6 s by someone else is NOT stolen: we time out instead
  fs.writeFileSync(lock, 'other-holder');
  const old = new Date(Date.now() - 6000); fs.utimesSync(lock, old, old);
  assert.throws(() => s.mutate((x) => x), /Timed out/);
  assert.strictEqual(fs.readFileSync(lock, 'utf8'), 'other-holder');
  // a lock over 30 s old is presumed abandoned and reclaimed
  const dead = new Date(Date.now() - 31000); fs.utimesSync(lock, dead, dead);
  s.mutate((x) => x);
  assert.ok(!fs.existsSync(lock));
  // if our lock was reclaimed and replaced mid-way, our release leaves the new holder's lock alone
  s.mutate((x) => { fs.unlinkSync(lock); fs.writeFileSync(lock, 'next-holder'); return x; });
  assert.strictEqual(fs.readFileSync(lock, 'utf8'), 'next-holder');
});
