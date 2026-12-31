'use strict';
// The chore board's logic (src/chore-board.js): daily picks, shrink-only, claim / unclaim / complete.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cb = require('./chore-board');

const TODAY = '2026-12-31';
let n = 0;
function chore(over = {}) {
  n += 1;
  return { id: `c${n}`, name: `Chore ${n}`, type: 'backlog', project: 'Chores', priority: 'Medium', tags: ['chore'], owner: 'alex', sharedWith: ['pag'],
    createdAt: `2026-01-${String(10 + n).padStart(2, '0')}T00:00:00Z`, ...over };
}
// What completeLocked does to a task, without the store.
function completeIn(tasks, id) {
  const i = tasks.findIndex(t => t.id === id);
  const t = tasks[i];
  if (t.type === 'recurring') tasks[i] = { ...t, lastCompleted: TODAY, nextDue: '2027-01-07' };
  else tasks.splice(i, 1);
}
const view = (state, tasks, user, today = TODAY) => { const { rolled } = cb.refresh(state, tasks, user, today); return cb.boardFor(state, rolled, user, today); };
const ids = (b) => b.rows.map(r => r.id);

test('ranking: overdue, then due today, then priority, then oldest; undated fill the rest; future skipped; max 5', () => {
  const undatedHigh = chore({ priority: 'High' });
  const undatedLowOld = chore({ priority: 'Low', createdAt: '2025-01-01T00:00:00Z' });
  const todayLow = chore({ type: 'scheduled', dueDate: TODAY, priority: 'Low' });
  const todayHigh = chore({ type: 'scheduled', dueDate: TODAY, priority: 'High' });
  const overdueLow = chore({ type: 'scheduled', dueDate: '2026-12-01', priority: 'Low' });
  const future = chore({ type: 'scheduled', dueDate: '2027-02-01', priority: 'High' });
  const undatedMed = chore({ priority: 'Medium' });
  const notChore = chore({ tags: [] });
  const tasks = [undatedHigh, undatedLowOld, todayLow, todayHigh, overdueLow, future, undatedMed, notChore];
  assert.deepStrictEqual(cb.pickFor(tasks, 'alex', TODAY), [overdueLow.id, todayHigh.id, todayLow.id, undatedHigh.id, undatedMed.id]);
  // oldest breaks a tie in the same bucket and priority
  const a = chore({ priority: 'Low', createdAt: '2026-05-01' }), b = chore({ priority: 'Low', createdAt: '2026-03-01' });
  assert.deepStrictEqual(cb.pickFor([a, b], 'alex', TODAY), [b.id, a.id]);
});

test('each person gets only the chores they own or that are shared with them', () => {
  const both = chore(), alexOnly = chore({ sharedWith: [] }), pagOnly = chore({ owner: 'pag', sharedWith: [] }), other = chore({ owner: 'amy', sharedWith: [] });
  const tasks = [both, alexOnly, pagOnly, other];
  assert.deepStrictEqual(cb.pickFor(tasks, 'alex', TODAY).sort(), [both.id, alexOnly.id].sort());
  assert.deepStrictEqual(cb.pickFor(tasks, 'pag', TODAY).sort(), [both.id, pagOnly.id].sort());
});

test('a repeating chore already done today or due later is not picked', () => {
  const doneToday = chore({ type: 'recurring', frequency: 'Weekly (Thu)', nextDue: '2027-01-07', lastCompleted: TODAY });
  const due = chore({ type: 'recurring', frequency: 'Weekly (Thu)', nextDue: TODAY });
  assert.deepStrictEqual(cb.pickFor([doneToday, due], 'alex', TODAY), [due.id]);
});

test('picks are made once a day: nothing is added during the day, and a new day picks again', () => {
  const s = cb.emptyState(TODAY);
  const first = chore();
  const tasks = [first];
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [first.id]);
  const later = chore({ priority: 'High' });
  tasks.push(later);
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [first.id], 'a chore added during the day waits for tomorrow');
  assert.deepStrictEqual(ids(view(s, tasks, 'alex', '2027-01-01')), [later.id, first.id]);
});

test('picks drop at once when a chore is completed, untagged or stops being theirs', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore(), c = chore(), d = chore();
  const tasks = [a, b, c, d];
  assert.strictEqual(view(s, tasks, 'pag').rows.length, 4);
  completeIn(tasks, a.id);
  b.tags = [];
  c.sharedWith = [];
  assert.deepStrictEqual(ids(view(s, tasks, 'pag')), [d.id]);
});

test('claim race: first come first served; the board collapses; the other board loses it', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore();
  const tasks = [a, b];
  view(s, tasks, 'alex'); view(s, tasks, 'pag');
  assert.deepStrictEqual(cb.claim(s, tasks, 'pag', a.id, TODAY, x => (x === 'pag' ? 'Paige' : 'Alex')), { ok: true });
  const second = cb.claim(s, tasks, 'alex', a.id, TODAY, x => (x === 'pag' ? 'Paige' : 'Alex'));
  assert.deepStrictEqual(second, { status: 409, error: 'Already claimed by Paige.' });
  assert.deepStrictEqual([a.owner, a.sharedWith], ['pag', []]);
  assert.deepStrictEqual(s.prevAssign[a.id].owner, 'alex');
  assert.deepStrictEqual(s.prevAssign[a.id].sharedWith, ['pag']);
  const pb = view(s, tasks, 'pag');
  assert.deepStrictEqual([pb.claimed, ids(pb)], [a.id, [a.id]]);
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [b.id]);
  assert.match(cb.claim(s, tasks, 'pag', b.id, TODAY).error, /current chore first/);
});

test('unclaim restores the earlier assignment and brings back the other picks', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore(), c = chore();
  const tasks = [a, b, c];
  view(s, tasks, 'alex');
  cb.claim(s, tasks, 'alex', b.id, TODAY);
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [b.id]);
  completeIn(tasks, c.id);   // done elsewhere while claimed: must not come back
  assert.deepStrictEqual(cb.unclaim(s, tasks, 'alex', b.id), { ok: true });
  assert.deepStrictEqual([b.owner, b.sharedWith], ['alex', ['pag']]);
  assert.strictEqual(s.prevAssign[b.id], undefined);
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [a.id, b.id]);
  assert.match(cb.unclaim(s, tasks, 'alex', b.id).error, /haven.t claimed/);
});

test('a claimed repeating chore goes back to both people once completed, and the board hides until tomorrow', () => {
  const s = cb.emptyState(TODAY);
  const r = chore({ type: 'recurring', frequency: 'Weekly (Thu)', nextDue: TODAY });
  const other = chore();
  const tasks = [r, other];
  view(s, tasks, 'pag');
  cb.claim(s, tasks, 'pag', r.id, TODAY);
  completeIn(tasks, r.id);
  const b = view(s, tasks, 'pag');
  const back = tasks.find(t => t.id === r.id);
  assert.deepStrictEqual([back.owner, back.sharedWith], ['alex', ['pag']]);
  assert.deepStrictEqual([b.hidden, b.rows.length, b.hiddenUntil], [true, 0, '2027-01-01']);
  assert.strictEqual(s.prevAssign[r.id], undefined);
  assert.strictEqual(view(s, tasks, 'pag', '2027-01-01').hidden, false, 'shown again the next day');
});

test('a claimed one-off chore stays with the claimer: completing it removes it and hides the board', () => {
  const s = cb.emptyState(TODAY);
  const o = chore(), other = chore();
  const tasks = [o, other];
  view(s, tasks, 'alex');
  cb.claim(s, tasks, 'alex', o.id, TODAY);
  completeIn(tasks, o.id);
  const b = view(s, tasks, 'alex');
  assert.deepStrictEqual([b.hidden, b.rows.length], [true, 0]);
  assert.deepStrictEqual(Object.keys(s.prevAssign), []);
});

test('completing without claiming drops only that chore; the board stays', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore(), r = chore({ type: 'recurring', frequency: 'Daily', nextDue: TODAY });
  const tasks = [a, b, r];
  assert.strictEqual(view(s, tasks, 'alex').rows.length, 3);
  completeIn(tasks, a.id);
  completeIn(tasks, r.id);
  const v = view(s, tasks, 'alex');
  assert.deepStrictEqual([v.hidden, ids(v)], [false, [b.id]]);
  assert.strictEqual(r.owner, 'alex');
});

test('a claim still in force carries over to the next day', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore();
  const tasks = [a, b];
  view(s, tasks, 'alex');
  cb.claim(s, tasks, 'alex', a.id, TODAY);
  const next = view(s, tasks, 'alex', '2027-01-01');
  assert.deepStrictEqual([next.claimed, ids(next)], [a.id, [a.id]]);
  assert.deepStrictEqual(cb.unclaim(s, tasks, 'alex', a.id), { ok: true });
  assert.deepStrictEqual(ids(view(s, tasks, 'alex', '2027-01-01')).sort(), [a.id, b.id].sort());
});

test('claiming needs the chore on your board; unknown or someone else\'s chore is refused', () => {
  const s = cb.emptyState(TODAY);
  const mine = chore({ sharedWith: [] }), pags = chore({ owner: 'pag', sharedWith: [] });
  const tasks = [mine, pags];
  view(s, tasks, 'alex');
  assert.strictEqual(cb.claim(s, tasks, 'alex', 'nope', TODAY).status, 404);
  assert.deepStrictEqual(cb.claim(s, tasks, 'alex', pags.id, TODAY, () => 'Paige'), { status: 409, error: 'Already claimed by Paige.' });
});

test('withChoreTag, newChoreInput and the store file', () => {
  assert.deepStrictEqual(cb.withChoreTag(['blocked'], true), ['blocked', 'chore']);
  assert.deepStrictEqual(cb.withChoreTag(['chore', 'blocked'], false), ['blocked']);
  assert.deepStrictEqual(cb.withChoreTag(undefined, true), ['chore']);
  assert.deepStrictEqual(cb.newChoreInput({ name: 'Mop' }), { name: 'Mop', project: 'Chores', priority: 'Medium', type: 'backlog' });
  assert.strictEqual(cb.newChoreInput({ name: 'Mop', dueDate: TODAY }).type, 'scheduled');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chores-'));
  const store = { atomicWriteJson: (f, d) => fs.writeFileSync(f, JSON.stringify(d)) };
  const s = cb.create({ dataDir: dir, store });
  assert.deepStrictEqual(s.read(TODAY), cb.emptyState(TODAY));
  s.write({ date: TODAY, users: { alex: { picks: ['x'], claimed: null, hiddenUntil: null } }, prevAssign: {} });
  assert.deepStrictEqual(s.read(TODAY).users.alex.picks, ['x']);
});

test('msToMidnight lands just after the next Eastern midnight', () => {
  const at = new Date('2026-12-31T04:00:00Z');   // 23:00 EST on the 30th
  const ms = cb.msToMidnight(at);
  assert.ok(ms > 3600000 && ms < 3600000 + 10000, String(ms));
});

test('review fix: a claim dropped because Chore was unticked or the date moved puts the earlier assignment back (never tags)', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore({ type: 'scheduled', dueDate: TODAY }), c = chore();
  const tasks = [a, b, c];
  view(s, tasks, 'pag');
  cb.claim(s, tasks, 'pag', a.id, TODAY);
  a.tags = [];   // Chore unticked on the Tasks tab
  let v = view(s, tasks, 'pag');
  assert.deepStrictEqual([a.owner, a.sharedWith, a.tags, v.claimed], ['alex', ['pag'], [], null]);
  assert.strictEqual(s.prevAssign[a.id], undefined);
  assert.strictEqual(v.hidden, false);
  cb.claim(s, tasks, 'pag', b.id, TODAY);
  b.dueDate = '2027-03-01';   // moved into the future
  v = view(s, tasks, 'pag');
  assert.deepStrictEqual([b.owner, b.sharedWith, v.claimed, s.prevAssign[b.id]], ['alex', ['pag'], null, undefined]);
  assert.deepStrictEqual(ids(v), [c.id]);
});

test('review fix: a claimed chore that is deleted (not completed) just ends the claim; the board stays', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore();
  const tasks = [a, b];
  view(s, tasks, 'alex');
  cb.claim(s, tasks, 'alex', a.id, TODAY);
  tasks.splice(0, 1);
  cb.settle(s, tasks, TODAY, () => false);
  const v = view(s, tasks, 'alex');
  assert.deepStrictEqual([v.hidden, v.claimed, ids(v), Object.keys(s.prevAssign)], [false, null, [b.id], []]);
});

test('review fix: a completed repeating claim restores owner and sharedWith but not old tags', () => {
  const s = cb.emptyState(TODAY);
  const r = chore({ type: 'recurring', frequency: 'Daily', nextDue: TODAY, tags: ['chore', 'bob'] });
  const tasks = [r];
  view(s, tasks, 'pag');
  cb.claim(s, tasks, 'pag', r.id, TODAY);
  tasks[0].tags = ['chore'];
  completeIn(tasks, r.id);
  view(s, tasks, 'pag');
  assert.deepStrictEqual([tasks[0].owner, tasks[0].sharedWith, tasks[0].tags], ['alex', ['pag', 'bob'], ['chore']]);
});

test('review fix: Unclaim gives the chore back to the other person if it was one of their picks that day', () => {
  const s = cb.emptyState(TODAY);
  const a = chore(), b = chore(), c = chore();
  const tasks = [a, b, c];
  view(s, tasks, 'alex'); view(s, tasks, 'pag');
  cb.claim(s, tasks, 'pag', b.id, TODAY);
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [a.id, c.id]);
  cb.unclaim(s, tasks, 'pag', b.id);
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [a.id, b.id, c.id], 'back in its midnight place');
  completeIn(tasks, a.id);
  view(s, tasks, 'alex');
  cb.claim(s, tasks, 'pag', c.id, TODAY);
  cb.unclaim(s, tasks, 'pag', c.id);
  assert.deepStrictEqual(ids(view(s, tasks, 'alex')), [b.id, c.id], 'a chore done meanwhile does not come back');
});

test('review fix: an unreadable chore-board.json is kept aside, not overwritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chores-bad-'));
  fs.writeFileSync(path.join(dir, 'chore-board.json'), '{not json');
  const s = cb.create({ dataDir: dir, store: { atomicWriteJson: (f, d) => fs.writeFileSync(f, JSON.stringify(d)) } });
  const orig = console.error; console.error = () => {};
  try { assert.deepStrictEqual(s.read(TODAY), cb.emptyState(TODAY)); } finally { console.error = orig; }
  const bad = fs.readdirSync(dir).filter(f => f.startsWith('chore-board.json.bad-'));
  assert.strictEqual(bad.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, bad[0]), 'utf8'), '{not json');
});
