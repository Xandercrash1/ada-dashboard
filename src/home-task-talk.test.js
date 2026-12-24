// "Talk it over" on the Home overdue-task widget (fb-1798072300591), drawn with a stub DOM like home-talk.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

function node(tag) {
  return {
    tag, children: [], style: {}, attrs: {}, dataset: {}, hidden: false, value: '', textContent: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
    replaceWith() {}, focus() {}, contains() { return false; }, remove() {},
    querySelectorAll() { return this.children; },
  };
}
const task = { id: 'task-1', name: 'AdaTwo safety watchdog', project: 'AdaTwo', type: 'scheduled' };

function make(proposal, { busyPolls = 0 } = {}) {
  let HomeView; const calls = [];
  let polls = busyPolls;
  vm.runInNewContext(source, {
    document: { createElement: node, activeElement: null, addEventListener() {}, removeEventListener() {} },
    window: { matchMedia: () => ({ matches: false, addEventListener() {} }) },
    setTimeout: (f) => { f(); return 0; }, clearTimeout: () => {},
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    fetch: async (url, opts) => {
      calls.push([url, (opts && opts.method) || 'GET', opts && opts.body ? JSON.parse(opts.body) : null]);
      if (url === '/api/todo/overdue-review') return { ok: true, json: async () => ({ task, daysOverdue: 20, dueDate: '2026-12-03' }) };
      if (url.endsWith('/talk/save')) return { ok: true, status: 200, json: async () => ({ ok: true }) };
      if (url.endsWith('/talk') && opts && opts.method === 'POST') return { ok: true, json: async () => ({ messages: [], proposal, outcomes: {}, turnsLeft: 5 }) };
      if (url.endsWith('/talk')) { const busy = polls-- > 0; return { ok: true, json: async () => ({ messages: [], proposal, outcomes: { done: 'Mark it done' }, turnsLeft: 5, busy }) }; }
      return { ok: true, json: async () => ({}) };
    },
  });
  const home = new HomeView();
  home.r = { od: node('section'), odname: node('p'), odmeta: node('p'), odacts: node('div') };
  home.append = (...c) => { home.added = c; };
  return { home, calls, talkCalls: () => calls.filter((c) => c[0].includes('/talk')) };
}
const panelOf = (home) => home.added[1];
const propOf = (home) => panelOf(home).children[2];
const buttons = (n) => n.children.find((c) => c.attrs && c.attrs.role === undefined && c.children.length) ;

test('the overdue widget has a Talk it over button, and opening it changes nothing', async () => {
  const d = make(null);
  await d.home.loadOverdue();
  assert.deepStrictEqual(d.home.r.odacts.children.map((b) => b.textContent), ['Move to…', 'Edit', 'Talk it over', 'Delete']);
  await d.home.r.odacts.children[2].onclick();
  assert.deepStrictEqual(d.talkCalls().map((c) => c[1]), ['GET'], 'only reads the talk');
  assert.strictEqual(d.talkCalls()[0][0], '/api/todo/tasks/task-1/talk');
});

test('a proposal does nothing until the confirm tap; then done posts confirm and handles the card', async () => {
  const d = make({ next: 'done', summary: 'It is finished', at: 'T1' });
  let handled = 0;
  await d.home.openTaskTalk(task, async () => { handled++; });
  assert.strictEqual(d.talkCalls().filter((c) => c[0].endsWith('/save')).length, 0);
  assert.strictEqual(propOf(d.home).hidden, false);
  const go = propOf(d.home).children.at(-1).children[0];
  assert.strictEqual(go.textContent, 'Mark done');
  await go.onclick();
  assert.deepStrictEqual(d.talkCalls().at(-1), ['/api/todo/tasks/task-1/talk/save', 'POST', { confirm: true, proposalAt: 'T1' }]);
  assert.strictEqual(handled, 1);
});

test('reschedule sends the editable date; delete needs its own Yes, delete tap; pm says Hand to VPS PM', async () => {
  const r = make({ next: 'reschedule', due: '2026-12-30', summary: 's', at: 'T2' });
  await r.home.openTaskTalk(task);
  const rp = propOf(r.home);
  const date = rp.children.find((c) => c.tag === 'input'); date.value = '2027-01-05';
  await rp.children.at(-1).children[0].onclick();
  assert.deepStrictEqual(r.talkCalls().at(-1)[2], { confirm: true, proposalAt: 'T2', due: '2027-01-05' });

  const del = make({ next: 'delete', summary: 's', at: 'T3' });
  await del.home.openTaskTalk(task);
  const db = propOf(del.home).children.at(-1).children[0];
  assert.strictEqual(db.textContent, 'Yes, delete');
  assert.strictEqual(del.calls.some((c) => c[1] === 'DELETE' || c[0].endsWith('/save')), false);
  await db.onclick();
  assert.deepStrictEqual(del.talkCalls().at(-1)[2], { confirm: true, proposalAt: 'T3', deleteConfirm: true });

  const pm = make({ next: 'pm', summary: 's', at: 'T4' });
  await pm.home.openTaskTalk(task);
  assert.strictEqual(propOf(pm.home).children.at(-1).children[0].textContent, 'Hand to VPS PM');
});

test('it polls while the agent is busy, and the panel only calls the talk endpoints', async () => {
  const d = make(null, { busyPolls: 2 });
  await d.home.openTaskTalk(task);
  assert.strictEqual(d.talkCalls().filter((c) => c[1] === 'GET').length, 3);
  const code = source.slice(source.indexOf('async openTaskTalk('), source.indexOf('// Just answered:'));
  assert.doesNotMatch(code, /method: 'DELETE'|method: 'PATCH'/);
  assert.deepStrictEqual([...code.matchAll(/fetch\(([^,)]+)/g)].map((m) => m[1]), ['base + \'/save\'', 'base', 'base', 'base']);
});
