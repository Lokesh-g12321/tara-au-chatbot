# Tara v2 — AU Small Finance Bank AI assistant

> Full record of the tech stack, configuration, data, test results and change log: **[PROJECT.md](PROJECT.md)** (kept up to date with every change).

Agentic RAG assistant for AU Bank customers: answers only from AU's own website and official rate tables, calls tools
for exact figures, works in English and Indian languages, and checks every figure before the customer sees it.

## Architecture

```
Channels: web (public/) · app · WhatsApp · IVR ──► POST /api/chat (SSE stream)
                                                    │
Fastify API: schema validation (Zod) · security headers (CSP) · per-IP rate limit · trace id per turn
                                                    │
Agent (src/agent/agent.ts)
  1. Guardrails: PII masking (card, Aadhaar, PAN, account, OTP) · prompt-injection screen
  2. Question splitting: one retrieval per part of a multi-part question
  3. Query rewrite (small model) for Indian languages and follow-ups
  4. Hybrid retrieval ──────────────► keyword BM25 + AU rules (in memory)  ┐ fused per question:
                                      semantic: multilingual-e5 in pgvector ┘ English keyword-led, Indian languages RRF
  5. Modular system prompt (core + modules the question needs)
  6. Model gateway: streaming, native tool calling, ordered fallback, circuit breaker, usage log
  7. Tools (Zod-validated, also served over MCP):
       get_rate_table(product, heading, tenure_months)  → exact official row, by code
       calculate(fd|rd|emi|sip, …)                       → exact maths; looks up the official FD/RD rate itself
       search_au_website(query)                          → more excerpts when needed
       find_branches(location)                           → map link
  8. Grounding check: every %, ₹, phone, time and link must appear in excerpts / tool results
  9. Persist turn (masked) with sources, tools, model, tokens, latency; answer cache for repeated questions
                                                    │
Postgres 18 + pgvector: documents · chunks (+embeddings, HNSW) · rate_tables (versioned) · content_changes
                        conversations · messages · feedback · callbacks · llm_calls
Ingestion: crawl file → content hash → re-chunk/re-embed only changed pages → table versions → change log → live reload
Operations: /api/health · /api/ready · /metrics (Prometheus) · /admin dashboard · JSON logs with trace ids
```

## Why these choices

| Decision | Reason (measured where possible) |
|---|---|
| Hybrid search, fusion chosen per question | Keyword alone: 209/210 English, 70% Indian-language without rewrite. Semantic RRF for every question hurt English (201/210). English keyword-led + semantic fill keeps 209/210; Indian languages with RRF reach 94% with no rewrite call, 100% with it. |
| Rate rows picked by code (`tenure_months`) | The model picked a wrong row (7.50% instead of 7.90%) in testing; a figure checker cannot catch that because 7.50% is on the page. |
| `calculate` looks up the FD/RD rate itself | One tool round instead of two: 3.4 s and 7.6k tokens instead of 29 s and 11.9k. |
| FD maths compounds yearly | AU's FD terms (note 11): "Interest compounding frequency … is on anniversary basis". |
| Modular prompt | 3,900 → ~1,350 tokens per question; fits free-tier per-minute limits, faster, cheaper. |
| Local embeddings | Free, private (no text leaves the server), multilingual. |
| Postgres + pgvector | One store for content, vectors, versions, conversations, audit; managed options on every cloud. |

## Run locally

```sh
npm install
npm run db:start            # Postgres 18 + pgvector in ./.pgdata on port 5433
npm run db:migrate
npm run ingest              # loads ../data/pages.jsonl, embeds 14k sections (~15 min first time)
npm start                   # http://127.0.0.1:5174   (ops dashboard: /admin)
```

Re-crawl au.bank.in: `npm run crawl`, paste the copied script into the Console of a Chrome tab on au.bank.in, press Start, then `npm run crawl:apply` (prints new / changed / removed pages and changed rate tables). Details in PROJECT.md section 18.

## Tests

| Command | What | Cost |
|---|---|---|
| `npm run eval:search -- --set=100,250` | do the excerpts contain the known answer (210 questions) | free |
| `node eval/search-eval.ts --set=heldout` / `--set=multi` | questions never used for tuning / multi-part | free |
| `node eval/lang-eval.ts` | 47 Indian-language and follow-up questions | free (cached rewrites) |
| `npm run eval:hallucination` | exact hallucination / accuracy over 365 questions, re-using unchanged answers | tokens only for changed questions |
| `npm test` | answer-scorer unit tests | free |

## Hallucination & accuracy tracking

`npm run eval:hallucination -- [--budget=20] [--sets=multi,250,100] [--dry]` measures exact rates over 365 fixed questions:

- **Scoring is code, not an AI judge** (`eval/score.ts`, unit-tested by `npm test`): a claim counts as hallucinated when a
  figure, link or step is not in the AU excerpts / tool results (*invented*) or comes from a page about a different
  product than the line names (*wrong product*, e.g. a Vetta fee given for Zenith+). Expected facts, trap questions,
  prompt injections and off-topic refusals are checked too. Free and repeatable.
- **Change-aware re-use**: each question has a fingerprint of everything that decides its answer (question, retrieved
  excerpts, its exact system prompt, tools, rate tables, models, agent code). The model runs at temperature 0, so an
  unchanged fingerprint means the saved answer is still Tara's answer and is re-scored for free. Only new or changed
  questions use model tokens (~7.6k each), at most `--budget` per run; the rest wait for the next run.
- **Nightly**: `scripts/nightly-eval.sh` via launchd at 02:30 (`scripts/com.aureka.tara-eval.plist`, budget 20).
- **Live**: every real answer is checked when it is given; `/admin` shows the 7-day share with an unverified figure,
  next to the latest test-set rates and run history. Report: `eval/reports/hallucination-latest.md`.

## Production checklist

- Model: enterprise tier or in-country hosting (data residency); set `LLM_*` env vars (any OpenAI-compatible endpoint).
- Content: CMS feed or an allowlisted crawler on a schedule (au.bank.in blocks plain HTTP clients).
- Scale out: stateless app containers behind a load balancer; move the rate limiter and answer cache to Redis.
- Security: `ADMIN_TOKEN`, TLS at the gateway, secrets in a vault, audit log retention policy.
- Account features (balance, block card) as tools behind customer login and consent.
- Run `eval:answers` nightly and before each release; alert on feedback and unverified-figure rates.
