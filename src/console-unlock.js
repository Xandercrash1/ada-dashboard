// Console unlock (fb-1798092923111). A session cookie alone must not be enough to get a shell or to use the
// admin-power routes: any script running in an admin's browser carries that cookie. So those routes also need a
// short-lived token the admin gets by re-entering their password (POST /api/console/unlock).
//
// The token is random, lives only in this process's memory (never a cookie, never on disk), is bound to the
// username and the session id, lasts 10 minutes, and each use slides it forward, capped at 30 minutes in total.
// The browser sends it in the X-Console-Unlock header. Loopback callers (local scripts) are exempt for now.
const crypto = require('crypto');

const TTL_MS = 10 * 60 * 1000;
const CAP_MS = 30 * 60 * 1000;
const HEADER = 'x-console-unlock';

function create({ checkPassword, isAdmin, getClientIp, now = Date.now, ttlMs = TTL_MS, capMs = CAP_MS }) {
  const tokens = new Map();   // token -> { username, sid, issuedAt, expiresAt }

  function prune() {
    const t = now();
    for (const [k, v] of tokens) if (v.expiresAt <= t) tokens.delete(k);
  }

  function unlock(req, res) {
    const u = req.user;
    // Cookie-authenticated admins only: never the loopback "system" stand-in, never other roles.
    if (!u || u.loopback === true || !req.session || !isAdmin(u)) return res.status(403).json({ error: 'Not available for your account.' });
    const password = req.body && req.body.password;
    const r = checkPassword(getClientIp(req), u.username, password);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    prune();
    const token = crypto.randomBytes(32).toString('base64url');
    const issuedAt = now();
    const expiresAt = issuedAt + ttlMs;
    tokens.set(token, { username: u.username, sid: req.session.sid || null, issuedAt, expiresAt });
    res.json({ token, expiresAt });
  }

  function requireUnlock(req, res, next) {
    if (req.user && req.user.loopback === true) return next();
    const need = () => res.status(428).json({ error: 'Unlock needed', unlock: true });
    const given = req.get(HEADER);
    const rec = given ? tokens.get(given) : null;
    if (!rec) return need();
    const t = now();
    if (rec.expiresAt <= t) { tokens.delete(given); return need(); }
    if (!req.user || rec.username !== req.user.username || (rec.sid && (!req.session || req.session.sid !== rec.sid))) return need();
    rec.expiresAt = Math.min(t + ttlMs, rec.issuedAt + capMs);   // slide, capped
    next();
  }

  return { unlock, requireUnlock, _tokens: tokens };
}

module.exports = { create, TTL_MS, CAP_MS, HEADER };
