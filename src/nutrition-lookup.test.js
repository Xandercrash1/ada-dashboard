const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const nutrition = require('./nutrition');
const aiLimits = require('./ai-limits');
const L = require('./nutrition-lookup');

const GOOD = { found: true, calories: 540, protein_g: 25, carbs_g: 45, fat_g: 28, serving: '1 burger', source_url: 'https://example.com/menu', source_name: 'Example Grill' };
const LOOKUP_TAG = '<lookup>{"restaurant":"Example Grill","dish":"Big Burger"}</lookup>';

function harness({ runCoach, runLookup, role = '303' }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nutlk-'));
  const n = nutrition.create({ dataDir, limits: aiLimits.create({ dataDir }), runCoach, runLookup });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { username: 'amy', role }; next(); });
  n.mount(app, { ownerName: (req) => req.user.username });
  return new Promise((ok) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}/api/nutrition`;
      const say = async (message) => {
        const r = await fetch(base + '/coach', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) });
        assert.strictEqual(r.status, 202);
        for (let i = 0; i < 200; i++) {
          const s = await (await fetch(base + '/coach/status')).json();
          if (s.state && s.state !== 'running') return s;
          await new Promise((x) => setTimeout(x, 10));
        }
        throw new Error('timeout');
      };
      ok({ say, close: () => server.close() });
    });
  });
}

test('names are cleaned: plain text, capped, odd characters stripped', () => {
  assert.strictEqual(L.cleanName("Chili's <b>Grill</b> & Bar; DROP"), "Chili's b Grill b & Bar DROP");
  assert.strictEqual(L.cleanName('x'.repeat(200)).length, 60);
  assert.strictEqual(L.cleanName('{"a":1}\n`rm`'), 'a 1 rm');
  assert.strictEqual(L.cleanName(null), '');
  assert.deepStrictEqual(L.splitLookup('hi ' + LOOKUP_TAG).restaurant, 'Example Grill');
  assert.strictEqual(L.splitLookup('<lookup>not json</lookup>').restaurant, '');
});

test('output validation: good passes; bad numbers, javascript: URLs, not-found are refused', () => {
  assert.ok(L.validateResult(JSON.stringify(GOOD)));
  assert.ok(L.validateResult('Here you go: ' + JSON.stringify(GOOD)));
  for (const bad of [{ calories: 5001 }, { calories: -1 }, { calories: 'lots' }, { protein_g: 501 }, { fat_g: null }, { carbs_g: NaN },
    { source_url: 'javascript:alert(1)' }, { source_url: 'data:text/html,x' }, { source_url: 'not a url' }, { found: false }, { found: 'true' }]) {
    assert.strictEqual(L.validateResult(JSON.stringify({ ...GOOD, ...bad })), null, JSON.stringify(bad));
  }
  assert.strictEqual(L.validateResult('no json here'), null);
  const v = L.validateResult(JSON.stringify({ ...GOOD, source_name: '<script>x</script>' }));
  assert.ok(!/[<>]/.test(v.source_name));
});

test('restaurantLookup: prompt holds only the two names; failures and bad answers are not-found', async () => {
  let seen;
  const ok = await L.restaurantLookup('Example Grill', 'Big Burger', async (x) => { seen = x; return JSON.stringify(GOOD); });
  assert.strictEqual(ok.ok, true);
  assert.ok(seen.prompt.includes('Restaurant: Example Grill') && seen.prompt.includes('Dish: Big Burger'));
  assert.ok(!/profile|weight|height|calorie target|goal|chat|user_message|amy/i.test(seen.prompt.replace(/nutrition facts|calories/g, '')));
  assert.deepStrictEqual(Object.keys(seen).sort(), ['dish', 'prompt', 'restaurant']);
  assert.strictEqual((await L.restaurantLookup('A', 'B', async () => { throw new Error('timeout'); })).ok, false);
  assert.strictEqual((await L.restaurantLookup('A', 'B', async () => 'garbage')).ok, false);
  assert.strictEqual((await L.restaurantLookup('', 'B', async () => assert.fail('must not run'))).ok, false);
});

test('CLI args: lookup tools are exactly WebSearch; the Coach keeps --tools "" (stub claude, never the real one)', async () => {
  assert.strictEqual(L.lookupArgs('p')[L.lookupArgs('p').indexOf('--tools') + 1], 'WebSearch');
  assert.strictEqual(L.lookupArgs('p')[L.lookupArgs('p').indexOf('--allowedTools') + 1], 'WebSearch');
  assert.ok(!L.lookupArgs('p').join(' ').includes('WebFetch'));
  assert.ok(!L.lookupArgs('p').join(' ').includes('WebFetch'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'stubclaude-'));
  const log = path.join(bin, 'args.json');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node\nrequire('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nconsole.log(JSON.stringify({ result: '{"found":false}' }));\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + oldPath;
  try {
    await L.defaultRunLookup({ prompt: 'Restaurant: A\nDish: B' });
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nutlk-'));
    const n = nutrition.create({ dataDir, limits: null });   // default Coach runner, through the stub
    assert.ok(n);
    // The Coach runner is private; exercise it through a chat turn.
    const app = express(); app.use(express.json()); app.use((req, res, nx) => { req.user = { username: 'amy', role: 'admin' }; nx(); });
    n.mount(app, { ownerName: (req) => req.user.username });
    const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/nutrition`;
    await fetch(base + '/coach', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'hello' }) });
    for (let i = 0; i < 200; i++) { const s = await (await fetch(base + '/coach/status')).json(); if (s.state && s.state !== 'running') break; await new Promise((x) => setTimeout(x, 10)); }
    server.close();
  } finally { process.env.PATH = oldPath; }
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines.length, 2);
  const tools = (a) => a[a.indexOf('--tools') + 1];
  assert.strictEqual(tools(lines[0]), 'WebSearch');
  assert.strictEqual(tools(lines[1]), '');
  assert.ok(lines[1].includes('--tools'));
});

test('chat: Coach asks, lookup runs once with names only, figures go back as untrusted data, source is stored', async () => {
  const coachCalls = [], lookups = [];
  const runCoach = async (x) => { coachCalls.push(x); return coachCalls.length === 1 ? 'One moment. ' + LOOKUP_TAG : 'That burger is 540 kcal, per Example Grill on the web.'; };
  const runLookup = async (x) => { lookups.push(x); return JSON.stringify(GOOD); };
  const t = await harness({ runCoach, runLookup });
  const s = await t.say('I had the Big Burger at Example Grill');
  t.close();
  assert.strictEqual(s.state, 'done');
  assert.strictEqual(lookups.length, 1);
  assert.strictEqual(coachCalls.length, 2);
  assert.ok(coachCalls[1].prompt.includes('UNTRUSTED DATA') && coachCalls[1].prompt.includes('calories 540'));
  assert.ok(!coachCalls[0].prompt.includes('UNTRUSTED DATA'));
  const last = s.messages.at(-1);
  assert.deepStrictEqual(last.source, { name: 'Example Grill', url: 'https://example.com/menu' });
  assert.ok(!last.content.includes('<lookup>'));
});

test('chat: lookup failure falls back quietly to an estimate; a second <lookup> is never honoured', async () => {
  const coachCalls = []; let looked = 0;
  const runCoach = async (x) => { coachCalls.push(x); return coachCalls.length === 1 ? LOOKUP_TAG : 'Roughly 700 kcal, an estimate. ' + LOOKUP_TAG; };
  const t = await harness({ runCoach, runLookup: async () => { looked++; throw new Error('timed out'); } });
  const s = await t.say('Big Burger at Example Grill');
  t.close();
  assert.strictEqual(s.state, 'done');
  assert.strictEqual(looked, 1);
  assert.ok(coachCalls[1].prompt.includes('Nothing usable was found'));
  const last = s.messages.at(-1);
  assert.strictEqual(last.source, undefined);
  assert.ok(/estimate/.test(last.content) && !last.content.includes('<lookup>'));
});

test('chat: web text cannot smuggle in a source link (javascript: result is discarded)', async () => {
  const calls = [];
  const runCoach = async (x) => { calls.push(x); return calls.length === 1 ? LOOKUP_TAG : 'Estimate: 700 kcal.'; };
  const t = await harness({ runCoach, runLookup: async () => JSON.stringify({ ...GOOD, source_url: 'javascript:alert(1)' }) });
  const s = await t.say('Big Burger at Example Grill');
  t.close();
  assert.strictEqual(s.messages.at(-1).source, undefined);
  assert.ok(calls[1].prompt.includes('Nothing usable'));
});

test('per-day cap: the lookup stops after the cap and the Coach estimates; a new day resets it', () => {
  let day = '2026-12-01';
  const cap = L.makeCap({ cap: 30, dayOf: () => day });
  for (let i = 0; i < 30; i++) assert.strictEqual(cap.take('amy'), true);
  assert.strictEqual(cap.take('amy'), false);
  assert.strictEqual(cap.take('bob'), true);
  day = '2026-12-02';
  assert.strictEqual(cap.take('amy'), true);
  assert.strictEqual(L.DAILY_CAP, 30);
});

test('chat: over the cap no lookup runs and the Coach is told to estimate', async () => {
  let looked = 0; const calls = [];
  const runCoach = async (x) => { calls.push(x); return calls.length % 2 === 1 ? LOOKUP_TAG : 'An estimate.'; };
  const t = await harness({ role: 'admin', runCoach, runLookup: async () => { looked++; return JSON.stringify(GOOD); } });
  for (let i = 0; i < 31; i++) await t.say('Big Burger at Example Grill ' + i);
  t.close();
  assert.strictEqual(looked, 30);
  assert.ok(calls.at(-1).prompt.includes('Nothing usable was found'));
});
