'use strict';
// "Move to": change only a task's date, without the full edit form (fb-1796873579826).
// POST /api/todo/tasks/:id/move { date: "YYYY-MM-DD" }
// One-off (scheduled) task -> dueDate. Repeating task -> nextDue, which counts as skipping this occurrence:
// frequency, endDate, devices and every other field stay as stored. The whole-task validator is NOT run,
// so an old odd value in an untouched field can't block a plain date change.
function create({ app, store, engine, sharing, view }) {
  app.post('/api/todo/tasks/:id/move', (req, res) => {
    try {
      const date = req.body && req.body.date;
      if (typeof date !== 'string' || !engine.isValidDate(date)) return res.status(400).json({ error: 'date must be a real calendar date in YYYY-MM-DD form.' });
      let result;
      store.withLock(() => {
        const tasks = store.readTasks();
        const idx = tasks.findIndex(t => t.id === req.params.id);
        // A task this person can't see is reported as missing, the same as an unknown id.
        if (idx === -1 || !sharing.canSee(req.user, tasks[idx])) { result = { status: 404, body: { error: 'Task not found' } }; return; }
        const t = tasks[idx];
        const field = t.type === 'recurring' ? 'nextDue' : t.type === 'scheduled' ? 'dueDate' : null;
        if (!field) { result = { status: 400, body: { error: 'This task has no date to move.' } }; return; }
        // A repeating task moved past its end date would drop out of every view without a word (todo-engine skips it).
        if (field === 'nextDue' && t.endDate && date > t.endDate) { result = { status: 400, body: { error: `That's after this task's end date (${t.endDate}).` } }; return; }
        tasks[idx] = { ...t, [field]: date, updatedAt: new Date().toISOString() };
        store.writeTasks(tasks);
        result = { status: 200, body: view(tasks[idx]) };
      });
      res.status(result.status).json(result.body);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}
module.exports = { create };
