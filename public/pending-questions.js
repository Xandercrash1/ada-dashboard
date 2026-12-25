/* Unanswered project questions (dash.ask): count badge on the Projects tab and a link in agent chat.
 * Admin only; the endpoint answers 403 for others, in which case nothing is shown. */
(function () {
  'use strict';
  function setBadges(total) {
    ['tab-btn-projects', 'mob-btn-projects'].forEach(function (id) {
      var btn = document.getElementById(id);
      if (!btn) return;
      var b = btn.querySelector('.pending-q-badge');
      if (!total) { if (b) b.remove(); return; }
      if (!b) {
        b = document.createElement('span');
        b.className = 'pending-q-badge px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-black';
        btn.appendChild(b);
      }
      b.textContent = String(total);
      b.title = total + ' unanswered question' + (total === 1 ? '' : 's');
    });
  }
  function setLink(data) {
    var a = document.getElementById('pending-questions-link');
    if (!a) return;
    if (!data.total) { a.classList.add('hidden'); return; }
    var first = data.items[0];
    a.textContent = data.total + ' question' + (data.total === 1 ? '' : 's') + ' waiting';
    a.href = first ? '/project-dash.html?project=' + encodeURIComponent(first.slug) : '#projects';
    a.classList.remove('hidden');
  }
  async function refresh() {
    try {
      var r = await fetch('/api/projects/dash/pending', { credentials: 'same-origin' });
      if (!r.ok) return;
      var data = await r.json();
      if (!data || typeof data.total !== 'number') return;
      setBadges(data.total);
      setLink(data);
    } catch (e) { /* ignore; try again next time */ }
  }
  window.AdaPendingQuestions = { refresh: refresh };
  document.addEventListener('DOMContentLoaded', refresh);
  if (document.readyState !== 'loading') refresh();
  setInterval(refresh, 120000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
})();
