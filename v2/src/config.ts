// Configuration from environment variables, validated once at start-up (fails fast with a clear message).
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Load .env (v2/.env, else the parent project's .env for the shared Groq key) without overriding real env vars.
for (const file of [join(ROOT, '.env'), join(ROOT, '..', '.env')]) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().default(5174),
  DATABASE_URL: z.string().default('postgres://tara@127.0.0.1:5433/tara'),
  LLM_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  LLM_API_KEY: z.string().min(10, 'LLM_API_KEY is missing (set it in .env)'),
  LLM_MODEL: z.string().default('qwen/qwen3.8-27b'),
  LLM_FALLBACKS: z.string().default('openai/gpt-oss-120b'),
  GEMINI_API_KEY: z.string().optional(),        // models named gemini-* go to Google's OpenAI-compatible endpoint
  GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta/openai'),
  OPENROUTER_API_KEY: z.string().optional(),    // models named *:free go to OpenRouter (free tier: ~50 requests/day)
  OPENROUTER_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
  LLM_REWRITE_MODEL: z.string().default('openai/gpt-oss-20b'),
  EMBED_MODEL: z.string().default('Xenova/multilingual-e5-small'),
  RATE_LIMIT_PER_MIN: z.coerce.number().default(20),
  // Sites allowed to embed the chat with widget.js (CSP frame-ancestors), space- or comma-separated, e.g. "https://www.au.bank.in https://au.bank.in". * = any site.
  WIDGET_ALLOWED_ORIGINS: z.string().default('*'),
  ADMIN_TOKEN: z.string().optional(),            // protects /api/admin/*; unset = admin routes only from localhost
  CONTENT_CHECK_SEC: z.coerce.number().default(60), // how often each server copy checks the database for new crawl content
  CACHE_TTL_SEC: z.coerce.number().default(6 * 3600),
  LOG_LEVEL: z.string().default('info'),
  STRICT_FIGURES: z.enum(['1', '0', 'true', 'false']).default('1').transform((v) => v === '1' || v === 'true'), // remove figures/links not found in AU's pages
});

const parsed = Env.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}
if (parsed.data.NODE_ENV === 'production' && !parsed.data.ADMIN_TOKEN) {
  console.error('Invalid configuration:\n  ADMIN_TOKEN: required in production (protects /api/admin and /metrics)');
  process.exit(1);
}
export const config = { ...parsed.data, fallbacks: parsed.data.LLM_FALLBACKS.split(',').map((s) => s.trim()).filter(Boolean) };
