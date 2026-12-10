const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// A cheap guard against a deleted helper: every plain function name handed to addEventListener, and the ones
// the page leans on everywhere, must be defined in the file.
test('public/user-projects.js defines every function it hands to addEventListener', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/user-projects.js'), 'utf8');
  const defined = new Set([...src.matchAll(/(?:function\s+|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  const used = [...src.matchAll(/addEventListener\(\s*['"][\w-]+['"]\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)].map((m) => m[1]);
  assert.ok(used.includes('plainPaste'));
  used.forEach((n) => assert.ok(defined.has(n), `${n} is used as a listener but not defined`));
  ['plainPaste', 'editable', 'saveSoon', 'flush', 'setSaved', 'buyParts', 'docParts', 'priceLine'].forEach((n) => assert.ok(defined.has(n), `${n} is missing`));
});
