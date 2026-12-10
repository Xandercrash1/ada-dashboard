const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

// Mounts <ada-home> with stand-ins for the DOM and the clock, and counts how often it reloads.
function mount(start) {
  const clock = { now: Date.parse(start) };
  const listeners = {};
  const document = {
    visibilityState: 'visible',
    getElementById: () => ({}),
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: (type, fn) => { if (listeners[type] === fn) delete listeners[type]; },
  };
  class FakeDate extends Date { static now() { return clock.now; } }
  let HomeView;
  vm.runInNewContext(source, {
    document, Date: FakeDate,
    window: { ME: { username: 'sam', role: '303' } },
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    setInterval: () => 1, clearInterval: () => {},
  });
  const home = new HomeView();
  home.querySelectorAll = () => [...home.innerHTML.matchAll(/data-r="(\w+)"/g)]
    .map(m => ({ dataset: { r: m[1] }, elements: { allDay: {} }, addEventListener: () => {} }));
  const page = { hidden: false, loads: 0 };
  home.closest = () => (page.hidden ? {} : null);
  for (const name of ['drawHeader', 'loadWeather', 'loadTasks', 'loadHouse', 'loadPages', 'loadEvents']) home[name] = () => {};
  home.loadTasks = () => { page.loads++; };
  home.connectedCallback();
  home.show();
  const comeBack = (ms, state = 'visible') => {
    clock.now += ms;
    document.visibilityState = state;
    if (listeners.visibilitychange) listeners.visibilitychange();
  };
  return { home, page, listeners, comeBack };
}

test('Home reloads when the page returns after the data went stale', () => {
  const h = mount('2026-12-09T15:00:00Z');
  h.comeBack(31000, 'hidden');
  assert.strictEqual(h.page.loads, 1);
  h.comeBack(0);
  assert.strictEqual(h.page.loads, 2);
});

test('a quick hide and show does not reload', () => {
  const h = mount('2026-12-09T15:00:00Z');
  h.comeBack(5000, 'hidden');
  h.comeBack(5000);
  assert.strictEqual(h.page.loads, 1);
});

test('nothing reloads while another tab is showing', () => {
  const h = mount('2026-12-09T15:00:00Z');
  h.page.hidden = true;
  h.comeBack(60000);
  assert.strictEqual(h.page.loads, 1);
});

test('a new Eastern day reloads even within 30 seconds', () => {
  const h = mount('2026-12-10T04:59:50Z');   // 23:59:50 in New York
  h.comeBack(20000);
  assert.strictEqual(h.page.loads, 2);
});

test('removing Home removes the listener', () => {
  const h = mount('2026-12-09T15:00:00Z');
  h.home.disconnectedCallback();
  assert.strictEqual(h.listeners.visibilitychange, undefined);
});
