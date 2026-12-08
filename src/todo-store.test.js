// Tests for todo-store.js's cross-process lock. Run: node --test src/todo-store.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// Point the store at a temp directory before loading it, so the real data/ is never touched.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-store-test-'));
process.env.TODO_DATA_DIR = DIR;
const store = require('./todo-store');

test('the store uses the TODO_DATA_DIR override', () => {
  assert.strictEqual(store.DATA_DIR, DIR);
  assert.strictEqual(path.dirname(store.LOCK_FILE), DIR);
});

test('releaseLock leaves another process\'s lock alone', () => {
  store.acquireLock();
  // Simulate our lock being reclaimed and taken by another process.
  fs.writeFileSync(store.LOCK_FILE, '424242-other-owner');
  store.releaseLock();
  assert.strictEqual(fs.readFileSync(store.LOCK_FILE, 'utf8'), '424242-other-owner');
  fs.unlinkSync(store.LOCK_FILE);
});

test('withLock removes its own lock afterwards', () => {
  assert.strictEqual(store.withLock(() => 'ran'), 'ran');
  assert.ok(!fs.existsSync(store.LOCK_FILE));
});

test('a fresh lock held by someone else is waited for, not stolen', () => {
  fs.writeFileSync(store.LOCK_FILE, '424242-live-owner');
  assert.throws(() => store.withLock(() => 'ran'), /Timed out/);
  assert.strictEqual(fs.readFileSync(store.LOCK_FILE, 'utf8'), '424242-live-owner');
  fs.unlinkSync(store.LOCK_FILE);
});

test('a stale lock is reclaimed', () => {
  fs.writeFileSync(store.LOCK_FILE, '999999-crashed-owner');
  const old = (Date.now() - store.LOCK_STALE_MS - 5000) / 1000;
  fs.utimesSync(store.LOCK_FILE, old, old);
  assert.strictEqual(store.withLock(() => 'ran'), 'ran');
  assert.ok(!fs.existsSync(store.LOCK_FILE), 'lock released afterwards');
  assert.deepStrictEqual(fs.readdirSync(DIR).filter((f) => f.includes('.stale-')), [], 'no stale leftovers');
});

test('4 processes x 50 creates through withLock lose no task', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-store-race-'));
  const storePath = path.join(__dirname, 'todo-store.js');
  const script = `
    const store = require(${JSON.stringify(storePath)});
    const who = process.argv[1];
    for (let i = 0; i < 50; i++) {
      store.withLock(() => {
        const tasks = store.readTasks();
        tasks.push({ id: who + '-' + i, name: 'task ' + i });
        store.writeTasks(tasks);
      });
    }`;
  const run = (who) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script, who], { env: { ...process.env, TODO_DATA_DIR: dir }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`child ${who} exited ${code}: ${err}`))));
  });
  await Promise.all(['a', 'b', 'c', 'd'].map(run));
  const tasks = JSON.parse(fs.readFileSync(path.join(dir, 'todo_tasks.json'), 'utf8'));
  assert.strictEqual(tasks.length, 200);
  assert.strictEqual(new Set(tasks.map((t) => t.id)).size, 200);
  assert.ok(!fs.existsSync(path.join(dir, '.todo.lock')));
});
