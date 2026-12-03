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
