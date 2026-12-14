// Tara visual blocks. The model writes fenced JSON blocks (```chart, ```stats, ```steps, ```compare, ```callout,
// ```checklist, ```calc); this file turns them into charts, tiles, guides and interactive calculators.
// Charts follow one spec: thin marks, rounded data-ends, hairline grid, hover tooltips, a legend for 2+ series,
// a table view for every chart, and a categorical palette validated for colour-blind readers in light and dark mode.
(() => {
  const I = (name, opts) => (window.TaraIcon ? window.TaraIcon(name, opts) : ''); // shared icon set (icons.js)
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toNum = (v) => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[₹,%\s]|p\.?a\.?/gi, '')));
  // Indian number style: 1,50,000 · 12.5 L · 1.2 Cr
  const full = (n) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const short = (n) => {
    const a = Math.abs(n);
    if (a >= 1e7) return +(n / 1e7).toFixed(2) + ' Cr';
    if (a >= 1e5) return +(n / 1e5).toFixed(2) + ' L';
    if (a >= 1e4) return +(n / 1e3).toFixed(1) + 'K';
    return full(n);
  };
  const unitOf = (spec) => {
    let pre = spec.prefix ?? '', suf = spec.suffix ?? '';
    if (spec.unit && !pre && !suf) (/%/.test(spec.unit) ? (suf = spec.unit) : (pre = spec.unit));
    if (/^\s*(₹|rs\.?|inr)\s*$/i.test(suf) && !pre) { pre = '₹'; suf = ''; }
    return { pre: String(pre), suf: String(suf) };
  };
  const fmtWith = (u, compact) => (n) => `${u.pre}${compact ? short(n) : full(n)}${u.suf}`;
  const MAX_SERIES = 6;
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  let uid = 0;

  // "nice" axis ticks covering [lo, hi]
  function axis(lo, hi, count = 4) {
    if (hi === lo) hi = lo + 1;
    const raw = (hi - lo) / count, p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999);
    const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, t = [];
    for (let v = a; v <= b + step / 2; v += step) t.push(+v.toPrecision(12));
    return { a, b, t };
  }

  // Bars: 4px rounded data-end, square at the baseline.
  function vbar(x, w, y0, y1) {
    const r = Math.min(4, w / 2, Math.abs(y0 - y1)), up = y1 <= y0, s = up ? 1 : -1;
    return `M${x},${y0}V${y1 + s * r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + s * r}V${y0}Z`;
  }
  function hbar(y, h, x0, x1) {
    const r = Math.min(4, h / 2, Math.abs(x1 - x0)), s = x1 >= x0 ? 1 : -1;
    return `M${x0},${y}H${x1 - s * r}Q${x1},${y} ${x1},${y + r}V${y + h - r}Q${x1},${y + h} ${x1 - s * r},${y + h}H${x0}Z`;
  }

  function normalize(spec) {
    const labels = (spec.labels || []).map((l) => String(l));
    let series = Array.isArray(spec.series) && spec.series.length
      ? spec.series.map((s, i) => ({ name: String(s.name ?? `Series ${i + 1}`), values: (s.values || []).map(toNum) }))
      : [{ name: String(spec.name || spec.title || ''), values: (spec.values || []).map(toNum) }];
    series = series.slice(0, MAX_SERIES);
    // One series with gaps (null, "", "N/A"): drop those items rather than drawing a missing figure as 0.
    const raw = Array.isArray(spec.series) && spec.series.length ? null : spec.values || [];
    if (raw && raw.length === labels.length) {
      // the model sometimes writes 0 for "not stated" and says so in the note: those zeros are gaps too
      const zeroIsGap = /not (?:disclosed|specified|stated|available|given|listed|mentioned)|\b0 (?:indicates|means|=)/i.test(`${spec.note || ''} ${spec.title || ''}`);
      const keep = raw.map((v) => v !== null && v !== '' && !(typeof v === 'string' && !/\d/.test(v)) && !(zeroIsGap && toNum(v) === 0));
      if (keep.includes(false)) { const l2 = labels.filter((_, i) => keep[i]); series[0].values = series[0].values.filter((_, i) => keep[i]); labels.splice(0, labels.length, ...l2); }
    }
    if (!labels.length || series.some((s) => s.values.length !== labels.length || s.values.some((v) => !isFinite(v)))) throw new Error('bad chart');
    return { labels, series };
  }

  const color = (i, n) => (n === 1 ? 'var(--accent)' : `var(--c${i + 1})`);
  const legend = (series) => (series.length < 2 ? '' : `<div class="viz-legend">${series.map((s, i) =>
    `<span><i style="background:${color(i, series.length)}"></i>${esc(s.name)}</span>`).join('')}</div>`);
  const tableView = (labels, series, f) => `<div class="viz-table" hidden><table><thead><tr><th></th>${series.map((s) => `<th>${esc(s.name || 'Value')}</th>`).join('')}</tr></thead><tbody>${
    labels.map((l, k) => `<tr><td>${esc(l)}</td>${series.map((s) => `<td class="num">${esc(f(s.values[k]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const frame = (spec, svg, extra = '') => `<figure class="viz chart">
    <figcaption><div><div class="ct">${esc(spec.title || '')}</div>${spec.subtitle ? `<div class="cs">${esc(spec.subtitle)}</div>` : ''}</div>
    <div class="viz-tools"><button type="button" class="viz-toggle" title="Show the numbers as a table">Table</button>
    ${window.TaraExport ? TaraExport.menu('chart') : ''}</div></figcaption>
    ${svg}${extra}${spec.note ? `<div class="viz-note">${esc(spec.note)}</div>` : ''}</figure>`;

  // ---- column chart (one or more series, grouped) ----
  function columns(spec, { labels, series }, u) {
    const W = 600, H = 270, L = 48, R = 10, T = 22, B = 42;
    const all = series.flatMap((s) => s.values);
    const { a, b, t } = axis(Math.min(0, ...all), Math.max(0, ...all));
    const iw = W - L - R, ih = H - T - B, band = iw / labels.length;
    const y = (v) => T + ih - ((v - a) / (b - a)) * ih;
    const n = series.length, bw = Math.min(24, (band * 0.7 - (n - 1) * 2) / n), groupW = n * bw + (n - 1) * 2;
    const fS = fmtWith(u, true), fF = fmtWith(u, false);
    let g = t.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fS(v))}</text>`).join('');
    const every = Math.ceil(labels.length / 9);
    labels.forEach((lb, k) => {
      const x0 = L + band * k + (band - groupW) / 2;
      series.forEach((s, i) => {
        const v = s.values[k], x = x0 + i * (bw + 2);
        g += `<path class="mark" d="${vbar(x, bw, y(0), y(v))}" style="fill:${color(i, n)}" data-tip="${esc(`${lb}${n > 1 ? ' · ' + s.name : ''}: ${fF(v)}`)}"/>`;
        if (n === 1 && labels.length <= 12) g += `<text class="val" x="${x + bw / 2}" y="${v >= 0 ? y(v) - 6 : y(v) + 14}" text-anchor="middle">${esc(fS(v))}</text>`;
      });
      if (k % every === 0) g += `<text class="tick" x="${L + band * k + band / 2}" y="${H - 22}" text-anchor="middle">${esc(cut(lb, Math.max(6, Math.floor(band / 6.5))))}</text>`;
    });
    g += `<line class="base" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || 'Column chart')}">${g}</svg>`;
  }

  // ---- horizontal bars (best for long names, rankings) ----
  function bars(spec, { labels, series }, u) {
    const n = series.length, row = n * 16 + (n - 1) * 2 + 14, W = 600, T = 6, H = T + row * labels.length + 6;
    const LW = Math.min(200, 12 + 7 * Math.max(...labels.map((l) => Math.min(l.length, 28)))), R = 70;
    const all = series.flatMap((s) => s.values), lo = Math.min(0, ...all), hi = Math.max(0, ...all) || 1;
    const x = (v) => LW + ((v - lo) / (hi - lo)) * (W - LW - R);
    const fF = fmtWith(u, false), fS = fmtWith(u, true);
    let g = '';
    labels.forEach((lb, k) => {
      const y0 = T + row * k + 7;
      g += `<text class="tick lbl" x="${LW - 10}" y="${y0 + (row - 14) / 2 + 4}" text-anchor="end">${esc(cut(lb, 28))}</text>`;
      series.forEach((s, i) => {
        const v = s.values[k], yy = y0 + i * 18;
        g += `<path class="mark" d="${hbar(yy, 16, x(0), x(v))}" style="fill:${color(i, n)}" data-tip="${esc(`${lb}${n > 1 ? ' · ' + s.name : ''}: ${fF(v)}`)}"/>`;
        g += `<text class="val" x="${x(Math.max(v, 0)) + 6}" y="${yy + 12}">${esc(fS(v))}</text>`;
      });
    });
    g += `<line class="base" x1="${x(0)}" x2="${x(0)}" y1="${T}" y2="${H - 6}"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || 'Bar chart')}">${g}</svg>`;
  }

  // ---- line / area (trend over time or tenure) ----
  function lines(spec, { labels, series }, u, area, stepped) {
    const W = 600, H = 270, L = 48, R = 64, T = 20, B = 42;
    const all = series.flatMap((s) => s.values);
    let lo = Math.min(...all), hi = Math.max(...all);
    if (area || lo > 0 && lo < hi * 0.4) lo = Math.min(0, lo); // areas (and data near zero) keep a zero baseline
    const { a, b, t } = axis(lo, hi);
    const iw = W - L - R, ih = H - T - B, step = labels.length > 1 ? iw / (labels.length - 1) : 0;
    const X = (k) => L + (labels.length > 1 ? step * k : iw / 2), Y = (v) => T + ih - ((v - a) / (b - a)) * ih;
    const fS = fmtWith(u, true), fF = fmtWith(u, false), n = series.length;
    let g = t.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${esc(fS(v))}</text>`).join('');
    const every = Math.ceil(labels.length / 8);
    labels.forEach((lb, k) => { if (k % every === 0 || k === labels.length - 1) g += `<text class="tick" x="${X(k)}" y="${H - 22}" text-anchor="middle">${esc(cut(lb, 12))}</text>`; });
    series.forEach((s, i) => {
      // stepped: each value holds flat across its own tenure band, then jumps to the next
      const half = labels.length > 1 ? step / 2 : 0, last = labels.length - 1;
      const pts = stepped
        ? s.values.map((v, k) => `${k ? X(k) - half : X(0)},${Y(v)} ${k < last ? X(k) + half : X(last)},${Y(v)}`).join(' ')
        : s.values.map((v, k) => `${X(k)},${Y(v)}`).join(' ');
      if (area) g += `<polygon points="${X(0)},${Y(a)} ${pts} ${X(labels.length - 1)},${Y(a)}" style="fill:${color(i, n)}" class="wash"/>`;
      g += `<polyline points="${pts}" class="line" style="stroke:${color(i, n)}"/>`;
    });
    // end markers + end labels (selective labelling: the last value of each series)
    const ends = series.map((s, i) => ({ i, y: Y(s.values[s.values.length - 1]), v: s.values[s.values.length - 1] })).sort((p, q) => p.y - q.y);
    for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 13) ends[k].y = ends[k - 1].y + 13;
    ends.forEach((e) => {
      const lx = X(labels.length - 1);
      g += `<circle class="dot" cx="${lx}" cy="${Y(e.v)}" r="4" style="fill:${color(e.i, n)}"/><text class="val" x="${lx + 8}" y="${e.y + 4}">${esc(fS(e.v))}</text>`;
    });
    // hover columns: crosshair + tooltip listing every series at that point
    labels.forEach((lb, k) => {
      const tip = `${lb}\n` + series.map((s) => `${n > 1 ? s.name + ': ' : ''}${fF(s.values[k])}`).join('\n');
      const w = labels.length > 1 ? step : iw;
      g += `<g class="hx" data-tip="${esc(tip)}"><rect x="${X(k) - w / 2}" y="${T}" width="${w}" height="${ih}"/><line x1="${X(k)}" x2="${X(k)}" y1="${T}" y2="${T + ih}"/>${
        series.map((s, i) => `<circle cx="${X(k)}" cy="${Y(s.values[k])}" r="4" style="fill:${color(i, n)}"/>`).join('')}</g>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || 'Line chart')}">${g}</svg>`;
  }

  // ---- part-to-whole: one segmented bar (used for pie/donut requests too) ----
  function split(spec, { labels, series }, u) {
    let items = labels.map((l, k) => ({ l, v: Math.max(0, series[0].values[k]) }));
    if (items.length > 6) { const rest = items.slice(5).reduce((s, x) => s + x.v, 0); items = [...items.slice(0, 5), { l: 'Other', v: rest }]; }
    const total = items.reduce((s, x) => s + x.v, 0) || 1, fF = fmtWith(u, false);
    const segs = items.map((x, i) => `<div class="seg" style="flex:${x.v} 1 0;background:var(--c${i + 1})" data-tip="${esc(`${x.l}: ${fF(x.v)} (${((x.v / total) * 100).toFixed(1)}%)`)}"></div>`).join('');
    const key = items.map((x, i) => `<li><i style="background:var(--c${i + 1})"></i><span>${esc(x.l)}</span><b>${esc(fF(x.v))}</b><em>${((x.v / total) * 100).toFixed(1)}%</em></li>`).join('');
    return `<div class="split-bar" role="img" aria-label="${esc(spec.title || 'Breakdown')}">${segs}</div><ul class="split-key">${key}</ul>`;
  }


  // ---- dot plot / dumbbell: close values (rates) on a zoomed axis; two series = dumbbell showing the gap ----
  function dots(spec, { labels, series }, u) {
    series = series.slice(0, 3);
    const n = series.length, row = 30, W = 600, T = 24, H = T + row * labels.length + 8;
    const LW = Math.min(190, 14 + 6.8 * Math.max(...labels.map((l) => Math.min(l.length, 26)))), R = 56;
    const all = series.flatMap((s) => s.values), lo0 = Math.min(...all), hi0 = Math.max(...all), pad = (hi0 - lo0) * 0.15 || Math.abs(hi0) * 0.1 || 1;
    const { a, b, t } = axis(Math.max(0, lo0 - pad), hi0 + pad, 4);
    const x = (v) => LW + ((v - a) / (b - a)) * (W - LW - R);
    const fS = fmtWith(u, true), fF = fmtWith(u, false);
    let g = t.map((v) => `<line class="grid" x1="${x(v)}" x2="${x(v)}" y1="${T - 6}" y2="${H - 6}"/><text class="tick" x="${x(v)}" y="${T - 10}" text-anchor="middle">${esc(fS(v))}</text>`).join('');
    labels.forEach((lb, k) => {
      const cy = T + row * k + row / 2, vals = series.map((s) => s.values[k]);
      g += `<text class="tick lbl" x="${LW - 12}" y="${cy + 4}" text-anchor="end">${esc(cut(lb, 26))}</text>`;
      if (n > 1) g += `<line class="bridge" x1="${x(Math.min(...vals))}" x2="${x(Math.max(...vals))}" y1="${cy}" y2="${cy}"/>`;
      const tip = `${lb}\n` + series.map((s) => `${n > 1 ? s.name + ': ' : ''}${fF(s.values[k])}`).join('\n');
      series.forEach((s, i) => { g += `<circle class="dot big" cx="${x(s.values[k])}" cy="${cy}" r="6" style="fill:${color(i, n)}" data-tip="${esc(tip)}"/>`; });
      const hiV = Math.max(...vals), loV = Math.min(...vals);
      g += `<text class="val" x="${x(hiV) + 11}" y="${cy + 4}">${esc(fS(hiV))}</text>`;
      if (n > 1 && x(hiV) - x(loV) > 4) g += `<text class="val dim" x="${x(loV) - 11}" y="${cy + 4}" text-anchor="end">${esc(fS(loV))}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || 'Dot chart')}">${g}</svg>`;
  }

  // ---- slab staircase: ordered tiers (balance slabs, loan amount bands), each step shows its value big ----
  function tiers(spec, { labels, series }, u) {
    const vals = series[0].values, n = labels.length, W = 600, H = 230, T = 16, B = 46, gap = 2;
    const max = Math.max(...vals, 0) || 1, bw = (W - gap * (n - 1)) / n, ih = H - T - B;
    const fF = fmtWith(u, false), order = [...vals].sort((p, q) => p - q);
    let g = '';
    labels.forEach((lb, k) => {
      const v = vals[k], h = Math.max(18, (v / max) * ih), x = k * (bw + gap), y = T + ih - h;
      const shade = 1 + Math.round((order.indexOf(v) / Math.max(1, n - 1)) * 4); // 1..5, light→dark by value
      g += `<path class="mark" d="${vbar(x, bw, T + ih, y)}" style="fill:var(--q${shade})" data-tip="${esc(`${lb}: ${fF(v)}`)}"/>`;
      g += `<text class="big-val ${shade >= 3 ? 'on-dark' : ''}" x="${x + bw / 2}" y="${h > 40 ? y + 28 : y - 8}" text-anchor="middle">${esc(fF(v))}</text>`;
      const words = String(lb).split(' '), mid = Math.ceil(words.length / 2);
      const l1 = words.slice(0, mid).join(' '), l2 = words.slice(mid).join(' ');
      g += `<text class="tick lbl" x="${x + bw / 2}" y="${H - 26}" text-anchor="middle">${esc(cut(l1, 22))}</text>`;
      if (l2) g += `<text class="tick" x="${x + bw / 2}" y="${H - 10}" text-anchor="middle">${esc(cut(l2, 22))}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || 'Slabs')}">${g}</svg>`;
  }

  // ---- heatmap: rows × columns grid (e.g. tenure × amount band), darker = higher ----
  function heatmap(spec, { labels, series }, u) {
    const cols = series.length, LW = 150, cw = Math.max(60, Math.min(110, (600 - LW) / cols)), rh = 30, T = 34;
    const W = LW + cw * cols, H = T + rh * labels.length + 4;
    const all = series.flatMap((s) => s.values), lo = Math.min(...all), hi = Math.max(...all);
    const fS = fmtWith(u, false);
    let g = series.map((s, c) => `<text class="tick lbl" x="${LW + cw * c + cw / 2}" y="${T - 12}" text-anchor="middle">${esc(cut(s.name, 14))}</text>`).join('');
    labels.forEach((lb, k) => {
      const y = T + rh * k;
      g += `<text class="tick lbl" x="${LW - 10}" y="${y + rh / 2 + 4}" text-anchor="end">${esc(cut(lb, 22))}</text>`;
      series.forEach((s, c) => {
        const v = s.values[k], q = hi === lo ? 3 : 1 + Math.round(((v - lo) / (hi - lo)) * 4);
        g += `<rect class="cell" x="${LW + cw * c + 1}" y="${y + 1}" width="${cw - 2}" height="${rh - 2}" rx="4" style="fill:var(--q${q})" data-tip="${esc(`${lb} · ${s.name}: ${fS(v)}`)}"/>`;
        g += `<text class="cell-val ${q >= 3 ? 'on-dark' : ''}" x="${LW + cw * c + cw / 2}" y="${y + rh / 2 + 4}" text-anchor="middle">${esc(fS(v))}</text>`;
      });
    });
    const legendHtml = `<div class="heat-key"><span>${esc(fS(lo))}</span>${[1, 2, 3, 4, 5].map((q) => `<i style="background:var(--q${q})"></i>`).join('')}<span>${esc(fS(hi))}</span></div>`;
    return `<svg class="heat" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title || 'Heatmap')}">${g}</svg>${legendHtml}`;
  }

  // ---- meters: each value against its own limit (EMI vs income, limit used, progress to a goal) ----
  function meters(spec, { labels, series }, u) {
    const vals = series[0].values, maxes = (spec.max !== undefined ? [].concat(spec.max) : []).map(toNum);
    const fF = fmtWith(u, false);
    return `<div class="meters">${labels.map((lb, k) => {
      const mx = maxes[k] ?? maxes[0] ?? (u.suf === '%' ? 100 : Math.max(...vals)), pct = Math.max(0, Math.min(100, (vals[k] / (mx || 1)) * 100));
      return `<div class="meter" data-tip="${esc(`${lb}: ${fF(vals[k])} of ${fF(mx)}`)}"><div class="m-top"><span>${esc(lb)}</span><b>${esc(fF(vals[k]))}</b></div>
        <div class="m-track"><div style="width:${pct}%"></div></div></div>`;
    }).join('')}</div>`;
  }


  // ---- pie / donut (drawn when the user asks for one by name) ----
  function pie(spec, { labels, series }, u, donut) {
    let items = labels.map((l, k) => ({ l, v: Math.max(0, series[0].values[k]) }));
    if (items.length > 6) { const rest = items.slice(5).reduce((s2, x) => s2 + x.v, 0); items = [...items.slice(0, 5), { l: 'Other', v: rest }]; }
    const total = items.reduce((s2, x) => s2 + x.v, 0) || 1, fF = fmtWith(u, false);
    const R = 92, r = donut ? 56 : 0, cx = 110, cy = 110;
    let ang = -Math.PI / 2, g = '';
    const pt = (rad, a) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`;
    items.forEach((x, i) => {
      const frac = x.v / total; if (!frac) return;
      const a2 = ang + frac * Math.PI * 2, big = frac > 0.5 ? 1 : 0, tip = esc(`${x.l}: ${fF(x.v)} (${(frac * 100).toFixed(1)}%)`);
      const d = frac >= 0.9999
        ? (donut ? `M${pt(R, 0)}A${R},${R} 0 1 1 ${pt(R, Math.PI)}A${R},${R} 0 1 1 ${pt(R, 0)}M${pt(r, 0)}A${r},${r} 0 1 0 ${pt(r, Math.PI)}A${r},${r} 0 1 0 ${pt(r, 0)}Z`
                 : `M${pt(R, 0)}A${R},${R} 0 1 1 ${pt(R, Math.PI)}A${R},${R} 0 1 1 ${pt(R, 0)}Z`)
        : donut ? `M${pt(R, ang)}A${R},${R} 0 ${big} 1 ${pt(R, a2)}L${pt(r, a2)}A${r},${r} 0 ${big} 0 ${pt(r, ang)}Z`
                : `M${cx},${cy}L${pt(R, ang)}A${R},${R} 0 ${big} 1 ${pt(R, a2)}Z`;
      g += `<path class="slice" d="${d}" fill-rule="evenodd" style="fill:var(--c${i + 1})" data-tip="${tip}"/>`;
      ang = a2;
    });
    if (donut) g += `<text class="big-val" x="${cx}" y="${cy + 2}" text-anchor="middle">${esc(fmtWith(u, true)(total))}</text><text class="tick" x="${cx}" y="${cy + 20}" text-anchor="middle">Total</text>`;
    const key = items.map((x, i) => `<li><i style="background:var(--c${i + 1})"></i><span>${esc(x.l)}</span><b>${esc(fF(x.v))}</b><em>${((x.v / total) * 100).toFixed(1)}%</em></li>`).join('');
    return `<div class="pie-wrap"><svg viewBox="0 0 220 220" role="img" aria-label="${esc(spec.title || 'Pie chart')}">${g}</svg><ul class="split-key">${key}</ul></div>`;
  }

  // Pick the clearest form for the data when the model asks for "auto" (or nothing).
  function autoType(spec, d, u) {
    const { labels, series } = d, all = series.flatMap((s) => s.values), lo = Math.min(...all), hi = Math.max(...all);
    if (series.length >= 3 && labels.length >= 4) return 'heatmap';
    if (series.length === 2) return 'dumbbell';
    if (labels.some((l) => /₹|lakh|crore|\bcr\b|below|above|less than|more than|balance|upto|up to/i.test(l)) && labels.length <= 6) return 'tiers';
    if (u.suf === '%' && labels.length >= 3 && lo > 0 && lo >= hi * 0.5) return 'dot';
    return 'bar';
  }

  function chart(spec) {
    const d = normalize(spec), u = unitOf(spec);
    let type = String(spec.type || 'auto').toLowerCase();
    if (type === 'auto' || type === 'chart') type = autoType(spec, d, u);
    const longNames = d.labels.some((l) => l.length > 14) || d.labels.length > 10;
    let body, ownKey = false;
    // A chart type the user (or the model) names is drawn as asked.
    if (/donut|doughnut|ring/.test(type)) { body = pie(spec, d, u, true); ownKey = true; }
    else if (/pie/.test(type)) { body = pie(spec, d, u, false); ownKey = true; }
    else if (/split|share|stack|part/.test(type)) { body = split(spec, d, u); ownKey = true; }
    else if (/dumbbell|gap|range/.test(type)) body = dots(spec, d, u);
    else if (/dot|lollipop/.test(type)) body = dots(spec, d, u);
    else if (/tier|slab|stair/.test(type)) { body = tiers(spec, d, u); ownKey = true; }
    else if (/heat|grid|matrix/.test(type)) { body = heatmap(spec, d, u); ownKey = true; }
    else if (/meter|progress|gauge/.test(type)) { body = meters(spec, d, u); ownKey = true; }
    else if (/step/.test(type)) body = lines(spec, d, u, false, true);
    else if (/line|trend/.test(type)) body = lines(spec, d, u, false);
    else if (/area|growth/.test(type)) body = lines(spec, d, u, true);
    else if (/column|vertical|histogram/.test(type)) body = columns(spec, d, u);
    else if (/hbar|horizontal|rank/.test(type) || longNames) body = bars(spec, d, u);
    else body = columns(spec, d, u);
    return frame(spec, body, (ownKey ? '' : legend(d.series)) + tableView(d.labels, d.series, fmtWith(u, false)));
  }

  // ---- stat tiles: the number is the chart ----
  function stats(spec) {
    const items = (Array.isArray(spec) ? spec : spec.items || []).slice(0, 6);
    if (!items.length) throw new Error('no stats');
    const val = (s) => (window.TaraLinkify ? TaraLinkify(esc(s.value), String(s.label || '') + ' ' + String(s.note || '') + ' ') : esc(s.value));
    return `<div class="viz stats">${items.map((s) => `<div class="tile"><div class="tl">${esc(s.label)}</div><div class="tv">${val(s)}</div>${s.note ? `<div class="tn">${esc(s.note)}</div>` : ''}</div>`).join('')}</div>`;
  }

  // ---- step-by-step guide ----
  // Steps come in five layouts, picked by the model ("style") or from the content when it doesn't say:
  //   path      menu navigation in an app (titles are the things to tap)      AU 0101 › FD/RD › Open new FD
  //   stepper   3-5 big stages of a process (loan journey)                     horizontal progress
  //   list      2-4 quick steps                                                compact numbered list
  //   cards     different ways to do one thing (app / WhatsApp / call)         option cards, not numbered
  //   timeline  a detailed sequence (5+ steps)                                 vertical numbered timeline
  const inl = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>');
  const STEP_STYLES = ['path', 'stepper', 'list', 'cards', 'timeline'];
  function stepStyle(spec, items) {
    const want = String(spec.style || spec.layout || '').toLowerCase();
    if (STEP_STYLES.includes(want)) return want;
    const short = (x, n) => String(x || '').length <= n;
    const ctx = `${window.TaraCtx || ''} ${spec.title || ''}`;
    if (/\b(ways?|options?|methods?|channels?)\b/i.test(ctx) && items.length <= 4) return 'cards';
    if (items.length <= 6 && items.every((x) => short(x.title, 24) && short(x.text, 50)) && /\b(app|net ?banking|menu|tap|click|select)\b/i.test(ctx + items.map((x) => x.text || '').join(' '))) return 'path';
    if (items.length <= 4 && items.every((x) => short(x.title, 40) && short(x.text, 90))) return 'list';
    if (items.length <= 5 && items.every((x) => short(x.title, 22) && short(x.text, 110))) return 'stepper';
    return 'timeline';
  }
  function steps(spec) {
    const items = (Array.isArray(spec) ? spec : spec.items || spec.steps || []).map((s) => (typeof s === 'string' ? { title: s } : s)).filter((s) => s && s.title);
    if (!items.length) throw new Error('no steps');
    const style = stepStyle(Array.isArray(spec) ? {} : spec, items);
    const head = spec.title ? `<div class="ct">${inl(spec.title)}</div>` : '';
    const help = '<button type="button" class="step-help" title="Ask Tara about this step">Stuck?</button>';
    let body;
    if (style === 'path') {
      body = `<div class="sp-path">${items.map((s, i) => `<span class="sp-crumb" title="${esc(s.text || '')}"><b>${i + 1}</b>${inl(s.title)}</span>`).join('<span class="sp-sep" aria-hidden="true">›</span>')}</div>` +
        (items.some((s) => s.text) ? `<ol class="sp-notes">${items.map((s) => (s.text ? `<li value="${items.indexOf(s) + 1}">${inl(s.text)}</li>` : '')).join('')}</ol>` : '');
    } else if (style === 'stepper') {
      body = `<ol class="sp-stepper" style="--n:${items.length}">${items.map((s) => `<li><span class="sp-dot"></span><div class="st">${inl(s.title)}</div>${s.text ? `<div class="sx">${inl(s.text)}</div>` : ''}</li>`).join('')}</ol>`;
    } else if (style === 'list') {
      body = `<ol class="sp-list">${items.map((s) => `<li><span class="st">${inl(s.title)}</span>${s.text ? ` <span class="sx">— ${inl(s.text)}</span>` : ''}</li>`).join('')}</ol>`;
    } else if (style === 'cards') {
      body = `<div class="sp-cards">${items.map((s) => `<div class="sp-card"><div class="st">${inl(s.title)}</div>${s.text ? `<div class="sx">${inl(s.text)}</div>` : ''}</div>`).join('')}</div>`;
    } else {
      const fold = items.length > 6;
      body = `<ol class="sp-timeline${fold ? ' folded' : ''}">${items.map((s, i) => `<li${fold && i >= 4 ? ' class="more"' : ''}><div class="st">${inl(s.title)}</div>${s.text ? `<div class="sx">${inl(s.text)}</div>` : ''}${help}</li>`).join('')}</ol>` +
        (fold ? `<button type="button" class="sp-all">Show all ${items.length} steps</button>` : '');
    }
    return `<div class="viz steps st-${style}">${head}${body}</div>`;
  }


  // ---- product comparison cards: tap to select 2-3, then "Which suits me?" or "Compare side by side" ----
  const DEFAULT_PREFS = {
    card: ['Low or no annual fee', 'Travel & lounge access', 'Cashback on daily spends', 'Reward points', 'Fuel savings', 'Online shopping', 'Business expenses'],
    account: ['High interest', 'Low minimum balance', 'Free debit card & ATM use', 'Digital banking', 'Family / kids', 'Salary account'],
    deposit: ['Highest returns', 'Short tenure', 'Monthly income', 'Tax saving', 'Easy premature withdrawal', 'Senior citizen benefits'],
    loan: ['Lowest interest rate', 'Low EMI', 'Quick approval', 'Low processing fee', 'Flexible prepayment', 'Longer tenure'],
    any: ['Lowest cost', 'Best returns / benefits', 'Easy online process', 'Flexibility', 'Suits a first-timer'],
  };
  // Card artwork drawn in CSS (no image files): the theme follows the card's name/tier.
  const CARD_THEMES = [
    [/ananta|zenith|eternity|infinite|signature|premium|privilege|royale/i, 'onyx'],
    [/biz|business|commercial|corporate|enterprise/i, 'steel'],
    [/laksya|led|cheq|neo/i, 'violet'],
    [/altura|lit|spont|xcite|ixigo|swipeup/i, 'sunset'],
    [/vetta|travel|fuel|ev/i, 'ocean'],
    [/personal|individual|everyday|rupay|first/i, 'rose'],
  ];
  const THEME_ROTA = ['violet', 'ocean', 'sunset', 'rose', 'steel', 'onyx'];
  function cardArt(c, i) {
    const name = String(c.name || '');
    const theme = (CARD_THEMES.find(([re]) => re.test(name + ' ' + (c.tag || ''))) || [0, THEME_ROTA[i % THEME_ROTA.length]])[1];
    const short = name.replace(/\b(AU|Bank|Credit|Cards?)\b/gi, '').replace(/\s+/g, ' ').trim() || name;
    return `<div class="cc-wrap"><div class="cc-art cc-${theme}" aria-hidden="true"><span class="cc-shine"></span>
      <div class="cc-top"><span class="cc-bank">AU</span><span class="cc-kind">${esc(c.tag || 'Credit Card')}</span></div>
      <div class="cc-mid"><span class="cc-chip"><i></i><i></i><i></i></span>
        <svg class="cc-nfc" viewBox="0 0 24 24"><path d="M8 6a8 8 0 0 1 0 12M12 4a11 11 0 0 1 0 16M4 9a4 4 0 0 1 0 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></div>
      <div class="cc-num">•••• •••• ${String(1000 + ((name.length * 977) % 9000)).slice(0, 4)}</div>
      <div class="cc-name">${esc(short)}</div></div></div>`;
  }

  function compare(spec) {
    const items = (Array.isArray(spec) ? spec : spec.items || []).slice(0, 4);
    if (!items.length) throw new Error('no items');
    const safe = (url) => (/^https:\/\/www\.au\.bank\.in\//.test(url || '') ? url : '');
    const txt = JSON.stringify(items).toLowerCase();
    const kind = /card/.test(txt) ? 'card' : /loan|emi/.test(txt) ? 'loan' : /deposit|\bfd\b|\brd\b/.test(txt) ? 'deposit' : /account|savings/.test(txt) ? 'account' : 'any';
    const prefs = (Array.isArray(spec.preferences) && spec.preferences.length ? spec.preferences : DEFAULT_PREFS[kind]).slice(0, 8);
    return `<div class="viz compare" data-prefs="${esc(JSON.stringify(prefs))}">
      <div class="cmp-head">${spec.title ? `<div class="ct">${esc(spec.title)}</div>` : '<span></span>'}<span class="cmp-hint">Tap cards to select and compare</span></div>
      <div class="cards-row">${items.map((c, i) => `<div class="pcard" role="button" tabindex="0" aria-pressed="false" data-name="${esc(c.name)}" style="--i:${i}">
      <span class="pc-check" aria-hidden="true"></span>${kind === 'card' ? cardArt(c, i) : ''}
      <div class="pc-head"><div class="pc-name">${esc(c.name)}</div>${c.tag ? `<span class="pc-tag">${esc(c.tag)}</span>` : ''}</div>
      ${c.price ? `<div class="pc-price">${esc(c.price)}</div>` : ''}
      <ul>${(c.highlights || c.points || []).slice(0, 5).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      ${c.best_for ? `<div class="pc-best"><b>Best for</b> ${esc(c.best_for)}</div>` : ''}
      ${safe(c.url) ? `<a class="pc-link" href="${esc(c.url)}" target="_blank" rel="noopener">View on au.bank.in →</a>` : ''}</div>`).join('')}</div>
</div>`;
  }

  // ---- callout (status colours always come with an icon + label) ----
  const CALLOUT = { tip: ['bulb', 'Tip'], info: ['info', 'Good to know'], warning: ['alert', 'Important'], danger: ['danger', 'Act now'], success: ['checkCircle', 'Done'] };
  function callout(spec) {
    const type = CALLOUT[spec.type] ? spec.type : 'info', [ic, lab] = CALLOUT[type];
    return `<div class="viz callout ${type}" role="note"><span class="ci" aria-hidden="true">${I(ic, { size: 18 })}</span><div><div class="cl">${esc(spec.title || lab)}</div><div>${esc(spec.text || '')}</div></div></div>`;
  }

  // ---- checklist (documents etc.), ticks are local only ----
  function checklist(spec) {
    const items = Array.isArray(spec) ? spec : spec.items || [];
    if (!items.length) throw new Error('no items');
    const id = 'ck' + ++uid;
    return `<div class="viz checklist">${spec.title ? `<div class="ct">${esc(spec.title)}</div>` : ''}<ul>${items.map((x, i) => {
      const t = typeof x === 'string' ? x : x.text, note = typeof x === 'string' ? '' : x.note;
      return `<li><label><input type="checkbox" id="${id}-${i}"><span>${esc(t)}${note ? `<em>${esc(note)}</em>` : ''}</span></label></li>`;
    }).join('')}</ul><div class="ck-progress"><div></div></div></div>`;
  }

  // ---- calculators: maths done here, never by the model ----
  const CALC = {
    fd: { title: 'Fixed Deposit calculator', amount: ['Deposit amount', 10000, 10000000, 100000, 5000], rate: ['Interest rate (% p.a.)', 3, 9.5, 7, 0.05], years: ['Tenure (years)', 0.5, 10, 3, 0.5] },
    rd: { title: 'Recurring Deposit calculator', amount: ['Monthly deposit', 500, 100000, 5000, 500], rate: ['Interest rate (% p.a.)', 3, 9.5, 7, 0.05], years: ['Tenure (years)', 0.5, 10, 3, 0.5] },
    emi: { title: 'Loan EMI calculator', amount: ['Loan amount', 50000, 50000000, 1000000, 10000], rate: ['Interest rate (% p.a.)', 6, 30, 10, 0.05], years: ['Tenure (years)', 1, 30, 5, 1] },
    sip: { title: 'SIP calculator', amount: ['Monthly investment', 500, 200000, 5000, 500], rate: ['Expected return (% p.a.)', 4, 18, 12, 0.5], years: ['Period (years)', 1, 30, 10, 1] },
  };
  function compute(type, P, r, y) {
    const rows = [];
    let invested = 0, value = 0, emi = 0;
    if (type === 'fd') { // AU FD terms: interest compounds on an anniversary basis (yearly); a part year earns simple interest
      const fdv = (t) => P * (1 + r / 100) ** Math.floor(t) * (1 + (r / 100) * (t - Math.floor(t)));
      for (let k = 1; k <= Math.ceil(y); k++) rows.push([`Yr ${k}`, P, fdv(Math.min(k, y)) - P]);
      invested = P; value = fdv(y);
    } else if (type === 'rd') { // monthly instalments, quarterly compounding
      const n = Math.round(y * 12);
      const fv = (m) => { let s = 0; for (let i = 1; i <= m; i++) s += P * (1 + r / 400) ** ((4 * (m - i + 1)) / 12); return s; };
      for (let k = 1; k <= Math.ceil(y); k++) { const m = Math.min(12 * k, n); rows.push([`Yr ${k}`, P * m, fv(m) - P * m]); }
      invested = P * n; value = fv(n);
    } else if (type === 'sip') {
      const i = r / 1200, n = Math.round(y * 12), fv = (m) => P * (((1 + i) ** m - 1) / i) * (1 + i);
      for (let k = 1; k <= Math.ceil(y); k++) { const m = Math.min(12 * k, n); rows.push([`Yr ${k}`, P * m, fv(m) - P * m]); }
      invested = P * n; value = fv(n);
    } else { // emi
      const i = r / 1200, n = Math.round(y * 12);
      emi = i ? (P * i * (1 + i) ** n) / ((1 + i) ** n - 1) : P / n;
      let bal = P;
      for (let k = 1; k <= Math.ceil(y); k++) {
        let pr = 0, int = 0;
        for (let m = 0; m < 12 && bal > 0.01; m++) { const it = bal * i, pp = Math.min(emi - it, bal); int += it; pr += pp; bal -= pp; }
        rows.push([`Yr ${k}`, pr, int]);
      }
      invested = P; value = emi * n;
    }
    return { invested, value, gain: value - invested, emi, rows };
  }
  function calc(spec) {
    let type = CALC[spec.type] ? spec.type : 'fd';
    // Safety net: a deposit/SIP calculator never goes on a loan answer (and an EMI one never on a deposit answer).
    const ctx = String(window.TaraCtx || '') + ' ' + (spec.title || '') + ' ' + (spec.note || '');
    const loanQ = /\b(loans?|emi|borrow|karz|karza)\b|लोन|ऋण/i.test(ctx), depQ = /\b(fd|rd|fixed|recurring|deposit|sip|invest|maturity)\b/i.test(String(window.TaraCtx || ''));
    const q = String(window.TaraCtx || '');
    // No fitting calculator → show none (block() turns this error into nothing).
    if (loanQ && !depQ && /^(fd|rd|sip)$/.test(type)) throw new Error('deposit calculator on a loan answer');
    if (type === 'emi' && depQ && !/\b(loans?|emi)\b/i.test(q)) throw new Error('EMI calculator on a deposit answer');
    if (type === 'emi' && /gold/i.test(q) && !/\bemi\b|instal/i.test(q)) throw new Error('no gold loan calculator');
    const c = CALC[type], id = 'calc' + ++uid, keys = c.keys || ['amount', 'rate', 'years'];
    const val = (k) => { const [, min, max, def] = c[k]; const v = toNum(spec[k]); return isFinite(v) && v >= min && v <= max ? v : def; };
    const field = (k) => { const [lab, min, max, , step] = c[k]; return `<label class="cf"><span>${esc(lab)}</span>
      <input type="number" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${val(k)}">
      <input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${val(k) === '' ? min : val(k)}"></label>`; };
    const view = String(spec.chart || spec.view || '').toLowerCase().replace(/[^a-z]/g, '');
    return `<div class="viz calc" id="${id}" data-type="${type}" data-view="${esc(view)}">
      <div class="calc-head"><div class="ct">${esc(spec.title || c.title)}</div><div class="calc-tools"><button type="button" class="calc-ask" title="Ask Tara about these numbers">${I('chat', { size: 14 })} Ask about this result</button>${window.TaraExport ? TaraExport.menu('calc', `${I('download', { size: 14 })} Download`) : ''}</div></div>
      <div class="calc-grid"><div class="calc-in">${keys.map(field).join('')}</div><div class="calc-out"></div></div>
      <div class="viz-note">${esc(spec.note || (type === 'sip' ? 'Mutual fund returns are not guaranteed; this is an illustration only.' : type === 'emi' ? 'Example only. Your actual loan rate depends on your profile and the product; check au.bank.in or ask the branch.' : 'Example only. Check the current AU Bank rate on au.bank.in; actual amounts may differ (TDS, compounding, premature closure).'))}</div></div>`;
  }
  function runCalc(el) {
    const type = el.dataset.type, get = (k) => Number(el.querySelector(`input[type=number][data-k=${k}]`).value) || 0;
    const P = get('amount'), r = get('rate'), y = get('years');
    if (P <= 0 || r <= 0 || y <= 0) return;
    const res = compute(type, P, r, y), rs = (n) => '₹' + full(Math.round(n));
    const tiles = type === 'emi'
      ? [['Monthly EMI', rs(res.emi)], ['Total interest', rs(res.gain)], ['Total payable', rs(res.value)]]
      : [[type === 'fd' ? 'Maturity value' : 'Value at maturity', rs(res.value)], [type === 'fd' ? 'Interest earned' : 'Total gain', rs(res.gain)], ['You invest', rs(res.invested)]];
    const lab = type === 'emi' ? ['Principal', 'Interest'] : ['Invested', type === 'sip' ? 'Returns' : 'Interest'];
    const spec = { title: type === 'emi' ? 'Yearly split of payments' : 'Growth by year', prefix: '₹', labels: res.rows.map((x) => x[0]),
      series: [{ name: lab[0], values: res.rows.map((x) => Math.round(x[1])) }, { name: lab[1], values: res.rows.map((x) => Math.round(x[2])) }] };
    // The breakdown and growth charts take the form the user asked for (pie, donut, line, area, bar); maths stays here.
    const view = el.dataset.view || '', parts = { labels: lab, series: [{ name: '', values: [Math.round(res.invested), Math.round(res.gain)] }] };
    const rupee = { pre: '₹', suf: '' };
    const breakdown = /pie|donut|doughnut/.test(view)
      ? frame({ title: type === 'emi' ? 'Principal vs interest' : 'Invested vs earned' }, pie({}, parts, rupee, /donut|doughnut/.test(view)), '')
      : `<div class="mini">${split({}, parts, rupee)}</div>`;
    const growth = /line|area/.test(view)
      ? chart({ ...spec, type: view.includes('line') ? 'line' : 'area', series: [{ name: type === 'emi' ? 'Total paid' : 'Value', values: res.rows.map((x, k) => Math.round(res.rows.slice(0, k + 1).reduce((t, y) => t + (type === 'emi' ? y[1] + y[2] : 0), 0) || x[1] + x[2])) }] })
      : stacked(spec);
    el.querySelector('.calc-out').innerHTML = stats(tiles.map(([label, value]) => ({ label, value }))) + breakdown + growth;
  }
  // stacked columns, used by calculators (invested + interest per year)
  function stacked(spec) {
    const { labels, series } = normalize(spec), u = unitOf(spec);
    const W = 430, H = 220, L = 50, R = 8, T = 14, B = 38;
    const tot = labels.map((_, k) => series.reduce((s, x) => s + x.values[k], 0));
    const { a, b, t } = axis(0, Math.max(...tot));
    const iw = W - L - R, ih = H - T - B, band = iw / labels.length, bw = Math.min(24, band * 0.6);
    const y = (v) => T + ih - ((v - a) / (b - a)) * ih, fS = fmtWith(u, true), fF = fmtWith(u, false);
    let g = t.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fS(v))}</text>`).join('');
    const every = Math.ceil(labels.length / 10);
    labels.forEach((lb, k) => {
      const x = L + band * k + (band - bw) / 2; let base = 0;
      series.forEach((s, i) => {
        const v = s.values[k]; if (v <= 0) return;
        const top = i === series.length - 1;
        const y0 = y(base) - (base ? 1 : 0), y1 = y(base + v) + (top ? 0 : 1); // 2px surface gap between segments
        g += top ? `<path class="mark" d="${vbar(x, bw, y0, y1)}" style="fill:var(--c${i + 1})" data-tip="${esc(`${lb} · ${s.name}: ${fF(v)}`)}"/>`
          : `<rect class="mark" x="${x}" y="${y1}" width="${bw}" height="${Math.max(0, y0 - y1)}" style="fill:var(--c${i + 1})" data-tip="${esc(`${lb} · ${s.name}: ${fF(v)}`)}"/>`;
        base += v;
      });
      if (k % every === 0) g += `<text class="tick" x="${x + bw / 2}" y="${H - 20}" text-anchor="middle">${esc(lb)}</text>`;
    });
    g += `<line class="base" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>`;
    const legendHtml = `<div class="viz-legend">${series.map((s, i) => `<span><i style="background:var(--c${i + 1})"></i>${esc(s.name)}</span>`).join('')}</div>`;
    return frame(spec, `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title)}">${g}</svg>`, legendHtml + tableView(labels, series, fF));
  }

  // ---- quick-reply choices: Tara asks back with tappable options ----
  function choices(spec) {
    const opts = (spec.options || []).map(String).slice(0, 8);
    if (!spec.question || !opts.length) throw new Error('no choices');
    return `<div class="viz choices" data-multi="${spec.multi ? 1 : 0}" data-q="${esc(spec.question)}"><div class="ch-q">${esc(spec.question)}</div>
      <div class="ch-opts">${opts.map((o) => `<button type="button" class="ch-opt" aria-pressed="false">${esc(o)}</button>`).join('')}
      <button type="button" class="ch-opt other">Something else…</button></div>
      ${spec.multi ? '<button type="button" class="ch-go" disabled>Continue →</button>' : ''}</div>`;
  }

  // ---- eligibility checker: 4 quick taps, then Tara answers "You're likely eligible for…" with a document checklist ----
  const ELIG_PRODUCTS = ['Savings account', 'Credit card', 'Personal loan', 'Home loan', 'Car loan', 'Business loan', 'Gold loan', 'Fixed deposit'];
  const ELIG_STEPS = [
    { k: 'age', q: 'How old are you?', o: ['18–25', '26–35', '36–45', '46–60', 'Above 60'] },
    { k: 'job', q: 'What do you do?', o: ['Salaried', 'Self-employed / Business', 'Professional (doctor, CA…)', 'Student', 'Retired', 'Homemaker'] },
    { k: 'income', q: 'Monthly income?', o: ['Below ₹25,000', '₹25,000 – ₹50,000', '₹50,000 – ₹1 lakh', '₹1 – 2 lakh', 'Above ₹2 lakh'] },
    { k: 'city', q: 'Where do you live?', o: ['Jaipur', 'Mumbai', 'Delhi NCR', 'Bengaluru', 'Ahmedabad', 'Other city'], text: 'Or type your city / PIN code' },
  ];
  function eligibility(spec) {
    const product = String(spec.product || '').slice(0, 40);
    const steps = product ? ELIG_STEPS : [{ k: 'product', q: 'What do you want to check?', o: ELIG_PRODUCTS }, ...ELIG_STEPS];
    return `<div class="viz elig" data-product="${esc(product)}" data-step="0" data-steps="${esc(JSON.stringify(steps))}">
      <div class="el-head"><div class="ct">${I('checkCircle')} Eligibility check${product ? ` · ${esc(product)}` : ''}</div><span class="el-count"></span></div>
      <div class="el-bar"><i></i></div><div class="el-body"></div>
      <div class="el-foot"><button type="button" class="el-back" hidden>${I('back', { size: 14 })} Back</button><span class="el-picked"></span></div>
      <div class="el-note">Takes 10 seconds · nothing is saved · Tara only gives an indication, the bank decides.</div></div>`;
  }
  function eligDraw(el) {
    const steps = JSON.parse(el.dataset.steps), i = +el.dataset.step, ans = JSON.parse(el.dataset.ans || '{}'), body = el.querySelector('.el-body');
    el.querySelector('.el-bar i').style.width = (Math.min(i, steps.length) / steps.length * 100) + '%';
    el.querySelector('.el-back').hidden = i === 0;
    el.querySelector('.el-picked').textContent = Object.values(ans).join(' · ');
    if (i >= steps.length) {
      el.querySelector('.el-count').textContent = 'Done';
      body.innerHTML = `<div class="el-sum">${steps.map((s) => `<div><span>${esc(s.q)}</span><b>${esc(ans[s.k] || '')}</b></div>`).join('')}</div>
        <button type="button" class="ch-go el-go">Check my eligibility →</button>`;
      return;
    }
    const s = steps[i];
    el.querySelector('.el-count').textContent = `Step ${i + 1} of ${steps.length}`;
    body.innerHTML = `<div class="ch-q el-q">${esc(s.q)}</div><div class="ch-opts">${s.o.map((o) => `<button type="button" class="ch-opt el-opt${ans[s.k] === o ? '" aria-pressed="true' : ''}">${esc(o)}</button>`).join('')}</div>
      ${s.text ? `<form class="el-text"><input type="text" maxlength="60" placeholder="${esc(s.text)}"><button type="submit" class="ch-opt">Next →</button></form>` : ''}`;
  }

  const RENDERERS = { chart, stats, steps, compare, callout, checklist, calc, choices, eligibility };

  // Work out which visual a JSON value is meant to be, from its shape. Used when the model forgets the block name
  // (```json, a bare ``` fence, or JSON pasted straight into the text). Returns null if it matches nothing.
  function guess(v) {
    const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (isObj(v)) {
      if (v.question && Array.isArray(v.options)) return 'choices';
      if (Object.keys(v).length === 1 && typeof v.product === 'string') return 'eligibility';
      if (CALC[v.type] || (v.amount !== undefined && (v.years !== undefined || v.rate !== undefined))) return 'calc';
      if (Array.isArray(v.labels) && (Array.isArray(v.values) || Array.isArray(v.series))) return 'chart';
      if (v.text && (CALLOUT[v.type] || v.title) && !v.items) return 'callout';
      const items = v.items || v.steps;
      if (Array.isArray(items) && items.length) {
        if (items.some((x) => isObj(x) && (x.highlights || x.points || x.best_for))) return 'compare';
        if (v.steps || items.every((x) => isObj(x) && x.title)) return 'steps';
        if (items.every((x) => isObj(x) && x.label && x.value !== undefined)) return 'stats';
        return 'checklist';
      }
      return null;
    }
    if (Array.isArray(v) && v.length) {
      if (v.every((x) => isObj(x) && x.label && x.value !== undefined)) return 'stats';
      if (v.every((x) => isObj(x) && x.title)) return 'steps';
      if (v.every((x) => typeof x === 'string') && v.length <= 4 && v.every((x) => /[?？।]\s*$/.test(x))) return 'followups';
    }
    return null;
  }
  const LABEL = { eligibility: ['checkCircle', 'Preparing eligibility check…'], choices: ['chat', '…'], chart: ['chart', 'Drawing chart…'], stats: ['hash', 'Preparing figures…'], steps: ['steps', 'Preparing steps…'], compare: ['compare', 'Preparing comparison…'],
    callout: ['info', '…'], checklist: ['clipboard', 'Preparing checklist…'], calc: ['calculator', 'Preparing calculator…'] };
  function block(lang, body, done) {
    if (!RENDERERS[lang]) return null;
    if (!done) return `<div class="pending">${I(LABEL[lang][0])} ${LABEL[lang][1]}</div>`;
    try { return RENDERERS[lang](JSON.parse(body)); } catch { return ''; }
  }

  // ---- rich markdown tables: numeric columns right-aligned, sortable, one-click chart ----
  const NUM_CELL = /^[-–]?\s*(₹|rs\.?|inr)?\s*-?[\d,]*\.?\d+\s*(%|cr|crore|l|lakh|k)?\s*(p\.?a\.?)?$/i;
  const cellNum = (s) => {
    const t = s.trim(); if (!NUM_CELL.test(t)) return NaN;
    let v = Number(t.replace(/[^\d.-]/g, ''));
    if (/(cr|crore)\s*(p\.?a\.?)?$/i.test(t)) v *= 1e7; else if (/(l|lakh)\s*(p\.?a\.?)?$/i.test(t)) v *= 1e5; else if (/k$/i.test(t)) v *= 1e3;
    return v;
  };
  function enhanceTable(tbl) {
    if (tbl.closest('.viz') || tbl.dataset.done) return;
    tbl.dataset.done = 1;
    const wrap = document.createElement('div'); wrap.className = 'tbl';
    tbl.replaceWith(wrap); wrap.appendChild(tbl);
    const heads = [...tbl.tHead.rows[0].cells], body = tbl.tBodies[0], rows = [...body.rows];
    const numericCols = heads.map((_, c) => rows.length > 0 && rows.every((r) => r.cells[c] && isFinite(cellNum(r.cells[c].textContent))));
    numericCols.forEach((isNum, c) => { if (isNum) { heads[c].classList.add('num'); rows.forEach((r) => r.cells[c].classList.add('num')); } });
    heads.forEach((th, c) => {
      th.classList.add('sortable'); th.tabIndex = 0; th.title = 'Sort';
      const sort = () => {
        const dir = th.dataset.dir === 'asc' ? 'desc' : 'asc';
        heads.forEach((h) => delete h.dataset.dir); th.dataset.dir = dir;
        const key = (r) => (numericCols[c] ? cellNum(r.cells[c].textContent) : r.cells[c].textContent.trim().toLowerCase());
        [...body.rows].sort((p, q) => (key(p) > key(q) ? 1 : key(p) < key(q) ? -1 : 0) * (dir === 'asc' ? 1 : -1)).forEach((r) => body.appendChild(r));
      };
      th.onclick = sort; th.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sort(); } };
    });
    // Columns are grouped by unit (₹ / % / plain) so one chart never mixes scales on a single axis.
    const valueCols = numericCols.map((v, c) => (v && c > 0 ? c : -1)).filter((c) => c >= 0);
    const tools = document.createElement('div'); tools.className = 'tbl-tools';
    if (window.TaraExport) tools.insertAdjacentHTML('beforeend', TaraExport.menu('table', `${I('download', { size: 14 })} Download`));
    wrap.after(tools);
    if (rows.length < 2 || !valueCols.length) return;
    const unitKind = (c) => { const t = rows.map((r) => r.cells[c].textContent).join(' '); return /%/.test(t) ? '%' : /₹|rs/i.test(t) ? '₹' : ''; };
    const groups = [];
    valueCols.forEach((c) => { const k = unitKind(c); let g = groups.find((x) => x.k === k); if (!g) groups.push((g = { k, cols: [] })); if (g.cols.length < 4) g.cols.push(c); });
    const hdr = heads.map((h) => h.textContent.trim());
    const bar = tools;
    const btn = document.createElement('button'); btn.type = 'button'; btn.innerHTML = `${I('chart', { size: 14 })} Show as chart`;
    const pick = document.createElement('select'); pick.hidden = true; pick.title = 'What to chart';
    groups.forEach((g, i) => pick.add(new Option(g.cols.map((c) => hdr[c]).join(' & '), i)));
    let box = null;
    const draw = () => {
      const g = groups[pick.value || 0], cur = [...body.rows];
      box.innerHTML = chart({ type: 'bar', prefix: g.k === '₹' ? '₹' : '', suffix: g.k === '%' ? '%' : '',
        title: g.cols.length > 1 ? g.cols.map((c) => hdr[c]).join(' vs ') : `${hdr[g.cols[0]]} by ${hdr[0].toLowerCase()}`,
        labels: cur.map((r) => r.cells[0].textContent.trim()),
        series: g.cols.map((c) => ({ name: hdr[c], values: cur.map((r) => cellNum(r.cells[c].textContent)) })) });
    };
    btn.onclick = () => {
      if (!box) { box = document.createElement('div'); bar.after(box); draw(); }
      else box.hidden = !box.hidden;
      btn.innerHTML = box.hidden ? `${I('chart', { size: 14 })} Show as chart` : 'Hide chart';
      pick.hidden = box.hidden || groups.length < 2;
    };
    pick.onchange = draw;
    bar.prepend(btn, pick);
  }

  // ---- after an answer is final: wire up tables, toggles, calculators, checklists ----
  function hydrate(root) {
    root.querySelectorAll('.elig:not([data-ready])').forEach((el) => { el.dataset.ready = 1; eligDraw(el); });
    root.querySelectorAll('table').forEach(enhanceTable);
    root.querySelectorAll('.calc').forEach((el) => {
      if (el.dataset.ready) return; el.dataset.ready = 1;
      el.addEventListener('input', (e) => {
        const k = e.target.dataset.k; if (!k) return;
        el.querySelectorAll(`input[data-k=${k}]`).forEach((i) => { if (i !== e.target) i.value = e.target.value; });
        runCalc(el);
      });
      runCalc(el);
    });
    root.querySelectorAll('.checklist').forEach((el) => {
      const upd = () => { const all = el.querySelectorAll('input'), on = el.querySelectorAll('input:checked'); el.querySelector('.ck-progress div').style.width = `${(on.length / all.length) * 100}%`; };
      el.addEventListener('change', upd); upd();
    });
  }

  // one tooltip for the whole page; table toggles
  const tip = document.createElement('div'); tip.className = 'viz-tip'; tip.hidden = true; document.body.appendChild(tip);
  document.addEventListener('pointermove', (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip; tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.min(innerWidth - w - 8, e.clientX + 14) + 'px';
    tip.style.top = (e.clientY - h - 12 < 8 ? e.clientY + 18 : e.clientY - h - 12) + 'px';
  });
  document.addEventListener('scroll', () => { tip.hidden = true; }, true);
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.viz-toggle'); if (!b) return;
    const fig = b.closest('figure'), tv = fig.querySelector('.viz-table');
    tv.hidden = !tv.hidden; fig.querySelectorAll('svg, .split-bar, .split-key, .viz-legend, .meters, .heat-key, .pie-wrap').forEach((x) => { x.hidden = !tv.hidden; });
    b.textContent = tv.hidden ? 'Table' : 'Chart';
  });



  // ================= interactions: every visual can start the next question =================
  const askTara = (text) => { if (window.TaraAsk) window.TaraAsk(text); };
  const isLive = (el) => !!el.closest('.msg') && !el.closest('.msg').classList.contains('busy');

  // small "ask about this" popover next to a chart point
  const pop = document.createElement('div'); pop.className = 'ask-pop'; pop.hidden = true; document.body.appendChild(pop);
  const closePop = () => { pop.hidden = true; };
  function openPop(x, y, label, actions) {
    pop.innerHTML = `<div class="ap-l">${esc(label)}</div>` + actions.map(([t], i) => `<button type="button" data-i="${i}">${esc(t)}</button>`).join('');
    pop.hidden = false;
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2)) + 'px';
    pop.style.top = (y - h - 14 < 8 ? y + 16 : y - h - 14) + 'px';
    pop.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; closePop(); askTara(actions[b.dataset.i][1]); };
  }

  function selectedCards(cmp) { return [...cmp.querySelectorAll('.pcard[aria-pressed="true"]')].map((c) => c.dataset.name); }
  const list = (a) => (a.length < 2 ? a[0] || '' : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
  // Selected cards change the suggested questions under the answer; clearing the selection brings the originals back.
  function selectionQuestions(sel) {
    if (sel.length === 1) { const x = sel[0]; return [`Is the ${x} right for me?`, `What are the eligibility criteria for the ${x}?`, `What are the fees and charges for the ${x}?`, `How do I apply for the ${x}?`]; }
    const l = list(sel), or = sel.join(' or ');
    return [`Which is better for me: ${or}?`, `Compare ${l} side by side`, `Which has lower fees and charges: ${or}?`, `Eligibility criteria for ${l}`];
  }
  function selectionChips(cmp) {
    const extra = cmp.closest('.msg')?.querySelector('.extra'); if (!extra) return;
    const sel = selectedCards(cmp), orig = extra.querySelector('.chips:not(.sel-chips)');
    let box = extra.querySelector('.sel-chips');
    if (!sel.length) { box?.remove(); if (orig) orig.hidden = false; return; }
    if (!box) { box = document.createElement('div'); box.className = 'chips sel-chips'; orig ? orig.before(box) : extra.appendChild(box); }
    if (orig) orig.hidden = true;
    box.innerHTML = selectionQuestions(sel).map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join('');
    box.onclick = (e) => { const b = e.target.closest('.chip'); if (b) askTara(b.textContent); };
  }

  document.addEventListener('click', (e) => {
    if (!pop.contains(e.target)) closePop();
    const t = e.target;

    // compare: toggle a card (links inside still work)
    const card = t.closest('.compare .pcard');
    if (card && !t.closest('a')) {
      const cmp = card.closest('.compare'), on = card.getAttribute('aria-pressed') !== 'true';
      if (on && selectedCards(cmp).length >= 3) { cmp.querySelector('.cmp-hint').textContent = 'You can pick up to 3'; return; }
      cmp.querySelector('.cmp-hint').textContent = 'Tap cards to select and compare';
      card.setAttribute('aria-pressed', on); selectionChips(cmp); return;
    }
    // toggle chips (preferences, multi-choice)
    const chip = t.closest('.choices[data-multi="1"] .ch-opt:not(.other)');
    if (chip) {
      chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') !== 'true');
      const box = chip.closest('.choices'); if (box) box.querySelector('.ch-go').disabled = !box.querySelector('.ch-opt[aria-pressed="true"]');
      return;
    }
    // quick-reply choices
    const opt = t.closest('.choices .ch-opt');
    if (opt) {
      const box = opt.closest('.choices');
      if (opt.classList.contains('other')) { const inp = document.getElementById('input'); inp.focus(); inp.placeholder = 'Type your answer…'; return; }
      box.classList.add('answered'); opt.setAttribute('aria-pressed', 'true');
      return askTara(opt.textContent);
    }
    const go = t.closest('.choices .ch-go');
    if (go) {
      const box = go.closest('.choices'), picked = [...box.querySelectorAll('.ch-opt[aria-pressed="true"]')].map((b) => b.textContent);
      box.classList.add('answered'); return askTara(picked.join(', '));
    }
    // eligibility checker
    const eo = t.closest('.elig .el-opt');
    if (eo) {
      const el = eo.closest('.elig'), steps = JSON.parse(el.dataset.steps), i = +el.dataset.step, ans = JSON.parse(el.dataset.ans || '{}');
      ans[steps[i].k] = eo.textContent; el.dataset.ans = JSON.stringify(ans); el.dataset.step = i + 1; eligDraw(el); return;
    }
    if (t.closest('.elig .el-back')) { const el = t.closest('.elig'); el.dataset.step = Math.max(0, +el.dataset.step - 1); eligDraw(el); return; }
    if (t.closest('.elig .el-go')) {
      const el = t.closest('.elig'), a = JSON.parse(el.dataset.ans || '{}'), product = el.dataset.product || a.product;
      el.classList.add('answered');
      return askTara(`Check my eligibility: ${product ? `for ${product}; ` : ''}age ${a.age}; ${a.job}; monthly income ${a.income}; city ${a.city}. ` +
        `Which AU Bank ${product || 'products'} am I likely eligible for, and what documents will I need?`);
    }
    // steps: help with one step
    const all = t.closest('.sp-all');
    if (all) { all.previousElementSibling.classList.remove('folded'); all.remove(); return; }
    const help = t.closest('.step-help');
    if (help) {
      const li = help.closest('li'), n = [...li.parentElement.children].indexOf(li) + 1, title = li.querySelector('.st').textContent;
      const guide = help.closest('.steps').querySelector('.ct')?.textContent;
      const q = `I'm stuck at step ${n}${guide ? ` of "${guide}"` : ''}: "${title}". `;
      return window.TaraDraft ? window.TaraDraft(q) : askTara(q + 'Can you explain this step in more detail?'); // into the box, so the user can say what went wrong
    }
    // calculator: ask with the exact numbers
    const ca = t.closest('.calc-ask');
    if (ca) {
      const el = ca.closest('.calc'), title = el.querySelector('.ct').textContent;
      const ins = [...el.querySelectorAll('.cf')].map((f) => `${f.querySelector('span').textContent}: ${f.querySelector('input[type=number]').value}`).join(', ');
      const outs = [...el.querySelectorAll('.calc-out > .stats .tile')].map((x) => `${x.querySelector('.tl').textContent} ${x.querySelector('.tv').textContent}`).join(', ');
      return askTara(`From the ${title.toLowerCase()}: ${ins}. Result: ${outs}. Is this a good plan for me, and how could I get a better result?`);
    }
    // chart point → ask about it
    const mark = t.closest('.chart [data-tip]');
    if (mark && isLive(mark)) {
      const fig = mark.closest('figure'), title = fig.querySelector('.ct')?.textContent || 'this chart';
      const label = mark.dataset.tip.replace(/\n/g, ' · ');
      const head = label.split(/[:·]/)[0].trim();
      openPop(e.clientX, e.clientY, label, [
        [`Ask about "${head}"`, `In "${title}", tell me more about ${label}. Is it a good option for me?`],
        ['Why is it different from the others?', `In "${title}", why is ${label} different from the other options?`],
      ]);
    }
  });
  document.addEventListener('wheel', (e) => {
    const row = e.target.closest && e.target.closest('.msg .extra .chips');
    if (!row || Math.abs(e.deltaX) > Math.abs(e.deltaY) || row.scrollWidth <= row.clientWidth) return;
    const atEnd = e.deltaY > 0 ? row.scrollLeft + row.clientWidth >= row.scrollWidth - 1 : row.scrollLeft <= 0;
    if (!atEnd) { e.preventDefault(); row.scrollLeft += e.deltaY; }
  }, { passive: false });
  // 3D tilt that follows the pointer over a card's artwork
  document.addEventListener('pointermove', (e) => {
    const art = e.target.closest && e.target.closest('.cc-wrap');
    document.querySelectorAll('.cc-wrap.tilt').forEach((w) => { if (w !== art) { w.classList.remove('tilt'); w.style.removeProperty('--rx'); w.style.removeProperty('--ry'); } });
    if (!art || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const r = art.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    art.classList.add('tilt'); art.style.setProperty('--ry', (x * 18).toFixed(1) + 'deg'); art.style.setProperty('--rx', (-y * 14).toFixed(1) + 'deg');
    art.style.setProperty('--gx', ((x + 0.5) * 100).toFixed(0) + '%'); art.style.setProperty('--gy', ((y + 0.5) * 100).toFixed(0) + '%');
  });
  document.addEventListener('submit', (e) => {
    const f = e.target.closest('.elig .el-text'); if (!f) return;
    e.preventDefault(); const v = f.querySelector('input').value.trim(); if (!v) return;
    const el = f.closest('.elig'), steps = JSON.parse(el.dataset.steps), i = +el.dataset.step, ans = JSON.parse(el.dataset.ans || '{}');
    ans[steps[i].k] = v; el.dataset.ans = JSON.stringify(ans); el.dataset.step = i + 1; eligDraw(el);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePop();
    const card = e.target.closest && e.target.closest('.compare .pcard');
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); card.click(); }
  });

  window.TaraViz = { block, hydrate, chart, guess };
})();
