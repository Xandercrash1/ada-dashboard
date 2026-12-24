// Tests for the Money form snapshot/restore helpers. Run: node --test src/money-form-keep.test.js
const test = require('node:test');
const assert = require('node:assert');
const { snapshotFields, restoreFields } = require('../public/money-tab.js');

test('snapshot then restore puts typed values back into redrawn fields', () => {
  const typed = [{ id: 'bill-name', value: 'Rent' }, { id: 'bill-amt', value: '12.50' }, { id: 'bill-cat', value: 'Housing' }];
  const snap = snapshotFields(typed);
  assert.deepStrictEqual(snap, { 'bill-name': 'Rent', 'bill-amt': '12.50', 'bill-cat': 'Housing' });
  const redrawn = [{ id: 'bill-name', value: '' }, { id: 'bill-amt', value: '' }, { id: 'bill-cat', value: '' }];
  restoreFields(redrawn, snap);
  assert.deepStrictEqual(redrawn.map((e) => e.value), ['Rent', '12.50', 'Housing']);
});

test('restore leaves fields without a snapshot alone and handles empty input', () => {
  const els = [{ id: 'exp-desc', value: 'x' }];
  restoreFields(els, { 'exp-amt': '5' });
  assert.strictEqual(els[0].value, 'x');
  assert.deepStrictEqual(snapshotFields(null), {});
  restoreFields(null, {});
});
