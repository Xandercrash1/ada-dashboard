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

const say = (j, text = 'Okay.') => `${text}\nTASK: ${JSON.stringify(j)}`;

test('parseReply accepts the four outcomes and rejects the rest', () => {
  const r = K.parseReply(say({ next: 'reschedule', due: '2026-12-30', summary: 'Next week.' }));
  assert.deepStrictEqual(r.proposal, { next: 'reschedule', due: '2026-12-30', summary: 'Next week.' });
  assert.strictEqual(r.text, 'Okay.');
  for (const next of ['done', 'delete', 'pm']) assert.strictEqual(K.parseReply(say({ next, summary: 'x' })).proposal.next, next);
  assert.strictEqual(K.parseReply(say({ next: 'reschedule', summary: 'x' })).proposal, null);
  assert.strictEqual(K.parseReply(say({ next: 'reschedule', due: '2026-02-30', summary: 'x' })).proposal, null);
  assert.strictEqual(K.parseReply(say({ next: 'reschedule', due: 'tomorrow', summary: 'x' })).proposal, null);
  assert.strictEqual(K.parseReply(say({ next: 'rm -rf', summary: 'x' })).proposal, null);
  assert.strictEqual(K.parseReply(say({ next: 'done', summary: '' })).proposal, null);
  assert.strictEqual(K.parseReply('TASK: {not json}').proposal, null);
});

test('buildPrompt carries name, project, due date and notes', () => {
  const p = K.buildPrompt({ name: 'Watchdog', project: 'AdaTwo', dueDate: '2026-12-03', notes: 'mostly done' }, [{ role: 'alex', text: 'hi' }], '2026-12-23');
  for (const s of ['Watchdog', 'AdaTwo', '2026-12-03', 'mostly done', 'Alex: hi']) assert.ok(p.includes(s), s);
});

async function harness(replies) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-talk-'));
  const tasks = [{ id: 't1', name: 'Watchdog', project: 'AdaTwo', dueDate: '2026-12-03', notes: 'n', tags: ['alex'], priority: 'high' }];
  const todoStore = { readTasks: () => tasks, writeTasks: () => { throw new Error('must not write'); } };
  const runModel = async () => ({ text: replies.shift() });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { const u = req.get('x-user') || 'alex'; req.user = { username: u }; next(); });
  K.create({ todoStore, isAdminReq: (req) => req.user.username === 'alex', runModel, dataDir: dir }).mount(app);
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  servers.add(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, user = 'alex') => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-user': user }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { dir, tasks, call };
}

test('talk: Alex only, stores the session under task:<id>, never changes the task', async () => {
  const h = await harness([say({ next: 'done', summary: 'Already done.' })]);
  const before = JSON.stringify(h.tasks);
  assert.strictEqual((await h.call('GET', '/api/todo/tasks/t1/talk', undefined, 'amy')).status, 403);
  assert.strictEqual((await h.call('POST', '/api/todo/tasks/t1/talk', { message: 'hi' }, 'amy')).status, 403);
  assert.strictEqual((await h.call('GET', '/api/todo/tasks/nope/talk')).status, 404);
  assert.strictEqual((await h.call('POST', '/api/todo/tasks/t1/talk', { message: '  ' })).status, 400);
  const r = await h.call('POST', '/api/todo/tasks/t1/talk', { message: 'It was done on 12-03' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.proposal.next, 'done');
  assert.strictEqual(r.json.messages.length, 2);
  const g = await h.call('GET', '/api/todo/tasks/t1/talk');
  assert.strictEqual(g.json.proposal.next, 'done');
  const file = JSON.parse(fs.readFileSync(path.join(h.dir, 'decision-talks.json'), 'utf8'));
  assert.strictEqual(file['task:t1'].sessions.length, 1);
  assert.strictEqual(JSON.stringify(h.tasks), before);
});

test('a new message clears the old proposal', async () => {
  const h = await harness([say({ next: 'delete', summary: 'Drop it.' }), 'Hm, tell me more.']);
  await h.call('POST', '/api/todo/tasks/t1/talk', { message: 'delete?' });
  const r = await h.call('POST', '/api/todo/tasks/t1/talk', { message: 'wait' });
  assert.strictEqual(r.json.proposal, null);
});
