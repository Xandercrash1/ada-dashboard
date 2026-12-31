'use strict';
/*
 * conditions.js — outside feeds as self-closing conditions (fb-1798084984645).
 *
 * A "condition" is one named outside source (303 Home's alerts feed, the weather feed, lights, device backups,
 * Home Assistant). Its owner reports each check ('ok' or 'failed: reason') to POST /api/conditions. The source gets
 * ONE ticket, key cond:<project>:<source>, and only once it has been down for 6 hours or failed more than a quarter
 * of the last day's checks (at least 4). Each new error wording is added to that ticket as a note, once. The ticket
 * closes itself when the source has recovered: 3 ok checks in a row, or ok for an hour (one ok between failures
 * is not a recovery). These tickets are never built (src/loop.js canBuild, nightly-loop.py buildable).
 *
 * Old-style reports still come through POST /api/feedback as '<project>: error: <feed> fetch failed: ... (fetch_x)'.
 * conditionKey() folds every wording of one feed into the same cond: key, and the reporter's own key is kept on
 * the ticket (condAliases) so the reporter's "this wording went quiet" resolve still closes it once every folded
 * wording has gone quiet.
 *
 * Times inside the store are epoch milliseconds. GET /api/conditions returns ISO strings.
 */
const fs = require('fs');
const path = require('path');

const DAY_MS = 24 * 3600 * 1000;
const MIN_CHECKS = 4;          // a share of failed checks only counts once there are at least this many
const MAX_REASON = 200;        // one check's reason
const MAX_NOTED = 20;          // distinct wordings added as notes per outage; after that, no more notes
const MAX_ALIASES = 50;
const DEFAULTS = { downHours: 6, failShare: 0.25, recoverChecks: 3, recoverMinutes: 60 };

// Accepts epoch ms, a Date or an ISO string; returns ms (NaN if it isn't a time).
const toMs = (t) => (t instanceof Date ? t.getTime() : typeof t === 'number' ? t : typeof t === 'string' && t.trim() ? Date.parse(t) : NaN);
const toIso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// The key part for a project or source name: lower case, runs of anything but letters, digits and _ become '-'.
// Shared by conditionKey() and report(), so '303 Home' + 'fetch_alerts' is the same key on both paths.
const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
const keyFor = (project, source) => `cond:${slug(project)}:${slug(source)}`;

// '<project>: error: <feed> fetch failed: <reason> (fetch_x)' -> 'cond:<project>:fetch_x'; anything else -> null.
function conditionKey(title) {
  const m = /^\s*([^:]+?)\s*:\s*error\s*:.*\bfetch failed\b.*\((fetch_[a-z0-9_]+)\)\s*$/i.exec(String(title || ''));
  if (!m || !slug(m[1])) return null;
  return keyFor(m[1], m[2]);
}

// Pure. entry = one source's saved state; ticketOpen = whether its ticket is open now.
// 'open' / 'note' = past the threshold (no ticket yet / ticket open), 'resolve' = recovered and a ticket is open,
// 'recovered' = recovered with no open ticket, 'none' = nothing to do.
function decide(entry, now, opts, ticketOpen) {
  const o = { ...DEFAULTS, ...(opts || {}) };
  if (!entry) return 'none';
  const t = toMs(now);
  if (entry.state === 'down') {
    const checks = (entry.checks || []).filter((c) => t - c.at <= DAY_MS);
    const longDown = Number.isFinite(entry.downSince) && t - entry.downSince >= o.downHours * 3600 * 1000;
    const failed = checks.filter((c) => !c.ok).length;
    const flaky = checks.length >= MIN_CHECKS && failed / checks.length > o.failShare;
    if (!longDown && !flaky) return 'none';
    return ticketOpen ? 'note' : 'open';
  }
  if (!isRecovered(entry, t, o)) return 'none';
  return ticketOpen ? 'resolve' : 'recovered';
}
function isRecovered(entry, t, o) {
  if (entry.state !== 'ok') return false;
  if ((entry.okStreak || 0) >= o.recoverChecks) return true;
  return Number.isFinite(entry.okSince) && t - entry.okSince >= o.recoverMinutes * 60000;
}

const stores = new Map();   // one store (and one re-entrancy count) per data dir per process
function open(dataDir) {
  const key = path.resolve(dataDir);
  if (!stores.has(key)) stores.set(key, build(key));
  return stores.get(key);
}
function build(dataDir) {
  const FILE = path.join(dataDir, 'conditions.json');
  const LOCK = path.join(dataDir, '.conditions.lock');
  const STALE_MS = 30000, RETRY_MS = 15, MAX_WAIT_MS = 3000;   // same lock design as ticket-store.js
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let held = 0;
  let heldToken = null;
  const newToken = () => `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const readTok = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return null; } };
  function reclaimStale(seen) {
    const aside = `${LOCK}.stale-${newToken()}`;
    try { fs.renameSync(LOCK, aside); } catch (_) { return; }
    if (readTok(aside) !== seen) { try { fs.linkSync(aside, LOCK); } catch (_) { /* a newer lock is in place */ } }
    try { fs.unlinkSync(aside); } catch (_) { /* already gone */ }
  }
  function acquire() {
    const start = Date.now();
    for (;;) {
      try {
        const token = newToken();
        const fd = fs.openSync(LOCK, 'wx');
        try { fs.writeSync(fd, token); } finally { fs.closeSync(fd); }
        heldToken = token; return;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        try {
          const seen = readTok(LOCK);
          if (seen !== null && Date.now() - fs.statSync(LOCK).mtimeMs > STALE_MS) { reclaimStale(seen); continue; }
        } catch (_) { /* gone; retry */ }
        if (Date.now() - start > MAX_WAIT_MS) throw new Error('Timed out waiting for the conditions lock; another process may be stuck holding it.');
        sleep(RETRY_MS);
      }
    }
  }
  function release() {
    const token = heldToken; heldToken = null;
    if (token === null || readTok(LOCK) !== token) return;
    try { fs.unlinkSync(LOCK); } catch (_) { /* already gone */ }
  }
  function withLock(fn) {
    if (held) { held++; try { return fn(); } finally { held--; } }
    acquire(); held = 1;
    try { return fn(); } finally { held = 0; release(); }
  }
  // Missing file = nothing tracked yet; a file that won't parse is corruption and is never overwritten.
  function read() {
    let raw;
    try { raw = fs.readFileSync(FILE, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
    let v;
    try { v = JSON.parse(raw); } catch (e) { throw new Error(`Refusing to load "${FILE}": it is not valid JSON (${e.message}). Not overwriting it.`); }
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  }
  function write(data) {
    const tmp = `${FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, FILE);
  }
  function mutate(fn) {
    return withLock(() => { const data = read(); const out = fn(data); write(data); return out; });
  }
  const copy = (e) => JSON.parse(JSON.stringify(e));

  // Log one check. Returns a copy of the source's new state.
  function record(project, source, ok, reason, now) {
    const t = toMs(now === undefined ? Date.now() : now);
    if (!Number.isFinite(t)) throw new Error('record: bad time');
    const k = keyFor(project, source);
    return mutate((data) => {
      const e = data[k] || { key: k, project, source, state: 'ok', lastOkAt: null, downSince: null, okSince: null, okStreak: 0, lastReason: null, lastCheckAt: null, noted: [], checks: [] };
      e.project = project; e.source = source;   // the latest spelling is the one shown
      const why = ok ? null : (String(reason || '').trim().slice(0, MAX_REASON) || 'no reason given');
      e.checks = (e.checks || []).filter((c) => Number.isFinite(c.at) && t - c.at <= DAY_MS);
      e.checks.push({ at: t, ok: !!ok, reason: why });
      e.lastCheckAt = t;
      if (ok) {
        if (e.state !== 'ok' || !Number.isFinite(e.okSince)) e.okSince = t;
        e.state = 'ok'; e.lastOkAt = t; e.downSince = null; e.okStreak = (e.okStreak || 0) + 1;
      } else {
        if (e.state !== 'down' || !Number.isFinite(e.downSince)) e.downSince = t;
        e.state = 'down'; e.lastReason = why; e.okSince = null; e.okStreak = 0;
      }
      data[k] = e;
      return copy(e);
    });
  }
  // The wordings already added to the ticket during this outage (so each is noted once).
  function setNoted(key, noted) {
    return mutate((data) => { const e = data[key]; if (e) e.noted = noted.slice(0, MAX_NOTED); return !!e; });
  }
  return { FILE, LOCK, read, record, setNoted, withLock };
}

const shortStr = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 60;
// Checks a report's fields; returns an error message, or null when it's fine.
function invalid(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Send a JSON object: { project, source, ok, reason }.';
  const { project, source, ok, reason } = input;
  if (!shortStr(project) || !shortStr(source)) return 'project and source must be non-empty strings of at most 60 characters.';
  if (!slug(project) || !slug(source)) return 'project and source need letters or digits.';
  if (typeof ok !== 'boolean') return 'ok must be true or false.';
  if (reason !== undefined && reason !== null && typeof reason !== 'string') return 'reason must be a string.';
  if (typeof reason === 'string' && reason.length > 2000) return 'reason must be at most 2000 characters.';
  return null;
}

const openTicket = (ticketStore, key) => ticketStore.read().find((i) => i.dedupeKey === key && !ticketStore.isClosed(i)) || null;
const findTicket = (ticketStore, key) => ticketStore.read().find((i) => i.dedupeKey === key) || null;

// One report from a feed's owner: record the check, then open / add a note to / close the source's single ticket.
// Returns { error } for malformed input, else { action, key, state, ticketId }. The whole report runs under the
// conditions lock, so two reports for one source can't both open a ticket.
function report(condStore, ticketStore, input, now, opts) {
  const bad = invalid(input);
  if (bad) return { error: bad };
  const { project, source, ok, reason } = input;
  const t = toMs(now === undefined ? Date.now() : now);
  if (!Number.isFinite(t)) return { error: 'bad time' };
  const key = keyFor(project, source);
  return condStore.withLock(() => {
    const entry = condStore.record(project.trim(), source.trim(), ok, reason, t);
    const ticket = openTicket(ticketStore, key);
    let action = decide(entry, t, opts, !!ticket);
    let ticketId = ticket ? ticket.id : null;
    if (action === 'open' || action === 'note') {
      const noted = entry.noted || [];
      const wording = entry.lastReason;
      const known = findTicket(ticketStore, key);
      if (noted.includes(wording) || noted.length >= MAX_NOTED || (action === 'open' && known && known.status === 'wont-do' && noted.length)) {
        action = 'none';   // this wording is already on the ticket (or Alex said won't do and was told once): nothing to write
      } else {
        const r = ticketStore.create({ type: 'bug', title: `${project.trim()}: ${source.trim()} is down`, body: wording, dedupeKey: key, source: 'conditions' });
        if (r.error) return { error: r.error };
        ticketId = r.item && r.item.id || ticketId;
        if (r.outcome === 'created' || r.outcome === 'reopened') clearAliases(ticketStore, key);
        condStore.setNoted(key, noted.concat(wording));
      }
    } else if (action === 'resolve' || action === 'recovered') {
      if (action === 'resolve') {
        ticketStore.resolve(key, { note: `${source.trim()} recovered`, by: 'conditions' });
        clearAliases(ticketStore, key);
      }
      if ((entry.noted || []).length) condStore.setNoted(key, []);   // the outage is over; the next one notes afresh
      if (action === 'recovered') action = 'none';   // no ticket was touched
    }
    return { action, key, state: entry.state, ticketId };
  });
}

// --- Old-style reports through POST /api/feedback ---------------------------------------------------------------

function clearAliases(ticketStore, key) {
  ticketStore.mutate((items) => { const it = items.find((i) => i.dedupeKey === key); if (it && it.condAliases) delete it.condAliases; });
}
// After tickets.create() folded a report into condKey: remember the reporter's own key on the ticket.
// A created or reopened ticket starts a fresh list (keys from an earlier round were already resolved or dropped).
function rememberAlias(ticketStore, condKey, aliasKey, outcome) {
  if (!aliasKey || aliasKey === condKey) return;
  const alias = String(aliasKey).slice(0, 120);
  ticketStore.mutate((items) => {
    const it = items.find((i) => i.dedupeKey === condKey);
    if (!it) return;
    const list = outcome === 'created' || outcome === 'reopened' || !Array.isArray(it.condAliases) ? [] : it.condAliases;
    if (!list.includes(alias)) list.push(alias);
    it.condAliases = list.slice(-MAX_ALIASES);
  });
}
// The reporter says one of its keys went quiet. If that key was folded into an open cond: ticket, drop it there;
// when no folded key is left, the ticket closes. Returns { item } (the closed ticket) or { item: null }.
function resolveAlias(ticketStore, aliasKey, note) {
  const alias = String(aliasKey);
  return ticketStore.withLock(() => {
    let condKey = null, left = -1;
    ticketStore.mutate((items) => {
      const it = items.find((i) => !ticketStore.isClosed(i) && String(i.dedupeKey || '').startsWith('cond:') && Array.isArray(i.condAliases) && i.condAliases.includes(alias));
      if (!it) return;
      it.condAliases = it.condAliases.filter((a) => a !== alias);
      condKey = it.dedupeKey; left = it.condAliases.length;
    });
    if (!condKey || left > 0) return { item: null, folded: !!condKey };
    const r = ticketStore.resolve(condKey, { note: note || 'every folded error wording went quiet' });
    clearAliases(ticketStore, condKey);
    return { item: r.item, folded: true };
  });
}

// --- Routes ------------------------------------------------------------------------------------------------------

// What GET /api/conditions sends: no check history, times as ISO strings.
function publicView(e) {
  return { key: e.key || keyFor(e.project, e.source), project: e.project, source: e.source, state: e.state,
    lastOkAt: toIso(e.lastOkAt), downSince: toIso(e.downSince), lastCheckAt: toIso(e.lastCheckAt), lastReason: e.lastReason || null };
}

function routes({ conds, tickets, isAdminReq, clock = () => Date.now(), sync = () => {} }) {
  function mount(app) {
    app.post('/api/conditions', (req, res) => {
      if (!isAdminReq(req)) return res.status(403).json({ error: 'Admins only.' });
      let r;
      try { r = report(conds, tickets, req.body, toMs(clock())); }
      catch (e) { return res.status(500).json({ error: e.message }); }
      if (r.error) return res.status(400).json({ error: r.error });
      if (r.action !== 'none') sync();
      res.json(r);
    });
    app.get('/api/conditions', (req, res) => {
      if (!isAdminReq(req)) return res.status(403).json({ error: 'Admins only.' });
      try { res.json(Object.values(conds.read()).map(publicView)); }
      catch (e) { res.status(500).json({ error: e.message }); }
    });
  }
  return { mount };
}

module.exports = { conditionKey, keyFor, slug, decide, open, report, invalid, rememberAlias, resolveAlias, publicView, routes, toMs, DEFAULTS };
