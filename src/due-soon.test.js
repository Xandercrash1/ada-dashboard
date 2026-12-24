const test = require('node:test');
const assert = require('node:assert');

test('due-soon helpers', async () => {
  const { daysUntilDue, dueSoon, daysLabel } = await import('../public/components/due-soon.js');
  // 31st in a 30-day month clamps to the 30th
  assert.strictEqual(daysUntilDue(31, { y: 2026, m: 4, d: 28 }), 2);
  // February (non-leap) clamps to the 28th
  assert.strictEqual(daysUntilDue(31, { y: 2026, m: 2, d: 26 }), 2);
  assert.strictEqual(daysUntilDue(30, { y: 2028, m: 2, d: 27 }), 2); // leap: 29th
  // already passed this month: wraps into next month (and across the year)
  assert.strictEqual(daysUntilDue(5, { y: 2026, m: 12, d: 30 }), 6);
  assert.strictEqual(daysUntilDue(10, { y: 2026, m: 6, d: 10 }), 0);
  assert.strictEqual(daysUntilDue(0, { y: 2026, m: 6, d: 10 }), null);
  assert.strictEqual(daysUntilDue(null, { y: 2026, m: 6, d: 10 }), null);
  const list = dueSoon([{ name: 'B', dueDay: 12 }, { name: 'A', dueDay: 11 }, { name: 'Far', dueDay: 25 }, { name: 'None' }], { y: 2026, m: 6, d: 10 });
  assert.deepStrictEqual(list.map((i) => i.name), ['A', 'B']);
  assert.strictEqual(daysLabel(0), 'today');
  assert.strictEqual(daysLabel(3), 'in 3 days');
});
