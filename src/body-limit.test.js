const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const bl = require('./body-limit');

function post(port, path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject); req.end(body);
  });
}

test('2 MB JSON is refused on an ordinary route but accepted on an upload route', async () => {
  const app = express();
  app.use(bl.create());
  app.post('/api/anything', (req, res) => res.json({ ok: true }));
  app.post('/api/media/upload', (req, res) => res.json({ ok: true }));
  app.use((err, req, res, next) => res.status(err.status || 500).end());
  const srv = app.listen(0);
  try {
    const port = srv.address().port;
    const big = JSON.stringify({ base64: 'a'.repeat(2 * 1024 * 1024) });
    assert.strictEqual(await post(port, '/api/anything', big), 413);
    assert.strictEqual(await post(port, '/api/media/upload', big), 200);
    assert.strictEqual(await post(port, '/api/anything', JSON.stringify({ a: 1 })), 200);
  } finally { srv.close(); }
});
