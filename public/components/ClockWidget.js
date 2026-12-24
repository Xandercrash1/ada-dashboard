import { cls, cssVal } from './esc.js';
class ClockWidget extends HTMLElement {
  // Config fields the Widget Inspector renders (fb-1789015021586).
  static configSchema = [
    { attr: 'format', label: 'Time format', type: 'select', options: [['12h', '12-hour'], ['24h', '24-hour']], default: '12h' },
    { attr: 'font', label: 'Font (CSS font-family)', type: 'text', default: "'Courier New', monospace" },
  ];

  connectedCallback() {
    this.classList.add("block", "w-full", "h-full");
    this.render();
    this.interval = setInterval(() => this.updateTime(), 1000);
  }
  disconnectedCallback() { clearInterval(this.interval); }
  static get observedAttributes() { return ['theme', 'format', 'font']; }
  attributeChangedCallback() { this.render(); }
  
  updateTime() {
    const timeEl = this.querySelector('.time');
    const dateEl = this.querySelector('.date');
    if (!timeEl || !dateEl) return;
    
    const now = new Date();
    const format = this.getAttribute('format') || '12h';
    timeEl.textContent = now.toLocaleTimeString([], { 
      hour: '2-digit', minute: '2-digit', second: '2-digit', 
      hour12: format !== '24h' 
    });
    dateEl.textContent = now.toLocaleDateString();
  }

  render() {
    const theme = cls(this.getAttribute('theme'), 'transparent');
    const accent = cls(this.getAttribute('accent'), 'indigo');
    let bgClass = '';
    let styleBg = '';
    // One text colour per theme and mode — two competing text-* classes on one
    // element let the palette order decide, which washed the clock out in light mode.
    let textClass = 'text-gray-900 dark:text-white';
    
    if (theme === 'glass') {
        bgClass = 'bg-dark-bg/60 backdrop-blur-xl border border-dark-border shadow-sm';
    } else if (theme === 'neon') {
        bgClass = `bg-${accent}-500/10 backdrop-blur-md border border-${accent}-500/50 shadow-[0_0_15px_rgba(0,0,0,0)] shadow-${accent}-500/30`;
        textClass = `text-${accent}-700 dark:text-${accent}-100`;
    } else if (theme === 'gradient') {
        bgClass = `bg-gradient-to-br from-${accent}-600/80 to-${accent}-900/80 backdrop-blur-md border border-${accent}-400/30 shadow-lg`;
        textClass = 'text-white';
    } else if (theme === 'transparent') {
        bgClass = '';
    } else {
        styleBg = `background: ${cssVal(this.getAttribute('theme'), 'transparent')};`;
    }

    const font = cssVal(this.getAttribute('font'), "'Courier New', monospace");
    this.innerHTML = `
      <div class="${bgClass} ${textClass} rounded-2xl p-4 flex flex-col items-center justify-center h-full transition-all duration-300" style="${styleBg}">
          <div class="time" style="font-family:${font};font-size:2.4rem;font-weight:700;letter-spacing:3px;"></div>
          <div class="date opacity-70" style="font-size:0.85rem;margin-top:5px;font-family: 'Inter', sans-serif;"></div>
      </div>
    `;
    this.updateTime();
  }
}
customElements.define('ada-clock', ClockWidget);
