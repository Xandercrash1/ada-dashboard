// Response headers (fb-1798092923111, fb-1798093729905). A strict script-src needs the inline handlers removed first: out of scope.
// The dashboard frames its own user-project sites (/api/user-projects/:id/site), so those get SAMEORIGIN instead of DENY.
const FRAMEABLE = /^\/api\/user-projects\/[^/]+\/site\/?$/;
function create({ app } = {}) {
  if (app) app.disable('x-powered-by');
  return function securityHeaders(req, res, next) {
    const frameable = FRAMEABLE.test(req.path);
    res.removeHeader('X-Powered-By');
    res.setHeader('Content-Security-Policy', `object-src 'none'; base-uri 'none'; frame-ancestors ${frameable ? "'self'" : "'none'"}`);
    res.setHeader('X-Frame-Options', frameable ? 'SAMEORIGIN' : 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    next();
  };
}
module.exports = { create, FRAMEABLE };
