'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { withToolCosts } = require('./project-dash');
const subs = require('./subscriptions');

test('computeBusinessMonthly sums monthly, yearly/12, skips personal and cancelled', () => {
  const rows = [
    { price: 20, cycle: 'monthly', business: true },
    { price: 120, cycle: 'yearly', business: true },
    { price: 50, cycle: 'monthly' },
    { price: 99, cycle: 'monthly', business: true, status: 'cancelled' },
  ];
  assert.strictEqual(subs.computeBusinessMonthly(rows), 30);
});

test('toolCosts is added for admins only', () => {
  assert.deepStrictEqual(withToolCosts({ a: 1 }, true, () => 30), { a: 1, toolCosts: 30 });
  assert.ok(!('toolCosts' in withToolCosts({ a: 1 }, false, () => 30)));
});

test('toolCosts is left out when the cost is unavailable', () => {
  assert.ok(!('toolCosts' in withToolCosts({ a: 1 }, true, () => { throw new Error('x'); })));
  assert.ok(!('toolCosts' in withToolCosts({ a: 1 }, true, () => undefined)));
});
