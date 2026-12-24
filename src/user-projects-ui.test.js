const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// A cheap guard against a deleted helper: every plain function name handed to addEventListener, and the ones
// the page leans on everywhere, must be defined in the file.
test('site frame bridge refuses list/entry/photo ids that could climb out of the data routes', () => {
  const vm = require('vm');
  const src = fs.readFileSync(path.join(__dirname, '../public/user-projects.js'), 'utf8');
  const win = { addEventListener() {} };
  vm.runInNewContext(src, { window: win, document: {} });
  const fp = win.AdaUserProjects.framePath;
  assert.strictEqual(fp('p1', 'all', { list: '.' }), '');
  assert.strictEqual(fp('p1', 'remove', { list: '.', entry: '..' }), '');
  assert.strictEqual(fp('p1', 'update', { list: 'notes', entry: '..' }), '');
  assert.strictEqual(fp('p1', 'photoUrl', { photo: '..' }), '');
  assert.strictEqual(fp('p1', 'all', { list: 'a/b' }), '');
  assert.strictEqual(fp('p1', 'all', { list: 'notes_1' }), '/api/user-projects/p1/data/notes_1');
  assert.strictEqual(fp('p1', 'remove', { list: 'notes', entry: 'abcdef012345' }), '/api/user-projects/p1/data/notes/abcdef012345');
  assert.strictEqual(fp('p1', 'photoUrl', { photo: '0123456789abcdef' }), '/api/user-projects/p1/photos/0123456789abcdef');
});

test('public/user-projects.js defines every function it hands to addEventListener', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/user-projects.js'), 'utf8');
  const defined = new Set([...src.matchAll(/(?:function\s+|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  const used = [...src.matchAll(/addEventListener\(\s*['"][\w-]+['"]\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)].map((m) => m[1]);
  assert.ok(used.includes('plainPaste'));
  used.forEach((n) => assert.ok(defined.has(n), `${n} is used as a listener but not defined`));
  ['plainPaste', 'editable', 'saveSoon', 'flush', 'setSaved', 'buyParts', 'docParts', 'priceLine'].forEach((n) => assert.ok(defined.has(n), `${n} is missing`));
});
