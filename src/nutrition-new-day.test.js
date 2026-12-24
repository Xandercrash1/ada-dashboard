const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/nutrition-tab.js'), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));

// Loads the tab with a stand-in page and a fake clock that starts at 23:59 on 2026-12-23.
function open() {
  const handlers = {}, doc = {}, posts = [], reads = [];
  const clock = { now: new Date(2026, 11, 23, 23, 59).getTime() };
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(clock.now); } }
  const root = { innerHTML: '', addEventListener: (type, fn) => { handlers[type] = fn; } };
  const document = { hidden: false, getElementById: (id) => (id === 'nutrition-root' ? root : null), querySelector: () => null, addEventListener: (type, fn) => { doc[type] = fn; } };
  const window = {};
  const reply = (body) => ({ ok: true, status: 200, json: async () => body });
  const fetch = (url, opts) => {
    if (opts && opts.method) { posts.push({ method: opts.method, url, body: JSON.parse(opts.body) }); return Promise.resolve(reply({})); }
    if (url === '/api/nutrition/state') return new Promise(() => {});
    reads.push(url);
    return Promise.resolve(reply(url.startsWith('/api/nutrition/day') ? { entries: [], totals: {} } : {}));
  };
  vm.runInNewContext(source, { window, document, fetch, Date: FakeDate, confirm: () => true });
  window.AdaNutrition.show();
  const tap = async (act, data) => {
    handlers.click({ target: { closest: () => ({ dataset: Object.assign({ act }, data) }) } });
    await tick(); await tick();
  };
  const passMidnight = () => { clock.now = new Date(2026, 11, 24, 0, 1).getTime(); };
  const becomeVisible = async () => { doc.visibilitychange(); await tick(); await tick(); };
  const dayReads = () => reads.filter((u) => u.startsWith('/api/nutrition/day'));
  return { root, posts, tap, passMidnight, becomeVisible, dayReads };
}

test('coming back to the page after midnight moves to the new day and saves there', async () => {
  const p = open();
  await tick();
  p.passMidnight();
  await p.becomeVisible();
  assert.ok(p.dayReads().some((u) => u.endsWith('date=2026-12-24')));
  assert.match(p.root.innerHTML, /Today/);
  await p.tap('add', { meal: 'breakfast' });
  await p.tap('save-entry');
  assert.strictEqual(p.posts[0].body.date, '2026-12-24');
});

test('tapping Add after midnight saves to the new day even without a visibility event', async () => {
  const p = open();
  await tick();
  p.passMidnight();
  await p.tap('add', { meal: 'breakfast' });
  await p.tap('save-entry');
  assert.strictEqual(p.posts[0].body.date, '2026-12-24');
});

test('a past day picked on purpose does not move at midnight', async () => {
  const p = open();
  await p.tap('day', { n: '-1' });
  p.passMidnight();
  await p.becomeVisible();
  await p.tap('add', { meal: 'breakfast' });
  await p.tap('save-entry');
  assert.strictEqual(p.posts[0].body.date, '2026-12-22');
});

test('an add sheet that is already open keeps its day', async () => {
  const p = open();
  await p.tap('add', { meal: 'breakfast' });
  p.passMidnight();
  await p.becomeVisible();
  await p.tap('save-entry');
  assert.strictEqual(p.posts[0].body.date, '2026-12-23');
});
