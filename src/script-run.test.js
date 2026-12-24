'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { runScript, MAX_OUTPUT_CHARS } = require('./script-run');

// Collects every reply, waiting a little after the first so a second one would be seen.
function run(script, args) {
  return new Promise(resolve => {
    const replies = [];
    runScript(script, args, r => {
      replies.push(r);
      if (replies.length === 1) setTimeout(() => resolve(replies), 200);
    });
  });
}

// A killed process may linger as a zombie until it is reaped.
function alive(pid) {
  try { return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
}

test('a hung script times out and its whole process group is killed', async () => {
  const replies = await run({ command: 'sleep 5 & echo $!; wait', timeoutMs: 1000 });
  assert.strictEqual(replies.length, 1);
  const r = replies[0];
  assert.deepStrictEqual([r.success, r.timedOut], [false, true]);
  assert.match(r.stderr, /timed out after 1s/);
  assert.ok(r.durationMs < 4000);
  const pid = Number(r.stdout.trim());
  assert.ok(pid > 0);
  assert.strictEqual(alive(pid), false);
});

test('a file script that hangs times out too', async () => {
  const [r] = await run({ cmd: 'tail', file: __filename, defaultArgs: ['-f'], timeoutMs: 500 });
  assert.deepStrictEqual([r.success, r.timedOut], [false, true]);
});

test('a nonexistent cmd gets exactly one reply', async () => {
  const replies = await run({ cmd: 'no-such-command-here', file: __filename });
  assert.strictEqual(replies.length, 1);
  assert.strictEqual(replies[0].success, false);
  assert.match(replies[0].error, /ENOENT/);
});

test('a broken registry entry replies with an error instead of throwing', async () => {
  const replies = await run({ cmd: 'sh' });
  assert.strictEqual(replies.length, 1);
  assert.strictEqual(replies[0].success, false);
});

test('normal scripts report their output as before', async () => {
  const [ok] = await run({ command: 'echo out; echo err >&2' });
  assert.deepStrictEqual([ok.success, ok.stdout, ok.stderr], [true, 'out\n', 'err\n']);
  const [bad] = await run({ command: 'exit 3' });
  assert.deepStrictEqual([bad.success, bad.stderr], [false, 'Command failed: exit 3\n']);
  const [file] = await run({ cmd: 'echo', file: __filename, defaultArgs: ['x'] });
  assert.deepStrictEqual([file.success, file.exitCode, file.stdout], [true, 0, `${__filename} x\n`]);
});

test('very large output is truncated', async () => {
  const [r] = await run({ command: `head -c ${MAX_OUTPUT_CHARS + 5000} /dev/zero | tr '\\0' a` });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.stdout, `${'a'.repeat(MAX_OUTPUT_CHARS)}\n[output truncated]`);
});

test('a second run of the same id is refused while one is running, then allowed', async () => {
  const slow = { id: 'dup-slow', command: 'sleep 1' };
  const first = run(slow);
  const [second] = await run(slow);
  assert.deepStrictEqual([second.success, second.alreadyRunning, second.error], [false, true, 'Already running']);
  const [r1] = await first;
  assert.strictEqual(r1.success, true);
  const [again] = await run({ id: 'dup-slow', command: 'echo hi' });
  assert.strictEqual(again.success, true);
});

test('a timeout frees the id', async () => {
  const [t] = await run({ id: 'dup-timeout', command: 'sleep 5', timeoutMs: 300 });
  assert.strictEqual(t.timedOut, true);
  const [ok] = await run({ id: 'dup-timeout', command: 'echo ok' });
  assert.strictEqual(ok.success, true);
});

test('allowParallel opts out of the check', async () => {
  const s = { id: 'dup-par', command: 'sleep 1', allowParallel: true };
  const first = run(s);
  const [second] = await run(s);
  assert.strictEqual(second.alreadyRunning, undefined);
  await first;
});

// server.js starts a listener, so its wiring is checked in the source.
test('server.js wiring: /api/scripts/run uses runScript', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const i = src.indexOf("app.post('/api/scripts/run'");
  assert.ok(i >= 0);
  assert.ok(src.slice(i, src.indexOf('\n});', i)).includes('runScript(selected, customArgs'));
});
