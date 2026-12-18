// Health check of Tara's knowledge base (see KNOWLEDGE-STORAGE.txt section 6). Prints OK / WARN / FAIL lines.
//   node scripts/verify-knowledge.ts [sitemap-urls.txt]    optional: one URL per line (or "url<TAB>lastmod")
import { readFileSync, existsSync } from 'node:fs';
import { pool, q } from '../src/db/pool.ts';

let fails = 0;
const say = (lvl: 'OK' | 'WARN' | 'FAIL', msg: string) => { if (lvl === 'FAIL') fails++; console.log(`${lvl.padEnd(4)} ${msg}`); };
const one = async (sql: string, args: any[] = []) => Number(Object.values((await q(sql, args)).rows[0])[0]);

const docs = await one('select count(*) from documents where active');
const chunks = await one('select count(*) from chunks');
say('OK', `${docs} active pages, ${chunks} sections, ${await one('select count(*) from rate_tables')} rate-table versions`);

const noVec = await one('select count(*) from chunks where embedding is null');
say(noVec ? 'FAIL' : 'OK', `${noVec} sections without an embedding`);
const orphan = await one('select count(*) from chunks c join documents d on d.id = c.doc_id where not d.active');
say(orphan ? 'FAIL' : 'OK', `${orphan} sections belong to inactive pages`);
const size = await one('select count(*) from chunks where length(text) < 80 or length(text) > 1400');
say(size ? 'WARN' : 'OK', `${size} sections shorter than 80 or longer than 1,400 chars`);

const rep = (await q(`select left(regexp_replace(text, '\\s+', ' ', 'g'), 70) s, count(distinct doc_id) n from chunks group by 1 having count(distinct doc_id) > 8 order by 2 desc limit 10`)).rows
  .filter((r) => !/^How to get insured\?/.test(r.s)); // real text shared by the insurance product pages
say(rep.length ? 'FAIL' : 'OK', `${rep.length} section starts repeated on more than 8 pages (unremoved site widgets)`);
for (const r of rep) console.log(`       ${r.n}× "${r.s}"`);

for (const [label, re] of [['[email protected]', '\\[email[ ]*protected\\]'], ['Try Saying Something', 'Try Saying Something'], ['N Articles (blog category list)', '\\n ?\\d+ Articles\\n'],
  ['Not sure which product', 'Not sure which product is right'], ['Refer this account', 'Refer this account to your friends'], ['Page not found / Loading...', 'Page not found|Loading\\.\\.\\.']]) {
  const n = await one(`select count(*) from chunks c join documents d on d.id = c.doc_id where d.source <> 'blog' and c.text ~ $1`, [re]);
  say(n ? 'WARN' : 'OK', `${n} non-blog sections contain "${label}"`);
}

// rate pages: each must have a parsed table; show the effective date of the latest version
const rates = (await q(`select d.url, (select count(*) from rate_tables r where r.url = d.url) t,
  (select string_agg(distinct coalesce(r.effective, '?'), ' / ') from rate_tables r where r.url = d.url and r.last_seen = (select max(last_seen) from rate_tables r2 where r2.url = d.url)) eff
  from documents d where d.active and d.url ~ '/interest-rates?/' order by 1`)).rows;
for (const r of rates) say(Number(r.t) ? 'OK' : 'FAIL', `rate page ${r.url.replace('https://www.au.bank.in', '')}: ${r.t} table versions, latest effective ${String(r.eff || '?').slice(0, 90)}`);

const stale = await one(`select count(*) from documents where active and source <> 'blog' and checked_at < now() - interval '14 days'`);
say(stale ? 'WARN' : 'OK', `${stale} product/support/rate pages not re-checked for 14+ days`);

const file = process.argv[2];
if (file && existsSync(file)) {
  const SKIP = /\/(campaigns?|brand-campaign|apply-now|careers|early-career|events|investors|research|reports?|sustainability|thank-?you|consent-for|checksum|404|reset-password|sample-homepage|system-down)(\/|$)|thankyou|^https:\/\/www\.au\.bank\.in$/;
  const lines = readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  const map = new Map(lines.map((l) => { const [u, m] = l.split('\t'); return [u.replace(/\/$/, ''), m || '']; }));
  const have = new Map((await q<{ url: string; checked_at: Date }>('select url, checked_at from documents where active')).rows.map((r) => [r.url, r.checked_at]));
  const missing = [...map.keys()].filter((u) => !have.has(u) && !SKIP.test(u) && !/\/blogs?\//.test(u));
  say(missing.length ? 'WARN' : 'OK', `${missing.length} in-scope sitemap pages not in the knowledge base`);
  for (const u of missing.slice(0, 40)) console.log(`       ${u}`);
  const older = [...map].filter(([u, m]) => m && have.has(u) && new Date(m) > have.get(u)!).map(([u]) => u);
  say(older.length ? 'FAIL' : 'OK', `${older.length} pages changed on the site after Tara last read them`);
  for (const u of older.slice(0, 40)) console.log(`       ${u}`);
  const gone = [...have.keys()].filter((u) => !map.has(u) && !/\/blogs?\//.test(u));
  say(gone.length ? 'WARN' : 'OK', `${gone.length} stored pages are no longer in the sitemap`);
  for (const u of gone.slice(0, 20)) console.log(`       ${u}`);
}
console.log(fails ? `\n${fails} FAIL` : '\nall checks passed');
await pool.end();
process.exit(fails ? 1 : 0);
