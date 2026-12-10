const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');
const BODY = 'The problem.\n\nThe change.\nThe risk.';

// Just enough of an element for the Proposals card.
function node(tag) {
  return {
    tag, children: [], style: {}, attrs: {}, hidden: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
    querySelectorAll() { return this.children; },
  };
}

// Draws the card with one proposal and returns the parts of its row.
async function draw(posts, postOk = true) {
  let HomeView;
  vm.runInNewContext(source, {
    document: { createElement: node },
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    fetch: async (url, opts) => {
      if (!opts) return { ok: true, json: async () => [{ id: 'fb-1', title: 'An idea', body: BODY }] };
      posts.push([url, JSON.parse(opts.body).action]);
      return { ok: postOk };
    },
  });
  const home = new HomeView();
  home.r = { props: node('section'), psum: node('p'), prows: node('ul') };
  await home.loadProposals();
  const [name, why, full, acts] = home.r.prows.children[0].children[0].children;
  return { name, why, full, acts };
}

test('tapping an idea title shows the whole body, and tapping again hides it', async () => {
  const { name, why, full } = await draw([]);
  assert.strictEqual(name.tag, 'button');
  assert.strictEqual(full.textContent, BODY);
  assert.deepStrictEqual([full.hidden, why.hidden, name.attrs['aria-expanded']], [true, false, 'false']);
  name.onclick();
  assert.deepStrictEqual([full.hidden, why.hidden, name.attrs['aria-expanded']], [false, true, 'true']);
  name.onclick();
  assert.deepStrictEqual([full.hidden, why.hidden, name.attrs['aria-expanded']], [true, false, 'false']);
});

test('each proposal button still posts its own action', async () => {
  const posts = [];
  const { acts } = await draw(posts);
  for (const b of acts.children) await b.onclick();
  assert.deepStrictEqual(posts, ['approve', 'later', 'decline'].map(a => ['/api/feedback/fb-1/proposal', a]));
});

test('a failed answer is visible even with the body open', async () => {
  const { name, why, acts } = await draw([], false);
  name.onclick();
  await acts.children[0].onclick();
  assert.strictEqual(why.hidden, false);
  assert.match(why.textContent, /didn.t save/);
});
