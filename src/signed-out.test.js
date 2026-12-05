// Tests for the "You've been signed out" banner in public/index.html's fetch wrapper. Run: node --test src/signed-out.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const source = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('window.fetch = async function'));
const tick = () => new Promise((r) => setImmediate(r));

// Runs the real head script against stubbed responses: status(path) answers every request.
async function page(status, role = 'admin') {
  const calls = [], shown = [];
  const element = () => ({ style: {}, children: [], setAttribute() {}, append(...c) { this.children.push(...c); } });
  const location = { origin: 'https://ada.test', href: 'https://ada.test/nutrition', pathname: '/nutrition' };
  const ctx = {
    URL, Response, location,
    document: { createElement: element, body: { appendChild: (el) => shown.push(el) } },
    fetch: async (input) => {
      const p = new URL((input && input.url) || String(input), location.href).pathname;
      calls.push(p);
      return new Response(JSON.stringify({ role }), { status: status(p) });
    },
  };
  ctx.window = ctx;
  vm.runInNewContext(source, ctx);
  await ctx.__meReady;
  calls.length = 0;
  return { ctx, calls, shown, location };
}

test('repeated 401s: one /api/me check, one banner, no redirect; the button carries the current path', async () => {
  let out = false;
  const s = await page(() => (out ? 401 : 200));
  out = true;
  const res = await Promise.all([s.ctx.fetch('/api/todo'), s.ctx.fetch('/api/weather'), s.ctx.fetch('https://ada.test/api/pages?x=1')]);
  await tick();
  await s.ctx.fetch('/api/todo');
  await tick();
  assert.deepStrictEqual(res.map((r) => r.status), [401, 401, 401]);
  assert.strictEqual(s.calls.filter((p) => p === '/api/me').length, 1);
  assert.strictEqual(s.shown.length, 1);
  assert.strictEqual(s.location.href, 'https://ada.test/nutrition');
  const [text, button] = s.shown[0].children;
  assert.match(text.textContent, /signed out/);
  assert.strictEqual(button.textContent, 'Sign in');
  button.onclick();
  assert.strictEqual(s.location.href, '/login?redirect=%2Fnutrition');
});

test('a lone 401 while /api/me still answers 200 shows nothing, and a later sign-out is still noticed', async () => {
  let out = false;
  const s = await page((p) => (out || p === '/api/todo' ? 401 : 200));
  await s.ctx.fetch('/api/todo');
  await tick();
  assert.strictEqual(s.shown.length, 0);
  out = true;
  await s.ctx.fetch('/api/todo');
  await tick();
  assert.strictEqual(s.shown.length, 1);
});

test('a wrong password at /api/login and a 401 from another site are ignored', async () => {
  let out = false;
  const s = await page(() => (out ? 401 : 200));
  out = true;
  await s.ctx.fetch('/api/login', { method: 'POST' });
  await s.ctx.fetch('https://elsewhere.test/api/todo');
  await tick();
  assert.deepStrictEqual(s.calls, ['/api/login', '/api/todo']);
  assert.strictEqual(s.shown.length, 0);
});

test('normal and guest sessions show nothing', async () => {
  for (const role of ['admin', 'guest']) {
    const s = await page(() => 200, role);
    await s.ctx.fetch('/api/todo');
    await s.ctx.fetch('/api/system');
    await tick();
    assert.strictEqual(s.shown.length, 0, role);
  }
});
