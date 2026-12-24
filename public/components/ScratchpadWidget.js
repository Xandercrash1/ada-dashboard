import { cls } from './esc.js';
class ScratchpadWidget extends HTMLElement {
  constructor() {
    super();
    this.text = "";
    this.typingTimer = null;
    
    this.previewing = false;
  }

  connectedCallback() {
    this.classList.add("block", "w-full", "h-full");
    this.render();
    this.fetchText();
  }

  disconnectedCallback() {
    // Flush a pending debounced save so removal doesn't lose the last edit.
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
      this.saveText();
    }
  }

  static get observedAttributes() { return ['theme', 'accent']; }
  attributeChangedCallback() { this.render(); }

  async fetchText() {
    try {
      const res = await fetch('/api/scratchpad');
      if (res.ok) {
        const data = await res.json();
        this.text = data.text || "";
        const textarea = this.querySelector('textarea');
        if (textarea && document.activeElement !== textarea) {
          textarea.value = this.text;
          setTimeout(() => this.adjustHeight(), 50); // wait for render
          // Existing notes open already rendered (fb-1787944441070); one
          // click on the preview drops back into the editor.
          if (this.text.trim()) this.showPreview();
        }
      }
    } catch (e) {}
  }

  async saveText() {
    const textarea = this.querySelector('textarea');
    if (!textarea) return;
    this.text = textarea.value;
    
    const statusIcon = this.querySelector('#scratchpad-status');
    if (statusIcon) statusIcon.className = 'fa-solid fa-spinner fa-spin text-gray-500';

    try {
      const res = await fetch('/api/scratchpad', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: this.text })
      });
      if (!res || !res.ok) {
        // Not saved: show the error; the next input schedules another save.
        if (statusIcon) statusIcon.className = 'fa-solid fa-circle-exclamation text-rose-500';
        return;
      }
      if (statusIcon) statusIcon.className = 'fa-solid fa-cloud-arrow-up text-emerald-500';
      setTimeout(() => { if (statusIcon) statusIcon.className = 'fa-solid fa-cloud text-gray-600'; }, 2000);
    } catch (e) {
      if (statusIcon) statusIcon.className = 'fa-solid fa-circle-exclamation text-rose-500';
    }
  }

  handleInput() {
    clearTimeout(this.typingTimer);
    
    const statusIcon = this.querySelector('#scratchpad-status');
    if (statusIcon) statusIcon.className = 'fa-solid fa-pen text-amber-500';

    this.adjustHeight();
    this.typingTimer = setTimeout(() => { this.typingTimer = null; this.saveText(); }, 1000);
    // Markdown renders only after typing goes quiet, so the swap never
    // fights the keystroke flow (fb-1787944441070; tightened 5s→2s per Alex).
    
  }

  showPreview() {
    if (typeof marked === 'undefined') return;
    const textarea = this.querySelector('textarea');
    const preview = this.querySelector('[data-md-preview]');
    if (!textarea || !preview || !textarea.value.trim()) return;
    preview.innerHTML = window.safeMd(textarea.value);
    this.wireCheckboxes(preview, textarea);
    textarea.classList.add('hidden');
    preview.classList.remove('hidden');
    this.previewing = true;
  }

  // GFM task-list checkboxes come out of marked disabled. Re-enable them and
  // write toggles back into the markdown source — the i-th rendered checkbox
  // corresponds to the i-th task marker in the text, top to bottom.
  wireCheckboxes(preview, textarea) {
    preview.querySelectorAll('input[type="checkbox"]').forEach((box, i) => {
      box.disabled = false;
      box.classList.add('cursor-pointer');
      box.addEventListener('change', () => {
        let n = -1;
        textarea.value = textarea.value.replace(
          /(^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\])/gm,
          (m, pre, state, post) => {
            n++;
            if (n !== i) return m;
            return pre + (state === ' ' ? 'x' : ' ') + post;
          }
        );
        this.saveText();
        this.showPreview(); // re-render so done-item styling stays in sync
      });
    });
  }

  showEditor() {
    const textarea = this.querySelector('textarea');
    const preview = this.querySelector('[data-md-preview]');
    if (!textarea || !preview) return;
    preview.classList.add('hidden');
    textarea.classList.remove('hidden');
    this.previewing = false;
    textarea.focus();
    const end = textarea.value.length;
    textarea.setSelectionRange(end, end);
  }

  adjustHeight() {
    const textarea = this.querySelector('textarea');
    if (!textarea) return;
    
    textarea.style.height = '0px';
    const contentHeight = textarea.scrollHeight;
    textarea.style.height = contentHeight + 'px';
  }

  render() {
    // Re-rendering (theme/accent change) must not lose the note.
    const old = this.querySelector('textarea');
    if (old) this.text = old.value;
    const wasPreviewing = this.previewing;
    this.previewing = false;
    const theme = cls(this.getAttribute('theme'), 'glass');
    const accent = cls(this.getAttribute('accent'), 'amber');

    const bgClass = theme === 'transparent' ? 'bg-transparent' : 
                   theme === 'solid' ? 'bg-dark-card border border-dark-border' :
                   theme === 'neon' ? `bg-dark-card border border-${accent}-500/50 shadow-[0_0_15px_rgba(0,0,0,0)] shadow-${accent}-500/20` :
                   theme === 'gradient' ? `bg-gradient-to-br from-${accent}-50/90 to-white dark:from-${accent}-900/40 dark:to-dark-card border border-${accent}-200 dark:border-${accent}-500/30` :   // light + dark, as WeatherWidget
                   `bg-dark-bg/60 backdrop-blur-xl border border-dark-border shadow-sm`; 

    this.innerHTML = `
      <div class="${bgClass} rounded-2xl p-4 flex flex-col h-full overflow-hidden transition-all duration-300 group">
        <div class="flex items-center justify-between mb-3">
          <div class="flex items-center gap-2 text-${accent}-400">
            <i class="fa-solid fa-note-sticky text-sm"></i>
            <span class="text-xs font-bold uppercase tracking-wider">Scratchpad</span>
          </div>
          <i id="scratchpad-status" class="fa-solid fa-cloud text-gray-600 text-[10px] transition-colors"></i>
        </div>
        
        <textarea class="flex-1 w-full h-full min-h-[100px] bg-transparent border-none resize-none focus:outline-none text-gray-200 text-sm placeholder-gray-600 custom-scrollbar" placeholder="Type a quick note here... It syncs instantly across all your devices. Markdown renders when you pause."></textarea>
        <div data-md-preview class="hidden w-full overflow-y-auto custom-scrollbar cursor-text prose prose-sm dark:prose-invert max-w-none prose-p:my-1 prose-headings:my-1.5 marker:text-${accent}-400 prose-a:text-${accent}-400" title="Click to edit"></div>
      </div>
    `;

    const textarea = this.querySelector('textarea');
    textarea.value = this.text;
    textarea.addEventListener('input', () => this.handleInput());
    textarea.addEventListener('blur', () => this.showPreview());
    this.querySelector('[data-md-preview]').addEventListener('click', () => this.showEditor());
    if (wasPreviewing) this.showPreview();
  }
}

customElements.define('ada-scratchpad', ScratchpadWidget);
