/*
 * briefings.js — reread past Daily Briefings (fb-1798092795392). Alex only.
 *
 *   GET /briefings           a small page: list, newest first, click one to read it
 *   GET /api/briefings       { items: [{ id, date, firstLine }] } newest first
 *   GET /api/briefings/:id   { id, date, text }
 *
 * Reads the archive folder ~/ops/briefing/archive (one file per day, written by ops briefing.js);
 * BRIEFINGS_DIR overrides it, and create({ dir }) is the test override. Read only; never writes.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_DIR = path.join(os.homedir(), 'ops', 'briefing', 'archive');
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const DATE = /\d{4}-\d{2}-\d{2}/;

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Briefings</title>
<style>body{font:16px system-ui,sans-serif;max-width:46rem;margin:0 auto;padding:1rem;background:#111;color:#eee}a{color:#8cf}
li{margin:.6rem 0;list-style:none}pre{white-space:pre-wrap;word-wrap:break-word}button{font:inherit}</style></head><body>
<p><a href="/">&larr; Home</a></p><h1>Briefings</h1><div id="app">Loading…</div>
<script>
const app = document.getElementById('app');
const add = (p, tag, text) => { const e = document.createElement(tag); e.textContent = text; p.appendChild(e); return e; };
async function list() {
  const r = await fetch('/api/briefings'); const d = await r.json(); app.replaceChildren();
  if (!r.ok) return add(app, 'p', d.error || 'Could not load.');
  if (!d.items.length) return add(app, 'p', 'No briefings yet.');
  const ul = add(app, 'ul', '');
  for (const it of d.items) { const li = add(ul, 'li', ''); const a = add(li, 'a', it.date || it.id); a.href = '#' + it.id; add(li, 'span', ' — ' + it.firstLine); }
}
async function show(id) {
  const r = await fetch('/api/briefings/' + encodeURIComponent(id)); const d = await r.json(); app.replaceChildren();
  const back = add(app, 'a', '← All briefings'); back.href = '#';
  if (!r.ok) return add(app, 'p', d.error || 'Could not load.');
  add(app, 'h2', d.date || d.id); add(app, 'pre', d.text);
}
const route = () => { const id = decodeURIComponent(location.hash.slice(1)); return id ? show(id) : list(); };
window.addEventListener('hashchange', route); route();
</script></body></html>`;

const firstLine = (text) => {
  const l = String(text).split('\n').map((s) => s.replace(/^[#\s>*-]+/, '').trim()).find(Boolean);
  return l ? (l.length > 140 ? l.slice(0, 139) + '…' : l) : '(empty)';
};

function create({ isAlexReq, dir = process.env.BRIEFINGS_DIR || DEFAULT_DIR }) {
  const guard = (req, res) => {
    if (isAlexReq(req)) return true;
    res.status(403).json({ error: 'Alex only.' });
    return false;
  };
  const dateOf = (id) => (id.match(DATE) || [''])[0];
  const ids = () => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && SAFE_ID.test(e.name)).map((e) => e.name);
    } catch { return []; }
  };
  const sortKey = (id) => dateOf(id) + '|' + id;
  return {
    mount(app) {
      app.get('/briefings', (req, res) => {
        if (!guard(req, res)) return;
        res.type('html').send(PAGE);
      });
      app.get('/api/briefings', (req, res) => {
        if (!guard(req, res)) return;
        const items = ids().sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : -1)).map((id) => {
          let text = '';
          try { text = fs.readFileSync(path.join(dir, id), 'utf8'); } catch { /* unreadable: listed as empty */ }
          return { id, date: dateOf(id), firstLine: firstLine(text) };
        });
        res.json({ items });
      });
      app.get('/api/briefings/:id', (req, res) => {
        if (!guard(req, res)) return;
        const id = req.params.id;
        if (!SAFE_ID.test(id) || !ids().includes(id)) return res.status(404).json({ error: 'No such briefing.' });
        try {
          res.json({ id, date: dateOf(id), text: fs.readFileSync(path.join(dir, id), 'utf8') });
        } catch { res.status(404).json({ error: 'No such briefing.' }); }
      });
    },
  };
}

module.exports = { create, firstLine };
