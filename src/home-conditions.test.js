// Tests for Home's 'Outside feeds' line (fb-1798084984645). Run: node --test src/home-conditions.test.js
// Loads HomeView.js in vm with stub DOM nodes, like home-deploys.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../public/components/HomeView.js'), 'utf8');
const node = (tag) => ({ tag, children: [], attrs: {}, style: {}, hidden: true, textContent: '', set innerHTML(v) { throw new Error('innerHTML used: ' + v); } });

function draw(list, { fail = false } = {}) {
  let HomeView;
  vm.runInNewContext(source, {
    document: { createElement: node },
    HTMLElement: class {},
    customElements: { define: (name, cls) => { HomeView = cls; } },
    setTimeout: () => 0, clearTimeout: () => {},
    fetch: async (url) => {
      assert.strictEqual(url, '/api/conditions');
      if (fail) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
      return { ok: true, status: 200, json: async () => list };
    },
  });
  const home = new HomeView();
  home.r = { feeds: node('p') };
  return home;
}

const DOWN_ISO = '2026-12-29T20:00:00.000Z';   // Tue 3:00 PM in New York
const DOWN_MS = Date.parse(DOWN_ISO);

test('hidden when every source is ok', async () => {
  const home = draw([{ source: 'fetch_alerts', state: 'ok', lastOkAt: new Date().toISOString(), downSince: null }]);
  await home.loadFeeds();
  assert.strictEqual(home.r.feeds.hidden, true);
  assert.strictEqual(home.r.feeds.textContent, '');
});

test('hidden when the list can\'t be loaded', async () => {
  const home = draw(null, { fail: true });
  await home.loadFeeds();
  assert.strictEqual(home.r.feeds.hidden, true);
});

test('a down source shows when it went down (New York time) and its last good reading, from ISO strings', async () => {
  const home = draw([
    { source: 'fetch_alerts', state: 'down', downSince: DOWN_ISO, lastOkAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString() },
    { source: 'fetch_weather', state: 'ok', downSince: null, lastOkAt: new Date().toISOString() },
  ]);
  await home.loadFeeds();
  assert.strictEqual(home.r.feeds.hidden, false);
  assert.strictEqual(home.r.feeds.textContent, 'Outside feeds: fetch_alerts down since Tue 3:00 PM, last good 2h ago');
});

test('millisecond numbers (the review finding) give the same line, not "no good reading yet"', async () => {
  const home = draw([{ source: 'fetch_alerts', state: 'down', downSince: DOWN_MS, lastOkAt: Date.now() - 2 * 3600 * 1000 }]);
  await home.loadFeeds();
  assert.strictEqual(home.r.feeds.textContent, 'Outside feeds: fetch_alerts down since Tue 3:00 PM, last good 2h ago');
  const asText = draw([{ source: 'fetch_alerts', state: 'down', downSince: String(DOWN_MS), lastOkAt: null }]);
  await asText.loadFeeds();
  assert.strictEqual(asText.r.feeds.textContent, 'Outside feeds: fetch_alerts down since Tue 3:00 PM, no good reading yet');
});

test('no good reading yet, no since-time when missing, and several down sources joined', async () => {
  const home = draw([
    { source: 'fetch_lights', state: 'down', downSince: null, lastOkAt: null },
    { source: 'fetch_alerts', state: 'down', downSince: 'garbage', lastOkAt: new Date(Date.now() - 3 * 86400000).toISOString() },
  ]);
  await home.loadFeeds();
  assert.strictEqual(home.r.feeds.textContent, 'Outside feeds: fetch_lights down, no good reading yet; fetch_alerts down, last good 3d ago');
});

test('a source name with HTML is shown as plain text', async () => {
  const home = draw([{ source: '<img src=x onerror=alert(1)>', state: 'down', downSince: null, lastOkAt: null }]);
  await home.loadFeeds();
  assert.strictEqual(home.r.feeds.textContent, 'Outside feeds: <img src=x onerror=alert(1)> down, no good reading yet');
});

test('Home asks for the line only for admins, and builds it without innerHTML', () => {
  assert.match(source, /if \(this\.isAdmin\) this\.loadFeeds\(\);/);
  const body = source.slice(source.indexOf('async loadFeeds()'), source.indexOf('async loadProposals()'));
  assert.doesNotMatch(body, /innerHTML/);
});
