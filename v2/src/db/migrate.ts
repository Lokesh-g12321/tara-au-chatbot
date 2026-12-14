// Applies db/migrations/*.sql in order, each once, inside a transaction. Safe to run on every deploy.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../config.ts';
import { pool } from './pool.ts';

const dir = join(ROOT, 'db', 'migrations');
await pool.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
const done = new Set((await pool.query('select name from schema_migrations')).rows.map((r) => r.name));
for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  if (done.has(name)) continue;
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(readFileSync(join(dir, name), 'utf8'));
    await client.query('insert into schema_migrations(name) values ($1)', [name]);
    await client.query('commit');
    console.log('applied', name);
  } catch (e) {
    await client.query('rollback');
    console.error('migration failed:', name, (e as Error).message);
    process.exitCode = 1;
    break;
  } finally { client.release(); }
}
await pool.end();
