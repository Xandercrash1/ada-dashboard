/*
 * ticket-store.js — the ONE write path for dashboard tickets (data/feedback.json). Task automation phase 2
 * (Alex, 2026-11-24; docs/TASK-AUTOMATION.md § Tickets).
 *
 *   withLock(fn)                 cross-process lockfile (data/.feedback.lock), same design as todo-store's.
 *   mutate(fn)                   locked read-modify-write: fn(items) changes items in place or returns a new array.
 *   create(fields)               a new ticket, or, when fields.dedupeKey matches an existing one, that ticket again:
 *                                  open   -> updated (repeats + 1, lastSeenAt), never a second ticket
 *                                  closed -> reopened (status new, a dated note, its old task link cleared)
 *   update(id, patch)            status / processedBy / notes / needsAlex, with the same rules as before.
 *   answer(id, {text, choice})   Alex's answer to a ticket's optional question (+ up to 5 choices): saves ticket.answer and a
 *                                  dated "Alex answered" note, clears needsAlex, keeps the ticket open and routes its stage
 *                                  the same way the Home decision card does (answer-route.js).
 *   resolve(dedupeKey, opts)    the owner of a condition closes its open ticket when the condition clears.
 *   remove(id)
 *
 * Lock order, everywhere: the todo lock first, then this one, never the other way. Nothing here takes the todo lock.
 * Every writer goes through here: the HTTP routes, the agent tool, the bug crawler, the deploy auto-close, the
 * dead-letter hook, the task <-> ticket sync. Sessions edit tickets through the API, never the JSON file.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { route, stamp } = require('./answer-route');

const TYPES = ['bug', 'improvement', 'feature', 'chore', 'idea'];
const STATUSES = ['new', 'in-progress', 'done', 'wont-do'];
// Self-improvement loop (Projects/Auto Ticket Processing/Plan — Self-Improvement Loop.md): where a ticket is in the loop.
//   proposed -> approved | declined   (Alex, on the Home Proposals card)
//   building -> ready (a tested change waits for Alex's deploy tick) -> deploying -> deployed
//   failed (build failed; twice -> flagged to Alex)   pm (too big for the nightly builder: the VPS PM does it with Alex)
const STAGES = ['proposed', 'approved', 'declined', 'building', 'ready', 'deploying', 'deployed', 'failed', 'pm'];
const KINDS = ['approval', 'decision', 'hands'];
const URGENCIES = ['low', 'normal', 'high', 'critical'];   // the Feedback form values; anything else is not stored
const isClosed = (t) => t.status === 'done' || t.status === 'wont-do';
// Size caps, so one runaway post can't bloat feedback.json (every read and sync re-parses it).
const MAX_TITLE = 200, MAX_BODY = 5000, MAX_NOTES = 5000, MAX_SEEN_BODY = 200;   // a whole "[auto] Seen again" note line stays under 300 characters
const MARK = '…[truncated]';
const clip = (s, max) => (s.length > max ? s.slice(0, max - MARK.length) + MARK : s);          // keeps the start
const clipTail = (s, max) => (s.length > max ? MARK + s.slice(s.length - (max - MARK.length)) : s);   // keeps the newest end (notes grow at the end)

// An optional question for Alex with up to 5 choices; choices are kept only when there is a question.
const MAX_QUESTION = 200, MAX_CHOICES = 5, MAX_CHOICE = 80, MAX_ANSWER = 2000;
function questionFields(question, choices) {
  const q = typeof question === 'string' ? clip(question.trim(), MAX_QUESTION) : '';
  if (!q) return {};
  const list = Array.isArray(choices) ? choices.filter((c) => typeof c === 'string' && c.trim()).map((c) => clip(c.trim(), MAX_CHOICE)) : [];
  const uniq = [...new Set(list)].slice(0, MAX_CHOICES);
  return { question: q, ...(uniq.length ? { choices: uniq } : {}) };
}

const instances = new Map();   // one store (and one re-entrancy count) per data dir per process
function open(dataDir) {
  const key = path.resolve(dataDir);
  if (!instances.has(key)) instances.set(key, build(key));
  return instances.get(key);
}
function build(dataDir) {
  const FILE = path.join(dataDir, 'feedback.json');
  const LOCK = path.join(dataDir, '.feedback.lock');
  const STALE_MS = 30000, RETRY_MS = 15, MAX_WAIT_MS = 3000;   // same lock pattern as todo-store.js: owner token, rename-aside reclaim
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let held = 0;   // re-entrant within one process, so a helper called inside mutate() can't deadlock on itself
  let heldToken = null;
  const newToken = () => `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const readTok = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return null; } };
  // Move a stale lock aside (only one waiter's rename can succeed); if we moved a fresh lock someone else just took, put it back.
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
        if (Date.now() - start > MAX_WAIT_MS) throw new Error('Timed out waiting for the ticket store lock; another process may be stuck holding it.');
        sleep(RETRY_MS);
      }
    }
  }
  function release() {
    const token = heldToken; heldToken = null;
    if (token === null || readTok(LOCK) !== token) return;   // not ours any more: never delete someone else's lock
    try { fs.unlinkSync(LOCK); } catch (_) { /* already gone */ }
  }
  function withLock(fn) {
    if (held) { held++; try { return fn(); } finally { held--; } }
    acquire(); held = 1;
    try { return fn(); } finally { held = 0; release(); }
  }
  // Missing file = no tickets yet; a file that won't parse is corruption and is never overwritten.
  function read() {
    let raw;
    try { raw = fs.readFileSync(FILE, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    try { return JSON.parse(raw); } catch (e) { throw new Error(`Refusing to load "${FILE}": it is not valid JSON (${e.message}). Not overwriting it.`); }
  }
  function write(items) {
    const tmp = `${FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2)); fs.renameSync(tmp, FILE);
  }
  // Won't-do tickets the 30-day purge removed leave a small stub here (not in feedback.json, so no list or card shows it),
  // so the same dedupeKey is still "decided against" and create() doesn't raise it again as new (fb-1798097687883).
  const TOMB = path.join(dataDir, 'feedback-tombstones.json');
  function readTombs() { try { const v = JSON.parse(fs.readFileSync(TOMB, 'utf8')); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function writeTombs(list) { const tmp = `${TOMB}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(list, null, 2)); fs.renameSync(tmp, TOMB); }
  function addTombstones(purged) {   // call with the closed tickets just purged; only won't-do ones with a dedupeKey are kept
    const fresh = purged.filter((i) => i.status === 'wont-do' && i.dedupeKey)
      .map((i) => ({ id: i.id, dedupeKey: i.dedupeKey, status: i.status, ...(i.stage ? { stage: i.stage } : {}), processedAt: i.processedAt || null, purged: true }));
    if (!fresh.length) return 0;
    return withLock(() => { const list = readTombs().filter((t) => !fresh.some((f) => f.dedupeKey === t.dedupeKey)); writeTombs(list.concat(fresh)); return fresh.length; });
  }
  function mutate(fn) {
    return withLock(() => {
      const items = read();
      const before = JSON.stringify(items);
      const out = fn(items);
      const next = Array.isArray(out) ? out : items;
      if (JSON.stringify(next) !== before) write(next);
      return out;
    });
  }
  const clearLinks = (t) => { delete t.taskId; delete t.stagedAt; delete t.sessionId; delete t.stage; delete t.buildAttempts; delete t.laterUntil; };   // a fresh round in the loop too
  const note = (t, line) => { t.notes = clipTail(t.notes ? `${t.notes}\n${clip(String(line), MAX_NOTES)}` : clip(String(line), MAX_NOTES), MAX_NOTES); };
  // A repeat report can raise a ticket's urgency, never lower it.
  function raiseUrgency(t, urgency, now) {
    if (!URGENCIES.includes(urgency) || URGENCIES.indexOf(urgency) <= URGENCIES.indexOf(t.urgency)) return;
    note(t, `[auto] Urgency raised ${now}: ${t.urgency || 'none'} -> ${urgency}.`);
    t.urgency = urgency;
  }
  const newId =(items) => { let id = `fb-${Date.now()}`; while (items.some((i) => i.id === id)) id = `fb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`; return id; };

  function applyUpdate(item, patch, nowIso = new Date().toISOString()) {
    if (patch.processedBy !== undefined && typeof patch.processedBy !== 'string') return { error: 'processedBy must be a string.' };
    if (patch.status !== undefined) {
      if (!STATUSES.includes(patch.status)) return { error: `Invalid status "${patch.status}". Must be one of: ${STATUSES.join(', ')}` };
      // processedAt is set the first time status leaves 'new' and kept after that (contract §2). A reopened ticket
      // gets a fresh one, so the 24-hour archive and 30-day purge count from the latest close.
      if (item.status === 'new' && patch.status !== 'new' && !item.processedAt) item.processedAt = nowIso;
      if (isClosed(patch) && !isClosed(item)) item.processedAt = nowIso;
      if (!isClosed(patch) && isClosed(item)) clearLinks(item);   // reopened by hand: the old task, stage and session are history
      item.status = patch.status;
    }
    if (patch.stage !== undefined) {
      if (patch.stage !== null && !STAGES.includes(patch.stage)) return { error: `Invalid stage "${patch.stage}". Must be one of: ${STAGES.join(', ')}` };
      if (patch.stage === null) delete item.stage; else item.stage = patch.stage;
    }
    if (patch.device !== undefined) {   // the one device it needs; '' or null = the VPS or Alex's phone (2026-11-25)
      if (patch.device && !DEVICES.includes(patch.device)) return { error: `Invalid device "${patch.device}". Must be one of: ${DEVICES.join(', ')}` };
      if (patch.device) item.device = patch.device; else delete item.device;
    }
    if (patch.laterUntil !== undefined) { if (patch.laterUntil) item.laterUntil = String(patch.laterUntil); else delete item.laterUntil; }
    if (patch.buildAttempts !== undefined) item.buildAttempts = Math.max(0, Number(patch.buildAttempts) || 0);
    if (patch.processedBy !== undefined) item.processedBy = patch.processedBy.trim().slice(0, 100);
    if (patch.notes !== undefined) item.notes = typeof patch.notes === 'string' ? clipTail(patch.notes, MAX_NOTES) : patch.notes;
    if (patch.question !== undefined || patch.choices !== undefined) {
      const q = questionFields(patch.question !== undefined ? patch.question : item.question, patch.choices !== undefined ? patch.choices : item.choices);
      delete item.question; delete item.choices; delete item.questionBy; delete item.questionAt; Object.assign(item, q);   // set by hand: no longer a written-for-the-card question
    }
    if (patch.needsAlex !== undefined) {
      if (patch.needsAlex && !item.needsAlex) delete item.taskId;   // flagged again: a fresh task, not the old finished one
      item.needsAlex = !!patch.needsAlex;
    }
    item.updatedAt = nowIso;
    return { item };
  }

  function create(f) {
    if (!TYPES.includes(f.type)) return { error: `Invalid type "${f.type}". Must be one of: ${TYPES.join(', ')}` };
    const title = clip(String(f.title || '').trim(), MAX_TITLE);
    if (!title) return { error: 'title is required and must be non-empty.' };
    const key = f.dedupeKey ? String(f.dedupeKey).slice(0, 120) : null;
    return mutate((items) => {
      const now = new Date().toISOString();
      const same = key ? items.find((i) => i.dedupeKey === key) : null;
      if (same && !isClosed(same)) {
        same.repeats = (same.repeats || 1) + 1; same.lastSeenAt = now; same.updatedAt = now;
        if (f.body && f.body !== same.body) note(same, `[auto] Seen again ${now}: ${String(f.body).slice(0, MAX_SEEN_BODY)}`);
        if (f.needsAlex && !same.needsAlex) { delete same.taskId; same.needsAlex = true; }
        raiseUrgency(same, f.urgency, now);
        return { item: same, outcome: 'updated' };
      }
      if (same && same.status === 'wont-do') {   // Alex decided against it: counted and noted, never reopened
        same.repeats = (same.repeats || 1) + 1; same.lastSeenAt = now; same.updatedAt = now;
        note(same, `[auto] Seen again ${now} (left as wont-do)${f.body && f.body !== same.body ? ': ' + String(f.body).slice(0, MAX_SEEN_BODY) : ''}.`);
        return { item: same, outcome: 'updated' };
      }
      if (same) {
        note(same, `[auto] Came back ${now}; reopened (it was done)${f.body && f.body !== same.body ? ': ' + String(f.body).slice(0, MAX_SEEN_BODY) : ''}.`);
        same.status = 'new'; same.repeats = (same.repeats || 1) + 1; same.lastSeenAt = now; same.updatedAt = now;
        if (f.needsAlex !== undefined) same.needsAlex = !!f.needsAlex;
        clearLinks(same);
        raiseUrgency(same, f.urgency, now);
        if (STAGES.includes(f.stage)) same.stage = f.stage;   // a re-raised proposal goes back on the card   // the old task, stage and session belonged to the last round; the sync makes a new task if needed
        return { item: same, outcome: 'reopened' };
      }
      const tomb = key ? readTombs().find((t) => t.dedupeKey === key) : null;
      if (tomb) {   // purged won't-do: counted, never raised again
        tomb.repeats = (tomb.repeats || 1) + 1; tomb.lastSeenAt = now;
        writeTombs(readTombs().map((t) => (t.dedupeKey === key ? tomb : t)));
        return { item: { ...tomb }, outcome: 'updated' };
      }
      const item = { id: newId(items), type: f.type, title, body: typeof f.body === 'string' ? clip(f.body, MAX_BODY) : '', status: 'new',
        createdAt: now, updatedAt: now, processedAt: null, processedBy: f.processedBy || null, notes: f.notes ? clipTail(String(f.notes), MAX_NOTES) : null,
        ...(STAGES.includes(f.stage) ? { stage: f.stage } : {}), ...(KINDS.includes(f.kind) ? { kind: f.kind } : {}), ...(f.source ? { source: String(f.source).slice(0, 40) } : {}),
        ...(URGENCIES.includes(f.urgency) ? { urgency: f.urgency } : {}),...(key ? { dedupeKey: key } : {}), ...(f.needsAlex ? { needsAlex: true } : {}),
        ...(DEVICES.includes(f.device) ? { device: f.device } : {}), ...questionFields(f.question, f.choices) };
      items.unshift(item);
      return { item, outcome: 'created' };
    });
  }

  function update(id, patch) {
    return mutate((items) => {
      const item = items.find((i) => i.id === id);
      if (!item) return { error: `No feedback item with id ${id}`, notFound: true };
      return applyUpdate(item, patch);
    });
  }

  // Alex's answer to a ticket's question: saved on ticket.answer and as a dated "Alex answered" note. The ticket stays open
  // (never done) and is routed by the same rules as the Home decision card (answer-route.js), so a reply that isn't a plain
  // "build it" goes to the VPS PM and the nightly builder can't pick it up unchanged.
  function answer(id, { text, choice } = {}) {
    const t = typeof text === 'string' ? text.trim().replace(/\s*[\r\n]+\s*/g, ' / ').slice(0, MAX_ANSWER) : '';
    const c = choice === undefined || choice === null || choice === '' ? '' : String(choice);
    if (!t && !c) return { error: 'Type an answer or pick a choice first.' };
    return mutate((items) => {
      const item = items.find((i) => i.id === id);
      if (!item) return { error: `No feedback item with id ${id}`, notFound: true };
      if (isClosed(item)) return { error: 'This ticket is closed, so it can no longer be answered.' };
      if (c && !(item.choices || []).includes(c)) return { error: `"${c}" is not one of this ticket's choices.` };
      const now = new Date(), nowIso = now.toISOString();
      const said = c && t ? `${c}: ${t}` : c || t;
      const fromStage = item.stage || null;
      const to = route(item, said, fromStage, stamp(now));
      // The question goes into the notes first (as on the Home card), then the question fields are cleared so a later
      // new ask doesn't show this one. The choice was checked above, against the choices still on the ticket.
      const fq = typeof item.question === 'string' ? item.question.trim() : '';
      if (fq) note(item, `[card] ${stamp(now)}: Question shown${item.questionBy === 'auto' ? ' (written for the card)' : ''}: ${fq}`);
      note(item, `[alex] ${stamp(now)}: Alex answered: ${said}`);
      delete item.question; delete item.choices; delete item.questionBy; delete item.questionAt;
      applyUpdate(item, { needsAlex: false }, nowIso);
      if (to.stage) item.stage = to.stage; else delete item.stage;
      item.answer = { text: t, choice: c, at: nowIso };
      return { item };
    });
  }

  function resolve(dedupeKey, { note: why = 'the condition cleared', by = 'automation' } = {}) {
    return mutate((items) => {
      const item = items.find((i) => i.dedupeKey === dedupeKey && !isClosed(i));
      if (!item) return { item: null };
      note(item, `[auto] Closed ${new Date().toISOString()}: ${why}.`);
      applyUpdate(item, { status: 'done', processedBy: item.processedBy || by });
      return { item };
    });
  }

  function remove(id) {
    return mutate((items) => {
      const kept = items.filter((i) => i.id !== id);
      return kept.length === items.length ? { error: `No feedback item with id ${id}`, notFound: true } : kept;
    });
  }

  const exists = () => fs.existsSync(FILE);
  return { FILE, LOCK, exists, read, withLock, mutate, create, update, answer, resolve, remove, applyUpdate, isClosed, addTombstones };
}

const { DEVICES } = require('./item-devices');
module.exports = { open, DEVICES, TYPES, STATUSES, STAGES, KINDS, isClosed };
