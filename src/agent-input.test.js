'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { sessionName, chatPrompt, MAX_NAME_CHARS, MAX_PROMPT_CHARS } = require('./agent-input');

test('session name: trimmed and capped, or refused', () => {
  assert.strictEqual(sessionName('  My chat  ').value, 'My chat');
  assert.strictEqual(sessionName('x'.repeat(500)).value, 'x'.repeat(MAX_NAME_CHARS));
  assert.strictEqual(sessionName('x'.repeat(MAX_NAME_CHARS - 1) + '📋📋').value, 'x'.repeat(MAX_NAME_CHARS - 1) + '📋');
  for (const bad of ['', '   ', 42, null, undefined, {}, ['a']]) assert.ok(sessionName(bad).error, String(bad));
});

test('chat prompt: text within the limit only', () => {
  assert.strictEqual(chatPrompt('  hello  ').value, 'hello');
  assert.strictEqual(chatPrompt('x'.repeat(MAX_PROMPT_CHARS)).value.length, MAX_PROMPT_CHARS);
  assert.match(chatPrompt('x'.repeat(1024 * 1024)).error, /too long/);
  assert.match(chatPrompt(42).error, /must be text/);
  for (const bad of ['', '   ', undefined, null, {}, ['a']]) assert.ok(chatPrompt(bad).error, String(bad));
});

test('async message: text within the limit, from kept only if a short string', () => {
  const { asyncMessage, MAX_ASYNC_MESSAGE_CHARS, MAX_FROM_CHARS } = require('./agent-input');
  assert.deepStrictEqual(asyncMessage('  hi  ', 'abc'), { value: 'hi', from: 'abc' });
  assert.strictEqual(asyncMessage('x'.repeat(MAX_ASYNC_MESSAGE_CHARS)).value.length, MAX_ASYNC_MESSAGE_CHARS);
  assert.match(asyncMessage('x'.repeat(MAX_ASYNC_MESSAGE_CHARS + 1)).error, /too long/);
  for (const bad of [undefined, null, '', '   ']) assert.match(asyncMessage(bad).error, /required/);
  for (const bad of [42, {}, ['a'], true]) assert.match(asyncMessage(bad).error, /must be text/);
  for (const bad of [42, {}, ['a'], '', 'f'.repeat(MAX_FROM_CHARS + 1)]) assert.strictEqual(asyncMessage('hi', bad).from, null);
});

test('server.js wiring: async messages route uses the check', () => {
  const s = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const i = s.indexOf("app.post('/api/agent/sessions/:id/messages'");
  assert.ok(i > 0);
  assert.match(s.slice(i, i + 1200), /agentInput\.asyncMessage\(text, from\)/);
});

test('server.js wiring: rename and chat use the checks and tolerate a missing body', () => {
  const s = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const route = (start) => s.slice(s.indexOf(start), s.indexOf(start) + 1500);
  const patch = route("app.patch('/api/agent/sessions/:id'");
  assert.match(patch, /req\.body \|\| \{\}/);
  assert.match(patch, /agentInput\.sessionName\(updates\.name\)/);
  const chat = route("app.post('/api/agent/sessions/:id/chat'");
  assert.match(chat, /req\.body \|\| \{\}/);
  assert.match(chat, /agentInput\.chatPrompt\(/);
});
