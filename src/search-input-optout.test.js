const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

function inputTag(id) {
  const m = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
  assert.ok(m, `${id} input exists`);
  return m[0];
}

for (const id of ['todo-manage-search', 'feedback-search']) {
  test(`${id} opts out of password managers`, () => {
    const tag = inputTag(id);
    assert.match(tag, /data-protonpass-ignore="true"/);
    assert.match(tag, /data-1p-ignore/);
    assert.match(tag, /data-lpignore="true"/);
    assert.match(tag, /data-bwignore="true"/);
    assert.match(tag, /data-form-type="other"/);
  });
}

test('native search clear button is hidden for the Tasks search box', () => {
  assert.match(html, /#todo-manage-search::-webkit-search-cancel-button\s*\{[^}]*display:\s*none/);
});
