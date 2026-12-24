'use strict';
// Keeps a saved chat session from growing forever: when it has more than
// `cap` messages, the oldest ones move (in order) to
// <archiveDir>/<session id>.jsonl and only the newest `cap` stay in the session.
const fs = require('fs');
const path = require('path');

const DEFAULT_CAP = 400;

function trimSession(session, archiveDir, cap = DEFAULT_CAP) {
  if (!session || !Array.isArray(session.messages)) return 0;
  const extra = session.messages.length - cap;
  if (!(cap > 0) || extra <= 0) return 0;
  const id = String(session.id || '');
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return 0; // never build a path from an odd id
  const old = session.messages.slice(0, extra);
  try {
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.appendFileSync(path.join(archiveDir, id + '.jsonl'), old.map(m => JSON.stringify(m)).join('\n') + '\n');
  } catch (e) {
    console.error('[session-trim] archive failed, keeping messages:', e.message);
    return 0; // never drop messages we could not archive
  }
  session.messages.splice(0, extra);
  return extra;
}

module.exports = { trimSession, DEFAULT_CAP };
