/*
 * subscriptions-tab.js — the Subscriptions page (admin only, 2026-11-24). Talks only to /api/subscriptions.
 * Shows what is on the subscription card against its $300 cap, what the card's autopay should be set to,
 * what has not moved yet, and a table of every subscription. "Add subscription" opens an in-page dialog.
 */
(function () {
  'use strict';
  const root = () => document.getElementById('subscriptions-root');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '$' + Number(n || 0).toFixed(2);
  const S = { data: null, err: '', msg: '', dialog: false, confirm: null, settingsOpen: false, settingsForm: { cardArrival: '', cap: '' }, settingsErr: '', busy: false, editId: null, form: { name: '', price: '', cycle: 'monthly', notes: '', onCard: false, toFind: false, renewsOn: '', business: false }, formErr: '' };
  const input = 'w-full rounded-xl bg-black/5 dark:bg-white/10 border border-black/10 dark:border-white/10 px-3 py-2.5 text-base';
  const btn = 'min-h-[44px] px-4 rounded-xl text-sm font-semibold';
  const primary = btn + ' bg-indigo-600 text-white hover:bg-indigo-500';
  const ghost = btn + ' bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15';
  const card = 'rounded-2xl bg-white dark:bg-gray-800/60 border border-black/5 dark:border-white/10 p-4';
  const dateLabel = (d) => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';

  const api = async (opts) => {
    const o = Object.assign({}, opts);
    if (o.body && typeof o.body !== 'string') { o.body = JSON.stringify(o.body); o.headers = { 'Content-Type': 'application/json' }; }
    const r = await fetch('/api/subscriptions' + (o.path || ''), o);
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`);
    return b;
  };

  function cards(t) {
    const pct = Math.max(0, Math.min(100, (t.onCardMonthly / t.cap) * 100));
    const barCls = t.overCap || pct > 90 ? 'bg-rose-500' : pct > 70 ? 'bg-amber-500' : 'bg-emerald-500';
    const warn = (t.upcomingYearlyOnCard || []).filter((u) => u.flagged).map((u) =>
      `<div class="rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/30 px-3 py-2 text-sm">${esc(u.name)} ${money(u.price)} renews ${esc(dateLabel(u.renewsOn))}, ${u.reason === 'cap' ? 'which would push the card past its cap' : `more than the ${money(t.buffer)} buffer`}. Raise autopay or pay it by hand.</div>`).join('');
    const over = t.overCap
      ? `<div class="rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/30 px-3 py-2 text-sm" data-cap-warn="1">Over the cap: this month's card total is ${money(t.autopay)} (subscriptions + ${money(t.buffer)} buffer + ${money(t.minPayment)} minimum payment), ${money(t.overBy)} over the ${money(t.cap)} cap. Move a subscription off the card or raise the cap.</div>`
      : '';
    return `${over || warn ? `<div class="space-y-2 mb-3">${over}${warn}</div>` : ''}<div class="grid gap-3 sm:grid-cols-3">
      <div class="${card}"><div class="text-xs text-gray-500 dark:text-gray-400">On the card</div>
        <div class="text-2xl font-bold">${money(t.onCardMonthly)} <span class="text-base font-medium text-gray-500 dark:text-gray-400">/ $${esc(t.cap)}</span></div>
        <div class="mt-2 h-2 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden"><div class="h-2 rounded-full ${barCls}" style="width:${pct.toFixed(1)}%"></div></div>
        <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">monthly subscriptions on the card</div></div>
      <div class="${card}"><div class="text-xs text-gray-500 dark:text-gray-400">Autopay should be</div>
        <div class="text-2xl font-bold">${money(t.autopay)}</div>
        <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">${money(t.onCardMonthly)} on card + ${money(t.buffer)} buffer + ${money(t.minPayment)} minimum payment</div></div>
      <div class="${card}"><div class="text-xs text-gray-500 dark:text-gray-400">Not moved yet</div>
        <div class="text-2xl font-bold">${money(t.notMovedMonthly)}<span class="text-base font-medium text-gray-500 dark:text-gray-400">/mo</span></div>
        <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">+ ${money(t.notMovedYearly)}/yr &middot; card arrives ${esc(dateLabel(t.cardArrival))}</div>
        <div class="mt-1 text-xs text-gray-500 dark:text-gray-400">Business: ${money(t.businessMonthly)}/mo</div></div>
    </div>`;
  }

  function strip(st) {
    if (!st) return '';
    return `<div class="${card} flex items-center justify-between gap-3 flex-wrap text-sm"><span>Card arrives <strong>${esc(dateLabel(st.cardArrival))}</strong> &middot; Cap <strong>$${esc(st.cap)}</strong></span><button type="button" class="${ghost}" data-act="settings">Edit</button></div>`;
  }

  function settingsDialog() {
    if (!S.settingsOpen) return '';
    const f = S.settingsForm;
    return `<div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" data-act="backdrop-settings">
      <form data-form="settings" class="w-full max-w-md ${card} space-y-3" role="dialog" aria-modal="true" aria-labelledby="subs-settings-h">
        <h3 id="subs-settings-h" class="text-lg font-bold">Card settings</h3>
        <label class="block text-sm">Card arrival date<input class="${input} mt-1" data-sf="cardArrival" type="date" required value="${esc(f.cardArrival)}"></label>
        <label class="block text-sm">Cap per month ($)<input class="${input} mt-1" data-sf="cap" type="number" inputmode="decimal" min="1" max="10000" step="0.01" required value="${esc(f.cap)}"></label>
        <p class="text-xs text-gray-500 dark:text-gray-400">Changing the arrival date moves the due date of every open &ldquo;Switch &hellip; to the subscription card&rdquo; task.</p>
        ${S.settingsErr ? `<div class="bg-rose-500/10 text-rose-500 border border-rose-500/30 rounded-xl px-3 py-2 text-sm">${esc(S.settingsErr)}</div>` : ''}
        <div class="flex gap-2 justify-end"><button type="button" class="${ghost}" data-act="settings-close">Close</button><button type="submit" class="${primary}"${S.busy ? ' disabled' : ''}>Save</button></div>
      </form></div>`;
  }

  function table(rows) {
    if (!rows.length) return `<div class="${card} text-sm text-gray-500">No subscriptions yet.</div>`;
    const live = rows.filter((s) => s.status !== 'cancelled' && !s.toFind), find = rows.filter((s) => s.status !== 'cancelled' && s.toFind), done = rows.filter((s) => s.status === 'cancelled');
    const sep = (label) => `<tr><td colspan="5" class="pt-4 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">${label}</td></tr>`;
    const one = (s) => {
      const gone = s.status === 'cancelled';
      const notes = s.notes ? `<div class="text-xs font-normal text-gray-500 dark:text-gray-400">${esc(s.notes)}</div>` : '';
      const renews = s.renewsOn && !gone ? `<div class="text-xs font-normal text-gray-500 dark:text-gray-400">Renews ${esc(dateLabel(s.renewsOn))}</div>` : '';
      const biz = s.business ? ' <span class="text-xs font-semibold rounded-full px-2 py-0.5 bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 align-middle">Business</span>' : '';
      const pill = s.toFind && !gone
        ? '<span class="text-xs font-semibold rounded-full px-2 py-0.5 bg-amber-500/15 text-amber-600 dark:text-amber-400 whitespace-nowrap">Still to find</span>'
        : gone
        ? `<span class="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">Cancelled ${esc(dateLabel(s.cancelledAt ? new Date(s.cancelledAt).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : ''))}</span>`
        : s.onCard
        ? '<span class="text-xs font-semibold rounded-full px-2 py-0.5 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">Yes</span>'
        : `<button type="button" class="text-xs font-semibold rounded-full px-2 py-0.5 bg-rose-500/15 text-rose-500 cursor-pointer hover:bg-rose-500/30 focus:outline-none focus:ring-2 focus:ring-rose-500/50" title="Mark as on the card" data-act="oncard" data-id="${esc(s.id)}">No</button>`;
      return `<tr class="border-t border-black/5 dark:border-white/10 cursor-pointer hover:bg-black/5 dark:hover:bg-white/5${gone ? ' opacity-50' : ''}" data-act="edit" data-id="${esc(s.id)}" title="Edit">
        <td class="py-2.5 pr-3 font-medium"><span${gone ? ' class="line-through"' : ''}>${esc(s.name)}</span>${biz}${notes}${renews}</td>
        <td class="py-2.5 pr-3 whitespace-nowrap">${s.price == null ? '<span class="text-gray-400">&mdash;</span>' : money(s.price)}</td>
        <td class="py-2.5 pr-3 capitalize">${esc(s.cycle)}</td>
        <td class="py-2.5 pr-3">${pill}</td>
        <td class="py-2.5 whitespace-nowrap text-gray-500 dark:text-gray-400">${!gone && s.switchDue ? esc(dateLabel(s.switchDue)) : ''}</td></tr>`;
    };
    const body = live.map(one).join('') + (find.length ? sep('Still to find') + find.map(one).join('') : '') + (done.length ? sep('Cancelled') + done.map(one).join('') : '');
    // Phone layout (below sm): one stacked row per subscription. Same data-act hooks as the table rows.
    const stack = (s) => {
      const gone = s.status === 'cancelled';
      const notes = s.notes ? `<div class="text-xs text-gray-500 dark:text-gray-400 break-words">${esc(s.notes)}</div>` : '';
      const renews = s.renewsOn && !gone ? `<div class="text-xs text-gray-500 dark:text-gray-400">Renews ${esc(dateLabel(s.renewsOn))}</div>` : '';
      const pill = s.toFind && !gone
        ? '<span class="text-xs font-semibold rounded-full px-2 py-0.5 bg-amber-500/15 text-amber-600 dark:text-amber-400 whitespace-nowrap">Still to find</span>'
        : gone
        ? `<span class="text-xs text-gray-500 dark:text-gray-400">Cancelled ${esc(dateLabel(s.cancelledAt ? new Date(s.cancelledAt).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : ''))}</span>`
        : s.onCard
        ? '<span class="text-xs font-semibold rounded-full px-2 py-0.5 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">On card</span>'
        : `<button type="button" class="min-h-[32px] text-xs font-semibold rounded-full px-3 py-0.5 bg-rose-500/15 text-rose-500 cursor-pointer hover:bg-rose-500/30 focus:outline-none focus:ring-2 focus:ring-rose-500/50" title="Mark as on the card" data-act="oncard" data-id="${esc(s.id)}">No</button>`;
      const due = !gone && s.switchDue ? `<span>Switch ${esc(dateLabel(s.switchDue))}</span>` : '';
      return `<div class="border-t border-black/5 dark:border-white/10 py-2.5 cursor-pointer${gone ? ' opacity-50' : ''}" data-act="edit" data-id="${esc(s.id)}" title="Edit">
        <div class="flex items-baseline justify-between gap-3"><span class="font-medium min-w-0 break-words${gone ? ' line-through' : ''}">${esc(s.name)}</span><span class="whitespace-nowrap">${s.price == null ? '<span class="text-gray-400">&mdash;</span>' : money(s.price)}</span></div>
        ${notes}${renews}
        <div class="mt-1 flex items-center flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400"><span class="capitalize">${esc(s.cycle)}</span>${pill}${s.business ? '<span class="font-semibold text-indigo-600 dark:text-indigo-400">Business</span>' : ''}${due}</div></div>`;
    };
    const head = (label) => `<div class="pt-4 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">${label}</div>`;
    const list = live.map(stack).join('') + (find.length ? head('Still to find') + find.map(stack).join('') : '') + (done.length ? head('Cancelled') + done.map(stack).join('') : '');
    return `<div class="${card} sm:hidden text-sm">${list}</div>
    <div class="${card} overflow-x-auto hidden sm:block"><table class="w-full text-sm text-left">
      <thead><tr class="text-xs text-gray-500 dark:text-gray-400"><th class="pb-2 pr-3 font-medium">Subscription</th><th class="pb-2 pr-3 font-medium">Price</th><th class="pb-2 pr-3 font-medium">Cycle</th><th class="pb-2 pr-3 font-medium">On sub card</th><th class="pb-2 font-medium">Switch task due</th></tr></thead>
      <tbody>${body}</tbody></table></div>`;
  }

  function dialog() {
    if (!S.dialog) return '';
    const f = S.form;
    const cur = S.editId && S.data && S.data.rows.find((r) => r.id === S.editId);
    const gone = !!(cur && cur.status === 'cancelled');
    return `<div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" data-act="backdrop">
      <form data-form="add" class="w-full max-w-md ${card} space-y-3" role="dialog" aria-modal="true" aria-labelledby="subs-add-h">
        <h3 id="subs-add-h" class="text-lg font-bold">${S.editId ? 'Edit subscription' : 'Add subscription'}</h3>
        <label class="block text-sm">Name<input class="${input} mt-1" data-f="name" maxlength="100" required autocomplete="off" value="${esc(f.name)}"></label>
        ${!S.editId || f.wasToFind ? `<label class="flex items-center gap-2 text-sm min-h-[44px]"><input type="checkbox" data-f="toFind" class="h-5 w-5"${f.toFind ? ' checked' : ''}> Still to find (no price yet)</label>` : ''}
        ${f.toFind && !f.wasToFind ? '' : `<label class="block text-sm">Price (optional)<input class="${input} mt-1" data-f="price" type="number" inputmode="decimal" min="0" step="0.01" placeholder="leave blank if unknown" value="${esc(f.price)}"></label>
        <label class="block text-sm">Cycle<select class="${input} mt-1" data-f="cycle"><option value="monthly"${f.cycle === 'monthly' ? ' selected' : ''}>Monthly</option><option value="yearly"${f.cycle === 'yearly' ? ' selected' : ''}>Yearly</option></select></label>
        <label class="block text-sm">Next renewal (optional)<input class="${input} mt-1" data-f="renewsOn" type="date" value="${esc(f.renewsOn)}"></label>`}
        <label class="block text-sm">Notes (optional)<textarea class="${input} mt-1" data-f="notes" maxlength="500" rows="2">${esc(f.notes)}</textarea></label>
        <label class="flex items-center gap-2 text-sm min-h-[44px]"><input type="checkbox" data-f="business" class="h-5 w-5"${f.business ? ' checked' : ''}> Business (Fiverr tools)</label>
        ${S.editId && !gone && !f.toFind ? `<label class="flex items-center gap-2 text-sm min-h-[44px]"><input type="checkbox" data-f="onCard" class="h-5 w-5"${f.onCard ? ' checked' : ''}> On the subscription card</label>` : ''}
        ${S.formErr ? `<div class="bg-rose-500/10 text-rose-500 border border-rose-500/30 rounded-xl px-3 py-2 text-sm">${esc(S.formErr)}</div>` : ''}
        <div class="flex gap-2 flex-wrap items-center">
          ${S.editId ? `<div class="flex gap-2 mr-auto"><button type="button" class="${ghost}" data-act="${gone ? 'restore' : 'cancel-sub'}"${S.busy ? ' disabled' : ''}>${gone ? 'Restore' : 'Cancel subscription'}</button><button type="button" class="${btn} bg-rose-500/15 text-rose-500 hover:bg-rose-500/30" data-act="delete"${S.busy ? ' disabled' : ''}>Delete</button></div>` : ''}
          <button type="button" class="${ghost}" data-act="cancel">Close</button><button type="submit" class="${primary}"${S.busy ? ' disabled' : ''}>Save</button></div>
      </form></div>`;
  }

  function confirmDialog() {
    const c = S.confirm; if (!c) return '';
    return `<div class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50" data-act="backdrop-confirm">
      <div class="w-full max-w-md ${card} space-y-3" role="dialog" aria-modal="true" aria-labelledby="subs-confirm-h">
        <h3 id="subs-confirm-h" class="text-lg font-bold">${c.kind === 'delete' ? 'Delete subscription' : 'Mark as on the card'}</h3>
        <p class="text-sm">${c.kind === 'delete' ? `Delete ${esc(c.name)}? This removes the row and its tasks. It can't be undone.` : `Mark ${esc(c.name)} as on the subscription card? This checks off its switch task and updates the autopay task.`}</p>
        ${S.confirmErr ? `<div class="bg-rose-500/10 text-rose-500 border border-rose-500/30 rounded-xl px-3 py-2 text-sm">${esc(S.confirmErr)}</div>` : ''}
        <div class="flex gap-2 justify-end"><button type="button" class="${ghost}" data-act="confirm-cancel">Cancel</button><button type="button" class="${primary}" data-act="confirm-ok"${S.busy ? ' disabled' : ''}>${c.kind === 'delete' ? 'Delete' : 'Confirm'}</button></div>
      </div></div>`;
  }

  function render() {
    const el = root(); if (!el) return;
    // Keep the dialog's typed text across re-renders (focus is restored below).
    const d = S.data;
    el.innerHTML = `<div class="space-y-4 max-w-4xl">
      <div class="flex items-center justify-between gap-3 flex-wrap"><h2 class="text-xl font-bold">Subscriptions</h2><div class="flex gap-2 flex-wrap"><button class="${ghost}" data-act="add" data-find="1">Add one to find</button><button class="${primary}" data-act="add">Add subscription</button></div></div>
      ${S.err ? `<div class="bg-rose-500/10 text-rose-500 border border-rose-500/30 rounded-xl px-3 py-2 text-sm">${esc(S.err)}</div>` : ''}
      ${S.msg ? `<div class="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 rounded-xl px-3 py-2 text-sm">${S.msg}</div>` : ''}
      ${d ? strip(d.settings) + cards(d.totals) + table(d.rows) : '<div class="text-sm text-gray-500">Loading&hellip;</div>'}
    </div>${dialog()}${settingsDialog()}${confirmDialog()}`;
  }

  async function load() {
    try { S.data = await api(); S.err = ''; } catch (e) { S.err = e.message; }
    render();
  }

  function onClick(e) {
    const a = e.target.closest('[data-act]'); if (!a) return;
    const act = a.dataset.act;
    if (act === 'add') { S.dialog = true; S.editId = null; S.form = { name: '', price: '', cycle: 'monthly', notes: '', onCard: false, toFind: a.dataset.find === '1', renewsOn: '', business: false }; S.formErr = ''; render(); const n = root().querySelector('[data-f="name"]'); if (n) n.focus(); }
    else if (act === 'edit') {
      const row = S.data && S.data.rows.find((r) => r.id === a.dataset.id); if (!row) return;
      S.dialog = true; S.editId = row.id; S.formErr = '';
      S.form = { name: row.name, price: row.price == null ? '' : String(row.price), cycle: row.cycle, notes: row.notes || '', onCard: !!row.onCard, wasOnCard: !!row.onCard, toFind: !!row.toFind, wasToFind: !!row.toFind, renewsOn: row.renewsOn || '', business: !!row.business };
      render(); const n = root().querySelector('[data-f="name"]'); if (n) n.focus();
    }
    else if (act === 'settings') {
      const st = S.data && S.data.settings; if (!st) return;
      S.settingsOpen = true; S.settingsErr = ''; S.settingsForm = { cardArrival: st.cardArrival, cap: String(st.cap) }; render();
      const n = root().querySelector('[data-sf="cardArrival"]'); if (n) n.focus();
    }
    else if (act === 'settings-close' || (act === 'backdrop-settings' && e.target === a)) { S.settingsOpen = false; render(); }
    else if (act === 'cancel' || (act === 'backdrop' && e.target === a)) { S.dialog = false; render(); }
    else if (act === 'oncard') {
      const row = S.data && S.data.rows.find((r) => r.id === a.dataset.id); if (!row) return;
      S.confirm = { id: row.id, name: row.name }; S.confirmErr = ''; render();
      const ok = root().querySelector('[data-act="confirm-ok"]'); if (ok) ok.focus();
    }
    else if (act === 'confirm-cancel' || (act === 'backdrop-confirm' && e.target === a)) { S.confirm = null; render(); }
    else if (act === 'confirm-ok') doConfirmed();
    else if (act === 'cancel-sub' || act === 'restore') doRowAction(act === 'restore' ? 'restore' : 'cancel');
    else if (act === 'delete') {
      const row = S.data && S.data.rows.find((r) => r.id === S.editId); if (!row) return;
      S.confirm = { id: row.id, name: row.name, kind: 'delete' }; S.confirmErr = ''; render();
      const ok = root().querySelector('[data-act="confirm-ok"]'); if (ok) ok.focus();
    }
  }
  function onInput(e) { const sf = e.target.dataset && e.target.dataset.sf; if (sf) { S.settingsForm[sf] = e.target.value; return; } const f = e.target.dataset && e.target.dataset.f; if (!f) return; S.form[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (f === 'toFind') { render(); const c = root().querySelector('[data-f="toFind"]'); if (c) c.focus(); } }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    if (S.confirm) { S.confirm = null; render(); }
    else if (S.settingsOpen) { S.settingsOpen = false; render(); }
    else if (S.dialog) { S.dialog = false; render(); }
  }
  async function doRowAction(kind) {
    if (S.busy || !S.editId) return;
    const row = S.data && S.data.rows.find((r) => r.id === S.editId); if (!row) return;
    S.busy = true; S.formErr = ''; render();
    try {
      const r = await api({ method: 'POST', path: '/' + encodeURIComponent(row.id) + '/' + kind });
      S.dialog = false; S.editId = null; S.busy = false; S.err = '';
      S.msg = `${kind === 'cancel' ? 'Cancelled' : 'Restored'} ${esc(row.name)}. Autopay is now ${money(r.totals.autopay)}.`;
      await load();
      return;
    } catch (err) { S.formErr = err.message; }
    S.busy = false; render();
  }
  async function doConfirmed() {
    if (S.busy || !S.confirm) return;
    const c = S.confirm;
    S.busy = true; S.confirmErr = ''; render();
    try {
      const del = c.kind === 'delete';
      const r = del ? await api({ method: 'DELETE', path: '/' + encodeURIComponent(c.id) }) : await api({ method: 'POST', path: '/' + encodeURIComponent(c.id) + '/on-card' });
      S.confirm = null; S.busy = false; S.err = '';
      if (del) { S.dialog = false; S.editId = null; }
      S.msg = del ? `Deleted ${esc(c.name)}. Autopay is now ${money(r.totals.autopay)}.` : `Marked ${esc(c.name)} on the card. Autopay is now ${money(r.totals.autopay)}.`;
      await load();
      return;
    } catch (err) { S.confirmErr = err.message; }
    S.busy = false; render();
  }
  async function onSubmit(e) {
    if (e.target.matches('[data-form="settings"]')) {
      e.preventDefault();
      if (S.busy) return;
      S.busy = true; S.settingsErr = '';
      try {
        const r = await api({ method: 'PATCH', path: '/settings', body: { cardArrival: S.settingsForm.cardArrival, cap: S.settingsForm.cap } });
        S.settingsOpen = false; S.busy = false; S.err = '';
        S.msg = `Saved. Card arrives ${esc(dateLabel(r.settings.cardArrival))}` + (r.movedTasks ? `; moved ${r.movedTasks} switch task${r.movedTasks > 1 ? 's' : ''}.` : '.');
        await load();
        return;
      } catch (err) { S.settingsErr = err.message; }
      S.busy = false; render();
      return;
    }
    if (!e.target.matches('[data-form="add"]')) return;
    e.preventDefault();
    if (S.busy) return;
    S.busy = true; S.formErr = '';
    try {
      if (S.editId) {
        const body = { name: S.form.name, price: S.form.price === '' ? null : S.form.price, cycle: S.form.cycle, notes: S.form.notes, renewsOn: S.form.renewsOn || null, business: !!S.form.business };
        if (S.form.wasToFind) body.toFind = S.form.toFind && S.form.price === '';   // a price (or unticking) turns it into a normal row
        else if (S.form.onCard !== S.form.wasOnCard) body.onCard = S.form.onCard;
        const r = await api({ method: 'PATCH', path: '/' + encodeURIComponent(S.editId), body });
        S.dialog = false; S.editId = null; S.err = ''; S.busy = false;
        S.msg = `Saved ${esc(r.row.name)}. Autopay is now ${money(r.totals.autopay)}.`;
        await load();
        return;
      }
      const r = await api({ method: 'POST', body: S.form.toFind ? { name: S.form.name, toFind: true, business: !!S.form.business } : { business: !!S.form.business, name: S.form.name, price: S.form.price === '' ? null : S.form.price, cycle: S.form.cycle, renewsOn: S.form.renewsOn || undefined } });
      S.dialog = false;
      S.msg = r.tasks.length ? `Added ${esc(r.row.name)}. Created task${r.tasks.length > 1 ? 's' : ''}: ` + r.tasks.map((t) => `${esc(t.name)} (due ${esc(dateLabel(t.dueDate))})`).join('; ') : `Added ${esc(r.row.name)} to find. No tasks yet.`;
      S.err = '';
      S.busy = false;
      await load();
      return;
    } catch (err) { S.formErr = err.message; }
    S.busy = false; render();
    const n = root().querySelector('[data-f="name"]'); if (n) n.focus();
  }

  let wired = false;
  function show() {
    const el = root(); if (!el) return;
    if (!wired) { wired = true; el.addEventListener('click', onClick); el.addEventListener('input', onInput); el.addEventListener('change', onInput); el.addEventListener('keydown', onKey); el.addEventListener('submit', onSubmit); }
    S.msg = '';
    render(); load();
  }
  window.AdaSubscriptions = { show };
})();
