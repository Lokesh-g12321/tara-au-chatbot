// Pure banking-safety policy helpers (no config, no database, no model: directly unit-testable).

const ASKS_FOR_ALTERNATIVES_RE = /\b(?:alternatives?|instead|other\s+(?:cards?|loans?|accounts?|products?|options?)|similar\s+(?:cards?|loans?|accounts?|products?)|suggest|recommend|closest)\b/i;

const UNKNOWN_PRODUCT_ABSTENTION_RE = /\b(?:couldn['’]t|could not|can['’]t|cannot|didn['’]t|did not)\s+find\b[^.\n]{0,120}\b(?:named|called|by that name|credit card|debit card|savings account|loan|deposit|product)\b/i;

const SELF_CORRECTION_LEAK_RE = /\b(?:wait,\s*let me|let me (?:re-?check|correct myself|be precise|rephrase)|actually,?\s*no\b|oops,?\s*i\s*meant|my mistake\b|scratch that\b|i previously said\b)/i;

const FACTUAL_CLAIM_SIGNAL_RE = /(?:₹|Rs\.?|INR)\s*\d|\d+(?:\.\d+)?\s*%|\[\d{1,3}\](?!\()/i;

const SAFE_ABSTENTION_RE = /\b(?:cannot|can['’]t|couldn['’]t|unable|only help with|only assist|don['’]t have|do not have|not available|not found|not published)\b/i;

export const VERIFIER_FAILURE_FALLBACK =
  "I couldn't complete automated verification for this answer right now, so I'm not showing unverified rates, fees, or product details. Please verify directly using the official AU Bank links below, visit au.bank.in, or call customer care on 1800 1200 1200.";

/**
 * ABS_001: When the answer explicitly abstains on a nonexistent product and the user did NOT ask for
 * alternatives, remove any unsolicited "closest cards / other products" list carrying fees, rates, or benefits.
 */
export function cleanUnknownProductAbstention(question: string, answer: string): { answer: string; changed: boolean } {
  if (ASKS_FOR_ALTERNATIVES_RE.test(question)) return { answer, changed: false };
  const trimmed = answer.trim();
  const firstParaEnd = trimmed.indexOf('\n');
  const opening = (firstParaEnd >= 0 ? trimmed.slice(0, firstParaEnd) : trimmed).trim();
  if (!UNKNOWN_PRODUCT_ABSTENTION_RE.test(opening)) return { answer, changed: false };

  const lines = trimmed.split('\n');
  const hasUnsolicitedAlternatives = lines.slice(1).some((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l) && /[₹%]|\b(?:fee|waiver|reward|interest|benefit|cashback)\b/i.test(l));
  if (!hasUnsolicitedAlternatives) return { answer, changed: false };

  // Keep the opening abstention sentence/paragraph and any followups block, drop unsolicited alternative product lists.
  const kept: string[] = [opening];
  const followupsMatch = trimmed.match(/```followups[\s\S]*?```/);
  const note = 'Please verify the exact product name on au.bank.in or call customer care on 1800 1200 1200.';
  if (!/au\.bank\.in|1800\s*1200\s*1200/i.test(opening)) kept.push(note);
  if (followupsMatch) kept.push(followupsMatch[0]);
  const out = kept.join('\n\n');
  return { answer: out, changed: out !== trimmed };
}

/**
 * EDG_004: Detects inline self-correction / reasoning leaks or direct polarity contradictions
 * (e.g. stating both "interest will be paid" and "no interest will be paid" in the same answer).
 */
export function detectContradictionOrReasoningLeak(answer: string): { flagged: boolean; reason?: string } {
  const body = answer.replace(/```[\s\S]*?```/g, '');
  if (/<think>/i.test(body)) {
    return { flagged: true, reason: 'Contains hidden reasoning tag (<think>)' };
  }
  const leak = body.match(SELF_CORRECTION_LEAK_RE);
  if (leak) {
    return { flagged: true, reason: `Contains self-correction/reasoning leak: "${leak[0]}"` };
  }
  const saysInterestPaid = /\b(?:yes\s*[—–-]|interest will be paid|you will earn interest)\b/i.test(body)
    && !/\bno\s+interest\s+will\s+be\s+paid\b/i.test(body.match(/\b(?:interest will be paid|you will earn interest)\b/i)?.[0] || '');
  const saysNoInterest = /\bno\s+interest\s+(?:will be|is)\s+paid\b/i.test(body);
  // Check specifically for positive "interest will be paid" NOT immediately preceded by "no "
  const hasPositiveInterestPaid = /(?<!\bno\s)interest\s+will\s+be\s+paid/i.test(body);
  if ((hasPositiveInterestPaid || /\byes\s*[—–-]\s*interest\s+will\s+be\s+paid/i.test(body)) && saysNoInterest && saysInterestPaid) {
    return { flagged: true, reason: 'Contradicts itself by stating both that interest will be paid and that no interest will be paid' };
  }
  return { flagged: false };
}

/**
 * Safe response policy when automated claim verification fails after retry (timeout, model_error,
 * invalid_json, missing_revised_answer).
 * - Pure safe abstentions (no ₹/%, no inline citations) are preserved.
 * - Unverified factual answers are replaced with a safe fallback so they are never shown as verified.
 */
export function applyVerifierFailurePolicy(answer: string): { answer: string; fallbackUsed: boolean } {
  const trimmed = answer.trim();
  const hasFactualSignal = FACTUAL_CLAIM_SIGNAL_RE.test(trimmed);
  if (!hasFactualSignal && SAFE_ABSTENTION_RE.test(trimmed)) {
    return { answer, fallbackUsed: false };
  }
  if (!hasFactualSignal && trimmed.length < 180) {
    return { answer, fallbackUsed: false };
  }
  return { answer: VERIFIER_FAILURE_FALLBACK, fallbackUsed: true };
}

/**
 * Data freshness check for versioned rate tables (rate_tables.last_seen).
 */
export const DEFAULT_RATE_MAX_AGE_DAYS = 30;

export function isRateStale(
  lastSeen: string | Date | null | undefined,
  opts: { now?: Date; maxAgeDays?: number } = {},
): boolean {
  if (!lastSeen) return false;
  const seen = lastSeen instanceof Date ? lastSeen : new Date(lastSeen);
  if (Number.isNaN(seen.getTime())) return false;
  const now = opts.now ?? new Date();
  const maxAgeDays = opts.maxAgeDays ?? DEFAULT_RATE_MAX_AGE_DAYS;
  const ageMs = now.getTime() - seen.getTime();
  return ageMs > maxAgeDays * 24 * 60 * 60 * 1000;
}

export function formatFreshnessDate(lastSeen: string | Date | null | undefined): string | null {
  if (!lastSeen) return null;
  const seen = lastSeen instanceof Date ? lastSeen : new Date(lastSeen);
  if (Number.isNaN(seen.getTime())) return null;
  return seen.toISOString().slice(0, 10);
}
