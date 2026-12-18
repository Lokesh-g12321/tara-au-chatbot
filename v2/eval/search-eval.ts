// Free retrieval test (no model calls): do the excerpts Tara reads contain the known answer?
//   node eval/search-eval.ts [--mode=hybrid|keyword] [--misses] [--set=100,250,multi,heldout]
// Uses the same question splitting as the live agent. Writes eval/reports/search-<mode>.md.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/config.ts';
import { search, loadIndex } from '../src/retrieval/hybrid.ts';
import { splitAsks, searchAsks } from '../src/agent/asks.ts';
import { pool } from '../src/db/pool.ts';

const require = createRequire(import.meta.url);
const arg = (n: string, d = '') => (process.argv.find((a) => a.startsWith(`--${n}=`)) || '').slice(n.length + 3) || d;
const mode = arg('mode', 'hybrid'), setNames = arg('set', '100,250').split(',');
const SETS: Record<string, string> = { '100': 'eval-cases', '250': 'eval-cases-250', multi: 'eval-cases-multi' };
const plain = (s: string) => s.replace(/(\d),(?=\d)/g, '$1');
const ROMAN = /\b(entha|vastundi|evvalavu|vatti|eshtu|ethra|kitna|kitne|kya|hai|milta|mahine|ki|ku|maasam|ekkuva|vaddi|bhai)\b/i;

await loadIndex();
const find = (qq: string, k: number) => search(qq, k, { semantic: mode !== 'keyword' });
const rows: any[] = [];
let skipped = 0;
for (const name of setNames) {
  let cases: any[] = [];
  if (name === 'heldout') cases = [...require(join(ROOT, 'eval', 'cases', 'heldout-search.cjs')), ...require(join(ROOT, 'eval', 'cases', 'heldout-search-2.cjs'))].map(([qq, e]: [string, string], i: number) => ({ kind: 'fact', cat: 'heldout', id: 'h' + (i + 1), q: qq, expect: [e] }));
  else cases = require(join(ROOT, 'eval', 'cases', SETS[name] + '.cjs'));
  for (const c of cases) {
    if (c.kind !== 'fact' || !c.expect) continue;
    if (/[^\x00-\x7F]/.test(c.q) || ROMAN.test(c.q)) { skipped++; continue; } // these go through the model rewrite (eval/lang-eval.ts)
    const query = [...(c.history || []).filter((m: any) => m.role === 'user').map((m: any) => m.content), c.q].join(' ');
    const asks = splitAsks(query);
    const hits = asks.length > 1 ? await searchAsks(asks, find) : await find(query, 5);
    const expect = (c.searchExpect || c.expect).filter((p: string) => !/```|\\\|/.test(p) && !/could|find/.test(p)); // format / abstention checks need the model
    const texts = hits.map((h) => plain(h.text.slice(0, 1000)));
    const all = texts.join('\n');
    const missing = expect.filter((p: string) => !new RegExp(p, 'i').test(all));
    const rank = texts.findIndex((t) => expect.every((p: string) => new RegExp(p, 'i').test(t))) + 1;
    const avoid = (c.avoid || []).filter((p: string) => new RegExp(p, 'im').test(all));
    rows.push({ set: name, cat: c.cat, id: c.id, q: c.q, found: !missing.length, top1: rank === 1, missing, avoid, pages: hits.map((h) => `${h.url.replace('https://www.au.bank.in', '')} (${h.via})`) });
  }
}
const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) + '%' : '-');
const line = (name: string, rs: any[]) => {
  const f = rs.filter((r) => r.found).length, t = rs.filter((r) => r.top1).length, a = rs.filter((r) => r.avoid.length).length;
  return `| ${name} | ${rs.length} | ${f} (${pct(f, rs.length)}) | ${t} (${pct(t, rs.length)}) | ${a} |`;
};
const cats = [...new Set(rows.map((r) => r.cat))];
const table = ['| Topic | Questions | Answer found | In top excerpt | Confusing excerpt |', '|---|---|---|---|---|', ...cats.map((c) => line(c, rows.filter((r) => r.cat === c))), line('**All**', rows)].join('\n');
const misses = rows.filter((r) => !r.found).map((r) => `- **${r.id}**: ${r.q}\n  - missing: ${r.missing.join(', ')}\n  - returned: ${r.pages.join(' · ')}`).join('\n');
const found = rows.filter((r) => r.found).length;
mkdirSync(join(ROOT, 'eval', 'reports'), { recursive: true });
writeFileSync(join(ROOT, 'eval', 'reports', `search-${mode}.md`), `# Search test (${mode})\n\n**${pct(found, rows.length)}** (${found}/${rows.length}) · ${skipped} Indian-language questions skipped\n\n${table}\n\n## Missed\n\n${misses || 'None.'}\n`);
console.log(`Search accuracy (${mode}): ${pct(found, rows.length)} (${found}/${rows.length}) · skipped ${skipped}\n\n${table}`);
if (process.argv.includes('--misses')) console.log('\n' + misses);
await pool.end();
