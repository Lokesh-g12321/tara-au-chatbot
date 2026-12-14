// Apply the newest Chrome crawl to the knowledge base (npm run crawl:apply [file.jsonl] [--force]).
// Safety rules before handing the file to src/ingest/refresh.ts:
//   - the crawl must have finished (its .done.json exists), unless --force
//   - only a FULL crawl that finished and covers >= 90% of the pages Tara uses now may mark missing pages removed
//     (--full); a quick "products & rates" crawl or a short/partial crawl only adds and updates pages
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../src/config.ts';
import { pool, q } from '../src/db/pool.ts';

const DATA = join(ROOT, '..', 'data');
const args = process.argv.slice(2);
const force = args.includes('--force');
let file = args.find((a) => !a.startsWith('--'));
if (!file) {
  const crawls = readdirSync(DATA).filter((f) => /^crawl-.*\.jsonl$/.test(f)).sort();
  if (!crawls.length) { console.error('No crawl found in ~/aureka/data. Run `npm run crawl` first.'); process.exit(1); }
  file = join(DATA, crawls.at(-1)!);
}
file = resolve(file);
const donePath = file.replace(/\.jsonl$/, '.done.json');
const done = existsSync(donePath) ? JSON.parse(readFileSync(donePath, 'utf8')) : null;
if (!done && !force) {
  console.error(`${basename(file)} has no .done.json: the crawl did not finish (tab closed, or still running).\nRe-run the crawl, or use --force to apply it anyway (adds and updates only).`);
  process.exit(1);
}

const urls = new Set(readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l).url]; } catch { return []; } }).filter(Boolean));
const active = Number((await q<{ n: string }>('select count(*) as n from documents where active')).rows[0].n);
await pool.end();
const coverage = active ? urls.size / active : 1;
const full = done && done.mode === 'full' && !done.stopped && coverage >= 0.9;

console.log(`Crawl ${basename(file)}: ${urls.size} pages (${done ? `${done.mode} crawl, ${done.nFailed || 0} failed${done.stopped ? ', stopped early' : ''}` : 'unfinished'}) · Tara uses ${active} pages now (${Math.round(coverage * 100)}% covered)`);
console.log(full ? 'Full crawl: pages no longer on the site will be marked removed.'
  : 'Adding and updating pages only; nothing is marked removed' + (done?.mode === 'full' && coverage < 0.9 ? ' (crawl covers under 90% of current pages)' : '') + '.');

const r = spawnSync(process.execPath, [join(ROOT, 'src', 'ingest', 'refresh.ts'), file, ...(full ? ['--full'] : [])], { stdio: 'inherit', cwd: ROOT });
process.exit(r.status ?? 1);
