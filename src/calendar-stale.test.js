// Calendar widget says when the agenda is stale (fb-1798147213727). Run: node src/calendar-stale.test.js
const assert = require('assert');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS ', name); } catch (e) { fail++; console.log('FAIL ', name, '-', e.message); } };

global.HTMLElement = class { constructor() { this.classList = { add() {} }; this.attrs = {}; }
  getAttribute(k) { return this.attrs[k] ?? null; } addEventListener() {} };
let Cls;
global.customElements = { define: (n, c) => { Cls = c; } };
global.setInterval = () => 0;

const ok = { ok: true, json: async () => ({ events: [{ title: 'Dentist', startsAt: new Date().toISOString(), calendar: 'c', source: 'local' }], feeds: [] }) };

(async () => {
  await import('../public/components/CalendarWidget.js');
  const mk = () => new Cls();

  await t('rejected first load stops spinner and shows notice', async () => {
    global.fetch = async () => { throw new Error('down'); };
    const w = mk(); await w.fetchEvents();
    assert(/Couldn't refresh/.test(w.innerHTML));
    assert(!/Loading agenda/.test(w.innerHTML));
  });
  await t('HTTP 500 shows notice', async () => {
    global.fetch = async () => ({ ok: false, status: 500 });
    const w = mk(); await w.fetchEvents();
    assert(/Couldn't refresh/.test(w.innerHTML));
    assert(!/Loading agenda/.test(w.innerHTML));
  });
  await t('success clears notice; normal load unchanged', async () => {
    global.fetch = async () => ok;
    const w = mk(); await w.fetchEvents();
    assert(!/Couldn't refresh/.test(w.innerHTML));
    assert(/Next 7 days/.test(w.innerHTML) && /Dentist/.test(w.innerHTML));
  });
  await t('failure after good load keeps events, notice has last-updated title, then recovers', async () => {
    global.fetch = async () => ok;
    const w = mk(); await w.fetchEvents();
    global.fetch = async () => ({ ok: false, status: 500 });
    await w.fetchEvents();
    assert(/Dentist/.test(w.innerHTML) && /Couldn't refresh/.test(w.innerHTML) && /Last updated/.test(w.innerHTML));
    global.fetch = async () => ok;
    await w.fetchEvents();
    assert(!/Couldn't refresh/.test(w.innerHTML));
  });
  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
