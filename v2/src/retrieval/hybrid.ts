// Hybrid retrieval: keyword (BM25 + AU rules) and semantic (multilingual embeddings in pgvector), fused with
// Reciprocal Rank Fusion. Keyword search is exact on product names, figures and codes; semantic search catches
// paraphrases and questions in Indian languages. Pinned official pages from the keyword engine always stay on top.
import { q, vec } from '../db/pool.ts';
import { embed } from './embed.ts';
import { buildIndex, search as lexical, lexicalStats } from './lexical.ts';
import { log } from '../obs/log.ts';
import { detectRomanLang } from '../agent/lang.ts';

export type Hit = { url: string; title: string; text: string; score: number; source?: string; via: string };

let ready: Promise<void> | null = null;
let version = 0; // bumps when the knowledge base is reloaded (used to invalidate the answer cache)

export function loadIndex(): Promise<void> {
  ready = (async () => {
    const rows = (await q(`select c.id, c.url, c.title, c.text, c.meta->>'source' as source
      from chunks c join documents d on d.id = c.doc_id where d.active order by c.id`)).rows;
    const s = buildIndex(rows);
    version++;
    log.info({ ...s, version }, 'keyword index built');
  })();
  return ready;
}
export const indexVersion = () => version;
export const stats = () => lexicalStats();

export async function semantic(query: string, k = 20): Promise<Hit[]> {
  const [v] = await embed([query], 'query');
  const rows = (await q(`select c.url, c.title, c.text, c.meta->>'source' as source, 1 - (c.embedding <=> $1) as sim
    from chunks c join documents d on d.id = c.doc_id
    where d.active and c.embedding is not null order by c.embedding <=> $1 limit $2`, [vec(v), k])).rows;
  return rows.map((r) => ({ url: r.url, title: r.title, text: r.text, source: r.source, score: Number(r.sim), via: 'semantic' }));
}

const RRF_K = 60;
// Fusion is chosen per question, from measurements on the test sets (eval/search-eval.ts, eval/lang-eval.ts):
// - English: keyword ranking leads (exact product names / figures matter most); semantic adds the best page keyword
//   search missed (209/210, same as keyword alone, plus paraphrase coverage).
// - Indian languages (native script or romanized): rank fusion with semantic weighted equally (94% vs 70% for keyword
//   alone without any rewrite call, 100% with the rewrite) - and it keeps working if the rewrite model is unavailable.
const W_LEX = 1.0;
const SOURCE_WEIGHT: Record<string, number> = { product: 1, rates: 1, support: 0.95, blog: 0.8 };
const isNonEnglish = (s: string) => /[^\x00-\x7F]/.test(s) || !!detectRomanLang(s);
type Strategy = { kind: 'fill'; slots: number } | { kind: 'rrf'; wSem: number };
const strategyFor = (query: string): Strategy =>
  process.env.HYBRID === 'rrf' || (!process.env.HYBRID && isNonEnglish(query)) ? { kind: 'rrf', wSem: Number(process.env.W_SEM ?? 1.0) } : { kind: 'fill', slots: Number(process.env.FILL_SLOTS ?? 1) };

export async function search(query: string, k = 5, opts: { semantic?: boolean } = {}): Promise<Hit[]> {
  if (!ready) loadIndex();
  await ready;
  const lex: any[] = lexical(query, Math.max(20, k));
  // Pinned / overview / official-rate-page results (score >= 97) are decisions, not rankings: keep them first, in order.
  const fixed: Hit[] = lex.filter((h) => h.score >= 97).map((h) => ({ ...h, via: 'pinned' }));
  if (opts.semantic === false) return [...fixed, ...lex.filter((h) => h.score < 97).map((h) => ({ ...h, via: 'keyword' }))].slice(0, Math.max(k, fixed.length));
  let sem: Hit[] = [];
  try { sem = await semantic(query, 20); } catch (e) { log.warn({ err: (e as Error).message }, 'semantic search unavailable, keyword only'); }
  const strat = strategyFor(query), W_SEM = strat.kind === 'rrf' ? strat.wSem : 0.15;
  const key = (h: { url: string; text: string }) => h.url + '|' + h.text.slice(0, 80);
  const fused = new Map<string, Hit & { f: number }>();
  lex.filter((h) => h.score < 97).forEach((h, i) => {
    fused.set(key(h), { ...h, via: 'keyword', f: W_LEX / (RRF_K + i + 1) });
  });
  sem.forEach((h, i) => {
    const kk = key(h), add = (W_SEM / (RRF_K + i + 1)) * (SOURCE_WEIGHT[h.source || 'product'] ?? 1);
    const cur = fused.get(kk);
    if (cur) { cur.f += add; cur.via = 'both'; } else fused.set(kk, { ...h, f: add });
  });
  const seen = new Set(fixed.map(key));
  let rest = [...fused.values()].filter((h) => !seen.has(key(h))).sort((a, b) => b.f - a.f);
  if (strat.kind === 'fill') {
    const want = Math.max(k, fixed.length) - fixed.length;
    const lexRest = lex.filter((h) => h.score < 97 && !seen.has(key(h))).map((h) => ({ ...h, via: 'keyword', f: h.score }));
    const lexKeys = new Set(lexRest.slice(0, want).map(key));
    const semNew = sem.filter((h) => !lexKeys.has(key(h)) && !seen.has(key(h)) && (SOURCE_WEIGHT[h.source || 'product'] ?? 1) >= 0.95).slice(0, strat.slots).map((h) => ({ ...h, f: 0 }));
    rest = [...lexRest.slice(0, Math.max(0, want - semNew.length)), ...semNew, ...lexRest.slice(want - semNew.length)];
  }
  // at most 2 sections from one page, so 5 excerpts cover more than one source
  const perUrl = new Map<string, number>();
  for (const h of fixed) perUrl.set(h.url, (perUrl.get(h.url) || 0) + 1);
  const out: Hit[] = [...fixed];
  for (const h of rest) {
    if (out.length >= Math.max(k, fixed.length)) break;
    if ((perUrl.get(h.url) || 0) >= 2) continue;
    perUrl.set(h.url, (perUrl.get(h.url) || 0) + 1);
    out.push({ url: h.url, title: h.title, text: h.text, score: +h.f.toFixed(4), source: h.source, via: h.via });
  }
  return out;
}
