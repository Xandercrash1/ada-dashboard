const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

function node(tag) {
  return {
    tag, children: [], style: {}, attrs: {}, hidden: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
  };
}

const TASKS = [
  { id: 't2', autoKind: 'deploy', autoKey: 'fb-2', name: 'Deploy: Newer (tested)', createdAt: '2026-12-02', notes: 'Ticket fb-2. Checking this off.\n\nSecond summary.\nMore.' },
  { id: 't0', autoKind: 'other', name: 'Buy milk' },
  { id: 't1', autoKind: 'deploy', autoKey: 'fb-1', name: 'Deploy: Older (tested)', createdAt: '2026-12-01', notes: 'Ticket fb-1. Checking this off.\n\nFirst summary.' },
];

function draw({ confirmAnswer = true, stage = 'deployed', tasks = TASKS } = {}) {
  const calls = [], confirms = [];
  let HomeView;
  vm.runInNewContext(source, {
    document: { createElement: node },
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    setTimeout: () => 0, clearTimeout: () => {},
    confirm: (msg) => { confirms.push(msg); return confirmAnswer; },
    fetch: async (url, opts) => {
      if (!opts) return { ok: true, json: async () => (url === '/api/feedback' ? [{ id: 'fb-1', stage }] : tasks) };
      calls.push([url, opts.body ? JSON.parse(opts.body) : null]);
      if (!opts.body) return { ok: false, status: 409, json: async () => ({ needsConfirm: true, error: 'Are you sure?' }) };
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  const home = new HomeView();
  home.r = { dep: node('section'), dsm: node('p'), dprows: node('ul') };
  return { home, calls, confirms };
}
const parts = (home, i) => home.r.dprows.children[i].children[0].children;   // name, why, acts, status

test('lists the open Deploy tasks oldest first, with a clean title and the short summary', async () => {
  const { home } = draw();
  await home.loadDeploys();
  assert.strictEqual(home.r.dep.hidden, false);
  assert.strictEqual(home.r.dprows.children.length, 2);
  const [name, why, acts] = parts(home, 0);
  assert.strictEqual(name.textContent, 'Older');
  assert.strictEqual(why.textContent, 'First summary.');
  assert.strictEqual(acts.children[0].textContent, 'Deploy');
  assert.strictEqual(parts(home, 1)[0].textContent, 'Newer');
});

test('hidden when no Deploy task is waiting', async () => {
  const { home } = draw({ tasks: [TASKS[1]] });
  await home.loadDeploys();
  assert.strictEqual(home.r.dep.hidden, true);
});

test('declining the confirm deploys nothing', async () => {
  const { home, calls, confirms } = draw({ confirmAnswer: false });
  await home.loadDeploys();
  await parts(home, 0)[2].children[0].onclick();
  assert.deepStrictEqual(confirms, ['Are you sure?']);
  assert.ok(calls.every(c => !c[1] || c[1].confirm !== true));
});

test('Deploy confirms, then only calls the existing complete route with confirm:true, and shows the result', async () => {
  const { home, calls, confirms } = draw();
  await home.loadDeploys();
  await parts(home, 0)[2].children[0].onclick();
  assert.deepStrictEqual(confirms, ['Are you sure?']);
  assert.deepStrictEqual(calls, [['/api/todo/tasks/t1/complete', null], ['/api/todo/tasks/t1/complete', { confirm: true }]]);
  await home.pollDeploys();
  const out = home.r.dprows.children.map(li => li.children[0].children[3].textContent);
  assert.ok(out.includes('Deployed.'));
});

test('a deploy that was given back says so', async () => {
  const { home } = draw({ stage: 'ready' });
  await home.loadDeploys();
  await parts(home, 0)[2].children[0].onclick();
  await home.pollDeploys();
  const out = home.r.dprows.children.map(li => li.children[0].children[3].textContent).join('|');
  assert.match(out, /Gave back/);
});
