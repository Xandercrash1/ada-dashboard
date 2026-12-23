// The Home "Needs your decision" card (fb-1797922119762), drawn with a stub DOM like home-proposals.test.js.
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
    replaceWith() {}, focus() {}, contains() { return false; },
    querySelectorAll() { return this.children; },
  };
}
const q = (n) => ({ id: 'fb-' + n, title: 'Ticket ' + n, question: 'Question ' + n + '?', createdAt: `2026-12-2${n}T00:00:00Z` });

async function card({ items, phone = false, answer = { ok: true, status: 200, body: { editableUntil: new Date(Date.now() + 60e3).toISOString() } } }) {
  let HomeView; const posts = [];
  vm.runInNewContext(source, {
    document: { createElement: node, activeElement: null },
    window: { matchMedia: () => ({ matches: phone, addEventListener() {} }) },
    setTimeout: () => 0, clearTimeout: () => {},
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    fetch: async (url, opts) => {
      if (!opts) return { ok: true, json: async () => ({ items, recent: [] }) };
      posts.push([url, opts.method, JSON.parse(opts.body).answer]);
      return { ok: answer.ok, status: answer.status, json: async () => answer.body };
    },
  });
  const home = new HomeView();
  home.r = { dec: node('section'), dhead: node('h2'), dsum: node('p'), drows: node('ul') };
  home.r.dec.hidden = true;
  await home.loadDecisions();
  return { home, posts, rows: () => home.r.drows.children };
}
const parts = (li) => { const [title, question, label, text, err, acts] = li.children[0].children; return { title, question, label, text, err, submit: acts.children[0] }; };

test('desktop shows the 5 oldest with "N more waiting"; a phone shows 1', async () => {
  const items = [1, 2, 3, 4, 5, 6, 7].map(q);
  const d = await card({ items });
  assert.strictEqual(d.home.r.dec.hidden, false);
  assert.strictEqual(d.rows().length, 5);
  assert.strictEqual(parts(d.rows()[0]).title.textContent, 'Ticket 1');
  assert.strictEqual(parts(d.rows()[0]).question.textContent, 'Question 1?');
  assert.strictEqual(d.home.r.dhead.textContent, 'Needs your decision (7)');
  assert.strictEqual(d.home.r.dsum.textContent, '7 questions waiting · 2 more waiting');
  const p = await card({ items, phone: true });
  assert.strictEqual(p.rows().length, 1);
  assert.strictEqual(p.home.r.dsum.textContent, '7 questions waiting · 6 more waiting');
});

test('the card is hidden when nothing is waiting, and only loaded for admins', async () => {
  const d = await card({ items: [] });
  assert.strictEqual(d.home.r.dec.hidden, true);
  assert.match(source, /if \(this\.isAdmin\) this\.loadDecisions\(\);/);
});

test('submit posts the answer, and the next question slides in', async () => {
  const d = await card({ items: [1, 2, 3].map(q), phone: true });
  const first = parts(d.rows()[0]);
  first.text.value = '  Blue  ';
  await first.submit.onclick();
  assert.deepStrictEqual(d.posts, [['/api/decisions/fb-1/answer', 'POST', 'Blue']]);
  // the sent row (editable for a minute) and then the next question, marked to slide in
  const [sent, next] = d.rows();
  assert.strictEqual(sent.children[0].children[1].textContent, 'Sent: Blue');
  assert.strictEqual(sent.children[0].children[3].children[0].textContent, 'Edit');
  assert.strictEqual(parts(next).title.textContent, 'Ticket 2');
  assert.strictEqual(next.className, 'h-dec-in');
  assert.strictEqual(d.home.r.dsum.textContent, '2 questions waiting · 1 more waiting');
});

test('an empty answer is not sent', async () => {
  const d = await card({ items: [q(1)] });
  const r = parts(d.rows()[0]);
  r.text.value = '   ';
  await r.submit.onclick();
  assert.deepStrictEqual(d.posts, []);
  assert.strictEqual(r.err.hidden, false); assert.strictEqual(r.err.textContent, 'Type an answer first.');
});

test('a refused answer shows the server’s reason and keeps the text', async () => {
  const d = await card({ items: [q(1)], answer: { ok: false, status: 500, body: { error: 'Disk full' } } });
  const r = parts(d.rows()[0]);
  r.text.value = 'Yes';
  await r.submit.onclick();
  assert.strictEqual(r.err.textContent, 'Disk full'); assert.strictEqual(r.submit.disabled, false); assert.strictEqual(r.text.value, 'Yes');
});
