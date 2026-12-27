'use strict';

/**
 * project-dash.js — per-project status dashboards (2026-11-01; Alex: "a little dashboard ... that can be
 * dynamically updated by claude sessions or LLMs on the VPS"). First user: Income (tidystack Fiverr business).
 * Prototype and decisions: vault Projects/Income/Business Dashboard/prototype.html, Projects/Income/memory.md.
 *
 * Store: data/project-dash/<slug>.json — ONE JSON document per project:
 *   { version, main:{business,report,goal,month,launch,gigs,board,activity,orders,summary},
 *     claude:{active,task,detail,since,session}, queries:[{id,q,kind,context,createdAt,answer,answeredAt}],
 *     checklist:[{id,t,detail,order,done,doneAt}] }
 * A project has a dashboard only once its file exists (the CLI's `init` creates it).
 *
 * Who writes what: Claude sessions write everything through project-dash-cli.js (on the box, no login).
 * Alex's browser writes ONLY two things, through the routes below: a query's answer and a checklist tick.
 *
 * Concurrency: every write is read-modify-write under a per-project lock (atomic mkdir, stale after 10 s),
 * then a tmp-file + rename, so a reader never sees a half-written file and two writers never lose an edit.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;          // = PROJECT_SLUG_RE in server.js / forum.js
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_ANSWER = 4000, MAX_TEXT = 2000, MAX_ACTIVITY = 60;
const MAX_JSON_BYTES = 1024 * 1024, MAX_DETAIL = 4000, MAX_SHORT = 100, MAX_TAGS = 10;
const LOCK_STALE_MS = 10000, LOCK_WAIT_MS = 15000;
const MAIN_KEYS = ['business', 'report', 'goal', 'month', 'launch', 'gigs', 'board', 'activity', 'orders', 'summary'];

class DashError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const nowIso = () => new Date().toISOString();
const CLAUDE_STALE_MS = 6 * 60 * 60 * 1000;
const newId = (p) => p + crypto.randomBytes(4).toString('hex');
const empty = () => ({ version: 0, main: {}, claude: { active: false }, queries: [], checklist: [] });
const LANES = ['todo', 'blocked', 'doing', 'done'];

/* ---- Blocked lane (Alex, 2026-11-01) --------------------------------------------------------
 * A blocked board item may carry:
 *   until: ISO time       — released when the time passes (the page shows a countdown)
 *   after: [ids]          — released when every listed board task / checklist item is done or gone
 *   to:    'todo' | 'checklist'  — where it goes when released (default: Alex's items → checklist,
 *                                   Ada's → the board's To do)
 * With both until and after, BOTH must be met. With neither, it stays until moved by hand.
 * Release happens lazily on read (see read()), and is logged to activity. */
function openIds(s) {
  const b = s.main.board || {};
  return new Set([
    ...['todo', 'blocked', 'doing'].flatMap((k) => (b[k] || []).map((x) => x.id)),
    ...(s.checklist || []).filter((c) => !c.done).map((c) => c.id),
  ]);
}
function isDue(it, now, open) {
  const conds = [];
  if (it.until) conds.push(Date.parse(it.until) <= now);
  if (Array.isArray(it.after) && it.after.length) conds.push(it.after.every((d) => !open.has(d)));
  return conds.length > 0 && conds.every(Boolean);
}
function dueBlocked(s, now) {
  const b = (s.main && s.main.board) || {};
  const open = openIds(s);
  return (b.blocked || []).filter((it) => isDue(it, now, open));
}
function resolveBlocked(s, now) {
  const b = s.main.board = s.main.board || {};
  const released = [];
  // loop: releasing one item can satisfy another item's `after`
  for (let guard = 0; guard < 20; guard++) {
    const open = openIds(s);
    const due = (b.blocked || []).filter((it) => isDue(it, now, open));
    if (!due.length) break;
    b.blocked = b.blocked.filter((it) => !due.includes(it));
    for (const it of due) {
      const to = it.to || (it.who === 'alex' ? 'checklist' : 'todo');
      const tags = (it.tags || []).filter((t) => !/^blocked$|^until /i.test(t));
      if (to === 'checklist') {
        const order = (s.checklist || []).reduce((m, c) => Math.max(m, c.order || 0), 0) + 1;
        (s.checklist = s.checklist || []).push({ id: it.id.replace(/^t/, 'c'), t: it.t, detail: it.detail || 'Unblocked automatically.', order, done: false, doneAt: null });
      } else {
        const { until, after, to: _to, ...rest } = it;
        (b.todo = b.todo || []).push({ ...rest, tags });
      }
      released.push(it);
    }
  }
  if (released.length) {
    const a = Array.isArray(s.main.activity) ? s.main.activity : [];
    s.main.activity = [...released.map((it) => ({ at: new Date(now).toISOString(), src: 'Dashboard', msg: `Unblocked: ${it.t}` })), ...a].slice(0, MAX_ACTIVITY);
  }
  return released;
}

function createDash(root) {
  root = path.resolve(root);

  const fileOf = (slug) => {
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) throw new DashError(400, 'Invalid project slug.');
    return path.join(root, `${slug}.json`);
  };
  const exists = (slug) => fs.existsSync(fileOf(slug));

  // Startup: remove leftover tmp files (from a crash mid-write) older than an hour.
  try {
    for (const name of fs.readdirSync(root)) {
      if (!name.endsWith('.tmp')) continue;
      const p = path.join(root, name);
      try { if (Date.now() - fs.statSync(p).mtimeMs > 3600000) fs.unlinkSync(p); } catch { /* ignore */ }
    }
  } catch { /* root may not exist yet */ }

  /** Parse the project file; if it is damaged fall back to the .bak copy. */
  function parseFile(slug, f) {
    try { return { state: JSON.parse(fs.readFileSync(f, 'utf8')), recovered: false }; } catch (e) {
      try {
        const state = JSON.parse(fs.readFileSync(`${f}.bak`, 'utf8'));
        console.warn(`project-dash: ${slug}.json could not be parsed (${e.message}); using ${slug}.json.bak`);
        return { state, recovered: true };
      } catch {
        throw new DashError(500, `The dashboard file for project "${slug}" is damaged and has no usable backup.`);
      }
    }
  }

  function readRaw(slug) {
    const f = fileOf(slug);
    if (!fs.existsSync(f)) throw new DashError(404, 'This project has no dashboard yet.');
    return parseFile(slug, f).state;
  }

  /** Every read first releases blocked items that are due (timer passed or blockers done), so the
   *  browser, the CLI and every session all see the same unblocked state without a cron job. */
  function read(slug) {
    return markStale(readState(slug));
  }

  /** A "working" status older than CLAUDE_STALE_MS probably belongs to a session that died.
   *  The flag is only on the returned copy, never saved. */
  function markStale(s) {
    const c = s && s.claude;
    if (!c || !c.active) return s;
    const t = Date.parse(c.since);
    const stale = Number.isFinite(t) && Date.now() - t > CLAUDE_STALE_MS;
    return stale ? { ...s, claude: { ...c, stale: true } } : s;
  }

  function readState(slug) {
    const f = fileOf(slug);
    if (!fs.existsSync(f)) throw new DashError(404, 'This project has no dashboard yet.');
    const { state: s, recovered } = parseFile(slug, f);
    // _recovered is only on the returned copy; update() re-reads the file, so it is never saved
    if (!dueBlocked(s, Date.now()).length) return recovered ? { ...s, _recovered: true } : s;
    return update(slug, (st) => { resolveBlocked(st, Date.now()); });
  }

  function withLock(slug, fn) {
    fs.mkdirSync(root, { recursive: true });
    const lock = path.join(root, `.${slug}.lock`);
    const start = Date.now();
    for (;;) {
      try { fs.mkdirSync(lock); break; } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.rmdirSync(lock); continue; } } catch { continue; }
        if (Date.now() - start > LOCK_WAIT_MS) throw new DashError(503, 'Dashboard is busy, try again.');
        sleepMs(50);
      }
    }
    try { return fn(); } finally { try { fs.rmdirSync(lock); } catch { /* already gone */ } }
  }

  /** Read-modify-write. `mutate(state)` edits in place; return value is passed through. */
  function update(slug, mutate, { create = false } = {}) {
    return withLock(slug, () => {
      const f = fileOf(slug);
      let state;
      let recovered = false;
      if (fs.existsSync(f)) ({ state, recovered } = parseFile(slug, f));
      else if (create) state = empty();
      else throw new DashError(404, 'This project has no dashboard yet.');
      const out = mutate(state);
      state.version = (state.version || 0) + 1;
      state.savedAt = nowIso();
      const json = JSON.stringify(state, null, 2);
      if (Buffer.byteLength(json) > MAX_JSON_BYTES) throw new DashError(413, `The dashboard would be over ${MAX_JSON_BYTES} bytes.`);
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, json);
      // keep the last good file as .bak (never overwrite the good .bak with a damaged main file)
      if (!recovered && fs.existsSync(f)) fs.copyFileSync(f, `${f}.bak`);
      fs.renameSync(tmp, f);
      return out === undefined ? state : out;
    });
  }

  // ---- Alex's two writes (browser) ---------------------------------------------------------
  function answer(slug, id, value) {
    if (!ID_RE.test(String(id))) throw new DashError(400, 'Invalid question id.');
    return update(slug, (s) => {
      const q = s.queries.find((x) => x.id === id);
      if (!q) throw new DashError(404, 'That question is gone.');
      if (value === null) { q.answer = null; q.answeredAt = null; return q; }
      if (q.kind === 'yesno') {
        if (value !== 'yes' && value !== 'no') throw new DashError(400, 'Answer yes or no.');
      } else {
        value = String(value ?? '').trim();
        if (!value) throw new DashError(400, 'Type an answer first.');
        if (value.length > MAX_ANSWER) throw new DashError(400, `Answers are limited to ${MAX_ANSWER} characters.`);
      }
      q.answer = value; q.answeredAt = nowIso();
      return q;
    });
  }

  function tick(slug, id, done) {
    if (!ID_RE.test(String(id))) throw new DashError(400, 'Invalid item id.');
    if (typeof done !== 'boolean') throw new DashError(400, 'done must be true or false.');
    return update(slug, (s) => {
      const c = s.checklist.find((x) => x.id === id);
      if (!c) throw new DashError(404, 'That item is gone.');
      c.done = done; c.doneAt = done ? nowIso() : null;
      return c;
    });
  }

  // ---- Claude's writes (CLI) ---------------------------------------------------------------
  const stamp = (s, by) => { s.main.business = { ...(s.main.business || {}), updated: nowIso(), updatedBy: by || 'Claude' }; };
  const text = (v, name) => {
    const t = String(v ?? '').trim();
    if (!t) throw new DashError(400, `${name} is required.`);
    if (t.length > MAX_TEXT) throw new DashError(400, `${name} is over ${MAX_TEXT} characters.`);
    return t;
  };

  /** Optional free text: trimmed, '' when missing, rejected (400) when longer than max. */
  const optText = (v, max, name) => {
    const t = String(v ?? '').trim();
    if (t.length > max) throw new DashError(400, `${name} is over ${max} characters.`);
    return t;
  };
  const tagList = (tags) => {
    if (tags === undefined || tags === null) return [];
    if (!Array.isArray(tags)) throw new DashError(400, 'tags must be a list.');
    if (tags.length > MAX_TAGS) throw new DashError(400, `At most ${MAX_TAGS} tags.`);
    return tags.map((x) => optText(x, MAX_SHORT, 'tag')).filter(Boolean);
  };

  function blockFields({ until, after, to }) {
    const f = {};
    if (until) {
      const ms = Date.parse(until);
      if (Number.isNaN(ms)) throw new DashError(400, `Can't read the time "${until}". Use ISO, e.g. 2026-11-03T05:20:00Z.`);
      f.until = new Date(ms).toISOString();
    }
    if (after) {
      const ids = (Array.isArray(after) ? after : String(after).split(',')).map((x) => x.trim()).filter(Boolean);
      if (ids.some((x) => !ID_RE.test(x))) throw new DashError(400, 'after takes task or checklist ids.');
      if (ids.length) f.after = ids;
    }
    if (to) {
      if (to !== 'todo' && to !== 'checklist') throw new DashError(400, 'to is todo or checklist.');
      f.to = to;
    }
    return f;
  }

  const api = {
    init: (slug, by) => update(slug, (s) => { stamp(s, by); }, { create: true }),
    setMain(slug, key, value, by) {
      if (!MAIN_KEYS.includes(key)) throw new DashError(400, `Unknown section "${key}". One of: ${MAIN_KEYS.join(', ')}.`);
      return update(slug, (s) => { if (value === null) delete s.main[key]; else s.main[key] = value; stamp(s, by); });
    },
    mergeMain(slug, obj, by) {
      const bad = Object.keys(obj).filter((k) => !MAIN_KEYS.includes(k));
      if (bad.length) throw new DashError(400, `Unknown section(s): ${bad.join(', ')}.`);
      return update(slug, (s) => { Object.assign(s.main, obj); stamp(s, by); });
    },
    status(slug, { task, detail, session } = {}) {
      return update(slug, (s) => {
        s.claude = task ? { active: true, task: text(task, 'task'), detail: optText(detail, MAX_DETAIL, 'detail'), session: optText(session, MAX_SHORT, 'session'), since: nowIso() } : { active: false };
        return s.claude;
      });
    },
    log(slug, src, msg) {
      return update(slug, (s) => {
        const a = Array.isArray(s.main.activity) ? s.main.activity : [];
        const ev = { at: nowIso(), src: text(src, 'source'), msg: text(msg, 'message') };
        s.main.activity = [ev, ...a].slice(0, MAX_ACTIVITY);
        stamp(s, src);
        return ev;
      });
    },
    ask(slug, { q, kind, context }) {
      if (kind && kind !== 'yesno' && kind !== 'text') throw new DashError(400, 'kind is yesno or text.');
      return update(slug, (s) => {
        const item = { id: newId('q'), q: text(q, 'question'), kind: kind || 'text', context: optText(context, MAX_DETAIL, 'context'), createdAt: nowIso(), answer: null, answeredAt: null };
        s.queries.push(item);
        return item;
      });
    },
    removeQuery: (slug, id) => update(slug, (s) => {
      const i = s.queries.findIndex((x) => x.id === id);
      if (i < 0) throw new DashError(404, 'No such question.');
      return s.queries.splice(i, 1)[0];
    }),
    addTodo(slug, { t, detail }) {
      return update(slug, (s) => {
        const order = s.checklist.reduce((m, c) => Math.max(m, c.order || 0), 0) + 1;
        const item = { id: newId('c'), t: text(t, 'item'), detail: optText(detail, MAX_DETAIL, 'detail'), order, done: false, doneAt: null };
        s.checklist.push(item);
        return item;
      });
    },
    removeTodo: (slug, id) => update(slug, (s) => {
      const i = s.checklist.findIndex((x) => x.id === id);
      if (i < 0) throw new DashError(404, 'No such item.');
      return s.checklist.splice(i, 1)[0];
    }),
    clearDone: (slug) => update(slug, (s) => {
      const gone = s.checklist.filter((c) => c.done);
      s.checklist = s.checklist.filter((c) => !c.done);
      return gone;
    }),
    addTask(slug, { t, lane, who, tags, until, after, to }, by) {
      const L = lane || 'todo';
      if (!LANES.includes(L)) throw new DashError(400, `lane is ${LANES.join(', ')}.`);
      return update(slug, (s) => {
        const b = s.main.board = s.main.board || { todo: [], doing: [], done: [] };
        const item = { id: newId('t'), t: text(t, 'task'), who: who === 'alex' ? 'alex' : 'ada', tags: tagList(tags) };
        if (L === 'blocked') Object.assign(item, blockFields({ until, after, to }));
        (b[L] = b[L] || []).push(item);
        stamp(s, by);
        return item;
      });
    },
    /** Put an existing task into Blocked (optionally with a timer and/or blocker ids). */
    block(slug, id, { until, after, to } = {}, by) {
      return update(slug, (s) => {
        const b = s.main.board = s.main.board || { todo: [], doing: [], done: [] };
        for (const k of Object.keys(b)) {
          const i = (b[k] || []).findIndex((x) => x.id === id);
          if (i >= 0) {
            const [it] = b[k].splice(i, 1);
            delete it.until; delete it.after; delete it.to;
            Object.assign(it, blockFields({ until, after, to }));
            (b.blocked = b.blocked || []).push(it);
            stamp(s, by);
            return it;
          }
        }
        throw new DashError(404, 'No such task.');
      });
    },
    moveTask(slug, id, lane, by) {
      if (![...LANES, 'gone'].includes(lane)) throw new DashError(400, `lane is ${LANES.join(', ')} or gone.`);
      return update(slug, (s) => {
        const b = s.main.board = s.main.board || { todo: [], doing: [], done: [] };
        for (const k of Object.keys(b)) {
          const i = (b[k] || []).findIndex((x) => x.id === id);
          if (i >= 0) {
            const [it] = b[k].splice(i, 1);
            if (k === 'blocked' && lane !== 'blocked') { delete it.until; delete it.after; delete it.to; }
            if (lane !== 'gone') (b[lane] = b[lane] || []).push(it);
            stamp(s, by);
            return it;
          }
        }
        throw new DashError(404, 'No such task.');
      });
    },
  };

  /** Unanswered queries across all projects, oldest first. `total` is the full count; `items` is capped. */
  function pending(limit = 50) {
    const all = [];
    let names = [];
    try { names = fs.readdirSync(root); } catch { /* no root yet */ }
    for (const name of names) {
      const m = /^(.+)\.json$/.exec(name);
      if (!m || !SLUG_RE.test(m[1])) continue;
      let s;
      try { s = parseFile(m[1], path.join(root, name)).state; } catch { continue; }
      for (const q of (s && Array.isArray(s.queries) ? s.queries : [])) {
        if (!q || q.answer != null && q.answer !== '') continue;
        if (q.answeredAt) continue;
        all.push({ slug: m[1], id: q.id, question: String(q.q || '').slice(0, 300), createdAt: q.createdAt || null });
      }
    }
    const t = (x) => (x.createdAt ? Date.parse(x.createdAt) || 0 : 0);
    all.sort((a, b) => t(a) - t(b));
    const now = Date.now();
    const items = all.slice(0, Math.max(0, limit)).map((x) => ({ ...x, ageMs: x.createdAt ? Math.max(0, now - t(x)) : null }));
    return { total: all.length, items };
  }

  function mount(app, { isAdminReq }) {
    const adminOnly = (req, res, next) => (isAdminReq(req) ? next() : res.status(403).json({ error: 'Not available for your account.' }));
    const confirm = (req, res, next) => (req.get('X-Dash-Confirm') === '1' ? next() : res.status(400).json({ error: 'Missing X-Dash-Confirm header.' }));
    const guard = (fn) => (req, res) => {
      try { res.json(fn(req)); } catch (e) {
        const known = e instanceof DashError;
        res.status(known ? e.status : 500).json({ error: known ? e.message : 'The dashboard store could not be read.' });
      }
    };
    app.get('/api/projects/dash/pending', adminOnly, guard(() => pending(50)));
    app.get('/api/projects/:slug/dash', adminOnly, guard((req) => withToolCosts(read(req.params.slug), isAdminReq(req), () => {
      const subs = require('./subscriptions');
      return subs.computeBusinessMonthly(subs.readSubscriptions());
    })));
    app.post('/api/projects/:slug/dash/queries/:id/answer', adminOnly, confirm,
      guard((req) => answer(req.params.slug, req.params.id, req.body ? req.body.answer : undefined)));
    app.post('/api/projects/:slug/dash/checklist/:id', adminOnly, confirm,
      guard((req) => tick(req.params.slug, req.params.id, req.body ? req.body.done : undefined)));
  }

  return { read, exists, answer, tick, pending, mount, ...api };
}

// Adds toolCosts (business subscriptions per month) for admins only; omitted if unavailable.
function withToolCosts(data, isAdmin, getCost) {
  if (!isAdmin || !data || typeof data !== 'object') return data;
  try {
    const n = Number(getCost());
    if (Number.isFinite(n)) return { ...data, toolCosts: n };
  } catch (_) { /* leave it out */ }
  return data;
}

const DEFAULT_ROOT = process.env.PROJECT_DASH_DIR || path.join(__dirname, '../data/project-dash');
module.exports = { ...createDash(DEFAULT_ROOT), createDash, withToolCosts, DashError, SLUG_RE, MAIN_KEYS, DEFAULT_ROOT, resolveBlocked, dueBlocked };
