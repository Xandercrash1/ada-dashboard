'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { cancelJob, cancelSessionJob } = require('./job-cancel');

function running(id, sessionId) {
  const ctrl = { cancelled: false, kills: 0, kill() { this.kills++; } };
  return { id, sessionId, status: 'running', finishedAt: null, _ctrl: ctrl };
}

test('cancelSessionJob cancels and kills only that session\'s running job', () => {
  const a = running('j1', 's1'), b = running('j2', 's2');
  const jobs = new Map([['j1', a], ['j2', b]]);
  const active = new Map([['s1', 'j1'], ['s2', 'j2']]);
  cancelSessionJob('s1', jobs, active);
  assert.deepStrictEqual([a.status, a._ctrl.cancelled, a._ctrl.kills, typeof a.finishedAt], ['cancelled', true, 1, 'string']);
  assert.deepStrictEqual([b.status, b._ctrl.kills], ['running', 0]);
  assert.deepStrictEqual([...active], [['s2', 'j2']]);
});

test('cancelling nothing, or a finished job, changes nothing; a failing kill is swallowed', () => {
  assert.strictEqual(cancelSessionJob('none', new Map(), new Map()), undefined);
  const done = { ...running('j1', 's1'), status: 'done' };
  cancelJob(done, new Map());
  assert.deepStrictEqual([done.status, done._ctrl.kills], ['done', 0]);
  const bad = running('j2', 's2');
  bad._ctrl.kill = () => { throw new Error('gone'); };
  assert.strictEqual(cancelJob(bad, new Map()).status, 'cancelled');
});

// server.js starts a listener, so its wiring is checked in the source.
test('server.js wiring: delete and clear cancel the session job; delete of an unknown id is a 404', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const route = (start) => { const i = src.indexOf(start); assert.ok(i >= 0, start); return src.slice(i, src.indexOf('\n});', i)); };
  const del = route("app.delete('/api/agent/sessions/:id'");
  assert.ok(del.includes('status(404)') && del.includes('cancelSessionJob('));
  assert.ok(route("app.post('/api/agent/sessions/:id/clear'").includes('cancelSessionJob('));
  assert.ok(route("app.delete('/api/agent/jobs/:jobId'").includes('cancelJob(job, sessionActiveJob)'));
});
