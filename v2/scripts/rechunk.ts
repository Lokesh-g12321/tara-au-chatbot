// Re-clean and re-chunk every stored page from documents.text, without a new crawl (run after changing
// stripBoilerplate or the chunking rules). Only pages whose cleaned text changed get new chunks and embeddings.
//   node scripts/rechunk.ts
import { pool, q } from '../src/db/pool.ts';
import { ingestPages, embedMissing } from '../src/ingest/store.ts';

const docs = (await q<{ url: string; title: string; source: string; text: string }>('select url, title, source, text from documents where active')).rows;
const rep = await ingestPages(docs, { log: console.log });
console.log('rechunk:', JSON.stringify(rep));
console.log(`embedded ${await embedMissing(console.log)} sections`);
await pool.end();
