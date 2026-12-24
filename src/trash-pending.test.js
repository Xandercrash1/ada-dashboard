'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create } = require('./trash-pending');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trash-test-'));
  t.after(() => { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); });
  const pendingDir = path.join(root, 'Trash Pending');
  const heldDir = path.join(root, 'held');
  fs.mkdirSync(path.join(pendingDir, 'folder'), { recursive: true });
  fs.writeFileSync(path.join(pendingDir, 'good.txt'), 'hello');
  fs.writeFileSync(path.join(pendingDir, 'bad.txt'), 'secretive');
  fs.writeFileSync(path.join(pendingDir, 'folder', 'ok.txt'), 'abc');
  fs.writeFileSync(path.join(pendingDir, 'folder', 'bad.txt'), 'defgh');
  return { trash: create({ pendingDir, heldDir }), pendingDir };
}

// Failing lstat by name behaves the same for any user, unlike chmod, which root ignores.
function breakLstat(t) {
  const real = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, ...rest) => {
    if (path.basename(String(p)) === 'bad.txt') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return real(p, ...rest);
  });
}

test('an unreadable item is listed with no size, and a folder skips its unreadable children', (t) => {
  const { trash } = setup(t);
  breakLstat(t);
  const items = new Map(trash.list().pending.map((i) => [i.name, i]));
  assert.deepStrictEqual([...items.keys()].sort(), ['bad.txt', 'folder', 'good.txt']);
  assert.strictEqual(items.get('bad.txt').size, null);
  assert.ok(items.get('bad.txt').unreadable);
  assert.strictEqual(items.get('good.txt').size, 5);
  assert.strictEqual(items.get('good.txt').unreadable, undefined);
  assert.strictEqual(items.get('folder').size, 3);
  assert.strictEqual(items.get('folder').isDir, true);
});

function breakRename(t, names) {
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (names.includes(path.basename(String(from)))) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    return real(from, to);
  });
}

test('clear keeps going past a failed rename and reports it', (t) => {
  const { trash, pendingDir } = setup(t);
  breakRename(t, ['bad.txt']);
  const res = trash.clear(['bad.txt', 'good.txt', 'folder']);
  assert.deepStrictEqual(res.moved.sort(), ['folder', 'good.txt']);
  assert.deepStrictEqual(res.failed, [{ name: 'bad.txt', error: 'EACCES' }]);
  assert.ok(fs.existsSync(path.join(pendingDir, 'bad.txt')));
  assert.deepStrictEqual(trash.list().held[0].items.map((i) => i.name), ['folder', 'good.txt']);
});

test('clear leaves no empty batch folder when every rename fails', (t) => {
  const { trash } = setup(t);
  breakRename(t, ['bad.txt', 'good.txt']);
  const res = trash.clear(['bad.txt', 'good.txt']);
  assert.deepStrictEqual(res.moved, []);
  assert.strictEqual(res.failed.length, 2);
  assert.deepStrictEqual(trash.list().held, []);
});

test('clear and restore still work with an unreadable item in the list', (t) => {
  const { trash, pendingDir } = setup(t);
  breakLstat(t);
  const { batch } = trash.clear(['good.txt', 'folder']);
  assert.deepStrictEqual(trash.list().pending.map((i) => i.name), ['bad.txt']);
  trash.restore(batch, 'good.txt');
  assert.strictEqual(fs.readFileSync(path.join(pendingDir, 'good.txt'), 'utf8'), 'hello');
  assert.deepStrictEqual(trash.list().held[0].items.map((i) => i.name), ['folder']);
});
