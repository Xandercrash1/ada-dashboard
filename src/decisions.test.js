// Tests for decisions.js, the Home "Needs your decision" card (fb-1797922119762). Run: node --test src/decisions.test.js
// Each test gets its own temp ticket store; the role comes from an x-role header, and the clock is a variable.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const T = require('./ticket-store');
const D = require('./decisions');

const servers = new Set();
test.after(() => { for (const s of servers) { s.closeAllConnections(); if (s.listening) s.close(); } });

async function harness(opts = {}) {
  const tickets = T.open(fs.mkdtempSync(path.join(os.tmpdir(), 'dec-')));
  let now = Date.parse('2026-12-23T05:00:00Z');
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { const r = req.get('x-role'); req.user = { username: r === 'admin' ? 'alex' : 'amy', role: r || '303' }; next(); });
  const dec = D.create({ tickets, isAdminReq: (req) => req.user.role === 'admin', clock: () => new Date(now), log: () => {}, ...opts });
  dec.mount(app);
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  servers.add(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, role = 'admin') => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'x-role': role }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const add = (f) => tickets.mutate((items) => { const t = { status: 'new', createdAt: new Date(now).toISOString(), ...f }; items.push(t); return t; });
  const get = (id) => tickets.read().find((t) => t.id === id);
  return { tickets, call, add, get, dec, tick: (ms) => { now += ms; } };
}

test('a question over 280 characters also comes whole as fullQuestion (capped at 1500); a short one has no such field', async () => {
  const h = await harness();
  const text = 'the builder needs Alex: ' + 'y'.repeat(600);
  h.add({ id: 'fb-long', type: 'bug', title: 'Long', needsAlex: true, createdAt: '2026-12-20T10:00:00Z', notes: '[loop] 2026-12-22T23:08: ' + text });
  h.add({ id: 'fb-huge', type: 'bug', title: 'Huge', needsAlex: true, createdAt: '2026-12-21T10:00:00Z', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: ' + 'z'.repeat(3000) });
  h.add({ id: 'fb-short', type: 'bug', title: 'Short', needsAlex: true, createdAt: '2026-12-22T10:00:00Z', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  const items = (await h.call('GET', '/api/decisions')).json.items;
  assert.ok(items[0].question.length <= 280 && items[0].question.endsWith('…'));
  assert.strictEqual(items[0].fullQuestion, text);
  assert.ok(items[1].fullQuestion.length <= 1500 && items[1].fullQuestion.endsWith('…'));
  assert.strictEqual('fullQuestion' in items[2], false);
});

test('only the admin account sees or uses it: every route answers 403 for others and changes nothing', async () => {
  const h = await harness();
  h.add({ id: 'fb-1', type: 'feature', title: 'Pick a colour', needsAlex: true, stage: 'approved', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  const before = JSON.stringify(h.tickets.read());
  for (const role of ['303', 'guest', 'pages']) {
    assert.strictEqual((await h.call('GET', '/api/decisions', undefined, role)).status, 403, role);
    assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/answer', { answer: 'red' }, role)).status, 403, role);
    assert.strictEqual((await h.call('PATCH', '/api/decisions/fb-1/answer', { answer: 'blue' }, role)).status, 403, role);
  }
  assert.strictEqual(JSON.stringify(h.tickets.read()), before, 'nothing written by a refused call');
  // and once the admin has answered, a non-admin still can't edit it inside the minute
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-1/answer', { answer: 'red' })).status, 200);
  assert.strictEqual((await h.call('PATCH', '/api/decisions/fb-1/answer', { answer: 'blue' }, '303')).status, 403);
  assert.match(h.get('fb-1').notes, /\[alex\] [^\n]*: red$/);
});

test('the list: open tickets that need Alex, oldest first, with the question they wait on', async () => {
  const h = await harness();
  h.add({ id: 'fb-new', type: 'bug', title: 'Newer', needsAlex: true, createdAt: '2026-12-22T10:00:00Z', notes: '[pm] 2026-12-22 05:00 (part of it): Alex, should the button say Save or Done?\n[pm] 2026-12-22 05:01: noted' });
  h.add({ id: 'fb-old', type: 'feature', title: 'Older', needsAlex: true, createdAt: '2026-12-20T10:00:00Z', body: 'Body line one\nmore', notes: null });
  h.add({ id: 'fb-closed', type: 'bug', title: 'Closed', needsAlex: true, status: 'done', createdAt: '2026-12-19T10:00:00Z' });
  h.add({ id: 'fb-quiet', type: 'bug', title: 'Not flagged', createdAt: '2026-12-18T10:00:00Z' });
  const r = await h.call('GET', '/api/decisions');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.items.map((t) => t.id), ['fb-old', 'fb-new']);
  assert.strictEqual(r.json.items[0].question, 'Body line one', 'no loop or pm note: the body\'s first line');
  assert.strictEqual(r.json.items[1].question, 'Alex, should the button say Save or Done?', 'the last note that asks him, prefix dropped');
  assert.deepStrictEqual(r.json.recent, []);
  const long = await harness();
  long.add({ id: 'fb-l', type: 'bug', title: 'L', needsAlex: true, notes: '[loop] 2026-12-22T23:08: the builder needs Alex: ' + 'x'.repeat(400) });
  assert.ok((await long.call('GET', '/api/decisions')).json.items[0].question.length <= 280, 'shortened');
});

test('submit writes the note, clears the flag and hands it back: builder questions keep their stage, others go to pm', async () => {
  const h = await harness();
  h.add({ id: 'fb-b', type: 'feature', title: 'Builder asked', needsAlex: true, stage: 'approved', notes: '[pm] 2026-12-22 01:00: approved\n[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  h.add({ id: 'fb-bug', type: 'bug', title: 'Bug, builder asked', needsAlex: true, notes: '[loop] 2026-12-22T23:08: the builder needs Alex: which file?' });
  h.add({ id: 'fb-p', type: 'chore', title: 'PM asked', needsAlex: true, stage: 'failed', notes: '[pm] 2026-12-22 01:00: Alex, keep the old page?' });
  const b = await h.call('POST', '/api/decisions/fb-b/answer', { answer: '  Blue,\nplease  ' });
  assert.strictEqual(b.status, 200); assert.strictEqual(b.json.stage, 'approved');
  assert.strictEqual(b.json.editableUntil, '2026-12-23T05:01:00.000Z');
  const tb = h.get('fb-b');
  assert.strictEqual(tb.needsAlex, false); assert.strictEqual(tb.stage, 'approved');
  assert.strictEqual(tb.notes.split('\n').at(-1), '[alex] 2026-12-23 00:00: Blue, / please', 'Eastern time; one line');
  assert.ok(tb.notes.startsWith('[pm] 2026-12-22 01:00: approved\n'), 'earlier notes kept');
  assert.strictEqual(tb.updatedAt, '2026-12-23T05:00:00.000Z');
  await h.call('POST', '/api/decisions/fb-bug/answer', { answer: 'server.js' });
  assert.strictEqual(h.get('fb-bug').stage, undefined, 'a bug with no stage stays in the builder\'s queue');
  assert.strictEqual(h.get('fb-bug').needsAlex, false);
  await h.call('POST', '/api/decisions/fb-p/answer', { answer: 'Yes, keep it' });
  assert.strictEqual(h.get('fb-p').stage, 'pm'); assert.strictEqual(h.get('fb-p').needsAlex, false);
  assert.strictEqual(h.get('fb-p').status, 'new', 'never closed by an answer');
  const list = (await h.call('GET', '/api/decisions')).json;
  assert.deepStrictEqual(list.items, [], 'answered ones leave the card');
  assert.deepStrictEqual(list.recent.map((x) => x.id).sort(), ['fb-b', 'fb-bug', 'fb-p'], 'still editable for a minute');
  // a second answer to the same ticket is refused (it no longer needs Alex)
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-b/answer', { answer: 'Red' })).status, 409);
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-nope/answer', { answer: 'Red' })).status, 404);
});

test('"see me" (any case) goes to stage pm with a talk-it-over note and leaves the card', async () => {
  const h = await harness();
  h.add({ id: 'fb-s', type: 'feature', title: 'Talk', needsAlex: true, stage: 'approved', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  const r = await h.call('POST', '/api/decisions/fb-s/answer', { answer: '  SEE Me ' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.stage, 'pm');
  const t = h.get('fb-s');
  assert.strictEqual(t.stage, 'pm'); assert.strictEqual(t.needsAlex, false);
  assert.match(t.notes.split('\n').at(-1), /^\[alex\] 2026-12-23 00:00: see me\. Alex wants to talk this over; the VPS PM raises it in chat\.$/);
  assert.deepStrictEqual((await h.call('GET', '/api/decisions')).json.items, []);
});

test('empty answers are refused and change nothing', async () => {
  const h = await harness();
  h.add({ id: 'fb-e', type: 'bug', title: 'E', needsAlex: true, notes: '[pm] x: Alex?' });
  const before = JSON.stringify(h.tickets.read());
  for (const body of [{ answer: '' }, { answer: '   \n ' }, {}, { answer: null }, undefined]) {
    const r = await h.call('POST', '/api/decisions/fb-e/answer', body);
    assert.strictEqual(r.status, 400, JSON.stringify(body)); assert.match(r.json.error, /Type an answer/);
  }
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-e/answer', { answer: 'x'.repeat(2001) })).status, 400);
  assert.strictEqual(JSON.stringify(h.tickets.read()), before);
});

test('an answer can be edited for one minute, then it is locked (server-side)', async () => {
  const h = await harness();
  h.add({ id: 'fb-x', type: 'feature', title: 'X', needsAlex: true, stage: 'approved', notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?' });
  assert.strictEqual((await h.call('PATCH', '/api/decisions/fb-x/answer', { answer: 'Red' })).status, 409, 'nothing to edit yet');
  await h.call('POST', '/api/decisions/fb-x/answer', { answer: 'Red' });
  h.tick(30e3);
  const e1 = await h.call('PATCH', '/api/decisions/fb-x/answer', { answer: 'Blue' });
  assert.strictEqual(e1.status, 200); assert.strictEqual(e1.json.editableUntil, '2026-12-23T05:01:00.000Z', 'an edit does not extend the minute');
  let t = h.get('fb-x');
  assert.deepStrictEqual(t.notes.split('\n'), ['[loop] 2026-12-22T23:08: the builder needs Alex: red or blue?', '[alex] 2026-12-23 00:00 (edited): Blue'], 'the line is replaced, not added');
  assert.strictEqual(t.stage, 'approved');
  // switching to "see me" inside the minute re-routes it, and back again restores the builder's stage
  await h.call('PATCH', '/api/decisions/fb-x/answer', { answer: 'see me' });
  assert.strictEqual(h.get('fb-x').stage, 'pm');
  await h.call('PATCH', '/api/decisions/fb-x/answer', { answer: 'Green' });
  t = h.get('fb-x'); assert.strictEqual(t.stage, 'approved'); assert.strictEqual(t.notes.split('\n').length, 2);
  assert.strictEqual((await h.call('PATCH', '/api/decisions/fb-x/answer', { answer: '  ' })).status, 400, 'an edit cannot empty it');
  h.tick(30e3);   // exactly one minute after sending
  const late = await h.call('PATCH', '/api/decisions/fb-x/answer', { answer: 'Purple' });
  assert.strictEqual(late.status, 409); assert.match(late.json.error, /locked/);
  assert.match(h.get('fb-x').notes, /: Green$/);
  assert.deepStrictEqual((await h.call('GET', '/api/decisions')).json.recent, [], 'gone from the recent list once locked');
});

test('no edit once the ticket has moved on (picked up, re-flagged or closed) inside the minute', async () => {
  const h = await harness();
  h.add({ id: 'fb-m', type: 'chore', title: 'M', needsAlex: true, notes: '[pm] 2026-12-22 01:00: Alex, which one?' });
  await h.call('POST', '/api/decisions/fb-m/answer', { answer: 'The first' });
  h.tickets.update('fb-m', { stage: 'approved' });   // the VPS PM picked it up
  assert.strictEqual((await h.call('PATCH', '/api/decisions/fb-m/answer', { answer: 'The second' })).status, 409);
  assert.match(h.get('fb-m').notes, /The first$/);
});

test('the card cannot deploy or tick anything: the module starts no process and touches no task store', () => {
  const src = fs.readFileSync(path.join(__dirname, 'decisions.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(src, /child_process|spawn|exec\(|deploy-ticket|promote|todo-store|upsertAutoTask|resolveAuto|complete/);
});

test('a status note that only names Alex is not shown as a question (fb-1798065677363)', async () => {
  const h = await harness();
  h.add({ id: 'fb-st', type: 'bug', title: 'Status', needsAlex: true, stage: 'failed', notes: '[pm] 2026-12-23 10:00: re-queued as approved (Alex OK).' });
  h.add({ id: 'fb-mix', type: 'bug', title: 'Mix', needsAlex: true, notes: '[pm] 2026-12-23 09:00: Keep the old page?\n[pm] 2026-12-23 10:00: re-queued (Alex OK).' });
  h.add({ id: 'fb-bld', type: 'bug', title: 'Builder', needsAlex: true, notes: '[loop] 2026-12-22T23:08: the builder needs Alex: red or blue' });
  const q = Object.fromEntries((await h.call('GET', '/api/decisions')).json.items.map((i) => [i.id, i.question]));
  assert.strictEqual(q['fb-st'], 'Nothing was asked. Latest note: re-queued as approved (Alex OK).');
  assert.strictEqual(q['fb-mix'], 'Keep the old page?', 'the real question wins over a later status note');
  assert.strictEqual(q['fb-bld'], 'the builder needs Alex: red or blue', 'the builder marker still counts without a "?"');
});

test('"build it" style answers on an approved or failed ticket go back to the builder; other answers still go to pm', async () => {
  const h = await harness();
  const note = '[pm] 2026-12-23 10:00: re-queued as approved (Alex OK).';
  for (const [id, stage, answer] of [['a1', 'approved', 'build it'], ['a2', 'failed', 'Go ahead.'], ['a3', 'failed', 'yes'], ['a4', 'approved', "make sure it's built"]]) h.add({ id, type: 'bug', title: id, needsAlex: true, stage, notes: note });
  for (const [id, stage, answer] of [['a1', 'approved', 'build it'], ['a2', 'failed', 'Go ahead.'], ['a3', 'failed', 'yes'], ['a4', 'approved', "make sure it's built"]]) {
    const r = await h.call('POST', `/api/decisions/${id}/answer`, { answer });
    assert.strictEqual(r.json.stage, 'approved', answer); assert.strictEqual(h.get(id).stage, 'approved'); assert.strictEqual(h.get(id).needsAlex, false);
  }
  h.add({ id: 'b1', type: 'bug', title: 'b1', needsAlex: true, stage: 'failed', notes: note });
  h.add({ id: 'b2', type: 'bug', title: 'b2', needsAlex: true, stage: 'failed', notes: note });
  h.add({ id: 'b3', type: 'bug', title: 'b3', needsAlex: true, stage: 'failed', notes: '[pm] 2026-12-23 10:00: Alex, keep the old page?' });
  h.add({ id: 'b4', type: 'bug', title: 'b4', needsAlex: true, stage: 'proposed', notes: note });
  await h.call('POST', '/api/decisions/b1/answer', { answer: 'use blue instead' });
  await h.call('POST', '/api/decisions/b2/answer', { answer: 'see me' });
  await h.call('POST', '/api/decisions/b3/answer', { answer: 'yes' });
  await h.call('POST', '/api/decisions/b4/answer', { answer: 'build it' });
  assert.deepStrictEqual(['b1', 'b2', 'b3', 'b4'].map((id) => h.get(id).stage), ['pm', 'pm', 'pm', 'pm'], 'free text, see me, a yes to a real pm question, and a non-queued stage stay with pm');
});

test('answering runs the ticket-task sync after the change, outside the ticket lock (fb-1798097687853)', async () => {
  const tickets = T.open(fs.mkdtempSync(path.join(os.tmpdir(), 'dec-sync-')));
  const seen = [];
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.user = { username: 'alex', role: 'admin' }; next(); });
  D.create({ tickets, isAdminReq: () => true, sync: () => { seen.push(tickets.read().find((t) => t.id === 'fb-s').needsAlex); } }).mount(app);
  tickets.mutate((items) => { items.push({ id: 'fb-s', type: 'feature', title: 't', status: 'new', createdAt: new Date().toISOString(), needsAlex: true, stage: 'proposed', notes: '[pm] x: ok?' }); });
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); }); servers.add(server);
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/decisions/fb-s/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: 'build it' }) });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(seen, [false], 'sync ran once, after needsAlex was cleared');
});

// --- Clear questions on every card (Alex, 2026-12-31) ---
const DQ = require('./decision-question');

test('the ticket\'s own question field wins over notes and body, and its choices come on the item', async () => {
  const h = await harness();
  h.add({ id: 'fb-q', type: 'feature', title: 'Q', needsAlex: true, body: 'Body line', question: 'Ship the new menu tonight?', choices: ['Yes', 'Wait'],
    notes: '[pm] 2026-12-30 10:00: Alex, red or blue?' });
  h.add({ id: 'fb-n', type: 'feature', title: 'N', needsAlex: true, notes: '[pm] 2026-12-30 10:00: Alex, red or blue?' });
  const items = Object.fromEntries((await h.call('GET', '/api/decisions')).json.items.map((i) => [i.id, i]));
  assert.strictEqual(items['fb-q'].question, 'Ship the new menu tonight?');
  assert.deepStrictEqual(items['fb-q'].choices, ['Yes', 'Wait']);
  assert.strictEqual('choices' in items['fb-n'], false);
});

test('an item with nothing to ask from gets one generated question, saved on the ticket; tried once an hour', async () => {
  const calls = [];
  const generate = async (t) => { calls.push(t); return 'Should the old page stay up until Friday? Yes keeps it, no removes it tonight?'; };
  const h = await harness({ generate });
  h.add({ id: 'fb-a', type: 'bug', title: 'Old page', needsAlex: true, body: 'The old page is still up', notes: '[pm] 2026-12-30 10:00: re-queued (Alex OK).' });
  h.add({ id: 'fb-b', type: 'bug', title: 'Asked', needsAlex: true, notes: '[pm] 2026-12-30 10:00: Alex, keep it?' });
  const first = (await h.call('GET', '/api/decisions')).json.items.find((i) => i.id === 'fb-a');
  assert.match(first.question, /^Nothing was asked/, 'the response is not held up: the old fallback this time');
  await h.dec.settled();
  assert.strictEqual(calls.length, 1, 'only the item without a real question');
  assert.strictEqual(calls[0].title, 'Old page');
  const t = h.get('fb-a');
  assert.strictEqual(t.questionBy, 'auto');
  assert.ok(t.question.endsWith('?'));
  const again = (await h.call('GET', '/api/decisions')).json.items.find((i) => i.id === 'fb-a');
  assert.strictEqual(again.question, t.question);
  assert.strictEqual(again.questionBy, 'auto');
  await h.dec.settled();
  assert.strictEqual(calls.length, 1, 'a saved question is not regenerated');
  // a later real question in the notes wins over the written one
  h.tickets.mutate((items) => { const x = items.find((i) => i.id === 'fb-a'); x.notes += '\n[pm] 2026-12-30 11:00: Alex, Friday or Monday?'; });
  assert.strictEqual((await h.call('GET', '/api/decisions')).json.items.find((i) => i.id === 'fb-a').question, 'Alex, Friday or Monday?');
});

test('a failed or unusable generation keeps the fallback and is retried only after an hour; at most 3 at once', async () => {
  let n = 0, release;
  const gate = new Promise((ok) => { release = ok; });
  const h = await harness({ generate: async () => { n++; await gate; throw new Error('down'); } });
  for (const id of ['fb-1', 'fb-2', 'fb-3', 'fb-4']) h.add({ id, type: 'bug', title: id, needsAlex: true, body: 'Body of ' + id });
  await h.call('GET', '/api/decisions');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(n, 3, 'three at once');
  release(); await h.dec.settled();
  assert.strictEqual(h.get('fb-1').question, undefined);
  assert.strictEqual((await h.call('GET', '/api/decisions')).json.items[0].question, 'Body of fb-1');
  await h.dec.settled();
  assert.strictEqual(n, 4, 'only the one not tried yet');
  h.tick(61 * 60 * 1000);
  await h.call('GET', '/api/decisions'); await h.dec.settled();
  assert.strictEqual(n, 7, 'retried after an hour (3 at once again)');
  const bad = await harness({ generate: async () => 'not a question' });
  bad.add({ id: 'fb-x', type: 'bug', title: 'x', needsAlex: true, body: 'Body x' });
  await bad.call('GET', '/api/decisions'); await bad.dec.settled();
  assert.strictEqual(bad.get('fb-x').question, undefined, 'no "?" -> nothing saved');
});

test('no generator (staging, tests, any checkout but live) writes no question', async () => {
  assert.strictEqual(DQ.generatorFor({ live: false }), null);
  assert.strictEqual(DQ.generatorFor(), null, 'this checkout is not ~/dashboard/src');
  assert.strictEqual(DQ.generatorFor({ live: true }), DQ.generate);
  const h = await harness();
  h.add({ id: 'fb-a', type: 'bug', title: 'A', needsAlex: true, body: 'Body' });
  await h.call('GET', '/api/decisions'); await h.dec.settled();
  assert.strictEqual(h.get('fb-a').question, undefined);
});

test('the generator prompt and reply check', () => {
  const p = DQ.promptFor({ title: 'T', body: 'b'.repeat(3000), notes: Array.from({ length: 10 }, (_, i) => 'note ' + i).join('\n') });
  assert.ok(p.includes('b'.repeat(1500)) && !p.includes('b'.repeat(1501)));
  assert.ok(p.includes('note 9') && p.includes('note 4') && !p.includes('note 3'));
  assert.strictEqual(DQ.cleanQuestion('Question: "Keep the old page up?"\nextra'), 'Keep the old page up?');
  assert.strictEqual(DQ.cleanQuestion('A statement.'), null);
  assert.strictEqual(DQ.cleanQuestion('x'.repeat(250) + '?'), null);
});

test('answering clears question, choices and questionBy, keeps the shown question in the notes, and the edit minute works', async () => {
  const h = await harness();
  h.add({ id: 'fb-q', type: 'feature', title: 'Q', needsAlex: true, question: 'Ship it tonight?', choices: ['Yes', 'No'], questionBy: 'auto', questionAt: '2026-12-30T10:00:00Z' });
  assert.strictEqual((await h.call('POST', '/api/decisions/fb-q/answer', { answer: 'Yes' })).status, 200);
  const t = h.get('fb-q');
  for (const k of ['question', 'choices', 'questionBy', 'questionAt']) assert.strictEqual(k in t, false, k);
  assert.match(t.notes, /\[card\] [^\n]*: Question shown \(written for the card\): Ship it tonight\?\n\[alex\] [^\n]*: Yes$/);
  h.tick(10 * 1000);
  assert.strictEqual((await h.call('PATCH', '/api/decisions/fb-q/answer', { answer: 'No' })).status, 200);
  assert.match(h.get('fb-q').notes, /Ship it tonight\?\n\[alex\] [^\n]*\(edited\): No$/);
  // re-flagged later with a new note question: the old question does not come back
  h.tickets.mutate((items) => { const x = items.find((i) => i.id === 'fb-q'); x.needsAlex = true; x.stage = 'x'; x.notes += '\n[pm] 2026-12-31 09:00: Alex, which colour?'; });
  assert.strictEqual((await h.call('GET', '/api/decisions')).json.items[0].question, 'Alex, which colour?');
});

test('a bare "yes" to a field or written question on an approved ticket goes to pm (also after the one-minute edit); with no question it still goes back to the builder', async () => {
  const h = await harness();
  h.add({ id: 'fb-f', type: 'feature', title: 'F', needsAlex: true, stage: 'approved', question: 'Keep the old page?' });
  h.add({ id: 'fb-w', type: 'feature', title: 'W', needsAlex: true, stage: 'failed', question: 'Try again tonight?', questionBy: 'auto' });
  h.add({ id: 'fb-p', type: 'feature', title: 'P', needsAlex: true, stage: 'approved', notes: '[pm] 2026-12-30 10:00: re-queued (Alex OK).' });
  for (const id of ['fb-f', 'fb-w', 'fb-p']) assert.strictEqual((await h.call('POST', `/api/decisions/${id}/answer`, { answer: 'yes' })).status, 200);
  assert.strictEqual(h.get('fb-f').stage, 'pm');
  assert.strictEqual(h.get('fb-w').stage, 'pm');
  assert.strictEqual(h.get('fb-p').stage, 'approved');
  h.tick(5000);
  assert.strictEqual((await h.call('PATCH', '/api/decisions/fb-f/answer', { answer: 'ok' })).status, 200);
  assert.strictEqual(h.get('fb-f').stage, 'pm', 'the edit routes from the [card] line');
});

test('generation gives up on a ticket after 3 failed tries', async () => {
  let n = 0;
  const h = await harness({ generate: async () => { n++; throw new Error('down'); } });
  h.add({ id: 'fb-a', type: 'bug', title: 'A', needsAlex: true, body: 'Body' });
  for (let i = 0; i < 5; i++) { await h.call('GET', '/api/decisions'); await h.dec.settled(); h.tick(61 * 60 * 1000); }
  assert.strictEqual(n, 3);
});

test('the generator call is hardened like Talk it over', () => {
  const src = fs.readFileSync(path.join(__dirname, 'decision-question.js'), 'utf8');
  for (const f of ["'--safe-mode'", "'--max-turns', '1'", "'--max-budget-usd'", "'--tools', ''", "'--setting-sources', ''"]) assert.ok(src.includes(f), f);
});
