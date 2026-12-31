/*
 * answer-route.js — where an answer from Alex sends a ticket. One shared place, used by the Home decision card
 * (decisions.js) and by the ticket-store answer() action, so both route the same way (no dependencies, so either can load it).
 *
 *   route(tk, answer, fromStage, at) -> { stage, line }
 *     "see me" goes to stage pm; a builder question keeps its stage (the builder's queue); a plain "build it" on an
 *     approved or failed ticket goes (back) to approved; anything else goes to pm.
 */
'use strict';
const TZ = 'America/New_York';
const BUILDER_ASK = /^\[loop\][^\n]*the builder needs Alex/;
const SEE_ME = /\bsee me\b/i;   // anywhere in the answer, not only on its own (Alex, 2026-12-23)
// "build it" style answers: they only mean "go build it" on a ticket that is in the builder's queue (approved or failed).
const BUILD_IT = /\b(build it|rebuild it|make sure it'?s built|go ahead and build)\b/i;
const PLAIN_YES = /^(yes|yep|yeah|ok|okay|sure|go ahead|go for it|do it)\b[\s.!,]*(please|thanks)?[\s.!]*$/i;
const SEE_ME_ONLY = /^see me[.!]?$/i;

// "2026-12-23 00:41" Eastern, the same shape as the [pm] notes.
function stamp(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
const lines = (tk) => String(tk.notes || '').split('\n');
const PREFIX = /^\[(loop|pm)\]\s*(\d{4}-\d\d-\d\d([T ][0-9:x.Z]*)?\s*(\([^)]*\))?)?:?\s*/;
const shorten = (text, max = 280) => (text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text);
// The last [loop]/[pm] line that really asks something: it contains a "?", or it is the builder's "needs Alex" marker.
// A status note that merely names Alex ("re-queued as approved (Alex OK)") is not a question (fb-1798065677363).
function realQuestion(tk, max) {
  const asks = lines(tk).filter((l) => /^\[(loop|pm)\]/.test(l) && (BUILDER_ASK.test(l) || l.includes('?')));
  return asks.length ? shorten(asks.at(-1).replace(PREFIX, '').trim(), max) : null;
}
// A question asked outside the notes counts too: the ticket's question field (set by hand or written for the card,
// any questionBy), or a "[card] … Question shown" line that hasn't been answered yet (what the card showed, copied into
// the notes when the field was cleared; the one-minute edit routes again from the notes).
const CARD_ASK = /^\[card\][^\n]*Question shown/;
function asked(tk) {
  if (realQuestion(tk) || (typeof tk.question === 'string' && tk.question.trim())) return true;
  const ls = lines(tk);
  return ls.findLastIndex((l) => CARD_ASK.test(l)) > ls.findLastIndex((l) => /^\[alex\]/.test(l));
}
// A builder question: the nightly builder's "needs Alex" note is the latest ask and Alex hasn't answered since.
const isBuilderQuestion = (tk) => { const ls = lines(tk); return ls.findLastIndex((l) => BUILDER_ASK.test(l)) > ls.findLastIndex((l) => /^\[alex\]/.test(l)); };

// Where an answer sends the ticket, and the note line that records it.
function route(tk, answer, fromStage, at) {
  if (SEE_ME.test(answer)) return { stage: 'pm', line: SEE_ME_ONLY.test(answer) ? `[alex] ${at}: see me. Alex wants to talk this over; the VPS PM raises it in chat.` : `[alex] ${at}: ${answer} (see me: Alex wants to talk this over)` };
  // Back to the builder's queue (stage kept) for a builder question, and for a plain "build it" on an approved or failed
  // ticket. A bare "yes" counts only when no real question was asked (notes, question field or card) (a give-back or status note), so it can't be
  // mistaken for the answer to a PM question. Anything else free-text goes to pm.
  const queued = fromStage === 'approved' || fromStage === 'failed';
  const build = queued && answer.length <= 80 && !answer.includes('?') && (BUILD_IT.test(answer) || (PLAIN_YES.test(answer) && !asked(tk)));
  return { stage: isBuilderQuestion(tk) ? fromStage : build ? 'approved' : 'pm', line: `[alex] ${at}: ${answer}` };
}

module.exports = { route, stamp, lines, realQuestion, asked, shorten, PREFIX, isBuilderQuestion };
