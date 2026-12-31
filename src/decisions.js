/*
 * decisions.js — the Home "Needs your decision" card (fb-1797922119762; Alex, 2026-12-22, permission design approved
 * 2026-12-23 00:32). Open tickets flagged needsAlex, answered in a text box.
 *
 *   GET   /api/decisions                 { items: [{ id, title, question, createdAt, fullQuestion?, choices?, questionBy? }]
 *                                          oldest first, recent: answers still inside their edit minute }. An item with
 *                                          nothing to ask from gets a question written by Haiku in the background
 *                                          (decision-question.js, live only), saved on the ticket as question +
 *                                          questionBy 'auto' for the next load (Alex, 2026-12-31).
 *   POST  /api/decisions/:id/answer      { answer }  -> "[alex] <time>: <answer>" on the notes, needsAlex cleared,
 *                                          handed back: a builder question keeps its stage (the builder's queue),
 *                                          anything else goes to stage pm. "see me" (any case) goes to pm with a
 *                                          note that Alex wants to talk it over. A question-field question is copied
 *                                          into the notes as a "[card]" line, then question/choices/questionBy cleared.
 *   PATCH /api/decisions/:id/answer      { answer }  -> rewrites that answer, for one minute after it was submitted.
 *
 * Admin only: every route checks the role itself (403 for anyone else), not just the card. Writes go through
 * ticket-store's mutate(). Nothing here deploys, promotes, or ticks a task: the routes only change the ticket.
 */
'use strict';
const { isClosed } = require('./ticket-store');

const EDIT_MS = 60 * 1000;
const MAX_ANSWER = 2000;
const { route, stamp, lines, realQuestion, shorten, PREFIX, isBuilderQuestion } = require('./answer-route');
// The question it is waiting on: the ticket's own question field when someone set it (the explicit ask), else the last
// real question in the notes, else a question written for the card (questionBy 'auto', see below; a later real question
// in the notes wins over it), else (nothing was asked) the latest [loop]/[pm] note shown as a note, else the body's first
// line. The "[loop] <time>:" prefix is dropped and the text shortened.
const fieldQuestion = (tk) => (typeof tk.question === 'string' ? tk.question.trim() : '');
function questionOf(tk, max) {
  const fq = fieldQuestion(tk);
  if (fq && tk.questionBy !== 'auto') return shorten(fq, max);
  const q = realQuestion(tk, max);
  if (q) return q;
  if (fq) return shorten(fq, max);
  const own = lines(tk).filter((l) => /^\[(loop|pm)\]/.test(l));
  if (own.length) return shorten('Nothing was asked. Latest note: ' + own.at(-1).replace(PREFIX, '').trim(), max);
  return shorten(String(tk.body || '').split('\n')[0].trim(), max);
}
// Nothing to ask from: no question field and no real question in the notes. These get a question written for them.
const needsQuestion = (tk) => !fieldQuestion(tk) && !realQuestion(tk);
const FULL_QUESTION = 1500;
// The longer text, only when the short one was cut. Choices only with the explicit question they belong to.
function itemOf(t) {
  const item = { id: t.id, title: t.title, question: questionOf(t), createdAt: t.createdAt };
  if (item.question.endsWith('…')) { const full = questionOf(t, FULL_QUESTION); if (full !== item.question) item.fullQuestion = full; }
  if (fieldQuestion(t) && t.questionBy !== 'auto' && Array.isArray(t.choices) && t.choices.length) item.choices = t.choices.slice();
  if (t.questionBy === 'auto' && item.question === shorten(fieldQuestion(t))) item.questionBy = 'auto';
  return item;
}
const clean = (a) => String(a == null ? '' : a).trim().replace(/\s*[\r\n]+\s*/g, ' / ');

const GEN_EVERY_MS = 60 * 60 * 1000, GEN_AT_ONCE = 3, GEN_MAX = 200, GEN_GIVE_UP = 3;
// generate({ title, body, notes }) -> Promise<question>: decision-question.js's generatorFor() passes it on the live
// checkout only; null (tests, staging) means no questions are written. At most one try per ticket an hour (kept in
// memory) and three at once; it runs after the response, and a failure leaves today's fallback. After three failed tries
// a ticket is left alone (until the server restarts).
function create({ tickets, isAdminReq, clock = () => new Date(), sync = () => {}, generate = null, log = (m) => console.error(m) }) {
  const tried = new Map(), failed = new Map();
  let running = 0;
  const pending = new Set();
  function maybeGenerate(tk) {
    if (!generate || running >= GEN_AT_ONCE || (failed.get(tk.id) || 0) >= GEN_GIVE_UP) return;
    const now = clock().getTime(), last = tried.get(tk.id);
    if (last !== undefined && now - last < GEN_EVERY_MS) return;
    tried.set(tk.id, now);
    running++;
    const job = Promise.resolve()
      .then(() => generate({ title: tk.title, body: tk.body, notes: tk.notes }))
      .then((text) => {
        const q = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
        if (!q || q.length > GEN_MAX || !q.endsWith('?')) throw new Error('no usable question');
        tickets.mutate((items) => {
          const t = items.find((i) => i.id === tk.id);
          if (!t || !t.needsAlex || isClosed(t) || !needsQuestion(t)) return null;   // answered or asked meanwhile
          t.question = q; delete t.choices; t.questionBy = 'auto'; t.questionAt = clock().toISOString();
          return null;
        });
      })
      .catch((e) => { failed.set(tk.id, (failed.get(tk.id) || 0) + 1); log(`[decisions] no question written for ${tk.id}: ${e && e.message}`); })
      .finally(() => { running--; pending.delete(job); });
    pending.add(job);
  }
  const adminOnly = (req, res) => { if (isAdminReq(req)) return false; res.status(403).json({ error: 'Not available for your account.' }); return true; };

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
        .map((t) => { if (needsQuestion(t)) maybeGenerate(t); return itemOf(t); });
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
          // A question kept only in the question field goes into the notes first, so the answer still reads with its
          // question; then the field is cleared, so a later new ask doesn't show this one.
          const fq = fieldQuestion(tk), shown = fq ? `[card] ${stamp(now)}: Question shown${tk.questionBy === 'auto' ? ' (written for the card)' : ''}: ${fq}` : null;
          const add = shown ? `${shown}\n${to.line}` : to.line;
          tk.notes = tk.notes ? `${tk.notes}\n${add}` : add;
          delete tk.question; delete tk.choices; delete tk.questionBy; delete tk.questionAt;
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
  // settled(): resolves once the questions being written now are saved or given up (for tests).
  return { mount, settled: () => Promise.all([...pending]) };
}

module.exports = { create, questionOf, needsQuestion, isBuilderQuestion, EDIT_MS };
