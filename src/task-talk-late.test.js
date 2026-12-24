'use strict';
// fb-1798097687941: Talk it over uses the Eastern date, shows nextDue, and keeps a repeating task inside its end date.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const K = require('./task-talk');

const servers = new Set();
test.after(() => { for (const s of servers) { s.closeAllConnections(); if (s.listening) s.close(); } });

async function harness(task, reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-talk-late-'));
  const state = { tasks: [task], prompts: [], tickets: [] };
  const todoStore = { readTasks: () => state.tasks.map((t) => ({ ...t })), writeTasks: (t) => { state.tasks = t; }, withLock: (fn) => fn() };
  const tickets = { create: (f) => { state.tickets.push(f); return { item: { id: 'fb-9' } }; } };
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { username: 'alex' }; next(); });
  // 2026-12-25 01:00 UTC is 20:00 on 12-24 in Eastern time
  K.create({ todoStore, tickets, isAdminReq: () => true, dataDir: dir, clock: () => new Date('2026-12-25T01:00:00Z'),
    runModel: async ({ prompt }) => { state.prompts.push(prompt); return { text: reply }; } }).mount(app);
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  servers.add(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, body) => {
    const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { state, call };
}
const say = (j) => `Okay.\nTASK: ${JSON.stringify(j)}`;

test('prompt uses the Eastern date and shows a repeating task\'s nextDue', async () => {
  const h = await harness({ id: 't1', type: 'recurring', name: 'Laundry', project: 'Home', nextDue: '2026-12-20', frequency: 'Daily' }, say({ next: 'done', summary: 'x' }));
  const r = await h.call('/api/todo/tasks/t1/talk', { message: 'late, sorry' });
  assert.strictEqual(r.status, 200);
  assert.ok(h.state.prompts[0].includes('Today: 2026-12-24'), h.state.prompts[0]);
  assert.ok(!h.state.prompts[0].includes('2026-12-25'));
  assert.ok(h.state.prompts[0].includes('Due date: 2026-12-20'));
});

test('hand-off note is stamped with the Eastern date', async () => {
  const h = await harness({ id: 't1', type: 'scheduled', name: 'Watchdog', project: 'X', dueDate: '2026-12-03' }, say({ next: 'pm', summary: 'needs work' }));
  const p = (await h.call('/api/todo/tasks/t1/talk', { message: 'hand it over' })).json.proposal;
  const s = await h.call('/api/todo/tasks/t1/talk/save', { confirm: true, proposalAt: p.at });
  assert.strictEqual(s.status, 200);
  assert.ok(h.state.tasks[0].notes.startsWith('[talk] 2026-12-24:'), h.state.tasks[0].notes);
});

test('reschedule of a repeating task past its end date is refused', async () => {
  const h = await harness({ id: 't1', type: 'recurring', name: 'Laundry', project: 'Home', nextDue: '2026-12-20', frequency: 'Daily', endDate: '2026-12-31' }, say({ next: 'reschedule', due: '2027-01-05', summary: 'later' }));
  const p = (await h.call('/api/todo/tasks/t1/talk', { message: 'push it' })).json.proposal;
  const s = await h.call('/api/todo/tasks/t1/talk/save', { confirm: true, proposalAt: p.at });
  assert.strictEqual(s.status, 400);
  assert.strictEqual(h.state.tasks[0].nextDue, '2026-12-20');
});
