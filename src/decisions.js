/*
 * decisions.js — the Home "Needs your decision" card (fb-1797922119762; Alex, 2026-12-22, permission design approved
 * 2026-12-23 00:32). Open tickets flagged needsAlex, answered in a text box.
 *
 *   GET   /api/decisions                 { items: [{ id, title, question, createdAt }] oldest first,
 *                                          recent: answers still inside their edit minute }
 *   POST  /api/decisions/:id/answer      { answer }  -> "[alex] <time>: <answer>" on the notes, needsAlex cleared,
 *                                          handed back: a builder question keeps its stage (the builder's queue),
 *                                          anything else goes to stage pm. "see me" (any case) goes to pm with a
 *                                          note that Alex wants to talk it over.
 *   PATCH /api/decisions/:id/answer      { answer }  -> rewrites that answer, for one minute after it was submitted.
 *
 * Admin only: every route checks the role itself (403 for anyone else), not just the card. Writes go through
 * ticket-store's mutate(). Nothing here deploys, promotes, or ticks a task: the routes only change the ticket.
 */
'use strict';
const { isClosed } = require('./ticket-store');

const EDIT_MS = 60 * 1000;
const MAX_ANSWER = 2000;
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
// The question it is waiting on: the last real question, else (nothing was asked) the latest [loop]/[pm] note shown as
// a note, else the body's first line. The "[loop] <time>:" prefix is dropped and the text shortened.
function questionOf(tk, max) {
  const q = realQuestion(tk, max);
  if (q) return q;
  const own = lines(tk).filter((l) => /^\[(loop|pm)\]/.test(l));
  if (own.length) return shorten('Nothing was asked. Latest note: ' + own.at(-1).replace(PREFIX, '').trim(), max);
  return shorten(String(tk.body || '').split('\n')[0].trim(), max);
}
const FULL_QUESTION = 1500;
// The longer text, only when the short one was cut.
function itemOf(t) {
  const item = { id: t.id, title: t.title, question: questionOf(t), createdAt: t.createdAt };
  if (item.question.endsWith('…')) { const full = questionOf(t, FULL_QUESTION); if (full !== item.question) item.fullQuestion = full; }
  return item;
}
// A builder question: the nightly builder's "needs Alex" note is the latest ask and Alex hasn't answered since.
const isBuilderQuestion = (tk) => { const ls = lines(tk); return ls.findLastIndex((l) => BUILDER_ASK.test(l)) > ls.findLastIndex((l) => /^\[alex\]/.test(l)); };
const clean = (a) => String(a == null ? '' : a).trim().replace(/\s*[\r\n]+\s*/g, ' / ');

function create({ tickets, isAdminReq, clock = () => new Date(), sync = () => {} }) {
  const adminOnly = (req, res) => { if (isAdminReq(req)) return false; res.status(403).json({ error: 'Not available for your account.' }); return true; };

  // Where an answer sends the ticket, and the note line that records it.
  function route(tk, answer, fromStage, at) {
    if (SEE_ME.test(answer)) return { stage: 'pm', line: SEE_ME_ONLY.test(answer) ? `[alex] ${at}: see me. Alex wants to talk this over; the VPS PM raises it in chat.` : `[alex] ${at}: ${answer} (see me: Alex wants to talk this over)` };
    // Back to the builder's queue (stage kept) for a builder question, and for a plain "build it" on an approved or failed
    // ticket. A bare "yes" counts only when no real question was asked (a give-back or status note), so it can't be
    // mistaken for the answer to a PM question. Anything else free-text goes to pm.
    const queued = fromStage === 'approved' || fromStage === 'failed';
    const build = queued && answer.length <= 80 && !answer.includes('?') && (BUILD_IT.test(answer) || (PLAIN_YES.test(answer) && !realQuestion(tk)));
    return { stage: isBuilderQuestion(tk) ? fromStage : build ? 'approved' : 'pm', line: `[alex] ${at}: ${answer}` };
  }
  const setStage = (tk, stage) => { if (stage) tk.stage = stage; else delete tk.stage; };
  function checkAnswer(body) {
    const answer = clean((body || {}).answer);
    if (!answer) return { error: 'Type an answer first.', code: 400 };
    if (answer.length > MAX_ANSWER) return { error: `Keep the answer under ${MAX_ANSWER} characters.`, code: 400 };
    return { answer };
  }
  const editableUntil = (tk) => new Date(Date.parse(tk.alexAnswer.at) + EDIT_MS).toISOString();

  function mount(app) {
    app.get('/api/decisions', (req, res) => {
      if (adminOnly(req, res)) return;
      let list;
      try { list = tickets.read(); } catch (e) { return res.status(500).json({ error: e.message }); }
      const now = clock().getTime();
      const items = list.filter((t) => t.needsAlex && !isClosed(t))
        .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
        .map(itemOf);
      const recent = list.filter((t) => t.alexAnswer && now - Date.parse(t.alexAnswer.at) < EDIT_MS && !t.needsAlex && !isClosed(t))
        .map((t) => ({ id: t.id, title: t.title, answer: t.alexAnswer.text, editableUntil: editableUntil(t) }));
      res.json({ items, recent });
    });

    app.post('/api/decisions/:id/answer', (req, res) => {
      if (adminOnly(req, res)) return;
      const a = checkAnswer(req.body);
      if (a.error) return res.status(a.code).json({ error: a.error });
      let r;
      try {
        r = tickets.mutate((items) => {
          const tk = items.find((i) => i.id === req.params.id);
          if (!tk) return { error: 'Ticket not found', code: 404 };
          if (isClosed(tk) || !tk.needsAlex) return { error: 'This ticket isn’t waiting for your decision any more.', code: 409 };
          const now = clock(), fromStage = tk.stage || null;
          const to = route(tk, a.answer, fromStage, stamp(now));
          tk.notes = tk.notes ? `${tk.notes}\n${to.line}` : to.line;
          tickets.applyUpdate(tk, { needsAlex: false }, now.toISOString());
          setStage(tk, to.stage);
          tk.alexAnswer = { at: now.toISOString(), text: a.answer, line: to.line, fromStage, toStage: to.stage || null };
          return { item: tk };
        });
      } catch (e) { return res.status(500).json({ error: e.message }); }
      if (r.error) return res.status(r.code).json({ error: r.error });
      try { sync(); } catch (e) { /* the worker's minute sync retries */ }   // outside the ticket lock: its task closes now, not up to a minute later
      res.json({ ok: true, id: r.item.id, stage: r.item.stage || null, editableUntil: editableUntil(r.item) });
    });

    app.patch('/api/decisions/:id/answer', (req, res) => {
      if (adminOnly(req, res)) return;
      const a = checkAnswer(req.body);
      if (a.error) return res.status(a.code).json({ error: a.error });
      let r;
      try {
        r = tickets.mutate((items) => {
          const tk = items.find((i) => i.id === req.params.id);
          if (!tk) return { error: 'Ticket not found', code: 404 };
          const was = tk.alexAnswer;
          if (!was) return { error: 'There is no answer to edit on this ticket.', code: 409 };
          const now = clock();
          if (now.getTime() - Date.parse(was.at) >= EDIT_MS) return { error: 'The answer is locked: it can only be edited for a minute after you send it.', code: 409 };
          // Only while the ticket is still where the answer left it: if someone has picked it up since, leave it be.
          const ls = lines(tk), idx = ls.lastIndexOf(was.line);
          if (isClosed(tk) || tk.needsAlex || (tk.stage || null) !== was.toStage || idx < 0) return { error: 'This ticket has moved on since you answered, so the answer can’t be changed here.', code: 409 };
          // Route as if the edit had been the first answer: the question is read from the notes without the old answer.
          ls.splice(idx, 1);
          const before = { ...tk, notes: ls.join('\n') };
          const to = route(before, a.answer, was.fromStage, stamp(new Date(was.at)) + ' (edited)');
          ls.splice(idx, 0, to.line);
          tk.notes = ls.join('\n');
          setStage(tk, to.stage);
          tk.updatedAt = now.toISOString();
          tk.alexAnswer = { ...was, text: a.answer, line: to.line, toStage: to.stage || null };
          return { item: tk };
        });
      } catch (e) { return res.status(500).json({ error: e.message }); }
      if (r.error) return res.status(r.code).json({ error: r.error });
      res.json({ ok: true, id: r.item.id, stage: r.item.stage || null, editableUntil: editableUntil(r.item) });
    });
  }
  return { mount };
}

module.exports = { create, questionOf, isBuilderQuestion, EDIT_MS };
