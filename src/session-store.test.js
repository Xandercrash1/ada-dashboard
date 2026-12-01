// The chat session and scheduled prompt stores must be written atomically: a write that dies half way
// leaves the previous file intact. server.js starts a listener, so this runs just its writer functions.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const fnSource = (name) => {
  const m = new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm').exec(src);
  assert.ok(m, `${name} not found in server.js`);
  return m[0];
};
const load = (name, fakeFs, file) => new Function('fs', 'SESSIONS_FILE', 'SCHEDULED_FILE',
  `${fnSource('writeFileAtomic')}\n${fnSource(name)}\nreturn ${name};`)(fakeFs, file, file);

for (const name of ['writeSessions', 'writeScheduled']) {
  test(`${name}: replaces the file whole, and an interrupted write keeps the old one`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-store-'));
    const file = path.join(dir, 'store.json');
    try {
      load(name, fs, file)([{ id: 'one' }]);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ id: 'one' }]);
      assert.deepStrictEqual(fs.readdirSync(dir), ['store.json']);   // no .tmp left behind

      const dying = {
        ...fs,
        writeFileSync: (f, data) => { fs.writeFileSync(f, data.slice(0, 5)); throw new Error('died mid-write'); },
      };
      assert.throws(() => load(name, dying, file)([{ id: 'two' }]), /died mid-write/);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ id: 'one' }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
