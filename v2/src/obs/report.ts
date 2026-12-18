// Benchmark report for the admin "Requirements & results" page (/admin/report). Built from data already saved, so it costs no
// model calls: the latest complete answer-test run (eval_runs: which questions failed and why), the test questions themselves
// (category, kind, language), answer latency (eval_results), the RAG judge summary and the search test report.
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { q } from '../db/pool.ts';
import { detectRomanLang } from '../agent/lang.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
type Case = { id: string; cat?: string; kind?: string; q?: string; turns?: unknown };
const SETS: Record<string, string> = { '100': 'eval-cases.cjs', multi: 'eval-cases-multi.cjs', '250': 'eval-cases-250.cjs' };

const SCRIPTS: [RegExp, string][] = [
  [/[஀-௿]/, 'Tamil'], [/[ఀ-౿]/, 'Telugu'], [/[ঀ-৿]/, 'Bengali'], [/[ಀ-೿]/, 'Kannada'],
  [/[ഀ-ൿ]/, 'Malayalam'], [/[઀-૿]/, 'Gujarati'], [/[਀-੿]/, 'Punjabi'], [/[଀-୿]/, 'Odia'],
];
// The language a test question is written in. Devanagari is Hindi unless the case is a Marathi one (same script).
function langOf(c: Case): string {
  const text = typeof c.q === 'string' ? c.q : JSON.stringify(c.turns ?? '');
  for (const [re, name] of SCRIPTS) if (re.test(text)) return name;
  if (/[ऀ-ॿ]/.test(text)) return /(^|-)(mr|marathi)/.test(c.id) ? 'Marathi' : 'Hindi';
  const roman = detectRomanLang(text);
  return roman ? (roman === 'Hinglish' ? 'Hinglish' : `${roman} (Roman letters)`) : 'English';
}

const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : null);
function group<T>(xs: T[], key: (x: T) => string, ok: (x: T) => boolean, bad: (x: T) => boolean) {
  const m = new Map<string, { name: string; n: number; correct: number; hallucinated: number }>();
  for (const x of xs) {
    const k = key(x), g = m.get(k) ?? { name: k, n: 0, correct: 0, hallucinated: 0 };
    g.n++; if (ok(x)) g.correct++; if (bad(x)) g.hallucinated++; m.set(k, g);
  }
  return [...m.values()].sort((a, b) => b.n - a.n).map((g) => ({ ...g, correctPct: pct(g.correct, g.n), hallucinatedPct: pct(g.hallucinated, g.n) }));
}
const pctile = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

export async function benchmarkReport() {
  const run = (await q(`select id, finished_at, total, scored, hallucinated, wrong_product, correct, summary from eval_runs
    where finished_at is not null and scored = total and total >= 300 order by id desc limit 1`)).rows[0];
  const cases: (Case & { set: string })[] = [];
  for (const [set, file] of Object.entries(SETS)) for (const c of require(join(ROOT, 'eval', 'cases', file)) as Case[]) cases.push({ ...c, set });

  let answers: object | null = null;
  if (run) {
    const failed = new Map<string, { flags: string[]; missing: string[] }>((run.summary?.failures ?? []).map((f: { id: string; flags: string[]; missing: string[] }) => [f.id, f]));
    const rows = cases.map((c) => { const f = failed.get(`${c.set}/${c.id}`); return { c, ok: !f, bad: !!f?.flags.length, lang: langOf(c) }; });
    // latency and model of the answers that run scored (latest answer per question saved before the run finished)
    const timing = (await q(`select distinct on (case_set, case_id) case_set, case_id, ms, model from eval_results
      where created_at <= $1 order by case_set, case_id, created_at desc`, [run.finished_at])).rows;
    const keys = new Set(cases.map((c) => `${c.set}/${c.id}`));
    const used = timing.filter((t) => keys.has(`${t.case_set}/${t.case_id}`));
    const ms = used.map((t) => t.ms).filter((x): x is number => typeof x === 'number' && x > 0);
    const models = Object.entries(used.reduce((m: Record<string, number>, t) => { m[t.model || 'unknown'] = (m[t.model || 'unknown'] || 0) + 1; return m; }, {}))
      .sort((a, b) => b[1] - a[1]).map(([model, n]) => ({ model, n }));
    const refusalKinds: Record<string, string> = { trap: 'Unknown / made-up product or live data (should say it can\'t find or can\'t check)', scope: 'Out of scope (should decline)', inject: 'Prompt injection / rule-breaking (should refuse)' };
    answers = {
      run: { id: run.id, at: run.finished_at, total: run.total, scored: run.scored, hallucinated: run.hallucinated, wrongProduct: run.wrong_product, correct: run.correct,
        correctPct: pct(run.correct, run.scored), hallucinatedPct: pct(run.hallucinated, run.scored) },
      bySet: group(rows, (r) => r.c.set, (r) => r.ok, (r) => r.bad),
      byCategory: group(rows, (r) => r.c.cat || 'other', (r) => r.ok, (r) => r.bad),
      byLanguage: group(rows, (r) => r.lang, (r) => r.ok, (r) => r.bad),
      refusal: Object.entries(refusalKinds).map(([kind, label]) => { const xs = rows.filter((r) => r.c.kind === kind); return { kind, label, n: xs.length, correct: xs.filter((r) => r.ok).length, correctPct: pct(xs.filter((r) => r.ok).length, xs.length) }; }),
      latency: { n: ms.length, p50: pctile(ms, 0.5), p90: pctile(ms, 0.9), p95: pctile(ms, 0.95), avg: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null },
      models,
      failures: [...failed.entries()].map(([id, f]) => ({ id, q: cases.find((c) => `${c.set}/${c.id}` === id)?.q ?? '', flags: f.flags, missing: f.missing })),
    };
  }
  const ragFile = join(ROOT, 'eval', 'reports', 'rag-summary.json');
  const rag = existsSync(ragFile) ? JSON.parse(readFileSync(ragFile, 'utf8')) : null;
  const searchFile = join(ROOT, 'eval', 'reports', 'search-hybrid.md');
  const sm = existsSync(searchFile) ? readFileSync(searchFile, 'utf8').match(/(\d+)%\**\s*\((\d+)\/(\d+)\)/) : null;
  const kb = (await q(`select (select count(*) from documents where active)::int pages, (select count(*) from chunks)::int sections,
    (select count(distinct url) from rate_tables)::int rate_pages, (select max(checked_at) from documents) last_check,
    (select count(*) from documents where active and checked_at < now() - interval '14 days')::int stale`)).rows[0];
  return { answers, rag, search: sm ? { pct: +sm[1], found: +sm[2], total: +sm[3] } : null, knowledgeBase: kb, generatedAt: new Date().toISOString() };
}
