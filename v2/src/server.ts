// Tara API + web app. Fastify: schema-validated routes, security headers, per-IP rate limits, SSE streaming,
// health/readiness probes, Prometheus metrics, admin endpoints, graceful shutdown.
import Fastify, { type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import helmet from '@fastify/helmet';
import { z } from 'zod';
import { join } from 'node:path';
import { config, ROOT } from './config.ts';
import { pool, q } from './db/pool.ts';
import { log } from './obs/log.ts';
import { render as metrics, inc } from './obs/metrics.ts';
import { loadIndex, stats, indexVersion } from './retrieval/hybrid.ts';
import { benchmarkReport } from './obs/report.ts';
import { warmEmbedder } from './retrieval/embed.ts';
import { loadToolData } from './agent/tools.ts';
import { answerTurn, LANGS } from './agent/agent.ts';
import { complete, modelStatus } from './llm/gateway.ts';
import { maskPII } from './safety/pii.ts';

const app = Fastify({ loggerInstance: log, bodyLimit: 100_000, trustProxy: true, disableRequestLogging: true });

await app.register(helmet, {
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
    connectSrc: ["'self'"], frameSrc: ["'self'", 'https://maps.google.com', 'https://www.google.com'], mediaSrc: ["'self'", 'blob:'],
  } },
  crossOriginEmbedderPolicy: false,
});
// Scripts and styles are versioned (?v=N in index.html), so they can be cached; HTML must always be re-checked,
// otherwise visitors keep an old index.html (and old script versions) for up to an hour after a deploy.
await app.register(fastifyStatic, {
  root: join(ROOT, 'public'), maxAge: config.NODE_ENV === 'production' ? '1h' : 0,
  setHeaders: (res, path) => { if (path.endsWith('.html')) res.header('Cache-Control', 'no-cache'); },
});

// ---- per-IP sliding-window rate limit (per server copy; only stops one person flooding the chat) ----
const hits = new Map<string, number[]>();
function limited(req: FastifyRequest, max = config.RATE_LIMIT_PER_MIN): boolean {
  const now = Date.now(), arr = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  arr.push(now); hits.set(req.ip, arr);
  if (hits.size > 10_000) hits.clear();
  return arr.length > max;
}

// Review / prototype deployments should not show up in search engines.
app.addHook('onSend', async (_req, reply) => { reply.header('X-Robots-Tag', 'noindex, nofollow'); });

// ---- website widget (public/widget.js) ----
// Only the chat page may be shown inside another site (in the widget's iframe), and only on WIDGET_ALLOWED_ORIGINS;
// admin pages and everything else keep helmet's same-origin framing rule. widget.js itself may be loaded by any site.
const embedders = config.WIDGET_ALLOWED_ORIGINS.split(/[\s,]+/).filter(Boolean);
app.addHook('onSend', async (req, reply, payload) => {
  const path = req.url.split('?')[0];
  if (path === '/' || path === '/index.html') {
    const csp = String(reply.getHeader('content-security-policy') || '');
    reply.header('content-security-policy', csp.replace(/frame-ancestors [^;]*/, `frame-ancestors 'self' ${embedders.join(' ')}`));
    reply.removeHeader('x-frame-options');
  } else if (path === '/widget.js' || path === '/icon.svg') {
    reply.header('cross-origin-resource-policy', 'cross-origin');
    reply.header('cache-control', 'public, max-age=300'); // short: sites pick up widget fixes within minutes
  }
  return payload;
});

const isAdmin = (req: FastifyRequest) => config.ADMIN_TOKEN ? req.headers.authorization === `Bearer ${config.ADMIN_TOKEN}` : ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip);

// ---- chat (Server-Sent Events) ----
const ChatBody = z.object({
  conversationId: z.string().max(40).optional(),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) })).min(1).max(40),
  lang: z.string().max(8).default('auto'),
  channel: z.enum(['web', 'app', 'whatsapp', 'ivr', 'api']).default('web'),
  debug: z.boolean().optional(),
});
app.post('/api/chat', async (req, reply) => {
  if (limited(req)) { inc('tara_rate_limited_total'); return reply.code(429).send({ error: 'Too many requests, wait a minute.' }); }
  const body = ChatBody.safeParse(req.body);
  if (!body.success || body.data.messages[body.data.messages.length - 1].role !== 'user') return reply.code(400).send({ error: 'Invalid request' });
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());
  const send = (e: object) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`); };
  try { await answerTurn({ ...body.data, ip: req.ip }, send, ctrl.signal); }
  catch (e) { log.error({ err: (e as Error).message }, 'chat failed'); send({ error: 'Something went wrong. Please try again.' }); }
  res.end();
});

// ---- feedback (thumbs up / down on an answer) ----
const FeedbackBody = z.object({ message: z.string().uuid(), rating: z.union([z.literal(1), z.literal(-1)]), reason: z.string().max(500).optional() });
app.post('/api/feedback', async (req, reply) => {
  if (limited(req, 60)) return reply.code(429).send({ error: 'Too many requests' });
  const b = FeedbackBody.safeParse(req.body);
  if (!b.success) return reply.code(400).send({ error: 'Invalid feedback' });
  await q('insert into feedback(message_id, rating, reason) values ($1,$2,$3)', [b.data.message, b.data.rating, b.data.reason ? maskPII(b.data.reason).text : null]);
  inc('tara_feedback_total', { rating: String(b.data.rating) });
  return { ok: true };
});

// ---- rewrite an answer in simpler words / translate it (charts and calculators are kept byte-for-byte) ----
const TransformBody = z.object({ text: z.string().min(1).max(8000), mode: z.literal('translate'), lang: z.string().optional() });
app.post('/api/transform', async (req, reply) => {
  if (limited(req)) return reply.code(429).send({ error: 'Too many requests, wait a minute.' });
  const b = TransformBody.safeParse(req.body);
  if (!b.success || !LANGS[b.data.lang || '']) return reply.code(400).send({ error: 'Nothing to rewrite.' });
  const blocks: string[] = [];
  const prose = b.data.text.replace(/```[\s\S]*?```/g, (m) => { blocks.push(m); return `\n⟦${blocks.length - 1}⟧\n`; });
  const task = `Translate this answer from a bank assistant into ${LANGS[b.data.lang!]}. Use natural, everyday wording a customer would use.`;
  const rules = ' Keep every number, ₹ amount, %, date, product name, URL and citation like [1] exactly as written. Keep the markdown (bold, lists, tables). Lines like ⟦0⟧ are placeholders for charts: keep each one exactly, on its own line, in the same place. Output only the rewritten answer.';
  let out = await complete([{ role: 'system', content: task + rules }, { role: 'user', content: prose }], { purpose: 'transform', maxTokens: 1800, timeoutMs: 30_000, temperature: 0.2 });
  if (!out) return reply.code(503).send({ error: 'Tara is getting a lot of questions right now. Please try again in a minute.' });
  const used = new Set<number>();
  out = out.replace(/⟦(\d+)⟧/g, (_, i) => { used.add(+i); return blocks[+i] || ''; });
  blocks.forEach((blk, i) => { if (!used.has(i)) out += '\n\n' + blk; });
  return { text: out };
});

// ---- "Book a callback" lead capture (stored; a CRM webhook would forward it in production) ----
const CallbackBody = z.object({ name: z.string().trim().min(1).max(60), phone: z.string().max(20), product: z.string().max(80).optional(), preferred: z.string().max(40).optional(), consent: z.literal(true) });
app.post('/api/callback', async (req, reply) => {
  if (limited(req, 5)) return reply.code(429).send({ error: 'Too many requests, wait a minute.' });
  const b = CallbackBody.safeParse(req.body);
  if (!b.success) return reply.code(400).send({ error: 'Please enter your name, a valid mobile number and agree to be contacted.' });
  const phone = b.data.phone.replace(/[\s-]/g, '').replace(/^(\+91|0)/, '');
  if (!/^[6-9]\d{9}$/.test(phone)) return reply.code(400).send({ error: 'Please enter a valid 10-digit mobile number.' });
  await q('insert into callbacks(name, phone, product, preferred, consent) values ($1,$2,$3,$4,true)', [b.data.name.replace(/[<>\u0000-\u001f]/g, ''), phone, b.data.product || null, b.data.preferred || null]);
  inc('tara_callbacks_total');
  return { ok: true, message: 'Thanks! An AU Bank representative will call you back.' };
});

// ---- probes & metrics ----
app.get('/api/health', async () => ({ ok: true, model: config.LLM_MODEL, ...stats(), index: indexVersion(), modelsPaused: modelStatus() }));
app.get('/api/ready', async (_req, reply) => {
  try { await q('select 1'); return { ready: true }; } catch { return reply.code(503).send({ ready: false }); }
});
app.get('/metrics', async (req, reply) => { if (!isAdmin(req)) return reply.code(403).send(); reply.type('text/plain; version=0.0.4').send(metrics()); });

// ---- admin: knowledge-base changes, usage, feedback; reload after a refresh ----
app.get('/api/admin/overview', async (req, reply) => {
  if (!isAdmin(req)) return reply.code(403).send({ error: 'forbidden' });
  const [usage, fb, changes, kb, evalRuns, live] = await Promise.all([
    q(`select model, purpose, count(*)::int calls, sum(prompt_tokens + completion_tokens)::int tokens, round(avg(latency_ms))::int avg_ms, count(*) filter (where not ok)::int failed
       from llm_calls where at > now() - interval '24 hours' group by 1, 2 order by tokens desc nulls last`),
    q(`select rating, count(*)::int from feedback where created_at > now() - interval '7 days' group by 1`),
    q(`select kind, url, detail, detected_at from content_changes order by detected_at desc limit 50`),
    q(`select (select count(*) from documents where active)::int pages, (select count(*) from chunks)::int chunks, (select count(*) from rate_tables)::int tables, (select max(checked_at) from documents) last_check`),
    q(`select id, started_at, finished_at, total, scored, model_calls, hallucinated, wrong_product, correct from eval_runs where finished_at is not null order by id desc limit 10`),
    // real customer answers (test runs excluded) whose figures the checker could not find in AU's pages
    q(`select count(*)::int answers, count(*) filter (where jsonb_array_length(coalesce(m.meta->'unverified'->'figures', '[]')) + jsonb_array_length(coalesce(m.meta->'unverified'->'urls', '[]')) > 0)::int unverified
       from messages m join conversations c on c.id = m.conv_id where m.role = 'assistant' and c.channel <> 'eval' and m.created_at > now() - interval '7 days'`),
  ]);
  return { usage24h: usage.rows, feedback7d: fb.rows, recentChanges: changes.rows, knowledgeBase: kb.rows[0], evalRuns: evalRuns.rows, live7d: live.rows[0] };
});
app.post('/api/admin/reload', async (req, reply) => {
  if (!isAdmin(req)) return reply.code(403).send({ error: 'forbidden' });
  await reloadContent();
  return { ok: true, ...stats(), index: indexVersion() };
});

app.get('/admin', async (req, reply) => (isAdmin(req) ? reply.sendFile('admin.html') : reply.code(403).send('Admin only')));
// requirements checklist + benchmark results (built from saved test data; no model calls)
app.get('/api/admin/report', async (req, reply) => (isAdmin(req) ? benchmarkReport() : reply.code(403).send({ error: 'forbidden' })));
app.get('/admin/report', async (req, reply) => (isAdmin(req) ? reply.sendFile('admin-report.html') : reply.code(403).send('Admin only')));

// ---- start & graceful shutdown ----
// Content version: changes whenever a crawl adds, changes or removes pages or rate tables. Every server copy checks it,
// so a crawl applied from a laptop reaches all copies (on Vercel the reload request only reaches one of them).
const contentVersion = async () => (await q<{ v: string }>(`select concat_ws('|',
  (select max(updated_at) from documents), (select count(*) from documents where active), (select max(last_seen) from rate_tables)) as v`)).rows[0].v;
let loadedVersion = '';
async function reloadContent() { loadedVersion = await contentVersion(); await loadIndex(); await loadToolData(); }
await reloadContent();
setInterval(async () => {
  try { if ((await contentVersion()) !== loadedVersion) { await reloadContent(); log.info({ index: indexVersion() }, 'new crawl content loaded'); } }
  catch (e) { log.warn({ err: (e as Error).message }, 'content check failed'); }
}, config.CONTENT_CHECK_SEC * 1000).unref();
warmEmbedder().then(() => log.info('embedding model ready')).catch((e) => log.warn({ err: e.message }, 'embedding model not ready: keyword search only'));
await app.listen({ host: config.HOST, port: config.PORT });
log.info(`Tara v2 running at http://${config.HOST}:${config.PORT} (model ${config.LLM_MODEL})`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, async () => { log.info({ sig }, 'shutting down'); await app.close(); await pool.end(); process.exit(0); });
