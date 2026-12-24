const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Models must use the CLI family aliases (haiku/sonnet/opus/fable), never pinned versions.
const PINNED = /['"`]claude-(haiku|sonnet|opus|fable)-[0-9][^'"`]*['"`]/g;

test('no pinned Claude model versions in src/*.js', () => {
  const dir = __dirname;
  const found = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.js') || f.endsWith('.test.js')) continue;
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of text.match(PINNED) || []) found.push(`${f}: ${m}`);
  }
  assert.deepStrictEqual(found, [], 'pinned model ids found:\n' + found.join('\n'));
});
