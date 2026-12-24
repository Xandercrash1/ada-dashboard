// What a pages user may store as a widget (fb-1798092923080). One allow-listed
// <ada-*> element, each attribute checked against its own pattern. The browser
// decodes character references (&#60 with no semicolon is enough), and widgets
// read attributes back with getAttribute(), so '&' and backtick are never allowed.
const SAFE_WIDGET_TAGS = {
  'ada-clock': ['format', 'font'], 'ada-analog-clock': [], 'ada-countdown': ['target', 'title'],
  'ada-timer': ['minutes', 'title'], 'ada-stopwatch': ['title'], 'ada-greeting': ['name'],
  'ada-weather': [], 'ada-photo-frame': ['library', 'interval'],
  'ada-todo': []   // shows only the viewer's own tagged tasks (fb-1790204578669)
};
// Free text: letters, digits, space, basic punctuation. No & < > " ' ` ; ( ) { } \
const TEXT = /^[\p{L}\p{N}\p{Extended_Pictographic} .,!?:\-_#@%*+=\/]{0,100}$/u;
const ATTR_PATTERNS = {
  theme: /^[A-Za-z0-9#-]{1,30}$/,          // enum or hex colour
  accent: /^[a-z0-9-]{1,30}$/,
  format: /^[A-Za-z0-9: ]{1,20}$/,
  font: /^[A-Za-z0-9 ,'-]{1,80}$/,         // font-family list
  target: /^[A-Za-z0-9T:. +,\/-]{1,40}$/,         // date / datetime
  minutes: /^[0-9]{1,4}$/,
  interval: /^[0-9]{1,5}$/,
  title: TEXT, name: TEXT,
  library: /^[A-Za-z0-9 _.-]{1,60}$/
};
const GENERIC = /^[^;(){}<>"\\&`]{0,200}$/;
function attrOk(k, v) {
  if (/[&`]/.test(v)) return false;
  const p = ATTR_PATTERNS[k];
  return p ? p.test(v) : GENERIC.test(v);
}
function restrictWidgetHtml(html) {
  const m = /^\s*<(ada-[a-z-]+)((?:\s+[a-z][a-z0-9-]*="[^"<>]*")*)\s*>\s*<\/\1>\s*$/.exec(String(html || ''));
  if (!m || !SAFE_WIDGET_TAGS[m[1]]) return '';
  const allowed = new Set([...SAFE_WIDGET_TAGS[m[1]], 'theme', 'accent']);
  const attrs = [...m[2].matchAll(/([a-z][a-z0-9-]*)="([^"<>]*)"/g)]
    .filter(([, k, v]) => allowed.has(k) && attrOk(k, v))
    .map(([, k, v]) => `${k}="${v}"`);
  return `<${m[1]}${attrs.length ? ' ' + attrs.join(' ') : ''}></${m[1]}>`;
}
module.exports = { SAFE_WIDGET_TAGS, restrictWidgetHtml, attrOk };
