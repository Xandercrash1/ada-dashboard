'use strict';
// Limits how often GET /api/messages?refresh=1 may run a real KV pull.
// Cloudflare KV allows 1,000 list operations a day, shared by live and staging.
// Non-admins: a refresh is honoured at most once per 60 s server-wide.
// Admins: at most one real pull per 10 s server-wide.
// Otherwise the caller serves the stored messages as if refresh weren't set.
function createRefreshLimiter({ now = Date.now, userMs = 60000, adminMs = 10000 } = {}) {
  let lastUser = -Infinity, lastAdmin = -Infinity;
  return {
    // Returns true when the caller may run a real pull now (and records it).
    allow(isAdmin) {
      const t = now();
      if (isAdmin) {
        if (t - lastAdmin < adminMs) return false;
        lastAdmin = t; return true;
      }
      if (t - lastUser < userMs) return false;
      lastUser = t; return true;
    },
  };
}
// Express handler body: injectable puller, so tests never touch Cloudflare.
async function maybeRefresh({ query, isAdmin, limiter, pull }) {
  if (query && query.refresh === '1' && limiter.allow(isAdmin)) { await pull(); return true; }
  return false;
}
module.exports = { createRefreshLimiter, maybeRefresh };
