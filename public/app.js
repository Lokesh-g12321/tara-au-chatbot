// Tara chat UI (AU Bank assistant): streaming chat, markdown, visual blocks (viz.js), follow-up chips, voice input.
(() => {
  const $ = (s) => document.querySelector(s);
  const els = {
    scroll: $('#scroll'), messages: $('#messages'), welcome: $('#welcome'), suggestions: $('#suggestions'),
    form: $('#composer'), input: $('#input'), send: $('#send'), mic: $('#mic'), lang: $('#lang'),
    theme: $('#theme'), newchat: $('#newchat'), maskNote: $('#mask-note'),
  };

  const SUGGESTIONS = [
    ['🏦', 'Savings account', 'How do I open an AU Bank savings account online and what documents do I need?'],
    ['💳', 'Credit cards', 'Which AU Bank credit cards are there and how are they different?'],
    ['📈', 'Fixed deposits', 'What are AU Bank FD rates, and for how long can I book an FD?'],
    ['🛡️', 'Lost card', 'I lost my AU debit card. What should I do right now?'],
    ['✅', 'Am I eligible?', 'Am I eligible for an AU Bank loan or credit card?'],
  ]

  let history = JSON.parse(localStorage.getItem('tara_history') || '[]');
  let controller = null;

  // ---------- helpers ----------
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : n);
  const save = () => localStorage.setItem('tara_history', JSON.stringify(history.slice(-30)));
  const atBottom = () => els.scroll.scrollHeight - els.scroll.scrollTop - els.scroll.clientHeight < 120;
  const toBottom = () => { els.scroll.scrollTop = els.scroll.scrollHeight; };

  // Phone numbers → call, emails → mail app, WhatsApp numbers → WhatsApp chat. Runs on text only, never inside existing tags/links.
  const AU_CONTACT_PAGE = 'https://www.au.bank.in/support/contact-us';
  const CONTACT_RE = /([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})|(\b1800[\s-]?\d{3,4}[\s-]?\d{3,4}\b)|((?:\+91[\s-]?|\b0)\d{2,4}[\s-]\d{6,8}\b)|((?:\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b)/g;
  // ctx: words just before this text (e.g. a tile label "WhatsApp Banking") that say what a bare number is for
  function linkContacts(html, ctx = '') {
    let seen = ctx; // plain text so far, so "**WhatsApp:** 83838…" still knows it's WhatsApp
    return html.split(/(<a\b[\s\S]*?<\/a>|<[^>]+>)/).map((part, i) => {
      if (i % 2) { if (/^<a\b/.test(part)) seen += part.replace(/<[^>]+>/g, ''); return part; }
      const out = part.replace(CONTACT_RE, (m, mail, toll, land, mob, off) => {
        const before = (seen + part.slice(0, off)).slice(-70);
        if (mail) { const e = mail.replace(/\.$/, ''); return `<a class="ct-link ct-mail" href="mailto:${e}">✉️ ${e}</a>${mail.endsWith('.') ? '.' : ''}`; }
        if (toll || land) return `<a class="ct-link ct-tel" href="tel:${m.replace(/[\s-]/g, '')}">📞 ${m}</a>`;
        const d = m.replace(/\D/g, '').slice(-10);
        if (/whats\s?app/i.test(before)) return `<a class="ct-link ct-wa" href="https://wa.me/91${d}" target="_blank" rel="noopener">💬 ${m}</a>`;
        if (/call|phone|mobile|sms|missed|contact|dial|helpline|number|reach|message/i.test(before)) return `<a class="ct-link ct-tel" href="tel:+91${d}">📞 ${m}</a>`;
        return m;
      });
      seen += part;
      return out;
    }).join('');
  }
  window.TaraLinkify = linkContacts; // used by visual blocks (e.g. stat tiles with a helpline)

  function inline(s) {
    s = s.replace(/\[email(?:&#160;|\s)*protected\]/gi, '\u0000CP\u0000'); // AU's site hides emails behind this placeholder
    let t = esc(s);
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
    t = linkContacts(t);
    return t.replace(/\u0000CP\u0000/g, `<a class="ct-link" href="${AU_CONTACT_PAGE}" target="_blank" rel="noopener">✉️ email (see AU contact page)</a>`);
  }

  const splitRow = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

  function blocks(md) {
    const lines = md.split('\n');
    let html = '', i = 0, para = [];
    const flush = () => { if (para.length) { html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
        flush();
        const head = splitRow(line); i += 2; const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(splitRow(lines[i++]));
        html += `<table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
        continue;
      }
      const h = line.match(/^(#{1,4})\s+(.*)/);
      if (h) { flush(); html += `<h${h[1].length < 3 ? 3 : 4}>${inline(h[2])}</h${h[1].length < 3 ? 3 : 4}>`; i++; continue; }
      if (/^\s*([-*•])\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
        flush();
        const ordered = /^\s*\d+[.)]\s+/.test(line); const items = [];
        while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/).test(lines[i])) {
          items.push(lines[i].replace(/^\s*([-*•]|\d+[.)])\s+/, '')); i++;
        }
        html += `<${ordered ? 'ol' : 'ul'}>${items.map((x) => `<li>${inline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`;
        continue;
      }
      if (/^\s*(---|\*\*\*)\s*$/.test(line)) { flush(); i++; continue; }
      if (!line.trim()) { flush(); i++; continue; }
      para.push(line); i++;
    }
    flush();
    return html;
  }

  // The model sometimes writes visual data without the right block name: as ```json, as a bare ``` fence, or as plain
  // JSON lines in the text. Rewrite those into named blocks so they render, and drop JSON that matches no visual,
  // so raw JSON never reaches the customer.
  const VISUAL = /^(chart|stats|steps|compare|callout|checklist|calc|choices|eligibility|followups)$/;
  // Near-miss block names the model sometimes writes (```followup, ```suggestions, ```check-list …)
  const ALIAS_FENCE = { followup: 'followups', 'follow-ups': 'followups', follow_ups: 'followups', suggestions: 'followups', related: 'followups',
    stat: 'stats', step: 'steps', comparison: 'compare', checklists: 'checklist', 'check-list': 'checklist', calculator: 'calc', choice: 'choices', options: 'choices', eligible: 'eligibility' };
  function tidy(md, streaming) {
    md = md.replace(/```([\w-]+)/g, (all, l) => (ALIAS_FENCE[l.toLowerCase()] ? '```' + ALIAS_FENCE[l.toLowerCase()] : all));
    const guess = (txt) => { try { const v = JSON.parse(txt); return { v, lang: window.TaraViz ? TaraViz.guess(v) : null }; } catch { return null; } };
    const isJunk = (v) => v && typeof v === 'object' && (!Array.isArray(v) || v.some((x) => typeof x !== 'number'));
    // 1) fences with no/other name whose body is JSON
    md = md.replace(/```(\w*)[^\n]*\n([\s\S]*?)```/g, (all, lang, body) => {
      if (VISUAL.test(lang)) return all;
      // ```pie / ```line / ```bar ... : a chart whose type was used as the block name
      if (/^(pie|donut|doughnut|bar|column|line|area|step|dot|dumbbell|heatmap|tiers|meter|split)$/i.test(lang)) {
        try { const v = JSON.parse(body); if (v && typeof v === 'object' && !Array.isArray(v)) { v.type = v.type || lang.toLowerCase(); return '```chart\n' + JSON.stringify(v) + '\n```'; } } catch {}
      }
      if (lang && !/^(json|javascript|js)$/i.test(lang)) return all;
      const g = guess(body.trim());
      if (!g) return all;
      return g.lang ? '```' + g.lang + '\n' + body.trim() + '\n```' : (isJunk(g.v) ? '' : all);
    });
    // 2) bare JSON lines outside fences
    const lines = md.split('\n'), out = [];
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t.startsWith('```')) { inFence = !inFence; out.push(lines[i]); continue; }
      if (!inFence && /^[{[]/.test(t) && !/^\[\d+(,\s*\d+)*\]/.test(t)) {
        let buf = '', end = -1, g = null;
        for (let j = i; j < Math.min(lines.length, i + 60); j++) { buf += (buf ? '\n' : '') + lines[j]; g = guess(buf.trim()); if (g) { end = j; break; } }
        if (g) {
          if (g.lang) out.push('```' + g.lang, buf.trim(), '```'); else if (!isJunk(g.v)) out.push(buf);
          i = end; continue;
        }
        if (streaming && i + 60 > lines.length) { out.push('```visual'); break; } // still arriving: show a placeholder, not raw JSON
      }
      out.push(lines[i]);
    }
    return out.join('\n');
  }

  // Returns { html, followups }
  function render(md, streaming) {
    md = tidy(md, streaming);
    let html = '', followups = [], last = 0, m, viz;
    const re = /```(\w*)[^\n]*\n([\s\S]*?)(```|$)/g;
    while ((m = re.exec(md))) {
      html += blocks(md.slice(last, m.index));
      const [, lang, body, close] = m; const done = close === '```';
      if (lang === 'visual') {
        html += '<div class="pending">✨ Preparing…</div>';
      } else if (lang === 'followups') {
        if (done) { try { followups = JSON.parse(body).filter((x) => typeof x === 'string').slice(0, 3); } catch {} }
      } else if (window.TaraViz && (viz = TaraViz.block(lang, body, done || !streaming)) !== null) {
        html += viz;
      } else {
        html += `<pre><code>${esc(body)}</code></pre>`;
      }
      last = m.index + m[0].length;
      if (!m[0].length) break;
    }
    html += blocks(md.slice(last));
    return { html, followups };
  }

  // ---------- DOM ----------
  function addUser(text) {
    const d = document.createElement('div'); d.className = 'msg user';
    d.innerHTML = `<div class="bubble"></div>`; d.firstChild.textContent = text;
    els.messages.appendChild(d);
  }

  function addBot() {
    const d = document.createElement('div'); d.className = 'msg bot';
    d.innerHTML = `<div class="avatar">T</div><div class="body"><div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div><div class="extra"></div></div>`;
    els.messages.appendChild(d);
    return { bubble: d.querySelector('.bubble'), extra: d.querySelector('.extra') };
  }

  function finishBot(view, text, info, sources = [], unverified = []) {
    const { html, followups } = render(text, false);
    view.bubble.innerHTML = html || '<p class="pending">(no answer)</p>';
    view.bubble.classList.remove('cursor');
    window.TaraViz && TaraViz.hydrate(view.bubble); // sortable tables, chart toggles, live calculators
    const meta = document.createElement('div'); meta.className = 'meta';
    const langs = [...els.lang.options].filter((o) => o.value !== 'auto').map((o) => `<button type="button" role="menuitem" data-tl="${o.value}">${esc(o.textContent)}</button>`).join('');
    meta.innerHTML = `<button title="Copy answer">⧉ Copy</button>${window.TaraExport ? TaraExport.menu('answer', '⬇ Download') : ''}` +
      `<button type="button" class="tf-simple" title="Rewrite this answer in simpler words">✨ Explain simply</button>` +
      `<div class="dl tf-lang"><button type="button" class="dl-btn" title="Show this answer in another language">🌐 Translate</button><div class="dl-menu tf-menu" role="menu" hidden>${langs}</div></div>` +
      `${info ? `<span>${esc(info)}</span>` : ''}`;
    wireTransform(view, text, meta);
    meta.querySelector('button').onclick = (e) => {
      navigator.clipboard.writeText(tidy(text, false).replace(/```(followups|chart|stats|steps|compare|callout|checklist|calc|choices|eligibility)[\s\S]*?```/g, '').trim());
      e.target.textContent = '✓ Copied'; setTimeout(() => (e.target.textContent = '⧉ Copy'), 1200);
    };
    view.extra.appendChild(meta);
    // Show the AU pages the answer cited ([1], [2]...); if it cited none, show the top matches.
    const cited = sources.filter((s) => text.includes(`[${s.n}]`));
    const list = (cited.length ? cited : sources.slice(0, 3)).filter((s) => /^https:\/\/www\.au\.bank\.in\//.test(s.url));
    if (list.length) {
      const src = document.createElement('div'); src.className = 'sources';
      src.innerHTML = `<span>${cited.length ? 'Sources' : 'Related on au.bank.in'}</span>` +
        list.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${cited.length ? `[${s.n}] ` : ''}${esc(s.title || s.url)}</a>`).join('');
      view.extra.appendChild(src);
    }
    // Figures the server could not find in AU's pages for this answer.
    if (unverified.length) {
      const w = document.createElement('div'); w.className = 'verify-note';
      w.textContent = `⚠️ Couldn't verify ${unverified.slice(0, 4).join(', ')} against AU's website. Please confirm on au.bank.in or with customer care before relying on it.`;
      view.extra.appendChild(w);
    }
    if (followups.length) {
      const c = document.createElement('div'); c.className = 'chips';
      followups.forEach((q) => { const b = document.createElement('button'); b.className = 'chip'; b.textContent = q; b.onclick = () => ask(q); c.appendChild(b); });
      view.extra.appendChild(c);
    }
    nextSteps(view, text);
  }

  // ---------- Explain simply / Translate: rewrite the answer in place, keep the original one click away ----------
  function wireTransform(view, original, meta) {
    const cache = { orig: original }; let showing = 'orig';
    const show = (key, label) => {
      const { html } = render(cache[key], false);
      view.bubble.innerHTML = (key === 'orig' ? '' : `<div class="tf-note"><span>${esc(label)}</span><button type="button" class="tf-orig">Show original</button></div>`) + html;
      window.TaraViz && TaraViz.hydrate(view.bubble); showing = key;
      const o = view.bubble.querySelector('.tf-orig'); if (o) o.onclick = () => show('orig');
    };
    const run = async (key, body, label, btn) => {
      if (showing === key) return show('orig');
      if (cache[key]) return show(key, label);
      const old = btn.textContent; btn.textContent = '⏳ Working…'; btn.disabled = true;
      try {
        const r = await fetch('/api/transform', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: original, ...body }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.text) throw new Error(j.error || 'Could not rewrite this answer.');
        cache[key] = j.text; show(key, label);
      } catch (e) { btn.textContent = '⚠ ' + (e.message || 'Failed'); setTimeout(() => { btn.textContent = old; }, 2500); btn.disabled = false; return; }
      btn.textContent = old; btn.disabled = false;
    };
    const simple = meta.querySelector('.tf-simple');
    simple.onclick = () => run('simple', { mode: 'simple' }, '✨ Simplified version', simple);
    meta.querySelector('.tf-menu').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tl]'); if (!b) return;
      e.currentTarget.hidden = true;
      run('tl_' + b.dataset.tl, { mode: 'translate', lang: b.dataset.tl }, `🌐 ${b.textContent}`, meta.querySelector('.tf-lang .dl-btn'));
    });
  }

  // ---------- final step on loan / account answers: nearest branch, callback, eligibility ----------
  const HELPLINE = '1800 1200 1200', WHATSAPP = '8383838399', CARE_EMAIL = 'customercare@aubank.in'; // from AU's own pages (crawl)
  function topicOf(q, text) {
    const s = q + ' ' + text.slice(0, 600);
    const loan = /\b(home|car|personal|business|gold|two[- ]wheeler|vehicle|education|property|msme)?\s*(loans?|emi|lap|mortgage|karz|karza)\b|लोन|ऋण/i.exec(s);
    if (loan) return { kind: 'loan', product: loan[1] ? `${loan[1][0].toUpperCase() + loan[1].slice(1).toLowerCase()} loan` : 'Loan' };
    const acc = /\b(savings|current|salary|zero[- ]balance|nri|nre|nro)?\s*(accounts?|a\/c|khata|khaata)\b|खाता/i.exec(q || text.slice(0, 300));
    if (acc) return { kind: 'account', product: acc[1] ? `${acc[1][0].toUpperCase() + acc[1].slice(1).toLowerCase()} account` : 'Savings account' };
    return null;
  }
  function nextSteps(view, text) {
    const msg = view.bubble.closest('.msg'), prev = msg.previousElementSibling;
    const q = prev && prev.classList.contains('user') ? prev.textContent : '';
    if (/^Check my eligibility:/.test(q) && !/loan|account/i.test(q)) return;
    const t = topicOf(q, text); if (!t) return;
    const row = document.createElement('div'); row.className = 'next-steps';
    row.innerHTML = `<span class="ns-l">Next step</span>
      <button type="button" data-ns="branch">📍 Nearest branch</button>
      <button type="button" data-ns="callback">📞 Book a callback</button>
      ${/^Check my eligibility:/.test(q) ? '' : '<button type="button" data-ns="elig">✅ Check my eligibility</button>'}
      <span class="ns-contact"><a href="tel:${HELPLINE.replace(/ /g, '')}" class="ct-link ct-tel" title="Call AU customer care (toll free)">📞 ${HELPLINE}</a>
      <a href="https://wa.me/91${WHATSAPP}?text=Hi" target="_blank" rel="noopener" class="ct-link ct-wa" title="AU WhatsApp Banking: say Hi">💬 WhatsApp</a>
      <a href="mailto:${CARE_EMAIL}" class="ct-link ct-mail" title="Email AU customer care">✉️ Email</a></span>`;
    const panel = document.createElement('div'); panel.className = 'ns-panel'; panel.hidden = true;
    view.extra.append(row, panel);
    row.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ns]'); if (!b) return;
      const open = b.getAttribute('aria-pressed') === 'true';
      row.querySelectorAll('[data-ns]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
      if (open) { panel.hidden = true; return; }
      b.setAttribute('aria-pressed', 'true'); panel.hidden = false;
      if (b.dataset.ns === 'branch') branchPanel(panel);
      else if (b.dataset.ns === 'callback') callbackPanel(panel, t.product);
      else { panel.innerHTML = TaraViz.block('eligibility', JSON.stringify({ product: t.product }), true); TaraViz.hydrate(panel); }
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }
  function branchPanel(panel) {
    panel.innerHTML = `<div class="ns-card"><div class="ns-title">📍 Find an AU Bank branch</div>
      <form class="ns-row"><input type="text" name="q" maxlength="60" placeholder="City, area or PIN code" aria-label="City, area or PIN code">
      <button type="submit" class="ns-btn primary">Search</button><button type="button" class="ns-btn ns-geo">📍 Use my location</button></form>
      <div class="ns-map"></div></div>`;
    const map = panel.querySelector('.ns-map');
    const showMap = (near, label) => {
      const q = 'AU Small Finance Bank near ' + near;
      map.innerHTML = `<iframe title="AU Bank branches near ${esc(label)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://maps.google.com/maps?q=${encodeURIComponent(q)}&z=13&output=embed"></iframe>
        <div class="ns-mapfoot"><span>Branches near <b>${esc(label)}</b></span><a href="https://www.google.com/maps/search/${encodeURIComponent(q)}" target="_blank" rel="noopener">Open in Google Maps ↗</a></div>`;
    };
    panel.querySelector('form').onsubmit = (e) => { e.preventDefault(); const v = e.target.q.value.trim(); if (v) showMap(v, v); };
    const geo = panel.querySelector('.ns-geo');
    geo.onclick = () => {
      if (!navigator.geolocation) { geo.textContent = 'Location not available'; return; }
      geo.textContent = '⏳ Locating…';
      navigator.geolocation.getCurrentPosition(
        (p) => { geo.textContent = '📍 Use my location'; showMap(`${p.coords.latitude.toFixed(4)},${p.coords.longitude.toFixed(4)}`, 'your location'); },
        () => { geo.textContent = 'Location blocked: type your city'; panel.querySelector('input').focus(); },
        { timeout: 8000, maximumAge: 600000 });
    };
    panel.querySelector('input').focus({ preventScroll: true });
  }
  function callbackPanel(panel, product) {
    panel.innerHTML = `<form class="ns-card cb-form" novalidate><div class="ns-title">📞 Book a callback</div>
      <div class="cb-grid">
        <label>Name<input name="name" maxlength="60" autocomplete="name" required></label>
        <label>Mobile number<input name="phone" inputmode="numeric" maxlength="13" autocomplete="tel" placeholder="10-digit mobile" required></label>
        <label>About<input name="product" maxlength="60" value="${esc(product)}"></label>
        <label>City<input name="city" maxlength="60" autocomplete="address-level2"></label>
      </div>
      <div class="cb-time"><span>Best time to call</span>${['Morning', 'Afternoon', 'Evening'].map((x, i) => `<button type="button" class="ch-opt" aria-pressed="${i === 0}">${x}</button>`).join('')}</div>
      <label class="cb-consent"><input type="checkbox" name="consent"> I agree to be contacted about this request.</label>
      <div class="cb-actions"><button type="submit" class="ns-btn primary">Request callback</button><span class="cb-msg" role="status"></span></div>
      <div class="cb-note">Prototype: requests are saved on this demo server only and are not sent to AU Bank. For help now, call ${HELPLINE}.</div></form>`;
    const f = panel.querySelector('form'), msg = f.querySelector('.cb-msg');
    f.querySelector('.cb-time').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; f.querySelectorAll('.cb-time button').forEach((x) => x.setAttribute('aria-pressed', x === b)); };
    f.onsubmit = async (e) => {
      e.preventDefault(); msg.className = 'cb-msg'; msg.textContent = 'Sending…';
      const data = { name: f.elements.name.value, phone: f.elements.phone.value, product: f.elements.product.value, city: f.elements.city.value, consent: f.elements.consent.checked,
        time: f.querySelector('.cb-time [aria-pressed="true"]')?.textContent };
      try {
        const r = await fetch('/api/callback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Could not save your request.');
        f.innerHTML = `<div class="ns-title">✅ Callback requested</div><p class="cb-done">Thanks, ${esc(data.name.trim())}. Reference <b>${esc(j.ref)}</b>, ${esc((data.time || '').toLowerCase())} call about ${esc(data.product || 'your query')}.</p>
          <div class="cb-note">Prototype: saved on this demo server only, not sent to AU Bank. For help now, call <a href="tel:${HELPLINE.replace(/ /g, '')}">${HELPLINE}</a>.</div>`;
      } catch (err) { msg.className = 'cb-msg err'; msg.textContent = err.message; }
    };
    f.elements.name.focus({ preventScroll: true });
  }

  function setBusy(b) {
    els.send.classList.toggle('stop', b);
    els.send.innerHTML = b
      ? '<svg viewBox="0 0 24 24" width="16" height="16"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>'
      : '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 12 20 4l-6 16-2.5-6.5L4 12z" fill="currentColor"/></svg>';
    els.send.title = b ? 'Stop' : 'Send';
  }

  // ---------- chat ----------
  async function ask(text) {
    text = text.trim();
    if (!text || controller) return;
    window.TaraCtx = text; // lets visuals check what the question was about
    els.welcome.hidden = true; els.maskNote.hidden = true;
    els.input.value = ''; autosize();
    addUser(text);
    history.push({ role: 'user', content: text });
    const view = addBot(); toBottom();
    controller = new AbortController(); setBusy(true);
    let answer = '', info = '', sources = [], unverified = null;
    try {
      const r = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ messages: history, lang: els.lang.value }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Server error ${r.status}`);
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split('\n\n'); buf = parts.pop();
        for (const p of parts) {
          if (!p.startsWith('data: ')) continue;
          const ev = JSON.parse(p.slice(6));
          if (ev.masked) { els.maskNote.hidden = false; els.maskNote.textContent = `🔒 For your safety we hid your ${ev.masked.join(', ')} before sending. Never share these with anyone.`; }
          if (ev.sources) sources = ev.sources;
          if (ev.status && !answer) view.bubble.innerHTML = `<p class="pending">⏳ ${esc(ev.status)}</p>`;
          if (ev.error) throw new Error(ev.error);
          if (ev.t) {
            const stick = atBottom();
            answer += ev.t.replace(/<think>[\s\S]*?<\/think>/g, '');
            view.bubble.innerHTML = render(answer, true).html; view.bubble.classList.add('cursor');
            if (stick) toBottom();
          }
          if (ev.done) { info = `${(ev.ms / 1000).toFixed(1)}s${ev.tokens ? ` · ${ev.tokens} tokens` : ''}`; unverified = ev.unverified || null; }
        }
      }
      answer = answer.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
      // A link the server could not match to a real AU page is replaced by the home page, so nobody lands on a broken page.
      for (const u of unverified?.urls || []) answer = answer.split(u).join('https://www.au.bank.in');
      finishBot(view, answer, info, sources, unverified?.figures || []);
      history.push({ role: 'assistant', content: answer });
    } catch (e) {
      if (e.name === 'AbortError') {
        finishBot(view, (answer || '').trim() + '\n\n*(stopped)*', '');
        if (answer) history.push({ role: 'assistant', content: answer });
        else history.pop();
      } else {
        view.bubble.innerHTML = `<p class="error">⚠️ ${esc(e.message)}</p>`;
        history.pop();
      }
    } finally {
      controller = null; setBusy(false); save(); toBottom(); els.input.focus();
    }
  }

  function restore() {
    if (!history.length) return;
    els.welcome.hidden = true;
    history.forEach((m) => {
      if (m.role === 'user') { addUser(m.content); window.TaraCtx = m.content; }
      else { const v = addBot(); finishBot(v, m.content, ''); }
    });
    requestAnimationFrame(toBottom);
  }

  // ---------- input ----------
  function autosize() { els.input.style.height = 'auto'; els.input.style.height = Math.min(els.input.scrollHeight, 160) + 'px'; }
  els.input.addEventListener('input', autosize);
  els.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(els.input.value); } });
  els.form.addEventListener('submit', (e) => { e.preventDefault(); if (controller) controller.abort(); else ask(els.input.value); });
  els.newchat.onclick = () => { if (controller) controller.abort(); history = []; save(); els.messages.innerHTML = ''; els.welcome.hidden = false; els.maskNote.hidden = true; els.input.focus(); };

  // theme
  const setTheme = (t) => { document.documentElement.dataset.theme = t; localStorage.setItem('tara_theme', t); };
  setTheme(localStorage.getItem('tara_theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  els.theme.onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  els.lang.value = localStorage.getItem('tara_lang') || 'auto';
  if (!els.lang.value) els.lang.value = 'auto'; // a saved choice that no longer exists (e.g. Hinglish) falls back to Auto
  els.lang.onchange = () => localStorage.setItem('tara_lang', els.lang.value);

  // voice input (browser speech recognition; Chrome/Edge)
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { els.mic.title = 'Voice input needs Chrome or Edge'; els.mic.style.opacity = .4; }
  let rec = null;
  els.mic.onclick = () => {
    if (!SR) return;
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = ({ hi: 'hi-IN', bn: 'bn-IN', mr: 'mr-IN', te: 'te-IN', ta: 'ta-IN', gu: 'gu-IN', kn: 'kn-IN',
      ml: 'ml-IN', pa: 'pa-IN', or: 'or-IN', ur: 'ur-IN', as: 'as-IN' })[els.lang.value] || 'en-IN';
    rec.interimResults = true; rec.continuous = false;
    const base = els.input.value ? els.input.value + ' ' : '';
    rec.onresult = (e) => { els.input.value = base + [...e.results].map((r) => r[0].transcript).join(''); autosize(); };
    rec.onend = () => { els.mic.classList.remove('on'); rec = null; if (els.input.value.trim()) ask(els.input.value); };
    rec.onerror = () => { els.mic.classList.remove('on'); rec = null; };
    els.mic.classList.add('on'); rec.start();
  };

  // suggestions
  SUGGESTIONS.forEach(([ic, title, q]) => {
    const b = document.createElement('button'); b.className = 'card'; b.type = 'button';
    b.innerHTML = `<div class="ic">${ic}</div><div><b>${esc(title)}</b><span>${esc(q)}</span></div>`;
    b.onclick = () => ask(q); els.suggestions.appendChild(b);
  });

  window.TaraAsk = (t) => ask(t); // lets cards, charts and buttons inside answers ask the next question
  restore();
  els.input.focus();
})();
