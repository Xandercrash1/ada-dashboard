const test = require('node:test');
const assert = require('node:assert');
const { isAllowedImageUpload, mediaHeaders } = require('./media-safety');

test('uploads: only raster image extensions with image mime', () => {
  assert.ok(isAllowedImageUpload('a.PNG', 'image/png'));
  assert.ok(isAllowedImageUpload('a.jpeg', 'image/jpeg'));
  assert.ok(!isAllowedImageUpload('x.svg', 'image/svg+xml'));
  assert.ok(!isAllowedImageUpload('x.svg', 'image/png'));
  assert.ok(!isAllowedImageUpload('x.html', 'text/html'));
  assert.ok(!isAllowedImageUpload('x.html', 'image/png'));
  assert.ok(!isAllowedImageUpload('noext', 'image/png'));
});

test('media headers: nosniff + sandbox always, attachment for non-images', () => {
  const img = mediaHeaders('/m/a.webp');
  assert.strictEqual(img['X-Content-Type-Options'], 'nosniff');
  assert.strictEqual(img['Content-Security-Policy'], 'sandbox');
  assert.strictEqual(img['Content-Disposition'], undefined);
  const svg = mediaHeaders('/m/a.svg');
  assert.strictEqual(svg['Content-Disposition'], 'attachment');
  assert.strictEqual(svg['Content-Security-Policy'], 'sandbox');
});
