const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// The matcher lives in the page itself; pull its source out and evaluate it.
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const source = html.match(/^ {4}function feedbackMatchesSearch\([\s\S]*?^ {4}\}/m);
const matches = new Function(`${source && source[0]}; return feedbackMatchesSearch;`)();

const ticket = {
  title: 'Health check failed',
  body: 'The Backup job timed out.\n\n![Screenshot](data:image/png;base64,iVBORw0KGgoQWERTY+/abc==)',
  notes: '[loop] Alex approved it'
};

test('matches title, body and notes regardless of case', () => {
  assert.ok(matches(ticket, 'HEALTH'));
  assert.ok(matches(ticket, 'backup job'));
  assert.ok(matches(ticket, 'approved'));
  assert.ok(!matches(ticket, 'publishing'));
});

test('a blank query matches everything, including tickets without body or notes', () => {
  assert.ok(matches(ticket, ''));
  assert.ok(matches({ title: 'x' }, '   '));
  assert.ok(!matches({ title: 'x' }, 'y'));
});

test('does not match screenshot image data', () => {
  assert.ok(!matches(ticket, 'qwerty'));
  assert.ok(!matches(ticket, 'base64'));
  assert.ok(matches(ticket, 'screenshot'));
});
