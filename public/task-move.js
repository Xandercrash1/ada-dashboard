// task-move.js — the "Move to" choices for a task's date (fb-1796873579826).
// choices(today) is pure: today is an Eastern "YYYY-MM-DD" string. The menu part runs in the browser only.
(function (root) {
  const TZ = 'America/New_York';
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const todayEastern = () => fmt.format(new Date());
  function addDays(ymd, n) {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  // The next Monday-to-Friday day after `ymd` (Fri, Sat and Sun all give Monday).
  function nextWeekday(ymd) {
    let d = addDays(ymd, 1);
    while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = addDays(d, 1);
    return d;
  }
  function choices(today) {
    return [
      { label: 'Tomorrow', date: addDays(today, 1) },
      { label: 'Next weekday', date: nextWeekday(today) },
      { label: 'Next week', date: addDays(today, 7) },
    ];
  }

  // Opens a small menu under `anchor`. onMoved(task) runs after the server accepted the move.
  function openMenu(anchor, id, onMoved) {
    const doc = root.document;
    const old = doc.getElementById('ada-move-menu');
    if (old) { if (old._close) old._close(); else old.remove(); }
    const menu = doc.createElement('div');
    menu.id = 'ada-move-menu';
    menu.style.cssText = 'position:fixed;z-index:1000;min-width:11rem;max-width:calc(100vw - 16px);padding:6px;border-radius:12px;background:#1e1b2e;color:#e2e8f0;border:1px solid rgba(255,255,255,.15);box-shadow:0 8px 24px rgba(0,0,0,.4);display:grid;gap:2px;font-size:13px;';
    const msg = doc.createElement('div');
    msg.style.cssText = 'color:#fca5a5;padding:2px 8px;font-size:12px;';
    msg.hidden = true;
    const close = () => { menu.remove(); doc.removeEventListener('mousedown', outside, true); doc.removeEventListener('keydown', onKey, true); };
    menu._close = close;
    const outside = (e) => { if (!menu.contains(e.target) && e.target !== anchor) close(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const send = async (date) => {
      menu.querySelectorAll('button,input').forEach(x => { x.disabled = true; });
      let r = null;
      try { r = await fetch(`/api/todo/tasks/${encodeURIComponent(id)}/move`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date }) }); } catch (e) { /* below */ }
      if (r && r.ok) {
        let task = null; try { task = await r.json(); } catch (e) { /* fine */ }
        close();
        if (root.showToast) root.showToast(`Moved to ${date}`, 'success');
        if (onMoved) await onMoved(task, date);
        return;
      }
      let why = 'That didn’t move. Try again.';
      try { const j = await r.json(); if (j && j.error) why = j.error; } catch (e) { /* default */ }
      msg.textContent = why; msg.hidden = false;
      menu.querySelectorAll('button,input').forEach(x => { x.disabled = false; });
    };
    const item = (text, onclick) => {
      const b = doc.createElement('button'); b.type = 'button'; b.textContent = text;
      b.style.cssText = 'text-align:left;padding:8px 10px;border-radius:8px;background:none;border:0;color:inherit;cursor:pointer;min-height:44px;';
      b.onmouseenter = () => { b.style.background = 'rgba(255,255,255,.08)'; }; b.onmouseleave = () => { b.style.background = 'none'; };
      b.onclick = onclick; return b;
    };
    for (const c of choices(todayEastern())) menu.append(item(`${c.label} · ${c.date.slice(5)}`, () => send(c.date)));
    const pick = doc.createElement('input'); pick.type = 'date'; pick.min = todayEastern(); pick.setAttribute('aria-label', 'Pick a date');
    pick.style.cssText = 'margin:2px 4px;padding:6px;border-radius:8px;color:inherit;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.15);';
    pick.onchange = () => { if (pick.value) send(pick.value); };
    menu.append(pick, msg);
    doc.body.append(menu);
    const r = anchor.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = `${Math.max(8, Math.min(r.left, root.innerWidth - w - 8))}px`;
    menu.style.top = `${r.bottom + 6 + h > root.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
    setTimeout(() => { doc.addEventListener('mousedown', outside, true); doc.addEventListener('keydown', onKey, true); }, 0);
  }

  const api = { addDays, nextWeekday, choices, todayEastern };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.adaTaskMove = { ...api, openMenu }; }
})(this);
