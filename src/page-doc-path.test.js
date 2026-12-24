const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pageDocPath } = require('./page-doc-path');

const DIR = '/data/pages', HOME = '/data/homepage.json';

test('home and real slugs map to their files', () => {
  assert.strictEqual(pageDocPath(DIR, HOME, 'home'), HOME);
  assert.strictEqual(pageDocPath(DIR, HOME, 'my-page-2'), path.join(DIR, 'my-page-2.json'));
});

test('traversal ids are refused with status 400', () => {
  for (const id of ['../pages', '../users', '..\\users', '../money/money', '%2e%2e/users', '', 'A', 'a/b', undefined]) {
    assert.throws(() => pageDocPath(DIR, HOME, id), (e) => e.status === 400, String(id));
  }
});

test('server.js content routes check the registry and 400 on bad ids', () => {
  const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.ok(src.includes("require('./page-doc-path')"));
  const get = src.indexOf("app.get('/api/pages/:id/content'");
  const post = src.indexOf("app.post('/api/pages/:id/content'");
  assert.ok(get > 0 && post > 0);
  assert.ok(src.slice(get, get + 700).includes('pageContentIdError'));
  assert.ok(src.slice(post, post + 400).includes('pageContentIdError'));
});
