/*
 * ticket-answer.js — checks an answer to a ticket's question before it reaches ticket-store answer().
 *   validateAnswer(ticket, body) -> { text, choice } | { error }
 * The choice must be one of ticket.choices, the text is trimmed and capped, and at least one of the two is required.
 */
'use strict';

const MAX_TEXT = 1000;

function validateAnswer(ticket, body) {
  const b = body && typeof body === 'object' ? body : {};
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, MAX_TEXT) : '';
  const choice = typeof b.choice === 'string' ? b.choice : '';
  if (!text && !choice) return { error: 'Type an answer or pick a choice first.' };
  if (choice && !((ticket && Array.isArray(ticket.choices)) ? ticket.choices : []).includes(choice)) {
    return { error: `"${choice}" is not one of this ticket's choices.` };
  }
  return { text, choice };
}

// Handler for POST /api/feedback/:id/answer. Admin only; validates, saves through tickets.answer, then syncs the tasks.
function makeAnswerHandler({ tickets, isAdmin, sync }) {
  return (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: 'Admins only.' });
    try {
      const ticket = tickets.read().find((i) => i.id === req.params.id);
      if (!ticket) return res.status(404).json({ error: 'Feedback item not found' });
      const v = validateAnswer(ticket, req.body);
      if (v.error) return res.status(400).json({ error: v.error });
      const r = tickets.answer(req.params.id, { text: v.text, choice: v.choice });
      if (r.notFound) return res.status(404).json({ error: 'Feedback item not found' });
      if (r.error) return res.status(400).json({ error: r.error });
      if (sync) sync();
      return res.json(r.item);
    } catch (e) { return res.status(500).json({ error: e.message }); }
  };
}

module.exports = { validateAnswer, makeAnswerHandler, MAX_TEXT };
