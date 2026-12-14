// Postgres connection pool (pgvector for embeddings). One pool per process.
import pg from 'pg';
import { config } from '../config.ts';

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10, idleTimeoutMillis: 30_000 });

export const q = <T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => pool.query<T>(text, params);

// pgvector literal: [0.1,0.2,...]
export const vec = (v: ArrayLike<number>) => '[' + Array.from(v, (x) => x.toFixed(6)).join(',') + ']';
