import { esc, cls } from './esc.js';
class GreetingWidget extends HTMLElement {
  // Config fields the Widget Inspector renders (fb-1789015021586).
  static configSchema = [
    { attr: 'name', label: 'Name', type: 'text', default: 'Alex' },
  ];

  connectedCallback() {
    this.classList.add("block", "w-full", "h-full"); this.render(); }
  static get observedAttributes() { return ['name']; }
  attributeChangedCallback() { this.render(); }
  
  render() {
    const theme = cls(this.getAttribute('theme'), 'transparent');
    const accent = cls(this.getAttribute('accent'), 'indigo');
    let bgClass = '';
    if (theme === 'glass') bgClass = 'bg-dark-bg/60 backdrop-blur-xl border border-dark-border shadow-sm';
    else if (theme === 'solid') bgClass = 'bg-dark-card border border-dark-border';
    else if (theme === 'neon') bgClass = `bg-${accent}-500/10 backdrop-blur-md border border-${accent}-500/50 shadow-[0_0_15px_rgba(0,0,0,0)] shadow-${accent}-500/30 text-${accent}-100`;
    else if (theme === 'gradient') bgClass = `bg-gradient-to-br from-${accent}-600/80 to-${accent}-900/80 backdrop-blur-md border border-${accent}-400/30 shadow-lg text-white`;
    else bgClass = '';

    const name = this.getAttribute('name') || 'Alex';
    const hour = new Date().getHours();
    let greeting = 'Good evening';
    let icon = 'fa-moon';
    let color = 'indigo';
    if (hour < 12) { greeting = 'Good morning'; icon = 'fa-sun'; color = 'amber'; }
    else if (hour < 18) { greeting = 'Good afternoon'; icon = 'fa-cloud-sun'; color = 'sky'; }

    this.innerHTML = `
      <div class="${bgClass} rounded-xl p-4 flex items-center gap-4 h-full">
        <div class="w-12 h-12 rounded-full bg-${color}-500/20 text-${color}-400 flex items-center justify-center text-2xl">
          <i class="fa-solid ${icon}"></i>
        </div>
        <div>
          <div class="text-gray-400 text-xs font-semibold uppercase tracking-wider">${greeting}</div>
          <div class="text-xl font-bold text-white">${esc(name)}!</div>
        </div>
      </div>
    `;
  }
}
customElements.define('ada-greeting', GreetingWidget);
