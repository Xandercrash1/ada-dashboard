const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createForum } = require('./forum');

test('a torn last line does not swallow the next reply', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-torn-'));
  try {
    const forum = createForum(root);
    forum.createThread('demo', { title: 'T', body: 'hello', author: 'alex' });
    const file = path.join(root, 'demo', '01.jsonl');
    fs.appendFileSync(file, '{"type":"post","id":"px","auth');   // torn, no newline
    const ev = forum.addPost('demo', 1, 'claude', 'good reply');
    const t = forum.readThread('demo', 1);
    assert.ok(t.posts.some((p) => p.id === ev.id && p.body === 'good reply'));
    assert.strictEqual(t.corruptLines, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a clean file gets no extra blank line', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-clean-'));
  try {
    const forum = createForum(root);
    forum.createThread('demo', { title: 'T', body: 'hello', author: 'alex' });
    forum.addPost('demo', 1, 'claude', 'ok');
    const text = fs.readFileSync(path.join(root, 'demo', '01.jsonl'), 'utf8');
    assert.ok(!text.includes('\n\n'));
    assert.strictEqual(forum.readThread('demo', 1).corruptLines, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
