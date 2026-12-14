// Operations view: reads /api/admin/overview (admin only: localhost or ADMIN_TOKEN).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (x) => (x == null ? '–' : Number(x).toLocaleString('en-IN'));
async function load() {
  const r = await fetch('/api/admin/overview');
  if (!r.ok) { document.querySelector('main').innerHTML = '<section>Admin access only (localhost or ADMIN_TOKEN).</section>'; return; }
  const d = await r.json();
  const calls = d.usage24h.reduce((s, u) => s + u.calls, 0), tokens = d.usage24h.reduce((s, u) => s + (u.tokens || 0), 0);
  const failed = d.usage24h.reduce((s, u) => s + u.failed, 0);
  const up = d.feedback7d.find((f) => f.rating === 1)?.count || 0, down = d.feedback7d.find((f) => f.rating === -1)?.count || 0;
  const kb = d.knowledgeBase;
  $('#tiles').innerHTML = [
    [n(calls), 'model calls (24 h)'], [n(tokens), 'tokens (24 h)'], [calls ? Math.round((100 * failed) / calls) + '%' : '–', 'calls rate-limited / failed'],
    [up + down ? Math.round((100 * up) / (up + down)) + '%' : '–', `helpful (${up} helpful / ${down} not helpful)`],
    [n(kb.pages), 'live pages'], [n(kb.tables), 'rate / fee tables'], [kb.last_check ? new Date(kb.last_check).toLocaleDateString('en-IN') : '–', 'last content check'],
  ].map(([v, l]) => `<div class="tile"><b>${v}</b><span>${l}</span></div>`).join('');
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '–');
  const last = d.evalRuns[0], live = d.live7d || { answers: 0, unverified: 0 };
  $('#quality').innerHTML = [
    [last ? pct(last.hallucinated, last.scored) : '–', last ? `hallucination · test set (${last.scored}/${last.total} scored)` : 'hallucination · test set (not run yet)'],
    [last ? pct(last.correct, last.scored) : '–', 'correct answers · test set'],
    [last ? pct(last.wrong_product, last.scored) : '–', 'figure for the wrong product'],
    [pct(live.unverified, live.answers), `live answers with an unverified figure (7 days, ${live.answers} answers)`],
  ].map(([v, l]) => `<div class="tile"><b>${v}</b><span>${l}</span></div>`).join('');
  $('#evalruns').innerHTML = d.evalRuns.length ? '<tr><th>Run</th><th>When</th><th class="num">Scored</th><th class="num">Model calls</th><th class="num">Hallucinated</th><th class="num">Wrong product</th><th class="num">Correct</th></tr>' +
    d.evalRuns.map((r) => `<tr><td>#${r.id}</td><td>${new Date(r.finished_at).toLocaleString('en-IN')}</td><td class="num">${r.scored}/${r.total}</td><td class="num">${r.model_calls}</td><td class="num">${pct(r.hallucinated, r.scored)}</td><td class="num">${pct(r.wrong_product, r.scored)}</td><td class="num">${pct(r.correct, r.scored)}</td></tr>`).join('') : '';
  $('#usage').innerHTML = '<tr><th>Model</th><th>Purpose</th><th class="num">Calls</th><th class="num">Tokens</th><th class="num">Avg ms</th><th class="num">Failed</th></tr>' +
    d.usage24h.map((u) => `<tr><td>${esc(u.model)}</td><td>${esc(u.purpose)}</td><td class="num">${n(u.calls)}</td><td class="num">${n(u.tokens)}</td><td class="num">${n(u.avg_ms)}</td><td class="num">${n(u.failed)}</td></tr>`).join('');
  $('#feedback').innerHTML = up + down ? `<div class="bar"><i class="up" style="width:${(100 * up) / (up + down)}%"></i><i class="down" style="width:${(100 * down) / (up + down)}%"></i></div>` : 'No feedback yet.';
  $('#changes').innerHTML = d.recentChanges.length ? '<tr><th>When</th><th>Change</th><th>Page</th><th>Detail</th></tr>' + d.recentChanges.map((c) =>
    `<tr><td>${new Date(c.detected_at).toLocaleString('en-IN')}</td><td><span class="tag ${esc(c.kind)}">${esc(c.kind.replace('_', ' '))}</span></td><td>${esc(c.url.replace('https://www.au.bank.in', ''))}</td><td>${esc(c.detail?.heading || c.detail?.title || '')}${c.detail?.effective ? ' · ' + esc(c.detail.effective) : ''}</td></tr>`).join('') : '<tr><td>No changes recorded yet.</td></tr>';
  $('#updated').textContent = 'Updated ' + new Date().toLocaleTimeString('en-IN');
}
load(); setInterval(load, 30_000);
