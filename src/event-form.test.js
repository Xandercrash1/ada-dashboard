// The Home event form (fb-1796619940018): what it sends must be what the server's cleanEventBody accepts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const form = require('../public/event-form.js');

const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const cleanEventBody = new Function(`${/^function cleanEventBody\([\s\S]*?^}/m.exec(src)[0]}; return cleanEventBody;`)();
const res = { status: () => ({ json: (e) => assert.fail(e.error) }) };
const base = { title: ' Dinner ', date: '2026-12-10', start: '18:00', end: '19:30', allDay: false, location: 'Home' };

test('a timed event is sent as Eastern time and accepted by the server', () => {
  const f = cleanEventBody(form.body(base), res);
  assert.deepStrictEqual(f, { title: 'Dinner', startsAt: '2026-12-10T23:00:00.000Z', endsAt: '2026-12-11T00:30:00.000Z', allDay: false, location: 'Home' });
  assert.strictEqual(form.body({ ...base, date: '2026-07-10' }).startsAt, '2026-07-10T22:00:00.000Z');
});

test('all-day, overnight and no-end events', () => {
  const day = cleanEventBody(form.body({ ...base, allDay: true }), res);
  assert.deepStrictEqual([day.startsAt, day.endsAt], ['2026-12-10T05:00:00.000Z', '2026-12-11T05:00:00.000Z']);
  assert.strictEqual(form.body({ ...base, start: '22:00', end: '01:00' }).endsAt, '2026-12-11T06:00:00.000Z');
  assert.strictEqual(cleanEventBody(form.body({ ...base, end: '' }), res).endsAt, undefined);
});

test('editing without changes keeps the same times, multi-day too', () => {
  for (const [startsAt, endsAt, allDay] of [
    ['2026-12-10T05:00:00.000Z', '2026-12-13T05:00:00.000Z', true],
    ['2026-12-10T23:00:00.000Z', '2026-12-12T15:00:00.000Z', false],
    ['2026-12-10T23:00:00.000Z', '2026-12-10T23:00:00.000Z', false]
  ]) {
    const out = form.body(form.fields({ title: 'x', startsAt, endsAt, allDay }));
    assert.strictEqual(out.startsAt, startsAt);
    assert.strictEqual(out.endsAt || startsAt, endsAt);
  }
});
