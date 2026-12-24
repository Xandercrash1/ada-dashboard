const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const source = page.slice(page.indexOf('async function setUserRole('), page.indexOf('async function toggleUserDisabled('));

// Runs the page's setUserRole with stand-ins, as if the dropdown just moved from oldRole to newRole.
async function changeRole(oldRole, newRole, answer) {
  const patches = [], asked = [];
  const context = {
    ROLE_LABEL: { '303': '303 (household)', guest: 'Guest' },
    adaConfirm: async (opts) => { asked.push(opts); return answer; },
    consoleFetch: async (url, opts) => { patches.push([url, opts.method, opts.body]); return { ok: true, json: async () => ({}) }; },   // the page sends the PATCH through consoleFetch (fb-1798092923111)
    showAppToast: () => {},
    loadUsers: () => {},
  };
  vm.runInNewContext(source, context);
  const select = { value: newRole, dataset: { name: 'Sam Example' } };
  await context.setUserRole('sam', select, oldRole);
  return { patches, asked, select };
}

test('role change: cancelling sends nothing and restores the old role', async () => {
  const r = await changeRole('guest', '303', false);
  assert.deepStrictEqual(r.patches, []);
  assert.strictEqual(r.select.value, 'guest');
  assert.match(r.asked[0].title, /Sam Example.*303/);
  assert.match(r.asked[0].message, /Nutrition, Kitchen/);
});

test('role change: confirming sends one PATCH', async () => {
  const r = await changeRole('303', 'guest', true);
  assert.deepStrictEqual(r.patches, [['/api/users/sam', 'PATCH', '{"role":"guest"}']]);
  assert.match(r.asked[0].message, /shared with them/);
});

test('People panel: the description mentions shared items for guests', () => {
  assert.match(page, /Guests can only view Home, plus pages, tasks and projects shared with them\./);
});
