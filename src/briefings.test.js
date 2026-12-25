const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { create, firstLine } = require('./briefings');

const get = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => {
    let b = '';
    res.on('data', (c) => (b += c));
    res.on('end', () => resolve({ status: res.statusCode, body: b }));
  }).on('error', reject);
});

async function setup(files, alex = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefings-'));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t);
  const app = express();
  create({ isAlexReq: () => alex, dir }).mount(app);
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, done: () => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('list is newest first with date and first line', async () => {
  const s = await setup({ '2026-12-22.md': '# Mon briefing\nbody', '2026-12-24.md': '\n\nThursday!\nmore', '2026-12-23.txt': 'Tue' });
  try {
    const r = await get(s.port, '/api/briefings');
    assert.strictEqual(r.status, 200);
    const items = JSON.parse(r.body).items;
    assert.deepStrictEqual(items.map((i) => i.id), ['2026-12-24.md', '2026-12-23.txt', '2026-12-22.md']);
    assert.strictEqual(items[0].date, '2026-12-24');
    assert.strictEqual(items[0].firstLine, 'Thursday!');
    assert.strictEqual(items[2].firstLine, 'Mon briefing');
  } finally { s.done(); }
});

test('read returns the text; unknown and traversal ids are 404', async () => {
  const s = await setup({ '2026-12-24.md': 'hello\nworld' });
  try {
    const ok = await get(s.port, '/api/briefings/2026-12-24.md');
    assert.strictEqual(JSON.parse(ok.body).text, 'hello\nworld');
    assert.strictEqual((await get(s.port, '/api/briefings/nope.md')).status, 404);
    assert.strictEqual((await get(s.port, '/api/briefings/..%2Fetc')).status, 404);
    assert.strictEqual((await get(s.port, '/api/briefings/..')).status, 404);
  } finally { s.done(); }
});

test('anyone but Alex gets 403 on the page and both routes', async () => {
  const s = await setup({ '2026-12-24.md': 'secret' }, false);
  try {
    for (const p of ['/briefings', '/api/briefings', '/api/briefings/2026-12-24.md']) {
      const r = await get(s.port, p);
      assert.strictEqual(r.status, 403, p);
      assert.ok(!r.body.includes('secret'));
    }
  } finally { s.done(); }
});

test('missing archive folder lists nothing; page serves for Alex', async () => {
  const app = express();
  create({ isAlexReq: () => true, dir: path.join(os.tmpdir(), 'no-such-briefings-dir') }).mount(app);
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    assert.deepStrictEqual(JSON.parse((await get(port, '/api/briefings')).body).items, []);
    const page = await get(port, '/briefings');
    assert.strictEqual(page.status, 200);
    assert.match(page.body, /Briefings/);
  } finally { srv.close(); }
});

test('firstLine strips markdown marks and handles empty', () => {
  assert.strictEqual(firstLine('## Hi'), 'Hi');
  assert.strictEqual(firstLine('  \n'), '(empty)');
});
