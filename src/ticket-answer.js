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

module.exports = { validateAnswer, MAX_TEXT };
