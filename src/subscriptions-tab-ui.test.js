// The Subscriptions page's over-the-cap banner and bar (fb-1798430670425): public/subscriptions-tab.js run in a tiny fake DOM
// (jsdom is not installed). Run: node --test src/subscriptions-tab-ui.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const subs = require('./subscriptions');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'subscriptions-tab.js'), 'utf8');
const ST = { cardArrival: '2026-12-09', cap: 300 };
const row = (id, price) => ({ id, name: id, price, cycle: 'monthly', onCard: true });

async function renderWith(totals) {
  const el = { innerHTML: '', addEventListener() {}, querySelector: () => null };
  const document = { getElementById: (id) => (id === 'subscriptions-root' ? el : null), activeElement: null };
  const data = { rows: [], totals, settings: { cardArrival: totals.cardArrival, cap: totals.cap } };
  const fetch = async () => ({ ok: true, status: 200, json: async () => data });
  const window = {};
  vm.runInNewContext(SRC, { window, document, fetch, setTimeout, clearTimeout, Date, Promise, JSON, String, Number, Math, Array, Object, encodeURIComponent });
  window.AdaSubscriptions.show();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  return el.innerHTML;
}

test('over the cap: amber banner with the overage, bar turns red', async () => {
  const t = subs.computeTotals([row('a', 250), row('b', 30)], ST, '2026-11-24');   // 280 + 10 + 30 = 320
  assert.strictEqual(t.overCap, true);
  const html = await renderWith(t);
  assert.match(html, /data-cap-warn="1"/);
  assert.match(html, /\$20\.00 over the \$300\.00 cap/);
  assert.match(html, /\$320\.00/);
  assert.match(html, /h-2 rounded-full bg-rose-500/);
});

test('under the cap: no banner, bar stays green', async () => {
  const html = await renderWith(subs.computeTotals([row('a', 50)], ST, '2026-11-24'));
  assert.doesNotMatch(html, /data-cap-warn/);
  assert.match(html, /h-2 rounded-full bg-emerald-500/);
});

test('exactly at the cap: no banner', async () => {
  const html = await renderWith(subs.computeTotals([row('a', 260)], ST, '2026-11-24'));
  assert.doesNotMatch(html, /data-cap-warn/);
});

test('buffer and minimum payment text come from the totals, not hard-coded', async () => {
  const t = { ...subs.computeTotals([row('a', 50)], ST, '2026-11-24'), buffer: 12.5, minPayment: 25 };
  const html = await renderWith(t);
  assert.match(html, /on card \+ \$12\.50 buffer \+ \$25\.00 minimum payment/);
  assert.doesNotMatch(html, /\$10\.00 buffer/);
  const t2 = { ...t, upcomingYearlyOnCard: [{ id: 'y', name: 'Yearly', price: 99, renewsOn: '2026-12-01', flagged: true, reason: 'buffer' }] };
  assert.match(await renderWith(t2), /more than the \$12\.50 buffer/);
});
