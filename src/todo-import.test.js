'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readTable, parseRegistry, runImport, assertOutputPathSafe } = require('./todo-import');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'todo-import-')); }

test('readTable parses header, skips separator and prose', () => {
  const d = tmp();
  const f = path.join(d, 'Backlog.md');
  fs.writeFileSync(f, '# Backlog\n\nSome prose\n| Task | Priority |\n|---|---|\n| Do A | High |\n| Do B |\n');
  const t = readTable(f);
  assert.strictEqual(t.title, '# Backlog');
  assert.deepStrictEqual(t.headers, ['Task', 'Priority']);
  assert.deepStrictEqual(t.rows, [{ Task: 'Do A', Priority: 'High' }, { Task: 'Do B', Priority: '' }]);
});

test('readTable on a missing file is empty', () => {
  assert.deepStrictEqual(readTable('/nonexistent/x.md'), { title: '', headers: [], rows: [] });
});

test('parseRegistry reads only the Vault table and skips short rows', () => {
  const d = tmp();
  const f = path.join(d, 'registry.md');
  fs.writeFileSync(f, 'intro\n| Vault | Project | Path | Task Files |\n|---|---|---|---|\n| Personal | Home | Home/ | Backlog.md |\n| Short | row |\n\n| Other | table |\n');
  assert.deepStrictEqual(parseRegistry(f), [{ Vault: 'Personal', Project: 'Home', Path: 'Home/', 'Task Files': 'Backlog.md' }]);
});

test('runImport builds backlog tasks, skips Work, bad rows and missing files', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'TODO'), { recursive: true });
  fs.mkdirSync(path.join(root, "Alex's Vault", 'Home'), { recursive: true });
  fs.writeFileSync(path.join(root, 'TODO', 'registry.md'),
    '| Vault | Project | Path | Task Files |\n|---|---|---|---|\n' +
    '| Personal | Home | Home/ | Backlog.md, Recurring.md, Scheduled.md |\n' +
    '| Work | Job | Job/ | Backlog.md |\n');
  fs.writeFileSync(path.join(root, "Alex's Vault", 'Home', 'Backlog.md'),
    '| Task | Priority | Added |\n|---|---|---|\n| Fix door | High | 2026-01-01 |\n| | Low | |\n| Paint | Low | |\n');
  fs.writeFileSync(path.join(root, "Alex's Vault", 'Home', 'Recurring.md'),
    '| Task | Frequency | Next Due |\n|---|---|---|\n| Bad | not-a-frequency | nonsense |\n');
  const { tasks, report } = runImport(root);
  assert.deepStrictEqual(tasks.map(t => t.name), ['Fix door', 'Paint']);
  assert.strictEqual(tasks[0].type, 'backlog');
  assert.strictEqual(tasks[0].priority, 'High');
  assert.strictEqual(tasks[0].added, '2026-01-01');
  assert.strictEqual(tasks[0].project, 'Home');
  assert.strictEqual(report.totalTasks, 2);
  assert.strictEqual(report.byProject.Home, 2);
  assert.strictEqual(report.workRowsSkipped, 1);
  assert.deepStrictEqual(report.filesNotFound, ["Alex's Vault/Home/Scheduled.md"]);
  assert.strictEqual(report.skipped.length, 2); // blank name + bad recurring row
});

test('assertOutputPathSafe refuses paths inside the vault', () => {
  const root = tmp();
  assert.throws(() => assertOutputPathSafe(path.join(root, 'out.json'), root), /REFUSING/);
  assert.doesNotThrow(() => assertOutputPathSafe(path.join(tmp(), 'out.json'), root));
});
