/*! Tara chat widget: adds Tara (AU Small Finance Bank's assistant) to any web page with one line.
 *
 *   <script src="https://tara-au.vercel.app/widget.js" defer
 *           data-color="#6a2c91" data-position="right"></script>
 *
 * Settings (all optional), as data-* attributes on the script tag, or window.TaraWidgetConfig = {...} before it loads:
 *   data-color      brand colour of the button and header            default #5b2a86 (AU purple)
 *   data-position   right | left (bottom corner)                     default right
 *   data-offset     distance from the corner, px                     default 20
 *   data-title      header title                                     default Tara
 *   data-subtitle   header subtitle                                  default AU Small Finance Bank · AI assistant
 *   data-greeting   first line of the welcome screen                 default Tara's own greeting
 *   data-label      text next to the button (empty = icon only)      default "Ask Tara"
 *   data-teaser     a small message shown once after 4 s (empty = none)
 *   data-lang       auto | en | hi | bn | mr | te | ta | gu | kn | ml | pa | or | ur | as     default auto
 *   data-theme      auto | light | dark                              default auto
 *   data-pages      show only on these paths, comma-separated prefixes, e.g. "/loans,/cards"   default every page
 *   data-open       true = start open                                default false
 *   data-voice      false = hide mic and Listen                      default true
 *   data-z          z-index                                          default 2147483000
 *
 * JavaScript API: TaraWidget.open(), .close(), .toggle(), .ask("question"), .newChat(), .destroy(), .init({...settings})
 * Events on window: "tara:open", "tara:close".
 *
 * Tara runs in an iframe from its own server, so the host page's CSS and scripts can't touch the chat, and the chat can't read the host page.
 * The button and panel live in a shadow root, so the host page's CSS can't break them either.
 */
(function () {
  if (window.TaraWidget && window.TaraWidget.__ready) return; // pasted twice: keep one
  const script = document.currentScript || document.querySelector('script[src*="widget.js"]');
  const ORIGIN = new URL(script ? script.src : location.href).origin;

  const DEFAULTS = { color: '#5b2a86', position: 'right', offset: 20, title: 'Tara', subtitle: 'AU Small Finance Bank · AI assistant', greeting: '',
    label: 'Ask Tara', teaser: '', lang: 'auto', theme: 'auto', pages: '', open: false, voice: true, z: 2147483000 };
  function readConfig(extra) {
    const c = { ...DEFAULTS, ...(window.TaraWidgetConfig || {}) };
    if (script) for (const k of Object.keys(DEFAULTS)) { const v = script.getAttribute('data-' + k); if (v !== null) c[k] = v; }
    Object.assign(c, extra || {});
    c.open = c.open === true || c.open === 'true'; c.voice = !(c.voice === false || c.voice === 'false');
    c.offset = parseInt(c.offset, 10) || 0; c.position = c.position === 'left' ? 'left' : 'right';
    if (!/^#[0-9a-f]{3,8}$/i.test(c.color) && !/^rgb/.test(c.color)) c.color = DEFAULTS.color; // only colours, never CSS text
    return c;
  }
  const onPage = (pages) => !pages || String(pages).split(',').map((p) => p.trim()).filter(Boolean).some((p) => location.pathname.startsWith(p));

  const ICON = {
    chat: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/><path d="M8 12h.01M12 12h.01M16 12h.01"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  };

  let host, root, frame, panel, btn, teaser, cfg, isOpen = false, frameReady = false, queue = [];

  function css(c) {
    const side = c.position, o = c.offset;
    return `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    .btn { position: fixed; ${side}: ${o}px; bottom: ${o}px; z-index: ${c.z}; display: flex; align-items: center; gap: 8px; height: 56px; min-width: 56px;
      padding: 0 ${c.label ? '20px 0 16px' : '0'}; justify-content: center; border: 0; border-radius: 28px; background: ${c.color}; color: #fff; cursor: pointer;
      box-shadow: 0 6px 20px rgba(0,0,0,.22); font-size: 15px; font-weight: 600; transition: transform .15s ease, box-shadow .15s ease; }
    .btn:hover { transform: translateY(-2px); box-shadow: 0 10px 26px rgba(0,0,0,.26); } .btn:focus-visible { outline: 3px solid #fff; outline-offset: 2px; box-shadow: 0 0 0 6px ${c.color}; }
    .btn.open .lbl { display: none; } .btn.open { padding: 0; width: 56px; }
    .panel { position: fixed; ${side}: ${o}px; bottom: ${o + 68}px; z-index: ${c.z}; width: 400px; height: min(680px, calc(100vh - ${o + 92}px));
      display: flex; flex-direction: column; border-radius: 16px; overflow: hidden; background: #fff; box-shadow: 0 16px 48px rgba(0,0,0,.28);
      opacity: 0; transform: translateY(12px) scale(.98); transform-origin: bottom ${side}; pointer-events: none; transition: opacity .18s ease, transform .18s ease; }
    .panel.open { opacity: 1; transform: none; pointer-events: auto; }
    .head { display: flex; align-items: center; gap: 10px; padding: 12px 10px 12px 14px; background: ${c.color}; color: #fff; }
    .logo { width: 34px; height: 34px; border-radius: 50%; background: rgba(255,255,255,.18); display: grid; place-items: center; flex: none; }
    .logo img { width: 26px; height: 26px; }
    .t { flex: 1; min-width: 0; } .t b { display: block; font-size: 15px; } .t span { display: block; font-size: 12px; opacity: .85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ib { border: 0; background: transparent; color: #fff; width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; cursor: pointer; }
    .ib:hover { background: rgba(255,255,255,.16); } .ib:focus-visible { outline: 2px solid #fff; }
    iframe { flex: 1; width: 100%; border: 0; background: #fff; }
    .teaser { position: fixed; ${side}: ${o}px; bottom: ${o + 66}px; z-index: ${c.z}; max-width: 260px; padding: 10px 30px 10px 14px; border-radius: 14px;
      background: #fff; color: #1e1a26; font-size: 14px; line-height: 1.4; box-shadow: 0 8px 24px rgba(0,0,0,.18); cursor: pointer; }
    .teaser button { position: absolute; top: 4px; right: 4px; border: 0; background: none; color: #888; cursor: pointer; font-size: 16px; line-height: 1; padding: 4px; }
    @media (max-width: 520px) {
      .panel { inset: 0; width: 100%; height: 100%; border-radius: 0; bottom: 0; }
      .btn.open { display: none; }
    }
    @media (prefers-reduced-motion: reduce) { .btn, .panel { transition: none; } }`;
  }

  function frameSrc(c) {
    const p = new URLSearchParams({ embed: '1' });
    if (c.lang && c.lang !== 'auto') p.set('lang', c.lang);
    if (c.theme && c.theme !== 'auto') p.set('theme', c.theme);
    if (c.greeting) p.set('greeting', c.greeting);
    if (!c.voice) p.set('voice', '0');
    p.set('accent', c.color);
    return `${ORIGIN}/?${p}`;
  }

  function send(msg) { if (frameReady && frame) frame.contentWindow.postMessage(msg, ORIGIN); else queue.push(msg); }
  function onMessage(e) {
    if (e.origin !== ORIGIN || !frame || e.source !== frame.contentWindow) return;
    if (e.data && e.data.type === 'tara:ready') { frameReady = true; queue.forEach((m) => frame.contentWindow.postMessage(m, ORIGIN)); queue = []; }
    if (e.data && e.data.type === 'tara:close') close();
  }

  function open() {
    if (!root) return;
    if (!frame) { // load Tara only on first open, so the host page stays fast
      frame = document.createElement('iframe');
      frame.title = `${cfg.title} chat`; frame.src = frameSrc(cfg);
      frame.allow = `clipboard-write; geolocation${cfg.voice ? '; microphone' : ''}`;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      panel.appendChild(frame);
    }
    isOpen = true; panel.classList.add('open'); panel.setAttribute('aria-hidden', 'false'); btn.classList.add('open'); btn.setAttribute('aria-expanded', 'true');
    btn.innerHTML = ICON.down; btn.setAttribute('aria-label', `Close ${cfg.title} chat`);
    if (teaser) { teaser.remove(); teaser = null; }
    send({ type: 'tara:focus' });
    window.dispatchEvent(new CustomEvent('tara:open'));
  }
  function close() {
    if (!root || !isOpen) return;
    isOpen = false; panel.classList.remove('open'); panel.setAttribute('aria-hidden', 'true'); btn.classList.remove('open'); btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = ICON.chat + (cfg.label ? `<span class="lbl">${esc(cfg.label)}</span>` : ''); btn.setAttribute('aria-label', `Open ${cfg.title} chat`);
    btn.focus();
    window.dispatchEvent(new CustomEvent('tara:close'));
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const onKey = (e) => { if (e.key === 'Escape' && isOpen) close(); };

  function init(extra) {
    destroy();
    cfg = readConfig(extra);
    if (!onPage(cfg.pages)) return;
    host = document.createElement('div'); host.id = 'tara-widget';
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${css(cfg)}</style>
      <div class="panel" role="dialog" aria-label="${esc(cfg.title)} chat" aria-hidden="true">
        <div class="head"><div class="logo"><img src="${ORIGIN}/icon.svg?v=2" alt=""></div>
          <div class="t"><b>${esc(cfg.title)}</b><span>${esc(cfg.subtitle)}</span></div>
          <button class="ib new" type="button" title="New chat" aria-label="Start a new chat">${ICON.plus}</button>
          <button class="ib x" type="button" title="Close" aria-label="Close chat">${ICON.close}</button></div>
      </div>
      <button class="btn" type="button" aria-expanded="false" aria-label="Open ${esc(cfg.title)} chat">${ICON.chat}${cfg.label ? `<span class="lbl">${esc(cfg.label)}</span>` : ''}</button>`;
    panel = root.querySelector('.panel'); btn = root.querySelector('.btn');
    btn.onclick = () => (isOpen ? close() : open());
    root.querySelector('.x').onclick = close;
    root.querySelector('.new').onclick = () => send({ type: 'tara:new' });
    document.body.appendChild(host);
    window.addEventListener('message', onMessage); document.addEventListener('keydown', onKey);
    if (cfg.open) open();
    else if (cfg.teaser && !sessionStorage.getItem('tara_teaser_seen')) {
      setTimeout(() => {
        if (isOpen || !root) return;
        sessionStorage.setItem('tara_teaser_seen', '1');
        teaser = document.createElement('div'); teaser.className = 'teaser'; teaser.setAttribute('role', 'status');
        teaser.innerHTML = `${esc(cfg.teaser)}<button type="button" aria-label="Dismiss">×</button>`;
        teaser.onclick = (e) => { if (e.target.tagName === 'BUTTON') { teaser.remove(); teaser = null; } else open(); };
        root.appendChild(teaser);
      }, 4000);
    }
  }
  function destroy() {
    if (host) host.remove();
    window.removeEventListener('message', onMessage); document.removeEventListener('keydown', onKey);
    host = root = frame = panel = btn = teaser = null; isOpen = false; frameReady = false; queue = [];
  }

  window.TaraWidget = {
    __ready: true, init, destroy, open, close,
    toggle: () => (isOpen ? close() : open()),
    ask: (q) => { open(); send({ type: 'tara:ask', q: String(q).slice(0, 1000) }); },
    newChat: () => send({ type: 'tara:new' }),
  };
  if (document.body) init(); else document.addEventListener('DOMContentLoaded', () => init());
})();
