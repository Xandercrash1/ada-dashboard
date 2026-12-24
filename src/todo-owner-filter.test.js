'use strict';
// todo-cli list/today show only Alex's tasks (owner alex or none) unless --all, so another user's task aimed at a
// device never reaches the device helpers as Alex's. Runs the CLI against a temp data dir.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-'));
const cliPath = path.join(__dirname, 'todo-cli.js');
const cli = (...a) => spawnSync('node', [cliPath, ...a, '--json'], { encoding: 'utf8', env: { ...process.env, TODO_DATA_DIR: dir } });
const ok = (...a) => { const r = cli(...a); assert.strictEqual(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const add = (name) => ok('add', '--type', 'backlog', '--project', 'P', '--name', name, '--device', 'mac');
const names = (o) => o.map(t => t.name).sort();

test('CLI list/today leave out other users\' tasks unless --all', () => {
  add('mine'); add('theirs'); add('alexs');
  const file = path.join(dir, 'todo_tasks.json');
  const tasks = JSON.parse(fs.readFileSync(file, 'utf8'));
  tasks.find(t => t.name === 'theirs').owner = 'amy';
  tasks.find(t => t.name === 'alexs').owner = 'alex';
  fs.writeFileSync(file, JSON.stringify(tasks));

  assert.deepStrictEqual(names(ok('list')), ['alexs', 'mine']);
  assert.deepStrictEqual(names(ok('list', '--device', 'mac', '--exact')), ['alexs', 'mine']);
  assert.deepStrictEqual(names(ok('list', '--all')), ['alexs', 'mine', 'theirs']);
  const td = ok('today', '--device', 'mac', '--exact');
  assert.ok(![...td.pastDue, ...td.today, ...td.upcoming, ...td.undated].some(t => t.name === 'theirs'));
  const all = ok('today', '--device', 'mac', '--exact', '--all');
  assert.ok([...all.pastDue, ...all.today, ...all.upcoming, ...all.undated].some(t => t.name === 'theirs'));
});
