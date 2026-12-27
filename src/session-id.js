'use strict';
// New agent session ids: session-<ms>-<random hex>. The random suffix keeps two
// chats created in the same millisecond apart; an id already in use is regenerated.
const crypto = require('crypto');

function newSessionId(existing) {
  const taken = existing instanceof Set ? existing : new Set((existing || []).map(s => (s && s.id) || s));
  let id;
  do {
    id = `session-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  } while (taken.has(id));
  return id;
}

module.exports = { newSessionId };
