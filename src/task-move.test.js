// "Move to" route (src/task-move.js) and its client date math (public/task-move.js). fb-1796873579826.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const engine = require('./todo-engine');
const sharing = require('./sharing');
const client = require('../public/task-move.js');

function setup(tasks, user) {
  let data = JSON.parse(JSON.stringify(tasks));
  const store = { readTasks: () => data, writeTasks: (t) => { data = t; }, withLock: (fn) => fn() };
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.user = user || { username: 'alex', role: 'admin' }; next(); });
  require('./task-move').create({ app, store, engine, sharing, view: (t) => ({ ...t }) });
  return { app, get: () => data };
}
function post(app, url, body) {
  return new Promise((resolve) => {
    const srv = http.createServer(app).listen(0, '127.0.0.1', () => {
      const req = http.request({ host: '127.0.0.1', port: srv.address().port, path: url, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
        let b = ''; res.on('data', (c) => { b += c; });
        res.on('end', () => { srv.close(); resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }); });
      });
      req.end(JSON.stringify(body));
    });
  });
}
const one = { id: 'a', type: 'scheduled', name: 'A', project: 'Chores', dueDate: '2026-12-01', priority: 'Low', updatedAt: '2026-01-01T00:00:00Z' };
const rep = { id: 'r', type: 'recurring', name: 'R', project: 'Chores', frequency: 'Weekly (Wed)', nextDue: '2026-12-02', endDate: '2027-01-31', devices: ['adaone'], skippable: true };

test('moves a one-off task: only dueDate changes, updatedAt moves', async () => {
  const s = setup([one]);
  const r = await post(s.app, '/api/todo/tasks/a/move', { date: '2026-12-15' });
  assert.strictEqual(r.status, 200);
  const t = s.get()[0];
  assert.strictEqual(t.dueDate, '2026-12-15');
  assert.deepStrictEqual({ ...t, dueDate: one.dueDate, updatedAt: one.updatedAt }, one);
  assert.notStrictEqual(t.updatedAt, one.updatedAt);
});

test('moves a repeating task: nextDue only; frequency, endDate, devices untouched', async () => {
  const s = setup([rep]);
  const r = await post(s.app, '/api/todo/tasks/r/move', { date: '2026-12-09' });
  assert.strictEqual(r.status, 200);
  const t = s.get()[0];
  assert.strictEqual(t.nextDue, '2026-12-09');
  assert.strictEqual(t.frequency, 'Weekly (Wed)'); assert.strictEqual(t.endDate, '2027-01-31');
  assert.deepStrictEqual(t.devices, ['adaone']); assert.strictEqual(t.dueDate, undefined);
});

test('a repeating task cannot be moved past its end date', async () => {
  const s = setup([rep]);
  const r = await post(s.app, '/api/todo/tasks/r/move', { date: '2027-02-01' });
  assert.strictEqual(r.status, 400); assert.match(r.body.error, /end date \(2027-01-31\)/);
  assert.strictEqual(s.get()[0].nextDue, '2026-12-02');
  assert.strictEqual((await post(s.app, '/api/todo/tasks/r/move', { date: '2027-01-31' })).status, 200);
});

test('a task the full validator would refuse can still be moved', async () => {
  const s = setup([{ ...one, devices: 'adaone,mac', priority: 'urgent!!' }]);
  const r = await post(s.app, '/api/todo/tasks/a/move', { date: '2026-12-20' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(s.get()[0].devices, 'adaone,mac');
  assert.strictEqual(s.get()[0].dueDate, '2026-12-20');
});

test('bad dates are refused with 400 and nothing changes', async () => {
  const s = setup([one]);
  for (const date of ['2026-02-30', '2026-13-01', '12/15/2026', '2026-12-5', '', null, 20261215, undefined, '2026-12-15T00:00:00Z']) {
    const r = await post(s.app, '/api/todo/tasks/a/move', { date });
    assert.strictEqual(r.status, 400, String(date));
  }
  assert.strictEqual((await post(s.app, '/api/todo/tasks/a/move', {})).status, 400);
  assert.strictEqual(s.get()[0].dueDate, '2026-12-01');
});

test('unknown id is 404; a task with no date (backlog) is 400', async () => {
  const s = setup([{ id: 'b', type: 'backlog', name: 'B', project: 'Chores', added: '2026-01-01' }]);
  assert.strictEqual((await post(s.app, '/api/todo/tasks/nope/move', { date: '2026-12-15' })).status, 404);
  assert.strictEqual((await post(s.app, '/api/todo/tasks/b/move', { date: '2026-12-15' })).status, 400);
});

test('someone who cannot see or edit the task is refused; the owner and someone it is shared with can move it', async () => {
  const mine = { ...one, owner: 'alex', sharedWith: [] };
  const other = setup([mine], { username: 'sam', role: '303' });
  assert.strictEqual((await post(other.app, '/api/todo/tasks/a/move', { date: '2026-12-15' })).status, 404);
  assert.strictEqual(other.get()[0].dueDate, '2026-12-01');
  const shared = setup([{ ...mine, sharedWith: ['sam'] }], { username: 'sam', role: '303' });
  assert.strictEqual((await post(shared.app, '/api/todo/tasks/a/move', { date: '2026-12-15' })).status, 200);
  const own = setup([{ ...mine, owner: 'sam' }], { username: 'sam', role: '303' });
  assert.strictEqual((await post(own.app, '/api/todo/tasks/a/move', { date: '2026-12-15' })).status, 200);
});

test('server.js lets POST /move through the task gate and the route is registered', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'server.js'), 'utf8');
  assert.match(src, /require\('\.\/task-move'\)\.create\(/);
  assert.match(src, /tasks\\\/\(\[\^\/\]\+\)\(\\\/complete\|\\\/move\|\\\/reopen\)\?\$/);
});

test('client: Tomorrow, Next weekday and Next week', () => {
  const c = (d) => Object.fromEntries(client.choices(d).map(x => [x.label, x.date]));
  // 2026-12-09 is a Wednesday
  assert.deepStrictEqual(c('2026-12-09'), { Tomorrow: '2026-12-10', 'Next weekday': '2026-12-10', 'Next week': '2026-12-16' });
  assert.strictEqual(c('2026-12-11')['Next weekday'], '2026-12-14');   // Fri -> Mon
  assert.strictEqual(c('2026-12-12')['Next weekday'], '2026-12-14');   // Sat -> Mon
  assert.strictEqual(c('2026-12-12').Tomorrow, '2026-12-13');
  assert.strictEqual(c('2026-12-13')['Next weekday'], '2026-12-14');   // Sun -> Mon
  assert.strictEqual(c('2026-12-28')['Next week'], '2027-01-04');      // across the year
});
