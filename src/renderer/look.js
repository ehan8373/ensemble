// The window's look (12-22): dark (default) and light are style.css; violet, ember and ocean are the older glass looks, style-glass.css.
// Saved in localStorage. No data-theme = dark.
window.look = {
  now() { const t = localStorage.getItem('ensemble.look'); return ['light', 'violet', 'ember', 'ocean'].includes(t) ? t : 'dark'; },
  apply() {
    const t = this.now(), css = ['violet', 'ember', 'ocean'].includes(t) ? 'style-glass.css' : 'style.css', link = document.getElementById('look');
    if (t === 'dark') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
    if (link.getAttribute('href') !== css) link.setAttribute('href', css);
  },
  set(t) {
    const root = document.documentElement;
    root.classList.add('switching'); // no colour fades while the stylesheet is swapped: they left old text colours on some buttons
    localStorage.setItem('ensemble.look', t); this.apply();
    clearTimeout(this.timer); this.timer = setTimeout(() => root.classList.remove('switching'), 400);
  },
};
window.look.apply();
