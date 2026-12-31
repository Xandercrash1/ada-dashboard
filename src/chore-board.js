'use strict';
/*
 * chore-board.js — the shared chore board on Home (ticket fb-1798667828038; Plan — Shared Chore Board, Alex 2026-12-30).
 *
 * A chore is any open task tagged 'chore'. Each person (alex, pag) gets up to 5 picks a day from the chores they own
 * or that are shared with them by name, chosen once a day (at Eastern midnight, or on the first load of a new day):
 * overdue first, then due today, then High > Medium > Low, then oldest; undated chores fill what's left; chores dated
 * in the future are skipped. During the day the picks only shrink: a chore that is done, claimed by someone else or
 * no longer theirs drops off at once, and nothing is added.
 *
 * Claim: first come, first served. The chore's earlier owner + sharedWith are saved (prevAssign), then the claimer
 * owns it alone and their board collapses to it. Unclaim puts the earlier assignment back. Completing a claimed
 * repeating chore also puts it back (the claim lasts one turn); a one-off chore is gone once done. Completing a
 * claimed chore hides that person's board until the next day; completing an unclaimed one drops only that chore.
 * Completion itself always goes through task-automation's completeLocked (server.js), here or on the Tasks tab;
 * settle() notices it either way.
 *
 * State, data/chore-board.json:
 *   { date: 'YYYY-MM-DD', users: { alex: { picks: [ids], claimed: id|null, hiddenUntil: 'YYYY-MM-DD'|null } },
 *     prevAssign: { taskId: { owner, sharedWith, by, at, lastCompleted } } }   (users[x].dayPicks: that day's original picks)
 * Everything below is pure apart from create(), which reads and writes that file. Callers hold todoStore.withLock.
 */
const fs = require('fs');
const path = require('path');
const engine = require('./todo-engine');
const sharing = require('./sharing');

const TAG = 'chore';
const MAX_PICKS = 5;

const isChore = (t) => !!t && Array.isArray(t.tags) && t.tags.includes(TAG);
// Only the chores assigned to this person by name: not canSee, which lets an admin see everything.
function isFor(t, user) {
  const v = sharing.view(t);
  return v.owner === user || v.sharedWith.includes(user);
}
const dueOf = (t) => engine.taskDue(t);
const oldest = (t) => String(t.createdAt || t.added || '');
const nextDay = (ymd) => engine.addDays(ymd, 1);

// Open and not dated in the future; a repeating chore ticked today is done for today.
function openToday(t, today) {
  const due = dueOf(t);
  if (due && due > today) return false;
  if (t.type === 'recurring' && t.lastCompleted === today) return false;
  return true;
}

/** Up to n chore ids for `user`, ranked. `tasks` should be the rolled-forward view (todoEngine.rollForward). */
function pickFor(tasks, user, today, n = MAX_PICKS) {
  const rows = engine.withoutWaiting(tasks || []).filter(t => isChore(t) && isFor(t, user) && openToday(t, today)).map(t => {
    const due = dueOf(t);
    return { t, bucket: !due ? 2 : (due < today ? 0 : 1) };
  });
  rows.sort((a, b) => a.bucket - b.bucket
    || engine.priorityRank(a.t.priority) - engine.priorityRank(b.t.priority)
    || (oldest(a.t) < oldest(b.t) ? -1 : oldest(a.t) > oldest(b.t) ? 1 : 0));
  return rows.slice(0, n).map(r => r.t.id);
}

function emptyState(today) { return { date: today, users: {}, prevAssign: {} }; }
function normalize(raw, today) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    date: typeof s.date === 'string' ? s.date : today,
    users: s.users && typeof s.users === 'object' ? s.users : {},
    prevAssign: s.prevAssign && typeof s.prevAssign === 'object' ? s.prevAssign : {},
  };
}
const userOf = (state, user) => state.users[user] || (state.users[user] = { picks: null, claimed: null, hiddenUntil: null });

// Puts back who a chore was assigned to before the claim. Owner and sharedWith only, never tags: someone may have
// unticked Chore since, and restoring old tags would re-add it (review 2026-12-31).
function restore(t, pa) {
  t.owner = pa.owner;
  t.sharedWith = Array.isArray(pa.sharedWith) ? pa.sharedWith.slice() : [];
  t.updatedAt = new Date().toISOString();
}

/**
 * Every way a claim ends other than Unclaim, wherever it happened (the board or the Tasks tab), and tidies prevAssign:
 *   completed one-off (gone, in the completed log)  -> claim over, board hidden till tomorrow
 *   deleted                                         -> claim over (nothing to restore)
 *   completed repeating (lastCompleted moved)       -> earlier assignment back, board hidden till tomorrow
 *   Chore unticked, or dated into the future        -> earlier assignment back, board stays
 *   reassigned by someone on the Tasks tab          -> claim over, their assignment kept
 * Mutates `tasks` (the raw list) when it restores. `wasCompleted(id)` tells completed from deleted. Returns {tasksChanged}.
 */
function settle(state, tasks, today, wasCompleted = () => true) {
  let tasksChanged = false;
  let rolled = null;
  for (const [id, pa] of Object.entries(state.prevAssign)) {
    const t = tasks.find(x => x.id === id);
    const u = state.users[pa.by];
    const clear = (hide) => {
      delete state.prevAssign[id];
      if (u && u.claimed === id) { u.claimed = null; if (hide) u.hiddenUntil = nextDay(today); }
    };
    if (!t) { clear(wasCompleted(id)); continue; }
    if (sharing.ownerOf(t) !== pa.by) { clear(false); continue; }
    if (t.type === 'recurring' && (t.lastCompleted || null) !== (pa.lastCompleted || null)) {
      restore(t, pa); tasksChanged = true;   // the claim lasted one turn (Alex's decision 2)
      clear(true);
      continue;
    }
    if (!rolled) rolled = engine.rollForward(tasks, today).tasks;
    const r = rolled.find(x => x.id === id) || t;
    const due = dueOf(r);
    if (!isChore(t) || (due && due > today)) { restore(t, pa); tasksChanged = true; clear(false); }
  }
  return { tasksChanged };
}

/** A new day: fresh picks for everyone, but a claim still in force carries over. Returns true if it rolled. */
function rollDay(state, today) {
  if (state.date === today) return false;
  const users = {};
  for (const [name, u] of Object.entries(state.users)) {
    if (u && u.claimed && state.prevAssign[u.claimed] && state.prevAssign[u.claimed].by === name) users[name] = { picks: null, claimed: u.claimed, hiddenUntil: null };
  }
  state.date = today;
  state.users = users;
  return true;
}

/** Picks once per day per person. `rolled` is the rolled-forward task view. Returns true if it picked. */
function ensurePicks(state, rolled, user, today) {
  const u = userOf(state, user);
  if (Array.isArray(u.picks)) return false;
  u.picks = pickFor(rolled, user, today);
  if (u.claimed && !u.picks.includes(u.claimed)) u.picks.unshift(u.claimed);
  u.dayPicks = u.picks.slice();   // the day's original picks, so an Unclaim can give a chore back to the other person
  return true;
}

function stillValid(state, t, user, today) {
  if (!t || !isChore(t) || !isFor(t, user) || !openToday(t, today)) return false;
  const pa = state.prevAssign[t.id];
  return !(pa && pa.by !== user);
}

/** Drops picks that are no longer valid. Never adds. Returns true if anything changed. */
function prune(state, rolled, user, today) {
  const u = userOf(state, user);
  if (!Array.isArray(u.picks)) return false;
  const byId = new Map(rolled.map(t => [t.id, t]));
  const before = u.picks.length;
  u.picks = u.picks.filter(id => stillValid(state, byId.get(id), user, today));
  let changed = u.picks.length !== before;
  // A dropped claim is settle()'s job (it restores the earlier assignment); a claim with no prevAssign left is stale.
  if (u.claimed && !state.prevAssign[u.claimed]) { u.claimed = null; changed = true; }
  return changed;
}

/** All the day-keeping for one person, in order. Mutates state and maybe the raw tasks. */
function refresh(state, tasks, user, today, wasCompleted) {
  const { tasksChanged } = settle(state, tasks, today, wasCompleted);
  rollDay(state, today);
  const rolled = engine.rollForward(tasks, today).tasks;
  ensurePicks(state, rolled, user, today);
  prune(state, rolled, user, today);
  return { tasksChanged, rolled };
}

function row(t, today) {
  const due = dueOf(t);
  return { id: t.id, name: t.name, project: t.project || '', priority: t.priority || 'Low', due: due || null,
    late: !!due && due < today, repeating: t.type === 'recurring', frequency: t.frequency || null };
}

/** What the widget shows for `user`. Call after refresh(). */
function boardFor(state, rolled, user, today) {
  const u = userOf(state, user);
  const byId = new Map(rolled.map(t => [t.id, t]));
  const hidden = !!u.hiddenUntil && today < u.hiddenUntil;
  let rows = [];
  if (!hidden) rows = (u.claimed ? [u.claimed] : (u.picks || [])).map(id => byId.get(id)).filter(Boolean).map(t => row(t, today));
  return { date: today, hidden, hiddenUntil: hidden ? u.hiddenUntil : null, claimed: hidden ? null : (u.claimed || null), rows };
}

const err = (status, error) => ({ status, error });

/** Claim. Mutates the raw `tasks` and state. Returns {ok:true} or {status, error}. `nameOf` turns a username into a display name. */
function claim(state, tasks, user, id, today, nameOf = (x) => x) {
  const u = userOf(state, user);
  const t = tasks.find(x => x.id === id);
  if (!t || !isChore(t)) return err(404, 'That chore is gone.');
  const pa = state.prevAssign[id];
  if (pa && pa.by !== user) return err(409, `Already claimed by ${nameOf(pa.by)}.`);
  if (pa && pa.by === user) return u.claimed === id ? { ok: true } : err(409, 'You already have that chore.');
  if (!isFor(t, user)) {
    const owner = sharing.ownerOf(t);
    return owner !== user && sharing.listOf(t).length === 0 ? err(409, `Already claimed by ${nameOf(owner)}.`) : err(403, 'That chore isn’t yours.');
  }
  if (!(u.picks || []).includes(id)) return err(409, 'That chore isn’t on your board today.');
  if (u.claimed) return err(409, 'Finish or unclaim your current chore first.');
  if (u.hiddenUntil && today < u.hiddenUntil) return err(409, 'You’re done for today.');
  const v = sharing.view(t);
  state.prevAssign[id] = { owner: v.owner, sharedWith: v.sharedWith, by: user, at: today, lastCompleted: t.lastCompleted || null };
  t.owner = user;
  t.sharedWith = [];
  if (Array.isArray(t.tags)) t.tags = t.tags.filter(x => !sharing.isShareTag(x));   // old username tags would keep it shared
  delete t.shared; delete t.share;
  t.updatedAt = new Date().toISOString();
  u.claimed = id;
  return { ok: true };
}

/** Unclaim: back to the earlier assignment; the day's other picks come back. */
function unclaim(state, tasks, user, id) {
  const u = userOf(state, user);
  const pa = state.prevAssign[id];
  if (!pa || pa.by !== user || u.claimed !== id) return err(409, 'You haven’t claimed that chore.');
  const t = tasks.find(x => x.id === id);
  if (t) restore(t, pa);
  delete state.prevAssign[id];
  u.claimed = null;
  // Back on the other boards too, where it was one of that day's picks (picks keep their midnight order).
  for (const [name, o] of Object.entries(state.users)) {
    if (name === user || !o || !Array.isArray(o.picks) || !Array.isArray(o.dayPicks) || !o.dayPicks.includes(id) || o.picks.includes(id)) continue;
    o.picks = o.dayPicks.filter(x => x === id || o.picks.includes(x));
  }
  return { ok: true };
}

/** Whether `user` may complete chore `id` from the board right now (it's one of their rows). */
function canComplete(state, rolled, user, id, today) {
  const b = boardFor(state, rolled, user, today);
  return b.rows.some(r => r.id === id);
}

/** The new chore the Create chore button makes (validated by the caller through todo-validate). */
function newChoreInput({ name, dueDate }) {
  const raw = { name, project: 'Chores', priority: 'Medium' };
  if (dueDate) { raw.type = 'scheduled'; raw.dueDate = dueDate; } else raw.type = 'backlog';
  return raw;
}
// Default assignment for a new chore: both current chore-board users, Alex as owner and shared with Paige.
// Revisit this if more people join the chore board (Alex, 2026-12-30).
const NEW_CHORE_OWNER = 'alex';
const NEW_CHORE_SHARED = ['pag'];

/** Puts 'chore' into, or takes it out of, a tags list. */
function withChoreTag(tags, on) {
  const list = (Array.isArray(tags) ? tags : []).filter(x => x !== TAG);
  return on ? [...list, TAG] : list;
}

function create({ dataDir, store }) {
  const file = path.join(dataDir, 'chore-board.json');
  // A missing file is a fresh board. An unreadable one is kept aside (never overwritten) and the board starts fresh.
  function read(today) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return emptyState(today); throw e; }
    try { return normalize(JSON.parse(raw), today); } catch (e) {
      const aside = `${file}.bad-${Date.now()}`;
      try { fs.renameSync(file, aside); } catch (_) { /* already moved */ }
      console.error(`[chores] chore-board.json was unreadable; kept as ${path.basename(aside)} and started fresh`);
      return emptyState(today);
    }
  }
  function write(state) { store.atomicWriteJson(file, state); }
  return { file, read, write };
}


/** The chore board's role-wall entry (server.js authorizeRole): the exact /api/chores paths a 303 account may use. */
function wallAllows(method, p) {
  if (p === '/api/chores/board') return method === 'GET';
  if (p === '/api/chores') return method === 'POST';
  return method === 'POST' && /^\/api\/chores\/[^/]+\/(?:claim|unclaim|complete)$/.test(p);
}
const BOARD_ROLES = ['admin', '303'];

/**
 * The routes. deps: store (todo-store), automation (task-automation: completeLocked), validate (todo-validate),
 * view (server's taskView), ownerName(req), roleOf(req), nameOf(username), users() (who gets picks at midnight),
 * dataDir, clock. Every route runs inside store.withLock.
 */
function createApi({ store, automation, validate, view = (t) => t, ownerName, roleOf, nameOf = (x) => x, users = () => [], dataDir, clock = () => new Date() }) {
  const file = create({ dataDir, store });
  const todayNow = () => engine.todayString(clock());
  const wasCompleted = (id) => { try { return store.readCompleted().some(c => c.taskId === id); } catch (e) { return true; } };
  const who = (req, res) => {
    const user = ownerName(req);
    if (!user || !BOARD_ROLES.includes(roleOf(req))) { res.status(403).json({ error: 'Not available for your account.' }); return null; }
    return user;
  };
  // Reads the tasks and the board, brings them up to date for `user`, runs fn, saves whatever changed.
  function session(user, fn) {
    return store.withLock(() => {
      const today = todayNow();
      let tasks = store.readTasks();
      const state = file.read(today);
      let saved = JSON.stringify(state);
      const saveState = () => { const now = JSON.stringify(state); if (now !== saved) { file.write(state); saved = now; } };
      // Write order keeps a crash safe: a claim saves prevAssign BEFORE the task changes hands; a restore puts the
      // task back BEFORE prevAssign is dropped. Either half alone is tidied by settle() on the next load.
      let { tasksChanged, rolled } = refresh(state, tasks, user, today, wasCompleted);
      const ctx = { state, tasks, today, rolled, user, dirty: false, stateFirst: false };
      if (tasksChanged) store.writeTasks(tasks);
      saveState();
      const out = fn(ctx);
      if (ctx.dirty) { if (ctx.stateFirst) saveState(); store.writeTasks(ctx.tasks); }
      if (ctx.reread) {   // completeLocked wrote the tasks itself: look again, so a claimed chore settles now
        tasks = store.readTasks();
        ({ tasksChanged, rolled } = refresh(state, tasks, user, today, wasCompleted));
        if (tasksChanged) store.writeTasks(tasks);
      }
      saveState();
      return { out, board: boardFor(state, rolled, user, today) };
    });
  }
  const send = (res, r) => {
    if (r.out && r.out.error) return res.status(r.out.status || 400).json({ error: r.out.error, board: r.board });
    res.status((r.out && r.out.status) || 200).json({ ...(r.out && r.out.body ? r.out.body : {}), board: r.board });
  };
  const fail = (res, e) => res.status(500).json({ error: e.message });

  function mount(app) {
    app.get('/api/chores/board', (req, res) => {
      const user = who(req, res); if (!user) return;
      try { res.json(session(user, () => null).board); } catch (e) { fail(res, e); }
    });
    app.post('/api/chores', (req, res) => {
      const user = who(req, res); if (!user) return;
      const b = req.body || {};
      const { task, errors } = validate.normalizeTask(newChoreInput({ name: typeof b.name === 'string' ? b.name : '', dueDate: b.dueDate || null }), null);
      if (errors) return res.status(400).json({ error: errors.join('; '), errors });
      const nowIso = new Date().toISOString();
      const t = { id: engine.generateId(), ...task, tags: [TAG], owner: NEW_CHORE_OWNER, sharedWith: NEW_CHORE_SHARED.slice(), sourceFile: null, createdAt: nowIso, updatedAt: nowIso };
      try {
        // Not added to anyone's picks today: picks never grow during the day. It joins the board tomorrow.
        send(res, session(user, (ctx) => { ctx.tasks.push(t); ctx.dirty = true; return { status: 201, body: { task: view(t) } }; }));
      } catch (e) { fail(res, e); }
    });
    app.post('/api/chores/:id/claim', (req, res) => {
      const user = who(req, res); if (!user) return;
      try {
        send(res, session(user, (ctx) => {
          const r = claim(ctx.state, ctx.tasks, user, req.params.id, ctx.today, nameOf);
          if (r.ok) { ctx.dirty = true; ctx.stateFirst = true; ctx.rolled = engine.rollForward(ctx.tasks, ctx.today).tasks; }
          return r;
        }));
      } catch (e) { fail(res, e); }
    });
    app.post('/api/chores/:id/unclaim', (req, res) => {
      const user = who(req, res); if (!user) return;
      try {
        send(res, session(user, (ctx) => {
          const r = unclaim(ctx.state, ctx.tasks, user, req.params.id);
          if (r.ok) { ctx.dirty = true; ctx.reread = true; }
          return r;
        }));
      } catch (e) { fail(res, e); }
    });
    app.post('/api/chores/:id/complete', (req, res) => {
      const user = who(req, res); if (!user) return;
      try {
        send(res, session(user, (ctx) => {
          const id = req.params.id;
          const t = ctx.tasks.find(x => x.id === id);
          if (!t || !canComplete(ctx.state, ctx.rolled, user, id, ctx.today)) {
            const pa = ctx.state.prevAssign[id];
            return pa && pa.by !== user ? err(409, `Already claimed by ${nameOf(pa.by)}.`) : err(409, 'That chore isn’t on your board any more.');
          }
          if (t.autoKind === 'deploy') return err(403, 'Deploy tasks are ticked on the Tasks tab.');
          const r = automation.completeLocked(ctx.tasks, t);   // the one completion path: repeating chores roll forward as usual
          if (r.status !== 200) return err(r.status, (r.body && r.body.error) || 'Could not complete that chore.');
          ctx.reread = true;
          return { ok: true };
        }));
      } catch (e) { fail(res, e); }
    });
  }

  // Fresh picks at Eastern midnight for every chore-board user (the first load of a new day does the same if this missed).
  let timer = null;
  function rollAll() {
    try {
      store.withLock(() => {
        const today = todayNow();
        const tasks = store.readTasks();
        const state = file.read(today);
        const { tasksChanged } = settle(state, tasks, today, wasCompleted);
        if (tasksChanged) store.writeTasks(tasks);   // restores: the task first, then the state below
        rollDay(state, today);
        const rolled = engine.rollForward(tasks, today).tasks;
        for (const u of users()) { ensurePicks(state, rolled, u, today); prune(state, rolled, u, today); }
        file.write(state);
      });
    } catch (e) { console.error('[chores] midnight picks failed (first load of the day picks instead):', e.message); }
  }
  function startMidnightTimer() {
    const arm = () => { timer = setTimeout(() => { rollAll(); arm(); }, msToMidnight(clock())); if (timer.unref) timer.unref(); };
    arm();
    return () => clearTimeout(timer);
  }
  return { mount, rollAll, startMidnightTimer, file };
}

/** ms from `date` until the next Eastern midnight (plus a few seconds so todayString has turned). */
function msToMidnight(date) {
  const d = date || new Date();
  const today = engine.todayString(d);
  // Step forward in 5-minute jumps until the Eastern date turns, then narrow down to the minute. DST-safe.
  let t = d.getTime();
  while (engine.todayString(new Date(t)) === today) t += 5 * 60000;
  let lo = t - 5 * 60000;
  while (t - lo > 1000) { const mid = Math.floor((lo + t) / 2); if (engine.todayString(new Date(mid)) === today) lo = mid; else t = mid; }
  return t - d.getTime() + 5000;
}

module.exports = { TAG, MAX_PICKS, isChore, isFor, pickFor, emptyState, normalize, settle, rollDay, ensurePicks, prune, refresh,
  boardFor, claim, unclaim, canComplete, newChoreInput, withChoreTag, NEW_CHORE_OWNER, NEW_CHORE_SHARED, create, msToMidnight, wallAllows, BOARD_ROLES, createApi };
