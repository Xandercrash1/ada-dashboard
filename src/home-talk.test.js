// "Talk it over" on the Home decision card (fb-1798005618388), drawn with a stub DOM like home-decisions.test.js.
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
const q = (n) => ({ id: 'fb-' + n, title: 'Ticket ' + n, question: 'Question ' + n + '?', createdAt: `2026-12-2${n}T00:00:00Z` });

async function card({ items = [], talks = [], phone = false }) {
  let HomeView; const posts = [];
  vm.runInNewContext(source, {
    document: { createElement: node, activeElement: null, addEventListener() {}, removeEventListener() {} },
    window: { matchMedia: () => ({ matches: phone, addEventListener() {} }) },
    setTimeout: () => 0, clearTimeout: () => {},
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    fetch: async (url, opts) => {
      if (!opts) return { ok: true, json: async () => (url === '/api/decisions/talks' ? { talks } : { items, recent: [] }) };
      posts.push([url, opts.method, JSON.parse(opts.body)]);
      return { ok: true, status: 200, json: async () => ({ editableUntil: new Date(Date.now() + 60e3).toISOString() }) };
    },
  });
  const home = new HomeView();
  home.r = { dec: node('section'), dhead: node('h2'), dsum: node('p'), drows: node('ul') };
  home.r.dec.hidden = true;
  const opened = [];
  home.openTalk = (t) => opened.push(t.id);
  await home.loadDecisions();
  return { home, posts, opened, rows: () => home.r.drows.children };
}

test('each question has a Talk it over button next to Submit', async () => {
  const d = await card({ items: [q(1)] });
  const acts = d.rows()[0].children[0].children[5];
  assert.deepStrictEqual(acts.children.map((b) => b.textContent), ['Submit', 'Talk it over']);
  acts.children[1].onclick();
  assert.deepStrictEqual(d.opened, ['fb-1']);
  assert.deepStrictEqual(d.posts, [], 'opening the talk changes nothing');
});

test('tickets answered "see me" wait on the card with their bubble, even with no questions', async () => {
  const d = await card({ talks: [{ id: 'fb-9', title: 'Old see-me', question: 'red or blue?' }] });
  assert.strictEqual(d.home.r.dec.hidden, false);
  assert.strictEqual(d.home.r.dhead.textContent, 'Needs your decision (1)');
  assert.strictEqual(d.home.r.dsum.textContent, '1 to talk over');
  const [title, note, acts] = d.rows()[0].children[0].children;
  assert.strictEqual(title.textContent, 'Old see-me'); assert.strictEqual(note.textContent, 'You asked to talk this over.');
  acts.children[0].onclick();
  assert.deepStrictEqual(d.opened, ['fb-9']);
});

test('questions and talks together; a phone shows one of each', async () => {
  const d = await card({ items: [q(1), q(2)], talks: [{ id: 'fb-8', title: 'A' }, { id: 'fb-9', title: 'B', started: true }], phone: true });
  assert.strictEqual(d.home.r.dhead.textContent, 'Needs your decision (4)');
  assert.strictEqual(d.home.r.dsum.textContent, '2 questions waiting · showing 1 · 2 to talk over');
  assert.strictEqual(d.rows().length, 2);
  const w = await card({ items: [q(1)], talks: [{ id: 'fb-8', title: 'A' }, { id: 'fb-9', title: 'B', started: true }] });
  assert.strictEqual(w.rows().length, 3);
  assert.strictEqual(w.rows()[2].children[0].children[1].textContent, 'You started talking this over.');
});

test('answering "see me" opens the talk at once', async () => {
  const d = await card({ items: [q(1), q(2)] });
  const [, , , text, , acts] = d.rows()[0].children[0].children;
  text.value = 'See me';
  await acts.children[0].onclick();
  assert.deepStrictEqual(d.posts.map((p) => p[2].answer), ['See me']);
  assert.deepStrictEqual(d.opened, ['fb-1']);
  // its bubble waits behind the one-minute "Sent" row, not beside it
  assert.strictEqual(d.rows().filter((li) => li.children[0].children[1].textContent === 'You asked to talk this over.').length, 0);
  assert.strictEqual(JSON.stringify(d.home.decTalks.map((t) => t.id)), '["fb-1"]');
});

test('any other answer does not open it', async () => {
  const d = await card({ items: [q(1)] });
  const [, , , text, , acts] = d.rows()[0].children[0].children;
  text.value = 'build it later';
  await acts.children[0].onclick();
  assert.deepStrictEqual(d.opened, []);
});

test('the panel is a bottom sheet on phones and a side panel on desktop, and Save is the only write', () => {
  assert.match(source, /\.h-talk \{ position: fixed;[^}]*bottom: 0;/);
  assert.match(source, /@media \(min-width: 760px\) \{ \.h-talk \{ left: auto; top: 0; width: 26rem;/);
  // the only POSTs from the panel: a chat message and the save
  const talkCode = source.slice(source.indexOf('async openTalk('), source.indexOf('closeTalk() {'));
  assert.deepStrictEqual([...talkCode.matchAll(/fetch\(`([^`]+)`/g)].map((m) => m[1]), ['/api/decisions/${encodeURIComponent(t.id)}/talk/save', '/api/decisions/${encodeURIComponent(t.id)}/talk', '/api/decisions/${encodeURIComponent(t.id)}/talk', '/api/decisions/${encodeURIComponent(t.id)}/talk']);
  assert.match(talkCode, /\['Close as done', 'done'\], \['Close as won’t do', 'wont-do'\]/);
});

// 2026-12-23: reopening a talk while the agent is still thinking waits for the saved answer instead of showing nothing.
test('reopening during thinking polls until the answer is saved', () => {
  const talkCode = source.slice(source.indexOf('async openTalk('), source.indexOf('closeTalk() {'));
  assert.match(talkCode, /while \(state && state\.busy && this\.talkOpen/);
});

// fb-1798065693139: on a phone the panel must sit above the top bar chips, toasts and bell dropdown, and stay below the status bar.
test('Talk it over panel stacks above the top bar and clears the safe area', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const z = (re, src) => { const m = src.match(re); assert.ok(m, 'no match for ' + re); return Number(m[1]); };
  const topZ = Math.max(z(/\.ntf-panel \{[^}]*z-index: (\d+)/, html), z(/id="ntf-toasts"[^>]*z-\[(\d+)\]/, html));
  assert.ok(z(/\.h-talk-back \{[^}]*z-index: (\d+)/, source) > topZ, 'backdrop above top bar layers');
  assert.ok(z(/\.h-talk \{[^}]*z-index: (\d+)/, source) > z(/\.h-talk-back \{[^}]*z-index: (\d+)/, source), 'panel above backdrop');
  const rule = source.match(/\.h-talk \{[^}]*\}/)[0];
  assert.match(rule, /max-height: calc\(100dvh - env\(safe-area-inset-top/, 'height leaves room under the status bar');
});
