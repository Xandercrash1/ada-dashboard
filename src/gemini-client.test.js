const test = require('node:test');
const assert = require('node:assert');

// Never touch the real usage file, and never really wait for backoff.
const usage = require('./gemini-usage');
const recorded = [];
usage.record = (model, outcome) => { recorded.push([model, outcome]); };
const realSetTimeout = global.setTimeout;
global.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, ms >= 5000 && ms <= 45000 ? 0 : ms, ...a);

process.env.GEMINI_API_KEY = 'SECRET-KEY-123';
const { generate } = require('./gemini-client');

const okBody = (text) => ({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: {} });
const jsonRes = (status, obj) => ({ status, ok: status >= 200 && status < 300, headers: { get: () => 'application/json' }, json: async () => obj });

function stubFetch(responses) {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push(url);
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
  return { calls, restore: () => { global.fetch = orig; } };
}

test('retries a 429 on the same model, then succeeds', async () => {
  const f = stubFetch([jsonRes(429, {}), jsonRes(503, {}), jsonRes(200, okBody('hi'))]);
  const logs = [];
  try {
    const r = await generate({ prompt: 'p', models: ['m1', 'm2'], log: (l) => logs.push(l) });
    assert.deepStrictEqual(r, { text: 'hi', model: 'm1' });
    assert.strictEqual(f.calls.length, 3);
    assert.ok(f.calls.every(u => u.includes('/models/m1:')));
  } finally { f.restore(); }
});

test('after four failures on a model it moves to the next model', async () => {
  const f = stubFetch([jsonRes(500, {}), jsonRes(500, {}), jsonRes(500, {}), jsonRes(500, {}), jsonRes(200, okBody('ok'))]);
  try {
    const r = await generate({ prompt: 'p', models: ['m1', 'm2'], log: () => {} });
    assert.strictEqual(r.model, 'm2');
    assert.strictEqual(f.calls.length, 5);
  } finally { f.restore(); }
});

test('a non-retryable 400 does not retry and goes to the next model', async () => {
  const f = stubFetch([jsonRes(400, { error: { message: 'bad' } }), jsonRes(200, okBody('ok'))]);
  try {
    const r = await generate({ prompt: 'p', models: ['m1', 'm2'], log: () => {} });
    assert.strictEqual(r.model, 'm2');
    assert.strictEqual(f.calls.length, 2);
  } finally { f.restore(); }
});

test('throws the last error when every model fails', async () => {
  const f = stubFetch([jsonRes(503, {})]);
  try {
    await assert.rejects(generate({ prompt: 'p', models: ['m1'], log: () => {} }), /m1: HTTP 503/);
    assert.strictEqual(f.calls.length, 4);
  } finally { f.restore(); }
});

test('the key never appears in log lines or error messages', async () => {
  const f = stubFetch([jsonRes(429, {}), new Error('network down'), jsonRes(503, {}), jsonRes(500, {})]);
  const logs = [];
  try {
    await assert.rejects(generate({ prompt: 'p', models: ['m1'], log: (l) => logs.push(l) }), (e) => !e.message.includes('SECRET-KEY-123'));
    assert.ok(logs.length > 0);
    assert.ok(logs.every(l => !l.includes('SECRET-KEY-123')));
  } finally { f.restore(); }
});

test('missing key throws NO_KEY without calling fetch', async () => {
  const f = stubFetch([jsonRes(200, okBody('x'))]);
  const savedKey = process.env.GEMINI_API_KEY, savedHome = process.env.HOME;
  delete process.env.GEMINI_API_KEY;
  process.env.HOME = '/nonexistent-home-for-test';
  try {
    await assert.rejects(generate({ prompt: 'p' }), (e) => e.code === 'NO_KEY');
    assert.strictEqual(f.calls.length, 0);
  } finally { process.env.GEMINI_API_KEY = savedKey; process.env.HOME = savedHome; f.restore(); }
});
