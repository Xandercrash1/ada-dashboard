const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const home = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');

test('the page posts answers to the ticket answer route', () => {
  assert.ok(html.includes('/answer`, { method: \'POST\''), 'answer route call is missing');
  assert.ok(html.includes('function buildTicketAnswerBox'));
  assert.ok(html.includes('function fillTicketAnswerSlots'));
});

test('the answer box only shows for tickets with a question', () => {
  const fn = html.slice(html.indexOf('function buildTicketAnswerBox'), html.indexOf('function fillTicketAnswerSlots'));
  assert.ok(fn.includes('!f.question'));
  assert.ok(fn.includes('!f.needsAlex'));
  assert.ok(html.includes("f.question && f.needsAlex ? `<div class=\"feedback-answer-slot\""));
});

test('the answer box puts text in with textContent, never raw HTML', () => {
  const fn = html.slice(html.indexOf('function buildTicketAnswerBox'), html.indexOf('function fillTicketAnswerSlots'));
  assert.ok(fn.includes('q.textContent = f.question'));
  assert.ok(fn.includes('b.textContent = String(c)'));
  assert.ok(!fn.includes('innerHTML'));
});

test('task cards with a ticket get an answer slot and the delete hint mentions answering', () => {
  assert.ok(html.includes("t.autoKind === 'ticket' && t.autoKey"));
  assert.ok(home.includes('To answer its question instead'));
});
