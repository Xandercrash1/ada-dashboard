/**
 * auth.js — drop-in session-cookie authentication for the Ada Operations Hub
 * dashboard.
 *
 * Zero external dependencies. Uses only Node's built-in `crypto` module:
 *   - scrypt for password hashing (slow, memory-hard, no extra package)
 *   - timingSafeEqual for constant-time comparisons
 *   - a signed, opaque session token (HMAC-SHA256) so sessions need no
 *     server-side store and survive nothing crossing the wire but a cookie
 *
 * See README.md in this directory for the full design rationale, and
 * `Integration Spec.md` for exactly how to wire this into server.js.
 *
 * ---------------------------------------------------------------------
 * WHERE THE CREDENTIALS FILE LIVES (read this before deploying)
 * ---------------------------------------------------------------------
 * `deploy.sh` rsyncs the *entire* `dashboard/` folder (minus node_modules
 * and .git) from the Mac to the VPS. Anything placed inside that folder,
 * including a "hidden" dotfile, gets copied back and forth on every
 * deploy and could be accidentally committed if the tree is ever put
 * under git. So the credentials file (password hash + session secret)
 * is NOT read from inside `dashboard/` by default.
 *
 * Resolution order (first that exists wins):
 *   1. AUTH_CREDENTIALS_FILE env var, if set
 *   2. /home/ubuntu/.ada-dashboard-auth.json   (VPS — outside the synced tree)
 *   3. <repo-root>/../.ada-dashboard-auth.json (local dev fallback, i.e.
 *      one level above `dashboard/`, still outside the synced folder)
 *
 * If none of these exist, mountAuth() will throw with a clear message
 * instead of silently running unauthenticated.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------
// Credentials file location
// ---------------------------------------------------------------------

function resolveCredentialsPath() {
  if (process.env.AUTH_CREDENTIALS_FILE) {
    return process.env.AUTH_CREDENTIALS_FILE;
  }
  const vpsPath = '/home/ubuntu/.ada-dashboard-auth.json';
  if (fs.existsSync(vpsPath)) return vpsPath;

  // Local dev fallback: one directory above wherever this file's caller's
  // dashboard root is. We assume auth.js is required from server.js at
  // dashboard/src/server.js, so __dirname there is dashboard/src. We can't
  // know that from here, so the fallback is resolved relative to CWD's
  // parent-of-dashboard convention: <Antigravity>/.ada-dashboard-auth.json
  const localFallback = path.join(__dirname, '..', '.ada-dashboard-auth.json');
  return localFallback;
}

function loadCredentials(credPath) {
  if (!fs.existsSync(credPath)) {
    throw new Error(
      `[auth.js] No credentials file found at "${credPath}". ` +
      `Run "node auth.js --setup" (see README.md) to create one, or set ` +
      `AUTH_CREDENTIALS_FILE to point at an existing one.`
    );
  }
  const raw = JSON.parse(fs.readFileSync(credPath, 'utf8'));
  if (!raw.passwordHash || !raw.salt || !raw.sessionSecret) {
    throw new Error(`[auth.js] Credentials file at "${credPath}" is missing required fields.`);
  }
  return raw;
}

// ---------------------------------------------------------------------
// Password hashing (scrypt) + constant-time verification
// ---------------------------------------------------------------------

const SCRYPT_KEYLEN = 64;

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
}

function verifyPassword(password, saltHex, hashHex) {
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = hashPassword(password, salt);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

// ---------------------------------------------------------------------
// Session token: opaque, signed, stateless.
// Format: base64url(payload).base64url(hmac)
// payload = JSON { iat: <ms>, exp: <ms> }
// ---------------------------------------------------------------------

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64');
}

function signToken(payloadObj, secret) {
  const payload = b64url(JSON.stringify(payloadObj));
  const hmac = crypto.createHmac('sha256', secret).update(payload).digest();
  const sig = b64url(hmac);
  return `${payload}.${sig}`;
}

function verifyToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;

  const expectedHmac = crypto.createHmac('sha256', secret).update(payload).digest();
  const expectedSig = b64url(expectedHmac);

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  let obj;
  try {
    obj = JSON.parse(b64urlDecode(payload).toString('utf8'));
  } catch (err) {
    return null;
  }
  if (!obj || typeof obj.exp !== 'number' || Date.now() > obj.exp) return null;
  return obj;
}

// ---------------------------------------------------------------------
// Cookie helpers (no dependency — express doesn't parse cookies by
// default without cookie-parser, so we do the minimal parse ourselves)
// ---------------------------------------------------------------------

const COOKIE_NAME = 'ada_session';
// fb-1798094977148: over TLS the session cookie is __Host- prefixed (Secure, Path=/, no Domain, so a
// sibling subdomain can't set or shadow it). The old name is still accepted for one release, then cleared.
const COOKIE_NAME_TLS = '__Host-ada_session';

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = Object.create(null);
  if (!header) return out;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key || Object.prototype.hasOwnProperty.call(out, key)) return;   // first occurrence wins
    try { out[key] = decodeURIComponent(val); } catch (e) { /* bad escape: skip this value */ }
  });
  return out;
}

function isRequestOverTLS(req) {
  // Trust req.secure (set correctly if `app.set('trust proxy', ...)` is
  // configured and Caddy sets X-Forwarded-Proto) OR a direct TLS socket.
  if (req.secure) return true;
  const xfProto = req.headers['x-forwarded-proto'];
  if (xfProto && xfProto.split(',')[0].trim() === 'https') return true;
  return false;
}

function buildCookieHeader(token, req) {
  const tls = isRequestOverTLS(req);
  const parts = [
    `${tls ? COOKIE_NAME_TLS : COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (tls) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie(name, tls) {
  const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (tls) parts.push('Secure');
  return parts.join('; ');
}

// Returns an array of Set-Cookie values: over TLS both the new and the old name are cleared.
function buildClearCookieHeader(req) {
  const tls = isRequestOverTLS(req);
  return tls ? [clearCookie(COOKIE_NAME_TLS, true), clearCookie(COOKIE_NAME, true)] : [clearCookie(COOKIE_NAME, false)];
}

// Session tokens a request carries, preferred name first. The old name is the one-release fallback.
function sessionTokens(req) {
  const c = parseCookies(req);
  return [c[COOKIE_NAME_TLS], c[COOKIE_NAME]].filter(Boolean);
}

// ---------------------------------------------------------------------
// Brute-force resistance: fixed-window lockout, in-memory (per process).
//
// This is a PER-KEY limiter — the key is normally the client's IP, but it
// is only ever as good as the key it's given. If the app sits behind a
// reverse proxy (Caddy, in production) and Express isn't told to trust
// it, every request's "IP" collapses to the proxy's own loopback address
// and this limiter becomes, in effect, ONE global counter shared by every
// visitor on the internet — see checkTrustProxyConfig() below, which
// exists specifically to catch that misconfiguration before it ships.
// ---------------------------------------------------------------------

const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes

// Page loads that need a sign-in go to /login and, for a plain same-site path (a pasted link such as /nutrition),
// come back to it afterwards: login.html honours ?redirect=.
function loginUrl(req) {
  const p = req.path;
  return req.method === 'GET' && p !== '/' && /^\/[A-Za-z0-9][A-Za-z0-9_\/-]{0,80}$/.test(p) && !p.startsWith('/login') ? '/login?redirect=' + encodeURIComponent(p) : '/login';
}

function createRateLimiter(maxAttempts = MAX_ATTEMPTS, lockoutMs = LOCKOUT_MS) {
  // Map<key, { count, firstAttemptAt, lockedUntil }>
  const attempts = new Map();

  function isLocked(key) {
    const rec = attempts.get(key);
    if (!rec) return false;
    if (rec.lockedUntil && Date.now() < rec.lockedUntil) return true;
    if (rec.lockedUntil && Date.now() >= rec.lockedUntil) {
      attempts.delete(key);
      return false;
    }
    return false;
  }

  function recordFailure(key) {
    const now = Date.now();
    let rec = attempts.get(key);
    if (!rec || now - rec.firstAttemptAt > lockoutMs) {
      rec = { count: 0, firstAttemptAt: now, lockedUntil: null };
    }
    rec.count += 1;
    if (rec.count >= maxAttempts) {
      rec.lockedUntil = now + lockoutMs;
    }
    attempts.set(key, rec);
  }

  function recordSuccess(key) {
    attempts.delete(key);
  }

  function remainingLockMs(key) {
    const rec = attempts.get(key);
    if (!rec || !rec.lockedUntil) return 0;
    return Math.max(0, rec.lockedUntil - Date.now());
  }

  return { isLocked, recordFailure, recordSuccess, remainingLockMs };
}

// ---------------------------------------------------------------------
// Per-account limiter (2026-11-09; replaces the 2026-08-26 global backstop).
//
// The global counter closed the distributed-attack gap, but 30 failures from
// anyone locked EVERY account out, so a stranger could keep Alex and every
// friend locked out for free. Now the backstop counts failures per username
// instead: a distributed attempt on one account still trips it, and the
// worst a stranger can do is lock that one account for a while, not everyone.
// The per-IP limiter stays the first line of defense. Usernames that don't
// exist are counted the same way, so the limiter never reveals which exist.
// ---------------------------------------------------------------------

const ACCOUNT_MAX_ATTEMPTS = 20;
const ACCOUNT_LOCKOUT_MS = 60 * 1000;          // first lock, once the 20th failure lands: 1 minute
const ACCOUNT_LOCKOUT_CAP_MS = 15 * 60 * 1000; // each further failure doubles it, up to 15 minutes

// Growing backoff instead of a fixed lock (fb-1798092923238): from the maxAttempts-th failure
// the account locks for baseLockMs, and every further failure doubles that, capped at capMs.
// The count forgets itself after capMs without a failure; a success clears it.
// `now` is injectable so tests need no real waiting.
function createAccountLimiter(maxAttempts = ACCOUNT_MAX_ATTEMPTS, baseLockMs = ACCOUNT_LOCKOUT_MS, capMs = ACCOUNT_LOCKOUT_CAP_MS, now = Date.now) {
  const attempts = new Map(); // key -> { count, lastAt, lockedUntil }
  const rec = (key) => attempts.get(key);
  function isLocked(key) {
    const r = rec(key);
    return !!(r && r.lockedUntil && now() < r.lockedUntil);
  }
  function remainingLockMs(key) {
    const r = rec(key);
    return r && r.lockedUntil ? Math.max(0, r.lockedUntil - now()) : 0;
  }
  function recordFailure(key) {
    const t = now();
    let r = rec(key);
    if (!r || t - r.lastAt > capMs + baseLockMs) r = { count: 0, lastAt: t, lockedUntil: 0 };
    r.count += 1; r.lastAt = t;
    if (r.count >= maxAttempts) {
      const over = Math.min(r.count - maxAttempts, 30);
      r.lockedUntil = t + Math.min(capMs, baseLockMs * Math.pow(2, over));
    }
    attempts.set(key, r);
  }
  function recordSuccess(key) { attempts.delete(key); }
  return { isLocked, recordFailure, recordSuccess, remainingLockMs };
}

const accountKey = (username) => 'u:' + String(username || '').trim().toLowerCase();

// ---------------------------------------------------------------------
// Ended sessions (2026-11-09). Logout records the token's `sid` until the time it
// would have expired anyway, so the list never holds more than 12 hours of logouts.
// Kept in a file so a restart doesn't bring logged-out sessions back. Tokens from
// before this change carry no `sid` and simply run out their 12 hours.
// ---------------------------------------------------------------------

function createRevocationStore(file) {
  let map = new Map();   // sid -> exp (ms)
  if (file) {
    try { map = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); } catch (e) { /* none yet */ }
  }
  const prune = () => { const now = Date.now(); for (const [k, exp] of map) if (exp <= now) map.delete(k); };
  return {
    has(sid) { if (!sid) return false; const exp = map.get(sid); return !!exp && exp > Date.now(); },
    add(sid, exp) {
      prune(); map.set(sid, exp);
      if (!file) return;
      try {
        const tmp = file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(map)), { mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch (e) { console.error('[auth.js] could not save ended sessions:', e.message); }
    },
  };
}

// ---------------------------------------------------------------------
// requireAuth middleware
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// Local token (fb-1798092923264, phase A). Local scripts send X-Ada-Local: <token>, the contents
// of a 600 file. A valid token = the system admin from any address (a bearer secret); a WRONG
// token is refused outright, never falling back to IP trust. Loopback calls WITHOUT a token still
// pass unless ADA_LOCAL_REQUIRE_TOKEN=1, but are counted so callers can be migrated before phase B.
// ---------------------------------------------------------------------
const LOCAL_TOKEN_HEADER = 'x-ada-local';
function defaultLocalTokenFile() {
  return process.env.ADA_LOCAL_TOKEN_FILE || path.join(process.env.HOME || require('os').homedir(), 'ops/secrets/dashboard-local.token');
}

function createLocalTrust(opts) {
  opts = opts || {};
  const fileFn = () => opts.tokenFile || defaultLocalTokenFile();
  let cache = { file: null, mtimeMs: -1, size: -1, digest: null };
  function currentDigest() {
    const file = fileFn();
    let st;
    try { st = fs.statSync(file); } catch (e) { cache = { file, mtimeMs: -1, size: -1, digest: null }; return null; }
    if (cache.file === file && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.digest;   // re-read only when it changes
    let digest = null;
    try {
      const t = fs.readFileSync(file, 'utf8').trim();
      if (t) digest = crypto.createHash('sha256').update(t).digest();
    } catch (e) { /* unreadable: no token configured */ }
    cache = { file, mtimeMs: st.mtimeMs, size: st.size, digest };
    return digest;
  }
  // 'none' = no header; 'ok' = valid; 'bad' = header present but wrong (or no token configured).
  function check(req) {
    let h = req.headers && req.headers[LOCAL_TOKEN_HEADER];
    if (h === undefined) return 'none';
    if (Array.isArray(h)) h = h.join(',');
    const want = currentDigest();
    if (!want || typeof h !== 'string' || !h) return 'bad';
    const got = crypto.createHash('sha256').update(h.trim()).digest();   // hash both sides: equal length for timingSafeEqual
    return crypto.timingSafeEqual(got, want) ? 'ok' : 'bad';
  }
  const requireToken = () => opts.requireToken !== undefined ? !!opts.requireToken : process.env.ADA_LOCAL_REQUIRE_TOKEN === '1';
  const seen = new Map();   // "METHOD path" -> { method, path, count, first, last }
  function note(req) {
    const p = req.path || '';
    if (p === '/api/local-trust-report') return;
    const key = req.method + ' ' + p;
    let e = seen.get(key);
    if (!e) {
      if (seen.size >= 500) return;   // bound memory
      e = { method: req.method, path: p, count: 0, first: new Date().toISOString(), last: null };
      seen.set(key, e);
    }
    e.count++; e.last = new Date().toISOString();
  }
  function report() {
    return Array.from(seen.values()).sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0));
  }
  function handler(req, res) {
    if (!req.user || !(req.user.loopback === true || req.user.role === 'admin')) return res.status(403).json({ error: 'Not available for your account.' });
    const rows = report();
    res.json({ requireToken: requireToken(), tokenConfigured: !!currentDigest(), total: rows.reduce((n, r) => n + r.count, 0), callers: rows });
  }
  return { check, note, report, handler, requireToken };
}

function makeRequireAuth(getSecret, exempt, users, revoked, localTrust) {
  return function requireAuth(req, res, next) {
    // Caller-supplied exemption (e.g. the remote Mac bridge authenticating
    // with a shared token instead of a browser session cookie). The predicate
    // decides BOTH that the path is exempt-eligible AND that the credential
    // is valid — a bare path check here would be an unauthenticated hole.
    if (typeof exempt === 'function' && exempt(req)) {
      req.user = { username: 'system', role: 'admin', loopback: true };   // loopback flag: only these two branches set it
      return next();
    }

    // Allow local tools (like the Antigravity Bridge Daemon) to bypass auth
    const ip = getClientIp(req);
    const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
    const tok = localTrust.check(req);
    if (tok === 'ok') {
      req.user = { username: 'system', role: 'admin', loopback: true, localToken: true };   // loopback flag: only these branches set it
      return next();
    }
    if (tok === 'bad') {   // wrong token: refused even from loopback (never falls back to IP trust)
      if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Unauthorized' });
      return res.redirect(loginUrl(req));
    }
    if (isLoopback) {
      localTrust.note(req);
      if (!localTrust.requireToken()) {   // ADA_LOCAL_REQUIRE_TOKEN=1 skips this: no IP trust, falls to the cookie check
        req.user = { username: 'system', role: 'admin', loopback: true };   // loopback flag: only these branches set it
        return next();
      }
    }

    let session = null;
    for (const token of sessionTokens(req)) { session = verifyToken(token, getSecret()); if (session) break; }
    if (session && revoked && revoked.has(session.sid)) session = null;   // logged out
    if (!session) {
      // Distinguish API calls (JSON 401) from page loads (redirect to /login)
      if (req.path.startsWith('/api/')) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      return res.redirect(loginUrl(req));
    }
    // Multi-user (fb-1790201502191): the token names a user and a password
    // version. Resolved against the user store on EVERY request, so disabling
    // an account or resetting its password ends its sessions at once.
    // Tokens minted before users existed carry no `u`: they were admin tokens.
    const user = users ? users.find(session.u || 'alex') : { username: 'alex', role: 'admin', pv: 0 };
    if (!user || user.disabled || (user.pv || 0) !== (session.pv || 0)) {
      if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Unauthorized' });
      return res.redirect(loginUrl(req));
    }
    req.session = session;
    req.user = { username: user.username, role: user.role };
    next();
  };
}

// ---------------------------------------------------------------------
// User store (fb-1790201502191). data/users.json:
//   [{ username, role: 'admin'|'303'|'guest', salt, passwordHash, pv, disabled, createdAt,
//      displayName, color, avatar }]
// Roles (Alex, 2026-11-09): admin (no limits), 303 (household), guest. The old
// 'pages' role reads as guest.
// Absent file = one admin, 'alex', whose password is the original
// credentials file's — so enabling users changes nothing for Alex.
// ---------------------------------------------------------------------
const USERNAME_RE = /^[a-z][a-z0-9_-]{1,31}$/;
// Names no new account may take: 'system' is the loopback stand-in, 'alex' is the seeded owner account (the seed bypasses create()).
const RESERVED_USERNAMES = ['system', 'alex', 'admin', 'root'];
const ROLES = ['admin', '303', 'guest'];
const COLOR_RE = /^#[0-9a-f]{6}$/;
const cleanDisplayName = (v) => String(v || '').replace(/[<>"'`\\\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
function createUserStore(usersFile, creds) {
  let cache = null;
  const seed = () => [{ username: 'alex', role: 'admin', salt: creds.salt, passwordHash: creds.passwordHash, pv: 0, createdAt: creds.createdAt || null }];
  const load = () => {
    if (cache) return cache;
    try { cache = fs.existsSync(usersFile) ? JSON.parse(fs.readFileSync(usersFile, 'utf8')) : seed(); } catch (e) { cache = seed(); }
    if (!Array.isArray(cache) || !cache.some(u => u.role === 'admin')) cache = seed();
    cache.forEach(u => { if (!ROLES.includes(u.role)) u.role = 'guest'; });   // 'pages' (and anything unknown) is guest
    return cache;
  };
  const save = (list) => {
    fs.mkdirSync(path.dirname(usersFile), { recursive: true });
    fs.writeFileSync(usersFile, JSON.stringify(list, null, 2), { mode: 0o600 });
    cache = list;
  };
  const pub = (u) => ({ username: u.username, role: u.role, disabled: !!u.disabled, createdAt: u.createdAt || null,
    displayName: u.displayName || u.username, color: u.color || null, avatar: u.avatar || null });
  const setProfile = (u, { displayName, color, avatar }) => {
    if (displayName !== undefined) {
      const d = cleanDisplayName(displayName);
      if (!d) throw new Error('Display name: 1–40 characters.');
      u.displayName = d;
    }
    if (color !== undefined) {
      if (color !== null && !COLOR_RE.test(String(color))) throw new Error('Colour must look like #a1b2c3.');
      u.color = color;
    }
    if (avatar !== undefined) u.avatar = avatar;   // server-made path only (server.js writes it)
  };
  const setPw = (u, password) => {
    const salt = crypto.randomBytes(16);
    u.salt = salt.toString('hex');
    u.passwordHash = hashPassword(password, salt).toString('hex');
    u.pv = (u.pv || 0) + 1;
  };
  return {
    find: (name) => load().find(u => u.username === String(name || '').toLowerCase()) || null,
    list: () => load().map(pub),
    create: ({ username, password, role, displayName, color }) => {
      const name = String(username || '').trim().toLowerCase();
      if (!USERNAME_RE.test(name)) throw new Error('Username: 2–32 characters, lowercase letters, digits, - or _, starting with a letter.');
      if (RESERVED_USERNAMES.includes(name)) throw new Error('That username is reserved.');
      if (typeof password !== 'string' || password.length < 8) throw new Error('Password must be at least 8 characters.');
      const list = load().slice();
      if (list.some(u => u.username === name)) throw new Error('That username is taken.');
      const u = { username: name, role: ROLES.includes(role) ? role : 'guest', pv: -1, createdAt: new Date().toISOString() };
      setProfile(u, { displayName: displayName === undefined ? name : displayName, color });
      setPw(u, password);
      list.push(u); save(list);
      return pub(u);
    },
    update: (name, { password, disabled, role, displayName, color, avatar }) => {
      const list = load().map(u => ({ ...u }));
      const u = list.find(x => x.username === String(name || '').toLowerCase());
      if (!u) throw new Error('No such user.');
      if (password !== undefined) {
        if (typeof password !== 'string' || password.length < 8) throw new Error('Password must be at least 8 characters.');
        setPw(u, password);
      }
      if (disabled !== undefined) {
        if (u.role === 'admin' && disabled && list.filter(x => x.role === 'admin' && !x.disabled).length <= 1) throw new Error('Cannot disable the last admin.');
        u.disabled = !!disabled;
        if (disabled) u.pv = (u.pv || 0) + 1;     // end its sessions
      }
      if (role !== undefined && role !== u.role) {
        if (!ROLES.includes(role)) throw new Error('Unknown role.');
        if (u.role === 'admin' && list.filter(x => x.role === 'admin' && !x.disabled).length <= 1) throw new Error('Cannot change the last admin.');
        u.role = role;
      }
      setProfile(u, { displayName, color, avatar });
      save(list);
      return pub(u);
    },
    verify: (name, password) => {
      const u = load().find(x => x.username === String(name || '').trim().toLowerCase());
      // Always run scrypt, so an unknown username costs the same as a wrong password.
      const ok = u ? verifyPassword(password, u.salt, u.passwordHash) : (verifyPassword(password, creds.salt, creds.passwordHash) && false);
      return ok && !u.disabled ? u : null;
    }
  };
}

// ---------------------------------------------------------------------
// 'trust proxy' check — this is the load-bearing safety check the
// dispatcher's review caught missing. Without app.set('trust proxy', ...)
// configured correctly, behind Caddy in production:
//
//   1. req.secure is always false, so the session cookie NEVER gets the
//      Secure flag, even when Alex is genuinely on HTTPS.
//   2. req.ip is always the proxy's own address (127.0.0.1) for EVERY
//      visitor, so the per-IP brute-force limiter above collapses into a
//      single counter shared by the whole internet — anyone can lock
//      Alex out of his own dashboard with 5 bad requests. This is a
//      denial-of-service dressed up as a security feature.
//
// This must be caught loudly, not left as a passing code comment (which
// is exactly the state the dispatcher found and flagged).
// ---------------------------------------------------------------------

function isTrustProxyConfigured(app) {
  const setting = app.get('trust proxy');
  // Express's default is `false`. Any other value (a number of hops, a
  // string like 'loopback', a boolean true, a custom function) counts as
  // configured — we are not in the business of judging whether the VALUE
  // is correct for this deployment, only whether it was set at all.
  return setting !== false && setting !== undefined;
}

function trustProxyWarningText() {
  return [
    '',
    '========================================================================',
    '[auth.js] WARNING: Express "trust proxy" is not configured.',
    '',
    'If this server is running behind a reverse proxy (Caddy, in production',
    'on the VPS), this means:',
    '  1. The session cookie will NEVER get the Secure flag, even over real',
    '     HTTPS, because req.secure is always false without this setting.',
    '  2. req.ip is always the PROXY\'S OWN address for every visitor, which',
    '     collapses the per-IP brute-force lockout into ONE GLOBAL counter.',
    '     Anyone on the internet can lock Alex out with 5 bad requests.',
    '',
    'Fix: before calling mountAuth(app), add (matching the number of proxy',
    'hops in front of this process — Caddy reverse-proxying directly to',
    'this process on the same VPS is exactly one hop):',
    '',
    "    app.set('trust proxy', 1);",
    '',
    'See Integration Spec.md for the exact placement. If this process is',
    'NOT behind any proxy (e.g. local development), this warning is safe',
    'to ignore — or pass { behindProxy: false } to mountAuth() to silence it.',
    '========================================================================',
    '',
  ].join('\n');
}

/**
 * Checks the app's trust-proxy configuration and either throws, warns, or
 * says nothing, depending on `behindProxy`:
 *   - behindProxy === true  -> REQUIRED. Throws if not configured. Use
 *     this in production (see Integration Spec.md).
 *   - behindProxy === false -> Not behind a proxy (e.g. local dev). No
 *     warning either way.
 *   - behindProxy === undefined (default) -> Unknown. Warns loudly if not
 *     configured, but does not throw, since a bare `node server.js` run
 *     locally with no proxy in front of it is a legitimate case this
 *     module can't distinguish from a misconfigured production deploy.
 */
function checkTrustProxyConfig(app, behindProxy) {
  const configured = isTrustProxyConfigured(app);
  if (configured) return;

  if (behindProxy === true) {
    throw new Error(
      '[auth.js] mountAuth() was called with { behindProxy: true } but ' +
      "Express \"trust proxy\" is not set. Call app.set('trust proxy', 1) " +
      '(or the correct hop count) BEFORE calling mountAuth(app). Refusing ' +
      'to start with a config that would silently collapse the per-IP ' +
      'brute-force lockout into a single global one. See Integration Spec.md.'
    );
  }
  if (behindProxy === false) {
    return; // explicitly not behind a proxy — nothing to warn about
  }
  // behindProxy left unspecified: warn, don't crash.
  console.warn(trustProxyWarningText());
}

// Detects the live symptom of the misconfiguration on an actual incoming
// request — an X-Forwarded-For header is present (meaning something IS
// proxying this request) but trust proxy still isn't configured, so
// Express is ignoring it. Logged once per process to avoid log-flooding
// under exactly the attack this is warning about.
let liveMismatchWarned = false;
function warnIfLiveProxyMismatch(req, app) {
  if (liveMismatchWarned) return;
  if (isTrustProxyConfigured(app)) return;
  if (req.headers['x-forwarded-for']) {
    liveMismatchWarned = true;
    console.error(
      '[auth.js] ERROR: received a request with an X-Forwarded-For header ' +
      'while "trust proxy" is unconfigured. This process IS behind a proxy ' +
      'and the per-IP brute-force lockout is currently a GLOBAL lockout ' +
      "shared by every visitor. Fix: app.set('trust proxy', 1) before " +
      'mountAuth(app). (This message will not repeat.)'
    );
  }
}

function getClientIp(req) {
  // req.ip is Express's own computed value — correct automatically once
  // 'trust proxy' is configured (see above). Fall back to the raw socket
  // address only if req.ip is somehow unavailable.
  return req.ip || req.connection?.remoteAddress || req.socket?.remoteAddress || 'unknown';
}

// ---------------------------------------------------------------------
// Trusted device (fb-1798092923238). A successful login also sets a signed 90-day cookie naming
// the user. A login attempt carrying a valid one for THAT username skips the per-account lock, so
// strangers failing from other IPs can't keep the owner out. Per-IP limits still apply. Valid =
// signature ok (key derived from the session secret, so a session cookie can't pass as one), not
// expired, same username, and the user's password version unchanged (a reset ends it).
// ---------------------------------------------------------------------
const TRUSTED_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const TRUSTED_COOKIE = 'ada_trusted';
const TRUSTED_COOKIE_TLS = '__Host-ada_trusted';
const trustedSecret = (secret) => crypto.createHmac('sha256', secret).update('trusted-device').digest('hex');

function makeTrustedToken(username, pv, secret, now = Date.now()) {
  return signToken({ u: String(username).toLowerCase(), pv: pv || 0, iat: now, exp: now + TRUSTED_TTL_MS, r: b64url(crypto.randomBytes(12)) }, trustedSecret(secret));
}

function isTrustedDevice(req, username, pv, secret) {
  const cookies = parseCookies(req);
  for (const name of [TRUSTED_COOKIE_TLS, TRUSTED_COOKIE]) {
    const t = cookies[name] && verifyToken(cookies[name], trustedSecret(secret));
    if (t && t.u === String(username || '').trim().toLowerCase() && (t.pv || 0) === (pv || 0)
        && typeof t.iat === 'number' && Date.now() - t.iat <= TRUSTED_TTL_MS) return true;
  }
  return false;
}

function buildTrustedCookieHeader(token, req) {
  const tls = isRequestOverTLS(req);
  const parts = [`${tls ? TRUSTED_COOKIE_TLS : TRUSTED_COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(TRUSTED_TTL_MS / 1000)}`];
  if (tls) parts.push('Secure');
  return parts.join('; ');
}

// ---------------------------------------------------------------------
// Password re-check for the console unlock (fb-1798092923111). Same verifier and the same two
// limiters as /api/login, so a wrong guess here counts against the same lockouts.
// verify(username, password) -> truthy when right. Returns { ok } or { ok:false, status, error }.
// ---------------------------------------------------------------------
function createPasswordChecker({ limiter, accountLimiter, verify }) {
  return function checkPassword(ip, username, password, opts) {
    const trusted = !!(opts && opts.trusted);   // trusted device: the account lock neither blocks nor counts
    if (limiter.isLocked(ip)) return { ok: false, status: 429, error: `Too many failed attempts. Try again in ${Math.ceil(limiter.remainingLockMs(ip) / 1000)}s.` };
    const acct = accountKey(username);
    if (!trusted && accountLimiter.isLocked(acct)) return { ok: false, status: 429, error: `Too many failed attempts for this account. Try again in ${Math.ceil(accountLimiter.remainingLockMs(acct) / 1000)}s.` };
    if (typeof password !== 'string' || !password) return { ok: false, status: 400, error: 'Password required.' };
    if (!verify(username, password)) {
      limiter.recordFailure(ip); if (!trusted) accountLimiter.recordFailure(acct);
      return { ok: false, status: 401, error: 'Incorrect password.' };
    }
    limiter.recordSuccess(ip); accountLimiter.recordSuccess(acct);
    return { ok: true };
  };
}

// ---------------------------------------------------------------------
// mountAuth(app, options)
// ---------------------------------------------------------------------

function mountAuth(app, options = {}) {
  const credPath = options.credentialsFile || resolveCredentialsPath();
  const creds = loadCredentials(credPath);
  const limiter = createRateLimiter(options.maxAttempts, options.lockoutMs);
  const accountLimiter = createAccountLimiter(options.accountMaxAttempts, options.accountLockoutMs);
  const loginHtmlPath = options.loginHtmlFile || path.join(__dirname, 'login.html');

  checkTrustProxyConfig(app, options.behindProxy);

  // Per-instance secret (2026-11-09): live and staging read the same credentials file, so with
  // one secret a staging login was a valid live login. `secretContext` (server.js passes '' on
  // live, 'port-<PORT>' elsewhere) derives a different key per instance; live's is unchanged.
  const secret = options.secretContext
    ? crypto.createHmac('sha256', creds.sessionSecret).update('instance:' + options.secretContext).digest('hex')
    : creds.sessionSecret;
  const getSecret = () => secret;
  const users = options.usersFile ? createUserStore(options.usersFile, creds) : null;
  const revoked = createRevocationStore(options.revokedFile || (options.usersFile ? path.join(path.dirname(options.usersFile), 'revoked-sessions.json') : null));
  const localTrust = createLocalTrust({ tokenFile: options.localTokenFile, requireToken: options.requireLocalToken });
  const requireAuth = makeRequireAuth(getSecret, options.exempt, users, revoked, localTrust);

  // GET /login — serve the login page itself (must stay reachable logged out)
  app.get('/login', (req, res) => {
    res.sendFile(loginHtmlPath);
  });

  // POST /api/login — check password, set cookie
  // (relies on express.json() already being mounted globally in server.js,
  // ahead of this call — see Integration Spec.md)
  app.post('/api/login', (req, res) => {
    warnIfLiveProxyMismatch(req, app);
    const ip = getClientIp(req);

    if (limiter.isLocked(ip)) {
      const waitMs = limiter.remainingLockMs(ip);
      return res.status(429).json({
        error: `Too many failed attempts. Try again in ${Math.ceil(waitMs / 1000)}s.`,
      });
    }

    const password = req.body && req.body.password;
    const username = req.body && req.body.username;
    if (typeof password !== 'string' || password.length === 0 || (users && (typeof username !== 'string' || !username.trim()))) {
      return res.status(400).json({ error: users ? 'Username and password required.' : 'Password required.' });
    }

    const acct = accountKey(users ? username : 'alex');
    const target = users ? users.find(username) : { username: 'alex', pv: 0 };
    const trusted = !!target && isTrustedDevice(req, target.username, target.pv || 0, getSecret());
    if (!trusted && accountLimiter.isLocked(acct)) {
      const waitMs = accountLimiter.remainingLockMs(acct);
      return res.status(429).json({
        error: `Too many failed attempts for this account. Try again in ${Math.ceil(waitMs / 1000)}s.`,
      });
    }

    const user = users ? users.verify(username, password) : (verifyPassword(password, creds.salt, creds.passwordHash) ? { username: 'alex', pv: 0 } : null);
    if (!user) {
      limiter.recordFailure(ip);
      if (!trusted) accountLimiter.recordFailure(acct);   // a trusted device's typo never feeds the account lock
      return res.status(401).json({ error: users ? 'Incorrect username or password.' : 'Incorrect password.' });
    }

    limiter.recordSuccess(ip);
    accountLimiter.recordSuccess(acct);
    const now = Date.now();
    const token = signToken({ iat: now, exp: now + SESSION_TTL_MS, u: user.username, pv: user.pv || 0, sid: b64url(crypto.randomBytes(12)) }, getSecret());
    // Over TLS also clear the old-name cookie so only the __Host- one remains.
    res.setHeader('Set-Cookie', [buildCookieHeader(token, req), ...(isRequestOverTLS(req) ? [clearCookie(COOKIE_NAME, true)] : []), buildTrustedCookieHeader(makeTrustedToken(user.username, user.pv || 0, getSecret(), now), req)]);
    res.json({ ok: true });
  });

  // POST /api/logout — end the session on the server (2026-11-09), then clear the cookie.
  // Tokens are stateless, so a copied cookie used to keep working until it expired.
  app.post('/api/logout', (req, res) => {
    for (const token of sessionTokens(req)) {
      const session = verifyToken(token, getSecret());
      if (session && session.sid) revoked.add(session.sid, session.exp);
    }
    res.setHeader('Set-Cookie', buildClearCookieHeader(req));
    res.json({ ok: true });
  });

  const checkPassword = createPasswordChecker({
    limiter, accountLimiter,
    verify: (u, pw) => (users ? users.verify(u, pw) : verifyPassword(pw, creds.salt, creds.passwordHash)),
  });
  return { requireAuth, users, checkPassword, localTrustReport: localTrust.handler, isTrustedDevice: (req, username) => { const u = users ? users.find(username) : { username: 'alex', pv: 0 }; return !!u && isTrustedDevice(req, u.username, u.pv || 0, getSecret()); } };
}

// ---------------------------------------------------------------------
// CLI setup helper: `node auth.js --setup` writes a fresh credentials file.
// ---------------------------------------------------------------------

function setupCli() {
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  const targetArg = process.argv.find(a => a.startsWith('--out='));
  const outPath = targetArg
    ? targetArg.slice('--out='.length)
    : path.join(__dirname, '..', '.ada-dashboard-auth.json');

  rl.question('New dashboard password: ', (password) => {
    rl.close();
    if (!password || password.length < 8) {
      console.error('Password must be at least 8 characters. Aborting.');
      process.exit(1);
    }
    const salt = crypto.randomBytes(16);
    const hash = hashPassword(password, salt);
    const sessionSecret = crypto.randomBytes(32).toString('hex');
    const out = {
      passwordHash: hash.toString('hex'),
      salt: salt.toString('hex'),
      sessionSecret,
      createdAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2), { mode: 0o600 });
    console.log(`Credentials written to ${outPath} (mode 600).`);
    console.log('Keep this file OUTSIDE the dashboard/ folder that deploy.sh rsyncs.');
  });
}

if (require.main === module && process.argv.includes('--setup')) {
  setupCli();
}

module.exports = { loginUrl,
  createPasswordChecker,
  createRateLimiter,
  createAccountLimiter,
  makeTrustedToken,
  isTrustedDevice,
  TRUSTED_COOKIE,
  TRUSTED_COOKIE_TLS,
  TRUSTED_TTL_MS,
  createUserStore,
  mountAuth,
  resolveCredentialsPath,
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  parseCookies,
  isTrustProxyConfigured,
  getClientIp,
  COOKIE_NAME,
  COOKIE_NAME_TLS,
  SESSION_TTL_MS,
  ROLES,
  USERNAME_RE,
  RESERVED_USERNAMES,
};
