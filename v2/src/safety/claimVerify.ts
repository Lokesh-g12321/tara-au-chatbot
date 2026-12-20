// Evidence-based LLM claim verification and correction layer.
// Runs after answer streaming and before deterministic verify() to catch wrong-product attributions,
// missing conditions/slabs/negations, and unsupported claims without disrupting streaming or tools.
import { config } from '../config.ts';
import { complete, type Msg } from '../llm/gateway.ts';
import type { Hit } from '../retrieval/hybrid.ts';
import { figuresIn, checkCitationBindings as checkCitationBindingsRaw } from './verify.ts';
const checkCitationBindings = checkCitationBindingsRaw as (
  answer: string,
  sources: ClaimSource[],
  o?: { toolText?: string },
) => { citations: number[]; figure: string; line: string }[];
import { checkWithFallback, parseVerdict, type ParsedVerdict } from './verdict.ts';
import { cleanUnknownProductAbstention, detectContradictionOrReasoningLeak } from './policy.ts';
import { log } from '../obs/log.ts';

export interface ClaimSource {
  title: string;
  url: string;
  text: string;
}

export interface ClaimVerifyInput {
  question: string;
  resolvedQuestion?: string;
  answer: string;
  sources: ClaimSource[];
  toolText: string[];
  toolLog: { name: string; args: string; ok: boolean }[];
  unverifiedHint?: { figures: string[]; urls: string[]; citationMismatches?: { citations: number[]; figure: string; line: string }[]; contradiction?: string };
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
  errorDetail?: string; // short preview of the unusable verifier output, for diagnosis
  issues?: string[];
}

const PURE_REFUSAL_RE = /\b(cannot|can['’]t|couldn['’]t|unable|only help with|only assist|don['’]t have|do not have|not available|not found|not published)\b/i;

function getSkipReason(input: ClaimVerifyInput): ClaimVerifyResult['skipReason'] | null {
  const trimmed = input.answer.trim();
  if (trimmed.length < 40) return 'short_answer';
  if (input.sources.length === 0 && input.toolText.length === 0) return 'no_evidence';
  const hasCitation = /\[\d{1,3}\](?!\()/.test(trimmed);
  const hasStructuredListOrTable = /^\s*(?:[-*+]|\d+[.)]|\|)\s/m.test(trimmed);
  if (
    trimmed.length <= 260 &&
    !hasCitation &&
    !hasStructuredListOrTable &&
    figuresIn(trimmed).length === 0 &&
    !/[₹%]/.test(trimmed) &&
    PURE_REFUSAL_RE.test(trimmed)
  ) {
    return 'pure_refusal';
  }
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

function buildMessages(question: string, resolvedQuestion: string | undefined, answer: string, sources: ClaimSource[], toolText: string[], toolLog: { name: string; args: string }[], unverifiedHint?: { figures: string[]; urls: string[]; citationMismatches?: { citations: number[]; figure: string; line: string }[]; contradiction?: string }): Msg[] {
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
If USER QUESTION asks about a specific product name that does NOT exist in EVIDENCE, return verdict "insufficient" and abstain cleanly on that product without listing unrelated products' fees, benefits, or ₹/% figures unless the user explicitly asked for alternatives.
If DRAFT_ANSWER contradicts itself (e.g., says both "Yes" and "No", or both "interest will be paid" and "no interest will be paid") or contains self-correction/thinking text (e.g., "wait, let me be precise", "actually, no"), set verdict to "revise" and rewrite cleanly with only the single evidence-supported conclusion.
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

  const mismatches = unverifiedHint?.citationMismatches || [];
  const contradiction = unverifiedHint?.contradiction;
  const hintText = unverifiedHint && (unverifiedHint.figures.length || unverifiedHint.urls.length || mismatches.length || contradiction)
    ? `\n\nFLAGGED BY DETERMINISTIC CHECK (fix or remove unsupported figures/URLs, resolve contradictions/reasoning leaks, and re-bind mis-cited claims to the actual supporting source [n]):\n` +
      (contradiction ? `Contradiction/reasoning leak: ${contradiction}\n` : '') +
      (unverifiedHint.figures.length ? `Figures: ${unverifiedHint.figures.join(', ')}\n` : '') +
      (unverifiedHint.urls.length ? `URLs: ${unverifiedHint.urls.join(', ')}\n` : '') +
      (mismatches.length ? `Citation mismatches:\n${mismatches.map((m) => `- ${m.figure} cited as ${m.citations.map((n) => `[${n}]`).join('')} but not found in those source excerpt(s): "${m.line}"`).join('\n')}\n` : '')
    : '';
  const qBlock = resolvedQuestion && resolvedQuestion.trim() !== question.trim()
    ? `USER QUESTION (original):\n${question}\n\nRESOLVED STANDALONE QUERY (use this to check the intended product and requested attribute):\n${resolvedQuestion}`
    : `USER QUESTION:\n${question}`;
  const user = `${qBlock}\n\nEVIDENCE:\n${formatEvidence(sources, toolText, toolLog)}${hintText}\n\nDRAFT_ANSWER:\n${answer}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export type VerifierCall = (msgs: Msg[], opts: { model?: string; timeoutMs: number; traceId?: string }) => Promise<string | null>;
const callGateway: VerifierCall = (msgs, o) => complete(msgs, { purpose: 'claim_verify', model: o.model, temperature: 0, maxTokens: 1400, timeoutMs: o.timeoutMs, traceId: o.traceId });

// Exported with an injectable model call for unit tests.
export async function runCheck(input: ClaimVerifyInput, llm: VerifierCall = callGateway): Promise<{ parsed: ParsedVerdict | null; errorReason?: ClaimVerifyResult['errorReason']; errorDetail?: string }> {
  const msgs = buildMessages(input.question, input.resolvedQuestion, input.answer, input.sources, input.toolText, input.toolLog, input.unverifiedHint);
  const timeoutMs = 12000;
  // One retry on the fallback model when the first answer is empty OR unusable (invalid JSON, wrong keys such as {"verict": ...}).
  const r = await checkWithFallback(async (model) => {
    const t0 = Date.now();
    const raw = await llm(msgs, { model, timeoutMs, traceId: input.traceId });
    return { raw, elapsedMs: Date.now() - t0 };
  }, { fallbackModel: config.LLM_REWRITE_MODEL || undefined, timeoutMs });
  if (!r.parsed) {
    log.warn({ traceId: input.traceId, errorReason: r.errorReason, attempts: r.attempts, preview: r.rawPreview }, 'claimVerify unusable verdict');
    return { parsed: null, errorReason: r.errorReason, errorDetail: r.rawPreview };
  }
  return { parsed: r.parsed };
}

const LIVE_MARKET_RE = /\b(?:share\s*price|stock\s*price|market\s*price|nse|bse|live\s*(?:price|nav|quote)|current\s*(?:share|stock)\s*price)\b/i;

export { parseVerdict };
export async function verifyClaims(input: ClaimVerifyInput): Promise<ClaimVerifyResult> {
  const skipReason = getSkipReason(input);
  if (skipReason) {
    return { answer: input.answer, changed: false, verdict: 'skipped', invoked: false, skipReason, didRetrieve: false };
  }

  // Static website excerpts cannot supply live market/share prices; abstain without quoting historical prices or external URLs.
  const hasMarketPrice = /(?:₹|Rs\.?|INR)\s*\d/i.test(input.answer)
    || /\b(?:share|stock|market)\s+price\s+(?:is|was|at|around|closed\s+at)\s+\d/i.test(input.answer)
    || /https?:\/\/(?!www\.au\.bank\.in|au\.bank\.in)/i.test(input.answer);
  if (LIVE_MARKET_RE.test(input.question) && hasMarketPrice) {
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

  const citationMismatches = checkCitationBindings(input.answer, input.sources, { toolText: input.toolText.join('\n') });
  const contradictionCheck = detectContradictionOrReasoningLeak(input.answer);
  const checkInput: ClaimVerifyInput = (citationMismatches.length || contradictionCheck.flagged)
    ? {
        ...input,
        unverifiedHint: {
          figures: input.unverifiedHint?.figures ?? [],
          urls: input.unverifiedHint?.urls ?? [],
          citationMismatches,
          contradiction: contradictionCheck.reason,
        },
      }
    : input;

  const first = await runCheck(checkInput);
  if (!first.parsed) {
    log.warn({ traceId: input.traceId, errorReason: first.errorReason }, 'claimVerify failed or timed out; failing open');
    return { answer: input.answer, changed: false, verdict: 'failed', invoked: true, didRetrieve: false, errorReason: first.errorReason, errorDetail: first.errorDetail };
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
          return { answer: input.answer, changed: false, verdict: 'failed', invoked: true, didRetrieve, errorReason: second.errorReason, errorDetail: second.errorDetail };
        }
        parsed = second.parsed;
      }
    } catch (err) {
      log.warn({ traceId: input.traceId, err: (err as Error).message }, 'claimVerify extra retrieval failed');
    }
  }

  if (parsed.verdict === 'supported') {
    const cleanedUnknown = cleanUnknownProductAbstention(input.question, input.answer);
    if (cleanedUnknown.changed) {
      return {
        answer: cleanedUnknown.answer,
        changed: true,
        verdict: 'abstained',
        rawVerdict: 'insufficient',
        invoked: true,
        didRetrieve,
        issues: [...(parsed.issues || []), 'Removed unsolicited alternative product details from unknown-product abstention'],
      };
    }
    return { answer: input.answer, changed: false, verdict: 'supported', rawVerdict: 'supported', invoked: true, didRetrieve, issues: parsed.issues };
  }

  let revised = parsed.revised_answer?.trim();
  if (!revised) {
    log.warn({ traceId: input.traceId, verdict: parsed.verdict }, 'claimVerify missing revised_answer; failing open');
    return { answer: input.answer, changed: false, verdict: 'failed', rawVerdict: parsed.verdict, invoked: true, didRetrieve, errorReason: 'missing_revised_answer', issues: parsed.issues };
  }
  const cleanedUnknownRevised = cleanUnknownProductAbstention(input.question, revised);
  if (cleanedUnknownRevised.changed) revised = cleanedUnknownRevised.answer;
  // Strip unknown external URLs on both revise and insufficient verdicts so unverified links are never emitted.
  const knownUrls = new Set(input.sources.map((s) => s.url.replace(/\/+$/, '').toLowerCase()));
  revised = revised.replace(/https?:\/\/([^\s)"'\]>]+)/gi, (fullUrl, hostPath) => {
    const clean = fullUrl.replace(/[.,;:]+$/, '').replace(/\/+$/, '').toLowerCase();
    if (/^https?:\/\/(www\.)?au\.bank\.in(\/|$)/i.test(clean) || knownUrls.has(clean)) return fullUrl;
    return hostPath.replace(/\/+$/, '');
  });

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
