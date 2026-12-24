'use strict';
// Media safety: only raster images may be uploaded, and /media responses are
// locked down so nothing stored there can run script from the app origin.
const IMAGE_EXTS = ['webp', 'png', 'jpg', 'jpeg', 'gif'];

function extOf(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

function isAllowedImageUpload(filename, mimeType) {
  return IMAGE_EXTS.includes(extOf(filename)) && /^image\//.test(mimeType || '') && mimeType !== 'image/svg+xml';
}

function mediaHeaders(filePath) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox',
  };
  if (!IMAGE_EXTS.includes(extOf(filePath))) h['Content-Disposition'] = 'attachment';
  return h;
}

module.exports = { IMAGE_EXTS, extOf, isAllowedImageUpload, mediaHeaders };
