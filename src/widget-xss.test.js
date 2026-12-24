// Stored XSS through widget attributes (fb-1798092923080). Run: node src/widget-xss.test.js
const assert = require('assert');
const { restrictWidgetHtml: R } = require('./widget-html');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('PASS ', name); } catch (e) { fail++; console.log('FAIL ', name, '-', e.message); } };

const bad = ['&#60img src=x onerror=alert(1)&#62', '&#34 onmouseover=alert(1) x=&#34', '&#x3c;b&#x3e;', '`x`', 'a&amp;b', '&lt;b&gt;', "it's", 'a;b', 'f(x)', '{x}', 'a\\b'];
for (const [tag, attr] of [['ada-countdown', 'title'], ['ada-timer', 'title'], ['ada-stopwatch', 'title'], ['ada-greeting', 'name'], ['ada-photo-frame', 'library'], ['ada-clock', 'font'], ['ada-clock', 'theme'], ['ada-countdown', 'accent'], ['ada-timer', 'minutes']])
  for (const v of bad.filter(v => !(attr === 'font' && v === "it's"))) t(`${tag} ${attr}="${v}" is dropped`, () => {
    const out = R(`<${tag} ${attr}="${v.replace(/"/g, '')}"></${tag}>`);
    assert.strictEqual(out, `<${tag}></${tag}>`, out);
  });
t('payload cannot slip in via accent', () => assert(!/&|#60/.test(R('<ada-timer accent="x&#34 onclick=alert(1)"></ada-timer>'))));
t('countdown unchanged', () => {
  const h = '<ada-countdown target="2027-01-01T00:00:00" title="New Year!" theme="glass" accent="indigo"></ada-countdown>';
  assert.strictEqual(R(h), h);
});
t('timer unchanged', () => { const h = '<ada-timer minutes="25" title="Focus time" accent="emerald"></ada-timer>'; assert.strictEqual(R(h), h); });
t('greeting unchanged', () => { const h = '<ada-greeting name="Paige" theme="gradient"></ada-greeting>'; assert.strictEqual(R(h), h); });
t('clock + photo frame unchanged', () => {
  const c = `<ada-clock format="24h" font="'Courier New', monospace"></ada-clock>`; assert.strictEqual(R(c), c);
  const p = '<ada-photo-frame library="default" interval="10"></ada-photo-frame>'; assert.strictEqual(R(p), p);
});
t('non-ASCII title allowed', () => { const h = '<ada-countdown title="Café 🎉"></ada-countdown>'; assert.strictEqual(R(h), h); });
t('unknown tag / unknown attr rejected', () => {
  assert.strictEqual(R('<img src=x onerror=alert(1)>'), '');
  assert.strictEqual(R('<ada-timer onclick="x"></ada-timer>'), '<ada-timer></ada-timer>');
});

// Client escape helper (ES module; loaded via dynamic import)
(async () => {
  const { esc, cls, cssVal } = await import('../public/components/esc.js');
  t('esc neutralises tags, quotes, backtick', () => {
    const o = esc('<img src=x onerror="a">`\'&');
    assert(!/[<>"'`]/.test(o.replace(/&(lt|gt|quot|#39|#96|amp);/g, '')), o);
  });
  t('cls whitelists [a-z0-9-]', () => {
    assert.strictEqual(cls('indigo', 'x'), 'indigo');
    assert.strictEqual(cls('a" onclick="x', 'indigo'), 'indigo');
    assert.strictEqual(cls('&#34', 'indigo'), 'indigo');
  });
  t('cssVal rejects breakouts', () => {
    assert.strictEqual(cssVal('#fff', 'x'), '#fff');
    assert.strictEqual(cssVal('red;" onload="x', 'x'), 'x');
  });
  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
