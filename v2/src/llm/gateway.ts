// Model gateway: one place for every LLM call. Ordered fallback across models (each has its own rate-limit allowance),
// rate-limit aware retries, streaming with tool calls, and a usage record per call (llm_calls) for cost and capacity planning.
// Any OpenAI-compatible provider works (Groq today; Azure OpenAI / Bedrock gateway / vLLM in production) by changing env vars.
import { config } from '../config.ts';
import { q } from '../db/pool.ts';
import { log } from '../obs/log.ts';

export type Msg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type ToolSpec = { type: 'function'; function: { name: string; description: string; parameters: object } };
export type StreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_calls'; calls: ToolCall[] }
  | { type: 'done'; model: string; usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } };

const IS_GROQ = config.LLM_BASE_URL.includes('groq.com');
// Provider switches that keep the model's private reasoning out of the answer.
const isGemini = (m: string) => m.startsWith('gemini-');
const isOpenRouter = (m: string) => m.endsWith(':free');
const modelOpts = (m: string) => isGemini(m) ? { reasoning_effort: 'low' } : isOpenRouter(m) ? { reasoning: { effort: 'low', exclude: true } } : !IS_GROQ ? {} : m.startsWith('openai/gpt-oss') ? { include_reasoning: false, reasoning_effort: 'low' }
  : /qwen|deepseek/i.test(m) ? { reasoning_format: 'hidden' } : {};
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

export class RateLimited extends Error { waitSec: number; constructor(waitSec: number) { super('rate limited'); this.waitSec = waitSec; } }

async function record(purpose: string, model: string, ok: boolean, status: number, usage: any, ms: number, traceId?: string) {
  q('insert into llm_calls(purpose, model, ok, status, prompt_tokens, completion_tokens, latency_ms, trace_id) values ($1,$2,$3,$4,$5,$6,$7,$8)',
    [purpose, model, ok, status, usage?.prompt_tokens ?? null, usage?.completion_tokens ?? null, ms, traceId ?? null]).catch(() => {});
}

function post(model: string, body: object, signal?: AbortSignal) {
  // provider by model name: gemini-* -> Google, *:free -> OpenRouter, anything else -> LLM_BASE_URL (Groq)
  const [base, key] = isGemini(model) ? [config.GEMINI_BASE_URL, config.GEMINI_API_KEY]
    : isOpenRouter(model) ? [config.OPENROUTER_BASE_URL, config.OPENROUTER_API_KEY] : [config.LLM_BASE_URL, config.LLM_API_KEY];
  if (!key) return Promise.resolve(new Response(`no API key for ${model}`, { status: 503 }));
  return fetch(`${base}/chat/completions`, {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, ...modelOpts(model), ...body }),
  });
}

// Opens a streaming completion on the first model that isn't rate-limited. onWait lets the UI say "retrying in N s".
// Circuit breaker: a model that reported its daily quota exhausted is skipped until its reset time,
// instead of costing every request a failed round-trip.
const openUntil = new Map<string, number>();
export const modelStatus = () => Object.fromEntries([...openUntil].filter(([, t]) => t > Date.now()).map(([m, t]) => [m, new Date(t).toISOString()]));

async function open(models: string[], body: object, opts: { purpose: string; signal?: AbortSignal; traceId?: string; onWait?: (s: number) => void }) {
  for (let round = 0; round < 3; round++) {
    let wait = 0;
    const live = models.filter((m) => (openUntil.get(m) || 0) < Date.now());
    for (const model of live.length ? live : models) {
      const t0 = Date.now();
      const r = await post(model, body, opts.signal);
      if (r.ok) return { r, model, t0 };
      const text = await r.text().catch(() => '');
      record(opts.purpose, model, false, r.status, null, Date.now() - t0, opts.traceId);
      // 429 rate limit, 413 over the per-minute token budget, 5xx outage: try the next model; other errors are bugs
      if (r.status !== 429 && r.status !== 413 && r.status < 500) throw new Error(`model ${model} error ${r.status}: ${text.slice(0, 200)}`);
      const retryAfter = Number(r.headers.get('retry-after')) || parseFloat(r.headers.get('x-ratelimit-reset-tokens') || '') || 5;
      if (/tokens per day|requests per day|\(TPD\)|\(RPD\)|PerDay|free-models-per-day/i.test(text)) { openUntil.set(model, Date.now() + Math.max(retryAfter, 60) * 1000); continue; } // daily cap: skip, don't wait
      wait = Math.max(wait, retryAfter);
      log.warn({ model, status: r.status, why: text.match(/"message":"([^"]{0,160})/)?.[1] }, 'model unavailable, trying next');
    }
    if (round < 2) { const s = Math.min(Math.ceil(wait) + 1, 25); opts.onWait?.(s); await sleep(s * 1000); }
    else throw new RateLimited(wait);
  }
  throw new RateLimited(30);
}

// Streaming chat with optional tools. Yields text deltas as they arrive; tool calls are assembled and yielded once complete.
export async function* chatStream(messages: Msg[], opts: { purpose: string; tools?: ToolSpec[]; signal?: AbortSignal; traceId?: string; onWait?: (s: number) => void; maxTokens?: number; models?: string[] }): AsyncGenerator<StreamEvent> {
  const models = opts.models || [config.LLM_MODEL, ...config.fallbacks.filter((m) => m !== config.LLM_MODEL)];
  const body = { messages, stream: true, temperature: 0, // deterministic: same question + same excerpts -> same answer (also makes tests repeatable)
    max_tokens: opts.maxTokens ?? 1600, ...(opts.tools?.length ? { tools: opts.tools, tool_choice: 'auto' } : {}) };
  const { r, model, t0 } = await open(models, body, opts);
  const dec = new TextDecoder();
  let buf = '', usage: any = null;
  const calls: Record<number, ToolCall> = {};
  let last = 0;
  for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    const lines = buf.split('\n'); buf = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') continue;
      let j: any; try { j = JSON.parse(data); } catch { continue; }
      const d = j.choices?.[0]?.delta;
      if (d?.content) yield { type: 'text', text: d.content };
      for (const tc of d?.tool_calls || []) {
        // Some providers (Gemini) send each parallel call whole with its own id but no distinct index: a new id starts a new call.
        let i = tc.index ?? last;
        if (tc.id && calls[i] && calls[i].id !== tc.id && calls[i].function.name) i = Math.max(-1, ...Object.keys(calls).map(Number)) + 1;
        last = i;
        const c = (calls[i] ??= { id: tc.id || `call_${i}`, type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.function.name += tc.function.name;
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
      }
      if (j.x_groq?.usage) usage = j.x_groq.usage;
      if (j.usage) usage = j.usage;
    }
  }
  const list = Object.values(calls).filter((c) => c.function.name);
  if (list.length) yield { type: 'tool_calls', calls: list };
  record(opts.purpose, model, true, 200, usage, Date.now() - t0, opts.traceId);
  yield { type: 'done', model, usage };
}

// Small non-streaming call (query rewrite, translation). Returns the text, or null on any failure.
export async function complete(messages: Msg[], opts: { purpose: string; model?: string; maxTokens?: number; timeoutMs?: number; traceId?: string; temperature?: number }): Promise<string | null> {
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 4000);
  const models = opts.model ? [opts.model] : [config.LLM_MODEL, ...config.fallbacks];
  try {
    for (const model of models) {
      const t0 = Date.now();
      const r = await post(model, { messages, temperature: opts.temperature ?? 0, max_tokens: opts.maxTokens ?? 400 }, ctrl.signal);
      if (!r.ok) { await r.text().catch(() => {}); record(opts.purpose, model, false, r.status, null, Date.now() - t0, opts.traceId); continue; }
      const j: any = await r.json();
      record(opts.purpose, model, true, 200, j.usage, Date.now() - t0, opts.traceId);
      return (j.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim() || null;
    }
    return null;
  } catch { return null; } finally { clearTimeout(timer); }
}
