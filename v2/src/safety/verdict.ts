// Pure helpers for the claim verifier's model output (no config, no database: unit-testable).
// A malformed verdict is never treated as "supported": parsing returns null and the caller records why.
import { z } from 'zod';

export const VerdictSchema = z.object({
  verdict: z.enum(['supported', 'revise', 'insufficient']),
  issues: z.array(z.string()).optional(),
  missing_query: z.string().max(200).optional(),
  revised_answer: z.string().optional(),
});

export type ParsedVerdict = z.infer<typeof VerdictSchema>;
export type VerdictErrorReason = 'timeout' | 'model_error' | 'invalid_json';

export function parseVerdict(raw: string | null): ParsedVerdict | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1));
    const parsed = VerdictSchema.safeParse(obj);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Ask the verifier model; if it answers with unusable output (invalid JSON, or JSON that does not match the schema,
 * e.g. {"verict": "supported"}) or does not answer at all, ask the fallback model once. Never guesses a verdict:
 * if no attempt yields a valid one, `parsed` is null and `errorReason` says why (the caller fails open visibly, as before).
 * The number of model calls is unchanged when the first answer is valid.
 */
export async function checkWithFallback(
  call: (model?: string) => Promise<{ raw: string | null; elapsedMs: number }>,
  opts: { fallbackModel?: string; timeoutMs: number },
): Promise<{ parsed: ParsedVerdict | null; errorReason?: VerdictErrorReason; rawPreview?: string; attempts: number }> {
  const models: (string | undefined)[] = [undefined];
  if (opts.fallbackModel) models.push(opts.fallbackModel);
  let errorReason: VerdictErrorReason = 'model_error';
  let rawPreview: string | undefined;
  let attempts = 0;
  for (const model of models) {
    attempts++;
    const { raw, elapsedMs } = await call(model);
    if (!raw) {
      errorReason = elapsedMs >= opts.timeoutMs - 500 ? 'timeout' : 'model_error';
      continue;
    }
    const parsed = parseVerdict(raw);
    if (parsed) return { parsed, attempts };
    errorReason = 'invalid_json';
    rawPreview = raw.slice(0, 160);
  }
  return { parsed: null, errorReason, rawPreview, attempts };
}
