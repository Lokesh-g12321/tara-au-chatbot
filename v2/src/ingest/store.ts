// Incremental ingestion: only new or changed pages are re-chunked and re-embedded; every change is logged.
import { pool, q, vec } from '../db/pool.ts';
import { prepare, sha, type RawPage, type Table } from './pages.ts';
import { embed } from '../retrieval/embed.ts';

export type IngestReport = { seen: number; added: number; changed: number; unchanged: number; removed: number; tables: number; tableChanges: number };

export async function ingestPages(pages: RawPage[], opts: { full?: boolean; log?: (s: string) => void } = {}): Promise<IngestReport> {
  const log = opts.log || (() => {});
  // A page crawled more than once: keep the longest version.
  const best = new Map<string, RawPage>();
  for (const p of pages) if (p?.url && p.text && (!best.has(p.url) || p.text.length > best.get(p.url)!.text.length)) best.set(p.url, p);
  const existing = new Map((await q<{ id: number; url: string; content_hash: string }>('select id, url, content_hash from documents')).rows.map((r) => [r.url, r]));
  // Identical sections reachable at two URLs (/interest-rate and /interest-rates) are stored once.
  // (a changed page's own old sections don't count: they are replaced)
  const seenText = new Map((await q<{ k: string; doc_id: number }>('select left(text, 400) k, doc_id from chunks')).rows.map((r) => [r.k, r.doc_id]));
  const firstLoad = existing.size === 0; // the initial load is not a "change"
  const rep: IngestReport = { seen: best.size, added: 0, changed: 0, unchanged: 0, removed: 0, tables: 0, tableChanges: 0 };

  for (const raw of [...best.values()].sort((a, b) => a.url.localeCompare(b.url))) {
    const p = prepare(raw);
    if (!p) continue;
    const prev = existing.get(p.url);
    existing.delete(p.url);
    if (prev && prev.content_hash === p.hash) { rep.unchanged++; await q('update documents set checked_at = now(), active = true where id = $1', [prev.id]); continue; }
    const client = await pool.connect();
    try {
      await client.query('begin');
      let docId: number;
      if (prev) {
        docId = prev.id;
        await client.query('update documents set title=$2, source=$3, text=$4, content_hash=$5, active=true, updated_at=now(), checked_at=now() where id=$1', [docId, p.title, p.source, p.text, p.hash]);
        await client.query('delete from chunks where doc_id = $1', [docId]);
        await client.query(`insert into content_changes(url, kind, detail) values ($1, 'page_changed', $2)`, [p.url, { title: p.title }]);
        rep.changed++;
      } else {
        docId = (await client.query('insert into documents(url, title, source, text, content_hash) values ($1,$2,$3,$4,$5) returning id', [p.url, p.title, p.source, p.text, p.hash])).rows[0].id;
        if (!firstLoad) await client.query(`insert into content_changes(url, kind, detail) values ($1, 'page_added', $2)`, [p.url, { title: p.title }]);
        rep.added++;
      }
      let ord = 0;
      for (const text of p.chunks) {
        const k = text.slice(0, 400);
        if (seenText.has(k) && seenText.get(k) !== docId) continue;
        seenText.set(k, docId);
        await client.query('insert into chunks(doc_id, ord, title, url, text, meta) values ($1,$2,$3,$4,$5,$6)', [docId, ord++, p.title, p.url, text, { source: p.source }]);
      }
      rep.tableChanges += await saveTables(client, docId, p.url, p.tables);
      rep.tables += p.tables.length;
      await client.query('commit');
    } catch (e) { await client.query('rollback'); log(`failed ${p.url}: ${(e as Error).message}`); } finally { client.release(); }
  }
  // Full crawl: pages no longer on the site are deactivated (kept for audit, never used for answers).
  if (opts.full) for (const gone of existing.values()) {
    await q('update documents set active = false, updated_at = now() where id = $1 and active', [gone.id]);
    await q(`insert into content_changes(url, kind) values ($1, 'page_removed')`, [gone.url]);
    rep.removed++;
  }
  return rep;
}

// A table is versioned by its content hash: a changed rate table gets a new row (old one kept with its last_seen date).
async function saveTables(client: import('pg').PoolClient, docId: number, url: string, tables: Table[]): Promise<number> {
  let changes = 0;
  const before = new Set((await client.query('select hash from rate_tables where url = $1', [url])).rows.map((r) => r.hash));
  for (const t of tables) {
    const hash = sha(JSON.stringify([t.heading, t.columns, t.rows]));
    const r = await client.query(
      `insert into rate_tables(doc_id, url, product, heading, effective, columns, rows, hash) values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (url, hash) do update set last_seen = now(), doc_id = excluded.doc_id returning (xmax = 0) as inserted`,
      [docId, url, t.product, t.heading, t.effective, JSON.stringify(t.columns), JSON.stringify(t.rows), hash]);
    if (r.rows[0].inserted && before.size) {
      changes++;
      await client.query(`insert into content_changes(url, kind, detail) values ($1, 'table_changed', $2)`, [url, { heading: t.heading, effective: t.effective }]);
    }
  }
  return changes;
}

// Embeds every chunk that has no vector yet (new or changed pages), in batches.
export async function embedMissing(log: (s: string) => void = () => {}, batch = 32): Promise<number> {
  let done = 0;
  const total = Number((await q('select count(*) from chunks where embedding is null')).rows[0].count);
  while (true) {
    const rows = (await q<{ id: number; title: string; text: string }>('select id, title, text from chunks where embedding is null order by id limit $1', [batch])).rows;
    if (!rows.length) break;
    const vecs = await embed(rows.map((r) => `${r.title}\n${r.text}`), 'passage');
    for (let i = 0; i < rows.length; i++) await q('update chunks set embedding = $2 where id = $1', [rows[i].id, vec(vecs[i])]);
    done += rows.length;
    if (done % 640 < batch) log(`embedded ${done}/${total}`);
  }
  return done;
}
