// Tests for decision-talk.js, "Talk it over" on the Home decision card (fb-1798005618388).
// Run: node --test src/decision-talk.test.js. The model is a stub: no real model call is ever made here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const T = require('./ticket-store');
const D = require('./decisions');
const K = require('./decision-talk');

const servers = new Set();
test.after(() => { for (const s of servers) { s.closeAllConnections(); if (s.listening) s.close(); } });

const SEE_ME = '[alex] 2026-12-23 00:41: see me. Alex wants to talk this over; the VPS PM raises it in chat.';
const decide = (next, summary = 'Use blue.') => `Sounds settled.\nDECISION: ${JSON.stringify({ next, summary })}`;

async function harness({ replies = [], callsPerHour, sync } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-'));
  const tickets = T.open(dir);
  let now = Date.parse('2026-12-23T06:00:00Z');
  const asked = [];
  const runModel = async (x) => { asked.push(x); const r = replies.shift(); if (r instanceof Error) throw r; return { text: typeof r === 'function' ? await r() : r }; };
  const app = express(); app.use(express.json());
  // x-user: "alex" (admin), "amy" (another admin), "303"/"guest" (not admin), "system" (loopback stand-in)
  app.use((req, _res, next) => { const u = req.get('x-user') || 'alex'; req.user = { username: u, role: ['alex', 'amy', 'system'].includes(u) ? 'admin' : u }; next(); });
  const isAlex = (req) => req.user.role === 'admin' && ['alex', 'system'].includes(req.user.username);
  D.create({ tickets, isAdminReq: isAlex, clock: () => new Date(now) }).mount(app);
  K.create({ tickets, isAdminReq: isAlex, runModel, dataDir: dir, ...(sync ? { sync } : {}), clock: () => new Date(now), ...(callsPerHour ? { callsPerHour } : {}) }).mount(app);
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  servers.add(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, user = 'alex') => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-user': user }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const add = (f) => tickets.mutate((items) => { const t = { status: 'new', type: 'feature', createdAt: new Date(now).toISOString(), ...f }; items.push(t); return t; });
  const get = (id) => tickets.read().find((t) => t.id === id);
  const talks = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'decision-talks.json'), 'utf8')); } catch (e) { return {}; } };
  return { dir, tickets, call, add, get, asked, talks, tick: (ms) => { now += ms; } };
}

test('every route answers 403 for anyone but Alex (another admin too) and changes nothing', async () => {
  const h = await harness({ replies: [decide('pm')] });
  h.add({ id: 'fb-1', title: 'Pick a colour', stage: 'pm', notes: SEE_ME });
  const before = JSON.stringify(h.tickets.read());
  for (const user of ['303', 'guest', 'pages', 'amy']) {
    assert.strictEqual((await h.call('GET', '/api/decisions/talks', undefined, user)).status, 403, user);
    assert.strictEqual((await h.call('GET', '/api/decisions/fb-1/talk', undefined, user)).status, 403, user);
    assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'hi' }, user)).status, 403, user);
    assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: 'x' }, user)).status, 403, user);
  }
  assert.strictEqual(h.asked.length, 0, 'no model call for a refused account');
  assert.strictEqual(JSON.stringify(h.tickets.read()), before);
  assert.deepStrictEqual(h.talks(), {});
  // the loopback "system" admin stands in for Alex
  assert.strictEqual((await h.call('GET', '/api/decisions/talks', undefined, 'system')).status, 200);
  // and a proposal Alex reached can't be saved by someone else
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'blue' })).status, 200);
  const at = (await h.call('GET', '/api/decisions/fb-1/talk')).json.proposal.at;
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at }, 'amy')).status, 403);
  assert.strictEqual(h.get('fb-1').stage, 'pm'); assert.doesNotMatch(h.get('fb-1').notes, /alex\+agent/);
});

test('tickets answered "see me" before this shipped show up waiting, with no migration', async () => {
  const h = await harness();
  h.add({ id: 'fb-old', title: 'Old see-me', stage: 'pm', createdAt: '2026-12-20T00:00:00Z', notes: '[loop] 2026-12-20T03:00: the builder needs Alex: red or blue?\n' + SEE_ME });
  h.add({ id: 'fb-edit', title: 'Edited to see me', stage: 'pm', createdAt: '2026-12-21T00:00:00Z', notes: '[alex] 2026-12-22 10:00 (edited): see me. Alex wants to talk this over; the VPS PM raises it in chat.\n[pm] 2026-12-22 11:00: will raise it' });
  h.add({ id: 'fb-later', title: 'Answered since', stage: 'pm', notes: SEE_ME + '\n[alex] 2026-12-23 01:00: blue' });
  h.add({ id: 'fb-saved', title: 'Talked already', stage: 'pm', notes: SEE_ME + '\n[alex+agent] 2026-12-23 01:00: blue. Next: To the VPS PM.' });
  h.add({ id: 'fb-moved', title: 'Picked up', stage: 'building', notes: SEE_ME });
  h.add({ id: 'fb-closed', title: 'Closed', stage: 'pm', status: 'done', notes: SEE_ME });
  h.add({ id: 'fb-plain', title: 'Plain answer', stage: 'pm', notes: '[alex] 2026-12-23 00:41: answer tomorrow about the wording' });
  const r = await h.call('GET', '/api/decisions/talks');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.talks.map((t) => t.id), ['fb-old', 'fb-edit'], 'not answered since, not moved on, not closed, and not a plain answer that starts "see me"');
  assert.strictEqual(r.json.talks[0].question, 'the builder needs Alex: red or blue?');
  assert.strictEqual(r.json.talks[0].started, false);
});

test('a "see me" through the card makes the ticket wait for a talk', async () => {
  const h = await harness();
  h.add({ id: 'fb-1', title: 'Pick a colour', needsAlex: true, stage: 'approved', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  assert.deepStrictEqual((await h.call('GET', '/api/decisions/talks')).json.talks, []);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/answer', { answer: 'See me' })).status, 200);
  assert.deepStrictEqual((await h.call('GET', '/api/decisions/talks')).json.talks.map((t) => t.id), ['fb-1']);
});

test('a turn sends the ticket and the whole transcript to the model, with no tools named', async () => {
  const h = await harness({ replies: ['Red is louder. Which matters more, calm or contrast?', 'Then blue.\nDECISION: {"next":"builder","summary":"Blue, for calm."}'] });
  h.add({ id: 'fb-1', title: 'Pick a colour', body: 'The header colour.', needsAlex: true, stage: 'approved', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  let r = await h.call('POST', '/api/decisions/fb-1/talk', { message: 'Not sure, help me' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.messages.map((m) => m.role), ['alex', 'agent']);
  assert.strictEqual(r.json.proposal, null);
  assert.strictEqual(r.json.turnsLeft, K.MAX_TURNS - 1);
  const p1 = h.asked[0].prompt;
  assert.match(p1, /Title: Pick a colour/); assert.match(p1, /The header colour\./); assert.match(p1, /red or blue\?/); assert.match(p1, /Alex: Not sure, help me/);
  assert.match(h.asked[0].system, /no tools/);
  r = await h.call('POST', '/api/decisions/fb-1/talk', { message: 'calm' });
  const p2 = h.asked[1].prompt;
  assert.match(p2, /Alex: Not sure, help me[\s\S]*You \(Ada\): Red is louder[\s\S]*Alex: calm/, 'the server resends the transcript');
  assert.deepStrictEqual({ next: r.json.proposal.next, summary: r.json.proposal.summary }, { next: 'builder', summary: 'Blue, for calm.' });
  assert.strictEqual(r.json.messages.at(-1).text, 'Then blue.', 'the marker line is not shown as chat');
  // talking on after a proposal withdraws it until the agent proposes again
  const h2 = await harness({ replies: [decide('pm'), 'Hmm, tell me more.'] });
  h2.add({ id: 'fb-2', title: 'T', stage: 'pm', notes: SEE_ME });
  await h2.call('POST', '/api/decisions/fb-2/talk', { message: 'a' });
  const stale = (await h2.call('GET', '/api/decisions/fb-2/talk')).json.proposal.at;
  assert.strictEqual((await h2.call('POST', '/api/decisions/fb-2/talk', { message: 'wait, actually' })).json.proposal, null);
  assert.strictEqual((await h2.call('POST', '/api/decisions/fb-2/talk/save', { proposalAt: stale })).status, 409);
  // nothing on the ticket changed: only Save does that
  assert.strictEqual(h.get('fb-1').needsAlex, true); assert.doesNotMatch(h.get('fb-1').notes, /alex\+agent/);
  // and the transcript is on disk, keyed by the ticket id
  assert.strictEqual(h.talks()['fb-1'].sessions[0].messages.length, 4);
});

test('the marker is whitelisted: unknown outcomes, extra fields and bad JSON make no proposal', () => {
  assert.strictEqual(K.parseReply('x\nDECISION: {"next":"deploy","summary":"ship it"}').proposal, null);
  assert.strictEqual(K.parseReply('x\nDECISION: {"next":"pm"}').proposal, null);
  assert.strictEqual(K.parseReply('x\nDECISION: {next: pm}').proposal, null);
  assert.strictEqual(K.parseReply('I think DECISION: {"next":"pm","summary":"a"} mid-line').proposal, null);
  const p = K.parseReply('ok\nDECISION: {"next":"close-wontdo","summary":"Not worth it.","stage":"deployed","status":"done"}').proposal;
  assert.deepStrictEqual(p, { next: 'close-wontdo', summary: 'Not worth it.' });
  assert.strictEqual(K.parseReply('DECISION: {"next":"pm","summary":"' + 'a'.repeat(900) + '"}').proposal.summary.length, 500);
});

test('Save applies only the stored proposal: notes, stage, needsAlex, and the talk is marked saved', async () => {
  const h = await harness({ replies: [decide('builder', 'Blue, for calm.')] });
  h.add({ id: 'fb-1', title: 'Pick a colour', needsAlex: true, stage: 'approved', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  await h.call('POST', '/api/decisions/fb-1/talk', { message: 'blue' });
  const at = (await h.call('GET', '/api/decisions/fb-1/talk')).json.proposal.at;
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: 'stale' })).status, 409);
  const r = await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at, next: 'close-done', summary: 'client text is ignored' });
  assert.strictEqual(r.status, 200);
  const t = h.get('fb-1');
  assert.strictEqual(t.needsAlex, false); assert.strictEqual(t.stage, 'approved'); assert.strictEqual(t.status, 'new');
  assert.match(t.notes.split('\n').at(-1), /^\[alex\+agent\] 2026-12-23 01:00: Blue, for calm\. Next: Back to the builder\./);
  assert.doesNotMatch(t.notes, /client text/);
  assert.strictEqual(h.talks()['fb-1'].sessions[0].saved.next, 'builder');
  // done: a second save, or more talk, is refused
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at })).status, 409);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'more' })).status, 409);
});

test('each outcome: pm, close done, close won\'t do, and builder for a "see me" ticket', async () => {
  // [model's next, want, ticket, Alex's close tap]: for a close, Alex's tap decides, whatever the model suggested
  const cases = [
    ['pm', { stage: 'pm', status: 'new' }, { type: 'feature', stage: 'pm', notes: SEE_ME }],
    ['close-done', { stage: 'pm', status: 'done' }, { type: 'feature', stage: 'pm', notes: SEE_ME }, 'done'],
    ['close-done', { stage: 'pm', status: 'wont-do' }, { type: 'feature', stage: 'pm', notes: SEE_ME }, 'wont-do'],
    ['close-wontdo', { stage: 'pm', status: 'wont-do' }, { type: 'feature', stage: 'pm', notes: SEE_ME }, 'wont-do'],
    ['close-wontdo', { stage: 'pm', status: 'done' }, { type: 'feature', stage: 'pm', notes: SEE_ME }, 'done'],
    // a see-me answer to a builder question on a bug: back to no stage, which the builder picks up for bugs
    ['builder', { stage: null, status: 'new' }, { type: 'bug', stage: 'pm', notes: SEE_ME, alexAnswer: { at: '2026-12-23T05:41:00Z', text: 'see me', line: SEE_ME, fromStage: null, toStage: 'pm' } }],
    // a see-me answer to anything else (a proposal): approved, so the builder picks it up
    ['builder', { stage: 'approved', status: 'new' }, { type: 'feature', stage: 'pm', notes: SEE_ME, alexAnswer: { at: '2026-12-23T05:41:00Z', text: 'see me', line: SEE_ME, fromStage: 'proposed', toStage: 'pm' } }],
  ];
  for (const [next, want, f, close] of cases) {
    const h = await harness({ replies: [decide(next)] });
    h.add({ id: 'fb-1', title: 'T', ...f });
    assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'decide' })).status, 200);
    const at = (await h.call('GET', '/api/decisions/fb-1/talk')).json.proposal.at;
    if (close) {
      assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at })).status, 400, 'a close needs Alex\'s choice');
      assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at, close: 'deployed' })).status, 400);
      assert.strictEqual(h.get('fb-1').status, 'new');
    }
    assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at, ...(close ? { close } : {}) })).status, 200, next);
    const t = h.get('fb-1');
    assert.deepStrictEqual({ stage: t.stage === undefined ? null : t.stage, status: t.status }, want, next + ' ' + f.type + ' ' + close);
    if (close) assert.match(t.notes, close === 'done' ? /Next: Close it \(done\)\./ : /Next: Close it \(won’t do\)\./);
    assert.strictEqual(t.alexAnswer, undefined, 'the card\'s edit minute no longer applies');
    assert.deepStrictEqual((await h.call('GET', '/api/decisions/talks')).json.talks, [], 'no longer waiting for a talk');
  }
});

test('limits: message length, empty, turns per talk, one call at a time, calls per hour', async () => {
  let release;
  const slow = () => new Promise((ok) => { release = () => ok('fine'); });
  const h = await harness({ replies: [slow, 'a', 'b', 'c'], callsPerHour: 3 });
  h.add({ id: 'fb-1', title: 'T', stage: 'pm', notes: SEE_ME });
  h.add({ id: 'fb-2', title: 'U', stage: 'pm', notes: SEE_ME });
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: '  ' })).status, 400);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'x'.repeat(K.MAX_MESSAGE + 1) })).status, 400);
  const first = h.call('POST', '/api/decisions/fb-1/talk', { message: 'one' });
  while (!release) await new Promise((ok) => setTimeout(ok, 5));
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'two' })).status, 409, 'one call in flight per ticket');
  release();
  assert.strictEqual((await first).status, 200);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'two' })).status, 200);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-2/talk', { message: 'three' })).status, 200);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-2/talk', { message: 'four' })).status, 429, 'the hourly cap');
  h.tick(3600e3 + 1);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-2/talk', { message: 'five' })).status, 200);
  assert.strictEqual(h.asked.length, 4);
});

test('the turn cap per talk', async () => {
  const h = await harness({ replies: Array(K.MAX_TURNS + 1).fill('ok'), callsPerHour: 100 });
  h.add({ id: 'fb-1', title: 'T', stage: 'pm', notes: SEE_ME });
  for (let i = 0; i < K.MAX_TURNS; i++) assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'm' + i })).status, 200);
  const r = await h.call('POST', '/api/decisions/fb-1/talk', { message: 'one too many' });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(h.asked.length, K.MAX_TURNS);
});

test('failed replies do not use up the turn cap', async () => {
  const h = await harness({ replies: [new Error('a'), new Error('b'), new Error('c'), ...Array(K.MAX_TURNS + 1).fill('ok')], callsPerHour: 100 });
  h.add({ id: 'fb-1', title: 'T', stage: 'pm', notes: SEE_ME });
  for (let i = 0; i < 3; i++) assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'f' + i })).status, 502);
  assert.strictEqual((await h.call('GET', '/api/decisions/fb-1/talk')).json.turnsLeft, K.MAX_TURNS);
  for (let i = 0; i < K.MAX_TURNS; i++) assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk', { message: 'm' + i })).status, 200);
  const r = await h.call('POST', '/api/decisions/fb-1/talk', { message: 'one too many' });
  assert.strictEqual(r.status, 409);
});

test('a model failure is recorded and reported, and the talk can carry on', async () => {
  const h = await harness({ replies: [new Error('rate limited'), 'back now'] });
  h.add({ id: 'fb-1', title: 'T', stage: 'pm', notes: SEE_ME });
  const r = await h.call('POST', '/api/decisions/fb-1/talk', { message: 'hi' });
  assert.strictEqual(r.status, 502); assert.match(r.json.error, /rate limited/);
  assert.deepStrictEqual(r.json.messages.map((m) => m.role), ['alex', 'error']);
  const r2 = await h.call('POST', '/api/decisions/fb-1/talk', { message: 'again' });
  assert.strictEqual(r2.status, 200);
  assert.doesNotMatch(h.asked[1].prompt, /rate limited/, 'errors are not sent to the model as chat');
});

test('only tickets waiting on Alex can be talked over', async () => {
  const h = await harness({ replies: ['x'] });
  h.add({ id: 'fb-q', title: 'Quiet', stage: 'pm', notes: '[pm] 2026-12-22 05:00: working on it' });
  h.add({ id: 'fb-c', title: 'Closed', status: 'done', needsAlex: true });
  assert.strictEqual((await h.call('GET', '/api/decisions/fb-q/talk')).status, 409);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-q/talk', { message: 'hi' })).status, 409);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-c/talk', { message: 'hi' })).status, 409);
  assert.strictEqual((await h.call('GET', '/api/decisions/fb-none/talk')).status, 404);
  assert.strictEqual(h.asked.length, 0);
});

test('a saved talk is kept, and a later question on the same ticket starts a fresh one', async () => {
  const h = await harness({ replies: [decide('pm'), 'hello again'] });
  h.add({ id: 'fb-1', title: 'T', stage: 'pm', notes: SEE_ME });
  await h.call('POST', '/api/decisions/fb-1/talk', { message: 'a' });
  const at = (await h.call('GET', '/api/decisions/fb-1/talk')).json.proposal.at;
  await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at });
  h.tickets.mutate((items) => { const t = items.find((i) => i.id === 'fb-1'); t.needsAlex = true; t.notes += '\n[pm] 2026-12-24 09:00: Alex, one more thing?'; });
  const g = await h.call('GET', '/api/decisions/fb-1/talk');
  assert.deepStrictEqual(g.json.messages, []);
  await h.call('POST', '/api/decisions/fb-1/talk', { message: 'b' });
  const rec = h.talks()['fb-1'];
  assert.strictEqual(rec.sessions.length, 2); assert.ok(rec.sessions[0].saved);
  assert.doesNotMatch(h.asked[1].prompt, /Alex: a\n/, 'the old talk is not resent');
});

// 2026-12-23: "see me" inside a longer answer counts (Alex's "I don't even remember what this one is about. See me.").
test('a longer answer that says "see me" waits for a talk', () => {
  const { isTalkPending } = require('./decision-talk');
  if (typeof isTalkPending !== 'function') return;
  const tk = { id: 'x', status: 'new', stage: 'pm', notes: "q\n[alex] 2026-12-23 00:56: I don't even remember what this one is about. See me." };
  require('node:assert').strictEqual(isTalkPending(tk), true);
  require('node:assert').strictEqual(isTalkPending({ ...tk, notes: '[alex] 2026-12-23 00:56: build it' }), false);
});

test('Save runs the ticket-task sync after the change (fb-1798097687853)', async () => {
  const seen = [];
  const h = await harness({ replies: [decide('builder', 'Blue.')], sync: () => { seen.push(h.get('fb-1').needsAlex); } });
  h.add({ id: 'fb-1', title: 'Pick a colour', needsAlex: true, stage: 'approved', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  await h.call('POST', '/api/decisions/fb-1/talk', { message: 'blue' });
  const at = (await h.call('GET', '/api/decisions/fb-1/talk')).json.proposal.at;
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/talk/save', { proposalAt: at })).status, 200);
  assert.deepStrictEqual(seen, [false]);
});
