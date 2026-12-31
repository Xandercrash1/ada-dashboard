'use strict';

/**
 * subscriptions.js — "switch X to the subscription card" automation.
 *
 * When a scheduled/backlog task linked to a subscription row
 * (row.switchTaskId === task.id) is completed, the row is marked onCard and a
 * single open task "Set the subscription card's autopay to $T" is created (or
 * updated in place) telling Alex what to set the card's autopay to.
 * Completing a yearly row's renewal reminder (row.renewTaskId) moves renewsOn on a year and creates the next one.
 *
 * Shared by src/server.js and src/todo-cli.js so a completion from either
 * path fires the hook. processCompletion() is pure (tests use it directly);
 * onTaskCompleted() is the store-backed wrapper and must be called INSIDE
 * todoStore.withLock (the lock is not reentrant) with the tasks array that
 * the caller is about to write.
 */

const fs = require('fs');
const path = require('path');
const todoStore = require('./todo-store');
const todoEngine = require('./todo-engine');
const todoValidate = require('./todo-validate');

const SUBS_FILE = path.join(todoStore.DATA_DIR, 'subscriptions.json');
const AUTO_KIND = 'subcard-autopay';
const BUFFER = 10;
const MIN_PAYMENT = 30;

const money = n => Number(n).toFixed(2);

function readSubscriptions() { return todoStore.readJsonStoreOrThrow(SUBS_FILE); }
function writeSubscriptions(rows) { todoStore.atomicWriteJson(SUBS_FILE, rows); }

// Monthly subs on the card only; yearly are covered by the buffer on purpose.
function computeTotal(subs) {
  const items = subs.filter(s => s.status !== 'cancelled' && !s.toFind && s.onCard && s.cycle === 'monthly' && s.price != null && Number.isFinite(Number(s.price)));
  const total = items.reduce((sum, s) => sum + Number(s.price), 0) + BUFFER + MIN_PAYMENT;
  return { items, total: Math.round(total * 100) / 100 };
}

function buildNotes(items, total, sourceLine) {
  const lines = items.map(s => `${s.name}: $${money(s.price)}`);
  lines.push(`+ $${money(BUFFER)} buffer`);
  lines.push(`+ $${money(MIN_PAYMENT)} minimum payment`);
  lines.push(`= $${money(total)}`);
  lines.push('');
  lines.push(sourceLine);
  return lines.join('\n');
}

/**
 * processCompletion(subs, tasks, completedTask, now, today)
 *   -> { subs, tasks, changed, autopayTask }
 * Mutates nothing it was given; returns fresh arrays.
 */
function processCompletion(subs, tasks, completedTask, now, today, completed = []) {
  const renewed = completedTask.type === 'recurring' ? null : processRenewal(subs, tasks, completedTask.id, now.toISOString(), today, completed);
  if (renewed) return renewed;
  const idx = subs.findIndex(s => s.switchTaskId && s.switchTaskId === completedTask.id);
  if (idx === -1 || completedTask.type === 'recurring') return { subs, tasks, changed: false, autopayTask: null };
  // A cancelled row never goes on the card, even if a stray switch task of it gets ticked.
  if (subs[idx].status === 'cancelled') return { subs, tasks, changed: false, autopayTask: null };
  // Already on the card (e.g. a task-automation retry after the autopay task was done): nothing to do. Mac PM OK, 2026-11-24.
  if (subs[idx].onCard) return { subs, tasks, changed: false, autopayTask: null };
  // A row with no price can't be counted in the autopay figure, so it stays off the card until it has one.
  if (subs[idx].price == null) return { subs, tasks, changed: false, autopayTask: null };
  return applyOnCard(subs, tasks, idx, now, today, `Generated when '${completedTask.name}' was checked off.`, completed);
}

/** Same day next year; Feb 29 becomes Feb 28. */
const nextYear = day => `${Number(day.slice(0, 4)) + 1}-${day.slice(5) === '02-29' ? '02-28' : day.slice(5)}`;

/**
 * A ticked-off renewal reminder: a live yearly row moves renewsOn on a year and gets next year's reminder.
 * -> the processCompletion result, or null when this completion is no row's renewal. A retry no longer matches
 * renewTaskId, so it never advances twice; if the first run saved the row but not the new task, it puts that task back.
 */
function processRenewal(subs, tasks, doneId, nowIso, today, completed) {
  const live = s => s.status !== 'cancelled' && !s.toFind && s.cycle === 'yearly' && validDay(s.renewsOn);
  const idx = subs.findIndex(s => live(s) && (s.renewTaskId === doneId || s.renewedFrom === doneId));
  if (idx === -1) return null;
  const old = subs[idx];
  if (old.renewTaskId === doneId) {
    const { renewTaskId: _done, ...rest } = old;
    const r = syncRenew({ ...rest, renewsOn: nextYear(old.renewsOn), lastRenewsOn: old.renewsOn, renewedFrom: doneId }, tasks, today, nowIso, true);
    return { subs: subs.map((s, i) => (i === idx ? r.row : s)), tasks: r.tasks, changed: true, autopayTask: null };
  }
  const id = old.renewTaskId;
  if (!id || tasks.some(t => t.id === id) || completed.some(c => c.taskId === id)) return null;
  const lost = { ...newScheduledTask(renewTaskName(old.name), renewDue(old.renewsOn, today), nowIso), id };
  return { subs, tasks: tasks.concat(lost), changed: true, autopayTask: null };
}

/**
 * upsertAutopay(subs, tasks, nowIso, today, sourceLine) -> { tasks, autopayTask }
 * The one place the autopay figure and task are computed: finds the single autoKind task and
 * updates it in place, or creates it. Used by applyOnCard and by the edit route.
 */
function upsertAutopay(subs, tasks, nowIso, today, sourceLine, completed = []) {
  const { items, total } = computeTotal(subs);
  const name = `Set the subscription card's autopay to $${money(total)}`;
  const notes = buildNotes(items, total, sourceLine);

  const newTasks = tasks.slice();
  const openIdx = newTasks.findIndex(t => t.autoKind === AUTO_KIND);
  let autopayTask;
  if (openIdx !== -1) {
    // Same figure: leave the open task exactly as it is (no new due date, no new notes).
    if (newTasks[openIdx].name === name) return { tasks: newTasks, autopayTask: newTasks[openIdx] };
    autopayTask = { ...newTasks[openIdx], name, notes, dueDate: today, updatedAt: nowIso };
    newTasks[openIdx] = autopayTask;
  } else {
    // No open one: if the one Alex already completed says the same figure, there is nothing to set again.
    const last = completed.find(c => c.autoKind === AUTO_KIND);
    if (last && last.name === name) return { tasks: newTasks, autopayTask: null };
    autopayTask = {
      id: todoEngine.generateId(),
      type: 'scheduled',
      name,
      project: 'Chores',
      priority: 'Low',
      notes,
      tags: [],
      frequency: null,
      skippable: null,
      nextDue: null,
      dueTime: null,
      endDate: null,
      dueDate: today,
      added: null,
      owner: 'alex',
      sharedWith: [],
      sourceFile: null,
      autoKind: AUTO_KIND,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    newTasks.push(autopayTask);
  }
  return { tasks: newTasks, autopayTask };
}

/**
 * applyOnCard(subs, tasks, idx, now, today, sourceLine) -> { subs, tasks, changed:true, autopayTask }
 * Marks subs[idx] onCard and creates (or updates in place) the single autopay task.
 * Shared by processCompletion (task checked off) and the Subscriptions page's on-card route.
 */
function applyOnCard(subs, tasks, idx, now, today, sourceLine, completed = []) {
  const nowIso = now.toISOString();
  const newSubs = subs.map((s, i) => (i === idx ? { ...s, onCard: true, onCardAt: nowIso } : s));
  const { tasks: newTasks, autopayTask } = upsertAutopay(newSubs, tasks, nowIso, today, sourceLine, completed);
  return { subs: newSubs, tasks: newTasks, changed: true, autopayTask };
}

/**
 * Store-backed hook. Call inside todoStore.withLock, after the completed task
 * has been removed from `tasks` and BEFORE the caller writes tasks. Returns the
 * tasks array to write (same array if nothing linked).
 */
function onTaskCompleted(completedTask, tasks) {
  const subs = readSubscriptions();
  if (!Array.isArray(subs) || !subs.length) return tasks;
  const r = processCompletion(subs, tasks, completedTask, new Date(), todoEngine.todayString(), todoStore.readCompleted());
  if (!r.changed) return tasks;
  writeSubscriptions(r.subs);
  return r.tasks;
}

// ---------------------------------------------------------------------------
// Subscriptions page (admin only): totals, add-a-subscription, routes.
// ---------------------------------------------------------------------------

// Small settings object. cardArrival = the day the subscription card shows up.
const SETTINGS = { cardArrival: '2026-12-09', cap: 300 };   // the defaults; read the live values through getSettings()
const SETTINGS_FILE = path.join(todoStore.DATA_DIR, 'subscriptions-settings.json');
const validDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T12:00:00Z')) && new Date(v + 'T12:00:00Z').toISOString().slice(0, 10) === v;

/** getSettings() -> defaults with any valid saved overrides on top. Never throws; a missing or bad file means the defaults. */
function getSettings() {
  let saved = {};
  try { const v = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); if (v && typeof v === 'object' && !Array.isArray(v)) saved = v; } catch (e) { /* defaults */ }
  const out = { ...SETTINGS };
  if (validDay(saved.cardArrival)) out.cardArrival = saved.cardArrival;
  if (typeof saved.cap === 'number' && Number.isFinite(saved.cap) && saved.cap >= 1 && saved.cap <= 10000) out.cap = saved.cap;
  return out;
}

/** validateSettings(body) -> { value:{cardArrival?,cap?} } | { errors:[...] } */
function validateSettings(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const errors = [], value = {};
  if (b.cardArrival !== undefined) { if (validDay(b.cardArrival)) value.cardArrival = b.cardArrival; else errors.push('cardArrival must be a real date, YYYY-MM-DD'); }
  if (b.cap !== undefined) {
    const n = typeof b.cap === 'number' ? b.cap : (typeof b.cap === 'string' && b.cap.trim() !== '' ? Number(b.cap) : NaN);
    if (!Number.isFinite(n) || n < 1 || n > 10000) errors.push('cap must be a number from 1 to 10000'); else value.cap = r2(n);
  }
  if (!errors.length && !Object.keys(value).length) errors.push('nothing to change');
  return errors.length ? { errors } : { value };
}

/**
 * planArrivalMove(subs, tasks, newArrival, today) -> { tasks, moved }. Pure.
 * Every OPEN switch task linked from a row moves to switchDueDate(the day the task was made, newArrival):
 * due on arrival, or the day after it was made if later. Done, cancelled and unlinked tasks are left alone.
 */
function planArrivalMove(subs, tasks, newArrival, today, nowIso, oldArrival = getSettings().cardArrival) {
  const linked = new Set(subs.filter(s => s.status !== 'cancelled' && !s.toFind && s.switchTaskId).map(s => s.switchTaskId));
  let moved = 0;
  const out = tasks.map(t => {
    if (!linked.has(t.id) || t.type === 'recurring') return t;
    const made = t.createdAt && !Number.isNaN(Date.parse(t.createdAt)) ? todoEngine.todayString(new Date(t.createdAt)) : today;
    // Only a task still on the date the old arrival gave it moves; a hand-set date stays.
    if (t.dueDate !== switchDueDate(made, oldArrival)) return t;
    let due = switchDueDate(made, newArrival);
    if (due < today) due = today;   // never into the past
    if (t.dueDate === due) return t;
    moved++;
    return { ...t, dueDate: due, updatedAt: nowIso };
  });
  return { tasks: out, moved };
}

/** Store-backed settings change. One todo-store lock. -> { status, body } */
function saveSettings(value) {
  return todoStore.withLock(() => {
    const old = getSettings();
    const next = { ...old, ...value };
    let moved = 0;
    if (value.cardArrival !== undefined && value.cardArrival !== old.cardArrival) {
      const r = planArrivalMove(readSubscriptions(), todoStore.readTasks(), next.cardArrival, todoEngine.todayString(), new Date().toISOString(), old.cardArrival);
      if (r.moved) todoStore.writeTasks(r.tasks);   // tasks first: if this throws, the date has not changed
      moved = r.moved;
    }
    todoStore.atomicWriteJson(SETTINGS_FILE, next);
    return { status: 200, body: { settings: next, totals: computeTotals(readSubscriptions(), next), movedTasks: moved } };
  });
}

const r2 = n => Math.round(n * 100) / 100;
const hasPrice = s => s.price != null && Number.isFinite(Number(s.price));
const NOTE = 'Subscription consolidation: dashboard → Subscriptions page.';

// Monthly cost of live business-tagged subscriptions (yearly prices count as price/12).
function computeBusinessMonthly(subs) {
  return r2(subs.filter(s => s.business === true && s.status !== 'cancelled' && !s.toFind && hasPrice(s))
    .reduce((a, s) => a + (s.cycle === 'yearly' ? Number(s.price) / 12 : s.cycle === 'monthly' ? Number(s.price) : 0), 0));
}

function computeTotals(subs, settings = getSettings(), today = todoEngine.todayString()) {
  const onCardMonthly = r2(computeTotal(subs).items.reduce((a, s) => a + Number(s.price), 0));
  // On-card yearly renewals in the next 30 days; flagged when bigger than the buffer or when they push the card past the cap.
  const horizon = todoEngine.addDays(today, 30);
  // A ticked-off renewal moves renewsOn a year on, but the charge is still coming on lastRenewsOn until that day passes.
  const dueDay = s => (validDay(s.lastRenewsOn) && s.lastRenewsOn >= today ? s.lastRenewsOn : s.renewsOn);
  const upcomingYearlyOnCard = subs
    .filter(s => s.status !== 'cancelled' && !s.toFind && s.onCard && s.cycle === 'yearly' && hasPrice(s) && validDay(s.renewsOn) && dueDay(s) >= today && dueDay(s) <= horizon)
    .map(s => {
      const price = Number(s.price);
      const reason = price > BUFFER ? 'buffer' : (onCardMonthly + price > settings.cap ? 'cap' : null);
      return { id: s.id, name: s.name, price, renewsOn: dueDay(s), flagged: !!reason, reason };
    })
    .sort((a, b) => (a.renewsOn < b.renewsOn ? -1 : a.renewsOn > b.renewsOn ? 1 : 0));
  const off = subs.filter(s => s.status !== 'cancelled' && !s.toFind && !s.onCard && hasPrice(s));
  const notMovedMonthly = r2(off.filter(s => s.cycle === 'monthly').reduce((a, s) => a + Number(s.price), 0));
  const notMovedYearly = r2(off.filter(s => s.cycle === 'yearly').reduce((a, s) => a + Number(s.price), 0));
  const businessMonthly = computeBusinessMonthly(subs);
  const autopay = r2(onCardMonthly + BUFFER + MIN_PAYMENT);
  // Over the cap when the month's card total (subs + buffer + minimum payment) passes it; no usable cap means no warning.
  const capSet = typeof settings.cap === 'number' && Number.isFinite(settings.cap) && settings.cap > 0;
  const overCap = capSet && autopay > settings.cap;
  const overBy = overCap ? r2(autopay - settings.cap) : 0;
  return { onCardMonthly, autopay, notMovedMonthly, notMovedYearly, cap: settings.cap, cardArrival: settings.cardArrival, upcomingYearlyOnCard, businessMonthly, overCap, overBy, buffer: BUFFER, minPayment: MIN_PAYMENT };
}

/** renewsOn: '' / null / undefined -> null; a real YYYY-MM-DD -> itself; anything else pushes an error. */
function parseRenewsOn(v, errors) {
  if (v === undefined || v === null || v === '') return null;
  if (validDay(v)) return v;
  errors.push('renewsOn must be a real date, YYYY-MM-DD');
  return null;
}

/** validateNew(body) -> { value:{name,price,cycle} } | { errors:[...] } */
function validateNew(body) {
  const b = body || {};
  const errors = [];
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name) errors.push('name is required');
  else if (name.length > 100) errors.push('name must be 100 characters or fewer');
  let price = null;
  if (b.price !== undefined && b.price !== null && b.price !== '') {
    const n = typeof b.price === 'number' ? b.price : (typeof b.price === 'string' && b.price.trim() !== '' ? Number(b.price) : NaN);
    if (!Number.isFinite(n)) errors.push('price must be a number');
    else if (n < 0) errors.push('price must be 0 or more');
    else price = r2(n);
  }
  const cycle = b.cycle === undefined || b.cycle === null || b.cycle === '' ? 'monthly' : b.cycle;
  if (cycle !== 'monthly' && cycle !== 'yearly') errors.push('cycle must be monthly or yearly');
  const value = { name, price, cycle };
  if (b.toFind !== undefined && b.toFind !== null && typeof b.toFind !== 'boolean') errors.push('toFind must be true or false');
  else if (b.toFind === true) { if (price !== null) errors.push('a still-to-find row has no price yet'); value.toFind = true; }
  const rn = parseRenewsOn(b.renewsOn, errors);
  if (rn) value.renewsOn = rn;
  if (b.business !== undefined && b.business !== null && typeof b.business !== 'boolean') errors.push('business must be true or false');
  else if (b.business === true) value.business = true;
  return errors.length ? { errors } : { value };
}

/** Switch-task due date: the later of the card arrival and tomorrow. */
function switchDueDate(today, arrival = getSettings().cardArrival) {
  const tomorrow = todoEngine.addDays(today, 1);
  return arrival > tomorrow ? arrival : tomorrow;
}

const renewTaskName = name => `Renews in 7 days: keep or cancel ${name}?`;
const renewDue = (renewsOn, today) => { const d = todoEngine.addDays(renewsOn, -7); return d < today ? today : d; };

/**
 * syncRenew(row, tasks, today, nowIso, moved) -> { row, tasks }. Pure.
 * A yearly, live (not cancelled, not still-to-find) row with renewsOn keeps exactly one open task
 * "Renews in 7 days: keep or cancel X?" (linked by row.renewTaskId). Otherwise there is none.
 * `moved` = the date or cycle just changed (or the row was restored): move/recreate the task. Without it
 * a task that was completed is NOT recreated, and an open one only follows a rename.
 */
function syncRenew(row, tasks, today, nowIso, moved) {
  const wanted = row.status !== 'cancelled' && !row.toFind && row.cycle === 'yearly' && !!row.renewsOn;
  const idx = row.renewTaskId ? tasks.findIndex(t => t.id === row.renewTaskId) : -1;
  const r = { ...row };
  const out = tasks.slice();
  if (!wanted) {
    if (idx !== -1) out.splice(idx, 1);
    delete r.renewTaskId;
    return { row: r, tasks: out };
  }
  const name = renewTaskName(r.name), due = renewDue(r.renewsOn, today);
  if (idx !== -1) out[idx] = { ...out[idx], name, ...(moved ? { dueDate: due } : {}), updatedAt: nowIso };
  else if (moved || !r.renewTaskId) {
    const t = newScheduledTask(name, due, nowIso);
    r.renewTaskId = t.id;
    out.push(t);
  }
  return { row: r, tasks: out };
}

// Fixed route words under /api/subscriptions/: a row id equal to one would be shadowed by that route.
const RESERVED_IDS = new Set(['settings']);

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'subscription';
}

function newScheduledTask(name, dueDate, nowIso) {
  const { task, errors } = todoValidate.normalizeTask({ type: 'scheduled', name, project: 'Chores', priority: 'Low', notes: NOTE, dueDate }, null);
  if (errors) throw new Error(errors.join('; '));
  return { id: todoEngine.generateId(), ...task, tags: [], owner: 'alex', sharedWith: [], sourceFile: null, createdAt: nowIso, updatedAt: nowIso };
}

/** planCreate(subs, tasks, value, now, today) -> { subs, tasks, row, createdTasks }. Pure. */
function planCreate(subs, tasks, value, now, today, settings = getSettings()) {
  const nowIso = now.toISOString();
  const createdTasks = [];
  const switchTask = value.toFind ? null : newScheduledTask(`Switch ${value.name} to the subscription card`, switchDueDate(today, settings.cardArrival), nowIso);
  if (switchTask) createdTasks.push(switchTask);
  let priceTask = null;
  if (value.price === null && !value.toFind) {
    priceTask = newScheduledTask(priceTaskName(value.name), todoEngine.addDays(today, 1), nowIso);
    createdTasks.push(priceTask);
  }
  // Never a word the routes use (/api/subscriptions/settings): such a slug gets a suffix.
  let id = slugify(value.name), n = 2;
  while (subs.some(s => s.id === id) || RESERVED_IDS.has(id)) id = `${slugify(value.name)}-${n++}`;
  let row = { id, name: value.name, price: value.price, cycle: value.cycle, onCard: false, onCardAt: null, switchTaskId: switchTask ? switchTask.id : null };
  if (priceTask) row.priceTaskId = priceTask.id;
  if (value.toFind) row.toFind = true;
  if (value.renewsOn) row.renewsOn = value.renewsOn;
  if (value.business === true) row.business = true;
  const rn = syncRenew(row, [],today, nowIso, true);
  row = rn.row;
  createdTasks.push(...rn.tasks);
  return { subs: subs.concat([row]), tasks: tasks.concat(createdTasks), row, createdTasks };
}

/** Store-backed create: one todo-store lock around both the tasks file and subscriptions file. */
function createSubscription(value) {
  return todoStore.withLock(() => {
    const subs = readSubscriptions();
    const tasks = todoStore.readTasks();
    const r = planCreate(subs, tasks, value, new Date(), todoEngine.todayString());
    todoStore.writeTasks(r.tasks);
    writeSubscriptions(r.subs);
    return r;
  });
}

/**
 * Store-backed "mark on the card" from the Subscriptions page. One todo-store lock.
 * completeScheduled(tasks, task) is server.js's shared completion (logs, removes, fires the hook, writes tasks).
 * -> { status, body }
 */
function markOnCard(id, completeScheduled) {
  return todoStore.withLock(() => markOnCardLocked(id, completeScheduled));
}
// Same, for callers already inside todoStore.withLock (the lock is not reentrant).
function markOnCardLocked(id, completeScheduled) {
  {
    const subs = readSubscriptions();
    const idx = subs.findIndex(s => s.id === id);
    if (idx === -1) return { status: 404, body: { error: 'Subscription not found' } };
    const tasks = todoStore.readTasks();
    const finish = (rows, taskList) => {
      const ap = taskList.find(t => t.autoKind === AUTO_KIND);
      return { status: 200, body: { row: rows.find(s => s.id === id), totals: computeTotals(rows), autopayTaskId: ap ? ap.id : null } };
    };
    if (subs[idx].toFind) return { status: 409, body: { error: 'Still to find: add its price first' } };
    if (subs[idx].onCard) return finish(subs, tasks);
    if (subs[idx].price == null) return { status: 409, body: { error: 'Add its price first' } };
    const sw = subs[idx].switchTaskId && tasks.find(t => t.id === subs[idx].switchTaskId && t.type !== 'recurring');
    if (sw) {
      completeScheduled(tasks, sw);   // fires onTaskCompleted -> flips onCard, creates/updates autopay
      return finish(readSubscriptions(), todoStore.readTasks());
    }
    const r = applyOnCard(subs, tasks, idx, new Date(), todoEngine.todayString(), `Generated when ${subs[idx].name} was marked on the card on the Subscriptions page.`, todoStore.readCompleted());
    todoStore.writeTasks(r.tasks);
    writeSubscriptions(r.subs);
    return finish(r.subs, r.tasks);
  }
}

// ---------------------------------------------------------------------------
// Edit a row (PATCH /api/subscriptions/:id)
// ---------------------------------------------------------------------------

const MAX_NOTES = 500;

/** validatePatch(body) -> { value:{...only the given fields} } | { errors:[...] } */
function validatePatch(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const errors = [], value = {};
  if (b.name !== undefined) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) errors.push('name cannot be empty');
    else if (name.length > 100) errors.push('name must be 100 characters or fewer');
    else value.name = name;
  }
  if (b.price !== undefined) {
    if (b.price === null || b.price === '') value.price = null;
    else {
      const n = typeof b.price === 'number' ? b.price : (typeof b.price === 'string' && b.price.trim() !== '' ? Number(b.price) : NaN);
      if (!Number.isFinite(n)) errors.push('price must be a number');
      else if (n < 0) errors.push('price must be 0 or more');
      else value.price = r2(n);
    }
  }
  if (b.cycle !== undefined) {
    if (b.cycle !== 'monthly' && b.cycle !== 'yearly') errors.push('cycle must be monthly or yearly');
    else value.cycle = b.cycle;
  }
  if (b.notes !== undefined) {
    if (typeof b.notes !== 'string') errors.push('notes must be text');
    else if (b.notes.trim().length > MAX_NOTES) errors.push(`notes must be ${MAX_NOTES} characters or fewer`);
    else value.notes = b.notes.trim();
  }
  if (b.onCard !== undefined) {
    if (typeof b.onCard !== 'boolean') errors.push('onCard must be true or false');
    else value.onCard = b.onCard;
  }
  if (b.toFind !== undefined) {
    if (typeof b.toFind !== 'boolean') errors.push('toFind must be true or false');
    else value.toFind = b.toFind;
  }
  if (b.business !== undefined) {
    if (typeof b.business !== 'boolean') errors.push('business must be true or false');
    else value.business = b.business;
  }
  if (b.renewsOn !== undefined) {
    const n0 = errors.length;
    const rn = parseRenewsOn(b.renewsOn, errors);
    if (errors.length === n0) value.renewsOn = rn;   // null clears it
  }
  if (!errors.length && !Object.keys(value).length) errors.push('nothing to change');
  return errors.length ? { errors } : { value };
}

/**
 * planEdit(subs, tasks, completed, idx, value, now, today, settings)
 *   -> { subs, tasks, completed, row, wantsOnCard }
 * Pure. Applies name/price/cycle/notes, renames the row's open tasks, and takes a row OFF the card
 * (reopening or recreating its switch task). Putting a row ON the card (wantsOnCard) is left to the
 * caller, because it must complete the switch task through the shared completion path.
 */
function planEdit(subs, tasks, completed, idx, value, now, today, settings = getSettings()) {
  const nowIso = now.toISOString();
  const old = subs[idx];
  let row = { ...old };
  for (const k of ['name', 'price', 'cycle']) if (value[k] !== undefined) row[k] = value[k];
  if (value.notes !== undefined) { if (value.notes) row.notes = value.notes; else delete row.notes; }
  if (value.renewsOn !== undefined) { if (value.renewsOn) row.renewsOn = value.renewsOn; else delete row.renewsOn; }
  if (value.business !== undefined) { if (value.business) row.business = true; else delete row.business; }
  let newTasks = tasks.slice();
  let newCompleted = completed;

  // A still-to-find row turns into a normal one once it gets a price or its box is unticked: it gets the tasks the add route makes.
  const converting = !!old.toFind && old.status !== 'cancelled' && (value.toFind === false || (value.toFind !== true && value.price != null));
  if (converting) {
    delete row.toFind;
    const sw = newScheduledTask(`Switch ${row.name} to the subscription card`, switchDueDate(today, settings.cardArrival), nowIso);
    row.switchTaskId = sw.id;
    newTasks.push(sw);
    if (row.price == null) { const pt = newScheduledTask(priceTaskName(row.name), todoEngine.addDays(today, 1), nowIso); row.priceTaskId = pt.id; newTasks.push(pt); }
  }

  if (row.name !== old.name) {
    newTasks = newTasks.map(t => {
      if (t.id === old.switchTaskId && t.type !== 'recurring') return { ...t, name: `Switch ${row.name} to the subscription card`, updatedAt: nowIso };
      if (isPriceTask(old, t, subs)) return { ...t, name: priceTaskName(row.name), updatedAt: nowIso };
      return t;
    });
  }

  let wantsOnCard = false;
  if (value.onCard === true && !old.onCard) wantsOnCard = true;
  if (value.onCard === false && old.onCard) {
    row.onCard = false; row.onCardAt = null;
    if (!(row.switchTaskId && newTasks.some(t => t.id === row.switchTaskId))) {
      // Always a NEW task (new id): the automation never runs the same job key twice, and the completed log stays as it was.
      const t = newScheduledTask(`Switch ${row.name} to the subscription card`, switchDueDate(today, settings.cardArrival), nowIso);
      row.switchTaskId = t.id;
      newTasks.push(t);
    }
  }
  const renewMoved = converting || (value.renewsOn !== undefined && (value.renewsOn || undefined) !== old.renewsOn) || (value.cycle !== undefined && value.cycle !== old.cycle);
  const rn = syncRenew(row, newTasks, today, nowIso, renewMoved);
  row = rn.row; newTasks = rn.tasks;
  return { subs: subs.map((s, i) => (i === idx ? row : s)), tasks: newTasks, completed: newCompleted, row, wantsOnCard };
}

/** Recalculate the autopay task from the current rows. Skips creating one when nothing is on the card. */
function recalcAutopay(subs, tasks, now, today, sourceLine, completed = []) {
  const exists = tasks.some(t => t.autoKind === AUTO_KIND);
  if (!exists && !subs.some(s => s.onCard)) return { tasks, autopayTask: null };
  return upsertAutopay(subs, tasks, now.toISOString(), today, sourceLine, completed);
}

/** Store-backed edit. One todo-store lock. -> { status, body } */
function editSubscription(id, value, completeScheduled) {
  return todoStore.withLock(() => {
    const subs = readSubscriptions();
    const idx = subs.findIndex(s => s.id === id);
    if (idx === -1) return { status: 404, body: { error: 'Subscription not found' } };
    if (value.onCard === true && subs[idx].status === 'cancelled') return { status: 409, body: { error: 'Restore it first' } };
    if (subs[idx].toFind && subs[idx].status === 'cancelled' && (value.toFind === false || (value.toFind !== true && value.price != null))) return { status: 409, body: { error: 'Restore it first' } };
    if (value.toFind === true && !subs[idx].toFind) return { status: 409, body: { error: 'Only a row added as still-to-find can be one' } };
    if (value.toFind === true && value.price != null) return { status: 400, body: { error: 'a still-to-find row has no price yet' } };
    if (value.onCard === true && subs[idx].toFind && value.toFind !== false && value.price == null) return { status: 409, body: { error: 'Still to find: add its price first' } };
    if (value.onCard === true && !subs[idx].onCard && (value.price !== undefined ? value.price : subs[idx].price) == null) return { status: 409, body: { error: 'Add its price first' } };
    const now = new Date(), today = todoEngine.todayString();
    const completed = todoStore.readCompleted();
    const r = planEdit(subs, todoStore.readTasks(), completed, idx, value, now, today);
    todoStore.writeTasks(r.tasks);
    if (r.completed !== completed) todoStore.writeCompleted(r.completed);
    writeSubscriptions(r.subs);
    // A blank price filled in: its "Add the price" task is done (completed the normal way, so it's logged).
    if (subs[idx].price == null && r.row.price != null) {
      const cur = todoStore.readTasks();
      const pt = findPriceTask(r.row, r.subs, cur);
      if (pt) completeScheduled(cur, pt);
    }
    if (r.wantsOnCard) markOnCardLocked(id, completeScheduled);   // completes the switch task; its hook updates autopay
    const finalSubs = readSubscriptions();
    const ap = recalcAutopay(finalSubs, todoStore.readTasks(), now, today, `Updated when ${finalSubs[idx].name} was edited on the Subscriptions page.`, todoStore.readCompleted());
    if (ap.autopayTask) todoStore.writeTasks(ap.tasks);
    const tasks = todoStore.readTasks();
    const apt = tasks.find(t => t.autoKind === AUTO_KIND);
    return { status: 200, body: { row: finalSubs[idx], totals: computeTotals(finalSubs), autopayTaskId: apt ? apt.id : null } };
  });
}

// ---------------------------------------------------------------------------
// Cancel / restore / delete a row
// ---------------------------------------------------------------------------

const priceTaskName = name => `Add the price for ${name} to the subscriptions list`;
// A row's price task is found by id (row.priceTaskId). Rows from before that field fall back to the name, but only
// when no other row has the same name, so one row's task is never taken for another's.
const isPriceTask = (row, t, subs) => t.type !== 'recurring' && (row.priceTaskId ? t.id === row.priceTaskId
  : (t.name === priceTaskName(row.name) && !subs.some(s => s.id !== row.id && s.name === row.name)));
const findPriceTask = (row, subs, tasks) => tasks.find(t => isPriceTask(row, t, subs));
const isRowOpenTask = (row, t, subs) => (t.type !== 'recurring' && t.id === row.switchTaskId) || isPriceTask(row, t, subs) || (!!row.renewTaskId && t.id === row.renewTaskId);

/** planCancel(subs, tasks, idx, now) -> { subs, tasks, row, changed }. Pure. Open switch/price tasks are removed, not completed. */
function planCancel(subs, tasks, idx, now) {
  const old = subs[idx];
  if (old.status === 'cancelled') return { subs, tasks, row: old, changed: false };
  const row = { ...old, status: 'cancelled', cancelledAt: now.toISOString(), onCard: false, onCardAt: null };
  delete row.renewTaskId; delete row.priceTaskId;
  return { subs: subs.map((s, i) => (i === idx ? row : s)), tasks: tasks.filter(t => !isRowOpenTask(old, t, subs)), row, changed: true };
}

/** planRestore(subs, tasks, idx, now, today, settings) -> { subs, tasks, row, changed }. Pure. Back off the card, so a switch task (and a price task when price is blank) is created. */
function planRestore(subs, tasks, idx, now, today, settings = getSettings()) {
  const old = subs[idx];
  if (old.status !== 'cancelled') return { subs, tasks, row: old, changed: false };
  const nowIso = now.toISOString();
  const { status: _s, cancelledAt: _c, ...rest } = old;
  if (old.toFind) {   // still to find: no tasks of its own
    return { subs: subs.map((s, i) => (i === idx ? rest : s)), tasks, row: rest, changed: true };
  }
  const sw = newScheduledTask(`Switch ${old.name} to the subscription card`, switchDueDate(today, settings.cardArrival), nowIso);
  let row = { ...rest, onCard: false, onCardAt: null, switchTaskId: sw.id };
  delete row.priceTaskId;
  const added = [sw];
  if (old.price == null || !Number.isFinite(Number(old.price))) { const pt = newScheduledTask(priceTaskName(old.name), todoEngine.addDays(today, 1), nowIso); row.priceTaskId = pt.id; added.push(pt); }
  const rn = syncRenew(row, tasks.concat(added), today, nowIso, true);
  row = rn.row;
  return { subs: subs.map((s, i) => (i === idx ? row : s)), tasks: rn.tasks, row, changed: true };
}

/** planDelete(subs, tasks, idx) -> { subs, tasks }. Pure. */
function planDelete(subs, tasks, idx) {
  const old = subs[idx];
  return { subs: subs.filter((_, i) => i !== idx), tasks: tasks.filter(t => !isRowOpenTask(old, t, subs)) };
}

function finishBody(subs, row) {
  const ap = todoStore.readTasks().find(t => t.autoKind === AUTO_KIND);
  return { row, totals: computeTotals(subs), autopayTaskId: ap ? ap.id : null };
}

/** Store-backed cancel / restore / delete. One todo-store lock each. -> { status, body } */
function changeRow(id, kind) {
  return todoStore.withLock(() => {
    const subs = readSubscriptions();
    const idx = subs.findIndex(s => s.id === id);
    if (idx === -1) return { status: 404, body: { error: 'Subscription not found' } };
    const now = new Date(), today = todoEngine.todayString();
    const name = subs[idx].name;
    let r;
    if (kind === 'cancel') r = planCancel(subs, todoStore.readTasks(), idx, now);
    else if (kind === 'restore') r = planRestore(subs, todoStore.readTasks(), idx, now, today);
    else r = planDelete(subs, todoStore.readTasks(), idx);
    if (r.changed === false) return { status: 200, body: finishBody(subs, subs[idx]) };
    const line = `Updated when ${name} was ${kind === 'cancel' ? 'cancelled' : kind === 'restore' ? 'restored' : 'deleted'} on the Subscriptions page.`;
    const ap = recalcAutopay(r.subs, r.tasks, now, today, line, todoStore.readCompleted());
    todoStore.writeTasks(ap.tasks);
    writeSubscriptions(r.subs);
    return { status: 200, body: finishBody(r.subs, kind === 'delete' ? null : r.row) };
  });
}
const cancelSubscription = id => changeRow(id, 'cancel');
const restoreSubscription = id => changeRow(id, 'restore');
const deleteSubscription = id => changeRow(id, 'delete');

// Admin-only, checked on the routes themselves (no non-admin allowlist line in server.js).
function mount(app, { isAdminReq, completeScheduled }) {
  const guard = (req, res, next) => (isAdminReq(req) ? next() : res.status(403).json({ error: 'Not available for your account.' }));
  app.get('/api/subscriptions/settings', guard, (req, res) => {
    try { res.json({ settings: getSettings() }); } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.patch('/api/subscriptions/settings', guard, (req, res) => {
    try {
      const v = validateSettings(req.body);
      if (v.errors) return res.status(400).json({ error: v.errors.join('; '), errors: v.errors });
      const r = saveSettings(v.value);
      res.status(r.status).json(r.body);
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.get('/api/subscriptions', guard, (req, res) => {
    try {
      const rows = readSubscriptions();
      const byId = new Map(todoStore.readTasks().map(t => [t.id, t]));
      res.json({ rows: rows.map(s => ({ ...s, switchDue: (byId.get(s.switchTaskId) || {}).dueDate || null })), totals: computeTotals(rows), settings: getSettings() });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.post('/api/subscriptions/:id/on-card', guard, (req, res) => {
    try {
      const r = markOnCard(req.params.id, completeScheduled);
      res.status(r.status).json(r.body);
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.post('/api/subscriptions/:id/cancel', guard, (req, res) => {
    try { const r = cancelSubscription(req.params.id); res.status(r.status).json(r.body); } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.post('/api/subscriptions/:id/restore', guard, (req, res) => {
    try { const r = restoreSubscription(req.params.id); res.status(r.status).json(r.body); } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.delete('/api/subscriptions/:id', guard, (req, res) => {
    try { const r = deleteSubscription(req.params.id); res.status(r.status).json(r.body); } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.patch('/api/subscriptions/:id', guard, (req, res) => {
    try {
      const v = validatePatch(req.body);
      if (v.errors) return res.status(400).json({ error: v.errors.join('; '), errors: v.errors });
      const r = editSubscription(req.params.id, v.value, completeScheduled);
      res.status(r.status).json(r.body);
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
  app.post('/api/subscriptions', guard, (req, res) => {
    try {
      const v = validateNew(req.body);
      if (v.errors) return res.status(400).json({ error: v.errors.join('; '), errors: v.errors });
      const r = createSubscription(v.value);
      res.status(201).json({ row: r.row, tasks: r.createdTasks.map(t => ({ id: t.id, name: t.name, dueDate: t.dueDate })), taskIds: r.createdTasks.map(t => t.id) });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });
}

module.exports = { SUBS_FILE, SETTINGS_FILE, AUTO_KIND, SETTINGS, getSettings, validateSettings, planArrivalMove, saveSettings, BUFFER, MIN_PAYMENT, readSubscriptions, writeSubscriptions, computeTotal, processCompletion, applyOnCard, markOnCard, onTaskCompleted,
  computeTotals, computeBusinessMonthly, validateNew, validatePatch, planEdit, recalcAutopay, editSubscription, planCancel, planRestore, planDelete, cancelSubscription, restoreSubscription, deleteSubscription, upsertAutopay, switchDueDate, planCreate, createSubscription, mount };
