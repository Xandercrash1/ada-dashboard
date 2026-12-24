'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const K = require('./task-talk');

const servers = new Set();
test.after(() => { for (const s of servers) { s.closeAllConnections(); if (s.listening) s.close(); } });

const say = (j) => `Okay.\nTASK: ${JSON.stringify(j)}`;

async function harness(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-talk-save-'));
  const state = { tasks: [{ id: 't1', type: 'scheduled', name: 'Watchdog', project: 'AdaTwo', dueDate: '2026-12-03', notes: 'n', tags: ['alex'], priority: 'high' }], writes: 0, completed: [], tickets: [] };
  const todoStore = {
    readTasks: () => state.tasks.map((t) => ({ ...t })),
    writeTasks: (t) => { state.tasks = t; state.writes++; },
    withLock: (fn) => fn(),
  };
  const automation = { completeLocked: (tasks, t) => { state.completed.push(t.id); state.tasks = tasks.filter((x) => x.id !== t.id); return { status: 200, body: { completedEntry: {} } }; } };
  const tickets = { create: (f) => { state.tickets.push(f); return { item: { id: 'fb-9' }, outcome: 'created' }; } };
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { username: req.get('x-user') || 'alex' }; next(); });
  K.create({ todoStore, tickets, automation, isAdminReq: (req) => req.user.username === 'alex', runModel: async () => ({ text: reply }), dataDir: dir }).mount(app);
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  servers.add(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, user = 'alex') => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-user': user }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const talk = async () => (await call('POST', '/api/todo/tasks/t1/talk', { message: 'decide' })).json.proposal;
  return { dir, state, call, talk };
}
const SAVE = '/api/todo/tasks/t1/talk/save';

test('nothing changes without a proposal, the matching proposalAt, or confirm', async () => {
  const h = await harness(say({ next: 'done', summary: 'Done already.' }));
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, proposalAt: 'x' })).status, 409);   // no talk yet
  const p = await h.talk();
  assert.strictEqual((await h.call('POST', SAVE, { proposalAt: p.at })).status, 400);
  assert.strictEqual((await h.call('POST', SAVE, { confirm: 'yes', proposalAt: p.at })).status, 400);
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, proposalAt: 'other' })).status, 409);
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, proposalAt: p.at }, 'amy')).status, 403);
  assert.strictEqual(h.state.writes, 0);
  assert.deepStrictEqual(h.state.completed, []);
  assert.strictEqual(h.state.tasks.length, 1);
});

test('reschedule changes only the due date, validates Alex\'s date, and can be applied once', async () => {
  const h = await harness(say({ next: 'reschedule', due: '2026-12-30', summary: 'Next week.' }));
  const p = await h.talk();
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, proposalAt: p.at, due: '2026-02-30' })).status, 400);
  assert.strictEqual(h.state.writes, 0);
  const r = await h.call('POST', SAVE, { confirm: true, proposalAt: p.at, due: '2027-01-05' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.due, '2027-01-05');
  const t = h.state.tasks[0];
  assert.strictEqual(t.dueDate, '2027-01-05');
  assert.deepStrictEqual(t.tags, ['alex']);
  assert.strictEqual(t.priority, 'high');
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, proposalAt: p.at })).status, 409);   // already saved
  assert.strictEqual(h.state.writes, 1);
});

test('done goes through the completion path', async () => {
  const h = await harness(say({ next: 'done', summary: 'It was finished.' }));
  const p = await h.talk();
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, proposalAt: p.at })).status, 200);
  assert.deepStrictEqual(h.state.completed, ['t1']);
});

test('delete needs its own tap', async () => {
  const h = await harness(say({ next: 'delete', summary: 'Not needed.' }));
  const p = await h.talk();
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, proposalAt: p.at })).status, 400);
  assert.strictEqual(h.state.tasks.length, 1);
  assert.strictEqual((await h.call('POST', SAVE, { confirm: true, deleteConfirm: true, proposalAt: p.at })).status, 200);
  assert.strictEqual(h.state.tasks.length, 0);
});

test('pm adds a [talk] note and a pm-stage ticket with source talk', async () => {
  const h = await harness(say({ next: 'pm', summary: 'Needs investigation.' }));
  const p = await h.talk();
  const r = await h.call('POST', SAVE, { confirm: true, proposalAt: p.at });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.ticketId, 'fb-9');
  assert.strictEqual(h.state.tickets.length, 1);
  const f = h.state.tickets[0];
  assert.strictEqual(f.stage, 'pm'); assert.strictEqual(f.source, 'talk'); assert.strictEqual(f.type, 'improvement');
  assert.ok(f.body.includes('Needs investigation.') && f.body.includes('task:t1'));
  assert.ok(h.state.tasks[0].notes.includes('[talk]') && h.state.tasks[0].notes.startsWith('n\n'));
  const file = JSON.parse(fs.readFileSync(path.join(h.dir, 'decision-talks.json'), 'utf8'));
  assert.ok(file['task:t1'].sessions[0].saved);
});
