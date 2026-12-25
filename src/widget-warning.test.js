const test = require('node:test');
const assert = require('node:assert');
const { checkWidgetHtml, restrictWidgetHtml } = require('./widget-html');

test('an attribute with an apostrophe is reported as removed', () => {
  const r = checkWidgetHtml('<ada-countdown title="Mom\'s day" target="2026-12-25"></ada-countdown>');
  assert.deepStrictEqual(r.removed, ['title']);
  assert.match(r.warning, /title/);
  assert.strictEqual(r.html, '<ada-countdown target="2026-12-25"></ada-countdown>');
  assert.strictEqual(r.rejected, false);
});

test('an unknown tag is reported as not allowed', () => {
  const r = checkWidgetHtml('<ada-evil></ada-evil>');
  assert.strictEqual(r.rejected, true);
  assert.strictEqual(r.html, '');
  assert.match(r.warning, /not allowed/);
});

test('a valid widget gives no warning', () => {
  const r = checkWidgetHtml('<ada-countdown title="Mom day" target="2026-12-25"></ada-countdown>');
  assert.strictEqual(r.warning, '');
  assert.deepStrictEqual(r.removed, []);
});

test('empty html gives no warning and restrictWidgetHtml is unchanged', () => {
  assert.strictEqual(checkWidgetHtml('').warning, '');
  assert.strictEqual(restrictWidgetHtml('<script>x</script>'), '');
});
