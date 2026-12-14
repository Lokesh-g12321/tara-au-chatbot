// Hallucination rate at zero model cost: re-checks answers that were already generated (saved eval runs, and real
// conversations stored in Postgres) against the exact AU excerpts each one was given. No LLM call.
//   node eval/free-hallucination.ts
import { readFileSync, readdirSync } from 'node:fs';
import { check } from '../src/safety/verify.ts';
import { pool, q } from '../src/db/pool.ts';

const DIR = new URL('../../data/eval/', import.meta.url).pathname;
const rows: { run: string; id: string; bad: string[] }[] = [];
for (const f of readdirSync(DIR).filter((f) => f.endsWith('.json') && f !== 'rewrites.json')) {
  let data: any; try { data = JSON.parse(readFileSync(DIR + f, 'utf8')); } catch { continue; }
  if (!Array.isArray(data)) continue;
  for (const r of data) {
    if (!r.answer || r.error || !r.context) continue;
    const v = check(r.answer, { context: r.context, userText: [...(r.history || []).map((h: any) => h.content), r.q].join('\n'), sourceUrls: (r.sources || []).map((s: any) => s.url) });
    rows.push({ run: f.replace('.json', ''), id: r.id, bad: [...v.figures, ...(v.urls || [])] });
  }
}
// Live traffic: every stored answer keeps the figures the server could not verify at answer time.
const live = (await q(`select coalesce(jsonb_array_length(meta->'unverified'), 0) n from messages where role = 'assistant'`)).rows;
await pool.end();

const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + '%' : '–');
const runs = [...new Set(rows.map((r) => r.run))];
console.log('| Run | Answers | With an unsupported figure | Rate |\n|---|---|---|---|');
for (const run of runs) { const rs = rows.filter((r) => r.run === run), b = rs.filter((r) => r.bad.length).length; console.log(`| ${run} | ${rs.length} | ${b} | ${pct(b, rs.length)} |`); }
const b = rows.filter((r) => r.bad.length).length;
console.log(`| **All saved runs** | ${rows.length} | ${b} | **${pct(b, rows.length)}** |`);
const lb = live.filter((r) => r.n > 0).length;
console.log(`| v2 live conversations | ${live.length} | ${lb} | ${pct(lb, live.length)} |`);
console.log('\nExamples:'); for (const r of rows.filter((r) => r.bad.length).slice(-8)) console.log(`  ${r.run}/${r.id}: ${r.bad.slice(0, 4).join(', ')}`);
