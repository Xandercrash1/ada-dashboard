// Undo for task ticks (fb-1797884397511). Classic script; defines two globals:
//   window.showUndoToast({ id, result, name, onUndone })
//     After a successful tick: one toast at a time, 10 seconds, a big Undo button. `result` is the /complete response
//     body (one-time: { completedEntry }, repeating: the updated task). No toast for Deploy or page-cleanup tasks.
//     Undo posts to /api/todo/tasks/:id/reopen ({ entryId } for a one-time task), then calls onUndone() to refresh.
//   window.renderRecentCompleted(box, { onChange })
//     The "Recently completed" list (last 3 days) from GET /api/todo/completed: Reopen on entries with canUndo
//     (asks first), the server's reason on the rest. onChange() runs after a reopen.
// DOM is built with createElement/textContent only: task names are user data.
(function () {
  const SECONDS = 10;
  const DAYS = 3;
  const NO_UNDO_KINDS = ['deploy', 'page-cleanup'];   // a Deploy tick starts a deploy; the server refuses these too
  let current = null;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function ensureStyle() {
    if (document.getElementById('task-undo-style')) return;
    const s = document.createElement('style');
    s.id = 'task-undo-style';
    s.textContent = '.undo-toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:1300;display:flex;align-items:center;gap:12px;width:min(92vw,460px);box-sizing:border-box;padding:12px 14px;border-radius:14px;background:#1f2937;color:#f9fafb;border:1px solid #374151;box-shadow:0 8px 28px rgba(0,0,0,.45);font-size:15px}'
      + '.undo-toast .undo-msg{flex:1;min-width:0}.undo-toast .undo-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.undo-toast .undo-note{font-size:13px;opacity:.85;margin-top:3px;white-space:normal}'
      + '.undo-toast button,.recent-done button{min-height:44px;min-width:88px;padding:0 18px;border:0;border-radius:10px;background:#6366f1;color:#fff;font-size:16px;font-weight:600;cursor:pointer;touch-action:manipulation}'
      + '.undo-toast button:disabled,.recent-done button:disabled{opacity:.6}'
      // phones: above the bottom tab bar, full width
      + '@media (max-width:767px){.undo-toast{left:8px;right:8px;width:auto;transform:none;bottom:calc(76px + env(safe-area-inset-bottom,0px))}}'
      + '.recent-done{margin-top:12px}.recent-done summary{cursor:pointer;padding:10px 2px;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#9ca3af}'
      + '.recent-done .rd-row{display:flex;align-items:center;gap:12px;padding:10px 12px;margin-top:8px;border-radius:12px;border:1px solid #2d3748;background:rgba(255,255,255,.03)}'
      + '.recent-done .rd-main{flex:1;min-width:0}.recent-done .rd-name{font-size:14px;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + '.recent-done .rd-when,.recent-done .rd-why{font-size:11px;color:#9ca3af}.recent-done .rd-why{max-width:45%;text-align:right}';
    document.head.appendChild(s);
  }

  function close(me) {
    if (!current || (me && current !== me)) return;
    clearTimeout(current.timer);
    current.el.remove();
    current = null;
  }

  // What the toast needs from a /complete response. null = no Undo offered.
  function undoInfo(id, result, name) {
    const r = result || {};
    const entry = r.completedEntry || null;
    const kind = entry ? entry.autoKind : r.autoKind;
    const source = entry ? entry.source : null;
    if (!id || NO_UNDO_KINDS.includes(kind) || String(source || '').startsWith('automation:')) return null;
    if (!entry && r.type !== 'recurring') return null;   // not a response we know how to undo
    return { id, entryId: entry ? entry.id : null, name: name || (entry ? entry.name : r.name) || 'Task' };
  }

  async function reopen(id, entryId) {
    let res = null, data = {};
    try {
      res = await fetch('/api/todo/tasks/' + encodeURIComponent(id) + '/reopen', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entryId ? { entryId } : {}),
      });
      data = await res.json().catch(() => ({}));
    } catch (e) { res = null; }
    return { ok: !!(res && res.ok), data: data || {} };
  }
  // The plain-language lines for what stayed done (the server sends notes; rule names as a fallback).
  function stayedLines(data) {
    if (Array.isArray(data.notes) && data.notes.length) return data.notes;
    return Array.isArray(data.notReversed) && data.notReversed.length ? ['Not undone: ' + data.notReversed.join(', ')] : [];
  }

  function showUndoToast(opts) {
    const o = opts || {};
    const info = undoInfo(o.id, o.result, o.name);
    if (!info) return;
    close();
    ensureStyle();
    const box = el('div', 'undo-toast');
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    const msg = el('div', 'undo-msg');
    const name = el('div', 'undo-name', 'Checked off: ' + info.name);
    const note = el('div', 'undo-note');
    msg.append(name, note);
    const btn = el('button', null, 'Undo');
    btn.type = 'button';
    box.append(msg, btn);
    document.body.appendChild(box);
    const me = { el: box, timer: setTimeout(() => close(me), SECONDS * 1000) };
    current = me;

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      clearTimeout(me.timer);
      const r = await reopen(info.id, info.entryId);
      if (!r.ok) {
        name.textContent = 'Couldn’t undo.';
        note.textContent = r.data.error || 'No answer from the server. Try Reopen under Recently completed on the Tasks page.';
        btn.remove();
        me.timer = setTimeout(() => close(me), 8000);
        return;
      }
      name.textContent = info.name + ' is back on your list.';
      const lines = stayedLines(r.data);
      note.textContent = lines.join(' ');
      btn.remove();
      try { if (typeof o.onUndone === 'function') await o.onUndone(r.data); } catch (e) { /* the refresh is best effort */ }
      me.timer = setTimeout(() => close(me), lines.length ? 9000 : 3000);
    });
  }

  async function renderRecentCompleted(box, opts) {
    if (!box) return;
    const o = opts || {};
    let items = [];
    try {
      const res = await fetch('/api/todo/completed');
      if (res.ok) items = await res.json();
    } catch (e) { items = []; }
    const cutoff = Date.now() - DAYS * 86400e3;
    items = (Array.isArray(items) ? items : []).filter((c) => Date.parse(c.completedAt) >= cutoff).slice(0, 25);
    const wasOpen = !!box.querySelector('details[open]');
    box.replaceChildren();
    if (!items.length) return;
    ensureStyle();
    const det = el('details', 'recent-done');
    if (wasOpen) det.open = true;
    det.append(el('summary', null, 'Recently completed (last ' + DAYS + ' days) · ' + items.length));
    for (const c of items) {
      const row = el('div', 'rd-row');
      const main = el('div', 'rd-main');
      main.append(el('div', 'rd-name', c.name || 'Task'));
      let when = '';
      try { when = new Date(c.completedAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); } catch (e) { /* leave blank */ }
      main.append(el('div', 'rd-when', when));
      row.append(main);
      if (c.canUndo) {
        const b = el('button', null, 'Reopen');
        b.type = 'button';
        b.addEventListener('click', async () => {
          const ask = window.adaConfirm
            ? window.adaConfirm({ title: 'Reopen task', message: 'Put “' + (c.name || 'this task') + '” back on your list as it was?', confirmLabel: 'Reopen' })
            : Promise.resolve(window.confirm('Put "' + (c.name || 'this task') + '" back on your list?'));
          if (!await ask) return;
          b.disabled = true;
          const r = await reopen(c.taskId, c.id);
          const say = (text, level) => (typeof window.showAppToast === 'function' ? window.showAppToast(text, level) : window.alert(text));
          if (!r.ok) { b.disabled = false; say('Couldn’t reopen: ' + (r.data.error || 'no answer from the server.'), 'error'); return; }
          const lines = stayedLines(r.data);
          say((c.name || 'Task') + ' is back on your list.' + (lines.length ? ' ' + lines.join(' ') : ''), 'success');
          try { if (typeof o.onChange === 'function') await o.onChange(); } catch (e) { /* best effort */ }
          renderRecentCompleted(box, o);
        });
        row.append(b);
      } else {
        row.append(el('div', 'rd-why', c.undoBlocked || 'Can’t be reopened.'));
      }
      det.append(row);
    }
    box.append(det);
  }

  window.showUndoToast = showUndoToast;
  window.renderRecentCompleted = renderRecentCompleted;
})();
