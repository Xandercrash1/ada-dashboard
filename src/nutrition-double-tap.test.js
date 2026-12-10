const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/nutrition-tab.js'), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));

// Loads the tab with a stand-in page. Writes wait until the test answers them, like a slow phone.
function open() {
  const handlers = {}, writes = [], reads = [];
  const root = { innerHTML: '', addEventListener: (type, fn) => { handlers[type] = fn; } };
  const document = { getElementById: (id) => (id === 'nutrition-root' ? root : null), querySelector: () => null };
  const window = {};
  const reply = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
  const fetch = (url, opts) => {
    if (opts && opts.method) return new Promise((r) => writes.push({ method: opts.method, url, answer: (ok = true) => r(reply(ok ? {} : { error: 'no signal' }, ok)) }));
    if (url === '/api/nutrition/state') return new Promise(() => {});   // the first page load never finishes; not needed here
    reads.push(url);
    return Promise.resolve(reply(url.startsWith('/api/nutrition/day') ? { entries: [{ id: 'e1', meal: 'lunch', name: 'Oats', servings: 1, serving: 'cup', per: {} }] } : {}));
  };
  vm.runInNewContext(source, { window, document, fetch, confirm: () => true });
  window.AdaNutrition.show();
  const tap = async (act, data) => {
    const button = { dataset: Object.assign({ act }, data) };
    handlers.click({ target: { closest: () => button } });
    await tick(); await tick();
  };
  const historyLoads = () => reads.filter((u) => u.startsWith('/api/nutrition/history')).length;
  const disabled = (act) => new RegExp(`<button data-act="${act}"[^>]*\\sdisabled`).test(root.innerHTML);
  return { root, writes, tap, historyLoads, disabled };
}

const settle = async (write, ok) => { write.answer(ok); for (let i = 0; i < 5; i++) await tick(); };

async function openEdit(p) {
  await p.tap('day', { n: '0' });
  await p.tap('edit', { id: 'e1' });
}

test('two quick taps on Add to log send one food', async () => {
  const p = open();
  await p.tap('add', { meal: 'lunch' });
  await p.tap('save-entry');
  assert.ok(p.disabled('save-entry'));
  assert.match(p.root.innerHTML, /fa-spin[^<]*<\/i> Add to log/);
  await p.tap('save-entry');
  assert.deepStrictEqual(p.writes.map((w) => w.method), ['POST']);
  await settle(p.writes[0]);
  assert.doesNotMatch(p.root.innerHTML, /data-act="save-entry"/);
});

test('a failed save brings the button back so it can be tried again', async () => {
  const p = open();
  await p.tap('add', { meal: 'lunch' });
  await p.tap('save-entry');
  await settle(p.writes[0], false);
  assert.match(p.root.innerHTML, /no signal/);
  assert.ok(!p.disabled('save-entry'));
  await p.tap('save-entry');
  assert.strictEqual(p.writes.length, 2);
});

test('Delete sends once, blocks Save meanwhile, and comes back after a failure', async () => {
  const p = open();
  await openEdit(p);
  await p.tap('del-entry');
  assert.ok(p.disabled('del-entry') && p.disabled('save-entry'));
  await p.tap('del-entry');
  await p.tap('save-entry');
  assert.deepStrictEqual(p.writes.map((w) => w.method), ['DELETE']);
  await settle(p.writes[0], false);
  assert.match(p.root.innerHTML, /no signal/);
  assert.ok(!p.disabled('del-entry'));
});

for (const [method, start] of [
  ['POST', async (p) => { await p.tap('add', { meal: 'lunch' }); await p.tap('save-entry'); }],
  ['PATCH', async (p) => { await openEdit(p); await p.tap('save-entry'); }],
  ['DELETE', async (p) => { await openEdit(p); await p.tap('del-entry'); }],
]) {
  test(`History loads again after a ${method}`, async () => {
    const p = open();
    await p.tap('tab', { tab: 'history' });
    await p.tap('tab', { tab: 'today' });
    assert.strictEqual(p.historyLoads(), 1);
    await start(p);
    assert.strictEqual(p.writes[0].method, method);
    await settle(p.writes[0]);
    await p.tap('tab', { tab: 'history' });
    assert.strictEqual(p.historyLoads(), 2);
  });
}
