// Turning one crawled page into what Tara stores: a cleaned document, its retrieval chunks and its data tables.
import { createHash } from 'node:crypto';
import { tokens, slugName, cleanTitle, chunkPage, TITLES as TITLES_ } from '../retrieval/lexical.ts';
const TITLES: Record<string, string> = TITLES_;

export type RawPage = { url: string; title?: string; source?: string; text: string; rte?: boolean };
export type Table = { product: string; heading: string; effective: string | null; columns: string[]; rows: string[][] };
export type Prepared = { url: string; title: string; source: string; text: string; hash: string; chunks: string[]; tables: Table[] };

export const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);

export const isApprovedAuUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && /^(?:www\.)?au\.bank\.in$/i.test(parsed.hostname);
  } catch {
    return false;
  }
};

// Page kinds, from the URL: rate pages are the source of truth for figures; blogs describe banking in general.
export function sourceOf(url: string, given?: string): string {
  if (/\/interest-rates?\//i.test(url)) return 'rates';
  if (/\/support\//i.test(url)) return 'support';
  // multi-product FAQ pages (/loans-faq, /term-deposits-faq, /faq/...): help text, not one product's page, so they
  // don't get the product-page boost in search and crowd out the product the question is about
  if (/^https:\/\/www\.au\.bank\.in\/[^/]*faqs?([-/][^/]*)?$/i.test(url)) return 'support';
  if (/\/blogs?\//i.test(url)) return 'blog';
  return given === 'blog' ? 'blog' : given || 'product';
}

// Product key for a rate page ("/interest-rates/fixed-deposit-interest-rates" -> "fixed_deposit").
const RATE_PRODUCT: Record<string, string> = { ahl: 'home_loan', lag: 'gold_loan', 'small-business-loan': 'business_loan_unsecured', 'small-business-loans': 'business_loan_secured' };
export function productOf(url: string): string {
  const seg = (url.replace(/\/+$/, '').split('/').pop() || '').toLowerCase();
  return RATE_PRODUCT[seg] || seg.replace(/-?interest-rates?-?/g, '').replace(/-/g, '_') || 'other';
}

// Site-wide widgets that the crawler picks up on most product pages (footer promos, "related blogs" teasers, the blog
// category list, the search box, the refer-a-friend strip). They say nothing about the page's product and, repeated on
// hundreds of pages, crowd real sections out of search. Only these exact blocks are removed; see KNOWLEDGE-STORAGE.txt.
export function stripBoilerplate(text: string): string {
  return (text + '\n')
    .replace(/^## National presence\n[\s\S]*?\n## Sustained growth\n[^\n]*\n/m, '')            // "3,000+ touchpoints … balance sheet" promo
    .replace(/^- \n View balance and transactions\n- \n Download account statement\n- \n Request cheque book\n Download the app\n [^\n]*customers banking on app\n(?:- \n Xpress EMI\n- \n Silverspoon Dining Program\n- \n [^\n]*AU Rewardz\n Learn More\n Apply Now\n)?/m, '') // app promo strip
    .replace(/^Quick links\n Claim\n Renewal\n Add-on insurance\n(?:- \n)*/m, '')             // insurance quick-links strip
    .replace(/^(?:## )?Not sure (?:which product|if this card) is right for you\?\n[\s\S]{0,160}?\n 24x7 help\n (?:Get support|Ask Auro anything)\n/gm, '') // "personal assistance / 24x7 help" box
    .replace(/^## \n [^\n]+\n \d+ min read\n [A-Z][a-z]{2} \d{1,2}, \d{4}\n/gm, '')              // related-blog teasers
    .replace(/^## \n Great things are best enjoyed together\n Refer this account to your friends and family\.\n Share\n/m, '')
    .replace(/^ ?Great things are best enjoyed together\n Refer this account to your friends and family\.\n Share\n/m, '')
    .replace(/^ Try Saying Something\n No results found\n/m, '')                                  // empty search box
    .replace(/(?:^## [^\n]+\n \d+ Articles\n)+/gm, '')                                             // blog category list (twice)
    .replace(/^ Enter a valid mobile number\n/gm, '')
    .replace(/^(?:## \n)? ?AU Personal Loan\n We Help You Fulfill All Your Dreams\n(?:[^\n]*\n){0,10}? Know More\n/m, '') // app widget on card pages (credit score, balances, MF)
    .replace(/^ On clicking the link you will be leaving AU small Finance Bank[^\n]*\n Proceed\n/gim, '') // third-party exit notice
    .replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}

export function prepare(p: RawPage): Prepared | null {
  if (!p.text || !p.url || !isApprovedAuUrl(p.url)) return null;
  const source = sourceOf(p.url, p.source);
  if (source === 'blog' && p.rte === false) return null; // blog listing pages: teasers only
  // The site hides emails behind "[email protected]" (Cloudflare); never let the model repeat that text.
  // Non-breaking and other odd spaces -> plain spaces. The crawler does this too, but the store must not depend on it:
  // a heading with \u00a0 is a different string, so its rate table looks "changed" and exact matching fails.
  const plain = p.text.replace(/[\u00a0\u2007\u202f\u200b]/g, ' ').replace(/[ \t]+/g, ' ');
  const text = stripBoilerplate(plain.replace(/\[email\s*protected\]/gi, '(email address shown on au.bank.in)'));
  let title = TITLES[p.url] || cleanTitle((p.title || '').replace(/[\u00a0\u2007\u202f\u200b]/g, ' '));
  const name = source === 'product' ? slugName(p.url) : '';
  // Slogan titles ("Get Premium Rewards...") -> the product name from the URL, so every section is findable by product name.
  if (name && !TITLES[p.url] && !tokens(title).some((t: string) => tokens(name).includes(t))) title = name;
  if (!title) title = slugName(p.url) || 'AU Bank';
  return { url: p.url, title, source, text, hash: sha(text), chunks: chunkPage({ text }), tables: extractTables(p.url, text, source) };
}

// Tables are printed as "cell | cell | cell |" lines (sometimes one cell per line, continued with " | ").
export function extractTables(url: string, text: string, source: string): Table[] {
  if (source !== 'rates' && source !== 'product') return [];
  const lines = text.replace(/\n[ \t]*\|/g, ' |').split('\n');
  const out: Table[] = [];
  let i = 0;
  while (i < lines.length) {
    if ((lines[i].match(/\|/g) || []).length < 1 || !/\|\s*\S/.test(lines[i] + ' x')) { i++; continue; }
    const start = i, rows: string[][] = [];
    while (i < lines.length && lines[i].includes('|')) {
      const cells = lines[i].split('|').map((c) => c.replace(/\s+/g, ' ').trim());
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.some(Boolean)) rows.push(cells);
      i++;
    }
    if (rows.length < 2 || !rows.some((r) => r.some((c) => /\d/.test(c)))) continue;
    // heading and effective date: the nearest non-table lines above the table
    const above = lines.slice(Math.max(0, start - 4), start).map((l) => l.replace(/^#+\s*/, '').trim()).filter(Boolean);
    const effective = above.map((l) => l.match(/(?:w\.?e\.?f\.?|with effect from|effective from)[^|]{0,40}|period\s+[A-Z][^|]{0,40}/i)?.[0]).find(Boolean) || null;
    const heading = above.filter((l) => !/w\.?e\.?f/i.test(l)).pop() || above.pop() || 'Table';
    const width = Math.max(...rows.map((r) => r.length));
    out.push({ product: productOf(url), heading: heading.slice(0, 200), effective: effective?.trim() || null, columns: rows[0].concat(Array(width - rows[0].length).fill('')), rows: rows.slice(1) });
  }
  return out;
}
