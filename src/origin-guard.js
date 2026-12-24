// Cross-site request refusal (fb-1798092923207). SameSite=Strict is the only other CSRF defence, and sibling hosts such
// as n8n.303dashboard.duckdns.org are same-site, so a state-changing request must also come from our own origin.
// Rule: for any method except GET/HEAD/OPTIONS, an Origin header (or, when absent, a Referer) must name an allowed
// origin. Neither header (curl, loopback scripts, n8n/Grimoire server-to-server calls) passes.
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function defaultOrigins(port) {
  const ports = [...new Set([String(port || 3000), '3000', '3001'])];   // live and staging, loopback only
  return ['https://303dashboard.duckdns.org', ...ports.flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`])];
}

function allowedOrigins(env = process.env, port = env.PORT) {
  const raw = env.ALLOWED_ORIGINS;
  if (raw && raw.trim()) return raw.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return defaultOrigins(port);
}

function originOf(value) {
  try { const u = new URL(value); return u.origin === 'null' ? null : u.origin; } catch (e) { return null; }
}

function create({ allowed = allowedOrigins() } = {}) {
  const ok = new Set(allowed);
  return function originGuard(req, res, next) {
    if (SAFE.has(req.method)) return next();
    const origin = req.headers.origin;
    const referer = req.headers.referer;
    if (origin !== undefined) {
      if (ok.has(String(origin))) return next();   // 'null' and anything else foreign falls through to refusal
    } else if (referer !== undefined) {
      const o = originOf(String(referer));
      if (o && ok.has(o)) return next();
    } else {
      return next();
    }
    return res.status(403).json({ error: 'Cross-site request refused.' });
  };
}

module.exports = { create, allowedOrigins, defaultOrigins, originOf };
