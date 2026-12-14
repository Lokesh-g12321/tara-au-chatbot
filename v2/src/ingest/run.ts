// Loads a crawl file (JSON lines: { url, title, source, text }) into the knowledge base, then embeds new chunks.
//   node src/ingest/run.ts [file.jsonl] [--full]     --full: pages missing from the file are marked removed
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../config.ts';
import { pool } from '../db/pool.ts';
import { ingestPages, embedMissing } from './store.ts';

const file = process.argv.slice(2).find((a) => !a.startsWith('--')) || join(ROOT, '..', 'data', 'pages.jsonl');
const full = process.argv.includes('--full');
const pages = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const t0 = Date.now();
const rep = await ingestPages(pages, { full, log: console.log });
console.log('ingest:', JSON.stringify(rep), `${((Date.now() - t0) / 1000).toFixed(1)}s`);
const t1 = Date.now();
const n = await embedMissing(console.log);
console.log(`embedded ${n} chunks in ${((Date.now() - t1) / 1000).toFixed(0)}s`);
await pool.end();
