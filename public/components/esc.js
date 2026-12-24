// Shared escaping for attribute-derived values (fb-1798092923080).
// Widget attributes are user-supplied text: never put them into innerHTML raw.
export function esc(s) {
  return String(s ?? '').replace(/[&<>"'`]/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;'
  }[c]));
}
// A value that ends up inside a class="" attribute (accent, theme, icon): [a-z0-9-] only.
export function cls(v, fallback = '') {
  const s = String(v ?? '').toLowerCase();
  return /^[a-z0-9-]{1,40}$/.test(s) ? s : fallback;
}
// A CSS value placed into a style="" attribute (clock theme colour, font family).
export function cssVal(v, fallback = '') {
  const s = String(v ?? '');
  return /^[A-Za-z0-9#,' -]{1,80}$/.test(s) ? s : fallback;
}
