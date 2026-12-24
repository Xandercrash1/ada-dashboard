// Maps a page id to its document file. Ids come from URLs (Express decodes %2F),
// so anything but 'home' or a plain slug is refused (fb-1798093729832).
const path = require('path');

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function pageDocPath(pagesDir, homeFile, pageId) {
  if (pageId === 'home') return homeFile;
  if (typeof pageId !== 'string' || !PAGE_ID_RE.test(pageId)) {
    const e = new Error('Invalid page id');
    e.status = 400;
    throw e;
  }
  return path.join(pagesDir, `${pageId}.json`);
}

module.exports = { pageDocPath, PAGE_ID_RE };
