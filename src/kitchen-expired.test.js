const test = require('node:test');
const assert = require('node:assert');
const R = require('./kitchen-rules');

test('expiredItems: before today expired; today, future and undated are not', () => {
  const items = [
    { id: 'a', expiresOn: '2026-12-08' },
    { id: 'b', expiresOn: '2026-12-09' },
    { id: 'c', expiresOn: '2026-12-10' },
    { id: 'd' },
    { id: 'e', expiresOn: '' },
    { id: 'f', expiresOn: '2025-01-01' },
  ];
  assert.deepStrictEqual(R.expiredItems(items, '2026-12-09').map((i) => i.id), ['a', 'f']);
  assert.deepStrictEqual(R.expiredItems([], '2026-12-09'), []);
});
test('expiredItems agrees with freshness status', () => {
  const it = { expiresOn: '2026-12-08' };
  assert.strictEqual(R.freshness(it, '2026-12-09').status, 'expired');
  assert.strictEqual(R.expiredItems([it], '2026-12-09').length, 1);
});
