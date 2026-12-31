'use strict';
// The Chore toggle on the Tasks tab (fb-1798667828038): the 'chore' tag is set or cleared on create and edit, is
// accepted by validation, and never changes who a task is shared with.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const validate = require('./todo-validate');
const sharing = require('./sharing');
const cb = require('./chore-board');

const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

test('toggle on keeps tags [chore]; off removes it; other tags are kept', () => {
  assert.deepStrictEqual(cb.withChoreTag([], true), ['chore']);
  assert.deepStrictEqual(cb.withChoreTag(['chore'], true), ['chore']);
  assert.deepStrictEqual(cb.withChoreTag(['chore'], false), []);
  assert.deepStrictEqual(cb.withChoreTag(['blocked', 'chore'], false), ['blocked']);
});

test('validation accepts the chore tag', () => {
  const { task, errors } = validate.normalizeTask({ type: 'backlog', name: 'Vacuum', project: 'Chores', tags: ['chore'] }, null);
  assert.strictEqual(errors, undefined);
  assert.deepStrictEqual(task.tags, ['chore']);
});

test('the tag does not change sharing.view()', () => {
  const t = { owner: 'alex', sharedWith: ['pag'] };
  const before = sharing.view(t);
  t.tags = cb.withChoreTag(t.tags, true);
  assert.deepStrictEqual(sharing.view(t), before);
  assert.deepStrictEqual(sharing.view({ owner: 'alex', tags: ['chore'] }), { owner: 'alex', sharedWith: [] });
});

test('server create/update set the tag from `chore` and keep tags otherwise; taskView shows the flag', () => {
  assert.match(server, /tags: choreBoard\.withChoreTag\(\[\], req\.body\.chore === true\)/, 'POST /api/todo/tasks');
  assert.match(server, /tags: typeof req\.body\.chore === 'boolean' \? choreBoard\.withChoreTag\(tasks\[idx\]\.tags, req\.body\.chore\) : \(tasks\[idx\]\.tags \|\| \[\]\)/, 'PATCH keeps tags unless chore is sent');
  assert.match(server, /const taskView = \(t\) => t && \(\{ \.\.\.t, \.\.\.sharing\.view\(t\), tags: \[\], chore: choreBoard\.isChore\(t\) \}\);/);
});

test('the task editor has the Chore box, fills it on edit and sends it on save', () => {
  assert.match(html, /<input type="checkbox" id="todo-chore"/);
  assert.match(html, /getElementById\('todo-chore'\)\.checked = !!t\.chore;/);
  assert.match(html, /if \(!todoEditingId \|\| choreBox\.dataset\.known === '1' \|\| choreBox\.checked\) payload\.chore = choreBox\.checked;/);
  const form = html.slice(html.indexOf('id="add-todo-form"'), html.indexOf('</form>', html.indexOf('id="add-todo-form"')));
  assert.ok(form.includes('id="todo-chore"'), 'inside the form, so New task\'s reset() clears it');
});
