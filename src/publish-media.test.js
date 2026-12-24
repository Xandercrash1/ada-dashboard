// fb-1798093729939: publishing only bundles media from libraries the publisher can see.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const m = /function bundlePublishDir\([\s\S]*?\n}\n/.exec(src);

function run(libVisible, html) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pubmedia-'));
  const MEDIA_DIR = path.join(root, 'media');
  for (const lib of ['default', 'secret']) { fs.mkdirSync(path.join(MEDIA_DIR, lib), { recursive: true }); fs.writeFileSync(path.join(MEDIA_DIR, lib, 'a.png'), 'x'); }
  const bundle = new Function('fs', 'path', 'MEDIA_DIR', `${m[0]}; return bundlePublishDir;`)(fs, path, MEDIA_DIR);
  const dir = path.join(root, 'out'); const warnings = [];
  bundle(dir, { 'index.html': html }, null, warnings, { libVisible });
  const assets = fs.readdirSync(path.join(dir, 'assets'));
  fs.rmSync(root, { recursive: true, force: true });
  return { assets, warnings };
}
const html = '<img src="/media/default/a.png"><img src="/media/secret/a.png"><img src="/media/secret/missing.png"><img src="/media/default/missing.png">';

test('server.js hands bundlePublishDir a visibility check on both publish routes', () => {
  assert.ok(m);
  assert.strictEqual((src.match(/libVisible: \(lib\) => mediaLibraryVisible\(req, lib\)/g) || []).length, 2);
});
test('invisible libraries are dropped with the same generic warning as a missing file', () => {
  const r = run((lib) => lib === 'default', html);
  assert.deepStrictEqual(r.assets, ['default-a.png']);
  assert.ok(r.warnings.includes('image not found: /media/secret/a.png'));
  assert.ok(r.warnings.includes('image not found: /media/secret/missing.png'));
  assert.ok(r.warnings.includes('image not found: /media/default/missing.png'));
});
test('visible libraries still bundle (admin sees all)', () => {
  const r = run(() => true, html);
  assert.deepStrictEqual(r.assets.sort(), ['default-a.png', 'secret-a.png']);
});
