// Retrieval over crawled au.bank.in pages (data/pages.jsonl). Dependency-free BM25.
// Pages are split into ~900-char chunks along headings; search() returns the best chunks with their source URL.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'data', 'pages.jsonl');
const STOP = new Set(('a an the and or of to in on for with is are was be by as at it this that from your you my me i we our can do does how what which ' +
  'when where why will would should could about into than then there their them they its also not no yes if so all any more most some such only ' +
  'au bank banks banking small finance ka ki ke hai hain kya kaise mein me se ko aur ya bhi par kar karna karein kare tha the ' +
  // presentation words: they say how to show the answer, not what it is about
  'show chart charts graph graphs plot table tables visual display give tell list please different various dikhao batao bataiye ' +
  'much many kitna kitni kitne get').split(' '));
// Questions about numbers (rates, fees, charges, EMI) should prefer sections that actually contain those numbers.
const NUMERIC_Q = /\b(rate|rates|interest|fee|fees|charge|charges|emi|byaj|byaaj|shulk|percent|slab|slabs|tenure|tenures|yield|maturity|returns?|earn|cost|costs|price|annual|yearly|per year|joining|renewal|how much will i (?:get|earn)|milega)\b|%/i;
// Everyday words in questions -> the words the bank's pages use (added to the question only; the index is unchanged).
const QUERY_SYNONYMS = [
  [/\beligible\b|\bwho can (?:open|apply|get|take)\b/gi, 'eligibility'], [/\b(?:goes |go |going )?up ?to\b(?=.{0,15}\d)/gi, 'maximum'], [/\bmax\b/gi, 'maximum'], [/\bmin\b/gi, 'minimum'],
  [/\b(?:shortest|longest)\b/gi, 'minimum maximum tenure'], [/\brepayment period\b|\bloan period\b/gi, 'tenure'],
  [/\b(?:miss|missed|skip|skipped|late|delay(?:ed)?)\b(?=.{0,30}\b(?:emi|payment|instal))|\b(?:emi|instal\w*|payment)\b(?=.{0,15}\b(?:late|delayed|missed|overdue)\b)/gi, 'overdue charges'],
];
// Questions about opening hours / availability.
const TIME_Q = /\b(timings?|hours?|open(?:ing)? time|what time|24\s*[x×*]\s*7|available (?:on|at|till|until)|sunday|holiday|closing time)\b/i;
// A few Hindi/Hinglish words mapped to the English terms used on the site.
const ALIAS = { khata: 'account', khaata: 'account', byaj: 'interest', byaaj: 'interest', karz: 'loan', karza: 'loan', rin: 'loan',
  shulk: 'charges', fees: 'fee', charge: 'charges', kho: 'lost', gaya: 'lost', chori: 'stolen', jama: 'deposit', bachat: 'savings',
  khol: 'open', khole: 'open', kholna: 'open', kholen: 'open', band: 'close', milega: 'get', card: 'card',
  // everyday words for a child -> the Kids account pages
  son: 'son kid', daughter: 'daughter kid', child: 'child kid', children: 'children kid', minor: 'minor kid', beta: 'kid', beti: 'kid',
  compounded: 'compound', compounding: 'compound', compounds: 'compound',
  fd: 'fixed deposit fd', rd: 'recurring deposit rd', cc: 'credit card', emi: 'emi', upi: 'upi', kyc: 'kyc', nri: 'nri' };

// Rate pages whose URL is a code, not words (au.bank.in/interest-rate/ahl is the home loan rate page).
const RATE_SLUG_WORDS = {
  ahl: 'home housing loan', lag: 'gold loan', 'small-business-loan': 'business loan msme', 'small-business-loans': 'business loan msme',
  'micro-loans': 'micro loan', 'institutional-finance': 'institutional finance', 'au-fcnr': 'fcnr', 'rates-previous-quarter-roi': 'previous quarter roi',
};
// Words too common to pick a rate page on their own ("personal loan rate" must not pin the micro-loan page just because of "loan").
const GENERIC = new Set(['loan', 'deposit', 'fixed', 'account', 'interest', 'rate', 'fd', 'sav']);
// Questions that need one specific official page, whatever the keyword scores say.
const PINS = [
  // contact numbers / emails / complaints, and lost or stolen cards (the contact page lists the card blocking helplines)
  [/customer\s*care|contact|help\s*line|toll[- ]?free|phone number|call (?:the bank|au|you)|e-?mail|whatsapp number|\breach (?:au|the bank|you)\b|from abroad|overseas|outside india|international (?:number|helpline)|complaint|grievance|lost|stolen|chori|kho gaya|block (?:my |the )?card|hotlist|fraud/i,
    { url: 'https://www.au.bank.in/support/contact-us', title: 'Contact Us', marker: 'Banking Services (Toll-Free)' }],
  // how FD interest is compounded / paid out: note 11 under the FD rate tables
  [/\bcompound|(?:fd|fixed deposit)\b.{0,40}\b(?:payout|paid out|credited)\b|\binterest (?:payout|credited)\b.{0,30}\b(?:fd|fixed deposit)/i,
    { url: 'https://www.au.bank.in/interest-rates/fixed-deposit-interest-rates', title: 'Fixed Deposit Interest Rates: terms (compounding and payout)', marker: 'Interest compounding frequency' }],
  // WhatsApp banking: the number and how to start are in the AU 0101 app FAQs, not on the WhatsApp banking page
  [/whats\s?app/i,
    { url: 'https://www.au.bank.in/personal-banking/digital-banking/au-0101-mobile-banking-app/faqs', title: 'AU 0101 App FAQs: WhatsApp Banking', marker: 'How can I access WhatsApp Banking' }],
  // closing an FD early: AU's own penalty is in the notes under the FD rate tables (blogs only describe "most banks")
  [/premature|before maturity|break(?:ing)?\s+(?:[\w-]+\s+){0,3}(?:fd|fixed deposit)|(?:fd|fixed deposit)\b.{0,30}\b(?:early|break|tod|withdraw|close|closure)|close (?:my |an |the )?(?:fd|fixed deposit)/i,
    { url: 'https://www.au.bank.in/interest-rates/fixed-deposit-interest-rates', title: 'Fixed Deposit Interest Rates: terms (premature closure)', marker: 'The penalty on premature closure' }],
];
// "What loans do you offer / compare all loans": one excerpt per main product page, holding that page's figure lines
// (amount, tenure, fees, LTV), so the answer can list and compare them instead of quoting blog posts.
const OVERVIEWS = [
  [/\b(?:types?|kinds?|all|list|which|what|various|different)\b(?:\s+[\w-]+){0,4}\s+loans\b|\bloans?\b.{0,25}\b(?:available|offered|on offer|do you (?:have|offer|provide)|does au (?:have|offer|provide))\b|\bloan (?:options|products|types)\b|\b(?:compare|comparison of)\s+(?:all\s+|the\s+|your\s+|au\s+)?loans\b/i, [
    ['https://www.au.bank.in/personal-banking/personal-loan', 'AU Personal Loan'],
    ['https://www.au.bank.in/personal-banking/home-loan/home-purchase-loan', 'Home Loan (Home Purchase Loan)'],
    ['https://www.au.bank.in/personal-banking/gold-loan', 'AU Gold Loan'],
    ['https://www.au.bank.in/personal-banking/loan-against-property', 'Loan Against Property'],
    ['https://www.au.bank.in/personal-banking/vehicle-loan/two-wheeler-loan', 'Vehicle Loans (Two-Wheeler Loan)'],
    ['https://www.au.bank.in/personal-banking/loan-against-vehicle/loan-against-car', 'Loan Against Car'],
  ]],
];
const FIGURE_LINE = /₹|\brs\.?\s?\d|\binr\b|\d\s?%|\blakh|\bcrore|\btenure\b|\bltv\b|\d+\s*(?:years?|months?)\b/i;
// Clearer titles for rate pages whose own title doesn't say which product they cover.
const TITLES = {
  'https://www.au.bank.in/interest-rate/ahl': 'Home Loan Interest Rates (AU Affordable Housing Loan)',
  'https://www.au.bank.in/interest-rate/lag': 'Gold Loan Interest Rates (AU Loan Against Gold)',
};

// Light stemmer: plural first, then -ing ("savings" -> "saving" -> "sav"; "rates" -> "rate", not "rat").
const stem = (w) => {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(?:ss|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  return w;
};
function tokens(text) {
  const out = [];
  // "Zenith+" / "Zenith⁺" / "Altura+" are different cards from "Zenith" / "Altura": keep the plus as part of the word.
  const t = text.toLowerCase().normalize('NFKC').replace(/([a-z])\s?\+(?![\w])/g, '$1plus');
  for (let w of t.match(/[a-z0-9ऀ-ॿ]+/g) || []) {
    if (ALIAS[w]) { out.push(...ALIAS[w].split(' ').map(stem)); continue; }
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

// The product name from the URL ("/credit-cards/zenith-plus-credit-card" -> "Zenith+ Credit Card").
const slugName = (url) => {
  const seg = (url.split('?')[0].replace(/\/+$/, '').split('/').pop() || '').toLowerCase();
  if (!seg || /^\d+$/.test(seg)) return '';
  return seg.replace(/-plus\b/g, '+').split('-').filter(Boolean).map((w) => (w.length <= 3 && !/[aeiou]/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
};
const cleanTitle = (t) => t.replace(/^[#\s]+/, '').replace(/\s*\|\s*AU Small Finance Bank\s*$/i, '').replace(/\s+/g, ' ').trim();

function chunkPage(p) {
  const parts = p.text.split(/\n(?=## )/);
  const chunks = [];
  let cur = '';
  for (const part of parts) {
    if (cur && (cur + part).length > 900) { chunks.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + part;
    while (cur.length > 1400) { // very long section: hard split on a line break
      const cut = cur.lastIndexOf('\n', 1000) > 400 ? cur.lastIndexOf('\n', 1000) : 1000;
      chunks.push(cur.slice(0, cut)); cur = cur.slice(cut);
    }
  }
  if (cur.trim()) chunks.push(cur);
  return chunks.map((c) => c.replace(/^## /gm, '').trim()).filter((c) => c.length > 80);
}

let INDEX = null;
function load() {
  const t0 = Date.now();
  const docs = [];
  const seen = new Set();
  if (!fs.existsSync(FILE)) { INDEX = { docs, df: new Map(), avg: 1 }; return INDEX; }
  // Read all rows; if a page was crawled more than once (repair passes), keep the longest version.
  const best = new Map();
  for (const line of fs.readFileSync(FILE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let p; try { p = JSON.parse(line); } catch { continue; }
    if (!p.text) continue;
    // The site hides emails behind "[email protected]" (Cloudflare); the model must not repeat that text.
    p.text = p.text.replace(/\[email[\s\u00a0]*protected\]/gi, '(email address shown on au.bank.in)');
    const prev = best.get(p.url);
    if (!prev || p.text.length > prev.text.length) best.set(p.url, p);
  }
  for (const p of best.values()) {
    if (p.source === 'blog' && p.rte === false) continue; // blog listing/category pages: only teasers
    seen.add(p.url);
    let title = TITLES[p.url] || cleanTitle(p.title || '');
    // Many product pages are titled with a slogan ("Get Premium Rewards Just Like Your Lifestyle"); use the product name from the
    // URL instead, so every section of the page (e.g. its fees table) is findable by the product's name.
    const name = p.source === 'product' ? slugName(p.url) : '';
    if (name && !TITLES[p.url] && !tokens(title).some((t) => tokens(name).includes(t))) title = name;
    for (const text of chunkPage(p)) {
      const toks = tokens(title + ' ' + title + ' ' + (name && name !== title ? name + ' ' : '') + text); // title counted twice as a mild boost
      const tf = new Map(); for (const k of toks) tf.set(k, (tf.get(k) || 0) + 1);
      docs.push({ url: p.url, title, source: p.source || 'blog', text, tf, len: toks.length });
    }
  }
  // Identical sections reachable at two URLs (e.g. /interest-rate and /interest-rates) are indexed once.
  const seenText = new Set();
  for (let i = docs.length - 1; i >= 0; i--) { const k = docs[i].text.slice(0, 400); if (seenText.has(k)) docs.splice(i, 1); else seenText.add(k); }
  for (const d of docs) {
    d.nums = (d.text.match(/\d(\.\d+)?\s*%|₹\s*\d/g) || []).length; // how "table-like" a section is
    // product pages only: the title words that name the product ("AU Personal Loan" -> personal, loan)
    const tk = d.source === 'product' && !/\/(support|blogs?)\//.test(d.url) ? [...new Set(tokens(d.title))] : [];
    d.titleKey = tk.length && tk.length <= 3 && tk.some((t) => !GENERIC.has(t)) ? tk : null; // not "Fixed Deposits", "Deposits"
    d.eligHead = /^[^\n]{0,60}eligib/i.test(d.text);
    d.hasTime = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|24\s*[x×*]\s*7|24\s*hours/i.test(d.text);
  }
  const df = new Map();
  for (const d of docs) for (const k of d.tf.keys()) df.set(k, (df.get(k) || 0) + 1);
  // Words that appear in product page titles: product names live here ("zenith", "altura"); support FAQ titles are questions, so they don't count.
  const titleWords = new Set(docs.filter((d) => d.source === 'product' && !/\/support\//.test(d.url)).flatMap((d) => tokens(d.title)));
  const avg = docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1);
  // Official rate pages (/interest-rates/<product> and /interest-rate/<code>): their tables are the source of truth for rate questions.
  const ratePages = new Map();
  for (const d of docs) {
    const m = d.url.match(/\/interest-rates?\/([a-z0-9-]+)\/?$/i); if (!m) continue;
    const name = RATE_SLUG_WORDS[m[1].toLowerCase()] || m[1].replace(/-/g, ' ');
    // 'fd' expands to "fixed deposit fd", so drop the extra 'fd' to keep slugs comparable
    if (!ratePages.has(d.url)) ratePages.set(d.url, { slug: [...new Set(tokens(name))].filter((t) => !['interest', 'rate', 'fd'].includes(t)), chunks: [] });
    ratePages.get(d.url).chunks.push(d);
  }
  INDEX = { docs, df, avg, pages: seen.size, ratePages, titleWords };
  console.log(`rag: ${seen.size} pages, ${docs.length} chunks indexed in ${Date.now() - t0}ms`);
  return INDEX;
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function closestWord(t, words) {
  const max = t.length >= 7 ? 2 : 1;
  let best = null, bestD = max + 1;
  for (const w of words) {
    if (w[0] !== t[0] || Math.abs(w.length - t.length) > max) continue;
    const d = editDistance(t, w); if (d < bestD) { best = w; bestD = d; }
  }
  return best;
}

function search(query, k = 5) {
  const { docs, df, avg, ratePages, titleWords } = INDEX || load();
  if (!docs.length) return [];
  // Typos in product names ("zenit", "altra"): a word the site never uses, 1-2 letters away from a product-name word, is read as that word.
  // In a question, "Altura Plus" written out is the Altura+ card (on the site's own pages "plus" can be ordinary prose, so only here).
  // "my 8 year old son": the age matters, the words "year"/"old" only pull in unrelated pages
  query = query.replace(/\b([a-z]{3,})\s+plus\b/gi, '$1+').replace(/\b(\d{1,3})\s*(?:-\s*)?(?:years?|yrs?)(?:\s*-?\s*old)?\b/gi, 'age $1');
  for (const [re, add] of QUERY_SYNONYMS) query = query.replace(re, (m) => m + ' ' + add);
  // "... in a pie chart / as a table": the answer's format, not its topic, so it must not steer the search
  query = query.replace(/\b(?:in|as|with|using|into|on)?\s*(?:a|an)?\s*(?:pie|bar|line|donut|column|area)?\s*\b(?:charts?|graphs?|tables?|diagrams?|visuals?)\b/gi, ' ');
  query = query.replace(/\b(?:explain(?: it| this)?|tell me|answer)?\s*(?:in|within)\s+(?:\d+|one|two|three|four|five|a few|short|brief|simple)\s*(?:lines?|points?|words?|sentences?|bullets?)?\b|\b(?:in short|briefly|keep it short)\b/gi, ' ');
  const q = [...new Set(tokens(query).map((t) => (df.has(t) || t.length < 4 || /\d/.test(t) ? t : closestWord(t, titleWords) || t)))];
  if (!q.length) return [];
  const N = docs.length, k1 = 1.2, b = 0.75, numeric = NUMERIC_Q.test(query), timeQ = TIME_Q.test(query);
  // The rarest word in the question is usually the product name ("zenith", "altura"). Sections without it are
  // likely about a different product, and facts from them tend to leak into the answer, so they rank lower.
  const rare = q.filter((t) => titleWords.has(t) && df.get(t) && df.get(t) < N * 0.01).sort((a, b2) => df.get(a) - df.get(b2))[0];
  const qset = new Set(q), eligQ = qset.has('eligibility');
  const scored = [];
  for (const d of docs) {
    let s = 0;
    for (const t of q) {
      const f = d.tf.get(t); if (!f) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / avg));
    }
    if (s <= 0) continue;
    if (rare && !d.tf.has(rare)) s *= 0.5;
    if (eligQ && d.eligHead) s *= 1.4; // "who can open / am I eligible": the section headed Eligibility
    // The question names this product (every word of its page title, e.g. "personal loan", "video banking"): its own page first.
    if (d.titleKey && d.titleKey.every((t) => qset.has(t))) s *= 1.5;
    if (d.source === 'product') s *= 1.25; // product pages hold the official figures
    if (numeric) s *= 1 + Math.min(0.6, d.nums / 15); // rate/fee questions: favour sections with real figures
    if (timeQ && d.hasTime) s *= 1.5; // timing questions: favour sections that state clock times
    scored.push([s, d]);
  }
  scored.sort((a, b2) => b2[0] - a[0]);
  const out = [], perUrl = new Map();
  const pinned = new Set();
  // Pinned official pages (e.g. the contact page for helpline questions): add their most specific section.
  for (const [re, pin] of PINS) {
    if (!re.test(query)) continue;
    const d = docs.find((x) => x.text.includes(pin.marker));
    if (d) { out.push({ score: 98, url: pin.url, title: pin.title, text: d.text.slice(Math.max(0, d.text.indexOf(pin.marker) - 450)) }); perUrl.set(pin.url, Math.max(perUrl.get(pin.url) || 0, 1)); pinned.add(pin.url); }
  }
  // Overview questions ("types of loans"): one figure summary per main product page.
  for (const [re, pages] of OVERVIEWS) {
    if (!re.test(query)) continue;
    for (const [url, title] of pages) {
      const lines = [...new Set(docs.filter((d) => d.url === url).flatMap((d) => d.text.split('\n')).map((l) => l.replace(/\s+/g, ' ').trim())
        .filter((l) => l.length > 12 && l.length < 400 && FIGURE_LINE.test(l) && !/balance sheet|lakh customers|₹ 150000/i.test(l)))];
      if (lines.length) { out.push({ score: 97, url, title, text: lines.join('\n').slice(0, 950) }); perUrl.set(url, 2); }
    }
    k = Math.max(k, out.length);
  }
  // Rate question about a product with an official rate page: put that page's tables first.
  if (numeric && ratePages) {
    const qs = new Set(q.filter((t) => t !== 'fd'));
    let best = null, bestScore = 0;
    for (const [url, p] of ratePages) {
      if (!p.slug.length) continue;
      const hits = p.slug.filter((t) => qs.has(t)), hit = hits.length, fit = hit / p.slug.length;
      // a page with a distinctive word in its name (gold, home, bulk, green...) needs that word in the question
      const distinctive = p.slug.some((t) => !GENERIC.has(t));
      if (distinctive && !hits.some((t) => !GENERIC.has(t))) continue;
      if (fit >= 0.5 && hit + fit > bestScore) { best = { url, ...p }; bestScore = hit + fit; }
    }
    if (best) {
      // the page's first table, plus the other table section that best matches the question (e.g. "senior citizen")
      const [first, ...rest] = best.chunks;
      const generic = new Set([...best.slug, 'interest', 'rate', 'fd']);
      const extra = rest.filter((d) => d.nums > 5)
        .map((d) => ({ d, hits: q.filter((t) => !generic.has(t) && d.tf.has(t)).length }))
        .sort((a, b2) => b2.hits - a.hits || b2.d.nums - a.d.nums)[0];
      for (const d of [first, extra && extra.d].filter(Boolean)) out.push({ score: 99, url: d.url, title: d.title, text: d.text });
      perUrl.set(best.url, 2);
    }
  }
  // A comparison ("Zenith vs Zenith+") names 2+ products: make sure each one's best section is included.
  const named = q.filter((t) => titleWords.has(t) && df.get(t) < N * 0.01);
  if (named.length >= 2) {
    for (const t of named) {
      if (out.length >= k - 1) break;
      // that product's own page section sharing the most other question words ("joining fee"), ties by score
      const rest = q.filter((w) => !named.includes(w));
      const hit = scored.filter(([, d]) => d.titleKey && d.titleKey.includes(t) && !out.some((o) => o.text === d.text))
        .map(([sc, d]) => [sc, d, rest.filter((w) => d.tf.has(w)).length]).sort((a, b2) => b2[2] - a[2] || b2[0] - a[0])[0];
      if (hit) { const d = hit[1]; out.push({ score: +hit[0].toFixed(2), url: d.url, title: d.title, text: d.text }); perUrl.set(d.url, (perUrl.get(d.url) || 0) + 1); }
    }
  }
  for (const [score, d] of scored) {
    if (out.some((o) => o.text === d.text)) continue;
    if ((perUrl.get(d.url) || 0) >= 2) continue;
    perUrl.set(d.url, (perUrl.get(d.url) || 0) + 1);
    out.push({ score: +score.toFixed(2), url: d.url, title: d.title, text: d.text });
    if (out.length >= k) break;
  }
  return out;
}

// Re-index automatically when the crawl file changes (debounced), so new pages are used without a restart.
let timer = null;
fs.watchFile(FILE, { interval: 5000 }, () => { clearTimeout(timer); timer = setTimeout(load, 3000); }).unref();

module.exports = { load, search, stats: () => ({ pages: INDEX?.pages || 0, chunks: INDEX?.docs.length || 0 }) };
