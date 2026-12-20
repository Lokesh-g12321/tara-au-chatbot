// Fact matching for the multi-turn evaluation (pure: no database, no model).
// The old check lower-cased the answer and removed thousands commas, then used substring search. That misses answers that
// mean the same thing but are written differently:
//   - gpt-oss-120b writes "7.10\u202f%" (narrow no-break space) and non-breaking hyphens, so "7.10%" was reported missing;
//   - "₹1,25,000" (Indian grouping) is the same amount as "1.25 lakh", so an expected "1.25" was reported missing.
// It also matched "1%" inside "11%" and "2999" inside "12999". Matching is now on normalised text with number boundaries,
// plus amount equivalence (lakh / crore). Nothing here changes what an expectation says.

const LAKH = 1e5, CRORE = 1e7;

/** Lower-case, unify Unicode spaces and hyphens, drop the space before %, remove thousands commas (Western and Indian grouping). */
export function normalizeText(s: string): string {
  let t = s.normalize('NFKC').toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\s\u00a0\u2009\u202f]+/g, ' ')
    .replace(/(\d) +%/g, '$1%');
  let prev = '';
  while (prev !== t) { prev = t; t = t.replace(/(\d),(?=\d)/g, '$1'); }
  return t;
}

const UNIT = /^(lakhs?|lacs?|lacks?|crores?|cr)\b/;
const unitMult = (u: string | undefined) => (!u ? 1 : /^cr/.test(u) ? CRORE : LAKH);

/** Amounts in already-normalised text, in plain units: "125000" -> 125000, "1.25 lakh" -> 125000, "8 lakhs" -> 800000. */
function amountsIn(norm: string): number[] {
  const out: number[] = [];
  for (const m of norm.matchAll(/(?<!\d)(?<!\d\.)(\d+(?:\.\d+)?)(?:\s*(lakhs?|lacs?|lacks?|crores?|cr)\b)?/g)) {
    const v = parseFloat(m[1]) * unitMult(m[2]);
    if (isFinite(v)) out.push(v);
  }
  return out;
}

/** The amounts an expected fact can mean. "8 lakh" -> 800000; a bare decimal such as "1.25" may be written in lakh or crore. */
function factAmounts(normFact: string): number[] {
  const m = normFact.match(/^(\d+(?:\.\d+)?)\s*(lakhs?|lacs?|lacks?|crores?|cr)?$/);
  if (!m) return [];
  const n = parseFloat(m[1]);
  if (m[2]) return [n * unitMult(m[2])];
  return m[1].includes('.') ? [n * LAKH, n * CRORE] : [];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when `answer` states `fact` (same text after normalisation, on number boundaries) or an equivalent amount. */
export function factMatches(answer: string, fact: string): boolean {
  const a = normalizeText(answer), f = normalizeText(fact).trim();
  if (!f) return false;
  const lead = /^\d/.test(f) ? '(?<!\\d)(?<!\\d\\.)' : '', tail = /\d$/.test(f) ? '(?!\\d)' : '';
  if (new RegExp(lead + escapeRe(f) + tail).test(a)) return true;
  const wanted = factAmounts(f);
  if (!wanted.length) return false;
  return amountsIn(a).some((v) => v >= 1000 && wanted.some((w) => Math.abs(v - w) < 0.5));
}

/** Substring check on normalised text for non-numeric items (product names, clarification options). */
export function textIncludes(answer: string, needle: string): boolean {
  return normalizeText(answer).includes(normalizeText(needle));
}

/** [n] citation markers outside fenced blocks and markdown links, and which of them have no matching source. */
export function citationStats(answer: string, sourceCount: number): { cited: number[]; outOfRange: number[] } {
  const body = answer.split(/(```[\s\S]*?```)/g).filter((p) => !p.startsWith('```')).join('');
  const cited = [...new Set([...body.matchAll(/\[(\d{1,3})\](?!\()/g)].map((m) => +m[1]))].sort((x, y) => x - y);
  return { cited, outOfRange: cited.filter((n) => n < 1 || n > sourceCount) };
}
