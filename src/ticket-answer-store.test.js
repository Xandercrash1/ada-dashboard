// Tests for ticket-store.js question / choices / answer(). Run: node --test src/ticket-answer-store.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('./ticket-store');
const { canBuild } = require('./loop');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ticket-answer-'));

test('question and choices are stored, clipped and capped; choices need a question', () => {
  const s = T.open(tmp());
  const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const a = s.create({ type: 'idea', title: 'Pick', question: ' ' + 'q'.repeat(300), choices: many.concat(['', 5]) }).item;
  assert.ok(a.question.length <= 200);
  assert.deepStrictEqual(a.choices, ['A', 'B', 'C', 'D', 'E']);
  const b = s.create({ type: 'idea', title: 'No question', choices: ['A', 'B'] }).item;
  assert.strictEqual(b.question, undefined); assert.strictEqual(b.choices, undefined);
  const u = s.update(b.id, { question: 'Which?', choices: ['X', 'Y'] }).item;
  assert.strictEqual(u.question, 'Which?'); assert.deepStrictEqual(u.choices, ['X', 'Y']);
});

test('answering a plain ticket with text: note, answer field, needsAlex off, ticket stays open', () => {
  const s = T.open(tmp());
  const t = s.create({ type: 'idea', title: 'Ask', needsAlex: true, question: 'Which?' }).item;
  const r = s.answer(t.id, { text: '  Option B  ' });
  assert.ok(!r.error);
  const got = s.read()[0];
  assert.strictEqual(got.status, 'new'); assert.strictEqual(got.needsAlex, false);
  assert.strictEqual(got.answer.text, 'Option B'); assert.strictEqual(got.answer.choice, '');
  assert.ok(got.answer.at);
  assert.match(got.notes, /\[alex\] \d{4}-\d\d-\d\d \d\d:\d\d: Alex answered: Option B/);
});

test('a choice must be one of the ticket choices; an empty answer and a closed ticket are errors', () => {
  const s = T.open(tmp());
  const t = s.create({ type: 'idea', title: 'Ask', needsAlex: true, question: 'Which?', choices: ['A', 'B'] }).item;
  assert.match(s.answer(t.id, {}).error, /answer|choice/);
  assert.match(s.answer(t.id, { choice: 'Z' }).error, /not one of/);
  assert.ok(s.answer('fb-missing', { text: 'x' }).notFound);
  const ok = s.answer(t.id, { choice: 'B', text: 'because' });
  assert.strictEqual(ok.item.answer.choice, 'B');
  assert.match(ok.item.notes, /Alex answered: B: because/);
  s.update(t.id, { status: 'done' });
  assert.match(s.answer(t.id, { text: 'late' }).error, /closed/);
});

test('an in-progress ticket stays in-progress when answered', () => {
  const s = T.open(tmp());
  const t = s.create({ type: 'idea', title: 'Ask', needsAlex: true }).item;
  s.update(t.id, { status: 'in-progress' });
  assert.strictEqual(s.answer(t.id, { text: 'go' }).item.status, 'in-progress');
});

test('routing matches the decision card: "no, change X first" is not buildable, "build it" is', () => {
  const s = T.open(tmp());
  const mk = () => s.create({ type: 'improvement', title: 'Approved thing', stage: 'approved', needsAlex: true, question: 'Go?' }).item;
  const no = mk();
  assert.strictEqual(s.answer(no.id, { text: 'no, change X first' }).item.stage, 'pm');
  assert.strictEqual(canBuild(s.read().find((i) => i.id === no.id)), false);
  const yes = s.create({ type: 'improvement', title: 'Other approved thing', stage: 'approved', needsAlex: true, question: 'Go?' }).item;
  assert.strictEqual(s.answer(yes.id, { text: 'build it' }).item.stage, 'approved');
  assert.strictEqual(canBuild(s.read().find((i) => i.id === yes.id)), true);
  const see = s.create({ type: 'improvement', title: 'See', stage: 'approved', needsAlex: true }).item;
  assert.strictEqual(s.answer(see.id, { text: 'see me' }).item.stage, 'pm');
});

// fb-1798696538556 review fixes
test('a bare "yes" to a question-field question on an approved ticket goes to pm, not back to the builder; the fields are cleared and the question is noted', () => {
  const s = T.open(tmp());
  const t = s.create({ type: 'feature', title: 'Q', needsAlex: true, question: 'Keep the old page?', choices: ['yes', 'no'] }).item;
  s.mutate((items) => { items[0].stage = 'approved'; items[0].questionBy = 'auto'; items[0].questionAt = 'x'; });
  assert.ok(!s.answer(t.id, { choice: 'yes' }).error);
  const got = s.read()[0];
  assert.strictEqual(got.stage, 'pm');
  for (const k of ['question', 'choices', 'questionBy', 'questionAt']) assert.strictEqual(k in got, false, k);
  assert.match(got.notes, /\[card\] [^\n]*: Question shown \(written for the card\): Keep the old page\?\n\[alex\] [^\n]*Alex answered: yes$/);
  // without any question a bare yes on an approved ticket still goes back to the builder
  const p = s.create({ type: 'feature', title: 'P', needsAlex: true }).item;
  s.mutate((items) => { items.find((i) => i.id === p.id).stage = 'approved'; });
  s.answer(p.id, { text: 'yes' });
  assert.strictEqual(s.read().find((i) => i.id === p.id).stage, 'approved');
});

test('setting the question by hand clears questionBy and questionAt', () => {
  const s = T.open(tmp());
  const t = s.create({ type: 'idea', title: 'A', question: 'Old?' }).item;
  s.mutate((items) => { items[0].questionBy = 'auto'; items[0].questionAt = 'x'; });
  const u = s.update(t.id, { question: 'New?' }).item;
  assert.strictEqual(u.question, 'New?'); assert.strictEqual('questionBy' in u, false); assert.strictEqual('questionAt' in u, false);
});
