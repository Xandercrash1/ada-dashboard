// Tests for loop.js, the dashboard side of the self-improvement loop. Run: node --test src/loop.test.js
// Nothing here touches the real ~/ops/loop or starts a real deploy: HOME is pointed at a temp dir BEFORE loop.js is
// loaded (loop.js reads HOME at require time), so OPS and LIVE_SRC live under that temp dir. For the "live checkout"
// cases the module is copied to <tmpHome>/dashboard/src/ so isLive() is true, and deploy-ticket.py there is a STUB
// that only writes a marker file. Not covered: the complete-route gate (403 unless alex, 409 without confirm) lives in
// server.js's route and needs the whole server; only its rule side (loop-deploy) is tested here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const engine = require('./todo-engine');
const A = require('./task-automation');
const T = require('./ticket-store');

const REAL_HOME = process.env.HOME;
test.after(() => { process.env.HOME = REAL_HOME; });

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// Build a harness. live=true loads a copy of loop.js from <home>/dashboard/src (isLive() true); otherwise the repo's own.
function harness({ live = false, buildEnabled = false, startBuild, kickQueue, tokenGate = false } = {}) {
  const home = tmp('loop-home-');
  const ops = path.join(home, 'ops', 'loop');
  fs.mkdirSync(path.join(ops, 'logs'), { recursive: true });
  if (buildEnabled) fs.writeFileSync(path.join(ops, 'BUILD_ENABLED'), '');
  // stub runner: records its arguments, never does anything else
  fs.writeFileSync(path.join(ops, 'deploy-ticket.py'), `import sys\nopen(${JSON.stringify(path.join(home, 'ran.txt'))}, 'a').write(' '.join(sys.argv[1:]) + '\\n')\n`);
  fs.writeFileSync(path.join(ops, 'nightly-loop.py'), `import sys\nopen(${JSON.stringify(path.join(home, 'ran-build.txt'))}, 'a').write(' '.join(sys.argv[1:]) + '\\n')\n`);
  let modPath;
  if (live) {
    const src = path.join(home, 'dashboard', 'src'); fs.mkdirSync(src, { recursive: true });
    for (const f of ['loop.js', 'ticket-store.js', 'item-devices.js', 'answer-route.js']) fs.copyFileSync(path.join(__dirname, f), path.join(src, f));
    modPath = path.join(src, 'loop.js');
  } else {
    modPath = path.join(__dirname, 'loop.js');
  }
  process.env.HOME = home;
  delete require.cache[require.resolve(modPath)];
  const loopMod = require(modPath);
  process.env.HOME = REAL_HOME;

  const dataDir = tmp('loop-data-');
  const rd = (n) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, n), 'utf8')); } catch (e) { return []; } };
  const wr = (n, v) => fs.writeFileSync(path.join(dataDir, n), JSON.stringify(v));
  const store = { DATA_DIR: dataDir, withLock: (fn) => fn(), readTasks: () => rd('todo_tasks.json'), writeTasks: (t) => wr('todo_tasks.json', t), readCompleted: () => rd('todo_completed.json'), writeCompleted: (c) => wr('todo_completed.json', c) };
  const automation = A.create({ store, engine, dataDir });
  const tickets = T.open(tmp('loop-tk-'));
  let syncs = 0;
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.isAdmin = req.get('x-admin') === '1'; req.isAlex = req.isAdmin && req.get('x-alex') === '1'; next(); });
  const loop = loopMod.create({ app, tickets, store, upsertAutoTask: A.upsertAutoTask, engine, automation, isAdminReq: (req) => req.isAdmin, isAlexReq: (req) => req.isAlex, ...(tokenGate ? { isAlexWriteReq: (req) => req.isAdmin && req.get('x-token') === '1' } : {}), sync: () => { syncs++; }, ...(startBuild ? { startBuild } : {}), ...(kickQueue ? { kickQueue } : {}) });
  const readOr = (f) => { try { return fs.readFileSync(path.join(home, f), 'utf8'); } catch (e) { return ''; } };
  return { home, ops, loopMod, loop, store, automation, tickets, app, rd, syncCount: () => syncs, ran: () => readOr('ran.txt'), ranBuild: () => readOr('ran-build.txt') };
}

function call(app, method, url, body, admin = true, extra = {}) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(app).listen(0, '127.0.0.1', () => {
      const data = body === undefined ? null : JSON.stringify(body);
      const req = http.request({ host: '127.0.0.1', port: srv.address().port, path: url, method, headers: { 'content-type': 'application/json', ...(admin ? { 'x-admin': '1' } : {}), ...extra } }, (res) => {
        let s = ''; res.on('data', (c) => { s += c; });
        res.on('end', () => { srv.close(); let json = null; try { json = JSON.parse(s); } catch (e) { /* not json */ } resolve({ status: res.statusCode, json, text: s, type: res.headers['content-type'] }); });
      });
      req.on('error', (e) => { srv.close(); reject(e); });
      req.end(data);
    });
  });
}
const mk = (h, extra = {}) => h.tickets.create({ type: 'idea', title: 'Make X better', ...extra }).item;
const deployTasks = (h) => h.store.readTasks().filter((t) => t.autoKind === 'deploy');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('admin-only: every loop route answers 403 to a non-admin and changes nothing', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'proposed' });
  for (const [m, u, b] of [['GET', '/api/loop/proposals'], ['POST', `/api/feedback/${tk.id}/proposal`, { action: 'approve' }], ['POST', '/api/loop/ready', { ticketId: tk.id }], ['GET', '/api/loop/status'], ['POST', '/api/loop/pause', { paused: true }]]) {
    const r = await call(h.app, m, u, b, false);
    assert.strictEqual(r.status, 403, `${m} ${u}`);
  }
  assert.strictEqual(h.tickets.read()[0].stage, 'proposed');
  assert.strictEqual(h.store.readTasks().length, 0);
});

test('POST /api/loop/ready: one "Deploy: X (tested)" task for Alex, ticket goes to ready; a second call updates, never duplicates', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'building' });
  const r1 = await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: 'first summary' });
  assert.strictEqual(r1.status, 200); assert.strictEqual(r1.json.ok, true); assert.ok(r1.json.taskId);
  let tasks = deployTasks(h);
  assert.strictEqual(tasks.length, 1);
  assert.strictEqual(tasks[0].name, 'Deploy: Make X better (tested)');
  assert.strictEqual(tasks[0].owner, 'alex'); assert.strictEqual(tasks[0].project, 'AI Server');
  assert.strictEqual(tasks[0].autoKey, tk.id); assert.strictEqual(tasks[0].id, r1.json.taskId);
  assert.match(tasks[0].notes, /first summary/);
  assert.strictEqual(h.tickets.read()[0].stage, 'ready');
  assert.match(h.tickets.read()[0].notes, /waiting for Alex's deploy tick/);
  const r2 = await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: 'second summary' });
  assert.strictEqual(r2.status, 200); assert.strictEqual(r2.json.taskId, r1.json.taskId);
  tasks = deployTasks(h);
  assert.strictEqual(tasks.length, 1, 'still exactly one task');
  assert.match(tasks[0].notes, /second summary/); assert.ok(!/first summary/.test(tasks[0].notes));
  assert.strictEqual(h.store.readTasks().length, 1);
});

test('POST /api/loop/ready: unknown ticket and closed ticket are 404, nothing created', async () => {
  const h = harness();
  assert.strictEqual((await call(h.app, 'POST', '/api/loop/ready', { ticketId: 'fb-nope' })).status, 404);
  assert.strictEqual((await call(h.app, 'POST', '/api/loop/ready', {})).status, 404);
  const tk = mk(h); h.tickets.update(tk.id, { status: 'done' });
  assert.strictEqual((await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id })).status, 404);
  assert.strictEqual(h.store.readTasks().length, 0);
});

test('GET /api/loop/proposals: proposed, open, not snoozed, oldest first', async () => {
  const h = harness();
  const a = mk(h, { title: 'older', stage: 'proposed' });
  const b = mk(h, { title: 'newer', stage: 'proposed' });
  const later = mk(h, { title: 'snoozed', stage: 'proposed' });
  const closed = mk(h, { title: 'closed', stage: 'proposed' });
  mk(h, { title: 'not proposed', stage: 'approved' });
  h.tickets.mutate((items) => {
    items.find((i) => i.id === a.id).createdAt = '2026-01-01T00:00:00.000Z';
    items.find((i) => i.id === b.id).createdAt = '2026-02-01T00:00:00.000Z';
    items.find((i) => i.id === later.id).laterUntil = new Date(Date.now() + 864e5).toISOString();
  });
  h.tickets.update(closed.id, { status: 'wont-do' });
  const r = await call(h.app, 'GET', '/api/loop/proposals');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.map((t) => t.title), ['older', 'newer']);
  // a snooze that has expired comes back
  h.tickets.mutate((items) => { items.find((i) => i.id === later.id).laterUntil = new Date(Date.now() - 1000).toISOString(); });
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/proposals')).json.length, 3);
});

test('proposal approve / decline / later, plus the refusals', async () => {
  const h = harness();
  const ap = mk(h, { title: 'ap', stage: 'proposed' }), de = mk(h, { title: 'de', stage: 'proposed' }), la = mk(h, { title: 'la', stage: 'proposed' });
  const url = (t) => `/api/feedback/${t.id}/proposal`;
  const get = (t) => h.tickets.read().find((i) => i.id === t.id);

  let r = await call(h.app, 'POST', url(ap), { action: 'approve' });
  assert.strictEqual(r.status, 200); assert.strictEqual(get(ap).stage, 'approved'); assert.match(get(ap).notes, /Alex approved/);
  assert.strictEqual(get(ap).status, 'new', 'approving leaves the ticket open');

  r = await call(h.app, 'POST', url(de), { action: 'decline' });
  assert.strictEqual(r.status, 200); assert.strictEqual(get(de).stage, 'declined'); assert.strictEqual(get(de).status, 'wont-do');
  assert.strictEqual(get(de).processedBy, 'alex'); assert.match(get(de).notes, /won't be proposed again/);

  const before = Date.now();
  r = await call(h.app, 'POST', url(la), { action: 'later' });
  assert.strictEqual(r.status, 200); assert.strictEqual(get(la).stage, 'proposed');
  const until = Date.parse(get(la).laterUntil);
  assert.ok(Math.abs(until - (before + 7 * 864e5)) < 60e3, 'later = 7 days');
  assert.ok(!(await call(h.app, 'GET', '/api/loop/proposals')).json.some((t) => t.id === la.id), 'snoozed off the card');

  // refusals: not waiting for a yes, unknown id, bad action (the ticket is left alone)
  assert.strictEqual((await call(h.app, 'POST', url(ap), { action: 'approve' })).status, 409);
  assert.strictEqual((await call(h.app, 'POST', '/api/feedback/fb-nope/proposal', { action: 'approve' })).status, 404);
  const bad = mk(h, { stage: 'proposed' });
  assert.strictEqual((await call(h.app, 'POST', url(bad), { action: 'dance' })).status, 400);
  assert.strictEqual((await call(h.app, 'POST', url(bad), {})).status, 400);
  assert.strictEqual(get(bad).stage, 'proposed');
  assert.ok(h.syncCount() >= 3, 'the ticket-task sync runs after a proposal answer');
});

test('approving after "later" clears the snooze', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'proposed' });
  await call(h.app, 'POST', `/api/feedback/${tk.id}/proposal`, { action: 'later' });
  assert.ok(h.tickets.read()[0].laterUntil);
  // still stage proposed, so approving works and removes laterUntil
  await call(h.app, 'POST', `/api/feedback/${tk.id}/proposal`, { action: 'approve' });
  assert.strictEqual(h.tickets.read()[0].laterUntil, undefined);
});

test('proposals also list open stage-less non-bug tickets; bugs and staged ones stay off', async () => {
  const h = harness();
  const idea = mk(h, { title: 'plain idea' });
  const chore = mk(h, { type: 'chore', title: 'plain chore' });
  const snoozed = mk(h, { title: 'snoozed plain' });
  const closed = mk(h, { title: 'closed plain' });
  const bug = mk(h, { type: 'bug', title: 'a bug' });
  mk(h, { title: 'approved', stage: 'approved' });
  h.tickets.mutate((items) => { items.find((i) => i.id === snoozed.id).laterUntil = new Date(Date.now() + 864e5).toISOString(); });
  h.tickets.update(closed.id, { status: 'done' });
  const titles = (await call(h.app, 'GET', '/api/loop/proposals')).json.map((t) => t.title).sort();
  assert.deepStrictEqual(titles, ['plain chore', 'plain idea']);
  assert.ok(!titles.includes(bug.title));
  assert.ok(idea && chore);
});

test('approve / decline / later work on stage-less tickets; bugs and closed ones are refused', async () => {
  const h = harness();
  const ap = mk(h, { title: 'ap' }), de = mk(h, { type: 'chore', title: 'de' }), la = mk(h, { title: 'la' });
  const bug = mk(h, { type: 'bug' }), cl = mk(h); h.tickets.update(cl.id, { status: 'done' });
  const url = (t) => `/api/feedback/${t.id}/proposal`;
  const get = (t) => h.tickets.read().find((i) => i.id === t.id);
  assert.strictEqual((await call(h.app, 'POST', url(ap), { action: 'approve' })).status, 200);
  assert.strictEqual(get(ap).stage, 'approved'); assert.match(get(ap).notes, /Alex approved/);
  assert.strictEqual((await call(h.app, 'POST', url(de), { action: 'decline' })).status, 200);
  assert.strictEqual(get(de).stage, 'declined'); assert.strictEqual(get(de).status, 'wont-do');
  assert.strictEqual((await call(h.app, 'POST', url(la), { action: 'later' })).status, 200);
  assert.ok(get(la).laterUntil); assert.ok(!get(la).stage);
  assert.ok(!(await call(h.app, 'GET', '/api/loop/proposals')).json.some((t) => t.id === la.id));
  assert.strictEqual((await call(h.app, 'POST', url(bug), { action: 'approve' })).status, 409);
  assert.strictEqual((await call(h.app, 'POST', url(cl), { action: 'approve' })).status, 409);
  assert.ok(!get(bug).stage);
});

// --- the loop-deploy rule, run through the real automation so "origin" is what the server really passes -------------
function ruleHarness(opts) {
  A.rules.clear();
  const h = harness(opts);
  const started = [];
  A.register('loop-deploy', { onComplete: h.loopMod.rule(h.tickets, { start: (id) => { started.push(id); return null; } }) });
  h.started = started;
  return h;
}
async function readyTask(h, stage = 'building') {
  const tk = mk(h, { stage });
  const r = await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: 's' });
  return { tk, task: h.store.readTasks().find((t) => t.id === r.json.taskId) };
}

test('rule: a person completing the deploy task with the ticket at ready sets deploying and starts exactly one deploy', async () => {
  const h = ruleHarness();
  const { tk, task } = await readyTask(h);
  assert.strictEqual(h.automation.completeLocked(h.store.readTasks(), task).status, 200);   // source 'user'
  assert.deepStrictEqual(h.started, [tk.id]);
  const after = h.tickets.read()[0];
  assert.strictEqual(after.stage, 'deploying'); assert.match(after.notes, /Alex ticked "Deploy"/);
  assert.strictEqual(deployTasks(h).length, 0);
  // running the rule again (queue replay) is harmless: the stage is no longer ready
  h.loopMod.rule(h.tickets, { start: (id) => { h.started.push(id); return null; } })(task, [], { origin: 'user' });
  assert.strictEqual(h.started.length, 1);
});

test('rule: an automation origin never deploys (the sync closing the task is not Alex)', async () => {
  const h = ruleHarness();
  const { tk } = await readyTask(h);
  // the sync path: ticket goes to a stage that isn't ready/deploying -> resolveAuto closes the task with origin automation:loop-deploy
  h.tickets.update(tk.id, { stage: 'failed' });
  h.loop.syncDeployTasks();
  assert.deepStrictEqual(h.started, []);
  assert.strictEqual(h.tickets.read()[0].stage, 'failed');
  // and called directly with any automation: origin
  const { tk: tk2, task: t2 } = await readyTask(h);
  const rule = h.loopMod.rule(h.tickets, { start: (id) => { h.started.push(id); return null; } });
  rule(t2, [], { origin: 'automation:something-else' });
  assert.deepStrictEqual(h.started, []);
  assert.strictEqual(h.tickets.read().find((i) => i.id === tk2.id).stage, 'ready');
});

test('rule: ticket not at ready, closed, missing, or a non-deploy task does nothing', async () => {
  const h = ruleHarness();
  const rule = h.loopMod.rule(h.tickets, { start: (id) => { h.started.push(id); return null; } });
  const notReady = mk(h, { stage: 'building' });
  rule({ autoKind: 'deploy', autoKey: notReady.id }, [], { origin: 'user' });
  const closed = mk(h, { stage: 'ready' }); h.tickets.update(closed.id, { status: 'done' });
  rule({ autoKind: 'deploy', autoKey: closed.id }, [], { origin: 'user' });
  rule({ autoKind: 'deploy', autoKey: 'fb-missing' }, [], { origin: 'user' });
  rule({ autoKind: 'deploy' }, [], { origin: 'user' });
  const ready = mk(h, { stage: 'ready' });
  rule({ autoKind: 'ticket', autoKey: ready.id }, [], { origin: 'user' });
  rule({ autoKey: ready.id }, [], { origin: 'user' });
  assert.deepStrictEqual(h.started, []);
  assert.strictEqual(h.tickets.read().find((i) => i.id === ready.id).stage, 'ready');
  assert.strictEqual(h.tickets.read().find((i) => i.id === notReady.id).stage, 'building');
});

// --- startDeploy, driven through the default rule start. Stub runner only; see the header. ---------------------------
function defaultRuleDeploy(h, ticketId) {
  const rule = h.loopMod.rule(h.tickets);   // default start = the real startDeploy
  rule({ autoKind: 'deploy', autoKey: ticketId }, [], { origin: 'user' });
}

test('startDeploy: refuses when this is not the live checkout, even with BUILD_ENABLED set', async () => {
  const h = harness({ live: false, buildEnabled: true });
  const tk = mk(h, { stage: 'ready' });
  defaultRuleDeploy(h, tk.id);
  await wait(400);
  assert.strictEqual(h.ran(), '', 'nothing spawned');
  assert.strictEqual(fs.existsSync(path.join(h.ops, 'logs', 'deploy.log')), false);
});

test('startDeploy: live checkout without BUILD_ENABLED does not spawn', async () => {
  const h = harness({ live: true, buildEnabled: false });
  const tk = mk(h, { stage: 'ready' });
  defaultRuleDeploy(h, tk.id);
  await wait(400);
  assert.strictEqual(h.ran(), '');
});

test('startDeploy: live + BUILD_ENABLED spawns the (stub) runner once, with the ticket id', async () => {
  const h = harness({ live: true, buildEnabled: true });
  const tk = mk(h, { stage: 'ready' });
  defaultRuleDeploy(h, tk.id);
  for (let i = 0; i < 40 && !h.ran(); i++) await wait(100);
  assert.strictEqual(h.ran(), `${tk.id}\n`);
});

test('startDeploy: a malformed ticket id never spawns (shell-injection guard), though the stage still moves', async () => {
  const h = harness({ live: true, buildEnabled: true });
  const bad = mk(h, { stage: 'ready' });
  const evil = `${bad.id}; touch ${path.join(h.home, 'pwned')}`;
  h.tickets.mutate((items) => { items[0].id = evil; });
  defaultRuleDeploy(h, evil);
  await wait(500);
  assert.strictEqual(h.ran(), ''); assert.strictEqual(fs.existsSync(path.join(h.home, 'pwned')), false);
  for (const id of ['', 'FB-1', 'fb-', 'x fb-1', 'fb-1\n$(id)']) {
    h.tickets.mutate((items) => { items[0].id = id || 'fb-x'; items[0].stage = 'ready'; });
    defaultRuleDeploy(h, id || 'fb-x');
  }
  await wait(500);
  assert.ok(!/\$\(|pwned|FB-/.test(h.ran()), 'no odd id reached the runner');
});

// --- syncDeployTasks ---------------------------------------------------------------------------------------------------
test('syncDeployTasks: keeps the task while ready or deploying, closes it otherwise (with the automation origin)', async () => {
  const h = ruleHarness();
  const { tk } = await readyTask(h);
  h.loop.syncDeployTasks(); assert.strictEqual(deployTasks(h).length, 1, 'ready: kept');
  h.tickets.update(tk.id, { stage: 'deploying' });
  h.loop.syncDeployTasks(); assert.strictEqual(deployTasks(h).length, 1, 'deploying: kept');
  h.tickets.update(tk.id, { stage: 'deployed' });
  h.loop.syncDeployTasks(); assert.strictEqual(deployTasks(h).length, 0, 'deployed: closed');
  const done = h.store.readCompleted();
  assert.strictEqual(done.length, 1); assert.strictEqual(done[0].source, 'automation:loop-deploy');
  assert.deepStrictEqual(h.started, [], 'closing by sync never starts a deploy');
});

test('syncDeployTasks: closes the task of a closed or deleted ticket, but leaves everything alone when there is no ticket file', async () => {
  const h = ruleHarness();
  const a = await readyTask(h), b = await readyTask(h);
  h.tickets.update(a.tk.id, { status: 'done' });
  h.tickets.remove(b.tk.id);
  h.loop.syncDeployTasks();
  assert.strictEqual(deployTasks(h).length, 0);
  // a deploy task whose ticket file is missing (mid-restore) is NOT closed
  const h2 = ruleHarness();
  await readyTask(h2);
  fs.unlinkSync(h2.tickets.FILE);
  h2.loop.syncDeployTasks();
  assert.strictEqual(deployTasks(h2).length, 1);
  assert.deepStrictEqual(h2.started, []);
});

test('syncDeployTasks: ignores non-deploy tasks', () => {
  const h = ruleHarness();
  h.store.writeTasks([{ id: 'x', type: 'scheduled', name: 'Chore', project: 'Chores', dueDate: '2026-11-25' }, { id: 'y', type: 'scheduled', name: 'T', project: 'AI Server', dueDate: '2026-11-25', autoKind: 'ticket', autoKey: 'fb-gone' }]);
  h.loop.syncDeployTasks();
  assert.strictEqual(h.store.readTasks().length, 2);
});

// --- status and pause -------------------------------------------------------------------------------------------------
test('GET /api/loop/status: no run yet, then the report and the paused switch', async () => {
  const h = harness();
  let r = await call(h.app, 'GET', '/api/loop/status');
  assert.deepStrictEqual(r.json, { paused: false, status: null });
  fs.writeFileSync(path.join(h.ops, 'status.json'), JSON.stringify({ ok: true, built: 2 }));
  fs.writeFileSync(path.join(h.ops, 'PAUSED'), 'x');
  r = await call(h.app, 'GET', '/api/loop/status');
  assert.deepStrictEqual(r.json, { paused: true, status: { ok: true, built: 2 } });
  fs.writeFileSync(path.join(h.ops, 'status.json'), '{broken');
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/status')).json.status, null, 'a broken report reads as none');
});

test('POST /api/loop/pause: refused on a non-live checkout (nothing written); on live it pauses and un-pauses', async () => {
  const off = harness({ live: false });
  const r0 = await call(off.app, 'POST', '/api/loop/pause', { paused: true });
  assert.strictEqual(r0.status, 409); assert.strictEqual(fs.existsSync(path.join(off.ops, 'PAUSED')), false);

  const h = harness({ live: true });
  let r = await call(h.app, 'POST', '/api/loop/pause', { paused: true });
  assert.deepStrictEqual([r.status, r.json], [200, { paused: true }]);
  assert.match(fs.readFileSync(path.join(h.ops, 'PAUSED'), 'utf8'), /paused by Alex/);
  r = await call(h.app, 'POST', '/api/loop/pause', { paused: false });
  assert.deepStrictEqual(r.json, { paused: false });
  assert.ok(fs.readdirSync(h.ops).some((f) => f.startsWith('PAUSED.cleared-')), 'the old marker is kept, renamed');
  r = await call(h.app, 'POST', '/api/loop/pause', { paused: false });   // un-pausing when not paused is a no-op
  assert.deepStrictEqual(r.json, { paused: false });
});

test('rule: a deploy that cannot start goes back to ready and flags Alex, never stuck at deploying', async () => {
  const h = ruleHarness();
  const tk = mk(h, { stage: 'ready' });
  const rule = h.loopMod.rule(h.tickets, { start: () => 'building and deploying are switched off' });
  rule({ autoKind: 'deploy', autoKey: tk.id }, [], { origin: 'user' });
  let after = h.tickets.read().find((t) => t.id === tk.id);
  assert.strictEqual(after.stage, 'ready');
  assert.strictEqual(after.needsAlex, true);
  assert.match(after.notes, /did not start: building and deploying are switched off/);
  // a runner that throws is handled the same way
  h.tickets.update(tk.id, { needsAlex: false });
  h.loopMod.rule(h.tickets, { start: () => { throw new Error('spawn failed'); } })({ autoKind: 'deploy', autoKey: tk.id }, [], { origin: 'user' });
  after = h.tickets.read().find((t) => t.id === tk.id);
  assert.strictEqual(after.stage, 'ready');
  assert.match(after.notes, /could not be started \(spawn failed\)/);
});

// 2026-12-23: a stage-less ticket waiting on Alex's answer (needsAlex) belongs on the decision card, not the Proposals card.
test('needsAlex tickets stay off the Proposals card', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'loop.js'), 'utf8');
  require('node:assert').match(src, /!t\.stage && t\.type !== 'bug' && !t\.needsAlex/);
});

// --- Build now (fb-1798008842062) --------------------------------------------------------------------------------------
const ALEX = { 'x-alex': '1' };
const stubStarter = () => { const calls = []; const fn = (id) => { calls.push(id); return null; }; fn.calls = calls; return fn; };

test('write routes need the local token: bare loopback (admin, no token) gets 403 and changes nothing; reads stay open; with the token it works', async () => {
  const start = stubStarter();
  const h = harness({ live: true, buildEnabled: true, startBuild: start, tokenGate: true });
  const tk = mk(h, { stage: 'approved' });
  for (const [m, u, b] of [['POST', '/api/loop/build-now', { ticketId: tk.id }], ['POST', '/api/loop/build-now/cancel', { ticketId: tk.id }],
    ['POST', '/api/loop/ready', { ticketId: tk.id, summary: 'forged' }], ['POST', '/api/loop/pause', { paused: true }],
    ['POST', `/api/feedback/${tk.id}/proposal`, { action: 'decline' }]]) {
    const r = await call(h.app, m, u, b, true);
    assert.strictEqual(r.status, 403, u);
  }
  assert.deepStrictEqual(start.calls, []);
  assert.strictEqual(deployTasks(h).length, 0);
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/status', undefined, true)).status, 200);
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/build-now', undefined, true)).status, 200);
  const r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, { 'x-token': '1' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(start.calls, [tk.id]);
});

test('build-now: POST is Alex-only (403 for a non-admin and for another admin), nothing started', async () => {
  const start = stubStarter();
  const h = harness({ live: true, buildEnabled: true, startBuild: start });
  const tk = mk(h, { stage: 'approved' });
  let r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, false);
  assert.strictEqual(r.status, 403);
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true);   // admin, not Alex
  assert.strictEqual(r.status, 403);
  r = await call(h.app, 'GET', '/api/loop/build-now', undefined, false);
  assert.strictEqual(r.status, 403);
  assert.deepStrictEqual(start.calls, []);
  assert.ok(!fs.existsSync(path.join(h.ops, 'build-one.json')));
});

test('build-now: Alex starts exactly one build for that ticket; status says starting, a second POST queues behind it', async () => {
  const start = stubStarter();
  const h = harness({ live: true, buildEnabled: true, startBuild: start });
  const tk = mk(h, { stage: 'approved' });
  const other = mk(h, { stage: 'approved', title: 'Other' });
  let r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(start.calls, [tk.id]);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h.ops, 'build-one.json'), 'utf8')).state, 'starting');
  r = await call(h.app, 'GET', '/api/loop/build-now');
  assert.strictEqual(r.json.running, true); assert.strictEqual(r.json.status.ticket, tk.id);
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: other.id }, true, ALEX);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.queued, true); assert.strictEqual(r.json.position, 1);   // queued, not refused
  assert.deepStrictEqual(start.calls, [tk.id]);   // and nothing else was started
  // the script's own "running" status with a live pid also queues; a dead pid or a finished build does not
  fs.writeFileSync(path.join(h.ops, 'build-one.json'), JSON.stringify({ ticket: tk.id, state: 'running', pid: process.pid, at: new Date().toISOString() }));
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: other.id }, true, ALEX);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.position, 1);
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);   // the one being built is not queued behind itself
  assert.strictEqual(r.status, 409); assert.match(r.json.error, /being built right now/);
  h.loopMod.queueRemove(other.id);
  fs.writeFileSync(path.join(h.ops, 'build-one.json'), JSON.stringify({ ticket: tk.id, state: 'running', pid: 2147483646, at: new Date().toISOString() }));
  r = await call(h.app, 'GET', '/api/loop/build-now');
  assert.strictEqual(r.json.running, false);
  fs.writeFileSync(path.join(h.ops, 'build-one.json'), JSON.stringify({ ticket: tk.id, state: 'ready', pid: process.pid, at: new Date().toISOString() }));
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: other.id }, true, ALEX);
  assert.strictEqual(r.status, 200); assert.ok(!r.json.queued);
  assert.deepStrictEqual(start.calls, [tk.id, other.id]);
  // a stale "starting" (the script never took over) does not block forever
  fs.writeFileSync(path.join(h.ops, 'build-one.json'), JSON.stringify({ ticket: tk.id, state: 'starting', at: new Date(Date.now() - 5 * 60e3).toISOString() }));
  r = await call(h.app, 'GET', '/api/loop/build-now');
  assert.strictEqual(r.json.running, false);
});

test('build-now: refused while paused, on a non-live checkout, and for tickets the builder may not take', async () => {
  const start = stubStarter();
  const h = harness({ live: true, buildEnabled: true, startBuild: start });
  const tk = mk(h, { stage: 'approved' });
  fs.writeFileSync(path.join(h.ops, 'PAUSED'), 'x');
  let r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);
  assert.strictEqual(r.status, 409); assert.match(r.json.error, /paused/);
  r = await call(h.app, 'GET', '/api/loop/build-now');
  assert.strictEqual(r.json.paused, true);
  fs.unlinkSync(path.join(h.ops, 'PAUSED'));
  for (const extra of [{ stage: 'proposed' }, { stage: 'pm' }, { stage: 'ready' }, { stage: 'building' }, { stage: 'approved', needsAlex: true },
    { stage: 'approved', source: 'loop-project' }, { stage: 'approved', buildAttempts: 2 }, {}, { stage: 'approved', status: 'done' }]) {
    const { buildAttempts, status, ...rest } = extra;   // create() ignores these two: set them with update()
    const t = mk(h, rest);
    if (buildAttempts || status) h.tickets.update(t.id, { ...(buildAttempts ? { buildAttempts } : {}), ...(status ? { status } : {}) });
    r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: t.id }, true, ALEX);
    assert.ok([404, 409].includes(r.status), JSON.stringify(extra) + ' ' + r.status);
  }
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: 'fb-nope' }, true, ALEX);
  assert.strictEqual(r.status, 404);
  assert.deepStrictEqual(start.calls, []);
  const off = harness({ live: false, buildEnabled: true, startBuild: start });
  const t2 = mk(off, { stage: 'approved' });
  r = await call(off.app, 'POST', '/api/loop/build-now', { ticketId: t2.id }, true, ALEX);
  assert.strictEqual(r.status, 409);
  assert.deepStrictEqual(start.calls, []);
  // a bug needs no approval: the builder may take it
  const bug = h.tickets.create({ type: 'bug', title: 'Broken' }).item;
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: bug.id }, true, ALEX);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(start.calls, [bug.id]);
});

test('build-now: a starter that refuses answers 409 and leaves no status behind', async () => {
  const h = harness({ live: true, buildEnabled: true, startBuild: () => 'building is switched off' });
  const tk = mk(h, { stage: 'approved' });
  const r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);
  assert.strictEqual(r.status, 409); assert.match(r.json.error, /switched off/);
  assert.ok(!fs.existsSync(path.join(h.ops, 'build-one.json')));
});

test('build-now: the real starter runs only nightly-loop.py --build-one <id> (stub), never the deploy runner; switched off, it starts nothing', async () => {
  const h = harness({ live: true, buildEnabled: true });
  const tk = mk(h, { stage: 'approved' });
  const r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);
  assert.strictEqual(r.status, 200);
  for (let i = 0; i < 50 && !h.ranBuild(); i++) await wait(100);
  assert.strictEqual(h.ranBuild(), `--build-one ${tk.id}\n`);
  assert.strictEqual(h.ran(), '');   // the deploy runner was not started
  // without BUILD_ENABLED the real starter refuses
  const h2 = harness({ live: true, buildEnabled: false });
  const t2 = mk(h2, { stage: 'approved' });
  const r2 = await call(h2.app, 'POST', '/api/loop/build-now', { ticketId: t2.id }, true, ALEX);
  assert.strictEqual(r2.status, 409); assert.match(r2.json.error, /switched off/);
  await wait(300);
  assert.strictEqual(h2.ranBuild(), '');
});

// --- Build now queue (fb-1798047401653) ----------------------------------------------------------------------------------
const runningNow = (h, ticket) => fs.writeFileSync(path.join(h.ops, 'build-one.json'), JSON.stringify({ ticket, state: 'running', pid: process.pid, at: new Date().toISOString() }));

test('build-queue: a tap behind a running build is queued in order, never twice, and nothing extra is started', async () => {
  const start = stubStarter(); const kicks = [];
  const h = harness({ live: true, buildEnabled: true, startBuild: start, kickQueue: () => kicks.push(1) });
  const [a, b, c] = [mk(h, { stage: 'approved', title: 'A' }), mk(h, { stage: 'approved', title: 'B' }), mk(h, { stage: 'approved', title: 'C' })];
  runningNow(h, a.id);
  let r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true, ALEX);
  assert.deepStrictEqual([r.status, r.json.queued, r.json.position], [200, true, 1]);
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: c.id }, true, ALEX);
  assert.strictEqual(r.json.position, 2);
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true, ALEX);   // a second tap: same place, no duplicate
  assert.deepStrictEqual([r.status, r.json.position], [200, 1]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(h.ops, 'build-queue.json'), 'utf8')).map((i) => i.ticket), [b.id, c.id]);
  r = await call(h.app, 'GET', '/api/loop/build-now');
  assert.deepStrictEqual(r.json.queue.map((i) => [i.ticket, i.position, i.title]), [[b.id, 1, 'B'], [c.id, 2, 'C']]);
  assert.strictEqual(r.json.running, true);
  assert.deepStrictEqual(start.calls, []); assert.deepStrictEqual(kicks, []);   // the running build starts the next one itself
  assert.ok(!fs.existsSync(path.join(h.ops, 'build-queue.lock')));
});

test('build-queue: while others wait, a tap queues even if nothing is running, and the runner is nudged', async () => {
  const start = stubStarter(); const kicks = [];
  const h = harness({ live: true, buildEnabled: true, startBuild: start, kickQueue: () => kicks.push(1) });
  const [a, b] = [mk(h, { stage: 'approved' }), mk(h, { stage: 'approved' })];
  fs.writeFileSync(path.join(h.ops, 'build-queue.json'), JSON.stringify([{ ticket: a.id, title: 'A', queuedAt: new Date().toISOString() }]));
  const r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true, ALEX);
  assert.deepStrictEqual([r.json.queued, r.json.position], [true, 2]);
  assert.deepStrictEqual(start.calls, []); assert.strictEqual(kicks.length, 1);
});

test('build-queue: the other tap-time refusals still refuse (paused, off, blast, not buildable, not Alex) and queue nothing', async () => {
  const h = harness({ live: true, buildEnabled: true, startBuild: stubStarter(), kickQueue: () => {} });
  const [a, b] = [mk(h, { stage: 'approved' }), mk(h, { stage: 'approved' })];
  runningNow(h, a.id);
  const queued = () => { try { return JSON.parse(fs.readFileSync(path.join(h.ops, 'build-queue.json'), 'utf8')); } catch (e) { return []; } };
  assert.strictEqual((await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true)).status, 403);
  const nb = mk(h, { stage: 'proposed' });
  assert.strictEqual((await call(h.app, 'POST', '/api/loop/build-now', { ticketId: nb.id }, true, ALEX)).status, 409);
  fs.writeFileSync(path.join(h.ops, 'PAUSED'), '');
  assert.strictEqual((await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true, ALEX)).status, 409);
  fs.unlinkSync(path.join(h.ops, 'PAUSED'));
  fs.writeFileSync(path.join(h.ops, 'BLAST'), '');
  let r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true, ALEX);
  assert.strictEqual(r.status, 409); assert.match(r.json.error, /blast/);
  fs.unlinkSync(path.join(h.ops, 'BLAST')); fs.unlinkSync(path.join(h.ops, 'BUILD_ENABLED'));
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true, ALEX);
  assert.strictEqual(r.status, 409); assert.match(r.json.error, /switched off/);
  assert.deepStrictEqual(queued(), []);
});

test('build-queue: cancel takes a queued ticket off the queue (Alex only); an unqueued one answers 404', async () => {
  const h = harness({ live: true, buildEnabled: true, startBuild: stubStarter(), kickQueue: () => {} });
  const [a, b, c] = [mk(h, { stage: 'approved' }), mk(h, { stage: 'approved' }), mk(h, { stage: 'approved' })];
  runningNow(h, a.id);
  await call(h.app, 'POST', '/api/loop/build-now', { ticketId: b.id }, true, ALEX);
  await call(h.app, 'POST', '/api/loop/build-now', { ticketId: c.id }, true, ALEX);
  assert.strictEqual((await call(h.app, 'POST', '/api/loop/build-now/cancel', { ticketId: b.id }, true)).status, 403);
  let r = await call(h.app, 'POST', '/api/loop/build-now/cancel', { ticketId: b.id }, true, ALEX);
  assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.json.queue.map((i) => [i.ticket, i.position]), [[c.id, 1]]);
  r = await call(h.app, 'POST', '/api/loop/build-now/cancel', { ticketId: b.id }, true, ALEX);
  assert.strictEqual(r.status, 404);
});

test('build-queue: safety net, an idle queue is nudged by the status poll at most every 2 minutes, never when paused', async () => {
  const kicks = [];
  const h = harness({ live: true, buildEnabled: true, startBuild: stubStarter(), kickQueue: () => kicks.push(1) });
  const a = mk(h, { stage: 'approved' });
  await call(h.app, 'GET', '/api/loop/build-now'); assert.strictEqual(kicks.length, 0);   // empty queue: nothing to nudge
  fs.writeFileSync(path.join(h.ops, 'build-queue.json'), JSON.stringify([{ ticket: a.id, title: 'A', queuedAt: new Date().toISOString() }]));
  runningNow(h, 'fb-other'); await call(h.app, 'GET', '/api/loop/build-now'); assert.strictEqual(kicks.length, 0);   // a build is running: it starts the next itself
  fs.writeFileSync(path.join(h.ops, 'build-one.json'), JSON.stringify({ ticket: 'fb-other', state: 'ready', at: new Date().toISOString() }));
  await call(h.app, 'GET', '/api/loop/build-now'); assert.strictEqual(kicks.length, 1);
  await call(h.app, 'GET', '/api/loop/build-now'); assert.strictEqual(kicks.length, 1);   // throttled
  const h2 = harness({ live: true, buildEnabled: true, startBuild: stubStarter(), kickQueue: () => kicks.push(1) });
  fs.writeFileSync(path.join(h2.ops, 'build-queue.json'), JSON.stringify([{ ticket: 'x', title: 'X' }])); fs.writeFileSync(path.join(h2.ops, 'PAUSED'), '');
  await call(h2.app, 'GET', '/api/loop/build-now'); assert.strictEqual(kicks.length, 1);
});

test('build-queue: the real nudge runs only nightly-loop.py --build-queue (stub)', async () => {
  const h = harness({ live: true, buildEnabled: true });
  const a = mk(h, { stage: 'approved' });
  fs.writeFileSync(path.join(h.ops, 'build-queue.json'), JSON.stringify([{ ticket: a.id, title: 'A' }]));
  await call(h.app, 'GET', '/api/loop/build-now');
  for (let i = 0; i < 50 && !h.ranBuild(); i++) await wait(100);
  assert.strictEqual(h.ranBuild(), '--build-queue\n'); assert.strictEqual(h.ran(), '');
});

test('canBuild mirrors the nightly builder\'s buildable()', () => {
  const { canBuild } = require('./loop');
  assert.strictEqual(canBuild({ status: 'new', type: 'idea', stage: 'approved' }), true);
  assert.strictEqual(canBuild({ status: 'new', type: 'bug' }), true);
  assert.strictEqual(canBuild({ status: 'new', type: 'idea', stage: 'failed', buildAttempts: 1 }), true);
  assert.strictEqual(canBuild({ status: 'new', type: 'idea' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'idea', stage: 'approved', sessionId: 's' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'bug', dedupeKey: 'health:x' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'bug', dedupeKey: 'cond:303-home:fetch_alerts' }), false);   // like buildable(): never, even approved
  assert.strictEqual(canBuild({ status: 'new', type: 'bug', stage: 'approved', dedupeKey: 'cond:303-home:fetch_alerts' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'improvement', stage: 'approved', source: 'loop-big' }), true);
  assert.strictEqual(canBuild({ status: 'new', type: 'improvement', stage: 'proposed', source: 'loop-big' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'improvement', stage: 'approved', source: 'loop-project' }), false);
  assert.strictEqual(canBuild({ status: 'new', type: 'idea', source: 'loop-agenda' }), false);
  assert.strictEqual(canBuild({ status: 'in-progress', type: 'bug' }), false);
});

test('build-now: a refused start leaves no "starting" status behind (and keeps the earlier one)', async () => {
  const refuse = () => 'the loop is paused';
  const h = harness({ live: true, buildEnabled: true, startBuild: refuse });
  const tk = mk(h, { stage: 'approved' });
  const f = path.join(h.ops, 'build-one.json');
  let r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);
  assert.strictEqual(r.status, 409);
  assert.ok(!fs.existsSync(f));
  const prior = JSON.stringify({ ticket: 'fb-old', state: 'done', pid: null });
  fs.writeFileSync(f, prior);
  r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);
  assert.strictEqual(r.status, 409);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), prior);
});

test('build-now: the status is written before the starter runs', async () => {
  let seen = null; let f;
  const start = () => { seen = JSON.parse(fs.readFileSync(f, 'utf8')).state; return null; };
  const h = harness({ live: true, buildEnabled: true, startBuild: start });
  f = path.join(h.ops, 'build-one.json');
  const tk = mk(h, { stage: 'approved' });
  const r = await call(h.app, 'POST', '/api/loop/build-now', { ticketId: tk.id }, true, ALEX);
  assert.strictEqual(r.status, 200); assert.strictEqual(seen, 'starting');
});

// fb-1798147381325: the tick is tied to the exact patch, server-side.
const HEX_A = 'a'.repeat(12), HEX_B = 'b'.repeat(12);
test('POST /api/loop/ready keeps the summary\'s Patch hash on the ticket (readyPatch, readyAt) and on the task (patchSha), with a View link', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'building' });
  const r = await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: `Patch: sha256 ${HEX_A}\nWhat changed: X` });
  assert.strictEqual(r.status, 200);
  const t1 = h.tickets.read()[0];
  assert.strictEqual(t1.readyPatch, HEX_A); assert.ok(t1.readyAt); assert.strictEqual(t1.stage, 'ready');
  assert.match(t1.notes, new RegExp(`patch ${HEX_A}`));
  const task = deployTasks(h)[0];
  assert.strictEqual(task.patchSha, HEX_A);
  assert.ok(task.notes.startsWith(`Ticket ${tk.id}. [View full change](/api/loop/ready/${tk.id}/patch).`), 'link near the top and the runner\'s "Ticket <id>" marker kept');
  // a refresh with a new patch replaces both; an earlier tick record is cleared
  h.tickets.mutate((items) => { items[0].tickedPatch = HEX_A; items[0].tickedAt = 'x'; });
  await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: `Patch: sha256 ${HEX_B}\nv2` });
  const t2 = h.tickets.read()[0];
  assert.strictEqual(t2.readyPatch, HEX_B); assert.strictEqual(t2.tickedPatch, undefined); assert.strictEqual(t2.tickedAt, undefined);
  assert.strictEqual(deployTasks(h)[0].patchSha, HEX_B);
  // no Patch line (or a malformed one): nothing stored, no stale value left behind
  await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: 'Patch: sha256 nothex\nold-style summary' });
  assert.strictEqual(h.tickets.read()[0].readyPatch, undefined); assert.strictEqual(deployTasks(h)[0].patchSha, null);
});

test('rule: the tick records which patch the ticked task showed (tickedPatch) before the deploy starts', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'building' });
  await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: `Patch: sha256 ${HEX_A}\nx` });
  const task = deployTasks(h)[0];
  let seenAtStart;
  const rule = h.loopMod.rule(h.tickets, { start: (id) => { seenAtStart = h.tickets.read().find((i) => i.id === id); return null; } });
  rule(task, [], { origin: 'user' });
  assert.strictEqual(seenAtStart.tickedPatch, HEX_A, 'recorded before start() runs');
  assert.strictEqual(seenAtStart.stage, 'deploying'); assert.ok(seenAtStart.tickedAt);
  assert.match(seenAtStart.notes, new RegExp(`confirmed, patch ${HEX_A}`));
});

test('rule: the hash comes from the TICKED task, not the ticket: an old task with an old hash records the old hash', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'building' });
  await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: `Patch: sha256 ${HEX_B}\nnew` });
  const started = [];
  const rule = h.loopMod.rule(h.tickets, { start: (id) => { started.push(id); return null; } });
  // an older task (no structured field) whose notes still show patch A
  rule({ autoKind: 'deploy', autoKey: tk.id, notes: `Ticket ${tk.id}.\n\nPatch: sha256 ${HEX_A}\nold` }, [], { origin: 'user' });
  const t = h.tickets.read()[0];
  assert.strictEqual(t.tickedPatch, HEX_A); assert.strictEqual(t.readyPatch, HEX_B);   // deploy-ticket.py refuses this pair
  assert.deepStrictEqual(started, [tk.id]);
});

test('rule: a task with no hash records no tickedPatch (the runner falls back), and a failed start still goes back to ready', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'ready' });
  h.tickets.mutate((items) => { items[0].tickedPatch = HEX_A; });
  const rule = h.loopMod.rule(h.tickets, { start: () => 'nope' });
  rule({ autoKind: 'deploy', autoKey: tk.id, notes: 'no hash here', patchSha: 'XYZ' }, [], { origin: 'user' });
  const t = h.tickets.read()[0];
  assert.strictEqual(t.tickedPatch, undefined); assert.ok(t.tickedAt);
  assert.strictEqual(t.stage, 'ready'); assert.strictEqual(t.needsAlex, true);
});

test('GET /api/loop/ready/:id/patch: admin only, path-safe, concatenates *.patch in order as plain text, 2 MB cap', async () => {
  const h = harness();
  const dir = path.join(h.ops, 'ready', 'fb-123'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '0002-b.patch'), 'second\n');
  fs.writeFileSync(path.join(dir, '0001-a.patch'), 'first <script>\n');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a patch\n');
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ sha256: 'c'.repeat(64) }));
  const secret = path.join(h.home, 'secret.patch'); fs.writeFileSync(secret, 'SECRET\n');
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/ready/fb-123/patch', undefined, false)).status, 403);
  const r = await call(h.app, 'GET', '/api/loop/ready/fb-123/patch');
  assert.strictEqual(r.status, 200); assert.match(r.type, /^text\/plain/);
  const servedHash = require('crypto').createHash('sha256').update('first <script>\nsecond\n').digest('hex').slice(0, 12);
  assert.strictEqual(r.text, `Patch: sha256 ${'c'.repeat(12)} (meta.json, what was tested)\nServed: sha256 ${servedHash} (the bytes below)  MISMATCH\n\nfirst <script>\nsecond\n`);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ sha256: servedHash + 'f'.repeat(52) }));
  assert.match((await call(h.app, 'GET', '/api/loop/ready/fb-123/patch')).text, new RegExp(`^Patch: sha256 ${servedHash} .*\nServed: sha256 ${servedHash} \\(the bytes below\\)\n\n`));
  // a symlink named *.patch: the whole thing is refused (409), never followed
  fs.symlinkSync(secret, path.join(dir, '0003-link.patch'));
  const l = await call(h.app, 'GET', '/api/loop/ready/fb-123/patch');
  assert.strictEqual(l.status, 409); assert.ok(!/SECRET/.test(l.text));
  fs.unlinkSync(path.join(dir, '0003-link.patch')); fs.mkdirSync(path.join(dir, '0004-dir.patch'));
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/ready/fb-123/patch')).status, 409, 'a folder named *.patch');
  // a symlinked ready/<id> folder is refused too
  const elsewhere = tmp('loop-elsewhere-'); fs.writeFileSync(path.join(elsewhere, '0001.patch'), 'SECRET\n');
  fs.symlinkSync(elsewhere, path.join(h.ops, 'ready', 'fb-555'));
  const sl = await call(h.app, 'GET', '/api/loop/ready/fb-555/patch');
  assert.strictEqual(sl.status, 409); assert.ok(!/SECRET/.test(sl.text));
  for (const bad of ['..', 'fb-12a', 'fb-1%2F..%2F..', '%2E%2E%2Fsecret', 'x']) {
    const b = await call(h.app, 'GET', `/api/loop/ready/${bad}/patch`);
    assert.ok([400, 404].includes(b.status), `${bad} -> ${b.status}`); assert.ok(!/SECRET/.test(b.text));
  }
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/ready/fb-999/patch')).status, 404);
  fs.mkdirSync(path.join(h.ops, 'ready', 'fb-777'));
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/ready/fb-777/patch')).status, 404, 'folder with no patch files');
  const big = path.join(h.ops, 'ready', 'fb-888'); fs.mkdirSync(big);
  fs.writeFileSync(path.join(big, '0001.patch'), 'x'.repeat(1024 * 1024 + 10)); fs.writeFileSync(path.join(big, '0002.patch'), 'y'.repeat(1024 * 1024));
  assert.strictEqual((await call(h.app, 'GET', '/api/loop/ready/fb-888/patch')).status, 413);
});

test('Patch hash: only the summary\'s FIRST line counts; a "\rPatch:" or later Patch line inside a diff is ignored', async () => {
  const h = harness();
  const tk = mk(h, { stage: 'building' });
  const C = 'c'.repeat(12);
  // hash first, then a diff that tries to smuggle another one in after a bare \r and on a later line
  await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: `Patch: sha256 ${HEX_A}\n+x\rPatch: sha256 ${C}\nPatch: sha256 ${C}\n` });
  assert.strictEqual(h.tickets.read()[0].readyPatch, HEX_A); assert.strictEqual(deployTasks(h)[0].patchSha, HEX_A);
  // no hash on the first line: none, even though one appears later
  await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: `What changed\nPatch: sha256 ${C}\n` });
  assert.strictEqual(h.tickets.read()[0].readyPatch, undefined);
  await call(h.app, 'POST', '/api/loop/ready', { ticketId: tk.id, summary: `junk\rPatch: sha256 ${C}\n` });
  assert.strictEqual(h.tickets.read()[0].readyPatch, undefined, '\\r is not a line break');
  // the rule reading an older task's notes: only the first line after the header paragraph
  const rule = h.loopMod.rule(h.tickets, { start: () => null });
  const t2 = mk(h, { stage: 'ready' });
  rule({ autoKind: 'deploy', autoKey: t2.id, notes: `Ticket ${t2.id}. header\n\nsummary first\nPatch: sha256 ${C}\n+y\rPatch: sha256 ${C}` }, [], { origin: 'user' });
  assert.strictEqual(h.tickets.read().find((i) => i.id === t2.id).tickedPatch, undefined);
  const t3 = mk(h, { stage: 'ready' });
  rule({ autoKind: 'deploy', autoKey: t3.id, notes: `Ticket ${t3.id}. header\n\nPatch: sha256 ${HEX_B}\n+z\nPatch: sha256 ${C}` }, [], { origin: 'user' });
  assert.strictEqual(h.tickets.read().find((i) => i.id === t3.id).tickedPatch, HEX_B);
});
