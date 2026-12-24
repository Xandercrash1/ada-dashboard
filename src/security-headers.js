// Response headers (fb-1798092923111). A strict script-src needs the inline handlers removed first: out of scope.
function create() {
  return function securityHeaders(req, res, next) {
    res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'none'");
    next();
  };
}
module.exports = { create };
