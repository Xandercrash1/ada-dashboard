const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

// Ticks a Deploy task: the first POST answers 409 needsConfirm, the second answers `second`.
async function tick(answer, second) {
  let HomeView;
  const posts = [], asked = [];
  const window = { ME: { username: 'sam', role: '303' }, adaConfirm: async (o) => { asked.push(o); return answer; } };
  const fetch = async (url, opts) => {
    posts.push(opts && opts.body ? 'confirm' : 'first');
    if (!opts.body) return { ok: false, status: 409, json: async () => ({ needsConfirm: true, error: 'Deploy it?' }) };
    return { ...second, json: async () => ({}) };
  };
  vm.runInNewContext(source, {
    document: {}, window, fetch, HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
  });
  const home = new HomeView();
  const state = { loads: 0 };
  home.r = { sum: { textContent: '' } };
  home.drawSummary = () => {};
  home.loadTasks = () => { state.loads++; };
  home.doneIds = new Set();
  const box = { disabled: false, checked: true };
  await home.complete({ id: 't1', name: 'Deploy: X' }, box);
  return { posts, asked, box, home, state };
}

test('confirming a deploy uses the app dialog and shows Deploying…', async () => {
  const r = await tick(true, { ok: true, status: 200 });
  assert.strictEqual(r.asked.length, 1);
  assert.deepStrictEqual(r.posts, ['first', 'confirm']);
  assert.strictEqual(r.home.r.sum.textContent, 'Deploying…');
});

test('cancelling the deploy unticks quietly', async () => {
  const r = await tick(false, { ok: true, status: 200 });
  assert.deepStrictEqual(r.posts, ['first']);
  assert.strictEqual(r.box.checked, false);
  assert.strictEqual(r.box.disabled, false);
  assert.strictEqual(r.home.r.sum.textContent, '');
});

test('a 404 after confirming counts as already done', async () => {
  const r = await tick(true, { ok: false, status: 404 });
  assert.strictEqual(r.home.r.sum.textContent, '');
  assert.strictEqual(r.state.loads, 1);
  assert.strictEqual(r.box.checked, true);
});
