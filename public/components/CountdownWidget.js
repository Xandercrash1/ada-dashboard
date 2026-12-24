import { esc, cls } from './esc.js';
class CountdownWidget extends HTMLElement {
  // Config fields the Widget Inspector renders (fb-1789015021586).
  static configSchema = [
    { attr: 'target', label: 'Count down to', type: 'datetime' },
    { attr: 'title', label: 'Title', type: 'text', default: 'Countdown' },
  ];

  connectedCallback() {
    this.classList.add("block", "w-full", "h-full");
    this.render();
    this.interval = setInterval(() => this.updateTime(), 1000);
  }
  disconnectedCallback() {
    this.classList.add("block", "w-full", "h-full"); clearInterval(this.interval); }
  static get observedAttributes() { return ['target', 'title', 'accent']; }
  attributeChangedCallback() { this.render(); }

  updateTime() {
    const targetStr = this.getAttribute('target');
    if (!targetStr) return;
    const targetDate = new Date(targetStr).getTime();
    const now = new Date().getTime();
    const dist = targetDate - now;

    const el = this.querySelector('.timer-text');
    if (!el) return;

    if (dist < 0) {
      el.textContent = "00:00:00:00";
      return;
    }

    const d = Math.floor(dist / (1000 * 60 * 60 * 24));
    const h = Math.floor((dist % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const m = Math.floor((dist % (1000 * 60 * 60)) / (1000 * 60));
    const s = Math.floor((dist % (1000 * 60)) / 1000);

    const pad = n => n.toString().padStart(2, '0');
    el.textContent = `${pad(d)}d ${pad(h)}h ${pad(m)}m ${pad(s)}s`;
  }

  render() {
    const theme = cls(this.getAttribute('theme'), 'transparent');
    const accent = cls(this.getAttribute('accent'), 'indigo');
    let bgClass = '';
    if (theme === 'glass') bgClass = 'bg-dark-bg/60 backdrop-blur-xl border border-dark-border shadow-sm';
    else if (theme === 'solid') bgClass = 'bg-dark-card border border-dark-border';
    else if (theme === 'neon') bgClass = `bg-${accent}-500/10 backdrop-blur-md border border-${accent}-500/50 shadow-[0_0_15px_rgba(0,0,0,0)] shadow-${accent}-500/30 text-${accent}-100`;
    else if (theme === 'gradient') bgClass = `bg-gradient-to-br from-${accent}-600/80 to-${accent}-900/80 backdrop-blur-md border border-${accent}-400/30 shadow-lg text-white dark`;   // 'dark': this card is dark in both modes, so its contents use their dark: colours
    else bgClass = '';

    const title = this.hasAttribute('title') ? this.getAttribute('title') : 'Countdown';
    // const accent = cls(this.getAttribute('accent'), 'indigo');
    
    this.innerHTML = `
      <div class="${bgClass} rounded-xl p-4 flex flex-col justify-between h-full">
        ${title ? `<div class="flex items-center gap-2 text-${accent}-600 dark:text-${accent}-300 mb-2"><i class="fa-solid fa-hourglass-half"></i><span class="text-xs font-semibold uppercase tracking-wider">${esc(title)}</span></div>` : ''}
        <div class="timer-text text-2xl font-bold dark:text-white text-gray-900 font-mono tracking-widest text-center mt-2">--:--:--:--</div>
      </div>
    `;
    this.updateTime();
  }
}
customElements.define('ada-countdown', CountdownWidget);
