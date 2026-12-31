'use strict';
// The chore board on Home: <ada-chore-board> (public/components/ChoreBoardWidget.js) and how HomeView places and
// loads it. Both are loaded in vm with just enough fake DOM, the same way home-proposals.test.js does.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const widgetSrc = fs.readFileSync(path.join(__dirname, '../public/components/ChoreBoardWidget.js'), 'utf8');
const homeSrc = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

function node(tag) {
  return {
    tag, children: [], style: {}, attrs: {}, hidden: false, textContent: '', className: '', value: '', disabled: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
    querySelectorAll() { return this.children; },
  };
}
// Every node under n, depth first.
function all(n) { return [n, ...(n.children || []).flatMap(all)]; }
const buttons = (n, text) => all(n).filter(x => x.tag === 'button' && x.textContent === text);

const ROWS = [{ id: 'c1', name: 'Vacuum', due: '2026-12-01', late: true }, { id: 'c2', name: 'Scrub the shower', due: null }];

function loadWidget(respond) {
  let Cls;
  const calls = [];
  vm.runInNewContext(widgetSrc, {
    document: { createElement: node, dispatchEvent() {} },
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    HTMLElement: class { append(...c) { (this.children = this.children || []).push(...c); } },
    customElements: { get: () => undefined, define: (name, cls) => { assert.strictEqual(name, 'ada-chore-board'); Cls = cls; } },
    fetch: async (url, opts) => {
      calls.push([url, opts && opts.body ? JSON.parse(opts.body) : null]);
      const r = respond(url, opts);
      return { ok: r.status === undefined || r.status < 400, status: r.status || 200, json: async () => r.body };
    },
  });
  const w = new Cls();
  w.connectedCallback();
  return { w, calls };
}

test('rows show each chore with Claim and Complete; overdue is marked', async () => {
  const { w } = loadWidget(() => ({ body: { date: '2026-12-31', hidden: false, claimed: null, rows: ROWS } }));
  await w.load();
  assert.strictEqual(w.r.sum.textContent, '2 chores for today');
  assert.strictEqual(w.r.rows.children.length, 2);
  const first = w.r.rows.children[0];
  assert.deepStrictEqual(all(first).filter(x => x.tag === 'button').map(b => b.textContent), ['Claim', 'Complete']);
  assert.ok(all(first).some(x => x.className === 'h-late' && x.textContent === 'Overdue'));
  assert.ok(all(first).some(x => x.textContent === 'Vacuum'));
});

test('Claim posts, and the board collapses to the claimed chore with Complete and Unclaim', async () => {
  const { w, calls } = loadWidget((url) => (url.endsWith('/claim')
    ? { body: { board: { hidden: false, claimed: 'c1', rows: [ROWS[0]] } } }
    : { body: { hidden: false, claimed: null, rows: ROWS } }));
  await w.load();
  await buttons(w.r.rows, 'Claim')[0].onclick();
  assert.deepStrictEqual(calls[1][0], '/api/chores/c1/claim');
  assert.strictEqual(w.r.rows.children.length, 1);
  assert.strictEqual(w.r.sum.textContent, 'Your chore');
  assert.deepStrictEqual(all(w.r.rows).filter(x => x.tag === 'button').map(b => b.textContent), ['Unclaim', 'Complete']);
  assert.strictEqual(buttons(w.r.rows, 'Unclaim')[0].className, 'h-link');
});

test('a lost claim race shows "already claimed by" and the shrunken board', async () => {
  const { w } = loadWidget((url) => (url.endsWith('/claim')
    ? { status: 409, body: { error: 'Already claimed by Paige.', board: { hidden: false, claimed: null, rows: [ROWS[1]] } } }
    : { body: { hidden: false, claimed: null, rows: ROWS } }));
  await w.load();
  await buttons(w.r.rows, 'Claim')[0].onclick();
  assert.deepStrictEqual([w.r.err.hidden, w.r.err.textContent], [false, 'Already claimed by Paige.']);
  assert.strictEqual(w.r.rows.children.length, 1);
});

test('after completing a claimed chore the board shows nothing until midnight', async () => {
  const { w, calls } = loadWidget((url) => (url.endsWith('/complete')
    ? { body: { board: { hidden: true, claimed: null, rows: [] } } }
    : { body: { hidden: false, claimed: 'c1', rows: [ROWS[0]] } }));
  await w.load();
  await buttons(w.r.rows, 'Complete')[0].onclick();
  assert.strictEqual(calls[1][0], '/api/chores/c1/complete');
  assert.strictEqual(w.r.rows.children.length, 0);
  assert.match(w.r.sum.textContent, /Done for today/);
});

test('Create chore posts the name and optional date, and says it joins tomorrow', async () => {
  const { w, calls } = loadWidget((url) => (url === '/api/chores'
    ? { status: 201, body: { task: { id: 'n1' }, board: { hidden: false, claimed: null, rows: ROWS } } }
    : { body: { hidden: false, claimed: null, rows: ROWS } }));
  await w.load();
  w.r.add.onclick();
  assert.strictEqual(w.r.form.hidden, false);
  await w.r.form.onsubmit({ preventDefault() {} });
  assert.strictEqual(calls.length, 1, 'an empty name is not sent');
  assert.strictEqual(w.r.ferr.hidden, false);
  w.r.name.value = ' Mop the floor ';
  w.r.due.value = '2027-01-02';
  await w.r.form.onsubmit({ preventDefault() {} });
  assert.deepStrictEqual(calls[1], ['/api/chores', { name: 'Mop the floor', dueDate: '2027-01-02' }]);
  assert.strictEqual(w.r.form.hidden, true);
  assert.match(w.r.note.textContent, /joins the board from tomorrow/);
});

test('the widget never writes HTML from data', () => {
  assert.doesNotMatch(widgetSrc, /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('HomeView puts the Chores section directly above Today (the tasks) and loads it only for admin and 303', () => {
  const chores = homeSrc.indexOf('data-r="chores"');
  const cols = homeSrc.indexOf('<div class="h-cols">');
  const today = homeSrc.indexOf('<section aria-labelledby="h-today">');
  assert.ok(chores > 0 && chores < cols && cols < today, 'Chores comes right before the column block that starts with Today');
  assert.strictEqual(homeSrc.slice(homeSrc.indexOf('</section>', chores) + '</section>'.length, cols).trim(), '', 'nothing in between');
  assert.match(homeSrc.slice(chores, cols), /^data-r="chores" hidden><h2 id="h-chores">Chores<\/h2><ada-chore-board data-r="chboard"><\/ada-chore-board><\/section>/);
  assert.match(homeSrc, /this\.loadChores\(\);\n\s*this\.loadTasks\(\);/, 'show() loads the chores with the tasks');

  let HomeView;
  vm.runInNewContext(homeSrc, { document: { createElement: node }, HTMLElement: class {}, customElements: { define: (n, c) => { HomeView = c; } } });
  for (const [role, shown] of [['admin', true], ['303', true], ['guest', false], [undefined, false]]) {
    const home = new HomeView();
    let loads = 0;
    home.me = { username: role ? 'someone' : '', role };
    home.r = { chores: node('section'), chboard: { load: () => { loads += 1; } } };
    home.r.chores.hidden = true;
    home.loadChores();
    assert.deepStrictEqual([home.r.chores.hidden, loads], [!shown, shown ? 1 : 0], `role ${role}`);
  }
});

test('index.js loads the widget before HomeView', () => {
  const idx = fs.readFileSync(path.join(__dirname, '../public/components/index.js'), 'utf8');
  assert.ok(idx.indexOf("import './ChoreBoardWidget.js'") > 0 && idx.indexOf("import './ChoreBoardWidget.js'") < idx.indexOf("import './HomeView.js'"));
});

test('review fix: a chore completed on the board leaves Today at once; a task ticked in Today refreshes the board', async () => {
  assert.match(homeSrc, /document\.addEventListener\('ada-chore-done', this\.onChoreDone\)/);
  assert.match(homeSrc, /document\.removeEventListener\('ada-chore-done', this\.onChoreDone\)/);
  assert.match(widgetSrc, /dispatchEvent\(new CustomEvent\('ada-chore-done'/);
  let HomeView;
  vm.runInNewContext(homeSrc, { document: { createElement: node }, HTMLElement: class {}, customElements: { define: (n, c) => { HomeView = c; } },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const home = new HomeView();
  let reloads = 0, boardLoads = 0;
  home.me = { username: 'alex', role: 'admin' };
  home.tasks = [{ id: 'c1', name: 'Vacuum' }, { id: 'x', name: 'Other' }];
  home.doneIds = new Set();
  home.events = [];
  home.r = { tasks: node('ul'), all: node('button'), sum: node('p'), retry: node('button'), chores: node('section'), chboard: { load: () => { boardLoads += 1; } } };
  home.loadTasks = () => { reloads += 1; };
  home.choreDone('c1');
  assert.deepStrictEqual([home.doneIds.has('c1'), reloads], [true, 1]);
  const box = all(home.r.tasks).find(x => x.tag === 'input');
  assert.deepStrictEqual([box.checked, box.disabled], [true, true], 'the Today box can\'t be ticked again');
  await home.complete({ id: 'x', name: 'Other' }, node('input'));
  assert.strictEqual(boardLoads, 1);
});
