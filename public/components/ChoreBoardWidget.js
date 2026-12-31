// The shared chore board on Home (fb-1798667828038; Plan — Shared Chore Board, Alex 2026-12-30).
// <ada-chore-board> sits in HomeView's Chores section, directly above Today (the tasks), for admin and 303 accounts.
// HomeView calls load(); the server (src/chore-board.js) decides everything: today's picks, claims, hiding.
// Each row has Claim and Complete. A claimed chore is the only row, with Complete and an Unclaim link. Create chore
// (bottom corner) adds a chore for both people; it joins the board from the next day.
// No shadow DOM: it uses ada-home's h-* classes. DOM is built with textContent only.
(function () {
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function button(text, cls) { const b = el('button', cls, text); b.type = 'button'; return b; }
  function dueText(r) {
    if (r.late) return 'Overdue';
    if (r.due) return 'Due today';
    return r.repeating ? (r.frequency || 'Repeats') : '';
  }

  class ChoreBoard extends HTMLElement {
    connectedCallback() {
      if (this.r) return;
      const r = this.r = {};
      r.err = el('p', 'h-note'); r.err.setAttribute('role', 'alert'); r.err.hidden = true;
      r.sum = el('p', 'h-sum'); r.sum.setAttribute('aria-live', 'polite');
      r.rows = el('ul', 'h-rows');
      r.foot = el('div', 'h-actions');
      r.add = button('Create chore');
      r.foot.append(r.add);
      r.form = el('form', 'h-form'); r.form.hidden = true;
      const name = el('label', 'h-field', 'Chore'); r.name = el('input'); r.name.maxLength = 200; r.name.required = true; name.append(r.name);
      const due = el('label', 'h-field', 'Due date (optional)'); r.due = el('input'); r.due.type = 'date'; due.append(r.due);
      r.ferr = el('p', 'h-note'); r.ferr.setAttribute('role', 'alert'); r.ferr.hidden = true;
      const acts = el('div', 'h-actions');
      r.cancel = button('Cancel'); r.save = el('button', 'go', 'Add chore'); r.save.type = 'submit';
      acts.append(r.cancel, r.save);
      r.form.append(name, due, r.ferr, acts);
      r.note = el('p', 'h-note'); r.note.setAttribute('role', 'status'); r.note.hidden = true;
      this.append(r.err, r.sum, r.rows, r.note, r.form, r.foot);
      r.add.onclick = () => this.openForm(true);
      r.cancel.onclick = () => this.openForm(false);
      r.form.onsubmit = (e) => { if (e && e.preventDefault) e.preventDefault(); return this.create(); };
      if (this.pendingLoad) this.load();
    }

    async load() {
      if (!this.r) { this.pendingLoad = true; return; }
      try {
        const res = await fetch('/api/chores/board');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        this.showError('');
        this.draw(await res.json());
      } catch (e) {
        this.r.sum.textContent = '';
        this.r.rows.replaceChildren();
        this.showError('Chores didn’t load.');
      }
    }

    showError(text) { this.r.err.textContent = text || ''; this.r.err.hidden = !text; }

    draw(board) {
      const r = this.r;
      const rows = (board && board.rows) || [];
      if (board && board.hidden) r.sum.textContent = 'Done for today. New chores at midnight.';
      else if (board && board.claimed) r.sum.textContent = 'Your chore';
      else r.sum.textContent = rows.length ? (rows.length === 1 ? '1 chore for today' : rows.length + ' chores for today') : 'No chores today';
      r.rows.replaceChildren(...rows.map(c => this.row(c, !!(board && board.claimed === c.id))));
    }

    row(c, claimed) {
      const li = el('li');
      const box = el('div', 'h-chore');
      box.append(el('span', 'h-chore-name', c.name));
      const meta = dueText(c);
      if (meta) box.append(el('span', c.late ? 'h-late' : 'h-chore-meta', meta));
      const acts = el('div', 'h-actions');
      const done = button('Complete', 'go');
      done.setAttribute('aria-label', 'Complete ' + c.name);
      done.onclick = () => this.act(c.id, 'complete');
      if (claimed) {
        const un = button('Unclaim', 'h-link');
        un.onclick = () => this.act(c.id, 'unclaim');
        acts.append(un, done);
      } else {
        const take = button('Claim');
        take.setAttribute('aria-label', 'Claim ' + c.name);
        take.onclick = () => this.act(c.id, 'claim');
        acts.append(take, done);
      }
      box.append(acts);
      li.append(box);
      return li;
    }

    async act(id, action) {
      if (this.busy) return;
      this.busy = true;
      try {
        const res = await fetch('/api/chores/' + encodeURIComponent(id) + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const data = await res.json().catch(() => ({}));
        if (data && data.board) this.draw(data.board);
        this.showError(res.ok ? '' : ((data && data.error) || 'That didn’t work. Try again.'));
        if (res.ok && action === 'complete') document.dispatchEvent(new CustomEvent('ada-chore-done', { detail: { id } }));
      } catch (e) {
        this.showError('That didn’t work. Check the connection and try again.');
      } finally { this.busy = false; }
    }

    openForm(open) {
      const r = this.r;
      r.form.hidden = !open;
      r.foot.hidden = open;
      r.note.hidden = true;
      r.ferr.hidden = true;
      if (open) { r.name.value = ''; r.due.value = ''; if (r.name.focus) r.name.focus(); }
    }

    async create() {
      const r = this.r;
      const name = String(r.name.value || '').trim();
      if (!name) { r.ferr.textContent = 'Give the chore a name.'; r.ferr.hidden = false; return; }
      r.save.disabled = true;
      try {
        const res = await fetch('/api/chores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, dueDate: r.due.value || null }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { r.ferr.textContent = (data && data.error) || 'Couldn’t add the chore.'; r.ferr.hidden = false; return; }
        this.openForm(false);
        if (data.board) this.draw(data.board);
        r.note.textContent = 'Added “' + name + '”. It joins the board from tomorrow.';
        r.note.hidden = false;
      } catch (e) {
        r.ferr.textContent = 'Couldn’t add the chore. Check the connection.'; r.ferr.hidden = false;
      } finally { r.save.disabled = false; }
    }
  }

  if (!customElements.get || !customElements.get('ada-chore-board')) customElements.define('ada-chore-board', ChoreBoard);
})();
