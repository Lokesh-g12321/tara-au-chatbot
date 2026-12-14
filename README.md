# Tara: AI banking assistant for AU Small Finance Bank

Built for the **AUreka hackathon (Theme 1)** by G Lokesh and Zarrar Peshimam.

> Hackathon project. Not an official AU Small Finance Bank product or service. Rates and answers come from the
> public au.bank.in website and should be confirmed with the bank.

**Live demo:** https://tara-au.vercel.app

Tara answers questions about AU Bank accounts, cards, deposits, loans and the AU 0101 app, in English, Hindi and
other Indian languages, with sources for every answer. It uses hybrid search (pgvector + full-text) over the bank's
public pages, live rate tables with an FD/RD calculator and charts, step-by-step guides, contact cards, and
safety checks that keep answers grounded and never ask for OTPs, passwords or card details.

## What's here

| Folder | What it is |
|---|---|
| [`v2/`](v2/) | **Tara v2, the main app.** Node + Fastify + Postgres/pgvector, multilingual e5 embeddings, Groq-hosted LLMs, eval suite, Docker/Vercel deploy. Start with [`v2/README.md`](v2/README.md); the full project record is [`v2/PROJECT.md`](v2/PROJECT.md). |
| `server.js`, `rag.js`, `public/` | Tara v1, the first prototype (in-memory search). |
| [`tools/`](tools/) | The au.bank.in crawler (runs inside a browser tab), its local receiver, and v1 eval scripts. |
| [`deck/`](deck/) | The idea deck. |

Crawled page data, the local database and all keys are not in this repository. See `v2/README.md` to build the
knowledge base yourself and `v2/.env.example` for the settings.
