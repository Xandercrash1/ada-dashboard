'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// backups-status resolves paths from os.homedir() at load time, so point HOME at a temp dir first.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'backups-status-'));
process.env.HOME = home;
const repoRoot = path.join(home, 'backups', 'restic');
fs.mkdirSync(path.join(repoRoot, 'vps', 'snapshots'), { recursive: true });
fs.mkdirSync(path.join(repoRoot, 'alpha', 'snapshots'), { recursive: true });
fs.mkdirSync(path.join(repoRoot, 'bad name'), { recursive: true });
fs.writeFileSync(path.join(repoRoot, 'vps', 'snapshots', 's1'), 'x');
fs.writeFileSync(path.join(repoRoot, 'vps', 'snapshots', 's2'), 'x');
fs.writeFileSync(path.join(repoRoot, 'vps', 'data'), '12345');
const old = new Date('2026-01-01T00:00:00Z');
fs.utimesSync(path.join(repoRoot, 'vps', 'snapshots', 's1'), old, old);
const newer = new Date('2026-02-01T00:00:00Z');
fs.utimesSync(path.join(repoRoot, 'vps', 'snapshots', 's2'), newer, newer);
fs.mkdirSync(path.join(home, 'ops', 'logs'), { recursive: true });
fs.writeFileSync(path.join(home, 'ops', 'logs', 'backup-restic.log'),
  '2026-11-10 03:30:04 ok: 10 snapshots\n' +
  '2026-11-10 03:31:00 drive: copied\n' +
  '2026-11-11 03:30:04 FAILED: repo locked\n' +
  '2026-11-11 03:31:00 FAILED: drive missing\n' +
  'garbage line\n');

const { create } = require('./backups-status');

test('status lists devices (vps first), snapshot counts and newest time', () => {
  const s = create().status();
  assert.deepStrictEqual(s.devices.map(d => d.name), ['vps', 'alpha']);
  const vps = s.devices[0];
  assert.strictEqual(vps.snapshots, 2);
  assert.strictEqual(vps.newest, newer.toISOString());
  assert.strictEqual(vps.sizeBytes, 7);
  assert.strictEqual(s.devices[1].newest, null);
  assert.strictEqual(s.devices[1].snapshots, 0);
});

test('status reports the last run as failed and the drive copy as failed', () => {
  const s = create().status();
  assert.strictEqual(s.lastRun.ok, false);
  assert.strictEqual(s.lastRun.text, 'FAILED: repo locked');
  assert.strictEqual(s.drive.ok, false);
  assert.strictEqual(s.drive.at, new Date(2026, 10, 11, 3, 31, 0).toISOString());
});

test('mount rejects non-admins', () => {
  let handler;
  const app = { get: (p, guard, h) => { handler = (req, res) => guard(req, res, () => h(req, res)); } };
  create().mount(app, { isAdminReq: (req) => req.admin });
  let code = 200, body;
  const res = { status(c) { code = c; return this; }, json(b) { body = b; } };
  handler({ admin: false }, res);
  assert.strictEqual(code, 403);
  handler({ admin: true }, res);
  assert.ok(Array.isArray(body.devices));
});
