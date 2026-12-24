'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRefreshLimiter, maybeRefresh } = require('./refresh-limit');

function rig() {
  let t = 1000000, pulls = 0;
  const limiter = createRefreshLimiter({ now: () => t });
  const call = (isAdmin, query = { refresh: '1' }) => maybeRefresh({ query, isAdmin, limiter, pull: async () => { pulls++; } });
  return { call, advance: (ms) => { t += ms; }, pulls: () => pulls };
}

test('non-admin refresh=1: honoured once per 60 s server-wide, then served from storage', async () => {
  const r = rig();
  assert.equal(await r.call(false), true);
  r.advance(30000);
  assert.equal(await r.call(false), false);
  assert.equal(r.pulls(), 1);
  r.advance(30001);
  assert.equal(await r.call(false), true);
  assert.equal(r.pulls(), 2);
});

test('admin refresh=1 pulls, with a 10 s floor', async () => {
  const r = rig();
  assert.equal(await r.call(true), true);
  r.advance(5000);
  assert.equal(await r.call(true), false);
  r.advance(5000);
  assert.equal(await r.call(true), true);
  assert.equal(r.pulls(), 2);
});

test('the normal list (no refresh) never pulls', async () => {
  const r = rig();
  assert.equal(await r.call(false, {}), false);
  assert.equal(await r.call(true, { refresh: '0' }), false);
  assert.equal(r.pulls(), 0);
});

test('server.js uses the limiter on /api/messages', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'server.js'), 'utf8');
  assert.match(src, /app\.get\('\/api\/messages'[\s\S]{0,400}maybeRefresh\(/);
  assert.ok(!/if \(req\.query\.refresh === '1'\) await pullContactMessages\(\)/.test(src));
});
