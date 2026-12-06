const test = require('node:test');
const assert = require('node:assert');
const R = require('./kitchen-rules');

test('"ground" only means ground meat when a meat word follows', () => {
  assert.strictEqual(R.guessCategory('Ground beef'), 'ground_meat');
  assert.strictEqual(R.guessCategory('ground turkey'), 'ground_meat');
  assert.strictEqual(R.guessCategory('Ground pork'), 'ground_meat');
  assert.notStrictEqual(R.guessCategory('Ground coffee'), 'ground_meat');
  assert.notStrictEqual(R.guessCategory('Ground cinnamon'), 'ground_meat');
  assert.notStrictEqual(R.guessCategory('Ground black pepper'), 'ground_meat');
});
