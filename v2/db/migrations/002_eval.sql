-- Answer-quality tests: one row per (test question, fingerprint). The fingerprint covers everything that decides the
-- answer (question, retrieved excerpts, prompt, tools, rate tables, models, agent code), so an answer is re-used until
-- one of those changes, and only changed questions cost model tokens.
create table eval_results (
  id          bigserial primary key,
  case_set    text not null,
  case_id     text not null,
  fingerprint text not null,
  question    text not null,
  answer      text,
  context     text,
  sources     jsonb,
  model       text,
  tokens      int,
  ms          int,
  created_at  timestamptz not null default now(),
  unique (case_set, case_id, fingerprint)
);
create index on eval_results (case_set, case_id, created_at desc);

create table eval_runs (
  id           serial primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  total        int,          -- test questions in the sets
  scored       int,          -- questions with an answer for their current fingerprint
  model_calls  int,          -- answers generated in this run (the only part that costs tokens)
  hallucinated int,
  wrong_product int,
  correct      int,
  summary      jsonb
);
