// Hallucination & accuracy test with change-aware re-use: exact rates over the whole test set, paying model tokens
// only for questions whose answer could have changed.
//
//   node eval/hallucination.ts [--sets=multi,250,100] [--budget=20] [--gap=20] [--dry]
//
// Each test question gets a fingerprint of everything that decides its answer: the question, the AU excerpts search
// returns for it, the exact system prompt built for it, tool definitions, rate tables, models, and the agent code.
// The model runs at temperature 0, so an unchanged fingerprint means the saved answer is still the answer Tara gives:
// it is re-scored for free. Only new or changed questions are sent to the model (at most --budget per run).
// Scoring is code only (eval/score.ts): invented figures/links, wrong-product figures, expected facts, traps, injections.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { config, ROOT } from '../src/config.ts';
import { pool, q } from '../src/db/pool.ts';
import { loadIndex, search } from '../src/retrieval/hybrid.ts';
import { loadToolData, toolSpecs, toolGuide } from '../src/agent/tools.ts';
import { buildSystem, REMINDER, NO_EXCERPTS } from '../src/agent/prompt.ts';
import { splitAsks, searchAsks } from '../src/agent/asks.ts';
import { detectRomanLang } from '../src/agent/lang.ts';
import { answerTurn } from '../src/agent/agent.ts';
import { score, productsFrom, type Case } from './score.ts';

const arg = (n: string, d = '') => (process.argv.find((a) => a.startsWith(`--${n}=`)) || `=${d}`).split('=').slice(1).join('=');
const SETS = arg('sets', 'multi,250,100').split(',').filter(Boolean);
const DRY = process.argv.includes('--dry');
const BUDGET = DRY ? 0 : Number(arg('budget', '20'));
const GAP = Number(arg('gap', '20')) * 1000;
const FILES: Record<string, string> = { multi: 'eval-cases-multi.cjs', 250: 'eval-cases-250.cjs', 100: 'eval-cases.cjs' };
const require = createRequire(import.meta.url);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

await loadIndex();
await loadToolData();
const run = (await q(`insert into eval_runs default values returning id`)).rows[0].id as number;

// ---- what every answer depends on, besides its own question and excerpts ----
const CODE = sha(['src/agent/agent.ts', 'src/agent/tools.ts', 'src/agent/asks.ts', 'src/agent/lang.ts', 'src/llm/gateway.ts', 'src/safety/pii.ts', 'src/safety/guard.ts']
  .map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n'));
const RATES = (await q(`select md5(coalesce(string_agg(hash, ',' order by id), '')) h from rate_tables`)).rows[0].h;
const GLOBAL = sha(JSON.stringify([CODE, RATES, config.LLM_MODEL, config.fallbacks, config.LLM_REWRITE_MODEL, toolGuide(), toolSpecs(), REMINDER, NO_EXCERPTS]));

async function fingerprint(c: Case) {
  const latest = c.q, nonLatin = /[^\x00-\x7F]/.test(latest), roman = detectRomanLang(latest);
  const asks = nonLatin ? [] : splitAsks(latest);
  const hits = asks.length > 1 ? await searchAsks(asks, search) : await search(latest, 5);
  const system = buildSystem(latest, { nonEnglish: nonLatin || !!roman, multi: asks.length > 1 });
  return sha(JSON.stringify([GLOBAL, c.history || [], latest, system, hits.map((h) => [h.url, h.text.slice(0, 1000)])]));
}

async function ask(c: Case) {
  let answer = '', debug: any = {}, done: any = null, error: string | null = null;
  await answerTurn({ messages: [...((c.history || []) as any), { role: 'user', content: c.q }], lang: 'auto', debug: true, evaluation: true }, (e: any) => {
    if (typeof e.t === 'string') answer += e.t;
    if (e.retract) answer = answer.slice(0, Math.max(0, answer.length - e.retract));
    if (e.debug?.excerpts) debug = e.debug;
    if (e.done) done = e;
    if (e.error) error = e.error;
  }, new AbortController().signal);
  return { answer: answer.replace(/<think>[\s\S]*?<\/think>/g, '').trim(), debug, done, error };
}

// ---- 1. fingerprints (free) ----
const cases: (Case & { set: string; fp: string })[] = [];
for (const set of SETS) for (const c of require(join(ROOT, 'eval', 'cases', FILES[set])) as Case[]) cases.push({ ...c, set, fp: await fingerprint(c) });
const saved = new Map((await q(`select distinct on (case_set, case_id) case_set, case_id, fingerprint from eval_results order by case_set, case_id, created_at desc`)).rows
  .map((r) => [`${r.case_set}/${r.case_id}`, r.fingerprint]));
const current = new Set((await q(`select case_set || '/' || case_id || '/' || fingerprint k from eval_results`)).rows.map((r) => r.k));
const todo = cases.filter((c) => !current.has(`${c.set}/${c.id}/${c.fp}`))
  .sort((a, b) => Number(saved.has(`${a.set}/${a.id}`)) - Number(saved.has(`${b.set}/${b.id}`))); // never-answered first, then changed
console.log(`${cases.length} test questions · ${cases.length - todo.length} unchanged (re-scored free) · ${todo.length} new or changed · budget ${BUDGET} model calls`);

// ---- 2. answer new / changed questions, within budget ----
let calls = 0, stopped = '';
for (const c of todo) {
  if (calls >= BUDGET) break;
  if (calls) await sleep(GAP); // stay under the provider's per-minute token limit
  const r = await ask(c);
  if (r.error) {
    console.log(`  ✗ ${c.set}/${c.id}: ${r.error}`);
    if (/lot of questions/i.test(r.error)) { stopped = 'model quota reached'; break; }
    continue;
  }
  calls++;
  await q(`insert into eval_results(case_set, case_id, fingerprint, question, answer, context, sources, model, tokens, ms) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           on conflict (case_set, case_id, fingerprint) do nothing`,
    [c.set, c.id, c.fp, c.q, r.answer, r.debug.context || '', { excerpts: r.debug.excerpts || [], tools: r.debug.tools || [] }, r.done?.model, r.done?.tokens, r.done?.ms]);
  current.add(`${c.set}/${c.id}/${c.fp}`);
  console.log(`  ${String(calls).padStart(3)}. ${c.set}/${c.id} (${r.done?.model}, ${r.done?.tokens} tokens)`);
}

// ---- 3. score every question that has an answer for its current fingerprint (free) ----
const rows = new Map((await q(`select distinct on (case_set, case_id, fingerprint) * from eval_results order by case_set, case_id, fingerprint, created_at desc`)).rows
  .map((r) => [`${r.case_set}/${r.case_id}/${r.fingerprint}`, r]));
const products = productsFrom((await q(`select distinct title from documents where active`)).rows.map((r) => r.title));
const scored = cases.filter((c) => rows.has(`${c.set}/${c.id}/${c.fp}`)).map((c) => {
  const r = rows.get(`${c.set}/${c.id}/${c.fp}`);
  const s = score(c, { answer: r.answer, context: r.context, sources: r.sources?.excerpts || [], tools: r.sources?.tools || [] }, products);
  return { c, r, s };
});
const n = scored.length, H = scored.filter((x) => x.s.flags.length).length, W = scored.filter((x) => x.s.wrongProduct).length;
const I = scored.filter((x) => x.s.invented).length, C = scored.filter((x) => x.s.correct).length;
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + '%' : '–');
const wilson = (k: number, m: number) => { // 95% range for the rate on questions like these
  if (!m) return '–'; const z = 1.96, p = k / m, d = 1 + z * z / m, c0 = (p + z * z / (2 * m)) / d, h = (z * Math.sqrt(p * (1 - p) / m + z * z / (4 * m * m))) / d;
  return `${(100 * Math.max(0, c0 - h)).toFixed(1)}–${(100 * Math.min(1, c0 + h)).toFixed(1)}%`;
};
const bySet = SETS.map((set) => { const xs = scored.filter((x) => x.c.set === set); const t = cases.filter((c) => c.set === set).length;
  return { set, total: t, scored: xs.length, hallucinated: xs.filter((x) => x.s.flags.length).length, correct: xs.filter((x) => x.s.correct).length }; });
const summary = { bySet, stopped, failures: scored.filter((x) => x.s.flags.length || !x.s.correct).map((x) => ({ id: `${x.c.set}/${x.c.id}`, flags: x.s.flags, missing: x.s.missing })) };
await q(`update eval_runs set finished_at = now(), total = $2, scored = $3, model_calls = $4, hallucinated = $5, wrong_product = $6, correct = $7, summary = $8 where id = $1`,
  [run, cases.length, n, calls, H, W, C, summary]);

// ---- 4. report ----
const lines = [
  `# Tara answer test — ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '',
  `Scored **${n} of ${cases.length}** test questions (${cases.length - n} waiting for model quota). Model calls this run: ${calls}${stopped ? ` (stopped: ${stopped})` : ''}.`, '',
  '| Measure | Count | Rate (exact, scored questions) | 95% range |', '|---|---|---|---|',
  `| **Hallucinated** (any unsupported claim) | ${H} | **${pct(H, n)}** | ${wilson(H, n)} |`,
  `| · invented figure / link | ${I} | ${pct(I, n)} | ${wilson(I, n)} |`,
  `| · figure for the wrong product | ${W} | ${pct(W, n)} | ${wilson(W, n)} |`,
  `| **Correct** | ${C} | **${pct(C, n)}** | ${wilson(C, n)} |`, '',
  '| Set | Questions | Scored | Hallucinated | Correct |', '|---|---|---|---|---|',
  ...bySet.map((b) => `| ${b.set} | ${b.total} | ${b.scored} | ${pct(b.hallucinated, b.scored)} | ${pct(b.correct, b.scored)} |`), '',
  '## Questions to look at', '',
  ...scored.filter((x) => x.s.flags.length || !x.s.correct).map((x) => `- **${x.c.set}/${x.c.id}** ${[...x.s.flags, ...x.s.missing.map((m: string) => 'missing ' + m)].join(' · ')}\n  - Q: ${x.c.q}\n  - A: ${x.r.answer.replace(/\s+/g, ' ').slice(0, 300)}`),
];
mkdirSync(join(ROOT, 'eval', 'reports'), { recursive: true });
writeFileSync(join(ROOT, 'eval', 'reports', 'hallucination-latest.md'), lines.join('\n') + '\n');
console.log('\n' + lines.slice(2, 16).join('\n') + `\n\nReport: eval/reports/hallucination-latest.md`);
await pool.end();
process.exit(0);
