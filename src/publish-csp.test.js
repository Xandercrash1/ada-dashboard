// fb-1798147380994: published pages get a CSP; the publish HTML check catches more tricks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const v = /function validatePublishHtml\([\s\S]*?\n}\n/.exec(src);
const b = /function bundlePublishDir\([\s\S]*?\n}\n/.exec(src);
const validate = new Function(`${v[0]}; return validatePublishHtml;`)();

test('slash-separated and attribute-embedded event handlers are refused', () => {
  assert.ok(validate('<p><a/onclick=alert(1)>x</a></p>'));
  assert.ok(validate('<img alt=a/onerror=alert(1) src="x.png">'));
  assert.ok(validate('<a href="x" onclick="y">x</a>'));
});
test('entity-encoded javascript: links are refused', () => {
  assert.ok(validate('<a href="&#106;avascript:alert(1)">x</a>'));
  assert.ok(validate('<a href="&#x6A;avascript&colon;alert(1)">x</a>'));
});
test('meta refresh is refused', () => {
  assert.ok(validate('<meta http-equiv="refresh" content="0;url=https://evil.example">'));
});
test('ordinary pages still pass', () => {
  assert.strictEqual(validate('<p>Hello <a href="https://example.com/">there</a></p><img src="a.png" alt="A cat">'), null);
});
test('_headers carries a CSP limited to the Turnstile script', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pubcsp-'));
  const bundle = new Function('fs', 'path', 'MEDIA_DIR', `${b[0]}; return bundlePublishDir;`)(fs, path, path.join(root, 'media'));
  const dir = path.join(root, 'out');
  bundle(dir, { 'index.html': '<p><a/onclick=alert(1)>x</a></p>' }, null, [], {});
  const h = fs.readFileSync(path.join(dir, '_headers'), 'utf8');
  fs.rmSync(root, { recursive: true, force: true });
  assert.match(h, /Content-Security-Policy: .*script-src https:\/\/challenges\.cloudflare\.com;/);
  assert.match(h, /object-src 'none'/);
  assert.match(h, /base-uri 'none'/);
});
