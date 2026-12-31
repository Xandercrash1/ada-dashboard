'use strict';
// The chore board's routes (chore-board.js createApi, mounted by server.js) and its role-wall entry.
// Each test runs against a temp todo store; the account comes from x-user / x-role headers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chore-routes-'));
process.env.TODO_DATA_DIR = dir;
const express = require('express');
const store = require('./todo-store');
const engine = require('./todo-engine');
const sharing = require('./sharing');
const validate = require('./todo-validate');
const cb = require('./chore-board');

const servers = new Set();
test.after(() => { for (const s of servers) { s.closeAllConnections(); if (s.listening) s.close(); } });

const TODAY = engine.todayString();
let n = 0;
const chore = (over = {}) => ({ id: `t${++n}`, name: `Chore ${n}`, type: 'backlog', project: 'Chores', priority: 'Medium', notes: '', tags: ['chore'], owner: 'alex', sharedWith: ['pag'], added: '2026-01-01', createdAt: `2026-01-${String(n).padStart(2, '0')}T00:00:00Z`, ...over });

async function harness(tasks) {
  store.writeTasks(tasks);
  store.writeCompleted([]);
  fs.rmSync(path.join(dir, 'chore-board.json'), { force: true });
  const automation = require('./task-automation').create({ store, engine, sharing, dataDir: dir });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { username: req.get('x-user') || 'alex', role: req.get('x-role') || 'admin' }; next(); });
  const api = cb.createApi({ store, automation, validate, dataDir: dir, ownerName: (req) => req.user.username, roleOf: (req) => req.user.role,
    nameOf: (x) => ({ alex: 'Alex', pag: 'Paige' }[x] || x), users: () => ['alex', 'pag'] });
  api.mount(app);
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  servers.add(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const as = (user, role) => async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-user': user, 'x-role': role }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { api, alex: as('alex', 'admin'), pag: as('pag', '303'), guest: as('gus', 'guest'), task: (id) => store.readTasks().find(t => t.id === id) };
}
const ids = (board) => board.rows.map(r => r.id);

test('role wall: 303 reaches exactly the chore paths; server.js checks them after refusing guests', () => {
  for (const [m, p] of [['GET', '/api/chores/board'], ['POST', '/api/chores'], ['POST', '/api/chores/t1/claim'], ['POST', '/api/chores/t1/unclaim'], ['POST', '/api/chores/t1/complete']]) assert.strictEqual(cb.wallAllows(m, p), true, `${m} ${p}`);
  for (const [m, p] of [['POST', '/api/chores/board'], ['GET', '/api/chores'], ['DELETE', '/api/chores/t1'], ['POST', '/api/chores/t1/delete'], ['POST', '/api/chores/a/b/claim'], ['GET', '/api/chores/t1/claim']]) assert.strictEqual(cb.wallAllows(m, p), false, `${m} ${p}`);
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const fn = src.slice(src.indexOf('function authorizeRole('), src.indexOf("app.get('/api/me',"));
  const guestEnd = fn.indexOf("if (u.role === 'guest')");
  const wall = fn.indexOf('choreBoard.wallAllows(m, p)');
  assert.ok(guestEnd > 0 && wall > guestEnd, 'the chore line comes after the guest block, so guests never reach it');
  assert.doesNotMatch(fn.slice(guestEnd, fn.indexOf('return deny();\n  }', guestEnd)), /chores/, 'the guest block does not list chore paths');
  assert.match(src, /choreApi\.mount\(app\)/);
  assert.match(src, /choreApi\.startMidnightTimer\(\)/);
});

test('guests are refused by the routes too; 303 and admin get their own boards', async () => {
  const h = await harness([chore(), chore({ owner: 'pag', sharedWith: [] }), chore({ sharedWith: [] })]);
  assert.strictEqual((await h.guest('GET', '/api/chores/board')).status, 403);
  assert.strictEqual((await h.guest('POST', '/api/chores', { name: 'x' })).status, 403);
  const p = await h.pag('GET', '/api/chores/board');
  const a = await h.alex('GET', '/api/chores/board');
  assert.strictEqual(p.status, 200);
  assert.deepStrictEqual(ids(p.json), ['t1', 't2']);
  assert.deepStrictEqual(ids(a.json), ['t1', 't3'], 'an admin sees only chores assigned to them, not everything');
  assert.strictEqual(a.json.date, TODAY);
});

test('claim race over HTTP, then unclaim restores the earlier assignment', async () => {
  const h = await harness([chore(), chore()]);
  const [t1] = ['t4'];
  await h.alex('GET', '/api/chores/board'); await h.pag('GET', '/api/chores/board');
  const first = await h.pag('POST', `/api/chores/${t1}/claim`);
  assert.strictEqual(first.status, 200);
  assert.deepStrictEqual([first.json.board.claimed, ids(first.json.board)], [t1, [t1]]);
  const second = await h.alex('POST', `/api/chores/${t1}/claim`);
  assert.deepStrictEqual([second.status, second.json.error], [409, 'Already claimed by Paige.']);
  assert.deepStrictEqual(ids(second.json.board), ['t5']);
  assert.deepStrictEqual([h.task(t1).owner, h.task(t1).sharedWith], ['pag', []]);
  assert.strictEqual((await h.alex('POST', `/api/chores/${t1}/complete`)).status, 409, 'the other person can\'t complete a claimed chore from the board');
  const back = await h.pag('POST', `/api/chores/${t1}/unclaim`);
  assert.strictEqual(back.status, 200);
  assert.deepStrictEqual(ids(back.json.board), ['t4', 't5']);
  assert.deepStrictEqual([h.task(t1).owner, h.task(t1).sharedWith], ['alex', ['pag']]);
});

test('complete goes through the normal completion path: repeating rolls forward and goes back to both; board hides', async () => {
  const h = await harness([chore({ type: 'recurring', frequency: 'Daily', nextDue: TODAY, skippable: false, added: null }), chore()]);
  await h.pag('GET', '/api/chores/board');
  await h.pag('POST', '/api/chores/t6/claim');
  const done = await h.pag('POST', '/api/chores/t6/complete');
  assert.strictEqual(done.status, 200);
  const t = h.task('t6');
  assert.deepStrictEqual([t.lastCompleted, t.nextDue > TODAY, t.owner, t.sharedWith], [TODAY, true, 'alex', ['pag']]);
  assert.deepStrictEqual([done.json.board.hidden, done.json.board.rows.length], [true, 0]);
  assert.strictEqual((await h.pag('POST', '/api/chores/t7/claim')).status, 409, 'done for today');
});

test('complete without claiming drops just that chore and logs a one-off to history', async () => {
  const h = await harness([chore(), chore()]);
  await h.alex('GET', '/api/chores/board');
  const done = await h.alex('POST', '/api/chores/t8/complete');
  assert.strictEqual(done.status, 200);
  assert.deepStrictEqual([done.json.board.hidden, ids(done.json.board)], [false, ['t9']]);
  assert.strictEqual(h.task('t8'), undefined);
  assert.strictEqual(store.readCompleted()[0].taskId, 't8');
});

test('create chore: tagged, owner alex shared with pag, not added to today\'s picks', async () => {
  const h = await harness([chore()]);
  await h.pag('GET', '/api/chores/board');
  const r = await h.pag('POST', '/api/chores', { name: 'Mop the floor', dueDate: TODAY });
  assert.strictEqual(r.status, 201);
  const t = store.readTasks().find(x => x.name === 'Mop the floor');
  assert.deepStrictEqual([t.tags, t.owner, t.sharedWith, t.type, t.dueDate], [['chore'], 'alex', ['pag'], 'scheduled', TODAY]);
  assert.deepStrictEqual(ids(r.json.board), ['t10']);
  assert.strictEqual((await h.pag('POST', '/api/chores', { name: '' })).status, 400);
  const undated = await h.alex('POST', '/api/chores', { name: 'Dust' });
  assert.strictEqual(store.readTasks().find(x => x.name === 'Dust').type, 'backlog', undated.json.error);
});

test('the midnight roll makes picks for every chore user', async () => {
  const h = await harness([chore()]);
  h.api.rollAll();
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'chore-board.json'), 'utf8'));
  assert.deepStrictEqual([s.date, s.users.alex.picks, s.users.pag.picks], [TODAY, ['t11'], ['t11']]);
});

test('review fix: a claim writes the board (with prevAssign) before the task changes hands', async () => {
  const h = await harness([chore()]);
  await h.pag('GET', '/api/chores/board');
  const order = [];
  const realTasks = store.writeTasks, realJson = store.atomicWriteJson;
  store.writeTasks = (t) => { order.push('tasks'); return realTasks(t); };
  store.atomicWriteJson = (f, d) => { if (f.endsWith('chore-board.json')) order.push(d.prevAssign && d.prevAssign.t12 ? 'board+prev' : 'board'); return realJson(f, d); };
  try { assert.strictEqual((await h.pag('POST', '/api/chores/t12/claim')).status, 200); } finally { store.writeTasks = realTasks; store.atomicWriteJson = realJson; }
  assert.deepStrictEqual(order, ['board+prev', 'tasks']);
});
