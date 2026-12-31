/*
 * task-reopen.js — the routes for undoing a tick (fb-1797884397511). The work is task-automation.js reopenLocked;
 * this module is the HTTP side, kept out of server.js so it can be tested with a real request.
 *
 *   POST /api/todo/tasks/:id/reopen  {entryId?}   undo a person's tick within 3 days. Without entryId a repeating task
 *        undoes its latest tick and a one-time task its newest history entry. The caller must be able to see the task
 *        (or, once it's checked off, its history entry, which keeps the owner and sharing). Ticket tasks: the server
 *        syncs tickets afterwards (sync is safe: reopenLocked only restores one whose ticket is open again).
 *   listCompleted(req)   GET /api/todo/completed's body: visible entries, newest first, with canUndo and, when it
 *        can't, undoBlocked (the reason). The saved copy of the task is never sent.
 */
'use strict';

function create({ store, automation, canSee, view = (t) => t, sync = () => {} }) {
  function reopen(req, res) {
    try {
      const entryId = req.body && typeof req.body.entryId === 'string' ? req.body.entryId : undefined;
      let result;
      store.withLock(() => {
        const id = req.params.id, task = store.readTasks().find((t) => t.id === id), completed = store.readCompleted();
        // What the caller must be able to see: the exact entry asked for, else the live task, else its newest entry.
        const target = entryId ? completed.find((c) => c.id === entryId) : (task || completed.find((c) => c.taskId === id));
        if (!target) { result = { status: 404, body: { error: 'Nothing to reopen for that task.' } }; return; }
        if (!canSee(req.user, target)) { result = { status: 403, body: { error: 'Not available for your account.' } }; return; }
        result = automation.reopenLocked({ taskId: id, entryId });
      });
      if (result.status === 200) { sync(); result.body = { ...result.body, task: view(result.body.task) }; }   // sync takes the todo lock itself
      res.status(result.status).json(result.body);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }

  function listCompleted(req) {
    const items = store.readCompleted().filter((c) => canSee(req.user, c)).sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));
    const withUndo = items.filter((c) => c.undo);
    const blocked = new Map(automation.reopenBlockers(withUndo).map((no, i) => [withUndo[i], no]));   // the log and tasks read once
    return items.map((c) => {
      const { undo, ...rest } = c;
      const no = undo ? blocked.get(c) : { error: 'Checked off before Undo existed.' };
      return { ...rest, canUndo: !no, ...(no ? { undoBlocked: no.error } : {}) };
    });
  }

  return { reopen, listCompleted, mount(app) { app.post('/api/todo/tasks/:id/reopen', reopen); } };
}

module.exports = { create };
