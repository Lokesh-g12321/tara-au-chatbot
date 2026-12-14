// Search test for Indian-language questions and follow-ups (no answer-model calls).
// Compares three ways of searching: keyword on the raw question, hybrid on the raw question (no rewrite call),
// and hybrid on the English rewrite + original (what the agent does). Rewrites come from the cache shared with v1
// (data/eval/rewrites.json), so this test is free to re-run.
//   node eval/lang-eval.ts [--misses]
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { search, loadIndex } from '../src/retrieval/hybrid.ts';
import { pool } from '../src/db/pool.ts';

const require = createRequire(import.meta.url);
const ROMAN = /\b(entha|vastundi|evvalavu|vatti|eshtu|ethra|kitna|kitne|kya|hai|milta|mahine|ki|ku|maasam|ekkuva|vaddi|bhai)\b/i;
const plain = (s: string) => s.replace(/(\d),(?=\d)/g, '$1');
const cache: Record<string, string> = JSON.parse(readFileSync(join(ROOT, '..', 'data', 'eval', 'rewrites.json'), 'utf8'));
const cases = [...require(join(ROOT, 'eval/cases/eval-cases.cjs')), ...require(join(ROOT, 'eval/cases/eval-cases-250.cjs'))]
  .filter((c: any) => c.kind === 'fact' && c.expect && (/[^\x00-\x7F]/.test(c.q) || ROMAN.test(c.q) || c.history?.length));

await loadIndex();
const modes = {
  'keyword, no rewrite': (c: any, turns: string[]) => search(turns.join(' '), 5, { semantic: false }),
  'hybrid, no rewrite': (c: any, turns: string[]) => search(turns.join(' '), 5),
  'hybrid + rewrite (agent)': (c: any, turns: string[]) => search(`${cache[turns.join(' || ')] || ''} ${c.q}`, 5),
};
const result: Record<string, number> = {}; const misses: string[] = [];
for (const [name, fn] of Object.entries(modes)) {
  let ok = 0;
  for (const c of cases) {
    const turns = [...(c.history || []).filter((m: any) => m.role === 'user').map((m: any) => m.content), c.q];
    const all = plain((await fn(c, turns)).map((h) => h.text.slice(0, 1000)).join('\n'));
    if (c.expect.every((p: string) => new RegExp(p, 'i').test(all))) ok++; else misses.push(`${name}: ${c.id} ${c.q}`);
  }
  result[name] = ok;
}
console.log(`Indian-language + follow-up questions: ${cases.length}`);
for (const [k, v] of Object.entries(result)) console.log(`  ${k.padEnd(26)} ${v}/${cases.length} (${Math.round((100 * v) / cases.length)}%)`);
if (process.argv.includes('--misses')) console.log(misses.join('\n'));
await pool.end();
