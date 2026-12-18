// Shared by the answer tests: the fingerprint of everything that decides a test question's answer, and asking Tara
// through the real pipeline (search -> tools -> model) with debug output. Used by hallucination.ts and rag/rag-eval.ts,
// so both reuse the same saved answers (table eval_results) and no question is paid for twice.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT } from '../src/config.ts';
import { q } from '../src/db/pool.ts';
import { search } from '../src/retrieval/hybrid.ts';
import { toolSpecs, toolGuide } from '../src/agent/tools.ts';
import { buildSystem, REMINDER, NO_EXCERPTS } from '../src/agent/prompt.ts';
import { splitAsks, searchAsks } from '../src/agent/asks.ts';
import { detectRomanLang } from '../src/agent/lang.ts';
import { answerTurn } from '../src/agent/agent.ts';
import type { Case } from './score.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
let GLOBAL = '';
export async function initFingerprints() {
  const CODE = sha(['src/agent/agent.ts', 'src/agent/tools.ts', 'src/agent/rate-facts.ts', 'src/agent/loan-facts.ts', 'src/safety/verify.ts', 'src/config.ts', 'src/agent/asks.ts', 'src/agent/lang.ts', 'src/llm/gateway.ts', 'src/safety/pii.ts', 'src/safety/guard.ts']
  .map((f) => readFileSync(join(ROOT, f), 'utf8')).join('\n'));
  const RATES = (await q(`select md5(coalesce(string_agg(hash, ',' order by id), '')) h from rate_tables`)).rows[0].h;
  GLOBAL = sha(JSON.stringify([CODE, RATES, config.LLM_MODEL, config.fallbacks, config.LLM_REWRITE_MODEL, toolGuide(), toolSpecs(), REMINDER, NO_EXCERPTS]));
}

export async function fingerprint(c: Case) {
  const latest = c.q, nonLatin = /[^\x00-\x7F]/.test(latest), roman = detectRomanLang(latest);
  const asks = nonLatin ? [] : splitAsks(latest);
  const hits = asks.length > 1 ? await searchAsks(asks, search) : await search(latest, 5);
  const system = buildSystem(latest, { nonEnglish: nonLatin || !!roman, multi: asks.length > 1 });
  return sha(JSON.stringify([GLOBAL, c.history || [], latest, system, hits.map((h) => [h.url, h.text.slice(0, 1000)])]));
}

export async function ask(c: Case) {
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

