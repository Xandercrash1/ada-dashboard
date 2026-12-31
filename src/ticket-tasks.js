/*
 * ticket-tasks.js — a ticket that needs Alex has exactly one task, and the two close together (task automation
 * phase 2, Alex 2026-11-24; docs/TASK-AUTOMATION.md § Tickets).
 *
 *   rule(task, tasks, ctx)  registered as 'ticket-task': Alex checking off the task closes its ticket.
 *   sync()                  reconciles both ways, safe to run any number of times (the worker runs it every minute,
 *                           routes run it straight after a ticket changes):
 *     open ticket, needsAlex, no task yet         -> one task (autoKind 'ticket', autoKey = ticket id), linked by taskId
 *     open ticket whose linked task was checked off -> ticket closed (covers a rule run that failed or was lost)
 *     open ticket whose linked task was deleted   -> needsAlex turned off with a note, so it is never re-created
 *     task whose ticket is closed, gone, or no longer needs Alex -> task closed (resolveAuto)
 * Lock order: the todo lock, then the ticket lock. Never call sync() while holding the ticket lock.
 */
'use strict';
const { isClosed } = require('./ticket-store');

const KIND = 'ticket';
const RULE = 'ticket-task';
const PROJECT = 'AI Server';

function taskFields(tk, today) {
  const ask = tk.question
    ? `Question: ${tk.question}\n${(tk.choices || []).map((c, i) => `${i + 1}. ${c}`).join('\n')}${(tk.choices || []).length ? '\n' : ''}\n`
    : '';
  const what = tk.question
    ? 'Answer it from this task (the ticket stays open and goes back to whoever asked); checking it off without an answer closes the ticket.'
    : 'Checking this off closes the ticket.';
  return {
    type: 'scheduled', name: `Ticket: ${tk.title}`.slice(0, 200), project: PROJECT, dueDate: today,
    notes: `${ask}Dashboard ticket ${tk.id} needs you (Server > Feedback). ${what}\n\n${String(tk.body || '').slice(0, 1500)}`,
    tags: [], owner: 'alex', sharedWith: [], device: tk.device || null,
  };
}

function rule(tickets) {
  return (task, _tasks, ctx) => {
    if (task.autoKind !== KIND || !task.autoKey) return undefined;
    if (ctx.origin === `automation:${RULE}`) return undefined;   // the sync closed it because the ticket was already handled
    tickets.mutate((items) => {
      const tk = items.find((i) => i.id === task.autoKey);
      if (!tk || isClosed(tk) || !tk.needsAlex) return;   // already answered (stage moved on): a stale task never closes it
      const prev = { ticketId: tk.id, prevStatus: tk.status, prevProcessedAt: tk.processedAt || null, prevProcessedBy: tk.processedBy || null };   // for Undo
      tk.notes = (tk.notes ? tk.notes + '\n' : '') + `[auto] Closed ${new Date().toISOString()}: Alex checked off its task.`;
      tickets.applyUpdate(tk, { status: 'done', processedBy: tk.processedBy || 'alex (task)' });
      if (ctx.markActed) ctx.markActed(prev);
    });
    return undefined;
  };
}

/*
 * Undo of a tick (task-automation.js reopenLocked, fb-1797884397511). A ticket task is only put back when its ticket
 * will be open and still need Alex afterwards; otherwise sync() would check it off again at once.
 *   check(task, acted) -> null, or why it can't be reopened      apply(task, acted) -> ['ticket-task'] when it reopened the ticket
 * The ticket goes back to the status, processedAt and processedBy it had before the tick, keeping its taskId link.
 */
function reopenHooks(tickets) {
  const closedByTick = (task, acted) => (acted || []).find((a) => a.rule === RULE && a.detail && a.detail.ticketId === task.autoKey);
  function check(task, acted) {
    if (task.autoKind !== KIND || !task.autoKey) return null;
    const tk = tickets.read().find((i) => i.id === task.autoKey);
    if (closedByTick(task, acted)) return tk && tk.status === 'done' && tk.needsAlex ? null : 'Its ticket has changed since the tick, so the task would only close again. Reopen the ticket instead.';
    return tk && !isClosed(tk) && tk.needsAlex ? null : 'Its ticket was closed or answered separately, so the task would only close again.';
  }
  function apply(task, acted) {
    const a = task.autoKind === KIND ? closedByTick(task, acted) : null;
    if (!a) return [];
    let done = false;
    tickets.mutate((items) => {
      const tk = items.find((i) => i.id === a.detail.ticketId);
      if (!tk || tk.status !== 'done' || !tk.needsAlex) return;
      const at = new Date().toISOString(), d = a.detail;
      tk.status = d.prevStatus && !isClosed({ status: d.prevStatus }) ? d.prevStatus : 'new';
      tk.processedAt = d.prevProcessedAt || null;
      tk.processedBy = d.prevProcessedBy || null;
      tk.notes = (tk.notes ? tk.notes + '\n' : '') + `[auto] Reopened ${at}: Alex undid checking off its task.`;
      tk.updatedAt = at;
      done = true;
    });
    if (!done) throw new Error('Its ticket changed while undoing, so nothing was changed. Try again.');
    return [RULE];
  }
  return { check, apply };
}

function create({ tickets, store, automation, upsertAutoTask, engine }) {
  function sync() {
    return store.withLock(() => {
      const list = tickets.read(), today = engine.todayString(), now = new Date();
      let tasks = store.readTasks();
      const start = tasks;
      const completed = new Set(store.readCompleted().filter((c) => !String(c.source || '').startsWith('automation:')).map((c) => c.taskId));   // a person's completion only
      const link = {}, closeDone = [], unflag = [];
      for (const tk of list) {
        if (!tk.needsAlex || isClosed(tk)) continue;
        if (tasks.some((t) => t.autoKind === KIND && t.autoKey === tk.id)) continue;
        if (tk.taskId) { (completed.has(tk.taskId) ? closeDone : unflag).push(tk.id); continue; }
        tasks = upsertAutoTask(tasks, KIND, tk.id, taskFields(tk, today), { source: `automation:${RULE}`, now });
        link[tk.id] = tasks[tasks.length - 1].id;
      }
      if (tasks !== start) store.writeTasks(tasks);
      // Tasks whose ticket no longer wants one. resolveAuto writes the store itself (and runs the rules, which skip).
      const byId = new Map(list.map((t) => [t.id, t]));
      const stale = store.readTasks().filter((t) => t.autoKind === KIND && (() => { const tk = byId.get(t.autoKey); return !tk || isClosed(tk) || !tk.needsAlex; })());
      if (tickets.exists()) for (const t of stale) automation.resolveAuto(KIND, t.autoKey, { rule: RULE });   // no ticket file (e.g. mid-restore): close nothing
      // The task we just resolved is finished: drop the link so a later re-flag is not mistaken for "task deleted".
      const resolved = new Map(tickets.exists() ? stale.map((t) => [t.autoKey, t.id]) : []);
      const touched = Object.keys(link).length + closeDone.length + unflag.length + resolved.size;
      if (touched) {
        tickets.mutate((items) => {
          const at = new Date().toISOString();
          for (const tk of items) {
            if (resolved.has(tk.id) && tk.taskId === resolved.get(tk.id)) delete tk.taskId;
            if (link[tk.id]) { tk.taskId = link[tk.id]; tk.updatedAt = at; }
            if (isClosed(tk)) continue;
            if (closeDone.includes(tk.id)) {
              tk.notes = (tk.notes ? tk.notes + '\n' : '') + `[auto] Closed ${at}: Alex checked off its task.`;
              tickets.applyUpdate(tk, { status: 'done', processedBy: tk.processedBy || 'alex (task)' });
            } else if (unflag.includes(tk.id)) {
              tk.notes = (tk.notes ? tk.notes + '\n' : '') + `[auto] ${at}: its task was deleted, so it no longer makes one. Flag it again to get a new task.`;
              tickets.applyUpdate(tk, { needsAlex: false });
              delete tk.taskId;
            }
          }
        });
      }
      return { created: Object.keys(link).length, closedTickets: closeDone.length, unflagged: unflag.length, closedTasks: tickets.exists() ? stale.length : 0 };
    });
  }
  return { sync };
}

module.exports = { create, rule, reopenHooks, KIND, RULE };
