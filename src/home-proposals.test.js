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

// "Approve & build now" (fb-1798008842062): Alex only; approves, then starts the one build, then shows "Building…".
async function drawAs(me, calls, { buildOk = true, queued = 0 } = {}) {
  let HomeView;
  vm.runInNewContext(source, {
    document: { createElement: node },
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    setTimeout: () => 0, clearTimeout: () => {},
    fetch: async (url, opts) => {
      if (!opts) return { ok: true, json: async () => (url === '/api/loop/build-now' ? { running: true, queue: queued ? [{ ticket: 'fb-1', title: 'An idea', position: queued }] : [], status: { ticket: 'fb-1', state: 'running', message: 'Building "An idea"' } } : [{ id: 'fb-1', title: 'An idea', body: BODY }]) };
      calls.push([url, JSON.parse(opts.body)]);
      if (url === '/api/loop/build-now') return { ok: buildOk, json: async () => (buildOk ? (queued ? { ok: true, queued: true, position: queued } : { ok: true }) : { error: 'The loop is paused; unpause it first.' }) };
      return { ok: true, json: async () => ({}) };
    },
  });
  const home = new HomeView();
  home.me = me;
  home.r = { props: node('section'), psum: node('p'), prows: node('ul'), pbuild: node('p') };
  home.r.pbuild.hidden = true;
  await home.loadProposals();
  const acts = home.r.prows.children[0].children[0].children[3];
  return { home, acts };
}

test('Alex gets "Approve & build now" first; others keep the three buttons', async () => {
  let { acts } = await drawAs({ username: 'alex', role: 'admin' }, []);
  assert.deepStrictEqual(acts.children.map(b => b.textContent), ['Approve & build now', 'Approve', 'Later', 'Decline']);
  ({ acts } = await drawAs({ username: 'paige', role: 'admin' }, []));
  assert.deepStrictEqual(acts.children.map(b => b.textContent), ['Approve', 'Later', 'Decline']);
});

test('"Approve & build now" approves, then starts exactly that one build, and shows Building…', async () => {
  const calls = [];
  const { home, acts } = await drawAs({ username: 'alex', role: 'admin' }, calls);
  await acts.children[0].onclick();
  assert.deepStrictEqual(calls, [['/api/feedback/fb-1/proposal', { action: 'approve' }], ['/api/loop/build-now', { ticketId: 'fb-1' }]]);
  assert.strictEqual(home.r.pbuild.hidden, false);
  assert.match(home.r.pbuild.textContent, /Building/);
  assert.strictEqual(home.r.props.hidden, false);
});

test('a refused build says so after the approval, and plain Approve never starts a build', async () => {
  const calls = [];
  const { home, acts } = await drawAs({ username: 'alex', role: 'admin' }, calls, { buildOk: false });
  await acts.children[0].onclick();
  assert.match(home.r.pbuild.textContent, /not built now. The loop is paused/);
  const calls2 = [];
  const r2 = await drawAs({ username: 'alex', role: 'admin' }, calls2);
  await r2.acts.children[1].onclick();
  assert.deepStrictEqual(calls2, [['/api/feedback/fb-1/proposal', { action: 'approve' }]]);
});

// Build now queue (fb-1798047401653): behind a running build the answer is "Queued (#N)" with a Cancel button, not a refusal.
test('"Approve & build now" behind a running build shows Queued (#N) and a Cancel that calls the cancel route', async () => {
  const calls = [];
  const { home, acts } = await drawAs({ username: 'alex', role: 'admin' }, calls, { queued: 2 });
  await acts.children[0].onclick();
  assert.match(home.r.pbuild.textContent, /Queued \(#2\)/);
  assert.doesNotMatch(home.r.pbuild.textContent, /Building/);
  assert.strictEqual(home.cancelBtn.textContent, 'Cancel'); assert.strictEqual(home.cancelBtn.hidden, false);
  await home.cancelBtn.onclick();
  assert.deepStrictEqual(calls[calls.length - 1], ['/api/loop/build-now/cancel', { ticketId: 'fb-1' }]);
});

test('a queued ticket keeps showing its place while polled', async () => {
  const { home, acts } = await drawAs({ username: 'alex', role: 'admin' }, [], { queued: 1 });
  await acts.children[0].onclick();
  await home.pollBuild(true);
  assert.match(home.r.pbuild.textContent, /Queued \(#1\)/);
  assert.strictEqual(home.cancelBtn.hidden, false);
});
