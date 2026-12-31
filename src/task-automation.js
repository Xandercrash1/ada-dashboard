/*
 * task-automation.js — the ONE place tasks change automatically (Alex, 2026-11-24; contract in docs/TASK-AUTOMATION.md).
 *
 *   completeLocked(tasks, task, opts)  the only completion path. The Tasks route, the CLI and page buttons all use it.
 *   register(rule, { onComplete })     a rule reacts to completions (e.g. subcard-autopay in subscriptions.js).
 *   upsertAutoTask(...)                "one open task per autoKind+autoKey, kept up to date" (never duplicated).
 *   resolveAuto(...)                   a rule closes its own task when its condition is met (through completeLocked).
 *   task.then = { name, project, dueInDays, notes }   a code-free "when this is done, create that".
 *   reopenLocked({ taskId, entryId })  Undo of a person's tick within 3 days: the task back exactly as it was (§ Undo).
 *
 * Every function here must run INSIDE todoStore.withLock(), which is a cross-process lockfile, so the server and
 * the CLI never collide. Durability is an outbox queue (data/automation-queue.json):
 *   1. the job is written to the queue BEFORE the completion is saved (a crash can't lose it);
 *   2. it then runs straight away, inline, so pages see the result in the same request;
 *   3. if a rule throws, the job stays queued and the server's worker retries it with backoff; after MAX_ATTEMPTS
 *      it moves to the dead-letter list (data/automation-dead.json) and onDeadLetter files one ticket.
 * No loops: each job has a key (rule + task id [+ date for repeating tasks]) that can't be queued twice, and a chain
 * depth: an automation that completes or creates a task that triggers more automation goes one level deeper,
 * capped at MAX_DEPTH (past it the job is dead-lettered with the reason). Rules must be safe to run twice.
 * Every run is logged (data/automation-log.json, last 1000) and every automatic completion carries its source.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_ATTEMPTS = 5;
const MAX_DEPTH = 3;
const BACKOFF_MS = [60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3];   // after failures 1-4; the 5th is final. The worker ticks once a minute.
const rules = new Map();

// Undo of a tick (fb-1797884397511): docs/TASK-AUTOMATION.md § Undo.
const UNDO_FILE = 'automation-undo.json', UNDO_KEEP = 200, REOPEN_DAYS = 3;
const NO_REOPEN_KINDS = ['deploy'];   // a Deploy tick starts a deploy: it is never undone

function create({ store, engine, sharing = null, dataDir = store.DATA_DIR, clock = () => new Date(), onDeadLetter = null, reopenHooks = null }) {
  const file = (n) => path.join(dataDir, n);
  // A broken automation file must never block a completion: it is set aside (kept, renamed) and started fresh.
  const read = (n, dflt) => {
    let raw;
    try { raw = fs.readFileSync(file(n), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return dflt; throw e; }
    try { return JSON.parse(raw); } catch (e) {
      const aside = `${file(n)}.corrupt-${Date.now()}`;
      try { fs.renameSync(file(n), aside); } catch (_) { /* already moved */ }
      console.error(`[automation] ${n} was unreadable; kept as ${path.basename(aside)} and started fresh`);
      return dflt;
    }
  };
  const write = (n, v) => { const f = file(n), tmp = `${f}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 1)); fs.renameSync(tmp, f); };
  const now = () => clock().toISOString();
  const isAuto = (source) => String(source || '').startsWith('automation:');
  const log = (e) => write('automation-log.json', read('automation-log.json', []).concat({ at: now(), ...e }).slice(-1000));

  // Done keys live in their own file ({ key: isoTime }, pruned after 90 days) so the capped display log can't make us forget.
  const DONE_FILE = 'automation-done.json', DONE_KEEP_MS = 90 * 86400e3;
  const readDone = () => { const d = read(DONE_FILE, {}); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; };
  const markDone = (key) => {
    const cutoff = Date.parse(now()) - DONE_KEEP_MS, d = readDone(), out = {};
    for (const k of Object.keys(d)) if (Date.parse(d[k]) >= cutoff) out[k] = d[k];
    out[key] = now();
    write(DONE_FILE, out);
  };
  const doneKeys = () => new Set([...Object.keys(readDone()), ...read('automation-log.json', []).filter((l) => l.result === 'done').map((l) => l.key)]);

  function enqueue(jobs) {
    if (!jobs.length) return [];
    const q = read('automation-queue.json', []), done = doneKeys();
    const keys = new Set(q.map((j) => j.key)), added = [];
    for (const j of jobs) {
      if (keys.has(j.key) || done.has(j.key)) continue;   // the same job can never be queued twice
      keys.add(j.key);
      const job = { id: 'job-' + crypto.randomBytes(5).toString('hex'), attempts: 0, nextAt: now(), createdAt: now(), ...j };
      q.push(job); added.push(job);
    }
    write('automation-queue.json', q);
    return added;
  }
  function jobsFor(task, { source, depth }) {
    const stamp = task.type === 'recurring' ? `:${engine.todayString(clock())}` : '';
    const out = [...rules.keys()].map((rule) => ({ key: `${rule}:${task.id}${stamp}`, rule, task, source, depth }));
    // Only automation counts toward the loop cap: a person ticking off a chain by hand never hits it.
    if (task.then && task.type !== 'recurring') out.push({ key: `then:${task.id}`, rule: 'then', task, source, depth: isAuto(source) ? depth + 1 : 0 });
    return out;
  }

  // Run one job against the live store. Returns true when it is finished (done or dead).
  function runJob(job) {
    const q = () => read('automation-queue.json', []);
    const drop = () => write('automation-queue.json', q().filter((j) => j.id !== job.id));
    if (job.depth > MAX_DEPTH) return dead(job, `chain deeper than ${MAX_DEPTH}: an automation kept triggering more automation`);
    const rule = job.rule === 'then' ? { onComplete: thenRule } : rules.get(job.rule);
    if (!rule) return dead(job, `no rule called "${job.rule}" is registered`);
    // Only act on completions that really happened (the queue is written before the completion is saved).
    // A job retried from the dead list is already confirmed: a repeating task may have been completed again since.
    const saved = job.confirmed || (job.task.type === 'recurring'
      ? store.readTasks().some((t) => t.id === job.task.id && t.lastCompleted === job.key.split(':').pop())
      : !store.readTasks().some((t) => t.id === job.task.id));
    if (!saved) {
      if (Date.parse(job.createdAt) < Date.parse(now()) - 60e3) { drop(); log({ key: job.key, rule: job.rule, taskId: job.task.id, result: 'dropped', why: 'the completion was never saved' }); return true; }
      return false;
    }
    try {
      const before = store.readTasks();
      // `acted`: the rule really changed something. A task list counts only if its content differs (a rule may return
      // a fresh but identical array); a change outside the task list is reported by the rule with ctx.markActed(detail).
      let detail = null;
      const markActed = (d) => { detail = d && typeof d === 'object' ? d : (detail || true); };
      const after = rule.onComplete(job.task, before, { source: `automation:${job.rule}`, origin: job.source, depth: job.depth, upsertAutoTask, today: engine.todayString(clock()), now: clock(), markActed });
      const changed = Array.isArray(after) && after !== before && JSON.stringify(after) !== JSON.stringify(before);
      if (changed) store.writeTasks(after);
      drop();
      markDone(job.key);
      const acted = changed || !!detail;
      job.outcome = { acted, ...(detail && detail !== true ? { detail } : {}) };   // read by completeLocked for the undo record
      log({ key: job.key, rule: job.rule, taskId: job.task.id, result: 'done', attempts: job.attempts + 1, source: job.source, ...(acted ? { acted: true } : {}), ...(job.outcome.detail ? { detail: job.outcome.detail } : {}) });
      return true;
    } catch (e) {
      const attempts = job.attempts + 1, msg = String(e && e.message || e).slice(0, 300);
      if (attempts >= MAX_ATTEMPTS) return dead({ ...job, attempts }, msg);
      write('automation-queue.json', q().map((j) => (j.id === job.id ? { ...j, attempts, confirmed: true, lastError: msg, nextAt: new Date(Date.parse(now()) + BACKOFF_MS[attempts - 1]).toISOString() } : j)));
      log({ key: job.key, rule: job.rule, taskId: job.task.id, result: 'retry', attempts, error: msg });
      return false;
    }
  }
  // One ticket per dead job. The CLI has no ticket hook, so the server's worker files any it left (ticketed: false).
  function ticketDead() {
    if (!onDeadLetter) return;
    const list = read('automation-dead.json', []);
    let changed = false;
    for (const d of list.filter((x) => !x.ticketed)) { try { onDeadLetter(d, d.why); d.ticketed = true; changed = true; } catch (e) { /* tried again next tick */ } }
    if (changed) write('automation-dead.json', list);
  }
  function dead(job, why) {
    write('automation-queue.json', read('automation-queue.json', []).filter((j) => j.id !== job.id));
    write('automation-dead.json', read('automation-dead.json', []).concat({ ...job, why, deadAt: now() }).slice(-200));
    log({ key: job.key, rule: job.rule, taskId: job.task && job.task.id, result: 'dead', attempts: job.attempts, error: why });
    ticketDead();
    return true;
  }

  // "when this is done, create that" (task.then), with no code.
  function thenRule(task, tasks, ctx) {
    const t = task.then || {};
    if (!t.name) throw new Error('then.name is missing');
    const due = new Date(ctx.today + 'T00:00:00Z'); due.setUTCDate(due.getUTCDate() + (Number(t.dueInDays) || 0));
    return upsertAutoTask(tasks, 'then', task.id, { type: 'scheduled', name: String(t.name).slice(0, 200), project: t.project || task.project, dueDate: due.toISOString().slice(0, 10), notes: t.notes || `Created when "${task.name}" was checked off.`, then: t.then, autoDepth: ctx.depth }, ctx);
  }

  /*
   * The one completion path. Call inside store.withLock(). Writes the store itself.
   * -> { status, body }   body is the same shape the Tasks route has always returned:
   *    repeating tasks: the updated task; others: { success: true, completedEntry }
   */
  function completeLocked(tasks, task, { source = 'user', depth } = {}) {
    depth = isAuto(source) ? (depth != null ? depth : task.autoDepth || 0) : 0;
    let body;
    if (task.type === 'recurring') {
      const today = engine.todayString(clock());
      // Ticked early (nextDue still in the future): count on from that due date, not from today, so it doesn't land on the same day again.
      const anchor = task.nextDue && task.nextDue > today ? task.nextDue : today;
      const nextDue = engine.calcNextDue(task.frequency, anchor);
      if (nextDue === null) return { status: 400, body: { error: `Cannot complete "${task.name}": frequency "${task.frequency}" is unparseable, so no next due date could be computed.` } };
      const jobs = enqueue(jobsFor(task, { source, depth }));
      const updated = { ...task, lastCompleted: today, nextDue, updatedAt: now() };   // dueTime untouched (spread)
      // Undo record first: if the save below never happens, its dates won't match and reopenLocked refuses it.
      // keys = only the jobs THIS tick queued: a second tick the same day gets none of the first tick's keys (or effects).
      const rec = { id: `undo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, taskId: task.id, at: now(), source, keys: jobs.map((j) => j.key),
        prev: { lastCompleted: task.lastCompleted, nextDue: task.nextDue, updatedAt: task.updatedAt }, next: { lastCompleted: today, nextDue, updatedAt: updated.updatedAt } };
      write(UNDO_FILE, read(UNDO_FILE, []).concat(rec).slice(-UNDO_KEEP));
      store.writeTasks(tasks.map((t) => (t.id === task.id ? updated : t)));   // repeating completions are NOT logged to history (spec §5.3/§5.4)
      body = updated;
      jobs.forEach(runJob);
      const acted = actedOf(jobs);
      if (acted.length) write(UNDO_FILE, read(UNDO_FILE, []).map((u) => (u.id === rec.id ? { ...u, acted } : u)));
      return { status: 200, body };
    }
    const jobs = enqueue(jobsFor(task, { source, depth }));
    // History BEFORE removal: the order is load-bearing (contract §4).
    const completed = store.readCompleted();
    const entry = { id: `completed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, taskId: task.id, name: task.name, project: task.project, type: task.type,
      completedAt: now(), notes: task.notes || '', tags: [], ...(sharing ? sharing.view(task) : {}), ...(source !== 'user' ? { source } : {}), ...(task.autoKind ? { autoKind: task.autoKind } : {}),
      undo: { snapshot: JSON.parse(JSON.stringify(task)), keys: jobs.map((j) => j.key) } };   // keys: only the jobs this tick queued   // the task exactly as it was, for reopenLocked
    completed.unshift(entry);
    store.writeCompleted(pruneUndo(completed));
    store.writeTasks(tasks.filter((t) => t.id !== task.id));   // id-targeted (§1.1): only this row, even with duplicate names
    jobs.forEach(runJob);
    const acted = actedOf(jobs);
    if (acted.length) store.writeCompleted(store.readCompleted().map((c) => (c.id === entry.id ? { ...c, undo: { ...c.undo, acted } } : c)));
    const { undo, ...shown } = entry;   // the response never carries the snapshot
    return { status: 200, body: { success: true, completedEntry: shown } };
  }

  // The rules whose job ran inline during this completion and really changed something.
  const actedOf = (jobs) => jobs.filter((j) => j.outcome && j.outcome.acted).map((j) => ({ rule: j.rule, key: j.key, ...(j.outcome.detail ? { detail: j.outcome.detail } : {}) }));
  // Snapshots are only kept while a reopen is possible (plus a day), so the history file doesn't grow with copies.
  const pruneUndo = (list) => {
    const cutoff = Date.parse(now()) - (REOPEN_DAYS + 1) * 86400e3;
    return list.map((c) => (c && c.undo && !(Date.parse(c.completedAt) >= cutoff) ? (({ undo, ...rest }) => rest)(c) : c));
  };

  // A rule's condition owner closing its task when the condition is met. Call inside store.withLock(), from a route or
  // the worker — NOT from inside a rule's onComplete (it writes the store, and the rule's own write would undo it).
  function resolveAuto(autoKind, autoKey, { rule = autoKind, depth = 0 } = {}) {
    const tasks = store.readTasks();
    const t = tasks.find((x) => x.autoKind === autoKind && (autoKey == null || x.autoKey === autoKey));
    if (!t) return null;
    return completeLocked(tasks, t, { source: `automation:${rule}`, depth: depth + 1 });
  }

  // The worker: retries what failed inline (and anything left by a crash or restart). Call inside store.withLock().
  function drain() {
    const due = read('automation-queue.json', []).filter((j) => j.nextAt <= now());
    let ran = 0;
    for (const j of due) { runJob(j); ran++; }
    ticketDead();
    return ran;
  }
  const status = () => ({ queue: read('automation-queue.json', []), dead: read('automation-dead.json', []), log: read('automation-log.json', []).slice(-50).reverse(), rules: [...rules.keys()] });

  // Put a dead job back on the queue with fresh attempts and run it, once its cause is fixed. Call inside store.withLock().
  // -> { error } when refused, else { job, result: 'done' | 'queued' | 'dead', why }
  function retryDead(jobId) {
    const job = read('automation-dead.json', []).find((d) => d.id === jobId);
    if (!job) return { error: `No dead job with id ${jobId}` };
    if (job.rule === 'loop-deploy') return { error: `${jobId} is a loop-deploy job: it is never retried, so a retry can't start a deploy.` };
    const q = read('automation-queue.json', []);
    if (q.some((j) => j.key === job.key) || doneKeys().has(job.key)) return { error: `${job.key} is already queued or done.` };
    const { why, deadAt, ticketed, lastError, ...rest } = job;
    const again = { ...rest, attempts: 0, nextAt: now(), confirmed: true };
    write('automation-queue.json', q.concat(again));   // queued first: a crash between the two writes can't lose it
    write('automation-dead.json', read('automation-dead.json', []).filter((d) => d.id !== jobId));
    runJob(again);
    const died = read('automation-dead.json', []).find((d) => d.id === jobId);
    if (died) return { job: died, result: 'dead', why: died.why };
    const waiting = read('automation-queue.json', []).find((j) => j.id === jobId);
    if (waiting) return { job: waiting, result: 'queued', why: waiting.lastError };
    return { job: again, result: 'done' };
  }

  /*
   * Undo of a tick (fb-1797884397511; docs/TASK-AUTOMATION.md § Undo). All of it runs inside store.withLock().
   * A one-time tick is undone from its completed entry (entry.undo = { snapshot, keys, acted }), a repeating one from its
   * newest record in automation-undo.json ({ prev, next } dates, keys, acted). Only a person's tick can be undone:
   * an automatic completion (source 'automation:…') would just be closed again by whatever closed it.
   */
  const refuse = (status, error) => ({ status, error });
  const tooOld = (iso) => !(Date.parse(iso) >= Date.parse(now()) - REOPEN_DAYS * 86400e3);
  const sameAuto = (a, b) => a.autoKind === b.autoKind && (b.autoKey == null ? a.autoKey == null : a.autoKey === b.autoKey);
  // The rules that changed something during the tick: saved on the record, plus jobs that finished later on the worker.
  function actedFor(rec, logLines = read('automation-log.json', [])) {
    const keys = new Set(rec.keys || []), out = (rec.acted || []).slice(), have = new Set(out.map((a) => a.key));
    for (const l of logLines) {
      if (l.result !== 'done' || !l.acted || !keys.has(l.key) || have.has(l.key)) continue;
      have.add(l.key); out.push({ rule: l.rule, key: l.key, ...(l.detail ? { detail: l.detail } : {}) });
    }
    return out;
  }
  function commonBlocker(task, source, at, acted) {
    if (tooOld(at)) return refuse(410, `Checked off more than ${REOPEN_DAYS} days ago, so it can no longer be reopened.`);
    if (isAuto(source)) return refuse(409, 'This was checked off automatically (its ticket or rule closed it), so Undo would only close it again.');
    if (NO_REOPEN_KINDS.includes(task.autoKind)) return refuse(400, 'Ticking a Deploy task started a deploy, so it can’t be undone.');
    const why = reopenHooks && reopenHooks.check ? reopenHooks.check(task, acted) : null;
    return why ? refuse(409, why) : null;
  }
  // -> null when this completed entry can be reopened now, else { status, error }. The completed list uses it for canUndo.
  function reopenBlocker(entry, tasks = store.readTasks(), logLines) {
    const snap = entry && entry.undo && entry.undo.snapshot;
    if (!snap) return refuse(409, 'This was checked off before Undo existed, so it can’t be reopened here.');
    if (tooOld(entry.completedAt)) return refuse(410, `Checked off more than ${REOPEN_DAYS} days ago, so it can no longer be reopened.`);
    if (tasks.some((t) => t.id === snap.id)) return refuse(409, 'That task is already on your list.');
    if (snap.autoKind && tasks.some((t) => sameAuto(t, snap))) return refuse(409, 'A newer copy of this automatic task is already on your list.');
    return commonBlocker(snap, entry.source, entry.completedAt, actedFor(entry.undo, logLines));
  }
  // The same for a whole list (the completed page): the task list and the automation log are read once.
  function reopenBlockers(entries, tasks = store.readTasks()) {
    const lg = read('automation-log.json', []);
    return entries.map((e) => reopenBlocker(e, tasks, lg));
  }
  // Queued jobs of an undone tick must not act later (a retried job is 'confirmed' and would run on a restored task).
  function cancelPending(keys) {
    const set = new Set(keys || []), q = read('automation-queue.json', []), gone = q.filter((j) => set.has(j.key));
    if (!gone.length) return [];
    write('automation-queue.json', q.filter((j) => !set.has(j.key)));
    for (const j of gone) log({ key: j.key, rule: j.rule, taskId: j.task && j.task.id, result: 'cancelled', why: 'its tick was undone' });
    return gone.map((j) => j.rule);
  }
  // Forget done keys so a new tick runs those rules again. Log lines are kept but no longer count as done.
  function clearDone(keys) {
    const set = new Set(keys);
    if (!set.size) return;
    const d = readDone();
    if ([...set].some((k) => k in d)) { for (const k of set) delete d[k]; write(DONE_FILE, d); }
    const lg = read('automation-log.json', []);
    if (lg.some((l) => l.result === 'done' && set.has(l.key))) write('automation-log.json', lg.map((l) => (l.result === 'done' && set.has(l.key) ? { ...l, result: 'undone' } : l)));
  }
  const noteFor = (r) => (r === 'then' ? 'Its follow-up task was already changed or done, so it stays.' : (rules.get(r) && rules.get(r).undoNote) || `${r}: what it did when the task was ticked stays done.`);
  // Shared tail of both paths. The hooks run first, so if one throws nothing at all has been written: queued retries
  // stay queued and done keys stay set (the tick stands as it was). Then pending jobs are cancelled and keys cleared.
  function undoEffects(task, rec, reversed) {
    const acted = actedFor(rec);
    const hooked = reopenHooks && reopenHooks.apply ? reopenHooks.apply(task, acted) || [] : [];
    const cancelled = cancelPending(rec.keys);
    for (const r of hooked) if (!reversed.includes(r)) reversed.push(r);
    const notReversed = [...new Set(acted.map((a) => a.rule).filter((r) => !reversed.includes(r)))];
    const keep = new Set(acted.filter((a) => notReversed.includes(a.rule)).map((a) => a.key));   // never run twice what still stands
    clearDone((rec.keys || []).filter((k) => !keep.has(k)));
    return { reversed, notReversed, notes: notReversed.map(noteFor), cancelled };
  }

  /*
   * reopenLocked({ taskId, entryId }) -> { status, body: { task, reversed, notReversed, notes, cancelled } } | { status, body: { error } }
   * One-time task: entryId, or the newest completed entry for taskId. Repeating task (still on the list): its newest tick.
   */
  function reopenLocked({ taskId, entryId } = {}) {
    const no = (r) => ({ status: r.status, body: { error: r.error } });
    const tasks = store.readTasks(), cur = tasks.find((t) => t.id === taskId);
    if (cur && !entryId) {
      if (cur.type !== 'recurring') return no(refuse(409, 'That task is already on your list.'));
      const list = read(UNDO_FILE, []), rec = list.filter((u) => u.taskId === cur.id).pop();
      if (!rec || !rec.next) return no(refuse(404, 'There is no tick of this task to undo.'));
      if (cur.lastCompleted !== rec.next.lastCompleted || cur.nextDue !== rec.next.nextDue) return no(refuse(409, 'This repeating task has changed since it was ticked, so it was left as it is.'));
      const blocked = commonBlocker(cur, rec.source, rec.at, actedFor(rec));
      if (blocked) return no(blocked);
      const fx = undoEffects(cur, rec, ['dates']);
      const restored = { ...cur };
      for (const f of ['lastCompleted', 'nextDue']) { if (rec.prev[f] == null) delete restored[f]; else restored[f] = rec.prev[f]; }
      // An edit made after the tick keeps its own time; otherwise the task is exactly as it was.
      if (cur.updatedAt !== rec.next.updatedAt) restored.updatedAt = now(); else if (rec.prev.updatedAt == null) delete restored.updatedAt; else restored.updatedAt = rec.prev.updatedAt;
      store.writeTasks(tasks.map((t) => (t.id === cur.id ? restored : t)));
      write(UNDO_FILE, read(UNDO_FILE, []).filter((u) => u.id !== rec.id));
      log({ key: `reopen:${cur.id}`, rule: 'reopen', taskId: cur.id, result: 'reopened', reversed: fx.reversed, notReversed: fx.notReversed });
      return { status: 200, body: { task: restored, ...fx } };
    }
    const completed = store.readCompleted();
    const entry = entryId ? completed.find((c) => c.id === entryId)
      : completed.filter((c) => c.taskId === taskId).sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)))[0];
    if (!entry || (taskId && entry.taskId !== taskId)) return no(refuse(404, 'Nothing to reopen for that task.'));
    const blocked = reopenBlocker(entry, tasks);
    if (blocked) return no(blocked);
    const snap = entry.undo.snapshot, reversed = [];
    let next = tasks.concat(snap);
    if (actedFor(entry.undo).some((a) => a.rule === 'then')) {
      // The follow-up this tick created, untouched since: it goes. An edited (or older, updated) one stays and is reported.
      const f = next.find((t) => t.autoKind === 'then' && t.autoKey === snap.id);
      if (f && f.createdAt === f.updatedAt && !(Date.parse(f.createdAt) < Date.parse(entry.completedAt))) { next = next.filter((t) => t !== f); reversed.push('then'); }
    }
    const fx = undoEffects(snap, entry.undo, reversed);
    store.writeTasks(next);   // the task first: a crash before the next write leaves it on the list AND in history, never lost
    store.writeCompleted(store.readCompleted().filter((c) => c.id !== entry.id));
    log({ key: `reopen:${snap.id}`, rule: 'reopen', taskId: snap.id, result: 'reopened', reversed: fx.reversed, notReversed: fx.notReversed });
    return { status: 200, body: { task: snap, ...fx } };
  }

  return { completeLocked, reopenLocked, reopenBlocker, reopenBlockers, resolveAuto, drain, status, enqueue, retryDead };
}

/*
 * One open task per autoKind (+ autoKey). Pure: returns a new tasks array.
 * Updates the open one in place (same id) or adds a new one; marks it so the Tasks tab shows "auto".
 */
function upsertAutoTask(tasks, autoKind, autoKey, fields, ctx = {}) {
  const nowIso = (ctx.now || new Date()).toISOString();
  const i = tasks.findIndex((t) => t.autoKind === autoKind && (autoKey == null ? t.autoKey == null : t.autoKey === autoKey));
  if (i !== -1) return tasks.map((t, j) => (j === i ? { ...t, ...fields, autoKind, ...(autoKey != null ? { autoKey } : {}), updatedAt: nowIso } : t));
  const id = `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return tasks.concat({ id, type: 'scheduled', ...fields, autoKind, ...(autoKey != null ? { autoKey } : {}), source: ctx.source || 'automation', createdAt: nowIso, updatedAt: nowIso });
}

function register(rule, def) {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(rule) || rule === 'then') throw new Error(`bad rule name: ${rule}`);
  if (!def || typeof def.onComplete !== 'function') throw new Error(`rule ${rule} needs onComplete(task, tasks, ctx)`);
  if (def.undoNote != null && typeof def.undoNote !== 'string') throw new Error(`rule ${rule}: undoNote must be a string`);
  rules.set(rule, def);
}

module.exports = { create, register, upsertAutoTask, rules, MAX_ATTEMPTS, MAX_DEPTH, BACKOFF_MS, REOPEN_DAYS, NO_REOPEN_KINDS };
