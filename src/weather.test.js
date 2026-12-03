'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { create, MAX_STALE_MS } = require('./weather');

const good = { ok: true, json: async () => ({ current_condition: [{ temp_C: '1', temp_F: '34', weatherDesc: [{ value: 'Clear ' }] }] }) };
const bad = { ok: false, statusText: 'Internal Server Error' };

test('an upstream failure serves the last good weather, but not once it is too old', async () => {
  let answer = good; let now = 1000;
  const weather = create({ fetchImpl: async () => answer, clock: () => now });
  const first = await weather('Windham,ME');
  assert.deepStrictEqual(first, { temp_c: '1', temp_f: '34', condition: 'Clear', icon: '' });
  answer = bad; now += MAX_STALE_MS;
  assert.deepStrictEqual(await weather('Windham,ME'), first);
  now += 1;
  await assert.rejects(weather('Windham,ME'), /Weather API failed: Internal Server Error/);
});

test('a failure with nothing saved for that place is still an error', async () => {
  let answer = good;
  const weather = create({ fetchImpl: async () => answer });
  await weather('Windham,ME');
  answer = bad;
  await assert.rejects(weather('Portland,ME'), /Weather API failed/);
});
