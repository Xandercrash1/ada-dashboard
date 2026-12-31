const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const nutrition = require('./nutrition');
const kitchen = require('./kitchen');

test('GET /kitchen-recipes: only recipes with calories, household kitchen for 303, own for others, 403 for guests', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nut-kr-'));
  const k = kitchen.create({ dataDir, limits: null, runAssistant: async () => '', classify: async () => null, propose: async () => [] });
  const rec = (id, name, per) => ({ id, name, servings: 4, ingredients: [], steps: '', tags: [], per });
  const house = k.load('house'); house.recipes = [rec('r1', 'Chili', { calories: 450, protein: 30 }), rec('r2', 'Plain toast', null), rec('r3', 'Water', {})];
  k.save('house', house);
  const own = k.load('zed'); own.recipes = [rec('r4', 'Zed soup', { calories: 120 })]; k.save('zed', own);

  const n = nutrition.create({ dataDir, limits: null, runCoach: async () => '', clock: () => new Date() });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { username: req.headers['x-user'], role: req.headers['x-role'] }; next(); });
  const ownerName = (req) => req.user.username;
  n.mount(app, { ownerName, kitchenRecipes: (req) => k.recipesWithPer(['admin', '303'].includes(req.user.role) ? 'house' : ownerName(req)) });
  const server = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  try {
    const get = async (user, role) => {
      const r = await fetch(`http://127.0.0.1:${server.address().port}/api/nutrition/kitchen-recipes`, { headers: { 'x-user': user, 'x-role': role } });
      return { status: r.status, json: await r.json() };
    };
    const a = await get('amy', '303');
    assert.strictEqual(a.status, 200);
    assert.deepStrictEqual(a.json.map((r) => r.name), ['Chili']);
    assert.strictEqual(a.json[0].per.calories, 450);
    assert.strictEqual(a.json[0].serving, '1 serving');
    assert.deepStrictEqual((await get('root', 'admin')).json.map((r) => r.name), ['Chili']);
    assert.strictEqual((await get('zed', 'user')).json[0].name, 'Zed soup');
    assert.strictEqual((await get('gus', 'guest')).status, 403);
  } finally { server.closeAllConnections(); server.close(); }
});
