// Multi-part questions ("FD rate for seniors? and how do I block my card, also what's the personal loan fee"): split them into
// their separate asks, so each one gets its own excerpts and the model is told to answer every one.
const ASK_WORDS = '(?:what|whats|what\'s|how|which|when|where|why|who|can|could|do|does|is|are|will|should|tell|show|give|explain|list|compare|i want|i need)';
export const PRODUCT_RE = /\b(?:loans?|cards?|accounts?|mclr|video banking|whatsapp|fd|fds|deposits?|rd|upi|app|net ?banking|kyc|insurance|locker|cheque|neft|rtgs|imps|customer care|branch|atm|emi|sip|mutual funds?|gold|nri|wallet|fastag)\b/i;
// What is being asked about a product: a part with one of these is its own question even if the product is implied ("what is its daily limit").
const TOPIC_RE = /\b(?:rates?|interest|mclr|fees?|charges?|penalty|limits?|tenure|age|balance|documents?|timings?|hours|lock-?in|number|helpline|eligib\w*|ltv|waive\w*|benefits?|lounge\w*|surcharge|processing|valuation|minimum|maximum|max|min)\b/i;
const SPLIT_RE = new RegExp(`\\?+|;|\\n+|\\.\\s+(?=[A-Z])|\\b(?:and also|also|as well as)\\b|\\b(?:and|&)\\s+(?=${ASK_WORDS}\\b)|\\b(?:and|&)\\s+(?=(?:the\\s+|an?\\s+)?(?:[\\w+]+\\s+){0,2}(?:loans?|cards?|accounts?|fd|rd)\\b)|\\b(?:and|&)\\s+(?=(?:the\\s+|its\\s+|their\\s+)?(?:[\\w-]+\\s+)?${TOPIC_RE.source.slice(2, -2)}\\b)|,\\s+`, 'i');
// A part that only names a format or filler ("compare in a chart", "explain in short") belongs to the part before it.
const FORMAT_ONLY = /^(?:(?:and|also|please|pls|can|could|you|me|give|show|make|explain|compare|them|it|all|in|into|as|a|an|the|with|using|short|brief|detail|detailed|simple|words?|points?|bullets?|lines?|\d+|pie|bar|line|donut|charts?|graphs?|tables?|lists?|format|telugu|hindi|tamil|english)\b[\s,.!]*)+$/i;
export function splitAsks(text: string): string[] {
  const parts: string[] = [];
  for (let t of text.split(SPLIT_RE)) {
    t = (t || '').trim().replace(/^(?:and|&|,)\s+/i, '').replace(/[\s,.!]+$/, '');
    if (!t) continue;
    if (parts.length && (FORMAT_ONLY.test(t) || t.split(/\s+/).length < 3)) parts[parts.length - 1] += ' ' + t;
    else parts.push(t);
  }
  // A clause that names no product ("show me what I will get", "I am travelling abroad") is part of its neighbour's question.
  for (let i = parts.length - 1; i >= 0 && parts.length > 1; i--) {
    if (PRODUCT_RE.test(parts[i]) || TOPIC_RE.test(parts[i])) continue;
    if (i > 0) parts[i - 1] += ', ' + parts[i]; else parts[1] = parts[0] + ', ' + parts[1];
    parts.splice(i, 1);
  }
  return parts.filter((t) => t.split(/\s+/).length >= 3);
}
// The product an implied part is about: the nearest earlier part that names one ("Gold loan rate, LTV, processing charges"),
// else the nearest later one ("What is the minimum amount and lock-in for the tax saving FD?").
function subjectOf(asks: string[], i: number): string {
  const order = [...asks.keys()].slice(0, i).reverse().concat([...asks.keys()].slice(i + 1)); // nearest earlier first, then later ones
  for (const j of order) {
    // just the product names, each with up to two words before it ("Kids account", "tax saving FD", "Gold loan"), not the whole question
    const names = [...asks[j].matchAll(new RegExp(`(?:[\\w+]+\\s+){0,2}${PRODUCT_RE.source.replace(/^\\b/, '\\b')}`, 'gi'))].map((m) => m[0]);
    if (names.length) return names.join(' ');
  }
  return asks[i - 1] ?? asks[i + 1] ?? '';
}
// Words about the answer's form ("compare them in a chart", "in a table") help the answer, not the search: they pull in the wrong sections.
const FORM_TAIL = /\s*\b(?:and\s+)?(?:(?:please\s+)?(?:compare|show|give|make|put|display|draw|plot)\b[^,;]*?\b(?:charts?|graphs?|tables?|lists?|bullets?|points?)|compare (?:them|both|it|these|those)|in (?:a |an )?(?:charts?|graphs?|tables?|lists?|bullets?|points?))\b.*$/i;
// "Laksya card fee": AU titles these sections "Fees & Charges" / "annual fee" / "joining fee", so a bare "fee" also searches those words.
const FEE_WORDS = (a: string) => (/\b(?:fees?|charges?)\b/i.test(a) && !/\b(?:annual|joining|processing|late|foreclosure|prepayment)\b/i.test(a) ? ' annual joining fees charges' : '');
export const searchText = (a: string) => { const t = a.replace(FORM_TAIL, '').trim() || a; return t + FEE_WORDS(t); };
// One search per ask, merged turn by turn, so a second or third question isn't crowded out by the first.
export async function searchAsks<H extends { url: string; text: string }>(asks: string[], search: (q: string, k: number) => Promise<H[]>, extra = ''): Promise<H[]> {
  // "does it have", "what is the max tenure": a short part or one with a pronoun is searched with the part before it
  const lists = await Promise.all(asks.map((a, i) => search(((i && /\b(?:it|its|this|that|they|them|these|those|same)\b/i.test(a)) || !PRODUCT_RE.test(a) ? subjectOf(asks, i) + ' ' : '') + searchText(a) + extra, 3))), out: H[] = [];
  for (let i = 0; i < 3; i++) for (const l of lists) {
    const h = l[i]; if (h && !out.some((o) => o.url === h.url && o.text === h.text)) out.push(h);
  }
  return out.slice(0, 7);
}

