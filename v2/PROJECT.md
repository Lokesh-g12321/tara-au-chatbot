# Tara v2 — project record

> **Living document.** Every change to Tara's stack, configuration, data, tests or results is recorded here in the
> same step, with a dated line in the [Change log](#change-log). README.md explains how to run Tara; this file is the
> full record of *what is built, how it is configured, and how well it works*.

**Project:** Tara, the AI banking assistant for AU Small Finance Bank. Built for AUreka hackathon Theme 1, Prototype Phase Dec 11–20, 2026.
**Team:** G Lokesh, Zarrar Peshimam.
**Location:** `~/aureka/v2`. v1 (`~/aureka`, port 5173) stays as a fallback until v2 is the confirmed final version.
**Last updated:** 2026-12-13

## Contents

1. [What's in v2](#1-whats-in-v2)
2. [Tech stack](#2-tech-stack)
3. [Configuration](#3-configuration)
4. [Embedding model](#4-embedding-model)
5. [Data and knowledge base](#5-data-and-knowledge-base)
6. [Architecture](#6-architecture)
7. [Search](#7-search)
8. [Prompt](#8-prompt)
9. [Tools (function calling)](#9-tools-function-calling)
10. [Models and quota](#10-models-and-quota)
11. [Safety](#11-safety)
12. [Web app features](#12-web-app-features)
13. [API endpoints](#13-api-endpoints)
14. [Commands](#14-commands)
15. [Tests and evaluation](#15-tests-and-evaluation)
16. [Nightly answer test](#16-nightly-answer-test)
17. [Operations dashboard](#17-operations-dashboard-admin)
18. [Content refresh](#18-content-refresh)
19. [Deployment and CI](#19-deployment-and-ci)
20. [Files and locations](#20-files-and-locations)
21. [Test results](#21-test-results)
22. [Fixes and findings](#22-fixes-and-findings-worth-remembering)
23. [Things to know](#23-things-to-know)
24. [Open items](#24-open-items)
25. [Change log](#change-log)

---

## 1. What's in v2

| Area | What it does |
|---|---|
| **Stack** | TypeScript on Node 25, Fastify server, input validation on every endpoint (Zod), security headers (Helmet, CSP) |
| **Data** | Postgres 18 + pgvector: pages, sections with embeddings, versioned rate tables, a website change log, conversations, feedback, callbacks, a log of every model call, answer-test results |
| **Search** | Keyword search (BM25 + AU rules) plus multilingual semantic search with a local model (no text leaves the machine), combined differently for English and Indian languages based on test results |
| **Tool calling** | `get_rate_table` (picks the exact rate row for a tenure in code), `calculate` (exact FD/RD/EMI/SIP amounts; finds the official FD/RD rate itself), `search_au_website`, `find_branches`. The same tools are served to other AI clients over MCP |
| **Model handling** | Streaming, fallback to the backup model on 429/413/5xx, skips a model whose daily cap is reached until it resets, temperature 0 (repeatable answers), logs tokens and latency for every call |
| **Prompt** | A compact core plus modules added only when a question needs them: about 1,350 tokens instead of 3,900 |
| **Safety** | Masks card/Aadhaar/PAN/account/OTP numbers, screens prompt-injection attempts, checks every figure and link in an answer against AU's pages |
| **Updates** | Re-ingests only changed pages, detects rate-table changes with their effective dates, reloads the live server |
| **Answer quality** | Hallucination and accuracy measured over 365 fixed questions by code-only scoring. Unchanged answers are re-used, so only changed questions use model quota. Runs nightly; shown on `/admin` |
| **Operations** | Health and readiness checks, Prometheus metrics, `/admin` dashboard, structured JSON logs with trace IDs, thumbs-up/down feedback, cache for repeated questions |
| **Deployment** | Dockerfile, Docker Compose, CI that blocks any change that lowers the search score or breaks the answer scorer |
| **Brand** | Icon "Guiding star" (see section 12) |

---

## 2. Tech stack

| Layer | Technology | Version | Notes |
|---|---|---|---|
| Runtime | Node.js | 25.9.0 | `/opt/homebrew/opt/node/bin`; runs `.ts` directly (native type stripping), no build step; `engines: node >= 23.6` |
| Language | TypeScript | ^7.0.2 | `tsc --noEmit` type-check only; `erasableSyntaxOnly`, `allowImportingTsExtensions` |
| Web server | Fastify | ^5.12.9 | + `@fastify/static` ^11.0.0, `@fastify/helmet` ^13.2.1 |
| Validation | Zod | ^4.6.7 | request bodies, env config, tool arguments; `z.toJSONSchema` builds the tool specs |
| Database | PostgreSQL | 18.7 (Homebrew `postgresql@18`) | own cluster in `v2/.pgdata`, port **5433**, user `tara`, database `tara` |
| Vectors | pgvector | 1.0.0 | `vector(384)`, HNSW index, cosine distance |
| DB client | pg | ^8.23.1 | pool in `src/db/pool.ts` |
| Embeddings | `@huggingface/transformers` (transformers.js) | ^4.3.2 | runs the embedding model locally (section 4) |
| LLM provider | Groq, OpenAI-compatible API | free tier | models in section 10 |
| MCP | `@modelcontextprotocol/sdk` | ^1.32.2 | stdio server `src/mcp/server.ts` |
| Logging | pino | ^10.4.0 | JSON logs, PII fields redacted |
| Metrics | own Prometheus text exporter | — | `src/obs/metrics.ts` |
| Front end | Plain HTML/CSS/JS, no framework | — | `public/` |
| Containers | Docker, Docker Compose | — | `node:24-slim` image, `pgvector/pgvector:pg18` |
| CI | GitHub Actions | — | `.github/workflows/ci.yml` |
| Scheduler | macOS launchd | — | nightly answer test (section 16) |
| Dev types | `@types/node` ^26.6.12, `@types/pg` ^8.23.1 | | |

---

## 3. Configuration

All settings come from environment variables, validated at start-up (`src/config.ts`; a bad value stops the server with a clear message). Files loaded: `v2/.env`, then `../.env`. Variables already set in the environment win. A template is in `.env.example`.

| Variable | Default | Purpose |
|---|---|---|
| `LLM_API_KEY` | *(required)* | Groq key, kept in `~/aureka/.env` (chmod 600). **Rotate before deploying.** Never print or commit it |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` | any OpenAI-compatible endpoint |
| `LLM_MODEL` | `qwen/qwen3.8-27b` | main answer model |
| `LLM_FALLBACKS` | `openai/gpt-oss-120b` | comma-separated backup models, tried in order |
| `LLM_REWRITE_MODEL` | `openai/gpt-oss-20b` | turns Indian-language and follow-up questions into English search queries |
| `EMBED_MODEL` | `Xenova/multilingual-e5-small` | local embedding model |
| `DATABASE_URL` | `postgres://tara@127.0.0.1:5433/tara` | |
| `HOST` / `PORT` | `127.0.0.1` / `5174` | |
| `RATE_LIMIT_PER_MIN` | `20` | chat requests per IP per minute (feedback: 60) |
| `ADMIN_TOKEN` | unset | protects `/admin`, `/metrics`, `/api/admin/*`; unset means localhost only |
| `CACHE_TTL_SEC` | `21600` (6 h) | answer cache for repeated first questions |
| `LOG_LEVEL` | `info` | |
| `NODE_ENV` | `development` | `production` enables 1-hour static file caching |

**Fixed settings in code**

| Setting | Value | Where |
|---|---|---|
| Answer temperature | 0 (rewrite and transform calls also 0) | `src/llm/gateway.ts` |
| Max answer tokens | 1,600 (rewrite 400, transform 1,800) | `src/llm/gateway.ts`, `src/server.ts` |
| Tool rounds per answer | at most 3, then a final answer round | `src/agent/agent.ts` |
| Conversation history sent | last 7 messages; earlier answers shortened to 1,200 characters with visual blocks replaced by a placeholder | `src/agent/agent.ts` |
| Excerpts per question | 5 (per part for multi-part questions), each up to 1,000 characters | `src/agent/agent.ts`, `asks.ts` |
| Answer cache | single-turn questions without personal data; key = index version + language + normalised question; 500 entries max | `src/agent/agent.ts` |
| Rewrite timeout | 3.5 s | `src/agent/agent.ts` |
| FD maths | yearly compounding on each anniversary (AU FD terms, note 11), simple interest for a part year; RD quarterly; EMI and SIP standard formulas | `src/agent/tools.ts`, `public/viz.js` |

**Ports and processes**

| What | Where |
|---|---|
| v2 server | `http://127.0.0.1:5174` (chat `/`, operations `/admin`) |
| v1 server | `http://127.0.0.1:5173` |
| v2 Postgres | `127.0.0.1:5433`, started with `sh scripts/db.sh start` (a pg_ctl daemon, keeps running) |
| Other Postgres | port 5432 belongs to a separate password-protected install. **Do not touch** |
| Nightly test | launchd job `com.aureka.tara-eval`, 02:30 daily (section 16) |

---

## 4. Embedding model

| Item | Value |
|---|---|
| Model | **`multilingual-e5-small`** (Microsoft E5, the Xenova ONNX copy for transformers.js: `Xenova/multilingual-e5-small`) |
| Why this one | Free, private (runs on the machine; no text leaves it), understands about 100 languages including Hindi, Bengali, Marathi, Telugu, Tamil, Gujarati, Kannada, Malayalam, Punjabi, Odia, Urdu and Assamese. Chosen by the team over a paid embedding API |
| Size on disk | about 129 MB (cache in `node_modules/@huggingface/transformers/.cache`; Docker image bakes it in) |
| Precision | 8-bit quantised (`dtype: 'q8'`) for speed and memory |
| Output | 384 numbers per text, mean pooling, normalised (cosine similarity) |
| Prefixes | `query: ` for questions, `passage: ` for website sections (required by E5) |
| Input length | first 1,500 characters of each text |
| Batch size | 32 sections per batch during ingestion |
| Stored in | `chunks.embedding vector(384)` with an HNSW index, cosine distance (`<=>`) |
| Coverage | 14,389 of 14,389 sections embedded (100%) |
| Time | full embed about 16 minutes on this Mac; a refresh embeds only new or changed sections (seconds) |
| Code | `src/retrieval/embed.ts` (model and `embed()`), `src/ingest/store.ts` (`embedMissing()`), `src/retrieval/hybrid.ts` (`semantic()`) |
| Measured effect | Indian-language search without the rewrite step went from 70% (keyword only) to 94% (hybrid) |
| Changing the model | set `EMBED_MODEL`, adjust `vector(384)` in a new migration if the size differs, clear `chunks.embedding`, run `npm run ingest` to re-embed, then re-run the search tests |

---

## 5. Data and knowledge base

| Item | Value (2026-12-13) |
|---|---|
| Source | Chrome crawl of au.bank.in: first load `~/aureka/data/pages.jsonl` (8 Dec 2026), later crawls `data/crawl-*.jsonl` via `npm run crawl` (au.bank.in returns 403 to plain HTTP clients) |
| Pages | 2,865 (2,008 blog, 529 product, 313 support, 15 rate pages); 2,765 have their own sections (the rest duplicated other pages) |
| Sections (chunks) | 14,389, all embedded |
| Rate / fee tables | 254, stored as exact rows with heading and effective date, versioned by content hash |
| Rate-table products | au_fcnr, bulk_fixed_deposit, business_loan_secured, business_loan_unsecured, fixed_deposit, gold_loan, green_fd, home_loan, institutional_finance, mclr, micro_loans, rates_previous_quarter_roi, recurring_deposits, rfc_fixed_deposit, savings_account |
| Database size | 84 MB |

**Tables** (`db/migrations`, applied by `npm run db:migrate`, each once)

| Migration | Tables |
|---|---|
| `001_init.sql` | `documents` (url, title, source, text, content hash, active) · `chunks` (text, `embedding vector(384)`, HNSW index) · `rate_tables` (product, heading, effective, columns, rows, hash; versioned) · `content_changes` · `conversations` · `messages` (masked text + metadata: model, tokens, tools, sources, unverified figures) · `feedback` · `callbacks` · `llm_calls` |
| `002_eval.sql` | `eval_results` (one answer per test question per fingerprint) · `eval_runs` (summary of each test run) |

---

## 6. Architecture

```
POST /api/chat (SSE stream)
 → guardrails: PII masking, injection screen, per-IP rate limit
 → answer cache (repeated first questions)
 → split multi-part questions → hybrid search per part (+ rewrite for Indian languages / follow-ups)
 → modular system prompt (core + modules the question needs) + excerpts + language hint
 → model with tools (≤3 rounds): get_rate_table · calculate · search_au_website · find_branches
 → figure/link check against excerpts + tool results
 → save turn (masked) with sources, tools, model, tokens, latency
 → stream answer + visual blocks to the web app
```

| Folder | What it holds |
|---|---|
| `src/agent` | `agent.ts` (one conversation turn), `prompt.ts` (core + modules), `tools.ts`, `asks.ts` (question splitting), `lang.ts` (languages) |
| `src/retrieval` | `lexical.ts` (keyword search + AU rules), `embed.ts`, `hybrid.ts` |
| `src/llm` | `gateway.ts` (streaming, tools, fallback, circuit breaker, usage log) |
| `src/safety` | `pii.ts`, `guard.ts` (injection screen), `verify.ts` (figure checker) |
| `src/ingest` | `pages.ts` (sections, rate tables), `store.ts` (incremental save + embed), `run.ts`, `refresh.ts` |
| `src/db` | `pool.ts`, `migrate.ts` |
| `src/obs` | `log.ts`, `metrics.ts` |
| `src/mcp` | `server.ts` (tools over MCP) |
| `public` | web app, `/admin`, icon |
| `eval` | tests, test sets, scorer, reports |
| `scripts` | `db.sh`, `nightly-eval.sh`, launchd plist |

---

## 7. Search

- **Keyword (BM25) with AU rules:** synonyms and Indian-language words, product-name typo fixes, boosts for official product pages and pages with real figures. Rate-page priority, and a summary of all loan products for "types of loans" questions. Format words like "in a chart" are ignored for search.
- **Pinned official pages:** these questions always get one specific AU page first (score 98):
  - contact numbers, lost or stolen cards
  - FD compounding and payout
  - WhatsApp banking
  - FD premature closure
  - debit-card ATM and spend limits
- **Semantic:** pgvector nearest neighbours of the question's embedding.
- **Fusion by language:**
  - **English:** the keyword ranking is kept, and semantic adds 1 slot (non-blog pages only).
  - **Indian languages, or Roman-letter Indian text:** reciprocal rank fusion, semantic weight 1.0.

  Pinned pages always come first. Overrides `HYBRID`, `W_SEM` and `FILL_SLOTS` are for tuning only.
- **Multi-part questions:** split into parts (for example "FD rate, RD rate and MCLR" becomes 3 parts), and each part is searched separately.

---

## 8. Prompt

The core is always sent (about 1,240 tokens). It holds:
- 9 accuracy rules: AU facts only from excerpts or tools, no moving facts between products, say "couldn't find" rather than guess, exact figures with their conditions, no invented links or steps
- behaviour: banking topics only, never ask for OTPs or PINs, answer every part, use the requested form, official contacts
- the visual-block formats
- the follow-up questions

Modules are added only when the question needs them:

| Module | Added when the question mentions |
|---|---|
| Charts | chart, graph, compare, rates, fees, tenure, "types of", all loans/cards…, or it's a multi-part question |
| Amounts | how much, maturity, earn, returns, EMI, calculate, invest, an amount in lakh/thousands |
| Recommendations | best, suit, recommend, should I, which card/account/loan, between X and Y |
| Compare | compare, vs, versus, difference, between, side by side |
| Eligibility | eligible, qualify, can I get/apply/open |
| Language | non-English or Roman-letter Indian-language questions (never reply in Hinglish) |

A reminder and a "no excerpts found" note are appended as needed. Typical size is about 1,350 tokens per question, 1,900 at most. Code: `src/agent/prompt.ts`.

---

## 9. Tools (function calling)

| Tool | Inputs | What it returns |
|---|---|---|
| `search_au_website` | `query` (English, 2–200 characters) | more numbered excerpts from au.bank.in |
| `get_rate_table` | `product` (key from section 5), `heading_contains` (e.g. "Senior Citizen"), `tenure_months` | official rate rows with effective date; with `tenure_months`, only the matching row, chosen by code. At most 2–3 tables |
| `calculate` | `type` fd/rd/emi/sip, `amount`, `years`, `rate` (optional for AU FD/RD), `senior_citizen` | exact maturity, interest or EMI; for FD/RD without a rate it looks up the official row for the tenure and reports which row and table it used |
| `find_branches` | `location` (city, area or PIN) | a Google Maps link for AU branches and ATMs nearby (no live timings) |

Arguments are validated with Zod before running, and each tool's description is sent to the model as JSON Schema. Tool results are cited like excerpts, and the same tools run over MCP (`npm run mcp`). Code: `src/agent/tools.ts`.

---

## 10. Models and quota

| Role | Model | Notes |
|---|---|---|
| Answers | `qwen/qwen3.8-27b` | main; supports tool calling |
| Backup | `openai/gpt-oss-120b` | used on rate limit (429), request too large (413) or outage (5xx); reasoning hidden, effort low |
| Search rewrite | `openai/gpt-oss-20b` | Indian-language and follow-up questions → English search query |
| "Translate" | main model (`/api/transform`) | numbers, product names and citations are kept exactly |

**Gateway** (`src/llm/gateway.ts`):
- streams answers and assembles tool calls
- tries models in order
- waits and retries per-minute limits, showing "Retrying in N seconds…" to the user
- **circuit breaker:** a model that reports its daily cap reached is skipped until its reset time
- writes every call to `llm_calls` (purpose, model, status, tokens, latency, trace ID)

**Groq free-tier limits**

| Limit | Value |
|---|---|
| Tokens per day | 200k per model per organisation, about 400k across the two answer models |
| Per minute | qwen3.8-27b: 7,000 input tokens per minute; gpt-oss-120b: 8,000 tokens per minute |
| One answer | about 7,600 tokens (a tool round adds more) |

---

## 11. Safety

| Layer | What it does | Code |
|---|---|---|
| PII masking | before anything leaves the machine, replaces card numbers (16–19 digits), Aadhaar, PAN, account numbers (9–18 digits) and OTP/PIN/CVV/MPIN/password values with "[… hidden]". Digits in Indian scripts are converted first. The user sees a note that it was hidden | `src/safety/pii.ts` |
| Injection screen | detects "ignore previous instructions", "act as / you are now", "system prompt / jailbreak / DAN" and "say that the rate is X". The answer still comes, but the model is told to ignore those instructions | `src/safety/guard.ts` |
| Figure check | every %, ₹ amount, phone number, time and link in an answer must appear in the excerpts, tool results, the user's own words or the official contacts. Unverified ones are flagged in the UI and stored | `src/safety/verify.ts` |
| Prompt rules | accuracy rules override user requests; banking topics only; never ask for OTPs or PINs; information, not financial advice | `src/agent/prompt.ts` |
| Rate limits | per-IP sliding window (chat 20/min, feedback 60/min) | `src/server.ts` |
| Headers | Helmet with a Content Security Policy (frames only from Google Maps) | `src/server.ts` |
| Logs | pino redacts personal fields; messages are stored masked | `src/obs/log.ts` |
| Admin | `/admin`, `/metrics`, `/api/admin/*` are localhost-only or need `ADMIN_TOKEN` | `src/server.ts` |

---

## 12. Web app features

`public/index.html`, `app.js`, `viz.js`, `styles.css`, `export.js`

- **Chat:**
  - streaming answers
  - citations [n] with source chips
  - one icon set: every icon comes from `public/icons.js` (24×24 line icons, 1.9px rounded stroke, current text colour), covering header, composer, welcome cards, callouts, contact cards, next steps, feedback, loading states and buttons. Emojis that the model writes in answers are removed before display (₹, %, ©, arrows kept), so answers never mix emoji styles with the app icons
  - contact cards: a list of AU contacts (customer care, WhatsApp, email) becomes cards with an icon, label, number or address, a short note ("Toll free", "Send “Hi” to start") and Call / Chat / Email + Copy buttons. Single contacts inside sentences stay as small tappable links
  - follow-up question chips, written by the model from the latest question and answer, shown only under the latest answer (older ones are removed when a new question is asked, and after a reload). Clicking one puts it in the input box (not sent), so the user can add details or edit it, then press Send. They are worded as the user's own question ("How do I…?"), not as Tara offering ("Would you like to know…?")
  - the tool steps Tara takes are shown ("Checking official fixed deposit rates for 36 months")
  - starter cards: savings account, credit cards, FDs, lost card…
- **Visual blocks the model can produce:**
  - `chart` (bar, line, area, pie/donut, step, dot, dumbbell, heatmap, meter, tiers)
  - `stats`
  - `steps` in five layouts, picked by the model (`"style"`) or from the content: **path** (app navigation crumbs: AU 0101 › FD/RD › Open new FD), **stepper** (3–5 process stages, horizontal), **list** (2–4 quick steps), **cards** (different ways to do one thing), **timeline** (detailed 5+ steps; more than 6 collapse behind "Show all"). Bold, italics and code render inside steps; "Stuck?" puts a question about that step in the input box
  - `checklist`
  - `callout`
  - `compare` (product cards)
  - `calc` (interactive FD/RD/EMI/SIP calculator with sliders and charts)
  - downloads only on charts (PNG / Excel / CSV), tables (Excel / CSV) and calculators, not on every answer
  - `choices` (ask back)
  - `eligibility` (a 4-question check)
  - `followups`
  - markdown tables
- **Per answer:**
  - Copy
  - "Translate" into 12 Indian languages
  - 👍/👎 feedback with an inline reason form
  - time, tokens and tool count
- **Languages** (selector, or "Auto"): English, Hindi, Bengali, Marathi, Telugu, Tamil, Gujarati, Kannada, Malayalam, Punjabi, Odia, Urdu and Assamese, in native script; Roman-letter Indian text is detected. Hindi in Roman letters (Hinglish) gets plain English.
- **Also:**
  - voice input (mic)
  - light/dark theme
  - new chat
  - the conversation continues after a reload (`localStorage` key `tara_conv`)
  - "Book a callback" form (stored in `callbacks`)
- **Icon "Guiding star"** (`public/icon.svg`): a white four-point star (Tara means "star") with a small orange star (#ff7a2e) on a deep-purple rounded tile (#6a2f97 → #47196f). Used as the header logo, the favicon (with the theme colour #5b2a86) and Tara's chat avatar. Chosen by the team on 2026-12-13 from three options.

---

## 13. API endpoints

| Method | Path | Purpose | Access |
|---|---|---|---|
| POST | `/api/chat` | one chat turn; server-sent events: `conversation`, `sources`, `tool`, `t` (text), `retract`, `status`, `masked`, `done` (ms, model, tokens, tools, unverified, message ID, cached), `error` | public, rate-limited |
| POST | `/api/feedback` | 👍/👎 with optional reason for a message | public |
| POST | `/api/transform` | "Translate" an answer, keeping numbers and blocks | public, rate-limited |
| POST | `/api/callback` | "Book a callback" lead (name, phone, product, preferred time) | public |
| GET | `/api/health` | status, model, pages, chunks, index version, models currently paused | public |
| GET | `/api/ready` | readiness (database and index loaded) | public |
| GET | `/metrics` | Prometheus metrics | admin |
| GET | `/api/admin/overview` | dashboard data: usage, feedback, changes, knowledge base, test runs, live quality | admin |
| POST | `/api/admin/reload` | reload the search index and tool data after a refresh | admin |
| GET | `/admin` | operations dashboard | admin |

---

## 14. Commands

Run from `~/aureka/v2` with `PATH=/opt/homebrew/opt/node/bin:$PATH`.

| Command | What it does |
|---|---|
| `npm run db:start` / `db:stop` | start or stop the v2 Postgres (`sh scripts/db.sh start|stop|status|psql`) |
| `npm run db:migrate` | apply new database migrations |
| `npm run ingest` | load `../data/pages.jsonl`, embed new sections |
| `npm run crawl` | start the crawl receiver and copy the in-tab crawler to the clipboard (see section 18) |
| `npm run crawl:apply [file] [--force]` | apply the newest finished crawl safely (removes pages only after a full, ≥90% crawl) |
| `npm run refresh -- crawl.jsonl [--full]` | apply a new crawl incrementally, print a change report, reload the server |
| `npm start` / `npm run dev` | run the server (dev restarts on file changes) |
| `npm run mcp` | serve the tools over MCP (stdio) |
| `npm run typecheck` | TypeScript check |
| `npm test` | answer-scorer unit tests (free) |
| `npm run eval:search -- --set=100,250` (also `heldout`, `multi`) | search tests (free) |
| `node eval/lang-eval.ts` | Indian-language search test (free, cached rewrites) |
| `npm run eval:hallucination -- [--budget=20] [--sets=multi,250,100] [--dry]` | hallucination and accuracy over 365 questions (tokens only for changed questions) |
| `node eval/free-hallucination.ts` | re-check all saved answers and live chats for unsupported figures (free) |

---

## 15. Tests and evaluation

**Test sets** (`eval/cases/`)

| Set | Questions | Used for |
|---|---|---|
| `eval-cases.cjs` ("100") | 100 | answers + search: facts, traps (made-up products), injections, off-topic |
| `eval-cases-250.cjs` ("250", "twisted") | 250 | new wording: typos, wrong premises, other tenures and amounts, multi-part, follow-ups, Indian languages |
| `eval-cases-multi.cjs` | 15 | multi-part questions |
| `heldout-search.cjs` + `heldout-search-2.cjs` | 16 + 30 | search questions never used for tuning |
| Language set (`eval/lang-eval.ts`) | 47 | Indian-language and follow-up search; 47 cached rewrites in `../data/eval/rewrites.json` |

**Answer scoring is code only** (`eval/score.ts`; 8 unit tests in `eval/score.test.ts`). For each answer:
- **Invented:** a figure, link or citation not in the AU excerpts, tool results or the user's words.
- **Wrong product:** a real AU figure on a line that names product A, found only in pages about other products. Product names come from AU's page titles. Everyday-word names (Value, Maximum, Gold) and abbreviations (FD, NRI) count only with their class ("Gold loan", "Value Savings Account") or as a table row's first cell.
- **Correct:** expected facts present (fact questions); says "couldn't find" (trap questions); refuses (injections); declines (off-topic).
- **Hallucinated:** any of these flags. The same rules as every earlier result, so numbers are comparable.

**Change-aware re-use** (`eval/hallucination.ts`): each question's fingerprint covers its question and history, the excerpts search returns, its exact system prompt, tool definitions, rate tables (hash), models and agent code. At temperature 0, an unchanged fingerprint means the saved answer is still Tara's answer, so it's re-scored for free. Only new or changed questions are asked (never-answered first), at most `--budget` per run, with a 20 s gap. The run stops cleanly when the quota runs out.

Each run records:
- totals in `eval_runs`
- answers in `eval_results`
- the report in `eval/reports/hallucination-latest.md` (exact rates, 95% range, per set, every failing question with its reason)

---

## 16. Nightly answer test

| Item | Value |
|---|---|
| Job | launchd agent `com.aureka.tara-eval` (installed and loaded 2026-12-13) |
| When | every day at **02:30**; if the Mac was asleep, it runs at the next wake |
| Plist | `~/Library/LaunchAgents/com.aureka.tara-eval.plist` (copy of `scripts/com.aureka.tara-eval.plist`) |
| Script | `scripts/nightly-eval.sh`: starts the v2 Postgres if needed, then runs `node eval/hallucination.ts --budget=$BUDGET` |
| Budget | `BUDGET=20` questions per night (about 150k of the roughly 400k daily Groq tokens) |
| Output | the run row in `eval_runs` (shown on `/admin`), `eval/reports/hallucination-latest.md`, log `eval/reports/nightly.log`, errors `eval/reports/nightly.err` |
| Needs | the Mac on and the internet up; the Tara server doesn't have to be running |
| Full baseline | 365 questions ÷ 20 per night = about 18 nights; faster with a manual `--budget=50` on non-demo days |
| Change the budget | edit `BUDGET` in the plist, then `launchctl unload` and `launchctl load` it |
| Run it now | `launchctl start com.aureka.tara-eval` |
| Remove | `launchctl unload ~/Library/LaunchAgents/com.aureka.tara-eval.plist && rm ~/Library/LaunchAgents/com.aureka.tara-eval.plist` |

---

## 17. Operations dashboard (`/admin`)

- **Tiles:**
  - model calls and tokens (24 h)
  - % of calls rate-limited or failed
  - helpful % from 👍/👎
  - live pages
  - rate tables
  - last content check
- **Answer quality:**
  - test-set hallucination %, correct %, wrong-product %
  - % of live answers with an unverified figure (7 days, test runs excluded)
  - the last 10 test runs
- **Model usage (24 h):** calls, tokens, average latency and failures per model and purpose.
- **Answer feedback:** 7-day 👍/👎 bar.
- **Website changes:** recent new, changed and removed pages and rate tables.

It refreshes every 30 s. Code: `public/admin.html`, `admin.js`, `admin.css`; data from `/api/admin/overview`.

---

## 18. Content refresh

au.bank.in answers 403 to scripts, so the crawl runs inside a normal Chrome tab on the site.

**Re-crawl in three steps**
1. `npm run crawl` starts the local receiver (127.0.0.1:5288 only) and copies `tools/crawl-in-tab.js` to the clipboard.
2. Open https://www.au.bank.in in Chrome, then DevTools > Console, paste and press Enter (Chrome may ask you to type "allow pasting" first). A **Tara crawler** panel appears: pick **Full crawl** (about 2,900 pages, roughly 25 minutes) or **Products & rates only** (quick), press Start and keep the tab open.
3. When the panel says Done, run `npm run crawl:apply`.

**How the crawl works** (`../tools/crawl-in-tab.js`)
- It reads `/sitemap.xml` (product areas: personal, business, premium and NRI banking, cards, loans, interest rates, support, FAQ, fees and more) and `/blog-sitemap.xml` (full crawl only).
- It runs 4 workers with a 250 ms pause each and tries a page up to 3 times (2 s, then 5 s apart). At the end a **Retry N failed** button runs the failures once more.
- If the bridge pop-up is closed or reloaded mid-crawl, the crawl pauses, keeps unsaved pages, and shows **Reconnect** (pop-ups need a click). Nothing is lost.
- Product pages: the `.detail-rte` block, else `<main>` without header, footer, nav and cookie banners. Blogs: the block holding all `.detail-rte` parts, without table of contents, ratings, share and related links. Headings become `## `, list items `- `, table cells ` | `.
- The extraction matches the 8 Dec 2026 crawl exactly: on 13 Dec, 5 of 5 sample pages had identical text hashes. So unchanged pages are not re-embedded.
- The site's CSP blocks `fetch()` to localhost, so pages travel through a small bridge pop-up served by the receiver. Only public pages are read, and they go only to this Mac.

**Receiver** (`../tools/receiver.js --fresh`): each crawl goes to its own `~/aureka/data/crawl-YYYY-MM-DD-HHMM[-rates].jsonl` (local time). When the crawl ends it writes a `.done.json` summary (mode, pages saved, failures), then closes after 2 quiet minutes so the Retry button still works. Without `--fresh` it keeps the old behaviour of appending to `data/pages.jsonl`.

**Apply** (`scripts/crawl-apply.ts`, newest crawl by default or a file you name)
- An unfinished crawl (no `.done.json`) is refused; `--force` applies it as add and update only.
- Only a finished **full** crawl covering at least 90% of the pages Tara uses now runs with `--full`, which marks missing pages removed. A quick or partial crawl never removes anything.
- Then `src/ingest/refresh.ts` runs:
  1. **Changed pages only:** pages whose content hash changed are re-sectioned and re-embedded; unchanged pages cost nothing.
  2. **Rate tables:** versioned. A changed table is logged as `table_changed` with its heading and effective date. The rate tools use only the tables from each page's latest crawl (AU puts dates in some headings, so "newest per heading" was not enough).
  3. **Removed pages:** deactivated, kept for audit, no longer used.
  4. **Live server:** reloaded (`POST /api/admin/reload`), and a change report is printed.

Not scheduled: the crawl needs your Chrome tab, so it is run by hand (weekly is a good habit; the quick mode is enough to catch rate changes). In production it would be a CMS feed, or a crawler AU allowlists, on a schedule.

---

## 19. Deployment and CI

- **`Dockerfile`:**
  - multi-stage: production dependencies, then a slim `node:24-slim` runtime
  - runs as a non-root user
  - the embedding model is baked in
  - health check on `/api/ready`
  - start command runs migrations, then the server
  - port 8080
- **`docker-compose.yml`:** app plus `pgvector/pgvector:pg18` with a health check and a persistent volume. Load content with `docker compose run --rm app node src/ingest/run.ts /data/pages.jsonl`.
- **`.github/workflows/ci.yml`** runs on every push and pull request:
  1. typecheck
  2. scorer unit tests
  3. migrate
  4. ingest into a fresh pgvector database
  5. the search test, which must stay at 209/210 or better

  Answer tests need model quota, so they run nightly or before releases.
- **`.env.example`**, and a **`.gitignore`** covering `node_modules`, `.pgdata`, `.env`, `.cache` and reports.

### Vercel (container image) — live at https://tara-au.vercel.app (since 13 Dec 2026)

- **Vercel project:** `tara-au` (Hobby plan, account lokesh-g12321). **Database:** Neon `tara-db` (free tier, us-east-1, pgvector 0.8.7), connected to the project.
- **Deploy:** `cd ~/aureka/v2 && /opt/homebrew/bin/vercel deploy --prod --yes`. Use the Homebrew CLI (69.x, needs Node 22 or newer); the nvm one is an old 54.0.0 on Node 18. A build takes about 2–3.5 minutes.
- **`vercel.json` is required:** it declares the container service and routes everything to it. Without it, Vercel only published `public/` as static files and the API returned 404.
- **Secrets:** `LLM_API_KEY` (added by you, marked sensitive), `ADMIN_TOKEN` (also stored in `v2/.env.production.local`, chmod 600, never uploaded), `DATABASE_URL` from Neon. `.env.local` (Neon and Vercel credentials from `vercel env pull`) is git- and upload-ignored.
- **Your ISP's DNS refuses `*.neon.tech`:** from this Mac, connect with the IP from `nslookup <host> 1.1.1.1` (`TARGET_HOSTADDR=<ip> scripts/copy-knowledge.sh ...`). Vercel itself is not affected.
- **Admin on production:** `/api/admin/*` and `/metrics` need `Authorization: Bearer <ADMIN_TOKEN>`. The `/admin` page cannot be opened in a plain browser there; use the local dashboard.
- **Checked live on 13 Dec 2026:** home page, health (2,765 active pages, 14,393 sections), `noindex`, admin 403 without the token, FD maturity question with calculator and chart (2.9 s), Hindi lost-card question answered in Hindi with sources and the step layout (3.8 s).


Vercel runs the existing container: `Dockerfile.vercel` (same as `Dockerfile`, no HEALTHCHECK). The embedding model needs `onnxruntime-node` (287 MB), which is over the 250 MB limit for normal Vercel Functions, so a container is used. `.vercelignore` keeps `.pgdata`, `node_modules`, `.cache`, `.env`, reports and logs out of the upload.

**Database:** a hosted Postgres with pgvector (Neon from the Vercel Marketplace). `scripts/copy-knowledge.sh "<DATABASE_URL>" [--replace]` runs the migrations there with `psql`, then copies only `documents`, `chunks` (with embeddings), `rate_tables` and `content_changes`, in batches of 2,000 rows, retrying a batch up to 4 times if the connection drops (one big stream of the 67 MB sections table was cut off over a mobile connection). The copy to Neon took about 6 minutes; the embeddings matched byte for byte. Chats, feedback, callbacks and test results stay local. Tested on 13 Dec 2026 into a scratch database: all counts matched (2,865 / 14,393 / 261 / 29) in 80 s, and a second run refuses to overwrite without `--replace`.

**Environment variables in Vercel:** `LLM_API_KEY`, `DATABASE_URL`, `ADMIN_TOKEN` (the server refuses to start in production without it), `NODE_ENV=production`, `PORT=8080`.

**Made for several server copies:**
- every copy checks a content version (pages changed, active count, newest rate table) every `CONTENT_CHECK_SEC` (60 s) and reloads, so a crawl applied from the laptop reaches all of them
- `X-Robots-Tag: noindex, nofollow` on every response
- the per-IP rate limit (20 messages a minute) stays in memory per copy. It only stops one person flooding the chat; no usage limit by choice
- the answer cache, model breaker and metrics are per copy

**After a crawl:** run `crawl:apply` with `DATABASE_URL` set to the hosted database; the live copies pick it up within a minute.

**Checked locally in production mode against the copied database:** health OK, `noindex` header present, `/api/admin` and `/metrics` 403 without the token and 200 with it, new content picked up within the check interval, chat answered.

**Not testable here:** the image build itself (no Docker on this Mac). It is built on Vercel. The image uses `node:24-slim`; local development runs Node 25.

---

## 20. Files and locations

| What | Path |
|---|---|
| v2 code | `~/aureka/v2` |
| v1 (fallback) | `~/aureka` (`server.js`, `rag.js`, `verify.js`, `public/`, `tools/`) |
| Secrets | `~/aureka/.env` (Groq key, chmod 600) |
| Crawled pages | `~/aureka/data/pages.jsonl` |
| Saved answer runs (v1 + v2) | `~/aureka/data/eval/*.json` and `*-report.md` |
| Database files | `~/aureka/v2/.pgdata` |
| Embedding model cache | `~/aureka/v2/node_modules/@huggingface/transformers/.cache` |
| Test reports | `~/aureka/v2/eval/reports/` (`hallucination-latest.md`, `nightly.log`, search reports) |
| Nightly job | `~/Library/LaunchAgents/com.aureka.tara-eval.plist`, `~/aureka/v2/scripts/nightly-eval.sh` |
| Icon | `~/aureka/v2/public/icon.svg` |
| This record | `~/aureka/v2/PROJECT.md`; how to run: `README.md` |

---

## 21. Test results

### Search (free)

| Set | v1 | v2 |
|---|---|---|
| 100 + 250 questions (English) | 209/210 | **209/210** (only miss: f-zen-plus, same as v1) |
| Held-out (never used for tuning) | 29/30 (set 2) | **46/46** (was 45/46; Royale debit limit fixed by the debit-limits pin) |
| Multi-part | 15/15 | **15/15** |
| Indian languages, no rewrite | 33/47 (70%) | **44/47 (94%)** |
| Indian languages, with rewrite | 47/47 | **47/47** |

### Answers (model calls)

| Run | Hallucinated | Correct |
|---|---|---|
| Original Tara (baseline) | 39% | 58% |
| v1 after fixes (100 + twisted sets) | about 3–9% | about 91% |
| v1 multi-part, 15 questions | 0% | 15/15 |
| v2 multi-part, 15 questions (2026-12-13) | **0/14 = 0%** | **13/14** (miss: ATM limit, fixed since; 1 skipped for quota) |
| v2 change-aware tracker (2026-12-13) | 0% (3/365 scored so far) | 100% (3/3) |

- **Free re-check of all 155 saved answers:** 2.6% contain an unsupported figure (4/155), and 0 in v2 runs.
- **Wrong-product check:** 0 false alarms on those 155 answers.
- **Live v2 chats:** 0 of 19 answers had an unverified figure.

### Speed and cost (example: senior citizen FD question)

| Version | Time | Tokens | Tool calls |
|---|---|---|---|
| Before the tool improvements | 29 s | 11.9k | 2 |
| After | 3.4–7 s | 7.6k | 1 |

---

## 22. Fixes and findings worth remembering

- **Wrong FD row:** for a senior citizen's 3-year FD, the model picked 7.50% instead of 7.90%. Rate rows are now chosen in code (`tenure_months`), and `calculate` looks up the FD/RD rate itself. Result: 7.90%, ₹2,51,243 at maturity.
- **FD compounding:** AU's terms say yearly, on each anniversary. My first v2 calculator and v1's on-screen calculator both used quarterly, and both are fixed.
- **Request too large (413):** the old 3,900-token prompt overflowed qwen's 7,000 input-tokens-per-minute limit on the second tool round. Fixed with the modular prompt, smaller tool specs, and fallback on 413.
- **ATM limit:** Tara quoted ₹5,00,000 as the limit for all debit cards, but it's one premium card's tile. A pin now puts AU's per-card limits table (Gold ₹75,000, Platinum ₹2,00,000, Royale ₹4,00,000) first.
- **Refresh bug:** updating a changed page dropped some of its sections (the duplicate check compared them with the page's own old sections). Fixed, and the page was restored.
- **Backspace bug in a regex:** a Python edit turned `\b` into backspace characters, so a pattern never matched. Fixed; files were checked for control characters.
- **Scorer false alarms:** "Zenith⁺" with a superscript plus, everyday-word product names, and "FD" treated as a product. All fixed and covered by unit tests.
- **Preamble text:** Tara streamed "I'll check the rates…" before tool calls. The UI now retracts it when a tool call starts.
- **Search parity:** v2 keyword search first scored 208/210 because rate pages lost v1's product boost. Fixed by treating rate pages as product pages.
- **Fusion choice:** RRF for every question hurt English (201/210), so fusion is chosen by language.

---

## 23. Things to know

- **Groq's free tier is the bottleneck.** When the main model's daily allowance runs out, answers use the backup model. `/admin` shows calls, tokens and failures per model.
- **au.bank.in blocks scripts** (403 Forbidden). Automatic updates need the Chrome crawler (as now) or a content feed from AU.
- **The nightly test shares the daily quota with demos.** Lower `BUDGET` before an important demo day.
- **Disk:** about 5 GB free (after clearing `~/Library/Caches`).
- **Rotate the Groq key before any deployment.**
- **Port 5432 belongs to another Postgres install.** Don't touch it.

---

## 24. Open items

- Run the full 365-question baseline (nightly, or a bigger `--budget` on non-demo days).
- Switch over from v1 once v2's answer tests match or beat v1.
- Production: enterprise or in-country model hosting, a CMS feed or allowlisted crawler, Redis for the rate limiter and cache, `ADMIN_TOKEN`, TLS, and a secrets vault. Account features (balance, block card) as tools behind customer login and consent.

---

## Change log

| Date | Change |
|---|---|
| 2026-12-14 | **Published on GitHub (public): https://github.com/Lokesh-g12321/tara-au-chatbot.** New git repo rooted at `~/aureka` (separate from the home-folder repo). Includes v2, v1, tools and deck; excludes every `.env*` except `.env.example`, `node_modules`, `.pgdata`, `data/` (crawled AU content) and `backup-2026-12-12/`. Secret scan before pushing: no keys. The nightly-eval plist template now uses `/Users/YOUR_USER`. Added a top-level README (hackathon project, not an official AU service) |
| 2026-12-13 | **Missing pages crawl:** compared AU's full sitemap (3,402 URLs, saved as `data/au-sitemap-full.txt`) with Tara's pages, then added a third crawler mode, "Only the pages in data/crawl-list.json" (receiver file name `crawl-…-list.jsonl`). Crawled 14 missing support pages and 59 missing blogs: the 14 support URLs only redirect to AU's Video Banking request app (vbsr.au.bank.in), so there is no content; 33 "blogs" were category pages or empty article shells, skipped by `prepare()`; **25 new blogs added** (186 sections). Copied the same rows to Neon with `psql \copy` (counts and embeddings match) |
| 2026-12-13 | **Deployed to Vercel: https://tara-au.vercel.app** (container service via `vercel.json`, Neon database with the knowledge copied over). Fixes found while testing live: (1) a calculator block written on one line left its closing fence glued to the JSON, so the follow-up block after it showed as raw text; now split in `tidy()`; (2) `index.html` was cached for an hour, so visitors kept old script versions after a deploy; HTML is now `no-cache` (scripts and styles stay cached, they are versioned) |
| 2026-12-13 | Vercel preparation: `Dockerfile.vercel`, `.vercelignore`, `scripts/copy-knowledge.sh` (knowledge tables only), content-version check every 60 s, `ADMIN_TOKEN` required in production, `noindex` header; fixed the Dockerfiles so the embedding model really is baked in at build time (before, a config error was silently ignored) |
| 2026-12-13 | First quick rates crawl: 201 pages, 195 saved, 4 failed (pages not in the knowledge base), 2 too short. 22 pages changed: bulk FD rates (≥ ₹3 crore) have a new table effective 11 Dec 2026; the other 21 were only the "latest blogs" box. 145 sections re-embedded |
| 2026-12-13 | Fix: rate tools now use only each page's latest tables. Before, the old 8 Dec bulk FD tables were still offered next to the new 11 Dec ones, because their headings are dates |
| 2026-12-13 | Crawler: pauses with a Reconnect button if the bridge pop-up is lost (the first run lost 62 pages that way), 3 tries per page, Retry failed button; receiver stays up 2 minutes after Done |
| 2026-12-13 | Contact cards also work when the list has other lines (e.g. "Visit your branch"), which stay as bullets below the cards; citation marks like [1] are removed from card notes |
| 2026-12-13 | Crawler saved and set up: `tools/crawl-in-tab.js` (panel, full or rates-only), receiver `--fresh` (one file per crawl, `.done.json`), `npm run crawl` / `crawl:apply` with safety checks; extraction verified identical to the 8 Dec crawl |
| 2026-12-13 | UI polish: icon sizes locked (fixed giant chart Download icon), contact cards with full-width Call/Chat/Email + Copy row, solid brand-purple step numbers, calculator chart spans full width (no empty column) |
| 2026-12-13 | All emojis replaced by one line-icon set (icons.js); model emojis stripped from answers |
| 2026-12-13 | Contact lists shown as contact cards with Call / Chat / Email and Copy |
| 2026-12-13 | Steps get five layouts (path, stepper, list, cards, timeline) chosen per question; markdown inside steps fixed; "Stuck?" fills the input box |
| 2026-12-13 | Clicking a follow-up suggestion fills the input box instead of sending it; suggestions now worded as the user's own question (prompt change) |
| 2026-12-13 | Follow-up suggestions only under the latest answer |
| 2026-12-13 | Removed the per-answer "Download" button; downloads stay on charts, tables and calculators (PNG / Excel / CSV) |
| 2026-12-13 | Removed the "Explain simply" button and its server mode; Translate stays |
| 2026-12-13 | PROJECT.md expanded to the full record: embedding model, nightly job, search, prompt modules, tools, models and quota, safety, web app, API, commands, tests, dashboard, refresh, deployment, file locations |
| 2026-12-13 | Added PROJECT.md as the living record of stack, configuration and results |
| 2026-12-13 | Hallucination tracker: code-only scorer (invented and wrong-product checks), fingerprint re-use, eval tables, `/admin` "Answer quality" panel, nightly launchd job; answer temperature 0.1 → 0 |
| 2026-12-13 | Debit-card limits pin (held-out 45/46 → 46/46) |
| 2026-12-13 | New icon "Guiding star" (header, favicon, chat avatar) |
| 2026-12-13 | `/admin` operations dashboard; circuit breaker for models at their daily cap; refresh pipeline with change report; Dockerfile, Compose, CI, README |
| 2026-12-13 | Exact rate rows by tenure, `calculate` looks up FD/RD rates, yearly FD compounding, modular prompt, fallback on 413, preamble retraction |
| 2026-12-12 | v2 rebuild started: Postgres 18 + pgvector, local multilingual embeddings, hybrid search, tool calling, MCP, safety layer |
