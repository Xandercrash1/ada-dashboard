const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/nutrition-tab.js'), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));

// Loads the tab with a stand-in page, taps a delete button and answers the confirm.
async function tapDelete(action, answer) {
  const handlers = {}, deletes = [], asked = [];
  const root = { innerHTML: '', addEventListener: (type, fn) => { handlers[type] = fn; } };
  const window = { adaConfirm: async (opts) => { asked.push(opts.message); return answer; } };
  const document = { getElementById: (id) => (id === 'nutrition-root' ? root : null) };
  const fetch = (url, opts) => {
    if (!opts || opts.method !== 'DELETE') return new Promise(() => {});   // page loads never finish; not needed here
    deletes.push(url);
    return Promise.resolve({ ok: true, json: async () => ({}) });
  };
  vm.runInNewContext(source, { window, document, fetch });
  window.AdaNutrition.show();
  const button = { dataset: { act: action, id: 'x1' } };
  handlers.click({ target: { closest: () => button } });
  await tick();
  return { deletes, asked };
}

for (const [action, url, question] of [
  ['del-weight', '/api/nutrition/weights/x1', 'Delete this weigh-in?'],
  ['del-waist', '/api/nutrition/waists/x1', 'Delete this waist entry?'],
]) {
  test(`${action}: cancelling keeps the entry`, async () => {
    const r = await tapDelete(action, false);
    assert.deepStrictEqual(r.asked, [question]);
    assert.deepStrictEqual(r.deletes, []);
  });
  test(`${action}: accepting deletes the entry`, async () => {
    const r = await tapDelete(action, true);
    assert.deepStrictEqual(r.deletes, [url]);
  });
}
