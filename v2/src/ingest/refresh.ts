// Knowledge refresh: apply a new crawl incrementally and report what changed on AU's website.
//   node src/ingest/refresh.ts <crawl.jsonl> [--full]
// 1. pages whose content hash changed are re-chunked and re-embedded (unchanged pages cost nothing)
// 2. rate tables are versioned; a changed table is logged as table_changed with its heading and effective date
// 3. with --full, pages missing from the crawl are deactivated (kept for audit, no longer used in answers)
// 4. the running server is told to reload its index (POST /api/admin/reload)
// Source of the crawl: today the Chrome-based crawler (../tools/receiver.js; au.bank.in blocks plain HTTP clients).
// In production: a feed from AU's CMS, or a crawler AU allowlists, run on a schedule (cron / GitHub Actions / k8s CronJob).
import { readFileSync } from 'node:fs';
import { config } from '../config.ts';
import { pool, q } from '../db/pool.ts';
import { ingestPages, embedMissing } from './store.ts';

const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) { console.error('usage: node src/ingest/refresh.ts <crawl.jsonl> [--full]'); process.exit(1); }
const started = new Date();
const pages = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const rep = await ingestPages(pages, { full: process.argv.includes('--full'), log: console.log });
const embedded = await embedMissing(console.log);
const changes = (await q(`select kind, url, detail from content_changes where detected_at >= $1 order by kind, url`, [started])).rows;

console.log(`\nRefresh ${started.toISOString().slice(0, 16)}: ${rep.seen} pages read · ${rep.added} new · ${rep.changed} changed · ${rep.removed} removed · ${rep.unchanged} unchanged · ${embedded} sections embedded`);
for (const kind of ['table_changed', 'page_added', 'page_changed', 'page_removed']) {
  const list = changes.filter((c) => c.kind === kind);
  if (!list.length) continue;
  console.log(`\n${kind.replace('_', ' ')} (${list.length}):`);
  for (const c of list.slice(0, 40)) console.log(`  ${c.url.replace('https://www.au.bank.in', '')}${c.detail?.heading ? ` — ${c.detail.heading}${c.detail.effective ? ` (${c.detail.effective})` : ''}` : ''}`);
}
try {
  const r = await fetch(`http://${config.HOST}:${config.PORT}/api/admin/reload`, { method: 'POST', headers: config.ADMIN_TOKEN ? { authorization: `Bearer ${config.ADMIN_TOKEN}` } : {} });
  console.log(r.ok ? '\nLive server reloaded.' : `\nServer reload failed (${r.status}); restart it to use the new content.`);
} catch { console.log('\nServer not running; it will load the new content on start.'); }
await pool.end();
