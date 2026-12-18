// Evidence-based LLM claim verification and correction layer.
// Runs after answer streaming and before deterministic verify() to catch wrong-product attributions,
// missing conditions/slabs/negations, and unsupported claims without disrupting streaming or tools.
import { z } from 'zod';
import { config } from '../config.ts';
import { complete, type Msg } from '../llm/gateway.ts';
import type { Hit } from '../retrieval/hybrid.ts';
import { figuresIn } from './verify.ts';
import { log } from '../obs/log.ts';

export interface ClaimSource {
  title: string;
  url: string;
  text: string;
}

export interface ClaimVerifyInput {
  question: string;
  answer: string;
  sources: ClaimSource[];
  toolText: string[];
  toolLog: { name: string; args: string; ok: boolean }[];
  unverifiedHint?: { figures: string[]; urls: string[] };
  traceId?: string;
  searchFn?: (query: string, k: number) => Promise<Hit[]>;
  addSource?: (h: { title: string; url: string; text: string }) => number;
}

export interface ClaimVerifyResult {
  answer: string;
  changed: boolean;
  verdict: 'supported' | 'revised' | 'abstained' | 'skipped' | 'failed';
  rawVerdict?: 'supported' | 'revise' | 'insufficient';
  invoked: boolean;
  skipReason?: 'short_answer' | 'no_evidence' | 'pure_refusal';
  didRetrieve: boolean;
  errorReason?: 'timeout' | 'model_error' | 'invalid_json' | 'missing_revised_answer';
  issues?: string[];
}

const VerdictSchema = z.object({
  verdict: z.enum(['supported', 'revise', 'insufficient']),
  issues: z.array(z.string()).optional(),
  missing_query: z.string().max(200).optional(),
  revised_answer: z.string().optional(),
});

type ParsedVerdict = z.infer<typeof VerdictSchema>;

const PURE_REFUSAL_RE = /\b(cannot|can['’]t|couldn['’]t|unable|only help with|only assist|don['’]t have|do not have|not available|not found|not published)\b/i;

function getSkipReason(input: ClaimVerifyInput): ClaimVerifyResult['skipReason'] | null {
  const trimmed = input.answer.trim();
  if (trimmed.length < 40) return 'short_answer';
  if (input.sources.length === 0 && input.toolText.length === 0) return 'no_evidence';
  if (figuresIn(trimmed).length === 0 && !/[₹%]/.test(trimmed) && PURE_REFUSAL_RE.test(trimmed)) return 'pure_refusal';
  return null;
}

function formatEvidence(sources: ClaimSource[], toolText: string[], toolLog: { name: string; args: string }[]): string {
  const parts: string[] = [];
  if (sources.length) {
    parts.push(
      'SOURCES:\n' +
        sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.text}`).join('\n\n'),
    );
  }
  if (toolText.length) {
    parts.push(
      'TOOL OUTPUTS:\n' +
        toolText.map((t, i) => `[Tool ${i + 1}: ${toolLog[i]?.name || 'tool'}(${toolLog[i]?.args || ''})]\n${t}`).join('\n\n'),
    );
  }
  return parts.join('\n\n');
}

function parseVerdict(raw: string | null): ParsedVerdict | null {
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

function buildMessages(question: string, answer: string, sources: ClaimSource[], toolText: string[], toolLog: { name: string; args: string }[], unverifiedHint?: { figures: string[]; urls: string[] }): Msg[] {
  const system = `You are a strict factual claim verifier for AU Small Finance Bank (Tara).
Compare DRAFT_ANSWER against EVIDENCE (numbered SOURCES [1]..[${sources.length}] and TOOL OUTPUTS).

A factual claim (product name, rate, fee, charge, waiver, limit, tenure, slab, eligibility, effective date, feature, or contact) is SUPPORTED ONLY IF a single source or tool output in EVIDENCE explicitly binds that exact value to:
1. The EXACT SAME product/entity (e.g., Zenith vs Zenith+, Altura vs Altura+, Gold Loan vs Gold Debit Card).
2. The EXACT SAME attribute/fee type (e.g., joining fee vs annual fee vs spend waiver; processing fee vs foreclosure charge).
3. The EXACT SAME customer segment, slab, tenure, and effective date (e.g., Regular vs Senior Citizen, < ₹3 Cr, before 12 months vs after 12 months, above 3 months).
4. The EXACT SAME polarity/negation (e.g., "not applicable for floating rate", "no interest within 7 days").

NEVER accept a claim merely because the same number appears elsewhere in EVIDENCE for a different product, segment, or condition.
NEVER accept derived, computed, or paraphrased figures (e.g., writing "₹3,000 difference" from ₹7,999 - ₹4,999, or writing "0%" / "0 %" when the source says "no interest") unless that exact figure appears verbatim in EVIDENCE or a calculate tool output. If DRAFT_ANSWER states "0%" or "0 %" when EVIDENCE says "No interest will be paid", set verdict to "revise" and remove the "0%" / "0 %" phrase, stating "no interest will be paid" verbatim.
Static historical website content (e.g., a dated share price from a past article/blog) must NEVER be presented as a current live market value. If USER QUESTION asks for live/current market data (such as today's NSE/BSE share price, live stock price, live NAV, or real-time rates) and no authorised live market-data source exists in EVIDENCE, return verdict "insufficient" and abstain clearly without quoting any dated/historical price, ₹ figure, or external URL.
If USER QUESTION asks about a specific product name that does NOT exist in EVIDENCE, abstain cleanly on that product without listing unrelated products' fees or ₹/% figures.
NEVER invent or output external URLs (such as https://www.nseindia.com) that are not in EVIDENCE; refer to "the NSE website" or "au.bank.in" instead.
Verify inline citations [n]: every [n] must be between 1 and ${sources.length} and must point to a source that supports that line's claim. Always format citations as [n] (never 【n†...】).

Output ONLY valid JSON (no markdown fences, no extra prose) matching one of:
- All claims and citations are supported:
  {"verdict":"supported"}
- Any claim is unsupported, misattributed, missing a condition/negation, conflicting, or mis-cited:
  {"verdict":"revise","issues":["short description"],"revised_answer":"corrected full answer"}
- Evidence is missing key facts needed to answer (or draft invented facts for an unverified product/topic):
  {"verdict":"insufficient","issues":["short description"],"missing_query":"optional short English search query","revised_answer":"safe abstention or partial answer"}

Rules for revised_answer:
- Retain all supported claims and their valid [n] citations.
- Remove unsupported claims, or replace them ONLY with exact facts explicitly present in EVIDENCE.
- For conflicting or conditional facts, qualify with the exact condition/scope rather than stating one as unconditional.
- For insufficient evidence, clearly state what could not be found on AU's website and point to au.bank.in or customer care (1800 1200 1200), without inventing any figures.
- Preserve valid markdown tables and fenced visual blocks (\`\`\`chart, \`\`\`stats, \`\`\`steps, \`\`\`checklist, \`\`\`callout, \`\`\`calc, \`\`\`followups, \`\`\`choices, \`\`\`compare, \`\`\`eligibility) unless a figure inside them is unsupported.`;

  const hintText = unverifiedHint && (unverifiedHint.figures.length || unverifiedHint.urls.length)
    ? `\n\nFLAGGED BY DETERMINISTIC CHECK (not found verbatim in EVIDENCE — remove, rephrase using verbatim wording, or replace with exact EVIDENCE):\n` +
      (unverifiedHint.figures.length ? `Figures: ${unverifiedHint.figures.join(', ')}\n` : '') +
      (unverifiedHint.urls.length ? `URLs: ${unverifiedHint.urls.join(', ')}\n` : '')
    : '';
  const user = `USER QUESTION:\n${question}\n\nEVIDENCE:\n${formatEvidence(sources, toolText, toolLog)}${hintText}\n\nDRAFT_ANSWER:\n${answer}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

async function runCheck(input: ClaimVerifyInput): Promise<{ parsed: ParsedVerdict | null; errorReason?: ClaimVerifyResult['errorReason'] }> {
  const msgs = buildMessages(input.question, input.answer, input.sources, input.toolText, input.toolLog, input.unverifiedHint);
  const timeoutMs = 12000;
  const t0 = Date.now();
  let raw = await complete(msgs, {
    purpose: 'claim_verify',
    temperature: 0,
    maxTokens: 1400,
    timeoutMs,
    traceId: input.traceId,
  });
  let elapsed = Date.now() - t0;
  if (!raw && config.LLM_REWRITE_MODEL) {
    const t1 = Date.now();
    raw = await complete(msgs, {
      purpose: 'claim_verify',
      model: config.LLM_REWRITE_MODEL,
      temperature: 0,
      maxTokens: 1400,
      timeoutMs,
      traceId: input.traceId,
    });
    elapsed = Date.now() - t1;
  }
  if (!raw) {
    const errorReason: ClaimVerifyResult['errorReason'] = elapsed >= timeoutMs - 500 ? 'timeout' : 'model_error';
    log.warn({ traceId: input.traceId, errorReason, elapsed }, 'claimVerify gateway miss');
    return { parsed: null, errorReason };
  }
  const parsed = parseVerdict(raw);
  if (!parsed) {
    log.warn({ traceId: input.traceId, preview: raw.slice(0, 120) }, 'claimVerify invalid JSON');
    return { parsed: null, errorReason: 'invalid_json' };
  }
  return { parsed };
}

const LIVE_MARKET_RE = /\b(?:share\s*price|stock\s*price|market\s*price|nse|bse|live\s*(?:price|nav|quote)|current\s*(?:share|stock)\s*price)\b/i;

export async function verifyClaims(input: ClaimVerifyInput): Promise<ClaimVerifyResult> {
  const skipReason = getSkipReason(input);
  if (skipReason) {
    return { answer: input.answer, changed: false, verdict: 'skipped', invoked: false, skipReason, didRetrieve: false };
  }

  // Static website excerpts cannot supply live market/share prices; abstain without quoting historical prices or external URLs.
  if (LIVE_MARKET_RE.test(input.question) && (/(?:₹|Rs\.?|INR)\s*\d/i.test(input.answer) || /https?:\/\/(?!www\.au\.bank\.in)/i.test(input.answer))) {
    const abstention = `I cannot provide today's live share price or real-time market data — AU Bank's website excerpts do not contain live stock quotes. Please check the NSE/BSE website or your broker's app for the current share price.`;
    return {
      answer: abstention,
      changed: true,
      verdict: 'abstained',
      rawVerdict: 'insufficient',
      invoked: true,
      didRetrieve: false,
      issues: ['Live market data unavailable; suppressed historical share price or external URL'],
    };
  }

  const first = await runCheck(input);
  if (!first.parsed) {
    log.warn({ traceId: input.traceId, errorReason: first.errorReason }, 'claimVerify failed or timed out; failing open');
    return { answer: input.answer, changed: false, verdict: 'failed', invoked: true, didRetrieve: false, errorReason: first.errorReason };
  }
  let parsed = first.parsed;

  let didRetrieve = false;
  if (
    parsed.verdict === 'insufficient' &&
    parsed.missing_query &&
    parsed.missing_query.trim().length >= 3 &&
    input.searchFn &&
    input.addSource
  ) {
    try {
      const prevCount = input.sources.length;
      const hits = await input.searchFn(parsed.missing_query.trim(), 4);
      for (const h of hits) {
        input.addSource({ title: h.title, url: h.url, text: h.text });
      }
      if (input.sources.length > prevCount) {
        didRetrieve = true;
        const second = await runCheck(input);
        if (!second.parsed) {
          log.warn({ traceId: input.traceId, errorReason: second.errorReason }, 'claimVerify second pass failed; failing open');
          return { answer: input.answer, changed: false, verdict: 'failed', invoked: true, didRetrieve, errorReason: second.errorReason };
        }
        parsed = second.parsed;
      }
    } catch (err) {
      log.warn({ traceId: input.traceId, err: (err as Error).message }, 'claimVerify extra retrieval failed');
    }
  }

  if (parsed.verdict === 'supported') {
    return { answer: input.answer, changed: false, verdict: 'supported', rawVerdict: 'supported', invoked: true, didRetrieve, issues: parsed.issues };
  }

  let revised = parsed.revised_answer?.trim();
  if (!revised) {
    log.warn({ traceId: input.traceId, verdict: parsed.verdict }, 'claimVerify missing revised_answer; failing open');
    return { answer: input.answer, changed: false, verdict: 'failed', rawVerdict: parsed.verdict, invoked: true, didRetrieve, errorReason: 'missing_revised_answer', issues: parsed.issues };
  }
  if (parsed.verdict === 'insufficient') {
    const knownUrls = new Set(input.sources.map((s) => s.url.replace(/\/+$/, '').toLowerCase()));
    revised = revised.replace(/https?:\/\/([^\s)"'\]>]+)/gi, (fullUrl, hostPath) => {
      const clean = fullUrl.replace(/[.,;:]+$/, '').replace(/\/+$/, '').toLowerCase();
      if (/^https?:\/\/(www\.)?au\.bank\.in(\/|$)/i.test(clean) || knownUrls.has(clean)) return fullUrl;
      return hostPath.replace(/\/+$/, '');
    });
  }

  return {
    answer: revised,
    changed: revised !== input.answer.trim(),
    verdict: parsed.verdict === 'insufficient' ? 'abstained' : 'revised',
    rawVerdict: parsed.verdict,
    invoked: true,
    didRetrieve,
    issues: parsed.issues,
  };
}
