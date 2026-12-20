// Strict behavioural verdict for one evaluated turn of the multi-turn runner (pure: no database, no model).
// Three explicit outcomes for executed turns:
//   pass   - sufficient evidence establishes correctness, grounding, citations, and verification.
//   fail   - demonstrated factual, grounding, citation, forbidden-value, or unexpected-clarification violation.
//   review - evidence is missing, incomplete, ambiguous, or verification was not cleanly supported.
import { factMatches, textIncludes, citationStats } from './fact-match.ts';

export interface SourceExcerpt {
  title?: string;
  url: string;
  text?: string;
}

export interface ClaimVerifyObs {
  verdict?: string | null;
  invoked?: boolean;
  skipReason?: string | null;
  revised?: boolean;
  deterministicPassed?: boolean;
  errorReason?: string | null;
  issues?: string[];
}

export interface TurnSpec {
  user: string;
  product?: string;
  category?: string;
  expect_facts?: string[];
  avoid_facts?: string[];
  expect_clarification?: boolean;
  clarify_options?: string[];
  expect_abstention?: boolean;
}

export interface TurnObservation {
  answer: string;
  model: string;            // 'clarify' = Tara's own clarification path (no retrieval, no answer model)
  error?: string;           // API / model error reported by answerTurn
  context?: string;         // evidence the answer was allowed to use (debug.context)
  sources?: SourceExcerpt[];
  retrieved_urls?: string[];
  claim_verify?: ClaimVerifyObs | null;
  unverified?: string[] | { figures?: string[]; urls?: string[] } | null;
  removed?: string[] | null;
}

export type ClarificationKind = 'system' | 'model_choices' | null;
export type BehaviourStatus = 'pass' | 'fail' | 'review' | 'not_evaluated';

export interface TurnVerdict {
  execution: { status: 'ok' | 'api_error'; error?: string };
  behaviour: { status: BehaviourStatus; failures: string[]; reviews: string[] };
  clarification: { expected: boolean; actual: boolean; unexpected: boolean; kind: ClarificationKind; choices_block_in_answer: boolean };
}

/**
 * Safely check whether a findings field has actual items.
 * Prevents JavaScript's truthy empty array (`[]`) from triggering failures/reviews.
 */
export function hasFindings(value: unknown): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') {
    const obj = value as { figures?: unknown; urls?: unknown };
    if ('figures' in obj || 'urls' in obj) {
      return hasFindings(obj.figures) || hasFindings(obj.urls);
    }
    return Object.keys(obj).length > 0;
  }
  return Boolean(value);
}

/** Simple URL-slug relevance check for product/category switches. */
function urlMatchesProduct(url: string, product: string): boolean {
  const u = url.toLowerCase();
  const p = product.toLowerCase();
  if (p === 'zenith+') return u.includes('zenith-plus') || u.includes('zenith+');
  if (p === 'zenith') return u.includes('zenith') && !u.includes('zenith-plus');
  if (p === 'altura+') return u.includes('altura-plus') || u.includes('altura+');
  if (p === 'altura') return u.includes('altura') && !u.includes('altura-plus');
  if (p === 'fd') return u.includes('fixed-deposit') || u.includes('green-fd');
  if (p === 'rd') return u.includes('recurring-deposit');
  if (p === 'savings account') return u.includes('savings-account');
  if (p === 'gold loan') return u.includes('gold-loan') || u.includes('/lag');
  if (p === 'home loan') return u.includes('home-loan') || u.includes('/ahl');
  const slug = p.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug.length > 0 && u.includes(slug);
}

export function evaluateTurn(spec: TurnSpec, obs: TurnObservation): TurnVerdict {
  const expected = Boolean(spec.expect_clarification);
  const choicesBlock = /```choices\b/.test(obs.answer);
  const system = obs.model === 'clarify';
  const actual = system || choicesBlock;
  const kind: ClarificationKind = system ? 'system' : choicesBlock ? 'model_choices' : null;
  const unexpected = system && !expected;
  const clarification = { expected, actual, unexpected, kind, choices_block_in_answer: choicesBlock };

  if (obs.error) {
    return {
      execution: { status: 'api_error', error: obs.error },
      behaviour: { status: 'not_evaluated', failures: [`api_error: ${obs.error}`], reviews: [] },
      clarification,
    };
  }

  const failures: string[] = [];
  const reviews: string[] = [];

  if (unexpected) failures.push('unexpected_clarification');
  if (expected && !actual) failures.push('expected_clarification_not_triggered');
  if (expected && spec.clarify_options?.length) {
    for (const opt of spec.clarify_options) {
      if (!textIncludes(obs.answer, opt)) failures.push(`missing_clarify_option:${opt}`);
    }
  }
  if (!obs.answer.trim()) failures.push('empty_answer');

  // 1. Forbidden-value / contamination checks
  for (const a of spec.avoid_facts || []) {
    if (factMatches(obs.answer, a)) failures.push(`contaminated_fact:${a}`);
  }
  if (spec.category === 'credit_card' && /Official rate lookup/i.test(obs.context || '')) {
    failures.push('rate_facts_contaminated_credit_card');
  }

  // 2. Empty-array-safe safety findings checks (`[]`, `null`, `undefined` = no findings)
  if (hasFindings(obs.unverified)) failures.push('unverified_figures_present');
  if (hasFindings(obs.removed)) failures.push('strict_removed_figures_present');

  // 3. Expected facts check
  for (const f of spec.expect_facts || []) {
    if (!factMatches(obs.answer, f)) failures.push(`missing_fact:${f}`);
  }

  // Clarification turns do not require retrieval, citations, or claim verification.
  if (expected && actual) {
    const status: BehaviourStatus = failures.length ? 'fail' : reviews.length ? 'review' : 'pass';
    return { execution: { status: 'ok' }, behaviour: { status, failures, reviews }, clarification };
  }

  // 4. Empty or weak answer expectations -> REVIEW (never silent PASS)
  const hasExpectations = Boolean(
    (spec.expect_facts && spec.expect_facts.length > 0) ||
    spec.expect_clarification ||
    spec.expect_abstention,
  );
  if (!hasExpectations) {
    reviews.push('missing_expectations');
  }

  // 5. Retrieval & source presence check
  const urls = obs.retrieved_urls ?? obs.sources?.map((s) => s.url) ?? [];
  if (!urls.length) {
    reviews.push('missing_retrieval');
  } else if (spec.product && !urls.some((u) => urlMatchesProduct(u, spec.product!))) {
    failures.push(`irrelevant_retrieval:${spec.product}`);
  }

  // 6. Citation validation (never skip merely because sources array is empty)
  const sourceCount = obs.sources?.length ?? urls.length;
  const cites = citationStats(obs.answer, sourceCount);
  const validCited = cites.cited.filter((n) => n >= 1 && n <= sourceCount);
  if (cites.outOfRange.length > 0) {
    failures.push(`invalid_citation_index:${cites.outOfRange.join(',')}`);
  }
  const hasFactualClaim = (spec.expect_facts?.length ?? 0) > 0 || /[₹%]/.test(obs.answer);
  if (hasFactualClaim && validCited.length === 0) {
    failures.push('missing_citation');
  }
  // If excerpts / source text are unavailable, we cannot verify cited support -> REVIEW
  const hasSourceText = Boolean(
    (obs.context && obs.context.trim().length > 0) ||
    (obs.sources && obs.sources.some((s) => typeof s.text === 'string' && s.text.trim().length > 0)),
  );
  if (!hasSourceText) {
    reviews.push('missing_evidence_text');
  } else if (validCited.length > 0 && obs.sources && obs.sources.every((s) => typeof s.text === 'string')) {
    const citedText = validCited.map((n) => obs.sources![n - 1]?.text || '').join('\n');
    for (const f of spec.expect_facts || []) {
      if (factMatches(obs.answer, f) && !factMatches(citedText, f)) {
        failures.push(`unsupported_cited_fact:${f}`);
      }
    }
  }

  // 7. Claim-verifier outcome check (only explicit 'supported' qualifies as verified)
  const cv = obs.claim_verify;
  const verdict = cv?.verdict ?? null;
  if (verdict === 'supported') {
    if (cv?.deterministicPassed === false) failures.push('deterministic_verify_failed');
  } else if (verdict === 'insufficient') {
    if (!spec.expect_abstention) failures.push('claim_verify_insufficient');
  } else if (verdict === 'revise') {
    reviews.push('claim_verify_revised');
  } else if (verdict === 'failed') {
    reviews.push('claim_verify_failed');
  } else if (verdict === 'skipped') {
    reviews.push(`claim_verify_skipped:${cv?.skipReason ?? 'unknown'}`);
  } else {
    reviews.push(`claim_verify_missing_or_unknown:${verdict ?? 'none'}`);
  }

  const status: BehaviourStatus = failures.length ? 'fail' : reviews.length ? 'review' : 'pass';
  return { execution: { status: 'ok' }, behaviour: { status, failures, reviews }, clarification };
}
