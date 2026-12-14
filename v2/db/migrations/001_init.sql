-- Tara schema v1. Applied by src/db/migrate.ts (each file once, in order, inside a transaction).
create extension if not exists vector;
create extension if not exists pgcrypto;

-- ---------- knowledge base ----------
-- One row per crawled au.bank.in page. content_hash detects changes between crawls.
create table documents (
  id            serial primary key,
  url           text not null unique,
  title         text not null,
  source        text not null,                 -- product | rates | support | blog | other
  text          text not null,
  content_hash  text not null,
  active        boolean not null default true, -- false once a page disappears from the site
  first_seen    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  checked_at    timestamptz not null default now()
);

-- Retrieval units: sections of a page, with a multilingual embedding (multilingual-e5-small, 384 dims).
create table chunks (
  id         serial primary key,
  doc_id     int not null references documents(id) on delete cascade,
  ord        int not null,
  title      text not null,
  url        text not null,
  text       text not null,
  embedding  vector(384),
  meta       jsonb not null default '{}'
);
create index chunks_doc on chunks(doc_id);
create index chunks_embedding on chunks using hnsw (embedding vector_cosine_ops);

-- Official rate / fee tables, extracted as rows so tools return exact figures (never paraphrased by the model).
create table rate_tables (
  id          serial primary key,
  doc_id      int not null references documents(id) on delete cascade,
  url         text not null,
  product     text not null,                   -- fd | rd | savings | nre_fd | home_loan | ...
  heading     text not null,
  effective   text,                            -- "w.e.f. 10th June, 2026" or "Jan'2025 to Mar'2025" as printed
  columns     jsonb not null,
  rows        jsonb not null,
  hash        text not null,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  unique (url, hash)
);
create index rate_tables_product on rate_tables(product);

-- What changed on the website between refreshes (new / changed / removed pages, changed rate tables).
create table content_changes (
  id          bigserial primary key,
  url         text not null,
  kind        text not null,                   -- page_added | page_changed | page_removed | table_changed
  detail      jsonb not null default '{}',
  detected_at timestamptz not null default now()
);

-- ---------- conversations & operations ----------
create table conversations (
  id         uuid primary key default gen_random_uuid(),
  channel    text not null default 'web',
  lang       text,
  created_at timestamptz not null default now()
);

create table messages (
  id          uuid primary key default gen_random_uuid(),
  conv_id     uuid not null references conversations(id) on delete cascade,
  role        text not null,                   -- user | assistant
  content     text not null,                   -- user text is stored with PII masked
  meta        jsonb not null default '{}',     -- tools used, sources, model, tokens, latency, unverified figures
  created_at  timestamptz not null default now()
);
create index messages_conv on messages(conv_id, created_at);

create table feedback (
  id          bigserial primary key,
  message_id  uuid not null references messages(id) on delete cascade,
  rating      smallint not null check (rating in (-1, 1)),
  reason      text,
  created_at  timestamptz not null default now()
);

create table callbacks (
  id          bigserial primary key,
  name        text not null,
  phone       text not null,
  product     text,
  preferred   text,
  consent     boolean not null,
  status      text not null default 'new',
  created_at  timestamptz not null default now()
);

-- Every model call: for cost tracking, rate-limit planning and debugging.
create table llm_calls (
  id                bigserial primary key,
  at                timestamptz not null default now(),
  purpose           text not null,             -- answer | rewrite | transform
  model             text not null,
  ok                boolean not null,
  status            int,
  prompt_tokens     int,
  completion_tokens int,
  latency_ms        int,
  trace_id          text
);
create index llm_calls_at on llm_calls(at);
