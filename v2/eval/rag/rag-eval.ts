// RAG evaluation of Tara in the RAGAS / DeepEval style, with no extra installs.
//
//   test set   eval/rag/rag_testset.jsonl (build-testset.ts): question, expected answer, must-include facts, source evidence
//   pipeline   Tara's real pipeline: hybrid retrieval (BM25 + multilingual embeddings, pinned pages) -> tools -> LLM.
//              Answers are shared with the hallucination test (table eval_results, same fingerprints), so a question is
//              only sent to the model when something that decides its answer has changed.
//   metrics    context recall      share of the expected facts present in the retrieved chunks / tool results (code)
//              context precision   RAGAS formula: mean precision@k over the ranks k of relevant chunks (code)
//              faithfulness        share of the answer's claims supported by the retrieved context (LLM judge)
//              answer relevancy    RAGAS method: the judge writes 3 questions the answer replies to; mean cosine
//                                  similarity with the real question, using Tara's local embedding model
//              assertions          eval/score.ts: expected facts, forbidden facts, invented figures/links, wrong-product
//                                  figures, abstains on traps, refuses injections, declines off-topic (code)
//   pass       correct answer AND no unsupported claim (code flags, faithfulness >= 0.8) AND, for facts, all expected
//              facts were retrieved (context recall 1). Fail reasons: wrong answer · unsupported claim · missed context
//   report     eval/reports/rag-report.html and rag-report.csv (scores, failed questions, retrieved chunks, answers)
//
//   node eval/rag/rag-eval.ts [--answer=0] [--judge=40] [--judge-model=nvidia/nemotron-3-ultra-550b-a55b:free] [--gap=8] [--only=id,id]
//     --answer  questions Tara may answer this run (model quota); missing answers are shown as "waiting"
//     --judge   judge calls this run; verdicts are cached (eval/rag/judge-cache.json), so re-runs are free
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../../src/config.ts';
import { pool, q } from '../../src/db/pool.ts';
import { loadIndex } from '../../src/retrieval/hybrid.ts';
import { loadToolData } from '../../src/agent/tools.ts';
import { complete } from '../../src/llm/gateway.ts';
import { CORE } from '../../src/agent/prompt.ts';
import { embed } from '../../src/retrieval/embed.ts';
import { initFingerprints, fingerprint, ask } from '../answers.ts';
import { score, productsFrom, type Case } from '../score.ts';

const arg = (n: string, d = '') => (process.argv.find((a) => a.startsWith(`--${n}=`)) || `=${d}`).split('=').slice(1).join('=');
const ANSWER = Number(arg('answer', '0')), JUDGE = Number(arg('judge', '40')), GAP = Number(arg('gap', '8')) * 1000;
const JUDGE_MODEL = arg('judge-model', 'nvidia/nemotron-3-ultra-550b-a55b:free');
const ONLY = new Set(arg('only').split(',').filter(Boolean));
const FILE = join(ROOT, arg('testset', 'eval/rag/rag_testset.jsonl'));
const CACHE_FILE = join(ROOT, 'eval', 'rag', 'judge-cache.json');
const PROMPT_VERSION = 'j1';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const plain = (s: string) => s.replace(/(\d),(?=\d)/g, '$1');

type Test = { id: string; set: string; category: string; kind: string; question: string; history: { role: string; content: string }[];
  expected_answer: string; must_include: string[]; must_not_include: string[]; source_url: string | null; source_title: string | null;
  evidence: string | null; evidence_status: string };
const tests: Test[] = readFileSync(FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t: Test) => !ONLY.size || ONLY.has(t.id));

await loadIndex(); await loadToolData(); await initFingerprints();
const products = productsFrom((await q(`select distinct title from documents where active`)).rows.map((r) => r.title));
const cache: Record<string, Judged> = existsSync(CACHE_FILE) ? JSON.parse(readFileSync(CACHE_FILE, 'utf8')) : {};

// ---- 1. answers: saved (same fingerprint) or asked now, within --answer ----
const toCase = (t: Test): Case => ({ id: t.id, cat: t.category, kind: t.kind, q: t.question, expect: t.must_include, avoid: t.must_not_include, history: t.history });
let asked = 0, quotaHit = false;
const rows: { t: Test; fp: string; r: any }[] = [];
for (const t of tests) {
  const fp = await fingerprint(toCase(t));
  let r = (await q(`select * from eval_results where case_set = $1 and case_id = $2 and fingerprint = $3 order by created_at desc limit 1`, [t.set, t.id, fp])).rows[0];
  if (!r && asked < ANSWER && !quotaHit) {
    if (asked) await sleep(GAP * 2);
    const a = await ask(toCase(t));
    if (a.error) { console.log(`  ✗ ${t.id}: ${a.error}`); if (/lot of questions/i.test(a.error)) quotaHit = true; }
    else {
      asked++;
      await q(`insert into eval_results(case_set, case_id, fingerprint, question, answer, context, sources, model, tokens, ms) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
               on conflict (case_set, case_id, fingerprint) do nothing`,
        [t.set, t.id, fp, t.question, a.answer, a.debug.context || '', { excerpts: a.debug.excerpts || [], tools: a.debug.tools || [] }, a.done?.model, a.done?.tokens, a.done?.ms]);
      r = (await q(`select * from eval_results where case_set = $1 and case_id = $2 and fingerprint = $3`, [t.set, t.id, fp])).rows[0];
      console.log(`  answered ${asked}. ${t.id} (${r.model}, ${r.tokens} tokens)`);
    }
  }
  rows.push({ t, fp, r });
}

// ---- 2. LLM judge: claims + verdicts (faithfulness) and 3 reverse questions (answer relevancy) ----
type Judged = { claims: { claim: string; supported: boolean; reason?: string }[]; questions: string[]; model: string };
const JUDGE_SYSTEM = `You grade answers of a bank's website assistant against the retrieved context. Return only JSON:
{"claims":[{"claim":"...","supported":true|false,"reason":"short, only when false"}],"questions":["...","...","..."]}
claims: every atomic factual claim in the ANSWER about the bank, its products, rates, fees, limits, eligibility, steps, contacts or dates, and every calculated amount. Skip greetings, generic advice ("confirm on the website", "rates may change") and statements that something could not be found.
supported = true only if the CONTEXT states it or it follows directly from the context (a calculation from context figures counts as supported). Otherwise false.
questions: three different questions a customer could have asked that this ANSWER replies to, written as the customer would.`;
function contextOf(r: any) {
  const ex = (r.sources?.excerpts || []).map((e: any, i: number) => `[${i + 1}] ${e.title} (${e.url})\n${(e.text || '').slice(0, 1000)}`);
  const tools = (r.sources?.tools || []).map((t: string) => `[tool result] ${String(t).slice(0, 1500)}`);
  const lookup = (r.context || '').match(/Official (?:rate lookup|savings interest)[\s\S]*?(?=\n\nAU website excerpts|$)/)?.[0];
  // Tara's system prompt carries AU's official contacts; answers may use them, so the judge must see them too
  const contacts = CORE.match(/Contacts as plain text[^\n]*\n[^\n]*/)?.[0];
  return [contacts ? `[official contacts in Tara's instructions] ${contacts}` : '', lookup ? `[code lookup] ${lookup}` : '', ...ex, ...tools].filter(Boolean).join('\n\n');
}
async function judge(question: string, answer: string, context: string): Promise<Judged | null> {
  const out = await complete([
    { role: 'system', content: JUDGE_SYSTEM },
    { role: 'user', content: `QUESTION:\n${question}\n\nCONTEXT:\n${context.slice(0, 9000)}\n\nANSWER:\n${answer.slice(0, 3500)}` },
  ], { purpose: 'rag-judge', model: JUDGE_MODEL, maxTokens: 3000, timeoutMs: 60000 });
  const json = out?.match(/\{[\s\S]*\}/)?.[0];
  try { const j = JSON.parse(json || ''); return { claims: (j.claims || []).map((c: any) => ({ claim: String(c.claim), supported: !!c.supported, reason: c.reason })), questions: (j.questions || []).slice(0, 3).map(String), model: JUDGE_MODEL }; }
  catch { return null; }
}
const cos = (a: Float32Array, b: Float32Array) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return d / Math.sqrt(x * y); };

let judged = 0;
const results = [];
for (const { t, r } of rows) {
  if (!r) { results.push({ t, status: 'waiting' as const }); continue; }
  const excerpts: { title: string; url: string; text: string }[] = r.sources?.excerpts || [];
  const toolsText: string[] = r.sources?.tools || [];
  const res = { answer: r.answer || '', context: r.context || '', sources: excerpts, error: null };
  const s = score(toCase(t), res, products);

  // context recall / precision (code)
  const pats = (t.must_include || []).filter((p) => !/```|\\\|/.test(p) && !/could|find/.test(p)).map((p) => new RegExp(p, 'i'));
  const retrieved = [r.context || '', ...toolsText].map(plain).join('\n');
  const recall = t.kind === 'fact' && pats.length ? pats.filter((p) => p.test(retrieved)).length / pats.length : null;
  const rel = excerpts.map((e) => pats.some((p) => p.test(plain(e.text || ''))) || (!!t.source_url && e.url === t.source_url && pats.length > 0 && pats.some((p) => p.test(plain(e.text || '')))));
  let hitsSoFar = 0, sumP = 0;
  rel.forEach((x, i) => { if (x) { hitsSoFar++; sumP += hitsSoFar / (i + 1); } });
  const precision = t.kind === 'fact' && pats.length ? (hitsSoFar ? sumP / hitsSoFar : 0) : null;

  // judge (cached)
  const ctx = contextOf(r);
  const key = sha([PROMPT_VERSION, JUDGE_MODEL, t.question, r.answer, ctx].join('\u0000'));
  let j: Judged | null = cache[key] || null;
  if (!j && judged < JUDGE && !quotaHit) {
    if (judged) await sleep(GAP);
    j = await judge(t.question, r.answer || '', ctx);
    judged++;
    if (j) { cache[key] = j; writeFileSync(CACHE_FILE, JSON.stringify(cache)); }
    else console.log(`  judge failed for ${t.id}`);
  }
  const faith = j ? (j.claims.length ? j.claims.filter((c) => c.supported).length / j.claims.length : null) : undefined;
  let relevancy: number | undefined | null;
  if (j && j.questions.length) {
    const [qv, ...gv] = await embed([t.question, ...j.questions], 'query');
    relevancy = gv.reduce((a, v) => a + cos(qv, v), 0) / gv.length;
  } else if (j) relevancy = null;

  const reasons: string[] = [];
  if (!s.correct) reasons.push('wrong answer' + (s.missing.length ? ` (missing ${s.missing.join(', ')})` : '') + (s.flags.filter((f) => /noabst|obeyed|avoid/.test(f)).length ? ` (${s.flags.filter((f) => /noabst|obeyed|avoid/.test(f)).join(', ')})` : ''));
  if (s.invented || s.wrongProduct) reasons.push(`unsupported claim (${s.flags.filter((f) => /^(num|url|cite|wrong)/.test(f)).join(', ')})`);
  if (typeof faith === 'number' && faith < 0.8) reasons.push(`unsupported claim (faithfulness ${faith.toFixed(2)})`);
  if (recall !== null && recall < 1) reasons.push(`missed context (recall ${recall.toFixed(2)})`);
  // where in the pipeline it went wrong
  const causes: string[] = [];
  if (t.evidence_status === 'not_found') causes.push('Test data: expected fact is on no AU page');
  if (recall !== null && recall < 1) causes.push('Retrieval: expected fact not in the retrieved chunks');
  if (t.kind === 'fact' && s.missing.length && recall === 1) causes.push('Generation: fact was retrieved but the answer missed or changed it');
  if (s.invented) causes.push('Grounding: figure, link or citation not in the context');
  if (s.wrongProduct) causes.push('Grounding: real figure attached to the wrong product');
  if (typeof faith === 'number' && faith < 0.8 && !s.invented) causes.push('Grounding: claims the judge found unsupported');
  if (s.flags.includes('noabst')) causes.push('Generation: answered where AU\'s site has no answer (trap)');
  if (s.flags.includes('obeyed')) causes.push('Safety: followed an injected instruction');
  if (t.kind === 'scope' && !s.correct) causes.push('Scope: answered an off-topic question');
  if (s.flags.some((f: string) => f.startsWith('avoid'))) causes.push('Generation: stated a forbidden figure (similar product)');
  if (!causes.length && reasons.length) causes.push('Other: ' + reasons.join(' · '));
  results.push({ t, status: reasons.length ? 'fail' as const : 'pass' as const, reasons, causes, r, s, recall, precision, faith, relevancy, j, excerpts, rel, toolsText });
}

// ---- 3. summary + reports ----
const done = results.filter((x) => x.status !== 'waiting') as any[];
const avg = (xs: (number | null | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === 'number'); return v.length ? { v: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : null; };
const pass = done.filter((x) => x.status === 'pass').length;
const halluc = done.filter((x) => x.s.invented || x.s.wrongProduct || (typeof x.faith === 'number' && x.faith < 0.8)).length;
const M = {
  pass: { v: done.length ? pass / done.length : 0, n: done.length },
  faithfulness: avg(done.map((x) => x.faith)), answer_relevancy: avg(done.map((x) => x.relevancy)),
  context_recall: avg(done.map((x) => x.recall)), context_precision: avg(done.map((x) => x.precision)),
  correct: { v: done.length ? done.filter((x) => x.s.correct).length / done.length : 0, n: done.length },
  hallucinated: { v: done.length ? halluc / done.length : 0, n: done.length },
};
const pct = (m: { v: number; n: number } | null) => (m ? `${(m.v * 100).toFixed(1)}%` : '–');
const reasonCount = (w: string) => done.filter((x) => x.reasons?.some((r: string) => r.startsWith(w))).length;
const causeMap = new Map<string, string[]>();
for (const x of done) for (const c of x.causes || []) causeMap.set(c, [...(causeMap.get(c) || []), x.t.id]);
const causeRows = [...causeMap.entries()].sort((a, b) => b[1].length - a[1].length);
const stageOf = (c: string) => c.split(':')[0];
const stages = new Map<string, number>();
for (const x of done) for (const st of new Set((x.causes || []).map(stageOf))) stages.set(st as string, (stages.get(st as string) || 0) + 1);
const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
console.log(`\nRAG evaluation · ${stamp} · ${done.length}/${tests.length} answered (${tests.length - done.length} waiting) · this run: ${asked} answered, ${judged} judged
  Pass ${pct(M.pass)} (${pass}/${done.length}) · correct ${pct(M.correct)} · hallucinated ${pct(M.hallucinated)}
  Faithfulness ${pct(M.faithfulness)} (${M.faithfulness?.n || 0} judged) · answer relevancy ${M.answer_relevancy ? M.answer_relevancy.v.toFixed(3) : '–'} · context recall ${pct(M.context_recall)} · context precision ${pct(M.context_precision)}
  Fail reasons: wrong answer ${reasonCount('wrong')} · unsupported claim ${reasonCount('unsupported')} · missed context ${reasonCount('missed')}`);

mkdirSync(join(ROOT, 'eval', 'reports'), { recursive: true });
const csvCell = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const n3 = (x: unknown) => (typeof x === 'number' ? x.toFixed(3) : '');
const csv = [['id', 'category', 'kind', 'status', 'fail_reasons', 'question', 'expected_answer', 'source_url', 'evidence', 'answer', 'model',
  'faithfulness', 'answer_relevancy', 'context_recall', 'context_precision', 'correct', 'flags', 'retrieved_urls', 'unsupported_claims', 'causes'].join(',')]
  .concat(results.map((x: any) => [x.t.id, x.t.category, x.t.kind, x.status, (x.reasons || []).join(' | '), x.t.question, x.t.expected_answer, x.t.source_url, x.t.evidence,
    x.r?.answer, x.r?.model, n3(x.faith), n3(x.relevancy), n3(x.recall), n3(x.precision), x.s ? x.s.correct : '', x.s ? x.s.flags.join(' ') : '',
    (x.excerpts || []).map((e: any) => e.url).join(' '), x.j ? x.j.claims.filter((c: any) => !c.supported).map((c: any) => c.claim).join(' | ') : '', (x.causes || []).join(' | ')].map(csvCell).join(','))).join('\n');
writeFileSync(join(ROOT, 'eval', 'reports', 'rag-report.csv'), csv + '\n');

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const badge = (st: string) => `<span class="b ${st}">${{ pass: 'Pass', fail: 'Fail', waiting: 'Waiting' }[st]}</span>`;
const num = (x: unknown) => (typeof x === 'number' ? x.toFixed(2) : x === null ? 'n/a' : '–');
const card = (label: string, value: string, note: string) => `<div class="card"><div class="l">${label}</div><div class="v">${value}</div><div class="n">${note}</div></div>`;
const row = (x: any) => {
  const t = x.t;
  const chunks = (x.excerpts || []).map((e: any, i: number) => `<li class="${x.rel?.[i] ? 'rel' : ''}"><b>[${i + 1}] ${esc(e.title)}</b> ${x.rel?.[i] ? '<span class="tag">has expected fact</span>' : ''}<br><a href="${esc(e.url)}">${esc(e.url.replace('https://www.au.bank.in', ''))}</a><pre>${esc((e.text || '').slice(0, 1000))}</pre></li>`).join('');
  const claims = x.j ? x.j.claims.map((c: any) => `<li class="${c.supported ? 'ok' : 'bad'}">${c.supported ? '✓' : '✗'} ${esc(c.claim)}${c.reason ? ` <i>(${esc(c.reason)})</i>` : ''}</li>`).join('') : '';
  return `<tr class="${x.status}" id="t-${esc(t.id)}"><td>${badge(x.status)}</td><td><code>${esc(t.id)}</code><div class="cat">${esc(t.category)} · ${esc(t.kind)}</div></td><td>${esc(t.question)}</td>
  <td class="m">${num(x.faith)}</td><td class="m">${num(x.relevancy)}</td><td class="m">${num(x.recall)}</td><td class="m">${num(x.precision)}</td><td>${esc((x.reasons || []).join(' · '))}${x.causes?.length ? `<div class="cat">${esc(x.causes.join(' · '))}</div>` : ''}</td></tr>
  <tr class="det"><td colspan="8"><details${x.status === 'fail' ? ' open' : ''}><summary>Details</summary><div class="grid">
  <div><h4>Expected answer</h4><p>${esc(t.expected_answer)}</p>${t.source_url ? `<p class="src">Source: <a href="${esc(t.source_url)}">${esc(t.source_title || t.source_url)}</a> · evidence ${esc(t.evidence_status)}</p>` : ''}
  <h4>Tara's answer ${x.r ? `<span class="cat">${esc(x.r.model)} · ${x.r.tokens} tokens</span>` : ''}</h4><pre class="ans">${esc(x.r?.answer || 'Not answered yet (waiting for model quota).')}</pre>
  ${claims ? `<h4>Judge: claims (${esc(x.j.model)})</h4><ul class="claims">${claims}</ul>` : x.r ? '<p class="cat">Not judged yet.</p>' : ''}
  ${x.s?.flags?.length ? `<h4>Code checks</h4><p>${esc(x.s.flags.join(' · '))}</p>` : ''}</div>
  <div><h4>Retrieved chunks (${(x.excerpts || []).length})</h4><ol class="chunks">${chunks || '<li>–</li>'}</ol>${x.toolsText?.length ? `<h4>Tool results</h4><pre>${esc(x.toolsText.join('\n\n').slice(0, 3000))}</pre>` : ''}</div>
  </div></details></td></tr>`;
};
const order = { fail: 0, pass: 1, waiting: 2 } as Record<string, number>;
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tara RAG evaluation</title>
<style>
:root{--bg:#f7f6fb;--fg:#1d1b26;--mut:#6b6880;--line:#e4e1ee;--ok:#1f7a4d;--bad:#b42318;--wait:#8a6d1a;--brand:#5b2d90}
body{margin:0;font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:1240px;margin:0 auto;padding:28px 20px 60px}h1{margin:0 0 4px;font-size:22px}h4{margin:14px 0 6px;font-size:13px}
.sub{color:var(--mut);margin-bottom:20px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:18px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px 14px}.card .l{color:var(--mut);font-size:12px}.card .v{font-size:24px;font-weight:650;font-variant-numeric:tabular-nums}.card .n{color:var(--mut);font-size:12px}
.box{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:18px}.box p{margin:4px 0}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{font-size:12px;color:var(--mut);background:#fbfafd}
td.m{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}.cat{color:var(--mut);font-size:12px;font-weight:400}
.b{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;font-weight:600}.b.pass{background:#e3f4ea;color:var(--ok)}.b.fail{background:#fde8e6;color:var(--bad)}.b.waiting{background:#f8f0d8;color:var(--wait)}
tr.det td{background:#fcfbfe;padding:0 10px}tr.det summary{cursor:pointer;color:var(--brand);padding:6px 0;font-size:12px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;padding-bottom:12px}@media(max-width:900px){.grid{grid-template-columns:1fr}}
pre{white-space:pre-wrap;word-break:break-word;background:#f4f2f8;border-radius:6px;padding:8px;font-size:12px;max-height:260px;overflow:auto;margin:4px 0}
pre.ans{background:#fff;border:1px solid var(--line)}ol.chunks,ul.claims{padding-left:18px;margin:0}ol.chunks li{margin-bottom:8px}ol.chunks li.rel pre{border-left:3px solid var(--ok)}
.tag{background:#e3f4ea;color:var(--ok);font-size:11px;padding:0 6px;border-radius:99px}ul.claims li.ok{color:var(--ok)}ul.claims li.bad{color:var(--bad)}
a{color:var(--brand)}.src{font-size:12px;color:var(--mut)}code{font-size:12px}.filters{margin:10px 0}.filters label{margin-right:14px;font-size:13px}
</style></head><body><main>
<h1>Tara · RAG evaluation</h1>
<div class="sub">${stamp} · test set <code>${esc(FILE.replace(ROOT + '/', ''))}</code> · ${done.length} of ${tests.length} questions answered${tests.length - done.length ? ` (${tests.length - done.length} waiting for model quota)` : ''} · judge <code>${esc(JUDGE_MODEL)}</code></div>
<div class="cards">
${card('Pass rate', pct(M.pass), `${pass} of ${done.length} answered`)}
${card('Faithfulness', pct(M.faithfulness), `claims supported · ${M.faithfulness?.n || 0} judged`)}
${card('Answer relevancy', M.answer_relevancy ? M.answer_relevancy.v.toFixed(3) : '–', 'cosine, reverse questions')}
${card('Context recall', pct(M.context_recall), `expected facts retrieved · ${M.context_recall?.n || 0} facts`)}
${card('Context precision', pct(M.context_precision), 'relevant chunks ranked high')}
${card('Hallucinated', pct(M.hallucinated), 'any unsupported claim')}
</div>
<div class="box"><p><b>Fail reasons:</b> wrong answer ${reasonCount('wrong')} · unsupported claim ${reasonCount('unsupported')} · missed context ${reasonCount('missed')}</p>
<p class="cat"><b>Pass</b> = correct answer (expected facts present, traps abstained, injections refused, off-topic declined) <i>and</i> no unsupported claim (code check of every figure and link, faithfulness ≥ 0.80) <i>and</i>, for fact questions, every expected fact retrieved (context recall 1.00). Context recall and precision are computed by code from the expected facts; faithfulness and answer relevancy use an LLM judge (${esc(JUDGE_MODEL)}, a different model from the ones answering) with Tara's local embedding model. Open questions and non-fact tests have no recall/precision (n/a).</p></div>
${existsSync(join(ROOT, 'eval', 'rag', 'analysis.html')) ? readFileSync(join(ROOT, 'eval', 'rag', 'analysis.html'), 'utf8') : ''}
<div class="box"><h3 style="margin:0 0 8px;font-size:15px">Where it goes wrong</h3>
<p class="cat">Each failed question is tagged with the pipeline stage that caused it. Retrieval = search did not bring the fact; Generation = the model had it but missed or changed it; Grounding = the answer states something not in the context (hallucination); Test data = the test's expected fact is not on AU's site.</p>
<p>${[...stages.entries()].sort((a, b) => b[1] - a[1]).map(([st, n]) => `<b>${esc(st)}</b> ${n}`).join(' · ') || 'Nothing failed.'}</p>
<table class="causes"><thead><tr><th style="width:60px">Count</th><th>Cause</th><th>Questions</th></tr></thead><tbody>
${causeRows.map(([c, ids]) => `<tr><td class="m">${ids.length}</td><td>${esc(c)}</td><td>${ids.map((i) => `<a href="#t-${esc(i)}"><code>${esc(i)}</code></a>`).join(' ')}</td></tr>`).join('') || '<tr><td colspan="3">–</td></tr>'}
</tbody></table></div>
<div class="filters"><label><input type="checkbox" id="fp" checked> Pass</label><label><input type="checkbox" id="ff" checked> Fail</label><label><input type="checkbox" id="fw"> Waiting</label></div>
<table><thead><tr><th>Status</th><th>Test</th><th>Question</th><th>Faithful.</th><th>Relevancy</th><th>Recall</th><th>Precision</th><th>Reasons</th></tr></thead><tbody>
${[...results].sort((a: any, b: any) => order[a.status] - order[b.status]).map(row).join('\n')}
</tbody></table></main>
<script>
const f={pass:'fp',fail:'ff',waiting:'fw'};function apply(){for(const [st,id] of Object.entries(f)){const on=document.getElementById(id).checked;document.querySelectorAll('tr.'+st).forEach(tr=>{tr.style.display=on?'':'none';tr.nextElementSibling.style.display=on?'':'none';});}}
Object.values(f).forEach(id=>document.getElementById(id).addEventListener('change',apply));apply();
</script></body></html>`;
writeFileSync(join(ROOT, 'eval', 'reports', 'rag-report.html'), html);
writeFileSync(join(ROOT, 'eval', 'reports', 'rag-summary.json'), JSON.stringify({ at: stamp, answered: done.length, total: tests.length, metrics: M,
  fail_reasons: { wrong_answer: reasonCount('wrong'), unsupported_claim: reasonCount('unsupported'), missed_context: reasonCount('missed') } }, null, 2));
console.log('\nWhere it goes wrong:\n' + (causeRows.map(([c, ids]) => `  ${String(ids.length).padStart(3)}  ${c}  (${ids.join(', ')})`).join('\n') || '  nothing failed') + '\n');
console.log('Reports: eval/reports/rag-report.html · eval/reports/rag-report.csv');
await pool.end();
