// window.consoleFetch(url, opts): fetch() for the shell and admin-power routes (fb-1798092923111).
// Sends the unlock token in X-Console-Unlock. On a 428 it asks for the password in a small modal, gets a token from
// /api/console/unlock, and retries once. The token lives only in this variable: not in a cookie, not in storage.
(function () {
  let token = null, expiresAt = 0, pending = null;

  function askPassword() {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
      const box = document.createElement('form');
      box.style.cssText = 'background:#181b22;color:#e6e6e6;border:1px solid #2a2f3a;border-radius:12px;padding:20px;max-width:360px;width:100%;font-family:system-ui,sans-serif';
      const h = document.createElement('div'); h.textContent = 'Unlock the console'; h.style.cssText = 'font-weight:600;margin-bottom:6px';
      const p = document.createElement('div'); p.textContent = 'Enter your password to use this for the next 10 minutes.'; p.style.cssText = 'font-size:13px;color:#9aa3b2;margin-bottom:12px';
      const user = document.createElement('input'); user.type = 'text'; user.name = 'username'; user.autocomplete = 'username'; user.hidden = true; user.value = (window.ME && window.ME.username) || '';
      const pw = document.createElement('input'); pw.type = 'password'; pw.autocomplete = 'current-password'; pw.placeholder = 'Password';
      pw.style.cssText = 'width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #2a2f3a;background:#0f1115;color:#e6e6e6';
      const err = document.createElement('div'); err.style.cssText = 'color:#fb7185;font-size:13px;min-height:18px;margin-top:8px';
      const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;margin-top:8px';
      const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel';
      const ok = document.createElement('button'); ok.type = 'submit'; ok.textContent = 'Unlock';
      for (const b of [cancel, ok]) b.style.cssText = 'flex:1;padding:10px;border:0;border-radius:8px;color:#fff;cursor:pointer;background:' + (b === ok ? '#2f9e5b' : '#3a3f4b');
      row.append(cancel, ok); box.append(h, p, user, pw, err, row); wrap.append(box); document.body.append(wrap);
      pw.focus();
      const done = (v) => { wrap.remove(); resolve(v); };
      cancel.onclick = () => done(null);
      box.onsubmit = async (e) => {
        e.preventDefault(); ok.disabled = true; err.textContent = '';
        try {
          const r = await fetch('/api/console/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
          const d = await r.json().catch(() => ({}));
          if (r.ok && d.token) { token = d.token; expiresAt = d.expiresAt; return done(true); }
          err.textContent = d.error || 'Could not unlock'; pw.value = ''; pw.focus();
        } catch (x) { err.textContent = 'Could not reach the server'; }
        ok.disabled = false;
      };
    });
  }

  function send(url, opts) {
    const o = Object.assign({}, opts); o.headers = Object.assign({}, o.headers);
    if (token) o.headers['X-Console-Unlock'] = token;
    return fetch(url, o);
  }

  window.consoleFetch = async function consoleFetch(url, opts) {
    let res = await send(url, opts);
    if (res.status !== 428) return res;
    token = null;
    if (!pending) pending = askPassword().finally(() => { pending = null; });   // one prompt for several parallel calls
    if (!await pending) return res;   // cancelled: hand back the 428
    return send(url, opts);
  };
})();
