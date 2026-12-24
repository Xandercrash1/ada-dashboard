const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

// A Home with stand-in elements and a fetch that answers /api/agenda with the given status.
function make(status) {
  const net = { status, calls: 0 };
  const fetch = async () => {
    net.calls++;
    return { ok: net.status === 200, status: net.status, json: async () => ({ events: [] }) };
  };
  let HomeView;
  vm.runInNewContext(source, {
    document: {}, window: {}, fetch,
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
  });
  const home = new HomeView();
  const node = () => ({ hidden: true, textContent: '', replaceChildren() {} });
  home.r = { enote: node(), eretry: node(), events: node(), sum: node(), retry: node() };
  home.me = { username: 'sam', role: '303' };
  home.tasks = [];
  home.doneIds = new Set();
  home.events = [];
  home.loadedAt = 12345;
  return { home, net };
}

test('a failed agenda shows a note and retry, says events are unavailable, and refetches next visit', async () => {
  const { home } = make(500);
  await home.loadEvents();
  assert.strictEqual(home.r.enote.hidden, false);
  assert.strictEqual(home.r.eretry.hidden, false);
  assert.match(home.r.sum.textContent, /events unavailable/);
  assert.strictEqual(home.loadedAt, 0);
});

test('retry loads the events and clears the note', async () => {
  const { home, net } = make(500);
  await home.loadEvents();
  net.status = 200;
  await home.loadEvents();
  assert.strictEqual(home.r.enote.hidden, true);
  assert.strictEqual(home.r.eretry.hidden, true);
  assert.doesNotMatch(home.r.sum.textContent, /unavailable/);
});

test('a normal load shows no note', async () => {
  const { home } = make(200);
  await home.loadEvents();
  assert.strictEqual(home.r.enote.hidden, true);
  assert.strictEqual(home.r.sum.textContent, 'Nothing due today');
  assert.strictEqual(home.loadedAt, 12345);
});
