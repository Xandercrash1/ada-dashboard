'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-'));
const keyFile = path.join(dir, 'resend.key');
process.env.RESEND_KEY_FILE = keyFile;
const { sendMail, KEY_FILE } = require('./mailer');

const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });
test.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

test('uses the key file from the environment', () => {
  assert.strictEqual(KEY_FILE, keyFile);
});

test('no key file: fails without calling the network', async () => {
  let called = false;
  global.fetch = async () => { called = true; return {}; };
  const r = await sendMail({ subject: 's', text: 't' });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /no API key/);
  assert.strictEqual(called, false);
});

test('builds the message and calls the transport', async () => {
  fs.writeFileSync(keyFile, 'test-key\n');
  let seen;
  global.fetch = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, json: async () => ({ id: 'abc' }) };
  };
  const r = await sendMail({ subject: 'Hi', text: 'Body', html: '<p>Body</p>' });
  assert.deepStrictEqual(r, { ok: true, id: 'abc' });
  assert.strictEqual(seen.url, 'https://api.resend.com/emails');
  assert.strictEqual(seen.opts.method, 'POST');
  assert.strictEqual(seen.opts.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(seen.opts.body);
  assert.strictEqual(body.subject, 'Hi');
  assert.strictEqual(body.text, 'Body');
  assert.strictEqual(body.html, '<p>Body</p>');
  assert.strictEqual(body.to.length, 1);
});

test('omits html when not given', async () => {
  fs.writeFileSync(keyFile, 'k');
  let body;
  global.fetch = async (u, opts) => { body = JSON.parse(opts.body); return { ok: true, json: async () => ({ id: 'x' }) }; };
  await sendMail({ subject: 'a', text: 'b' });
  assert.ok(!('html' in body));
});

test('HTTP error is returned, not thrown', async () => {
  fs.writeFileSync(keyFile, 'k');
  global.fetch = async () => ({ ok: false, status: 403, json: async () => ({ message: 'nope' }) });
  const r = await sendMail({ subject: 'a', text: 'b' });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /HTTP 403 nope/);
});

test('transport failure is returned, not thrown', async () => {
  fs.writeFileSync(keyFile, 'k');
  global.fetch = async () => { throw new Error('network down'); };
  const r = await sendMail({ subject: 'a', text: 'b' });
  assert.deepStrictEqual(r, { ok: false, error: 'mailer: network down' });
});
