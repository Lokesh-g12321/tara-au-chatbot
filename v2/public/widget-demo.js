// Widget demo page: settings form -> TaraWidget.init(settings) and the matching one-line snippet.
(function () {
  const form = document.getElementById('cfg'), pre = document.getElementById('snippet');
  const DEFAULTS = { color: '#5b2a86', position: 'right', title: 'Tara', subtitle: 'AU Small Finance Bank · AI assistant', label: 'Ask Tara', greeting: '', teaser: '', lang: 'auto', theme: 'auto', pages: '', voice: true };
  const read = () => {
    const f = new FormData(form), c = {};
    for (const k of Object.keys(DEFAULTS)) c[k] = k === 'voice' ? f.has('voice') : String(f.get(k) ?? '').trim();
    return c;
  };
  const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  function snippet(c) {
    const parts = [`<script src="${location.origin}/widget.js" defer`];
    for (const [k, v] of Object.entries(c)) {
      if (k === 'voice') { if (!v) parts.push('data-voice="false"'); continue; }
      if (v !== DEFAULTS[k] || (k === 'label' && v === '')) parts.push(`data-${k}="${attr(v)}"`);
    }
    return parts.join('\n        ') + '></script>';
  }
  function apply() { const c = read(); pre.textContent = snippet(c); window.TaraWidget && TaraWidget.init(c); }
  form.addEventListener('submit', (e) => { e.preventDefault(); apply(); });
  pre.textContent = snippet(read());
  document.getElementById('copy').onclick = (e) => navigator.clipboard.writeText(pre.textContent).then(() => { e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy snippet'), 1200); });
  document.querySelectorAll('[data-ask]').forEach((b) => (b.onclick = () => TaraWidget.ask(b.dataset.ask)));
})();
