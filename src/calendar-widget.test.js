// Calendar widget grouping (fb-1798147213772): ended events dimmed, multi-day ones marked and listed today.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../public/components/CalendarWidget.js'), 'utf8');
const agendaGroups = new Function(`${/^function agendaGroups\([\s\S]*?^}/m.exec(src)[0]}; return agendaGroups;`)();
const TZ = 'America/New_York';
const now = Date.parse('2026-12-23T17:00:00Z'); // Wed 12:00 Eastern
const iso = (s) => new Date(Date.parse(s)).toISOString();

test('ended, in-progress and multi-day events', () => {
  const events = [
    { title: 'Span', startsAt: iso('2026-12-22T15:00:00Z'), endsAt: iso('2026-12-25T04:59:00Z') }, // Mon..Wed? ends Thu 11:59pm
    { title: 'Early', startsAt: iso('2026-12-23T14:00:00Z'), endsAt: iso('2026-12-23T15:00:00Z') },
    { title: 'Now', startsAt: iso('2026-12-23T16:30:00Z'), endsAt: iso('2026-12-23T18:00:00Z') },
    { title: 'Later', startsAt: iso('2026-12-23T20:00:00Z'), endsAt: iso('2026-12-23T21:00:00Z') },
  ];
  const groups = agendaGroups(events, now, TZ);
  assert.deepStrictEqual([...groups.keys()], ['2026-12-23']);
  const items = groups.get('2026-12-23').items;
  const by = Object.fromEntries(items.map(i => [i.ev.title, i]));
  assert.strictEqual(by.Span.until, 'Thu');
  assert.strictEqual(by.Span.ended, false);
  assert.strictEqual(by.Early.ended, true);
  assert.strictEqual(by.Now.ended, false);
  assert.strictEqual(by.Later.ended, false);
  assert.strictEqual(by.Now.until, '');
});

test('a future multi-day event stays on its start day with the hint', () => {
  const groups = agendaGroups([{ title: 'Trip', startsAt: iso('2026-12-26T15:00:00Z'), endsAt: iso('2026-12-28T15:00:00Z') }], now, TZ);
  assert.deepStrictEqual([...groups.keys()], ['2026-12-26']);
  assert.strictEqual(groups.get('2026-12-26').items[0].until, 'Mon');
});
