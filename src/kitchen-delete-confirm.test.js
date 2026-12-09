const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/kitchen-tab.js'), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));

const state = {
  version: 'x', weekStart: '2026-12-07', today: '2026-12-08', plan: [], shopping: [], items: [], alerts: { expired: [], soon: [], low: [] },
  recipes: [{ id: 'r1', name: 'Chili', servings: 2, ingredients: [], steps: '' }],
};

// Loads the tab with a stand-in page and fake timers.
async function setup() {
  const handlers = {}, deletes = [], timers = [];
  const root = { innerHTML: '', addEventListener: (type, fn) => { handlers[type] = fn; } };
  const document = { getElementById: (id) => (id === 'kitchen-root' ? root : null) };
  const fetch = (url, opts) => {
    if (opts && opts.method === 'DELETE') { deletes.push(url); return Promise.resolve({ ok: true, json: async () => ({}) }); }
    return Promise.resolve({ ok: true, json: async () => state });
  };
  const setTimeout = (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; };
  const clearTimeout = (t) => { if (t) t.live = false; };
  const window = {};
  vm.runInNewContext(source, { window, document, fetch, setTimeout, clearTimeout });
  window.AdaKitchen.show();
  await tick();
  const tap = async () => {
    handlers.click({ target: { closest: () => ({ tagName: 'BUTTON', dataset: { act: 'recipe-del', id: 'r1' }, closest: () => null }) } });
    await tick();
  };
  const expire = () => timers.filter((t) => t.live && t.ms === 4000).forEach((t) => { t.live = false; t.fn(); });
  return { root, deletes, tap, expire };
}

test('first tap asks to confirm and sends nothing', async () => {
  const s = await setup();
  assert.ok(s.root.innerHTML.includes('Delete recipe'));
  await s.tap();
  assert.deepStrictEqual(s.deletes, []);
  assert.ok(s.root.innerHTML.includes('Tap again to delete'));
});

test('second tap within the window sends one DELETE', async () => {
  const s = await setup();
  await s.tap();
  await s.tap();
  assert.deepStrictEqual(s.deletes, ['/api/kitchen/recipes/r1']);
});

test('a tap after the timeout starts over', async () => {
  const s = await setup();
  await s.tap();
  s.expire();
  assert.ok(s.root.innerHTML.includes('Delete recipe'));
  await s.tap();
  assert.deepStrictEqual(s.deletes, []);
  assert.ok(s.root.innerHTML.includes('Tap again to delete'));
});
