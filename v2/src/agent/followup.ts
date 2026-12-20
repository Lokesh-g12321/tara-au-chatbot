// Pure, unit-testable helpers for Phase 2 multi-turn conversational reliability:
// - citation stripping for assistant history
// - product/category detection and product-switch guards
// - gated deterministic fallback checks (rateFacts / loanFacts)
// - rewrite output parsing (query vs AMBIGUOUS vs failed)
// - clarification continuation via the existing ```choices``` block (no external state)

export type TurnLite = { role: 'user' | 'assistant'; content: string };

export type ProductCategory = 'credit_card' | 'loan' | 'deposit' | 'savings' | 'other';

export interface ProductMention {
  name: string;
  category: ProductCategory;
  re: RegExp;
}

export const KNOWN_PRODUCTS: ProductMention[] = [
  { name: 'Zenith+', category: 'credit_card', re: /\bzenith\s*(?:\+|plus|⁺)/i },
  { name: 'Zenith', category: 'credit_card', re: /\bzenith\b(?!\s*(?:\+|plus|⁺))/i },
  { name: 'Vetta', category: 'credit_card', re: /\bvetta\b/i },
  { name: 'Tejas', category: 'credit_card', re: /\btejas\b/i },
  { name: 'Altura+', category: 'credit_card', re: /\baltura\s*(?:\+|plus|⁺)/i },
  { name: 'Altura', category: 'credit_card', re: /\baltura\b(?!\s*(?:\+|plus|⁺))/i },
  { name: 'Prathama', category: 'credit_card', re: /\bprathama\b/i },
  { name: 'Laksya', category: 'credit_card', re: /\blaksya\b|\blakshya\b/i },
  { name: 'LIT', category: 'credit_card', re: /\blit\s+credit\s+card\b|\bau\s+lit\b/i },
  { name: 'Royale', category: 'credit_card', re: /\broyale\b/i },
  { name: 'Home Loan', category: 'loan', re: /\b(?:home|housing|house)\s+loan\b|\baffordable\s+housing\b|\bhl\b/i },
  { name: 'Personal Loan', category: 'loan', re: /\bpersonal\s+loan\b|\bpl\b/i },
  { name: 'Gold Loan', category: 'loan', re: /\bgold\s+loan\b|\bloan\s+against\s+gold\b/i },
  { name: 'Business Loan', category: 'loan', re: /\bbusiness\s+loan\b|\bmsme\b|\bloan\s+against\s+property\b|\blap\b/i },
  { name: 'Car Loan', category: 'loan', re: /\b(?:car|auto|vehicle)\s+loan\b/i },
  { name: 'Two Wheeler Loan', category: 'loan', re: /\b(?:two[- ]?wheeler|bike)\s+loan\b/i },
  { name: 'Tractor Loan', category: 'loan', re: /\btractor\s+loan\b/i },
  { name: 'Micro Loan', category: 'loan', re: /\bmicro\s*(?:loan|finance)\b/i },
  { name: 'Commercial Vehicle Loan', category: 'loan', re: /\bcommercial\s+vehicle\s+loan\b|\bcv\s+loan\b/i },
  { name: 'FD', category: 'deposit', re: /\bfd\b|\bfixed\s+deposit\b|\bterm\s+deposit\b/i },
  { name: 'RD', category: 'deposit', re: /\brd\b|\brecurring\s+deposit\b/i },
  { name: 'Savings Account', category: 'savings', re: /\bsavings\s+account\b/i },
  { name: 'Current Account', category: 'savings', re: /\bcurrent\s+account\b/i },
  { name: 'Salary Account', category: 'savings', re: /\bsalary\s+account\b/i },
];

const GENERIC_CATEGORY_RES: { category: ProductCategory; re: RegExp }[] = [
  { category: 'credit_card', re: /\bcredit\s+cards?\b/i },
  { category: 'loan', re: /\bloans?\b/i },
  { category: 'deposit', re: /\b(?:fd|rd|fixed\s+deposit|recurring\s+deposit|term\s+deposit)\b/i },
  { category: 'savings', re: /\b(?:savings|current|salary)\s+account\b/i },
];

/** Strip old `[1]`, `[2]` citation markers from assistant history (outside fenced blocks and markdown links). */
export function stripCitations(text: string): string {
  return text
    .split(/(```[\s\S]*?```)/g)
    .map((part) => (part.startsWith('```') ? part : part.replace(/\s*\[\d{1,3}\](?!\()/g, '')))
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Return all distinct known products mentioned in `text`, in order of appearance. */
export function findProducts(text: string): ProductMention[] {
  const hits: { idx: number; p: ProductMention }[] = [];
  for (const p of KNOWN_PRODUCTS) {
    const m = p.re.exec(text);
    if (m) hits.push({ idx: m.index, p });
  }
  hits.sort((a, b) => a.idx - b.idx);
  const seen = new Set<string>();
  return hits.filter((h) => (seen.has(h.p.name) ? false : (seen.add(h.p.name), true))).map((h) => h.p);
}

/** Detect the dominant product category in `text`, or null if none is explicit. */
export function detectCategory(text: string): ProductCategory | null {
  const products = findProducts(text);
  if (products.length) return products[0].category;
  for (const g of GENERIC_CATEGORY_RES) {
    if (g.re.test(text)) return g.category;
  }
  return null;
}

/** Find the most recent product mentioned in earlier user turns (latest first). */
function lastProductIn(turns: string[]): ProductMention | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const found = findProducts(turns[i]);
    if (found.length === 1) return found[0];
    if (found.length > 1) return found[found.length - 1];
  }
  return null;
}

/** Find the most recent category mentioned in earlier user turns (latest first). */
function lastCategoryIn(turns: string[]): ProductCategory | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const cat = detectCategory(turns[i]);
    if (cat) return cat;
  }
  return null;
}

const FOLLOWUP_SIGNAL_RE = /\b(?:what|how)\s+about\b|\band\s+(?:for|if)\b|\binstead\b/i;

/**
 * Contamination guard for `rateFacts` fallback (Path B).
 * Prevents FD/RD facts from being injected into unrelated questions such as
 * "What about regular spends on Zenith?" after an FD rate question.
 */
export function shouldUseRateFallback(latest: string, prevUserTurns: string[]): boolean {
  if (!prevUserTurns.length) return false;
  const latestCat = detectCategory(latest);
  // If latest explicitly names a non-deposit product/category (card, loan, savings), never inject deposit facts.
  if (latestCat && latestCat !== 'deposit') return false;
  // Require the most recent category in prior user turns to be deposit (FD/RD).
  const prevCat = lastCategoryIn(prevUserTurns);
  if (prevCat !== 'deposit') return false;
  // Only trigger on genuine deposit follow-up signals; avoid bare "regular" in "regular spends".
  const isSenior = /\bsenior(?:\s+citizen)?\b|\bsr\.?\s*citizen\b/i.test(latest);
  const isRegularDeposit = /\bregular\b(?!\s+(?:spends?|usage|transactions?|cards?|purchases?|payments?|emi))/i.test(latest);
  return isSenior || isRegularDeposit || FOLLOWUP_SIGNAL_RE.test(latest);
}

/**
 * Contamination guard for `loanFacts` fallback (Path A).
 * Prevents Home Loan / other loan facts from being injected into Credit Card / FD / Savings questions.
 */
export function shouldUseLoanFallback(latest: string, prevUserTurns: string[]): boolean {
  if (!prevUserTurns.length) return false;
  const latestCat = detectCategory(latest);
  // If latest explicitly names a non-loan product/category, never inject loan facts.
  if (latestCat && latestCat !== 'loan') return false;
  // Require the most recent category in prior user turns to be loan.
  const prevCat = lastCategoryIn(prevUserTurns);
  if (prevCat !== 'loan') return false;
  const hasTenureOrRate = /\b\d+(?:\.\d+)?\s*(?:years?|yrs?|lakhs?|lacs?|%)/i.test(latest);
  return FOLLOWUP_SIGNAL_RE.test(latest) || hasTenureOrRate;
}

/**
 * Build the retrieval query while preventing stale old product names in `rewritten`
 * from competing with an explicitly named new product in `latest` (Path C).
 */
export function buildRetrievalQuery(
  latest: string,
  rewritten: string | null,
  prevUserTurns: string[],
): { query: string; askSuffix: string; switched: boolean; targetProduct: string | null; prevProduct: string | null } {
  const latestProducts = findProducts(latest);
  const target = latestProducts.length === 1 ? latestProducts[0] : null;
  const prev = lastProductIn(prevUserTurns);
  const switched = Boolean(target && prev && target.name !== prev.name);

  if (!rewritten) {
    return {
      query: latest,
      askSuffix: '',
      switched,
      targetProduct: target?.name ?? null,
      prevProduct: prev?.name ?? null,
    };
  }

  let cleanRewritten = rewritten.trim();
  if (switched && prev) {
    // Remove stale previous product name tokens so BM25 and pinned rules don't drift back.
    const escaped = prev.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleanRewritten = cleanRewritten.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ').replace(/\s{2,}/g, ' ').trim();
    // If the user switched categories (e.g. Home Loan -> Vetta card), drop stale generic words like "loan".
    if (target && prev.category !== target.category) {
      if (prev.category === 'loan') cleanRewritten = cleanRewritten.replace(/\bloans?\b/gi, ' ');
      if (prev.category === 'deposit') cleanRewritten = cleanRewritten.replace(/\b(?:fd|rd|fixed\s+deposit|recurring\s+deposit)\b/gi, ' ');
      cleanRewritten = cleanRewritten.replace(/\s{2,}/g, ' ').trim();
    }
    const query = cleanRewritten && findProducts(cleanRewritten).some((p) => p.name === target!.name)
      ? cleanRewritten
      : `${target!.name} ${latest}`.trim();
    return {
      query,
      askSuffix: cleanRewritten ? ' ' + cleanRewritten : '',
      switched: true,
      targetProduct: target!.name,
      prevProduct: prev.name,
    };
  }

  return {
    query: `${cleanRewritten} ${latest}`.trim(),
    askSuffix: ' ' + cleanRewritten,
    switched: false,
    targetProduct: target?.name ?? null,
    prevProduct: prev?.name ?? null,
  };
}

export type RewriteParseResult =
  | { kind: 'query'; query: string }
  | { kind: 'ambiguous'; candidates: string[]; topic: string }
  | { kind: 'failed' };

/**
 * Parse the single-line rewrite output from `rewriteQuery`.
 * Supports the optional `AMBIGUOUS: Product A, Product B | topic` sentinel.
 */
export function parseRewriteOutput(raw: string | null | undefined): RewriteParseResult {
  if (!raw) return { kind: 'failed' };
  const line = raw.split('\n').map((s) => s.trim()).filter(Boolean).pop()?.replace(/^["']|["']$/g, '').trim();
  if (!line || line.length >= 200) return { kind: 'failed' };

  if (/^AMBIGUOUS:/i.test(line)) {
    const body = line.replace(/^AMBIGUOUS:\s*/i, '');
    const [candPart, topicPart] = body.split('|').map((s) => s.trim());
    const candidates = (candPart || '')
      .split(/,|\/|\bor\b/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 40);
    if (candidates.length >= 2) {
      return { kind: 'ambiguous', candidates: candidates.slice(0, 4), topic: topicPart || 'details' };
    }
    return { kind: 'failed' };
  }

  return { kind: 'query', query: line };
}

export type AmbiguityRejection = 'explicit_product' | 'not_context_dependent' | 'no_prior_context' | 'single_referent' | 'no_referent' | 'ordinal_unresolved';
export type AmbiguityDecision =
  | { accept: true; candidates: string[] }
  | { accept: false; reason: AmbiguityRejection; product: ProductMention | null };

// "the first card", "the previous one" point at an earlier item; "first-year fee", "second year" are time words, not ordinals.
const ORDINAL_RE = /\b(?:first|second|third|1st|2nd|3rd|previous|earlier|former|latter)\b(?![- ]?(?:years?|months?|days?|times?|quarters?|spends?|annual))/i;

/** Products the conversation is currently "about": the most recent earlier user turn that names any product wins
 *  (so an incidental mention in an assistant reply cannot override what the user asked about); if no user turn names one,
 *  the products named in the last assistant reply. */
function currentReferents(prevUserTurns: string[], lastAssistant: string): ProductMention[] {
  for (let i = prevUserTurns.length - 1; i >= 0; i--) {
    const found = findProducts(prevUserTurns[i]);
    if (found.length) return found;
  }
  return findProducts(lastAssistant);
}

function categoryHint(latest: string): ProductCategory | null {
  if (/\bcards?\b/i.test(latest)) return 'credit_card';
  if (/\bloans?\b/i.test(latest)) return 'loan';
  if (/\b(?:fd|rd|deposits?)\b/i.test(latest)) return 'deposit';
  return null;
}

/**
 * Deterministic guard on the rewriter's `AMBIGUOUS:` output (no extra LLM call). The rewriter may raise ambiguity,
 * but it is only honoured when the conversation really leaves the reference open:
 *  - the latest message names a product itself ("Tell me about Zenith and Vetta credit cards", "and for Vetta?") -> never ambiguous;
 *  - there is no earlier context to be ambiguous about -> never ambiguous;
 *  - the latest message is not a context-dependent follow-up ("what about the charges?", "its fee") -> never ambiguous;
 *  - exactly one product is the current referent ("its annual fee" after a Zenith+ answer) -> resolved, returned in `product`;
 *  - two or more are the current referent (both named in one message) -> genuine ambiguity, candidates come from the conversation.
 */
export function decideAmbiguity(latest: string, prevUserTurns: string[], lastAssistant: string): AmbiguityDecision {
  if (findProducts(latest).length > 0) return { accept: false, reason: 'explicit_product', product: null };
  if (!prevUserTurns.length) return { accept: false, reason: 'no_prior_context', product: null };
  if (!isUnresolvedFollowup(latest)) return { accept: false, reason: 'not_context_dependent', product: null };

  if (ORDINAL_RE.test(latest)) {
    // "the first card again": the most recent product is not the referent. Ask only if the named kind has 2+ candidates in the conversation.
    const hint = categoryHint(latest);
    const seen = new Map<string, ProductMention>();
    for (const t of [...prevUserTurns, lastAssistant]) for (const p of findProducts(t)) if (!seen.has(p.name) && (!hint || p.category === hint)) seen.set(p.name, p);
    const all = [...seen.values()];
    return all.length >= 2
      ? { accept: true, candidates: all.slice(0, 4).map((p) => p.name) }
      : { accept: false, reason: 'ordinal_unresolved', product: null };
  }

  const referents = currentReferents(prevUserTurns, lastAssistant);
  if (referents.length >= 2) return { accept: true, candidates: referents.slice(0, 4).map((p) => p.name) };
  if (referents.length === 1) return { accept: false, reason: 'single_referent', product: referents[0] };
  return { accept: false, reason: 'no_referent', product: null };
}

/** Standalone retrieval prefix for a product resolved in code (same shape the rewriter produces, e.g. "Vetta credit card"). */
export function productQueryBase(p: ProductMention): string {
  return p.category === 'credit_card' ? `${p.name} credit card` : p.name;
}

/** Check if a raw latest message looks like a context-dependent follow-up lacking an explicit product. */
export function isUnresolvedFollowup(latest: string): boolean {
  if (findProducts(latest).length > 0 || detectCategory(latest) !== null) return false;
  return /\b(?:it|its|that|this|those|same|previous|first|second|charges?|fees?|eligib\w*|waiv\w*|limits?|features?|benefits?|interest|rate|emi|tenure)\b/i.test(latest)
    || latest.trim().split(/\s+/).length <= 5;
}

/**
 * Extract a pending clarification (emitted as a ```choices block) from the most recent assistant message.
 * This keeps clarification state inside the existing conversation history — no external store.
 */
export function extractPendingClarification(history: TurnLite[]): { question: string; options: string[]; topic: string } | null {
  const prevMsgs = history.slice(0, -1);
  for (let i = prevMsgs.length - 1; i >= 0; i--) {
    if (prevMsgs[i].role === 'assistant') {
      const m = prevMsgs[i].content.match(/```choices\s*(\{[\s\S]*?\})\s*```/);
      if (!m) return null;
      try {
        const parsed = JSON.parse(m[1]) as { question?: string; options?: string[] };
        if (typeof parsed.question === 'string' && Array.isArray(parsed.options) && parsed.options.length >= 2) {
          const topicMatch = parsed.question.match(/['’]s\s+([^?.!]+)/i) || parsed.question.match(/about\s+.+?\s+(charges?|fees?|eligibility|interest rate|details|benefits?)/i);
          return {
            question: parsed.question,
            options: parsed.options.filter((o): o is string => typeof o === 'string'),
            topic: topicMatch ? topicMatch[1].trim() : 'details',
          };
        }
      } catch {
        return null;
      }
      return null;
    }
  }
  return null;
}

/**
 * If the previous assistant turn asked a clarification and the user replied with one of the options,
 * return the resolved standalone query combining the selected option and the original topic.
 */
export function resolveClarificationReply(latest: string, history: TurnLite[]): string | null {
  const pending = extractPendingClarification(history);
  if (!pending) return null;
  const trimmed = latest.trim().replace(/[?.!,]+$/g, '');
  if (!trimmed || trimmed.length > 60) return null;
  const lower = trimmed.toLowerCase();
  const matched = pending.options.find((opt) => {
    const o = opt.toLowerCase();
    return o === lower || lower === o.replace(/\s+credit\s+card$/i, '') || o.includes(lower) && lower.length >= 3;
  });
  if (!matched) return null;
  // Also recover the original user question before the clarification if available.
  const prevUsers = history.slice(0, -1).filter((m) => m.role === 'user').map((m) => m.content.trim());
  const origAsk = prevUsers[prevUsers.length - 1] || '';
  if (origAsk && !findProducts(origAsk).length) {
    const cleanedAsk = origAsk.replace(/^(?:what|how)\s+about\s+/i, '').replace(/^(?:and\s+)/i, '').replace(/\?+$/g, '').trim();
    return `${matched} ${cleanedAsk}`.trim();
  }
  return `${matched} ${pending.topic}`.trim();
}
