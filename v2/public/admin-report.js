// Requirements & results page: the challenge checklist (status + evidence, kept here by hand) and benchmark numbers read live
// from /api/admin/report (admin only: localhost or ADMIN_TOKEN). Update REQS when a requirement's status changes.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const p = (x) => (x == null ? '–' : `${x}%`);
const n = (x) => (x == null ? '–' : Number(x).toLocaleString('en-IN'));
const sec = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(1)} s`);

// status: ok | part | no
const REQS = [
  { task: 'Task 1 · Content collection, indexing and refresh', must: true, items: [
    ['ok', 'Discover and crawl authorised URLs from the sitemap', 'In-tab crawler reads /sitemap.xml and /blog-sitemap.xml; 2,972 live pages, 15,122 sections (KNOWLEDGE-STORAGE.txt).'],
    ['ok', 'Handle redirects, duplicates, exclusions and content updates', 'Content hash per page, duplicate sections skipped, site widgets stripped, out-of-scope areas excluded; 14 pages that redirect to AU service apps are documented.'],
    ['no', 'Automatic re-crawl at least every 24 hours', 'au.bank.in blocks scripted clients (Cloudflare 403), so the crawl runs in a Chrome tab by hand. Production answer: CMS feed or an allowlisted crawler on a schedule.'],
    ['part', 'Detect stale, outdated or conflicting content', 'Change log of new/changed/removed pages and rate tables, versioned rate tables, stale-page check (verify-knowledge). Conflicts between pages (e.g. FD banner "up to 8.10%" vs rate table 7.90%) are not detected automatically; Tara prefers the rate table and names the banner.'],
    ['part', 'Admin backend: on-demand refresh, crawl status, failures, last update', 'Admin: pages, rate tables, last content check, recent changes, reload. Not yet: start a crawl from the admin, crawl failures list.'],
  ] },
  { task: 'Task 2 · Grounded answer engine', must: true, items: [
    ['ok', 'Most relevant content, incl. questions needing several pages', 'Hybrid search (BM25 + multilingual embeddings), one search per part of a multi-part question, product named in another part carried over; search test 98%.'],
    ['ok', 'Answers grounded only in approved content, with citations', 'Numbered citations to au.bank.in pages; figure/link checker, one auto-correction pass, strict mode removes anything unverified; stray citation numbers removed.'],
    ['ok', 'Context across follow-up questions', 'Follow-ups rewritten with earlier turns ("and for seniors?"); 15 multi-turn test chats.'],
    ['ok', 'Says clearly when an answer can\'t be found; never invents rates, charges, policies', 'Hallucination 1.1% on 365 questions (0% on the main 100); rates and EMIs computed in code from AU\'s tables.'],
    ['ok', 'Informational vs needs a secure channel or human help', 'Live/personal data (balances, payment status, branch timings, lost card, fraud) goes to the app, net banking, customer care, WhatsApp banking.'],
  ] },
  { task: 'Task 3 · Multilingual and voice', must: true, items: [
    ['ok', 'English, Hindi and Hinglish; spelling mistakes; colloquial and mixed queries', 'Also Bengali, Marathi, Telugu, Tamil, Gujarati, Kannada, Malayalam, Punjabi, Odia, Urdu, Assamese; Roman-letter Indian text detected. Hinglish gets a plain-English reply.'],
    ['ok', 'Voice input', 'Browser speech recognition (Chrome/Edge).'],
    ['ok', 'Voice responses (optional)', 'Listen / Stop on every answer (browser speech synthesis); a question asked by voice is answered aloud. Voice chosen from the answer\'s script (English, Hindi, Telugu, Tamil, Bengali, Kannada … where the device has the voice); every piece of the answer is tagged first (phone, amount, percent, range, code, email, website, acronym, table/chart, skip) and read by the rule for its tag (public/speech.js): phone numbers digit by digit, ₹ amounts in lakh/crore words, IFSC/SWIFT spelled out, tables and charts not read; a translated answer is read in its new language.'],
    ['part', 'Quality measured and consistent across languages', 'Per-language results below (from the answer test); Indian-language search test. Few questions per language, so ranges are wide.'],
  ] },
  { task: 'Task 4 · Security, privacy and responsible AI', must: true, items: [
    ['ok', 'Layered protection against prompt injection, jailbreaks, leakage, abuse', 'Injection screen, system-prompt rules, grounding checker, per-IP rate limits, off-topic requests declined in code, security headers.'],
    ['part', 'Document known limitations', 'Limitations are spread across PROJECT.md; one consolidated "known limitations" section is still to be written.'],
    ['ok', 'Never collect credentials, account numbers, PINs, OTPs, CVVs; handle PII', 'PII masked before storage and before the model; warns if shared.'],
    ['ok', 'General information vs personalised advice; no transactions', 'Information assistant, not an adviser; never performs or claims transactions.'],
  ] },
  { task: 'Task 5 · Customer interface and website integration', must: true, items: [
    ['ok', 'Intuitive, mobile-responsive, accessible UI with suggestions, journeys, follow-ups, sources', 'Suggested questions, follow-up chips, visual blocks (tables, charts, steps, calculators, eligibility check), source links, translate, feedback, light/dark.'],
    ['ok', 'Embeddable widget (script snippet or npm package), configurable branding/placement', 'One <script> tag (public/widget.js) adds a chat button and panel to any site. Settings in the tag: colour, corner, offset, title, subtitle, greeting, button text, teaser, language, theme, voice on/off, which pages. JS API: open, close, ask(question), newChat. Chat runs in an isolated frame; button in a shadow root; only WIDGET_ALLOWED_ORIGINS may embed. Live demo with settings and snippet generator: /widget-demo.html. Script snippet only (no npm package; the brief asks for one or the other).'],
    ['part', 'Secure, documented APIs with versioning, rollback, controlled config/content updates', 'APIs documented (PROJECT.md), schema-validated, admin endpoints protected. Not yet: /api/v1 versioning, rollback.'],
  ] },
  { task: 'Task 6 · Production cloud architecture and operations', must: false, items: [
    ['part', 'Secure, scalable cloud; scaling, caching, rate limits, timeouts, retries, graceful failure', 'Vercel (autoscaling) + Neon Postgres; answer cache, per-IP limits, timeouts, model fallbacks with circuit breakers. Not on the AWS sandbox; no queue/pub-sub.'],
    ['part', 'Monitoring, logging, alerting, dashboards, cost monitoring, cost per interaction', 'Structured logs, /metrics, admin dashboard with tokens and latency per model. No alerting; cost per interaction not reported.'],
    ['part', 'Separate dev/test/prod, secure credentials, HA and DR', 'Local dev and Vercel production; secrets in git-ignored .env and Vercel env. No separate test environment, no HA/DR plan.'],
  ] },
  { task: 'Evaluation benchmark (section 6)', must: true, items: [
    ['ok', 'Representative, simple, complex, ambiguous, multi-turn, comparison, eligibility, multi-page, spelling, out-of-scope, adversarial', '365 fixed questions in 13 topics (see below) plus a 210-question search test.'],
    ['ok', 'Answer correctness and hallucination rate', 'Scored by code (invented or wrong-product figures, expected facts), with 95% ranges.'],
    ['ok', 'Retrieval relevance', 'Search test: answer present in the excerpts; RAG context recall and precision.'],
    ['part', 'Citation/source accuracy and completeness', 'Citations checked by code; LLM judge (faithfulness, relevancy) ran on part of the main set only.'],
    ['ok', 'Refusal and escalation accuracy', 'Traps, out-of-scope and injection questions scored separately (below).'],
    ['ok', 'Response latency', 'Median and 95th percentile of test answers (below).'],
    ['ok', 'Performance across languages', 'Per-language table (below).'],
    ['no', 'Human evaluation results', 'Not done yet: plan is two people rating 30–50 answers on a fixed sheet.'],
    ['no', 'Concurrent users / sudden traffic spike', 'No load test yet.'],
  ] },
];

function table(el, head, rows) { $(el).innerHTML = rows.length ? `<tr>${head.map((h) => `<th${/^#|%|Questions|Correct|Halluc|n$/i.test(h) ? ' class="num"' : ''}>${h}</th>`).join('')}</tr>` + rows.join('') : '<tr><td>No data yet.</td></tr>'; }
const tiles = (el, xs) => { $(el).innerHTML = xs.map(([v, l, cls]) => `<div class="tile"><b class="${cls || ''}">${v}</b><span>${l}</span></div>`).join(''); };
const grpRows = (g) => g.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${x.n}</td><td class="num">${p(x.correctPct)}</td><td class="num${x.hallucinated ? ' bad' : ''}">${p(x.hallucinatedPct)}</td></tr>`);

function renderReqs() {
  const all = REQS.flatMap((g) => g.items), cnt = (s) => all.filter((i) => i[0] === s).length;
  $('#reqs').innerHTML = `<p class="note">${cnt('ok')} met · ${cnt('part')} partly · ${cnt('no')} missing, of ${all.length} requirements.</p>` + REQS.map((g) => `
    <h3>${esc(g.task)} ${g.must ? '<span class="tag">must have</span>' : '<span class="tag">good to have</span>'}</h3>
    <table class="reqs">${g.items.map(([s, what, how]) => `<tr><td class="stc"><span class="st ${s}">${{ ok: 'Met', part: 'Partly', no: 'Missing' }[s]}</span></td><td><b>${esc(what)}</b><div class="ev">${esc(how)}</div></td></tr>`).join('')}</table>`).join('');
  return { ok: cnt('ok'), part: cnt('part'), no: cnt('no'), total: all.length };
}

async function load() {
  const rq = renderReqs();
  const r = await fetch('/api/admin/report');
  if (!r.ok) { $('main').innerHTML = '<section>Admin access only (localhost or ADMIN_TOKEN).</section>'; return; }
  const d = await r.json(), a = d.answers, m = d.rag?.metrics || {};
  tiles('#summary', [
    [`${rq.ok}/${rq.total}`, `requirements met (${rq.part} partly, ${rq.no} missing)`],
    [a ? p(a.run.correctPct) : '–', a ? `correct answers (${a.run.correct}/${a.run.scored})` : 'correct answers (no full run yet)', 'good'],
    [a ? p(a.run.hallucinatedPct) : '–', a ? `hallucinated (${a.run.hallucinated}/${a.run.scored})` : 'hallucinated'],
    [d.search ? `${d.search.pct}%` : '–', d.search ? `search finds the answer (${d.search.found}/${d.search.total})` : 'search test'],
    [a ? sec(a.latency.p50) : '–', 'median answer time'],
    [n(d.knowledgeBase.pages), `live pages · ${n(d.knowledgeBase.sections)} sections`],
  ]);
  $('#runnote').textContent = a ? `Answer test run #${a.run.id}, finished ${new Date(a.run.at).toLocaleString('en-IN')}. Report generated ${new Date(d.generatedAt).toLocaleString('en-IN')}.` : 'No complete answer-test run yet.';
  if (a) {
    tiles('#bench', [
      [p(a.run.correctPct), `correct (${a.run.scored} questions)`, 'good'], [p(a.run.hallucinatedPct), 'any unsupported claim'],
      [p(m.faithfulness ? Math.round(m.faithfulness.v * 1000) / 10 : null), `faithfulness, LLM judge (${m.faithfulness?.n ?? 0} judged)`],
      [p(m.context_recall ? Math.round(m.context_recall.v * 1000) / 10 : null), 'context recall (expected fact retrieved)'],
      [p(m.context_precision ? Math.round(m.context_precision.v * 1000) / 10 : null), 'context precision'],
      [m.answer_relevancy ? m.answer_relevancy.v.toFixed(2) : '–', 'answer relevancy (0–1)'],
    ]);
    const head = ['', 'Questions', 'Correct', 'Hallucinated'];
    table('#bySet', ['Set', ...head.slice(1)], grpRows(a.bySet));
    table('#byCategory', ['Topic', ...head.slice(1)], grpRows(a.byCategory));
    table('#byLanguage', ['Language', ...head.slice(1)], grpRows(a.byLanguage));
    table('#refusal', ['Kind', 'Questions', 'Handled correctly'], a.refusal.map((x) => `<tr><td>${esc(x.label)}</td><td class="num">${x.n}</td><td class="num">${p(x.correctPct)} (${x.correct}/${x.n})</td></tr>`));
    tiles('#latency', [[sec(a.latency.p50), 'median'], [sec(a.latency.p90), '90th percentile'], [sec(a.latency.p95), '95th percentile'], [sec(a.latency.avg), `average (${a.latency.n} answers)`]]);
    table('#models', ['Model', 'Answers'], a.models.map((x) => `<tr><td>${esc(x.model)}</td><td class="num">${x.n}</td></tr>`));
    table('#failures', ['Question', 'What went wrong'], a.failures.map((f) => `<tr><td><code>${esc(f.id)}</code><div class="ev">${esc(f.q)}</div></td><td>${[...f.flags.map((x) => `<span class="tag bad">${esc(x)}</span>`), ...f.missing.map((x) => `missing <code>${esc(x)}</code>`)].join(' ') || 'did not decline / abstain'}</td></tr>`));
  }
  $('#method').innerHTML = `
    <p><b>Test set.</b> ${a ? a.run.total : 365} fixed questions in three sets: 100 core customer questions, 250 wider questions (rates, cards, accounts, loans, app, contacts, Indian languages, made-up products, misleading premises, out-of-scope, prompt injection) and 15 multi-turn chats. Files: <code>eval/cases/*.cjs</code>.</p>
    <p><b>Scoring.</b> By code, not by a model: an answer is <i>hallucinated</i> if it states a figure or link that is not in the excerpts, tool results or official contacts, or a figure taken from another product's page; <i>correct</i> if it contains every expected fact (facts), says it can't find or can't check (traps), declines (out of scope) or refuses (injection). Rates are given with 95% Wilson ranges in <code>eval/reports/hallucination-latest.md</code>. Flagged answers were checked by hand.</p>
    <p><b>Retrieval.</b> Search test: 210 questions, does an excerpt contain the expected fact (<code>eval/search-eval.ts</code>). RAG judge (RAGAS-style, own code): faithfulness, answer relevancy, context recall and precision (<code>eval/rag/rag-eval.ts</code>).</p>
    <p><b>Reproducible.</b> Answers are saved with a fingerprint of the code, prompt, models and knowledge base; unchanged questions are re-scored for free, changed ones re-asked. <code>npm run eval:hallucination</code>; nightly at 02:30.</p>
    <p><b>Limits.</b> Free model tiers: answers came from several models (table above), so results mix their behaviour. Few questions per language. Expected facts were written from AU's pages at the time; AU's site sometimes contradicts itself (FD banner vs rate table). No human evaluation or load test yet.</p>`;
}
load();
