// @ts-nocheck -- ported unchanged from v1 verify.js (regression-tested).
// Checks an answer against the AU website excerpts it was based on.
// Used by the server (to warn the user about figures it could not verify) and by tools/eval.js.
// A figure is "grounded" when the same value appears in the excerpts, the user's own messages, or the official contacts.

// Official contacts written into the system prompt (allowed even when not in the excerpts).
const ALLOWED_NUMBERS = ['180012001200', '8383838399'];
const ALLOWED_URL = /^https?:\/\/(www\.)?au\.bank\.in\/?$/i;

const LAKH = /^(?:lakh|lakhs|lac|l)$/i, CRORE = /^(?:crore|crores|cr)$/i;
const THOUSAND = /^(?:k|thousand)$/i;
const toRupees = (v, unit) => +v * (LAKH.test(unit || '') ? 1e5 : CRORE.test(unit || '') ? 1e7 : THOUSAND.test(unit || '') ? 1e3 : 1);

// All rupee amounts in a text, in plain rupees: "₹8 Lakh" and "Rs. 8,00,000" both give 800000.
function rupeesIn(text) {
  const out = [];
  for (const m of text.matchAll(/(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d+)?)(?:\s*(lakhs?|lac|crores?|cr|l|k|thousand)\b)?|([\d,]+(?:\.\d+)?)\s*(lakhs?|lac|crores?|cr)\b/gi)) {
    const v = (m[1] || m[3]).replace(/,/g, ''), unit = m[2] || m[4];
    if (v) out.push(toRupees(v, unit));
  }
  return out;
}

// The figures in an answer worth checking: percentages, rupee amounts, phone numbers, and numbers in chart/stats blocks.
function figuresIn(answer) {
  const out = [];
  const body = answer.replace(/```(followups|calc|choices|eligibility)[\s\S]*?```/g, ''); // calc values come from the user or are examples
  for (const m of body.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d{1,2})?)\s*%/g)) out.push({ kind: '%', raw: m[0], v: parseFloat(m[1]) });
  for (const m of body.matchAll(/(?:₹|Rs\.?|INR)\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(lakhs?|lac|crores?|cr|l|k|thousand)\b)?/gi)) {
    out.push({ kind: '₹', raw: m[0].trim(), v: toRupees(m[1].replace(/,/g, ''), m[2]) });
  }
  for (const m of body.matchAll(/(?<![\d₹.,])(?:\+91[ -]?)?(?:1800|1860|[6-9]\d)[\d -]{6,12}\d(?![\d%])/g)) {
    const d = m[0].replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    if (d.length >= 10) out.push({ kind: 'phone', raw: m[0].trim(), v: d });
  }
  // clock times ("10:00 AM", "4 PM"): branch or service hours are a common invention
  for (const m of body.matchAll(/\b(\d{1,2})(?:[:.](\d{2}))?\s*([AaPp])\.?\s*[Mm]\b\.?/g)) out.push({ kind: 'time', raw: m[0].trim(), v: `${+m[1]}:${m[2] || '00'}${m[3].toLowerCase()}` });
  for (const m of body.matchAll(/```chart\s*([\s\S]*?)```/g)) {
    try {
      const c = JSON.parse(m[1]);
      const series = c.series ? c.series.map((s) => s.values) : [c.values];
      for (const vals of series) for (const v of vals || []) if (typeof v === 'number' && v !== 0) out.push({ kind: c.prefix === '₹' ? '₹' : '%', raw: `${c.prefix || ''}${v}${c.suffix || ''}`, v });
    } catch { /* invalid chart JSON is shown as text by the app */ }
  }
  // de-duplicate (the same figure in prose and a stats block)
  const seen = new Set();
  return out.filter((f) => { const k = f.kind + f.v; if (seen.has(k)) return false; seen.add(k); return true; });
}

function makeChecker(sourceText) {
  const plain = sourceText.replace(/(\d),(?=\d)/g, '$1');
  const numbers = new Set((plain.match(/\d+(?:\.\d+)?/g) || []).map(parseFloat));
  const rupees = new Set(rupeesIn(sourceText));
  const digitsOnly = sourceText.replace(/[^\d\n]/g, '');
  const times = new Set([...sourceText.matchAll(/\b(\d{1,2})(?:[:.](\d{2}))?\s*([AaPp])\.?\s*[Mm]\b/g)].map((m) => `${+m[1]}:${m[2] || '00'}${m[3].toLowerCase()}`));
  return (f) => {
    if (f.kind === 'time') return times.has(f.v);
    if (f.kind === 'phone') return digitsOnly.includes(f.v) || ALLOWED_NUMBERS.includes(f.v);
    if (f.kind === '₹') return rupees.has(f.v) || numbers.has(f.v);
    return numbers.has(f.v);
  };
}

// Returns { figures: [...unverified raw strings], urls: [...invented links] }.
function check(answer, { context = '', userText = '', sourceUrls = [] } = {}) {
  const ok = makeChecker(context + '\n' + userText);
  const figures = [...new Set(figuresIn(answer).filter((f) => !ok(f)).map((f) => f.raw))];
  const known = new Set(sourceUrls.map((u) => u.replace(/\/+$/, '').toLowerCase()));
  const urls = [];
  for (const m of answer.matchAll(/https?:\/\/[^\s)"'\]>]+/g)) {
    const u = m[0].replace(/[.,;:]+$/, '').replace(/\/+$/, '');
    if (!ALLOWED_URL.test(u) && !known.has(u.toLowerCase()) && !context.includes(u)) urls.push(u);
  }
  return { figures, urls: [...new Set(urls)] };
}

// Validates that each verifiable figure on a line/sentence with inline citation(s) [n] is actually supported
// by the specific cited source(s) (or tool output), not merely present in an unrelated source.
function checkCitationBindings(answer, sources = [], { toolText = '' } = {}) {
  if (!sources.length) return [];
  const findings = [];
  const body = answer.replace(/```[\s\S]*?```/g, '');
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const isStructured = /^\s*(?:[-*+]|\d+[.)]|\|)/.test(rawLine);
    const segments = isStructured ? [line] : line.split(/(?<=[.!?])\s+(?=[A-Z*_(\[])/);
    for (const seg of segments) {
      const cites = [...new Set([...seg.matchAll(/\[(\d{1,3})\](?!\()/g)].map((m) => +m[1]).filter((n) => n >= 1 && n <= sources.length))];
      if (!cites.length) continue;
      const figs = figuresIn(seg);
      if (!figs.length) continue;
      const citedText = cites.map((n) => `${sources[n - 1]?.title || ''}\n${sources[n - 1]?.text || ''}`).join('\n');
      const okCited = makeChecker(citedText + (toolText ? '\n' + toolText : ''));
      for (const f of figs) {
        if (!okCited(f)) {
          findings.push({ citations: cites, figure: f.raw, line: seg.slice(0, 160) });
        }
      }
    }
  }
  return findings;
}

export { check, figuresIn, checkCitationBindings };
