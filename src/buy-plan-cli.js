#!/usr/bin/env node
'use strict';

/**
 * buy-plan-cli.js — record prices on a Buying plan page without the browser. Works directly on the
 * store through src/user-projects.js (same file, same cleaning and history rules as the dashboard), not over HTTP.
 *
 *   list [--json]                         buying plans: id, owner, title
 *   show <planId> [--json]                the whole plan
 *   price <planId> --part "GPU" --option "Card A" --price 123.45 [--date YYYY-MM-DD] [--url https://...]
 *                                         sets the option's price (adds the part/option if missing); a change joins its history
 * DATA_DIR overrides the data directory (tests); by default it is this checkout's data/.
 */
const path = require('path');
const up = require('./user-projects');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[a.slice(2)] = true;
      else { args[a.slice(2)] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

function run(argv, dataDir) {
  const args = parseArgs(argv);
  const [cmd, id] = args._;
  const store = up.create({ dataDir: dataDir || process.env.DATA_DIR || path.join(__dirname, '../data'), run: async () => '' }).buy;
  const fail = (m) => { const e = new Error(m); e.status = 400; throw e; };
  if (cmd === 'list') return store.list();
  if (cmd === 'show') { const p = id && store.show(id); return p || fail('That buying plan is not here.'); }
  if (cmd === 'price') {
    if (!id) fail('Give the plan id.');
    for (const k of ['part', 'option', 'price']) if (typeof args[k] !== 'string') fail(`Give --${k}.`);
    const price = Number(args.price);
    if (args.price.trim() === '' || !Number.isFinite(price)) fail('The price must be a number.');
    return store.recordPrice(id, { part: args.part, option: args.option, price, date: typeof args.date === 'string' ? args.date : undefined, url: typeof args.url === 'string' ? args.url : undefined });
  }
  return fail('Use: list | show <planId> | price <planId> --part P --option O --price N [--date D] [--url U]');
}

if (require.main === module) {
  try { console.log(JSON.stringify(run(process.argv.slice(2)), null, 2)); }
  catch (e) { console.log(JSON.stringify({ error: e.message })); process.exit(1); }
}
module.exports = { run };
