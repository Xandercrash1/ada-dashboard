// The Home tab (Alex, 2026-11-04): one fixed page for every account, replacing the widget grid.
// Today is per user and Admin is admin only. Both rest on the server's role wall, not on this
// file: /api/todo filters to the user's own tasks, and /api/agenda, /api/system and /api/feedback
// answer 403 for a pages account, so those calls are only made for admins.
const TZ = 'America/New_York';
const MAX_TASKS = 5;
const STALE_MS = 30000;
const PHOTO_MS = 120000;
const WHEEL_MS = 250;   // a trackpad fires many wheel events per swipe
const PHOTO_HOVER_MS = 400;   // pointer must rest on the photo this long before the wheel flips photos
const PHOTO_PAUSE_MS = 250;   // ...and the wheel must have been quiet this long (lets page scrolling and momentum carry through)
const IMAGE_RE = /\.(jpe?g|png|webp|gif|avif)$/i;

const STYLE = `
ada-home [hidden] { display: none !important; }
ada-home { display: block; max-width: 60rem; margin: 0 auto; --h-muted: rgba(226, 232, 240, .65); --h-line: rgba(255, 255, 255, .1); --h-link: #818cf8; --h-surface: rgba(255, 255, 255, .04); --h-ok: #6ee7a8; --h-warn: #fbbf24; }
[data-theme="light"] ada-home { --h-muted: #64748b; --h-line: rgba(0, 0, 0, .1); --h-link: #4f46e5; --h-surface: rgba(0, 0, 0, .03); --h-ok: #15803d; --h-warn: #b45309; }
ada-home .h-wrap { display: grid; gap: 32px; padding-bottom: 32px; }
ada-home h1 { margin: 0; font-size: 1.75rem; line-height: 1.2; font-weight: 700; letter-spacing: -.015em; }
ada-home .h-sub { margin: 4px 0 0; color: var(--h-muted); }
ada-home .h-cols { display: grid; gap: 32px; }
@media (min-width: 760px) { ada-home .h-cols { grid-template-columns: 1fr 1fr; align-items: start; } }
@media (max-width: 759px) {
  ada-home .h-cols { display: contents; }
  ada-home section[aria-labelledby="h-today"] { order: 0; }
  ada-home section[aria-labelledby="h-pages"] { order: 1; }
  ada-home section[aria-labelledby="h-house"] { order: 2; }
  ada-home section[aria-labelledby="h-admin"] { order: 3; }
}
ada-home section { display: grid; gap: 12px; min-width: 0; }
ada-home h2 { margin: 0; font-size: .75rem; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--h-muted); }
ada-home .h-sum { margin: 0; font-size: 1.25rem; font-weight: 600; font-variant-numeric: tabular-nums; }
ada-home .h-note { margin: 0; color: var(--h-muted); }
ada-home ul { list-style: none; margin: 0; padding: 0; }
ada-home .h-rows li { border-top: 1px solid var(--h-line); }
ada-home .h-rows li:last-child { border-bottom: 1px solid var(--h-line); }
ada-home .h-task { display: flex; align-items: center; gap: 12px; min-height: 48px; padding-block: 6px; cursor: pointer; }
ada-home .h-task input { width: 20px; height: 20px; flex: none; margin: 0; accent-color: var(--h-link); }
ada-home .h-task span { min-width: 0; overflow-wrap: anywhere; }
ada-home .h-task input:checked + span { color: var(--h-muted); text-decoration: line-through; }
ada-home .h-late { flex: none; margin-left: auto; font-size: .8125rem; color: var(--h-warn); }
ada-home .h-chore { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-height: 48px; padding-block: 8px; }
ada-home .h-chore-name { flex: 1 1 10rem; min-width: 0; overflow-wrap: anywhere; }
ada-home .h-chore-meta { flex: none; font-size: .8125rem; color: var(--h-muted); }
ada-home .h-chore .h-late { margin-left: 0; }
ada-home .h-chore .h-actions { margin-left: auto; }
ada-home .h-chore .h-link { min-height: 44px; }
ada-home ada-chore-board { display: grid; gap: 12px; }
ada-home ada-chore-board > .h-actions { justify-content: flex-end; }
ada-home .h-event { display: flex; gap: 12px; align-items: baseline; min-height: 48px; padding-block: 12px; }
ada-home .h-event time { flex: none; min-width: 4.5rem; width: auto; white-space: nowrap; color: var(--h-muted); font-size: .875rem; font-variant-numeric: tabular-nums; }
ada-home .h-event .h-who { flex: none; margin-left: auto; color: var(--h-muted); font-size: .75rem; }
ada-home .h-event span { min-width: 0; overflow-wrap: anywhere; }
ada-home .h-event { flex-wrap: wrap; }
ada-home .h-event .h-edit { display: flex; gap: 8px; margin-left: auto; }
ada-home .h-form { display: grid; gap: 12px; }
ada-home .h-form label.h-field { display: grid; gap: 4px; font-size: .875rem; }
ada-home .h-form .h-field input { box-sizing: border-box; width: 100%; min-height: 40px; padding: 0 10px; border: 1px solid var(--h-line); border-radius: 8px; background: var(--h-surface); color: inherit; font: inherit; font-size: max(16px, 1rem); }
ada-home .h-form .h-times { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
ada-home .h-link { justify-self: start; min-height: 40px; padding: 0 4px; border: 0; background: none; color: var(--h-link); font-weight: 600; text-decoration: underline; cursor: pointer; }
ada-home .h-notice-title { margin: 0; font-weight: 600; }
ada-home .h-notice { margin: 0; overflow-wrap: anywhere; }
ada-home figure { margin: 0; display: grid; gap: 6px; }
ada-home .h-photo { display: block; width: 100%; padding: 0; border: 0; background: none; color: inherit; cursor: pointer; touch-action: pan-y; }
ada-home .h-photo img { display: block; width: auto; height: auto; max-width: 100%; max-height: 70vh; border-radius: 10px; }
@media (max-width: 759px) { ada-home .h-photo img { max-height: 45vh; } }
ada-home .h-photo span { display: block; padding: 16px 0; text-align: left; font-weight: 600; color: var(--h-link); }
ada-home figcaption { font-size: .875rem; color: var(--h-muted); }
ada-home dialog { width: min(24rem, calc(100vw - 32px)); box-sizing: border-box; padding: 20px; border: 1px solid var(--h-line); border-radius: 12px; background: var(--card); color: var(--text); }
ada-home dialog::backdrop { background: rgba(0, 0, 0, .6); }
ada-home dialog h3 { margin: 0 0 6px; font-size: 1.125rem; font-weight: 700; }
ada-home dialog p { margin: 0 0 16px; }
ada-home .h-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
ada-home .h-actions button { min-height: 44px; padding: 0 16px; border-radius: 8px; border: 1px solid var(--h-line); background: var(--h-surface); color: inherit; font-weight: 600; cursor: pointer; }
ada-home .h-actions button.go { background: var(--h-link); border-color: var(--h-link); color: var(--bg); }
ada-home .h-actions button.h-apart { margin-left: 24px; }
ada-home .h-idea { min-height: 44px; padding: 0; border: 0; background: none; color: inherit; font: inherit; font-weight: 700; text-align: left; overflow-wrap: anywhere; cursor: pointer; }
ada-home .h-full { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: .875rem; }
ada-home .h-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr)); gap: 8px; }
ada-home .h-tile { display: block; box-sizing: border-box; text-decoration: none; min-height: 56px; padding: 8px 14px; text-align: left; font-weight: 500; overflow-wrap: anywhere; border-radius: 10px; border: 1px solid var(--h-line); background: var(--h-surface); color: inherit; cursor: pointer; }
ada-home .h-tile:hover { border-color: var(--h-link); }
ada-home .h-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 12px 0; border-block: 1px solid var(--h-line); }
ada-home .h-pill { font-size: .875rem; font-weight: 600; color: var(--h-ok); }
ada-home .h-pill.warn { color: var(--h-warn); }
ada-home .h-status .h-link { margin-left: auto; }
ada-home .h-dec { display: grid; gap: 8px; width: 100%; min-width: 0; padding-block: 12px; }
ada-home .h-dec textarea { box-sizing: border-box; width: 100%; min-height: 88px; padding: 10px; border: 1px solid var(--h-line); border-radius: 8px; background: var(--h-surface); color: inherit; font: inherit; resize: vertical; }
ada-home .h-dec .h-actions button { min-height: 48px; }
@media (max-width: 759px) { ada-home .h-dec .h-actions button { flex: 1 1 100%; } }
ada-home .h-dec-in { animation: h-dec-in .25s ease-out; }
@keyframes h-dec-in { from { opacity: 0; transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) { ada-home .h-dec-in { animation: none; } }
/* Talk it over (fb-1798005618388): a bottom sheet on phones, a side panel on desktop. */
.h-talk-back { position: fixed; inset: 0; z-index: 1300; background: rgba(0, 0, 0, .45); }
.h-talk { position: fixed; z-index: 1301; left: 0; right: 0; bottom: 0; max-height: calc(100vh - env(safe-area-inset-top, 0px) - 56px); max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 56px); overflow: hidden; display: grid; grid-template-rows: auto 1fr auto auto auto; gap: 8px; box-sizing: border-box; padding: 16px 16px max(16px, env(safe-area-inset-bottom, 0px)); border-radius: 16px 16px 0 0; border: 1px solid var(--h-line); background: var(--bg); color: var(--text); box-shadow: 0 -8px 32px rgba(0, 0, 0, .35); }
@media (min-width: 760px) { .h-talk { left: auto; top: 0; width: 26rem; max-height: none; border-radius: 0; box-shadow: -8px 0 32px rgba(0, 0, 0, .35); } .h-talk-back { background: rgba(0, 0, 0, .25); } }
.h-talk [hidden] { display: none !important; }
.h-talk-head { display: flex; align-items: flex-start; gap: 8px; }
.h-talk-head h2 { flex: 1; margin: 0; font-size: 1rem; font-weight: 600; overflow-wrap: anywhere; text-transform: none; letter-spacing: 0; color: inherit; }
.h-talk-log { overflow-y: auto; min-height: 6rem; display: grid; align-content: start; gap: 8px; overscroll-behavior: contain; }
.h-talk-msg { margin: 0; padding: 8px 12px; border-radius: 12px; white-space: pre-wrap; overflow-wrap: anywhere; max-width: 85%; background: var(--h-surface); border: 1px solid var(--h-line); }
.h-talk-msg.alex { justify-self: end; background: var(--h-link); border-color: var(--h-link); color: var(--bg); }
.h-talk-msg.error, .h-talk-msg.wait { justify-self: center; background: none; border: none; color: var(--h-muted); font-size: .875rem; }
.h-talk-prop { display: grid; gap: 6px; padding: 12px; border-radius: 12px; border: 1px solid var(--h-link); }
.h-talk-prop p { margin: 0; overflow-wrap: anywhere; }
.h-talk textarea { box-sizing: border-box; width: 100%; min-height: 64px; padding: 10px; border: 1px solid var(--h-line); border-radius: 8px; background: var(--h-surface); color: inherit; font: inherit; resize: vertical; }
.h-talk button { min-height: 44px; padding: 0 16px; border-radius: 8px; border: 1px solid var(--h-line); background: var(--h-surface); color: inherit; font-weight: 600; cursor: pointer; }
.h-talk button.go { background: var(--h-link); border-color: var(--h-link); color: var(--bg); }
.h-talk button:disabled { opacity: .6; cursor: default; }
.h-talk .h-talk-x { min-width: 44px; padding: 0; font-size: 1.25rem; }
.h-talk .h-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.h-talk-note { margin: 0; color: var(--h-muted); font-size: .875rem; }
.h-talk button:focus-visible, .h-talk textarea:focus-visible { outline: 3px solid var(--h-link); outline-offset: 2px; }
ada-home button:focus-visible, ada-home input:focus-visible, ada-home textarea:focus-visible { outline: 3px solid var(--h-link); outline-offset: 2px; }
`;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

// A time from the server as epoch ms, whether it came as an ISO string or a number of ms (NaN if neither).
function timeMs(t) {
  if (typeof t === 'number') return t;
  if (typeof t === 'string' && t.trim()) return /^\d+$/.test(t.trim()) ? Number(t.trim()) : Date.parse(t);
  return NaN;
}
// 'alerts feed down since Tue 3 PM, last good 2h ago' (times in New York, like the rest of Home).
function feedLine(c, now) {
  const ago = ms => {
    const m = Math.max(0, Math.round(ms / 60000));
    return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
  };
  const since = t => new Date(t).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const down = timeMs(c.downSince), ok = timeMs(c.lastOkAt);
  return `${String(c.source || 'a feed')} down${Number.isFinite(down) ? ' since ' + since(down) : ''}, `
    + (Number.isFinite(ok) ? 'last good ' + ago(now - ok) : 'no good reading yet');
}

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ': HTTP ' + res.status);
  return res.json();
}

function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

class HomeView extends HTMLElement {
  connectedCallback() {
    if (!document.getElementById('ada-home-style')) {
      const s = el('style', '', STYLE);
      s.id = 'ada-home-style';
      document.head.append(s);
    }
    this.loadedAt = 0;
    this.tasks = null;
    this.doneIds = new Set();
    this.events = [];
    this.innerHTML = `<div class="h-wrap">
      <header><h1 data-r="hello"></h1><p class="h-sub" data-r="date"></p></header>
      <p class="h-note" data-r="feeds" role="status" hidden></p>
      <section aria-labelledby="h-props" data-r="props" hidden><h2 id="h-props">Proposals</h2>
        <p class="h-sum" data-r="psum"></p>
        <ul class="h-rows" data-r="prows"></ul>
        <p class="h-sum" data-r="pbuild" aria-live="polite" hidden></p>
      </section>
      <section aria-labelledby="h-dep" data-r="dep" hidden><h2 id="h-dep">Ready to deploy</h2>
        <p class="h-sum" data-r="dsm" aria-live="polite"></p>
        <ul class="h-rows" data-r="dprows"></ul>
      </section>
      <section aria-labelledby="h-dec" data-r="dec" hidden><h2 id="h-dec" data-r="dhead">Needs your decision</h2>
        <p class="h-sum" data-r="dsum" aria-live="polite"></p>
        <ul class="h-rows" data-r="drows"></ul>
      </section>
      <section aria-labelledby="h-od" data-r="od" hidden><h2 id="h-od">Oldest overdue task</h2>
        <p class="h-sum" data-r="odname"></p>
        <p class="h-note" data-r="odmeta"></p>
        <div class="h-actions" data-r="odacts"></div>
      </section>
      <section aria-labelledby="h-kitchen" data-r="kitchen" hidden><h2 id="h-kitchen">Kitchen</h2>
        <p class="h-sum" data-r="ksum"></p>
        <ul class="h-rows" data-r="krows"></ul>
        <button type="button" class="h-link" data-r="kopen">Open Kitchen</button>
      </section>
      <section aria-labelledby="h-meals" data-r="meals" hidden><h2 id="h-meals">Today's meals</h2>
        <ul class="h-rows" data-r="mrows"></ul>
        <button type="button" class="h-link" data-r="mopen">Open meal plan</button>
      </section>
      <section aria-labelledby="h-chores" data-r="chores" hidden><h2 id="h-chores">Chores</h2><ada-chore-board data-r="chboard"></ada-chore-board></section>
      <div class="h-cols">
        <section aria-labelledby="h-today"><h2 id="h-today">Today</h2>
          <p class="h-sum" data-r="sum" aria-live="polite"></p>
          <button type="button" class="h-link" data-r="retry" hidden>Try again</button>
          <ul class="h-rows" data-r="tasks"></ul>
          <button type="button" class="h-link" data-r="all" hidden></button>
          <p class="h-note" data-r="enote" role="status" hidden>Events didn’t load.</p>
          <button type="button" class="h-link" data-r="eretry" hidden>Try again</button>
          <ul class="h-rows" data-r="events" hidden></ul>
          <button type="button" class="h-link" data-r="eadd" hidden>Add event</button>
          <button type="button" class="h-link" data-r="emore">Show upcoming events</button>
          <dialog data-r="edlg" aria-labelledby="h-ev">
            <h3 id="h-ev" data-r="etitle"></h3>
            <form class="h-form" data-r="eform">
              <label class="h-field">Title<input name="title" maxlength="200" required></label>
              <label class="h-field">Date<input name="date" type="date" required></label>
              <label><input name="allDay" type="checkbox"> All day</label>
              <div class="h-times" data-r="etimes"><label class="h-field">Starts<input name="start" type="time" required></label><label class="h-field">Ends<input name="end" type="time"></label></div>
              <label class="h-field">Location<input name="location" maxlength="200"></label>
              <div>Share with<div class="flex flex-wrap gap-1.5" data-r="eshare"></div></div>
              <p class="h-note" role="alert" data-r="eerr" hidden></p>
              <div class="h-actions"><button type="button" data-r="eno">Cancel</button><button type="submit" class="go" data-r="esave">Save</button></div>
            </form>
          </dialog>
        </section>
        <section aria-labelledby="h-house" data-r="house" hidden><h2 id="h-house">House</h2>
          <p class="h-notice-title" data-r="ntitle" hidden></p>
          <p class="h-notice" data-r="ntext" hidden></p>
          <button type="button" class="h-link" data-r="nedit" hidden>Edit announcement</button>
          <figure>
            <button type="button" class="h-photo" data-r="pick" aria-label="Add photos">
              <img data-r="img" alt="A shared house photo" hidden><span data-r="empty">Add the first photo</span>
            </button>
            <figcaption data-r="pcap" aria-live="polite" hidden></figcaption>
            <input type="file" data-r="file" accept="image/*" multiple hidden>
            <dialog data-r="ask" aria-labelledby="h-ask">
              <h3 id="h-ask">Add a photo?</h3>
              <p>Everyone with an account will see it on the homepage.</p>
              <div class="h-actions"><button type="button" data-r="ano">Cancel</button><button type="button" class="go" data-r="ago">Choose photos</button></div>
            </dialog>
          </figure>
        </section>
      </div>
      <section aria-labelledby="h-pages" data-r="pages"><h2 id="h-pages">Your pages</h2><div class="h-tiles" data-r="tiles"></div></section>
      <section aria-labelledby="h-admin" data-r="admin" hidden><h2 id="h-admin">Admin</h2><div class="h-status" data-r="status"></div></section>
    </div>`;
    this.r = {};
    this.querySelectorAll('[data-r]').forEach(n => { this.r[n.dataset.r] = n; });
    this.r.nedit.onclick = () => window.openAnnouncementModal();
    // A photo that fails to load is dropped; each failure removes one entry, so this ends at the empty prompt.
    this.r.img.addEventListener('error', () => {
      const bad = this.shownPhoto;
      if (!bad || !this.photos) return;
      this.photos = this.photos.filter(f => f !== bad);
      this.shownPhoto = null;
      this.drawPhoto();
    });
    this.r.retry.onclick = () => this.loadTasks();
    this.r.eretry.onclick = () => this.loadEvents();
    this.r.all.onclick = () => window.switchTab('todo');
    this.r.eadd.onclick = () => this.openEvent();
    this.r.eno.onclick = () => this.r.edlg.close();
    this.r.eform.elements.allDay.onchange = () => this.drawTimes();
    this.r.eform.onsubmit = e => { e.preventDefault(); this.saveEvent(); };
    this.r.emore.onclick = () => {
      this.upcoming = !this.upcoming;
      this.r.emore.textContent = this.upcoming ? 'Show today only' : 'Show upcoming events';
      this.loadEvents();
    };
    this.r.kopen.onclick =() => window.switchTab('kitchen');
    this.r.mopen.onclick = () => window.switchTab('kitchen');
    this.r.pick.onclick = () => { if (this.swiped) { this.swiped = false; return; } this.r.ask.showModal(); };
    this.r.pick.addEventListener('pointerdown', e => { this.swipeX = e.clientX; this.swipeY = e.clientY; this.swiped = false; });
    this.r.pick.addEventListener('pointerup', e => this.swipePhoto(e));
    this.r.pick.addEventListener('pointercancel', () => { this.swipeX = null; });
    this.r.ano.onclick = () => this.r.ask.close();
    this.r.ask.onclick = e => { if (e.target === this.r.ask) this.r.ask.close(); };   // the backdrop
    this.r.ago.onclick = () => { this.r.ask.close(); this.r.file.click(); };
    this.r.file.onchange = () => this.upload([...this.r.file.files]);
    this.r.pick.addEventListener('mouseenter', () => this.enterPhoto());
    this.r.pick.addEventListener('mouseleave', () => this.leavePhoto());
    this.r.pick.addEventListener('wheel', e => this.wheelPhoto(e), { passive: false });
    this.startPhotoTimer();
    // A phone or tablet left open comes back without a tab switch. closest(): other tabs hide a parent, not this element.
    this.onVisible = () => { if (document.visibilityState === 'visible' && !this.closest('.hidden')) this.show(); };
    document.addEventListener('visibilitychange', this.onVisible);
    // A chore completed on the chore board leaves Today at once, so it can't be ticked (and rolled forward) twice.
    this.onChoreDone = (e) => this.choreDone(e && e.detail && e.detail.id);
    document.addEventListener('ada-chore-done', this.onChoreDone);
  }

  disconnectedCallback() {
    clearInterval(this.photoTimer);
    if (this.depTimer) clearTimeout(this.depTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    document.removeEventListener('ada-chore-done', this.onChoreDone);
    this.closeTalk();
  }

  // Called each time Home is drawn or comes back to the foreground. Skips the network if it just loaded,
  // unless the Eastern day has changed since.
  async show() {
    const now = Date.now(), day = t => new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
    if (now - this.loadedAt < STALE_MS && day(now) === day(this.loadedAt)) return;
    this.loadedAt = now;
    this.me = (window.ME || await window.__meReady) || { username: '', role: 'guest' };
    this.isAdmin = this.me.role === 'admin';
    // Guests (Alex, 2026-11-09): no photo adding, and only the pages and tasks shared with them, read-only.
    if (this.me.role === 'guest') {
      this.r.pick.onclick = null;
      this.r.pick.setAttribute('aria-label', 'House photos');
      this.r.empty.textContent = 'No photos yet';
    }
    this.r.eadd.hidden = this.me.role === 'guest' || !this.me.username;
    this.drawHeader();
    this.loadWeather();
    this.loadChores();
    this.loadTasks();
    this.loadHouse();
    this.loadPages();
    this.loadEvents();   // the server returns only events shared with this account
    if (this.isAdmin) this.loadAdmin();
    if (this.isAdmin) this.loadProposals();
    if (this.isAdmin && this.me.username === 'alex') this.pollBuild(false);
    if (this.isAdmin && this.me.username === 'alex') this.loadDeploys();
    if (this.isAdmin) this.loadDecisions();
    if (this.isAdmin) this.loadFeeds();
    if (this.isAdmin && this.me.username === 'alex') this.loadOverdue();
  }

  // The shared chore board (fb-1798667828038; components/ChoreBoardWidget.js), directly above Today. Admin and 303
  // accounts only, never guests; the server's role wall refuses guests too.
  loadChores() {
    const show = !!this.me && !!this.me.username && (this.me.role === 'admin' || this.me.role === '303');
    this.r.chores.hidden = !show;
    if (show && this.r.chboard && typeof this.r.chboard.load === 'function') this.r.chboard.load();
  }

  // Outside feeds (fb-1798084984645): one line listing only the sources that are down now, each with when it went down
  // and its last good reading. Hidden when all is well or the list can't be loaded. Built with textContent only.
  async loadFeeds() {
    let list = null;
    try { list = await getJson('/api/conditions'); } catch (e) { /* no line */ }
    const down = Array.isArray(list) ? list.filter(c => c && c.state === 'down') : [];
    this.r.feeds.hidden = !down.length;
    if (!down.length) { this.r.feeds.textContent = ''; return; }
    this.r.feeds.textContent = 'Outside feeds: ' + down.map(c => feedLine(c, Date.now())).join('; ');
  }

  // Self-improvement loop (Alex, 2026-11-25): ideas the nightly loop proposed, each Approve / Decline / Later.
  // Shown only when something is waiting; approved ones join the nightly builder's oldest-first queue.
  async loadProposals() {
    let list = [];
    let failed = false;
    try { list = await getJson('/api/loop/proposals'); } catch (e) { failed = true; }
    if (!Array.isArray(list)) list = [];
    if (failed) {
      this.r.props.hidden = false;
      this.r.psum.textContent = 'Couldn’t load ideas';
      this.r.prows.replaceChildren();
      return;
    }
    this.r.props.hidden = !list.length && (!this.r.pbuild || this.r.pbuild.hidden);   // a Build now result stays visible after its card goes
    this.r.prows.replaceChildren();
    if (!list.length) { this.r.psum.textContent = ''; return; }
    this.r.psum.textContent = list.length === 1 ? '1 idea waiting for a yes or no'
      : list.length > 8 ? `${list.length} ideas waiting for a yes or no. Showing 8 of ${list.length}`
      : `${list.length} ideas waiting for a yes or no`;
    this.r.prows.replaceChildren(...list.slice(0, 8).map(t => {
      const li = el('li', 'h-event'), box = el('div', '');
      box.style.display = 'grid'; box.style.gap = '4px'; box.style.width = '100%'; box.style.minWidth = '0';
      const name = el('button', 'h-idea', t.title), why = el('span', 'h-who', String(t.body || '').split('\n')[0].slice(0, 220));
      const full = el('p', 'h-full', String(t.body || ''));
      const acts = el('div', 'h-actions');
      name.type = 'button'; full.hidden = true;
      name.setAttribute('aria-expanded', 'false');
      name.onclick = () => {
        full.hidden = !full.hidden;
        why.hidden = !full.hidden;   // the preview repeats the first line of the full text
        name.setAttribute('aria-expanded', String(!full.hidden));
      };
      // "Approve & build now" (fb-1798008842062, Alex only): approve, then start the builder on this one ticket now.
      const buttons = [['Approve', 'approve', true], ['Later', 'later', false], ['Decline', 'decline', false]];
      if (this.me && this.me.username === 'alex') buttons.unshift(['Approve & build now', 'approve', true, true]);
      for (const [label, action, go, buildNow] of buttons) {
        const b = el('button', go ? 'go' : action === 'decline' ? 'h-apart' : '', label); b.type = 'button';
        if (buildNow) b.title = 'Approve it and have the nightly builder make and test it right away. Nothing deploys without your tick on the Deploy task.';
        b.onclick = async () => {
          acts.querySelectorAll('button').forEach(x => { x.disabled = true; });
          let ok = false;
          try { ok = (await fetch(`/api/feedback/${encodeURIComponent(t.id)}/proposal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })).ok; } catch (e) { /* below */ }
          if (ok && buildNow) await this.startBuild(t);
          if (ok) this.loadProposals();
          else { acts.querySelectorAll('button').forEach(x => { x.disabled = false; }); why.textContent = 'That didn\u2019t save. Try again.'; why.hidden = false; }
        };
        acts.append(b);
      }
      box.append(name, why, full, acts); li.append(box);
      return li;
    }));
  }

  // "Ready to deploy" (fb-1798007819024, Alex only): the open Deploy tasks, oldest first. Deploy uses the Tasks-tab path
  // (POST .../complete, the server's "Are you sure?" confirm, then {confirm:true}); the server still decides who may tick it.
  async loadDeploys() {
    let tasks = null;
    try { tasks = await getJson('/api/todo/tasks'); } catch (e) { /* keep what is shown */ }
    if (!Array.isArray(tasks)) return;
    this.depOpen = tasks.filter(t => t.autoKind === 'deploy')
      .sort((a, b) => String(a.createdAt || a.dueDate || '').localeCompare(String(b.createdAt || b.dueDate || '')));
    this.drawDeploys();
  }
  drawDeploys() {
    const busy = this.depBusy = this.depBusy || new Map();
    const open = this.depOpen || [];
    const items = open.map(t => ({ t, b: busy.get(t.id) }));
    for (const [id, b] of busy) if (!open.some(t => t.id === id)) items.push({ t: b.task, b });   // ticked: the task is gone, the result stays
    this.r.dep.hidden = !items.length;
    this.r.dsm.textContent = items.length ? plural(items.length, 'change') + ' tested and waiting for your deploy' : '';
    this.r.dprows.replaceChildren(...items.map(({ t, b }) => {
      const li = el('li', 'h-event'), box = el('div', '');
      box.style.display = 'grid'; box.style.gap = '4px'; box.style.width = '100%'; box.style.minWidth = '0';
      const notes = String(t.notes || '');
      const summary = notes.includes('\n\n') ? notes.slice(notes.indexOf('\n\n') + 2).trim() : '';
      const name = el('span', 'h-idea', String(t.name || '').replace(/^Deploy: /, '').replace(/ \(tested\)$/, ''));
      const why = el('span', 'h-who', summary.split('\n')[0].slice(0, 220));
      const acts = el('div', 'h-actions'), status = el('span', 'h-who', b ? b.text : '');
      status.setAttribute('aria-live', 'polite');
      const btn = el('button', 'go', 'Deploy'); btn.type = 'button';
      btn.disabled = !!(b && b.active);
      btn.hidden = !!(b && b.done);
      btn.onclick = () => this.deploy(t);
      acts.append(btn);
      box.append(name, why, acts, status); li.append(box);
      return li;
    }));
  }
  async deploy(t) {
    const busy = this.depBusy = this.depBusy || new Map();
    const url = `/api/todo/tasks/${encodeURIComponent(t.id)}/complete`;
    const set = (text, extra) => { busy.set(t.id, { task: t, text, ...extra }); this.drawDeploys(); };
    set('Deploying…', { active: true });
    let res = null, d = {};
    try {
      res = await fetch(url, { method: 'POST' });
      if (res.status === 409) {
        d = await res.json().catch(() => ({}));
        if (!(d.needsConfirm && confirm(d.error))) { busy.delete(t.id); this.drawDeploys(); return; }
        res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
      }
      if (!res.ok) d = await res.json().catch(() => ({}));
    } catch (e) { res = null; }
    if (!res || !res.ok) { set(`Didn’t deploy. ${(d && d.error) || 'No answer from the server.'}`, {}); return; }
    busy.get(t.id).key = t.autoKey; busy.get(t.id).tries = 0;
    this.pollDeploys();
  }
  // Refresh every few seconds until each ticked Deploy settles: deployed, or given back.
  async pollDeploys() {
    clearTimeout(this.depTimer);
    let list = null;
    try { list = await getJson('/api/feedback'); } catch (e) { /* try again below */ }
    let pending = false;
    for (const [id, b] of this.depBusy) {
      if (!b.active || !b.key) continue;
      const tk = Array.isArray(list) ? list.find(i => i.id === b.key) : null;
      b.tries = (b.tries || 0) + 1;
      if (tk && tk.stage === 'deployed') { b.active = false; b.done = true; b.text = 'Deployed.'; }
      else if (tk && tk.stage !== 'deploying') { b.active = false; b.text = 'Gave back. The deploy didn’t go through and nothing changed. The VPS PM will say why.'; }
      else if (b.tries > 150) { b.active = false; b.text = 'Still deploying. Check the Tasks tab or Server later.'; }
      else pending = true;
    }
    this.drawDeploys();
    if (pending) this.depTimer = setTimeout(() => this.pollDeploys(), 4000);
  }

  // Build now (fb-1798008842062): start the build, then show "Building…" and the result here without a reload.
  showBuild(text) {
    if (!this.r.pbuild) return;
    this.r.pbuild.textContent = text || '';
    this.r.pbuild.hidden = !text;
    if (text) this.r.props.hidden = false;
  }
  async startBuild(t) {
    let r = null, j = null;
    try { r = await fetch('/api/loop/build-now', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticketId: t.id }) }); j = await r.json().catch(() => null); } catch (e) { /* below */ }
    if (!r || !r.ok) { this.showBuild(`Approved, but not built now. ${(j && j.error) || 'No answer from the server; it stays approved for the 11pm run.'}`); return; }
    this.buildWatch = t.id;
    if (j && j.queued) { this.showQueued(t.title, j.position); this.buildTimer = setTimeout(() => this.pollBuild(true), 5000); return; }   // behind a running build (fb-1798047401653)
    this.showBuild(`Building “${t.title}”…`);
    clearTimeout(this.buildTimer); this.buildTimer = setTimeout(() => this.pollBuild(true), 3000);
  }
  // "Queued (#N)" with a Cancel button; the button is made once and sits right after the status line.
  showQueued(title, position) {
    this.showBuild(`Queued (#${position}): “${title}” starts when the build ahead of it finishes.`);
    if (!this.r.pbuild) return;
    if (!this.cancelBtn) {
      const b = el('button', 'h-apart', 'Cancel'); b.type = 'button';
      b.onclick = async () => {
        b.disabled = true;
        try { await fetch('/api/loop/build-now/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticketId: this.buildWatch }) }); } catch (e) { /* the poll shows the truth */ }
        b.disabled = false;
        this.pollBuild(true);
      };
      this.cancelBtn = b;
    }
    if (this.r.pbuild.parentNode && this.cancelBtn.parentNode !== this.r.pbuild.parentNode) this.r.pbuild.after(this.cancelBtn);
    this.cancelBtn.hidden = false;
  }
  async pollBuild(watching) {
    let j = null;
    try { j = await getJson('/api/loop/build-now'); } catch (e) { /* try again below if watching */ }
    clearTimeout(this.buildTimer);
    if (!j) { if (watching) this.buildTimer = setTimeout(() => this.pollBuild(true), 10000); return; }
    const b = j.status || {};
    const qi = this.buildWatch && (j.queue || []).find(i => i.ticket === this.buildWatch);
    if (qi) { this.showQueued(qi.title || 'this ticket', qi.position); this.buildTimer = setTimeout(() => this.pollBuild(true), 5000); return; }
    if (this.cancelBtn) this.cancelBtn.hidden = true;
    if (j.running) {
      if (!this.buildWatch || b.ticket === this.buildWatch) {
        this.buildWatch = b.ticket;
        this.showBuild(`Building… ${b.message ? String(b.message).replace(/^(Building|Starting the build of) /, '') : ''}`.trim());
      }
      this.buildTimer = setTimeout(() => this.pollBuild(true), 5000);
      return;
    }
    if (this.buildWatch && b.ticket === this.buildWatch) {
      const head = { ready: 'Built and tested.', failed: 'The build failed.', pm: 'Too big for the builder.', 'needs-alex': 'The builder needs you.', refused: 'The build didn’t start.' }[b.state] || 'The build finished.';
      this.showBuild(`${head} ${b.message || ''}`.trim());
      this.buildWatch = null;
    }
  }

  // Needs your decision (fb-1797922119762, Alex 2026-12-22): open tickets waiting on Alex, answered in a text box.
  // Oldest first, 1 at a time on a phone and 5 on a desktop; an answer can be edited for a minute. The server
  // refuses every account but the admin's, so this is only drawn for admins. "see me" sends it to the VPS PM's chat.
  async loadDecisions() {
    let d = null;
    try { d = await getJson('/api/decisions'); } catch (e) { /* below */ }
    if (!this.decPhone) {
      this.decPhone = window.matchMedia('(max-width: 759px)');
      this.decPhone.addEventListener('change', () => this.drawDecisions());
      this.decRecent = new Map();
      this.decDrafts = new Map();   // text typed but not sent survives a redraw (another row answered, the screen turned)
    }
    if (!d || !Array.isArray(d.items)) {
      this.r.dec.hidden = false;
      this.r.dsum.textContent = 'Couldn’t load the questions';
      this.r.drows.replaceChildren();
      return;
    }
    this.decisions = d.items;
    // Tickets Alex answered "see me" (fb-1798005618388): each waits on the card with a Talk it over button.
    let k = null;
    try { k = await getJson('/api/decisions/talks'); } catch (e) { /* the questions still show */ }
    this.decTalks = k && Array.isArray(k.talks) ? k.talks : [];
    for (const x of d.recent || []) if (!this.decRecent.has(x.id)) this.decRecent.set(x.id, x);
    this.drawDecisions();
  }

  drawDecisions(fresh) {
    const now = Date.now();
    for (const [id, x] of this.decRecent) if (Date.parse(x.editableUntil) <= now) this.decRecent.delete(id);
    const items = this.decisions || [], recent = [...this.decRecent.values()];
    const talks = (this.decTalks || []).filter(t => !this.decRecent.has(t.id));
    this.r.dec.hidden = !items.length && !recent.length && !talks.length;
    if (this.r.dec.hidden) return;
    const per = this.decPhone.matches ? 1 : 5;
    const shown = items.slice(0, per), more = items.length - shown.length, talkShown = talks.slice(0, per);
    this.r.dhead.textContent = `Needs your decision (${items.length + talks.length})`;
    const tsum = talks.length ? `${talks.length} to talk over` : '';
    this.r.dsum.textContent = !items.length ? (tsum || 'All answered') : (items.length === 1 ? '1 question waiting' : `${items.length} questions waiting`) + (more ? ` · showing ${items.length - more}` : '') + (tsum ? ` · ${tsum}` : '');
    clearTimeout(this.decTimer);
    // While an answer is being edited, the expiry redraw waits rather than wiping the box.
    const later = () => (this.r.drows.contains(document.activeElement) && document.activeElement.dataset.edit !== undefined ? (this.decTimer = setTimeout(later, 1000)) : this.drawDecisions());
    if (recent.length) this.decTimer = setTimeout(later, Math.max(500, Math.min(...recent.map(x => Date.parse(x.editableUntil))) - now + 50));
    this.r.drows.replaceChildren(...recent.map(x => this.decSentRow(x)), ...shown.map(t => this.decRow(t, t.id === fresh)), ...talkShown.map(t => this.talkRow(t)));
  }

  decRow(t, slide) {
    const li = el('li', slide ? 'h-dec-in' : ''), box = el('div', 'h-dec');
    const id = 'h-dec-' + t.id;
    const title = el('p', 'h-notice-title', t.title), q = el('p', 'h-note', t.question || '');
    let more = null;
    if (t.fullQuestion) {
      more = el('button', 'h-link', 'Show all'); more.type = 'button';
      let open = false;
      more.onclick = () => { open = !open; q.textContent = open ? t.fullQuestion : (t.question || ''); more.textContent = open ? 'Show less' : 'Show all'; };
    }
    const by = t.questionBy === 'auto' ? el('p', 'h-note', '(question written by Ada)') : null;
    const label = el('label', '', 'Your answer'); label.htmlFor = id; label.className = 'h-note';
    const text = el('textarea'); text.id = id; text.maxLength = 2000; text.rows = 3; text.placeholder = 'Type your answer, or “see me” to talk it over';
    text.value = this.decDrafts.get(t.id) || ''; text.oninput = () => this.decDrafts.set(t.id, text.value);
    // The ticket's own choices: a tap fills the answer box; Submit still sends it.
    let picks = null;
    if (Array.isArray(t.choices) && t.choices.length) {
      picks = el('div', 'h-actions');
      for (const c of t.choices) {
        const b = el('button', '', String(c)); b.type = 'button';
        b.onclick = () => { text.value = String(c); this.decDrafts.set(t.id, text.value); text.focus(); };
        picks.append(b);
      }
    }
    const err = el('p', 'h-note', ''); err.setAttribute('role', 'alert'); err.hidden = true;
    const acts = el('div', 'h-actions'), go = el('button', 'go', 'Submit'); go.type = 'button';
    go.onclick = async () => {
      const answer = text.value.trim();
      if (!answer) { err.textContent = 'Type an answer first.'; err.hidden = false; text.focus(); return; }
      go.disabled = true; err.hidden = true;
      let r = null, j = null;
      try { r = await fetch(`/api/decisions/${encodeURIComponent(t.id)}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer }) }); j = await r.json().catch(() => null); } catch (e) { /* below */ }
      if (r && r.ok) {
        this.decisions = (this.decisions || []).filter(x => x.id !== t.id); this.decDrafts.delete(t.id);
        this.decRecent.set(t.id, { id: t.id, title: t.title, answer, editableUntil: j.editableUntil });
        // "see me" opens the talk at once; the ticket then waits on the card for it (shown once the edit minute ends).
        const seeMe = /\bsee me\b/i.test(answer);
        if (seeMe) this.decTalks = [...(this.decTalks || []).filter(x => x.id !== t.id), { id: t.id, title: t.title, question: t.question }];
        const next = this.decisions[(this.decPhone.matches ? 1 : 5) - 1];
        this.drawDecisions(next && next.id);
        if (seeMe) this.openTalk(t);
      } else if (r && r.status === 409) { this.loadDecisions(); }
      else { go.disabled = false; err.textContent = (j && j.error) || 'That didn’t save. Try again.'; err.hidden = false; }
    };
    const talk = el('button', '', 'Talk it over'); talk.type = 'button'; talk.onclick = () => this.openTalk(t);
    acts.append(go, talk);
    box.append(title, q, ...(by ? [by] : []), ...(more ? [more] : []), ...(picks ? [picks] : []), label, text, err, acts); li.append(box);
    return li;
  }

  // A ticket Alex answered "see me": its bubble waits here until a talk is saved.
  talkRow(t) {
    const li = el('li'), box = el('div', 'h-dec');
    const title = el('p', 'h-notice-title', t.title);
    const note = el('p', 'h-note', t.started ? 'You started talking this over.' : 'You asked to talk this over.');
    const acts = el('div', 'h-actions'), go = el('button', 'go', 'Talk it over'); go.type = 'button';
    go.onclick = () => this.openTalk(t);
    acts.append(go);
    box.append(title, note, acts); li.append(box);
    return li;
  }

  // Talk it over (fb-1798005618388): a chat with an agent about one ticket. The agent has no tools; when it
  // proposes a decision, Alex's Save is the only thing that changes the ticket (the server applies it).
  async openTalk(t) {
    this.closeTalk();
    const opener = document.activeElement;
    const back = el('div', 'h-talk-back'), panel = el('div', 'h-talk');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', 'h-talk-title');
    const head = el('div', 'h-talk-head'), h = el('h2', '', t.title); h.id = 'h-talk-title';
    const x = el('button', 'h-talk-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close the talk');
    head.append(h, x);
    const log = el('div', 'h-talk-log'); log.setAttribute('aria-live', 'polite');
    const prop = el('div', 'h-talk-prop'); prop.hidden = true;
    const err = el('p', 'h-talk-note', ''); err.setAttribute('role', 'alert'); err.hidden = true;
    const text = el('textarea'); text.maxLength = 2000; text.rows = 2; text.placeholder = 'Talk it over…'; text.setAttribute('aria-label', 'Your message');
    const acts = el('div', 'h-actions'), send = el('button', 'go', 'Send'); send.type = 'button';
    const left = el('p', 'h-talk-note', '');
    acts.append(left, send); left.style.marginRight = 'auto'; left.style.alignSelf = 'center';
    panel.append(head, log, prop, err, text, acts);
    let state = null;
    const close = () => { back.remove(); panel.remove(); document.removeEventListener('keydown', onKey); this.talkOpen = null; if (opener && opener.focus) opener.focus(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    x.onclick = close; back.onclick = close;
    document.addEventListener('keydown', onKey);
    this.talkOpen = { close };
    const draw = (thinking) => {
      const msgs = (state && state.messages) || [];
      const rows = msgs.map(m => el('p', 'h-talk-msg ' + (m.role === 'alex' ? 'alex' : m.role === 'error' ? 'error' : 'agent'), m.text));
      if (!msgs.length && !thinking) rows.push(el('p', 'h-talk-msg wait', state && state.question ? `The question: ${state.question}` : 'Ask anything about this ticket.'));
      if (thinking) rows.push(el('p', 'h-talk-msg wait', 'Thinking…'));
      log.replaceChildren(...rows); log.scrollTop = log.scrollHeight;
      const p = state && state.proposal;
      prop.hidden = !p;
      if (p) {
        // A close: two buttons, and Alex's tap picks the status; the model's suggestion is only shown first (Alex, 2026-12-23).
        const isClose = String(p.next).startsWith('close-');
        const choices = !isClose ? [['Save', null]] : p.next === 'close-wontdo' ? [['Close as won’t do', 'wont-do'], ['Close as done', 'done']] : [['Close as done', 'done'], ['Close as won’t do', 'wont-do']];
        const pa = el('div', 'h-actions');
        const btns = choices.map(([label, how], i) => { const b = el('button', i ? '' : 'go', label); b.type = 'button'; b.dataset.close = how || ''; return b; });
        pa.append(...btns);
        prop.replaceChildren(el('p', 'h-talk-note', 'Proposed decision'), el('p', '', p.summary), el('p', 'h-talk-note', isClose ? 'Next: close the ticket' : 'Next: ' + ((state.outcomes || {})[p.next] || p.next)), pa);
        btns.forEach((save, i) => { save.onclick = async () => {
          btns.forEach(b => { b.disabled = true; }); err.hidden = true;
          const how = choices[i][1];
          let r = null, j = null;
          try { r = await fetch(`/api/decisions/${encodeURIComponent(t.id)}/talk/save`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proposalAt: p.at, ...(how ? { close: how } : {}) }) }); j = await r.json().catch(() => null); } catch (e) { /* below */ }
          if (r && r.ok) { close(); this.decTalks = (this.decTalks || []).filter(y => y.id !== t.id); this.loadDecisions(); return; }
          btns.forEach(b => { b.disabled = false; }); err.textContent = (j && j.error) || 'That didn’t save. Try again.'; err.hidden = false;
        }; });
      }
      const turns = state ? state.turnsLeft : null;
      left.textContent = turns != null && turns <= 5 ? `${turns} messages left` : '';
      send.disabled = !!thinking || turns === 0;
    };
    this.append(back, panel);   // inside ada-home, so the card's colour tokens apply
    draw(true);
    let r = null;
    try { r = await fetch(`/api/decisions/${encodeURIComponent(t.id)}/talk`); state = await r.json().catch(() => null); } catch (e) { /* below */ }
    if (!r || !r.ok) { err.textContent = (state && state.error) || 'Couldn’t open the talk.'; err.hidden = false; state = null; draw(false); send.disabled = true; return; }
    // Closed while the agent was thinking? The server keeps going and saves the answer, so wait for it here (Alex, 2026-12-23).
    while (state && state.busy && this.talkOpen && this.talkOpen.close === close) {
      draw(true);
      await new Promise((ok) => setTimeout(ok, 2000));
      try { const r2 = await fetch(`/api/decisions/${encodeURIComponent(t.id)}/talk`); const j2 = r2.ok ? await r2.json().catch(() => null) : null; if (j2 && Array.isArray(j2.messages)) state = j2; else break; } catch (e) { break; }
    }
    draw(false); text.focus();
    send.onclick = async () => {
      const message = text.value.trim();
      if (!message) { err.textContent = 'Type a message first.'; err.hidden = false; text.focus(); return; }
      err.hidden = true;
      state = { ...state, messages: [...state.messages, { role: 'alex', text: message }] };
      text.value = ''; draw(true);
      let res = null, j = null;
      try { res = await fetch(`/api/decisions/${encodeURIComponent(t.id)}/talk`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) }); j = await res.json().catch(() => null); } catch (e) { /* below */ }
      if (j && Array.isArray(j.messages)) state = j;
      else { state = { ...state, messages: state.messages.slice(0, -1) }; text.value = message; err.textContent = (j && j.error) || 'That didn’t send. Try again.'; err.hidden = false; }
      draw(false); text.focus();
    };
    text.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send.onclick(); };
  }

  closeTalk() { if (this.talkOpen) this.talkOpen.close(); }

  // Talk it over on a late task (fb-1798072300591): same panel as openTalk, but about one task. The agent only
  // proposes; each button below is Alex's tap, and the server applies the stored proposal (src/task-talk.js).
  async openTaskTalk(t, onSaved) {
    this.closeTalk();
    const base = `/api/todo/tasks/${encodeURIComponent(t.id)}/talk`;
    const opener = document.activeElement;
    const back = el('div', 'h-talk-back'), panel = el('div', 'h-talk');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', 'h-talk-title');
    const head = el('div', 'h-talk-head'), h = el('h2', '', t.name); h.id = 'h-talk-title';
    const x = el('button', 'h-talk-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close the talk');
    head.append(h, x);
    const log = el('div', 'h-talk-log'); log.setAttribute('aria-live', 'polite');
    const prop = el('div', 'h-talk-prop'); prop.hidden = true;
    const err = el('p', 'h-talk-note', ''); err.setAttribute('role', 'alert'); err.hidden = true;
    const text = el('textarea'); text.maxLength = 2000; text.rows = 2; text.placeholder = 'Talk it over…'; text.setAttribute('aria-label', 'Your message');
    const acts = el('div', 'h-actions'), send = el('button', 'go', 'Send'); send.type = 'button';
    const left = el('p', 'h-talk-note', '');
    acts.append(left, send); left.style.marginRight = 'auto'; left.style.alignSelf = 'center';
    panel.append(head, log, prop, err, text, acts);
    let state = null;
    const close = () => { back.remove(); panel.remove(); document.removeEventListener('keydown', onKey); this.talkOpen = null; if (opener && opener.focus) opener.focus(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    x.onclick = close; back.onclick = close;
    document.addEventListener('keydown', onKey);
    this.talkOpen = { close };
    const draw = (thinking) => {
      const msgs = (state && state.messages) || [];
      const rows = msgs.map(m => el('p', 'h-talk-msg ' + (m.role === 'alex' ? 'alex' : m.role === 'error' ? 'error' : 'agent'), m.text));
      if (!msgs.length && !thinking) rows.push(el('p', 'h-talk-msg wait', 'Ask anything about this task.'));
      if (thinking) rows.push(el('p', 'h-talk-msg wait', 'Thinking…'));
      log.replaceChildren(...rows); log.scrollTop = log.scrollHeight;
      const p = state && state.proposal;
      prop.hidden = !p;
      if (p) {
        const pa = el('div', 'h-actions');
        const date = el('input'); date.type = 'date'; date.value = p.due || ''; date.setAttribute('aria-label', 'New due date');
        const label = { reschedule: 'Move the date', done: 'Mark done', delete: 'Yes, delete', pm: 'Hand to VPS PM' }[p.next] || 'Confirm';
        const go = el('button', p.next === 'delete' ? '' : 'go', label); go.type = 'button';
        pa.append(go);
        prop.replaceChildren(el('p', 'h-talk-note', 'Proposed'), el('p', '', p.summary), el('p', 'h-talk-note', 'Next: ' + ((state.outcomes || {})[p.next] || p.next)), ...(p.next === 'reschedule' ? [date] : []), pa);
        go.onclick = async () => {
          go.disabled = true; err.hidden = true;
          const body = { confirm: true, proposalAt: p.at, ...(p.next === 'reschedule' ? { due: date.value } : {}), ...(p.next === 'delete' ? { deleteConfirm: true } : {}) };
          let r = null, j = null;
          try { r = await fetch(base + '/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); j = await r.json().catch(() => null); } catch (e) { /* below */ }
          if (r && r.ok) { close(); if (onSaved) await onSaved(j); return; }
          go.disabled = false; err.textContent = (j && j.error) || 'That didn’t save. Try again.'; err.hidden = false;
        };
      }
      const turns = state ? state.turnsLeft : null;
      left.textContent = turns != null && turns <= 5 ? `${turns} messages left` : '';
      send.disabled = !!thinking || turns === 0;
    };
    this.append(back, panel);
    draw(true);
    let r = null;
    try { r = await fetch(base); state = await r.json().catch(() => null); } catch (e) { /* below */ }
    if (!r || !r.ok) { err.textContent = (state && state.error) || 'Couldn’t open the talk.'; err.hidden = false; state = null; draw(false); send.disabled = true; return; }
    while (state && state.busy && this.talkOpen && this.talkOpen.close === close) {
      draw(true);
      await new Promise((ok) => setTimeout(ok, 2000));
      try { const r2 = await fetch(base); const j2 = r2.ok ? await r2.json().catch(() => null) : null; if (j2 && Array.isArray(j2.messages)) state = j2; else break; } catch (e) { break; }
    }
    draw(false); text.focus();
    send.onclick = async () => {
      const message = text.value.trim();
      if (!message) { err.textContent = 'Type a message first.'; err.hidden = false; text.focus(); return; }
      err.hidden = true;
      state = { ...state, messages: [...state.messages, { role: 'alex', text: message }] };
      text.value = ''; draw(true);
      let res = null, j = null;
      try { res = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) }); j = await res.json().catch(() => null); } catch (e) { /* below */ }
      if (j && Array.isArray(j.messages)) state = j;
      else { state = { ...state, messages: state.messages.slice(0, -1) }; text.value = message; err.textContent = (j && j.error) || 'That didn’t send. Try again.'; err.hidden = false; }
      draw(false); text.focus();
    };
    text.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send.onclick(); };
  }

  // Just answered: what was sent, and an Edit button until the minute is up (the server locks it then too).
  decSentRow(x) {
    const li = el('li'), box = el('div', 'h-dec');
    const title = el('p', 'h-notice-title', x.title), sent = el('p', 'h-note', `Sent: ${x.answer}`);
    const err = el('p', 'h-note', ''); err.setAttribute('role', 'alert'); err.hidden = true;
    const acts = el('div', 'h-actions'), edit = el('button', '', 'Edit'); edit.type = 'button';
    edit.onclick = () => {
      const text = el('textarea'); text.maxLength = 2000; text.rows = 3; text.value = x.answer; text.dataset.edit = ''; text.setAttribute('aria-label', 'Edit your answer');
      const save = el('button', 'go', 'Save'), cancel = el('button', '', 'Cancel'); save.type = 'button'; cancel.type = 'button';
      cancel.onclick = () => this.drawDecisions();
      save.onclick = async () => {
        const answer = text.value.trim();
        if (!answer) { err.textContent = 'Type an answer first.'; err.hidden = false; return; }
        save.disabled = true;
        let r = null, j = null;
        try { r = await fetch(`/api/decisions/${encodeURIComponent(x.id)}/answer`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer }) }); j = await r.json().catch(() => null); } catch (e) { /* below */ }
        if (r && r.ok) { x.answer = answer; this.drawDecisions(); return; }
        if (r && r.status === 409) this.decRecent.delete(x.id);
        save.disabled = r && r.status === 409;
        err.textContent = (j && j.error) || 'That didn’t save. Try again.'; err.hidden = false;
      };
      sent.replaceWith(text); acts.replaceChildren(save, cancel); text.focus();
    };
    acts.append(edit);
    box.append(title, sent, err, acts); li.append(box);
    return li;
  }

  // Oldest overdue task (Alex only, 2026-11-27): shown from 08:00 Eastern until he defers or deletes it that day.
  // The server picks the task and remembers the day it was handled (src/overdue-review.js).
  async loadOverdue() {
    let d = null;
    try { d = await getJson('/api/todo/overdue-review'); } catch (e) { /* no card */ }
    const t = d && d.task;
    this.r.od.hidden = !t;
    if (!t) return;
    const n = d.daysOverdue;
    this.r.odname.textContent = t.name;
    this.r.odmeta.textContent = `${t.project || 'No project'} \u00b7 ${n} ${n === 1 ? 'day' : 'days'} overdue \u00b7 due ${d.dueDate}`;
    const defer = el('button', 'go', 'Move to\u2026'), edit = el('button', '', 'Edit'), del = el('button', '', 'Delete');
    const talk = el('button', '', 'Talk it over');
    defer.type = 'button'; edit.type = 'button'; del.type = 'button'; talk.type = 'button';
    const handled = async () => { try { await fetch('/api/todo/overdue-review/handled', { method: 'POST' }); } catch (e) { /* the card returns on reload */ } this.r.od.hidden = true; };
    // Move to: one tap changes only the date (src/task-move.js); a repeating task skips this time. That handles the card.
    defer.onclick = () => {
      if (!window.adaTaskMove) return;
      window.adaTaskMove.openMenu(defer, t.id, async () => { await handled(); });
    };
    // Edit: the full form. Saving the task there handles it; closing without saving leaves the card.
    edit.onclick = () => {
      if (typeof window.openEditTodoModal !== 'function') return;
      const onSaved = (ev) => { if (ev.detail && ev.detail.id === t.id) { window.removeEventListener('ada-todo-saved', onSaved); handled(); } };
      window.removeEventListener('ada-todo-saved', this._odSaved);
      this._odSaved = onSaved;
      window.addEventListener('ada-todo-saved', onSaved);
      window.openEditTodoModal(t.id, t);
    };
    del.onclick = async () => {
      const rep = t.type === 'recurring' ? ' This deletes the whole repeating task, not just this time.'
        : t.autoKind === 'ticket' ? ' Its ticket stays in Server > Feedback but stops asking you. To answer its question instead, use the buttons or reply box on the task.' : '';
      if (!await window.adaConfirm({ title: 'Delete task', message: `Delete \u201c${t.name}\u201d? This can't be undone.${rep}`, confirmLabel: 'Delete', danger: true })) return;
      del.disabled = defer.disabled = edit.disabled = true;
      let ok = false;
      try { ok = (await fetch(`/api/todo/tasks/${encodeURIComponent(t.id)}`, { method: 'DELETE' })).ok; } catch (e) { /* below */ }
      if (!ok) { del.disabled = defer.disabled = edit.disabled = false; if (window.showToast) window.showToast('That didn\u2019t delete. Try again.', 'error'); return; }
      await handled();
      if (window.showToast) window.showToast(`Deleted \u201c${t.name}\u201d`, 'success');
    };
    // Talk it over: opens the chat panel for this task; only a confirm tap inside it changes anything.
    talk.onclick = () => this.openTaskTalk(t, async () => { await handled(); });
    this.r.odacts.replaceChildren(defer, edit, talk, del);
  }

  // Kitchen (2026-11-24): two cards from the shared 303 kitchen, each shown only when it has something:
  // food on its last good day, and the meals planned for today.
  async loadKitchen() {
    let items = [], meals = [];
    try { const k = await getJson('/api/kitchen/today'); items = k.lastDay || []; meals = k.meals || []; } catch (e) { /* no cards */ }
    this.r.meals.hidden = !meals.length;
    this.r.mrows.replaceChildren(...meals.map(m => {
      const li = el('li', 'h-event'), when = el('time', '', m.meal[0].toUpperCase() + m.meal.slice(1)), name = el('span', '', m.title);
      if (m.cooked) { name.style.textDecoration = 'line-through'; name.style.color = 'var(--h-muted)'; }
      li.append(when, name);
      return li;
    }));
    this.r.kitchen.hidden = !items.length;
    if (!items.length) return;
    this.r.ksum.textContent = items.length === 1 ? 'Last day to use' : `${items.length} things on their last day`;
    this.r.krows.replaceChildren(...items.slice(0, 6).map(i => {
      const li = el('li', 'h-event'), name = el('span', '', i.name), amt = el('span', 'h-who', `${Math.round(i.qty * 100) / 100}${i.unit ? ' ' + i.unit : ''} · ${i.location}`);
      li.append(name, amt);
      return li;
    }));
  }

  // The announcement editor saved: draw what it wrote without refetching.
  setAnnouncement(a) {
    if (!this.r || !a || JSON.stringify(a) === this.annKey) return;
    this.announcement = a;
    this.drawHouse();
  }

  drawHeader() {
    const hour = parseInt(new Date().toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }), 10);
    const part = hour >= 4 && hour < 12 ? 'morning' : hour >= 12 && hour < 18 ? 'afternoon' : 'evening';
    const name = this.me.displayName && this.me.displayName !== this.me.username ? this.me.displayName
      : (this.me.username ? this.me.username[0].toUpperCase() + this.me.username.slice(1) : '');
    this.r.hello.textContent = `Good ${part}${name ? ', ' + name : ''}`;
    this.dateText = new Date().toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' });
    this.r.date.textContent = this.dateText;
  }

  async loadWeather() {
    try {
      const w = await getJson('/api/weather');
      this.r.date.textContent = `${this.dateText} · ${w.temp_f}° and ${String(w.condition).toLowerCase()}`;
    } catch (e) { /* the date alone is fine */ }
  }

  // The chore board completed task `id`: show it done in Today straight away, then reload Today from the server.
  choreDone(id) {
    if (!id) return;
    if ((this.tasks || []).some(t => t.id === id)) { this.doneIds.add(id); this.drawTasks(); this.drawSummary(); }
    this.loadTasks();
  }

  async loadTasks() {
    try {
      const v = await getJson('/api/todo');
      const late = (v.pastDue || []).map(t => ({ ...t, late: true }));
      this.tasks = [...late, ...(v.today || [])];
      this.doneIds.clear();
      this.taskError = false;
    } catch (e) {
      this.tasks = [];
      this.taskError = true;
      this.loadedAt = 0;   // so the next visit refetches
    }
    this.drawTasks();
    this.drawSummary();
  }

  drawTasks() {
    // Today's first: a long overdue list shouldn't push out what's due now.
    const ordered = [...this.tasks.filter(t => !t.late), ...this.tasks.filter(t => t.late)];
    this.r.tasks.replaceChildren(...ordered.slice(0, MAX_TASKS).map(t => {
      const li = el('li'), label = el('label', 'h-task'), box = el('input'), name = el('span', '', t.name);
      box.type = 'checkbox';
      box.checked = this.doneIds.has(t.id);
      box.disabled = box.checked || this.me.role === 'guest';
      box.onchange = () => this.complete(t, box);
      label.append(box, name);
      if (t.late) label.append(el('span', 'h-late', 'Overdue'));
      li.append(label);
      return li;
    }));
    this.r.tasks.hidden = !ordered.length;
    const extra = ordered.length - MAX_TASKS;
    this.r.all.hidden = extra <= 0;
    this.r.all.textContent = `See ${plural(extra, 'more task')}`;
  }

  drawSummary() {
    this.r.retry.hidden = !this.taskError;
    if (this.taskError) { this.r.sum.textContent = 'Your tasks didn’t load.'; return; }
    const open = this.tasks.filter(t => !this.doneIds.has(t.id));
    const late = open.filter(t => t.late).length;
    const parts = [open.length ? plural(open.length, 'task') : 'Nothing due today'];
    if (late) parts.push(`${late} overdue`);
    const day = d => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });
    const today = this.events.filter(ev => day(ev.startsAt) <= day(Date.now())).length;   // the list may also show later days
    if (today) parts.push(plural(today, 'event'));
    if (this.eventError) parts.push('events unavailable');
    this.r.sum.textContent = parts.join(' · ');
  }

  async complete(task, box) {
    box.disabled = true;
    this.doneIds.add(task.id);
    this.drawSummary();
    let ok = false, cancelled = false, deploying = false;
    const url = `/api/todo/tasks/${encodeURIComponent(task.id)}/complete`;
    try {
      let res = await fetch(url, { method: 'POST' });
      // A loop "Deploy: X (tested)" task deploys when checked off: the server asks for a confirm first.
      if (res.status === 409) {
        const d = await res.json().catch(() => ({}));
        if (d.needsConfirm) {
          if (await window.adaConfirm({ title: 'Deploy to live', message: d.error, confirmLabel: 'Deploy' })) {
            res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
            deploying = true;
            // 404 after a confirm: an earlier tap already completed it, so it is done.
            if (res.status === 404) { this.loadTasks(); return; }
          } else cancelled = true;
        }
      }
      ok = res.ok;
      // Undo for an accidental tick (fb-1797884397511); TaskUndo.js skips Deploy tasks.
      if (ok && !deploying && window.showUndoToast) window.showUndoToast({ id: task.id, name: task.name, result: await res.json().catch(() => null), onUndone: () => { this.doneIds.delete(task.id); return this.loadTasks(); } });
    } catch (e) { /* handled below */ }
    if (ok) {
      if (deploying) this.r.sum.textContent = 'Deploying…';
      // Ticked here: the chore board drops it too (and hides if it was the claimed chore).
      if (this.r.chores && !this.r.chores.hidden && this.r.chboard && typeof this.r.chboard.load === 'function') this.r.chboard.load();
      return;
    }
    if (cancelled) {
      this.doneIds.delete(task.id);
      box.checked = false;
      box.disabled = false;
      this.drawSummary();
      return;
    }
    this.doneIds.delete(task.id);
    box.checked = false;
    box.disabled = false;
    this.r.sum.textContent = `“${task.name}” didn’t save. Try checking it again.`;
  }

  async loadEvents() {
    try {
      const a = await getJson(`/api/agenda?days=${this.upcoming ? 31 : 1}`);
      this.events = a.events || [];
      this.eventError = false;
    } catch (e) {
      this.events = [];
      this.eventError = true;
      this.loadedAt = 0;   // so the next visit refetches
    }
    this.r.enote.hidden = this.r.eretry.hidden = !this.eventError;
    this.r.events.hidden = !this.events.length;
    this.r.events.replaceChildren(...this.events.map(ev => {
      const li = el('li', 'h-event');
      const at = ev.allDay ? 'All day' : new Date(ev.startsAt).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
      const date = d => new Date(d).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
      const later = this.upcoming && date(ev.startsAt) !== date(Date.now());
      li.append(el('time', '', later ? `${date(ev.startsAt)} ${at}` : at), el('span', '', ev.title));
      // Whose event it is: shown when it isn't the viewer's own (an admin sees everyone's).
      if (ev.owner && this.me && ev.owner !== this.me.username && ev.person) li.append(el('small', 'h-who', ev.person));
      // Only dashboard events can be changed, by their owner or an admin (the server checks again).
      if (ev.source === 'local' && ev.id && this.me.role !== 'guest' && (this.isAdmin || ev.owner === this.me.username)) {
        const acts = el('div', 'h-edit'), edit = el('button', 'h-link', 'Edit'), del = el('button', 'h-link', 'Delete');
        edit.type = del.type = 'button';
        edit.setAttribute('aria-label', `Edit ${ev.title}`);
        del.setAttribute('aria-label', `Delete ${ev.title}`);
        edit.onclick = () => this.openEvent(ev);
        del.onclick = () => this.deleteEvent(ev);
        acts.append(edit, del);
        li.append(acts);
      }
      return li;
    }));
    if (this.tasks) this.drawSummary();
  }

  drawTimes() {
    const f = this.r.eform.elements;
    this.r.etimes.hidden = f.allDay.checked;
    f.start.disabled = f.end.disabled = f.allDay.checked;   // a hidden required field would block saving
  }

  async openEvent(ev) {
    const f = this.r.eform.elements;
    const v = ev ? window.adaEventForm.fields(ev)
      : { title: '', date: new Date().toLocaleDateString('en-CA', { timeZone: TZ }), start: '', end: '', allDay: false, location: '' };
    this.editing = ev ? { ev, spanDays: v.spanDays } : null;
    for (const k of ['title', 'date', 'start', 'end', 'location']) f[k].value = v[k];
    f.allDay.checked = v.allDay;
    this.drawTimes();
    this.r.etitle.textContent = ev ? 'Edit event' : 'Add event';
    this.r.eerr.hidden = true;
    this.r.esave.disabled = false;
    this.r.eshare.innerHTML = await window.sharePickerHtml(ev || { owner: this.me.username, sharedWith: [] }, false);
    this.r.edlg.showModal();
  }

  async saveEvent() {
    const f = this.r.eform.elements, old = this.editing;
    const body = window.adaEventForm.body({
      title: f.title.value, date: f.date.value, start: f.start.value, end: f.end.value, allDay: f.allDay.checked, location: f.location.value,
      sharedWith: [...this.r.eshare.querySelectorAll('input:checked')].map(x => x.value),
      spanDays: old && old.ev.allDay === f.allDay.checked ? old.spanDays : 0
    });
    this.r.esave.disabled = true;
    let error = 'That didn’t save. Try again.';
    try {
      const res = await fetch(old ? `/api/agenda/events/${encodeURIComponent(old.ev.id)}` : '/api/agenda/events',
        { method: old ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) error = '';
      else error = (await res.json()).error || error;
    } catch (e) { /* shown below */ }
    this.r.esave.disabled = false;
    this.r.eerr.textContent = error;
    this.r.eerr.hidden = !error;
    if (error) return;
    this.r.edlg.close();
    if (window.showToast) window.showToast(`Saved “${body.title}” for ${new Date(body.startsAt).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' })}`, 'success');
    this.loadEvents();
  }

  async deleteEvent(ev) {
    if (!await window.adaConfirm({ title: 'Delete event', message: `Delete “${ev.title}”? This can't be undone.`, confirmLabel: 'Delete', danger: true })) return;
    let ok = false;
    try { ok = (await fetch(`/api/agenda/events/${encodeURIComponent(ev.id)}`, { method: 'DELETE' })).ok; } catch (e) { /* below */ }
    if (!ok && window.showToast) window.showToast('That didn’t delete. Try again.', 'error');
    this.loadEvents();
  }

  async loadHouse() {
    const [doc, files] = await Promise.all([
      getJson('/api/homepage').catch(() => null),
      getJson('/api/media/files?library=default').catch(() => [])
    ]);
    if (!doc) this.loadedAt = 0;   // failed: refetch on the next visit
    this.announcement = doc && doc.announcement;
    this.photos = Array.isArray(files) ? files.filter(f => IMAGE_RE.test(f.filename)) : [];
    this.photoAt = Math.floor(Math.random() * this.photos.length);
    this.drawHouse();
  }

  drawHouse() {
    const a = this.announcement || {};
    this.annKey = JSON.stringify(a);
    const on = a.visible !== false;
    const title = on && a.title ? a.title : '', text = on && a.text ? a.text : '';
    this.r.ntitle.textContent = title; this.r.ntitle.hidden = !title;
    this.r.ntext.textContent = text; this.r.ntext.hidden = !text;
    this.r.nedit.hidden = !this.isAdmin;
    this.drawPhoto();
    this.r.house.hidden = false;
  }

  drawPhoto() {
    const photos = this.photos || [];
    this.r.img.hidden = !photos.length;
    this.r.empty.hidden = !!photos.length;
    this.shownPhoto = photos.length ? photos[this.photoAt % photos.length] : null;
    if (this.shownPhoto) this.r.img.src = this.shownPhoto.path;
  }

  startPhotoTimer() {
    clearInterval(this.photoTimer);
    this.photoTimer = setInterval(() => this.nextPhoto(), PHOTO_MS);
  }

  nextPhoto() {
    if (document.hidden || !this.photos || this.photos.length < 2 || this.classList.contains('hidden')) return;
    this.photoAt = (this.photoAt + 1) % this.photos.length;
    this.drawPhoto();
  }

  // Scrolling over the photo steps through them. With one photo the page scrolls as usual.
  // The wheel keeps scrolling the page until the pointer has rested on the box for HOVER_MS and the
  // wheel has been quiet for PAUSE_MS; then it flips photos until the pointer leaves.
  enterPhoto() { this.enteredAt = Date.now(); this.flipMode = false; }
  leavePhoto() { this.enteredAt = null; this.flipMode = false; }

  wheelPhoto(e) {
    if (!this.photos || this.photos.length < 2 || !e.deltaY) return;
    const now = Date.now();
    const quietSince = now - (this.lastWheelAt === undefined ? -Infinity : this.lastWheelAt);
    this.lastWheelAt = now;
    if (!this.flipMode) {
      if (this.enteredAt == null || now - this.enteredAt < PHOTO_HOVER_MS || quietSince < PHOTO_PAUSE_MS) return;
      this.flipMode = true;
    }
    e.preventDefault();
    if (now - (this.wheelAt || 0) < WHEEL_MS) return;
    this.wheelAt = now;
    const n = this.photos.length;
    this.photoAt = (this.photoAt + (e.deltaY > 0 ? 1 : n - 1)) % n;
    this.drawPhoto();
    this.startPhotoTimer();
  }

  // A horizontal drag of 40px or more steps to the next (left) or previous (right) photo and doesn't count as a tap.
  swipePhoto(e) {
    if (this.swipeX == null) return;
    const dx = e.clientX - this.swipeX, dy = e.clientY - this.swipeY;
    this.swipeX = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
    this.swiped = true;
    setTimeout(() => { this.swiped = false; }, 400);   // in case no click follows
    if (!this.photos || this.photos.length < 2) return;
    const n = this.photos.length;
    this.photoAt = (this.photoAt + (dx < 0 ? 1 : n - 1)) % n;
    this.drawPhoto();
    this.startPhotoTimer();
  }

  async upload(files) {
    const cap = this.r.pcap;
    cap.hidden = false;
    let added = 0, failed = 0;
    const skipped = [];
    // Server JSON limit is 50mb and base64 adds a third, so keep files under ~36MB.
    const MAX_BYTES = 35 * 1024 * 1024;
    for (const file of files) {
      cap.textContent = `Adding ${files.length === 1 ? 'your photo' : `photo ${added + failed + skipped.length + 1} of ${files.length}`}…`;
      if (!IMAGE_RE.test(file.name) || (file.type && !file.type.startsWith('image/'))) { skipped.push(`${file.name} (not a JPG, PNG, WebP, GIF or AVIF image)`); continue; }
      if (file.size > MAX_BYTES) { skipped.push(`${file.name} (over 35 MB)`); continue; }
      try {
        const base64 = await new Promise((ok, no) => {
          const rd = new FileReader();
          rd.onload = () => ok(rd.result);
          rd.onerror = no;
          rd.readAsDataURL(file);
        });
        // The timestamp keeps two phones' IMG_0001.jpg from overwriting each other.
        const res = await fetch('/api/media/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ library: 'default', filename: `${Date.now()}-${file.name}`, base64 })
        });
        if (res.ok) added++; else failed++;
      } catch (e) { failed++; }
    }
    this.r.file.value = '';
    const msgs = [];
    if (skipped.length) msgs.push(`Skipped ${skipped.join(', ')}.`);
    if (failed) msgs.push(`${plural(failed, 'photo')} didn’t upload. Try a JPG or PNG, or a smaller file.`);
    cap.textContent = msgs.join(' ');
    cap.hidden = !msgs.length;
    if (!added) return;
    const fresh = await getJson('/api/media/files?library=default').catch(() => null);
    if (Array.isArray(fresh)) {
      const known = new Set((this.photos || []).map(f => f.path));
      this.photos = fresh.filter(f => IMAGE_RE.test(f.filename));
      const first = this.photos.findIndex(f => !known.has(f.path));
      if (first >= 0) this.photoAt = first;
      this.drawPhoto();
    }
  }

  async loadPages() {
    let pages = [];
    try { pages = (await getJson('/api/pages')).pages || []; } catch (e) { this.loadedAt = 0; /* the built-in tiles still work; refetch next visit */ }
    const guest = this.me.role === 'guest';
    const built = this.isAdmin
      ? [['todo', 'Tasks'], ['projects', 'Projects'], ['tools', 'Scripts']]
      : guest ? [] : [['todo', 'Tasks']];
    // Project pages live on their project's hub, as in the top bar, unless the page sets homeFor (New TV, 2026-11-27):
    // then it also gets a Home tile for those people.
    // homeFor (Kitchen, 2026-11-24): a built-in view can be shared through its project but put on Home only for some
    // people, e.g. only Alex while it's in alpha. Entries are usernames or '@303' (admin and 303 accounts).
    const onHome = p => !p.homeFor || p.homeFor.includes(this.me.username) || (p.homeFor.includes('@303') && ['admin', '303'].includes(this.me.role));
    const own = pages.filter(p => (!p.project || p.kind === 'builtin' || Array.isArray(p.homeFor)) && onHome(p)).map(p => [p.id, p.title]);   // builtin: a built-in view listed like a page (its id is the view's id)
    // The Kitchen cards follow the Kitchen's Home link: whoever has the link on Home gets the cards.
    const kitchen = pages.find(p => p.id === 'kitchen' && p.kind === 'builtin');
    if (kitchen && onHome(kitchen)) this.loadKitchen(); else { this.r.kitchen.hidden = true; this.r.meals.hidden = true; }
    this.r.pages.hidden = guest && !own.length;
    // Sites on this server, for Alex only (2026-11-10). Opened from here so the sign-in cookie
    // (SameSite=Strict) goes along; a link tapped in another app arrives signed out.
    const sites = this.me.username === 'alex' ? [['/grimoire/', 'Grimoire'], ['/briefings', 'Briefings']] : [];
    this.r.tiles.replaceChildren(...[...built, ...own].map(([id, title]) => {
      const b = el('button', 'h-tile', title);
      b.type = 'button';
      b.onclick = () => window.switchTab(id);
      return b;
    }), ...sites.map(([href, title]) => {
      const a = el('a', 'h-tile', title);
      a.href = href;
      return a;
    }));
  }

  async loadAdmin() {
    this.r.admin.hidden = false;
    const [sys, tickets] = await Promise.all([
      getJson('/api/system').catch(() => null),
      getJson('/api/feedback').catch(() => null)
    ]);
    const facts = [];
    let pill;
    if (sys) {
      const full = v => parseFloat(v) >= 90;
      const tight = sys.disk && full(sys.disk.percent) ? 'Disk almost full' : sys.memory && full(sys.memory.percent) ? 'Memory almost full' : '';
      pill = el('span', 'h-pill' + (tight ? ' warn' : ''), tight || 'Server OK');
      if (Array.isArray(sys.tmuxSessions)) facts.push(plural(sys.tmuxSessions.length, 'session') + ' running');
    } else {
      pill = el('span', 'h-pill warn', 'Server status unavailable');
    }
    if (Array.isArray(tickets)) {
      const open = tickets.filter(t => t.status !== 'done' && t.status !== 'wont-do').length;
      facts.push(plural(open, 'open ticket'));
    }
    const go = el('button', 'h-link', 'Open server page');
    go.type = 'button';
    go.onclick = () => window.switchTab('server');
    this.r.status.replaceChildren(pill, ...facts.map(f => el('span', '', f)), go);
  }
}

customElements.define('ada-home', HomeView);
