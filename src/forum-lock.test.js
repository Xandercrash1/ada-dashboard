'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createForum } = require('./forum');

const FORUM_JS = path.join(__dirname, 'forum.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'forum-lock-'));

// Runs one action in a separate process; prints "ok" or the error status.
function worker(root, action) {
  const code = `
    const { createForum } = require(${JSON.stringify(FORUM_JS)});
    const f = createForum(${JSON.stringify(root)});
    try {
      ${action}
      console.log('ok');
    } catch (e) { console.log(String(e.status || e.message)); }`;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', reject);
    p.on('close', () => resolve(out.trim()));
  });
}

const events = (root, nn = 1) => fs.readFileSync(path.join(root, 'p', `${String(nn).padStart(2, '0')}.jsonl`), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('double close from several processes gives exactly one close event', async () => {
  const root = tmp();
  createForum(root).createThread('p', { title: 'T', body: 'b' });
  const res = await Promise.all(Array.from({ length: 6 }, () => worker(root, `f.closeThread('p', 1, 'alex', 'x');`)));
  assert.strictEqual(res.filter((r) => r === 'ok').length, 1);
  assert.strictEqual(res.filter((r) => r === '409').length, 5);
  assert.strictEqual(events(root).filter((e) => e.type === 'close').length, 1);
});

test('no post lands after a close', async () => {
  const root = tmp();
  createForum(root).createThread('p', { title: 'T', body: 'b' });
  const jobs = [];
  for (let i = 0; i < 8; i++) jobs.push(worker(root, `f.addPost('p', 1, 'alex', 'r${i}');`));
  jobs.push(worker(root, `f.closeThread('p', 1, 'alex', 'x');`));
  for (let i = 8; i < 16; i++) jobs.push(worker(root, `f.addPost('p', 1, 'alex', 'r${i}');`));
  const res = await Promise.all(jobs);
  assert.ok(res.every((r) => r === 'ok' || r === '409'), res.join(','));
  const evs = events(root);
  const closeAt = evs.findIndex((e) => e.type === 'close');
  assert.ok(closeAt > 0);
  assert.ok(evs.slice(closeAt + 1).every((e) => e.type !== 'post'), 'a post landed after the close');
  assert.strictEqual(evs.filter((e) => e.type === 'post').length, res.filter((r) => r === 'ok').length - 1);
});

test('answerIfPending and submitBatch do not deadlock on the lock', () => {
  const f = createForum(tmp());
  f.createThread('p', { title: 'T', body: 'b' });
  f.createThread('p', { title: 'U', body: 'b' });
  const r = f.submitBatch('p', [{ nn: 1, body: 'hi' }, { nn: 2, body: 'bye CLOSED' }]);
  assert.deepStrictEqual(r.closed, [2]);
  assert.strictEqual(f.answerIfPending('p', 1, 'answer').author, 'claude');
  assert.throws(() => f.answerIfPending('p', 1, 'again'), { status: 409 });
  assert.throws(() => f.addPost('p', 2, 'alex', 'late'), { status: 409 });
  assert.strictEqual(f.reopenThread('p', 2, 'alex').type, 'reopen');
});
