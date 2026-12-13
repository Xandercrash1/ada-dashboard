const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// backupsNotes lives in the page itself; pull its source out and evaluate it.
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const source = html.match(/^ {4}function backupsNotes\([\s\S]*?^ {4}\}/m);
const backupsNotes = new Function(`${source && source[0]}; return backupsNotes;`)();

const now = Date.parse('2026-12-12T12:00:00Z');
const hoursAgo = (h) => new Date(now - h * 3600000).toISOString();
const ok = (h) => ({ at: hoursAgo(h), ok: true, text: 'ok' });

test('fresh drive copy and run: nothing highlighted', () => {
  const n = backupsNotes({ drive: ok(8), lastRun: ok(8) }, now);
  assert.deepStrictEqual(n, [{ warn: false, text: 'Google Drive copy: worked, 8 hours ago' }]);
});

test('5-day-old drive copy warns', () => {
  const n = backupsNotes({ drive: ok(120), lastRun: ok(8) }, now);
  assert.deepStrictEqual(n, [{ warn: true, text: 'No Drive copy for 5 days' }]);
});

test('failed drive copy warns', () => {
  const n = backupsNotes({ drive: { at: hoursAgo(5), ok: false, text: 'FAILED: drive' }, lastRun: ok(8) }, now);
  assert.deepStrictEqual(n, [{ warn: true, text: 'Google Drive copy: FAILED, 5 hours ago' }]);
});

test('missing drive and lastRun records warn', () => {
  const n = backupsNotes({ drive: null, lastRun: null }, now);
  assert.strictEqual(n.length, 2);
  assert.ok(n.every((x) => x.warn));
});

test('old or failed VPS run warns', () => {
  assert.deepStrictEqual(backupsNotes({ drive: ok(8), lastRun: ok(72) }, now).slice(1),
    [{ warn: true, text: 'No VPS backup run for 3 days' }]);
  const f = backupsNotes({ drive: ok(8), lastRun: { at: hoursAgo(2), ok: false, text: 'FAILED: x' } }, now);
  assert.strictEqual(f[1].text, 'Last VPS run failed 2 hours ago: FAILED: x');
  assert.ok(f[1].warn);
});
