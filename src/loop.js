/*
 * loop.js — the dashboard side of the self-improvement loop (Alex, 2026-11-25;
 * Projects/Auto Ticket Processing/Plan — Self-Improvement Loop.md in the Ada vault).
 *
 * The nightly script (~/ops/loop/nightly-loop.py) finds bugs, proposes ideas and builds the two oldest buildable
 * tickets in a throwaway clone. Everything it does lands here as tickets; nothing deploys without Alex:
 *   POST /api/feedback/:id/proposal {action: approve|decline|later}   the Home Proposals card
 *   GET  /api/loop/proposals                                           what the card shows
 *   POST /api/loop/ready {ticketId, summary}                           a tested change -> one "Deploy: X (tested)" task
 *        (its `Patch: sha256 <12hex>` line is kept as ticket.readyPatch and task.patchSha; the tick records ticket.tickedPatch)
 *   GET  /api/loop/ready/:id/patch                                     the full saved change, read-only (fb-1798147381325)
 *   GET  /api/loop/status                                              the last run's report + the paused switch
 *   POST /api/loop/pause {paused}                                      the kill switch
 *   POST /api/loop/build-now {ticketId}   GET /api/loop/build-now       Build now (fb-1798008842062): Alex only; starts
 *        `nightly-loop.py --build-one <id>` (the nightly build path for ONE ticket), detached; GET reads build-one.json
 * Checking off a deploy task needs {confirm: true} (the server refuses it otherwise; the UIs ask "Are you sure?"
 * first), then the 'loop-deploy' rule starts ~/ops/loop/deploy-ticket.py, which applies the change in staging,
 * tests, pushes, promotes and verifies. Only the live checkout (~/dashboard) ever starts a deploy.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { isClosed } = require('./ticket-store');

const KIND = 'deploy';
const RULE = 'loop-deploy';
const OPS = path.join(process.env.HOME || '/home/ubuntu', 'ops', 'loop');
const LIVE_SRC = path.resolve(process.env.HOME || '/home/ubuntu', 'dashboard', 'src');
const isLive = () => path.resolve(__dirname) === LIVE_SRC;

// The rule: Alex (a person, not automation) checked off a deploy task -> start the deploy runner, detached.
function rule(tickets, { start = startDeploy } = {}) {
  return (task, _tasks, ctx) => {
    if (task.autoKind !== KIND || !task.autoKey) return undefined;
    if (String(ctx.origin || '').startsWith('automation:')) return undefined;   // closed by the sync, not by Alex
    const tk = tickets.read().find((i) => i.id === task.autoKey);
    if (!tk || isClosed(tk) || tk.stage !== 'ready') return undefined;   // nothing waiting (safe to run twice)
    // fb-1798147381325: record server-side which patch the ticked task showed, BEFORE the runner starts; deploy-ticket.py
    // compares it with the saved change's meta.json and refuses a mismatch. null = an older task with no Patch line.
    const shown = taskPatch(task);
    const at = new Date().toISOString();
    tickets.mutate((items) => {
      const cur = items.find((i) => i.id === tk.id);
      if (!cur) return undefined;
      tickets.applyUpdate(cur, { stage: 'deploying', notes: noteOn(cur, `[loop] ${at}: Alex ticked "Deploy" (confirmed${shown ? `, patch ${shown}` : ', no patch hash on the task'}); deploying.`) }, at);
      if (shown) cur.tickedPatch = shown; else delete cur.tickedPatch;
      cur.tickedAt = at;
      return undefined;
    });
    if (ctx.markActed) ctx.markActed();   // for Undo (a Deploy tick is never undone; this keeps the record honest)
    let why;
    try { why = start(tk.id); } catch (e) { why = `the deploy runner could not be started (${e.message})`; }
    if (why) {   // never leave it at "deploying" with nothing running (test review 2026-11-25): back to ready, and tell Alex
      const cur = tickets.read().find((i) => i.id === tk.id) || tk;
      tickets.update(tk.id, { stage: 'ready', needsAlex: true, notes: noteOn(cur, `[loop] ${new Date().toISOString()}: the deploy did not start: ${why}. Nothing changed; the VPS PM will put a new Deploy task on your list once it can run.`) });
    }
    return undefined;
  };
}
const noteOn = (tk, line) => (tk.notes ? `${tk.notes}\n${line}` : line);
// `Patch: sha256 <12 hex>`: every /api/loop/ready summary the deploy runner writes starts with it. Only the summary's FIRST
// line counts (split on \n only, so a "\rPatch: ..." inside a diff can't pose as it); deploy-ticket.py's summary_patch()
// applies the same rule to a task's notes: the first line after the "Ticket <id>. ..." header and its blank line.
const PATCH_LINE = /^Patch: sha256 ([0-9a-f]{12})[ \t]*$/;
function patchOf(summary) { const m = PATCH_LINE.exec(String(summary || '').split('\n', 1)[0]); return m ? m[1] : null; }
function summaryPatch(notes) { const s = String(notes || ''); const i = s.indexOf('\n\n'); return i < 0 ? null : patchOf(s.slice(i + 2)); }
const isHex12 = (v) => typeof v === 'string' && /^[0-9a-f]{12}$/.test(v);
const taskPatch = (task) => (isHex12(task.patchSha) ? task.patchSha : summaryPatch(task.notes));
const READY_ID = /^fb-\d+$/;
const PATCH_CAP = 2 * 1024 * 1024;

// Returns null when the runner was started, or why it wasn't.
function startDeploy(ticketId) {
  const refuse = (why) => { console.log(`[loop] deploy of ${ticketId} not started: ${why}`); return why; };
  if (!isLive()) return refuse('only the live checkout deploys');
  // Off until the builder has its sandbox (review 2026-11-25): the same switch as the nightly builder.
  if (!fs.existsSync(path.join(OPS, 'BUILD_ENABLED'))) return refuse('building and deploying are switched off');
  if (!/^fb-[0-9a-z-]+$/.test(ticketId)) return refuse('the ticket id is malformed');
  // Fully detached (the shell exits at once, so the runner is re-parented away from this process): promote.sh restarts
  // live mid-deploy, and pm2 kills live's whole process tree (review 2026-11-25).
  const log = path.join(OPS, 'logs', 'deploy.log');
  spawn('sh', ['-c', 'setsid python3 "$1" "$2" >> "$3" 2>&1 < /dev/null &', 'sh', path.join(OPS, 'deploy-ticket.py'), ticketId, log], { detached: true, stdio: 'ignore' }).unref();
  return null;
}

// The tickets the nightly builder may take (mirrors buildable() in ~/ops/loop/nightly-loop.py, which re-checks and has
// the last word). Build now is offered only on these.
const NOT_BUILDABLE_STAGES = ['proposed', 'declined', 'building', 'ready', 'deploying', 'deployed', 'pm'];
function canBuild(t) {
  if (!t || t.status !== 'new' || t.needsAlex || t.sessionId) return false;
  if (t.source === 'loop-agenda' && t.stage !== 'approved') return false;
  const key = String(t.dedupeKey || '');
  // An approved big idea goes to the large builder (plan in steps, asks Alex first if risky), not the VPS PM (Alex, 2026-12-24).
  if (t.source === 'loop-big' && t.stage !== 'approved') return false;
  // cond: = an outside-feed outage; it closes itself when the feed recovers and is never built (fb-1798084984645).
  if (t.source === 'loop-project' || key.startsWith('health:') || key.startsWith('automation-dead:') || key.startsWith('cond:')) return false;
  if (NOT_BUILDABLE_STAGES.includes(t.stage)) return false;
  if ((t.buildAttempts || 0) >= 2) return false;
  return t.type === 'bug' || t.stage === 'approved' || t.stage === 'failed';
}

// Why Build now can't take a ticket, in words Alex can act on (Alex, 2026-12-24: no promise the nightly builder will take it).
function whyNotBuildable(t) {
  if (t.source === 'loop-project') return 'This one changes the loop itself, which the builder can\'t edit, so it goes to the VPS PM.';
  const key = String(t.dedupeKey || '');
  if (key.startsWith('health:') || key.startsWith('automation-dead:')) return 'This is a server or automation check, so it goes to the VPS PM.';
  if (key.startsWith('cond:')) return 'This is an outside feed outage; it closes itself when the feed recovers.';
  if (t.needsAlex) return 'It\'s waiting on your answer first (the decision card).';
  if (t.sessionId) return 'An agent is already working on it.';
  if ((t.buildAttempts || 0) >= 2) return 'It has used both build tries, so it goes to the VPS PM.';
  if (t.stage === 'pm') return 'It\'s with the VPS PM.';
  if (['building', 'ready', 'deploying', 'deployed'].includes(t.stage)) return `It's already ${t.stage}.`;
  return `The builder can't take this ticket (stage: ${t.stage || 'none'}).`;
}

// Build now: returns null when the build runner was started, or why it wasn't. Starts exactly one command,
// `python3 ~/ops/loop/nightly-loop.py --build-one <id>`, fully detached like the deploy runner.
function startBuildOne(ticketId) {
  const refuse = (why) => { console.log(`[loop] build of ${ticketId} not started: ${why}`); return why; };
  if (!isLive()) return refuse('only the live checkout starts builds');
  if (!fs.existsSync(path.join(OPS, 'BUILD_ENABLED'))) return refuse('building is switched off');
  if (fs.existsSync(path.join(OPS, 'PAUSED'))) return refuse('the loop is paused');
  if (!/^fb-[0-9a-z-]+$/.test(ticketId)) return refuse('the ticket id is malformed');
  const log = path.join(OPS, 'logs', 'build-one.log');
  spawn('sh', ['-c', 'setsid python3 "$1" --build-one "$2" >> "$3" 2>&1 < /dev/null &', 'sh', path.join(OPS, 'nightly-loop.py'), ticketId, log], { detached: true, stdio: 'ignore' }).unref();
  return null;
}

// The Build now queue (fb-1798047401653): ~/ops/loop/build-queue.json, [{ticket, title, queuedAt}], first in front. The
// script and this file share one protocol: edits happen under an exclusive-create lock file (a lock over 15 s old is
// stale) and are written by rename. The script starts the next item when a build or the nightly run ends.
const QUEUE_FILE = path.join(OPS, 'build-queue.json');
const QUEUE_LOCK = path.join(OPS, 'build-queue.lock');
function readQueue() {
  try { const q = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); return Array.isArray(q) ? q : []; } catch (e) { return []; }
}
function editQueue(fn) {
  const until = Date.now() + 5000;
  for (;;) {
    try { fs.closeSync(fs.openSync(QUEUE_LOCK, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(QUEUE_LOCK).mtimeMs > 15000) fs.unlinkSync(QUEUE_LOCK); } catch (e2) { /* gone already */ }
      if (Date.now() > until) throw new Error('the build queue is busy');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    const q = readQueue(); const r = fn(q);
    fs.writeFileSync(QUEUE_FILE + '.tmp', JSON.stringify(q, null, 1)); fs.renameSync(QUEUE_FILE + '.tmp', QUEUE_FILE);
    return r;
  } finally { try { fs.unlinkSync(QUEUE_LOCK); } catch (e) { /* already gone */ } }
}
// Adds a ticket at the end (never twice); returns its place, 1 = next.
function queueAdd(id, title) {
  return editQueue((q) => {
    const at = q.findIndex((i) => i.ticket === id);
    if (at >= 0) return at + 1;
    q.push({ ticket: id, title: String(title || '').slice(0, 120), queuedAt: new Date().toISOString() });
    return q.length;
  });
}
function queueRemove(id) {
  return editQueue((q) => { const n = q.length; const keep = q.filter((i) => i.ticket !== id); q.length = 0; q.push(...keep); return keep.length !== n; });
}
// Safety net: `nightly-loop.py --build-queue` starts the head of the queue if the build lock is free (and does nothing
// otherwise), so a queue can't sit idle if a finishing build died before it started the next one.
function kickQueueRunner() {
  if (!isLive()) return;
  const log = path.join(OPS, 'logs', 'build-one.log');
  spawn('sh', ['-c', 'setsid python3 "$1" --build-queue >> "$2" 2>&1 < /dev/null &', 'sh', path.join(OPS, 'nightly-loop.py'), log], { detached: true, stdio: 'ignore' }).unref();
}

function create({ app, tickets, store, upsertAutoTask, engine, automation, isAdminReq, isAlexReq = () => false, isAlexWriteReq = null, sync, startBuild = startBuildOne, kickQueue = kickQueueRunner }) {
  const adminOnly = (req, res) => { if (isAdminReq(req)) return false; res.status(403).json({ error: 'Admins only.' }); return true; };
  // State-changing routes: when the server supplies isAlexWriteReq, bare loopback (no X-Ada-Local token) is refused.
  const writeOnly = (req, res) => {
    if (adminOnly(req, res)) return true;
    if (isAlexWriteReq && !isAlexWriteReq(req)) { res.status(403).json({ error: 'Needs Alex or the local token.' }); return true; }
    return false;
  };
  const alexWrite = isAlexWriteReq || isAlexReq;
  const statusFile = path.join(OPS, 'status.json');
  const pausedFile = path.join(OPS, 'PAUSED');

  // The deploy task for a ready ticket, kept in step by the same reconcile as ticket tasks.
  function syncDeployTasks() {
    store.withLock(() => {
      const list = tickets.read();
      if (!tickets.exists()) return;
      const byId = new Map(list.map((t) => [t.id, t]));
      for (const t of store.readTasks().filter((x) => x.autoKind === KIND)) {
        const tk = byId.get(t.autoKey);
        if (!tk || isClosed(tk) || !['ready', 'deploying'].includes(tk.stage)) automation.resolveAuto(KIND, t.autoKey, { rule: RULE });
      }
    });
  }

  // Waiting for Alex's yes: proposed ideas, plus open non-bug tickets nobody has staged yet (bugs are built without approval).
  // Stage-less tickets flagged needsAlex are questions, not approvals: they go on the decision card, not here (Alex, 2026-12-23).
  const awaitsYes = (t) => t.stage === 'proposed' || (!t.stage && t.type !== 'bug' && !t.needsAlex);

  app.get('/api/loop/proposals', (req, res) => {
    if (adminOnly(req, res)) return;
    const now = new Date().toISOString();
    res.json(tickets.read().filter((t) => awaitsYes(t) && !isClosed(t) && !(t.laterUntil && t.laterUntil > now))
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)));
  });

  app.post('/api/feedback/:id/proposal', (req, res) => {
    if (writeOnly(req, res)) return;
    const action = (req.body || {}).action;
    const at = new Date().toISOString();
    let r;
    try {
      r = tickets.mutate((items) => {
        const tk = items.find((i) => i.id === req.params.id);
        if (!tk) return { error: 'Ticket not found', code: 404 };
        if (!awaitsYes(tk) || isClosed(tk)) return { error: `This ticket isn't waiting for a yes (stage: ${tk.stage || 'none'}).`, code: 409 };
        if (action === 'approve') { tk.stage = 'approved'; delete tk.laterUntil; tk.notes = noteOn(tk, `[loop] ${at}: Alex approved it; ${tk.source === 'loop-project' ? 'it changes the loop itself, which the builder can\'t edit, so the VPS PM builds it.' : tk.source === 'loop-big' ? 'the large builder plans it in steps (Build now, or the 11pm run).' : 'the nightly builder takes it when it\'s among the oldest.'}`); }
        else if (action === 'decline') { tickets.applyUpdate(tk, { status: 'wont-do', stage: 'declined', processedBy: 'alex' }); tk.notes = noteOn(tk, `[loop] ${at}: Alex declined it; it won't be proposed again.`); }
        else if (action === 'later') { tk.laterUntil = new Date(Date.now() + 7 * 864e5).toISOString(); tk.notes = noteOn(tk, `[loop] ${at}: Alex said later; back on the card in a week.`); }
        else return { error: 'action must be approve, decline or later', code: 400 };
        tk.updatedAt = at;
        return { item: tk };
      });
    } catch (e) { return res.status(500).json({ error: e.message }); }
    if (r.error) return res.status(r.code).json({ error: r.error });
    sync(); try { syncDeployTasks(); } catch (e) { /* the worker retries */ }
    res.json(r.item);
  });

  app.post('/api/loop/ready', (req, res) => {
    if (writeOnly(req, res)) return;
    const { ticketId, summary } = req.body || {};
    const tk = tickets.read().find((t) => t.id === ticketId);
    if (!tk || isClosed(tk)) return res.status(404).json({ error: 'No open ticket with that id.' });
    try {
      // fb-1798147381325: the patch hash the summary shows is kept on the ticket server-side, and on the task as a field.
      const sum = String(summary || '').slice(0, 3000);
      const readyPatch = patchOf(sum);
      const at = new Date().toISOString();
      tickets.mutate((items) => {
        const cur = items.find((i) => i.id === tk.id);
        if (!cur) return undefined;
        tickets.applyUpdate(cur, { stage: 'ready', notes: noteOn(cur, `[loop] ${at}: built, tested on a copy and reviewed${readyPatch ? ` (patch ${readyPatch})` : ''}; waiting for Alex's deploy tick.`) }, at);
        if (readyPatch) cur.readyPatch = readyPatch; else delete cur.readyPatch;
        cur.readyAt = at;
        delete cur.tickedPatch; delete cur.tickedAt;   // a new Deploy task: an earlier tick no longer speaks for it
        return undefined;
      });
      let task;
      store.withLock(() => {
        const tasks = upsertAutoTask(store.readTasks(), KIND, tk.id, {
          type: 'scheduled', name: `Deploy: ${tk.title} (tested)`.slice(0, 200), project: 'AI Server', priority: 'Medium', dueDate: engine.todayString(),
          notes: `Ticket ${tk.id}. [View full change](/api/loop/ready/${tk.id}/patch). Checking this off asks "Are you sure?", then deploys it: staging, tests, push, promote, live checks, automatic rollback.\n\n${sum}`,
          patchSha: readyPatch,
          tags: [], owner: 'alex', sharedWith: [],
        }, { source: `automation:${RULE}`, now: new Date() });
        store.writeTasks(tasks);
        task = tasks.find((t) => t.autoKind === KIND && t.autoKey === tk.id);
      });
      res.json({ ok: true, taskId: task && task.id });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // The full saved change for a ready ticket (fb-1798147381325): read-only, admin only, the *.patch files in
  // ~/ops/loop/ready/<id>/ concatenated in name order, as plain text, capped at 2 MB.
  app.get('/api/loop/ready/:id/patch', (req, res) => {
    if (adminOnly(req, res)) return;
    const id = String(req.params.id || '');
    if (!READY_ID.test(id)) return res.status(400).json({ error: 'Bad ticket id.' });
    const dir = path.join(OPS, 'ready', id);
    const NONE = () => res.status(404).json({ error: 'No saved change for that ticket.' });
    const ODD = () => res.status(409).json({ error: 'The saved change folder holds something that is not a plain file; read it on the VPS.' });
    let dst; try { dst = fs.lstatSync(dir); } catch (e) { return NONE(); }
    if (!dst.isDirectory()) return ODD();   // a symlinked folder is refused, not followed
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.patch')).sort();
    if (!files.length) return NONE();
    const stats = files.map((f) => fs.lstatSync(path.join(dir, f)));
    if (stats.some((st) => !st.isFile())) return ODD();   // a symlink or folder named *.patch: refuse the whole thing
    if (stats.reduce((n, st) => n + st.size, 0) > PATCH_CAP) return res.status(413).json({ error: `The saved change is over ${PATCH_CAP / 1048576} MB; read it on the VPS.` });
    const body = Buffer.concat(files.map((f) => fs.readFileSync(path.join(dir, f))));
    if (body.length > PATCH_CAP) return res.status(413).json({ error: `The saved change is over ${PATCH_CAP / 1048576} MB; read it on the VPS.` });
    let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); } catch (e) { /* none */ }
    const metaHash = meta && typeof meta.sha256 === 'string' && /^[0-9a-f]{12}/.test(meta.sha256) ? meta.sha256.slice(0, 12) : 'none';
    const served = require('crypto').createHash('sha256').update(body).digest('hex').slice(0, 12);
    const head = `Patch: sha256 ${metaHash} (meta.json, what was tested)\nServed: sha256 ${served} (the bytes below)${served === metaHash ? '' : '  MISMATCH'}\n\n`;
    res.set('Content-Type', 'text/plain; charset=utf-8'); res.set('X-Content-Type-Options', 'nosniff'); res.set('Cache-Control', 'no-store');
    res.send(Buffer.concat([Buffer.from(head), body]));
  });

  app.get('/api/loop/status', (req, res) => {
    if (adminOnly(req, res)) return;
    let status = null;
    try { status = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch (e) { /* no run yet */ }
    res.json({ paused: fs.existsSync(pausedFile), status });
  });

  app.post('/api/loop/pause', (req, res) => {
    if (writeOnly(req, res)) return;
    if (!isLive()) return res.status(409).json({ error: 'Only the live dashboard controls the loop.' });
    try {
      if ((req.body || {}).paused) fs.writeFileSync(pausedFile, `paused by Alex ${new Date().toISOString()}\n`);
      else if (fs.existsSync(pausedFile)) fs.renameSync(pausedFile, path.join(OPS, `PAUSED.cleared-${Date.now()}`));
      res.json({ paused: fs.existsSync(pausedFile) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });


  // Build now (fb-1798008842062). Status: build-one.json, written by nightly-loop.py (running|ready|failed|pm|needs-alex|refused)
  // and by this route ("starting", until the script takes the loop's lock). The script refuses on its own when paused,
  // locked, over the night's budget or not buildable; these checks only answer faster.
  const buildFile = path.join(OPS, 'build-one.json');
  const readBuild = () => { try { return JSON.parse(fs.readFileSync(buildFile, 'utf8')); } catch (e) { return null; } };
  const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; } };
  const buildRunning = (b) => !!b && ((b.state === 'running' && Number(b.pid) > 0 && alive(b.pid))
    || (b.state === 'starting' && Date.now() - new Date(b.at).getTime() < 90 * 1000));
  const queueView = () => readQueue().map((i, n) => ({ ...i, position: n + 1 }));
  let lastKick = 0;
  app.get('/api/loop/build-now', (req, res) => {
    if (adminOnly(req, res)) return;
    const b = readBuild(), running = buildRunning(b), queue = queueView();
    // Safety net: a queue with nothing running is nudged at most every 2 minutes; the script does nothing if the lock is held.
    if (queue.length && !running && !fs.existsSync(pausedFile) && Date.now() - lastKick > 120000) {
      lastKick = Date.now();
      try { kickQueue(); } catch (e) { console.log(`[loop] build queue kick failed: ${e.message}`); }
    }
    res.json({ paused: fs.existsSync(pausedFile), running, status: b, queue });
  });
  app.post('/api/loop/build-now', (req, res) => {
    if (!alexWrite(req)) return res.status(403).json({ error: 'Only Alex can start a build.' });
    if (!isLive()) return res.status(409).json({ error: 'Only the live dashboard starts builds.' });
    if (fs.existsSync(pausedFile)) return res.status(409).json({ error: 'The loop is paused; unpause it first.' });
    const cur = readBuild();
    const ticketId = String((req.body || {}).ticketId || '');
    const tk = tickets.read().find((t) => t.id === ticketId);
    if (!tk || isClosed(tk)) return res.status(404).json({ error: 'No open ticket with that id.' });
    if (!canBuild(tk)) return res.status(409).json({ error: whyNotBuildable(tk) });
    const running = buildRunning(cur), queued = readQueue();
    if (running && cur.ticket === tk.id) return res.status(409).json({ error: 'This ticket is being built right now.' });
    if (running || queued.length) {
      // Behind a running build (or others already waiting): queue it instead of refusing. The script starts the next item
      // when the build ends and re-checks it first. The tap-time refusals above and below still apply.
      if (!fs.existsSync(path.join(OPS, 'BUILD_ENABLED'))) return res.status(409).json({ error: 'Not started: building is switched off.' });
      if (fs.existsSync(path.join(OPS, 'BLAST'))) return res.status(409).json({ error: 'Not started: a blast night is running the loop.' });
      let position;
      try { position = queueAdd(tk.id, tk.title); } catch (e) { return res.status(500).json({ error: `Could not queue it (${e.message}).` }); }
      if (!running) { lastKick = Date.now(); try { kickQueue(); } catch (e) { console.log(`[loop] build queue kick failed: ${e.message}`); } }
      return res.json({ ok: true, queued: true, position, queue: queueView() });
    }
    // Write 'starting' BEFORE launching, so a fast script's own status line can't be overwritten by ours; undo it if the start is refused.
    const st = { ticket: tk.id, state: 'starting', message: `Starting the build of "${String(tk.title || '').slice(0, 80)}"`, at: new Date().toISOString(), pid: null };
    let prior = null;
    try { prior = fs.readFileSync(buildFile, 'utf8'); } catch (e) { /* no earlier status */ }
    try { fs.writeFileSync(buildFile, JSON.stringify(st, null, 1)); } catch (e) { /* the script writes its own status */ }
    let why;
    try { why = startBuild(tk.id); } catch (e) { why = `the build could not be started (${e.message})`; }
    if (why) {
      try { if (prior === null) fs.unlinkSync(buildFile); else fs.writeFileSync(buildFile, prior); } catch (e) { /* best effort */ }
      return res.status(409).json({ error: `Not started: ${why}.` });
    }
    res.json({ ok: true, status: st });
  });

  // Cancel a queued build: takes it off the queue (a build already running is not cancelled here).
  app.post('/api/loop/build-now/cancel', (req, res) => {
    if (!alexWrite(req)) return res.status(403).json({ error: 'Only Alex can cancel a build.' });
    let removed;
    try { removed = queueRemove(String((req.body || {}).ticketId || '')); } catch (e) { return res.status(500).json({ error: e.message }); }
    if (!removed) return res.status(404).json({ error: 'That ticket is not in the build queue.' });
    res.json({ ok: true, queue: queueView() });
  });

  return { syncDeployTasks };
}

module.exports = { create, rule, canBuild, KIND, RULE, queueAdd, queueRemove, readQueue };
