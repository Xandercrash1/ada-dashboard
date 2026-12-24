// Scratchpad: failed save shows error; re-render keeps the note (fb-1798147224252).
// Run: node src/scratchpad-widget.test.js   (tiny fake DOM; jsdom is not installed)
const assert = require('assert');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS ', name); } catch (e) { fail++; console.log('FAIL ', name, '-', e.message); } };

const mkEl = () => ({
  value: '', className: '', style: {}, listeners: {},
  classList: { add() {}, remove() {} },
  addEventListener(n, f) { this.listeners[n] = f; },
});
class FakeHTMLElement {
  constructor() { this.attrs = {}; this.kids = null; }
  classList = { add() {} };
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    this.constructor.observedAttributes.includes(k) && this.attributeChangedCallback();
  }
  set innerHTML(_) { this.kids = { textarea: mkEl(), '#scratchpad-status': mkEl(), '[data-md-preview]': mkEl() }; }
  querySelector(sel) { return this.kids ? (this.kids[sel] || null) : null; }
}
let Widget;
global.HTMLElement = FakeHTMLElement;
global.customElements = { define: (_n, c) => { Widget = c; } };
global.document = { activeElement: null };

(async () => {
  await import('../public/components/ScratchpadWidget.js');

  await t('500 response shows the error icon', async () => {
    global.fetch = async () => ({ ok: false, status: 500 });
    const w = new Widget();
    w.render();
    w.querySelector('textarea').value = 'hello';
    await w.saveText();
    assert(w.querySelector('#scratchpad-status').className.includes('fa-circle-exclamation'));
  });

  await t('ok response shows saved icon', async () => {
    global.fetch = async () => ({ ok: true, status: 200 });
    const w = new Widget();
    w.render();
    w.querySelector('textarea').value = 'hello';
    await w.saveText();
    assert(w.querySelector('#scratchpad-status').className.includes('fa-cloud-arrow-up'));
  });

  await t('theme change keeps the textarea text', () => {
    const w = new Widget();
    w.render();
    w.querySelector('textarea').value = 'my note';
    w.setAttribute('theme', 'solid');
    assert.strictEqual(w.querySelector('textarea').value, 'my note');
  });

  console.log(`${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
