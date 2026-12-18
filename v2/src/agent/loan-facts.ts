// Loan questions ("EMI for a 20 lakh home loan for 15 years", "car loan processing fee", "gold loan interest rate") are answered
// from AU's own loan tables, read here in code: the starting rate ("9.99% onwards"), the rates actually charged in the latest
// published quarter, the fees table copied row by row, and the EMI / processing fee worked out in code. The model never picks a
// rate or does the arithmetic. AU publishes no rate for some loans (vehicle loans): then no EMI is computed unless the user
// names a rate, and the model is told not to assume one.
import { q } from '../db/pool.ts';
import { amountIn } from './rate-facts.ts';

type Table = { url: string; product: string; heading: string; columns: string[]; rows: string[][] };
type Facts = { block: string; source?: { title: string; url: string; text: string } };

const LOANS: { re: RegExp; name: string; products: string[]; prefer?: RegExp }[] = [
  { re: /home loan|housing loan|house loan|affordable housing|\bhl\b|loan for (?:a |my )?(?:house|home|flat)/, name: 'Home Loan (Affordable Housing Loan)', products: ['home_loan'] },
  { re: /business loan|\bmsme\b|small business|working capital|\blap\b|loan against property/, name: 'Small Business Loan', products: ['business_loan_secured', 'business_loan_unsecured'] },
  { re: /gold loan|loan against gold/, name: 'Gold Loan', products: ['gold_loan'] },
  { re: /micro ?loan|micro ?finance/, name: 'Micro Loan', products: ['micro_loans'] },
  { re: /two[- ]?wheeler|bike loan|scooter|motorcycle/, name: 'Two Wheeler Loan', products: ['two_wheeler_loan'] },
  { re: /tractor/, name: 'Tractor Loan', products: ['new_tractor_loan', 'used_tractor_loan'], prefer: /personal-banking/ },
  { re: /commercial vehicle|truck|\bcv loan/, name: 'Commercial Vehicle Loan', products: ['used_commercial_vehicle_loans'] },
  { re: /car loan|vehicle loan|auto loan/, name: 'Car Loan', products: ['new_car_loan'], prefer: /personal-banking/ },
];
const ASKS = /rate|interest|\broi\b|\bemi\b|instal+ment|charge|fee|processing|prepay|pre-pay|fore-?clos|part[- ]?pay|penal|bounce|how much|cost|apr|eligib/;

const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
const cell = (r: string[]) => r.filter((x) => x && x.trim()).join(' | ');

// Loan tenure in months (loans run longer than deposits: up to 30 years).
export function loanMonths(text: string): number | null {
  const s = text.toLowerCase();
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:years?|yrs?)(?:\s*(?:and\s*)?(\d+)\s*months?)?|(\d+)\s*months?/);
  if (!m) return null;
  const months = m[1] ? Math.round(+m[1] * 12) + (m[2] ? +m[2] : 0) : +m[3];
  return months >= 3 && months <= 360 ? months : null;
}
export function emi(amount: number, ratePct: number, months: number) {
  const r = ratePct / 1200, e = r ? (amount * r * (1 + r) ** months) / ((1 + r) ** months - 1) : amount / months;
  return { emi: e, interest: e * months - amount, total: e * months };
}
// "Rates offered to customer during the period Jan'2025 to Mar'2025" -> sortable 202501
const periodKey = (h: string) => {
  const m = h.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[’'\s]*(\d{4})/i);
  return m ? +m[2] * 100 + 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()) / 3 : 0;
};

export async function loanFacts(text: string): Promise<Facts> {
  const t = text.toLowerCase();
  if (!/loan/.test(t) || /\bfd\b|fixed deposit|\brd\b|recurring|against (?:fd|fixed deposit)/.test(t)) return { block: '' };
  const loan = LOANS.find((l) => l.re.test(t));
  if (!loan || !(ASKS.test(t) || amountIn(t))) return { block: '' };
  const tables: Table[] = (await q(`select url, product, heading, columns, rows from rate_tables where product = any($1) and last_seen = (select max(r2.last_seen) from rate_tables r2 where r2.url = rate_tables.url) order by id`, [loan.products])).rows;
  if (!tables.length) return { block: '' };
  const byPref = (a: Table, b: Table) => Number(loan.prefer?.test(b.url) ?? 0) - Number(loan.prefer?.test(a.url) ?? 0);
  const lines: string[] = [];
  let url = tables[0].url;

  // 1. published starting rates ("9.99% onwards"), with the rows that qualify them (fixed period, benchmark)
  const starts: { label: string; rate: number }[] = [];
  for (const tb of tables) for (const r of [tb.columns, ...tb.rows]) {
    const m = cell(r).match(/([\d.]+)\s*%\s*onwards/i);
    if (m && r[0] && !/rate of interest/i.test(r[0])) { starts.push({ label: r[0].trim(), rate: +m[1] }); url = tb.url; }
  }
  if (starts.length) {
    lines.push(`- Published starting rate: ${starts.map((s) => `${s.label}: **${s.rate.toFixed(2)}% p.a. onwards**`).join('; ')} (source: ${url}). The rate a customer actually gets depends on their profile; "onwards" must be kept.`);
    const notes = tables.flatMap((tb) => tb.rows).map((r) => r[0]?.trim()).filter((x) => x && /^\*/.test(x) && x.length < 300);
    for (const n of notes.slice(0, 2)) lines.push(`  - Note on the page: "${n}"`);
  }
  // 2. rates actually charged in the latest published quarter (RBI disclosure: min / max / mean / APR)
  const period = tables.filter((tb) => /period|offered/i.test(tb.heading)).sort((a, b) => periodKey(b.heading) - periodKey(a.heading))[0];
  if (period) {
    const rows = period.rows.filter((r) => /rate|apr/i.test(r[0] || '') && /%/.test(r[1] || ''));
    if (rows.length) lines.push(`- ${period.heading.trim()} (latest published quarter): ${rows.map((r) => `${r[0].trim()} ${r[1].trim()}`).join('; ')} (source: ${period.url}).`);
  }
  // 3. fees and charges, row by row as written
  const fees = tables.filter((tb) => /fee|charge/i.test(tb.heading)).sort(byPref)[0];
  let procPct: number | null = null;
  if (fees) {
    const rows = [/^up to/i.test(fees.columns[0] || '') ? [] : fees.columns, ...fees.rows].map(cell).filter(Boolean);
    // the rows the question is about, plus the ones every loan answer needs (rate cap, processing, documentation, prepayment, penal)
    const words = (t.match(/[a-z]{4,}/g) || []).filter((w) => !/loan|what|much|charge|charges|fees?|with|from|have|will|this|that|rate|interest|lakh|year|years|month|months|there/.test(w));
    const key = /interest rate|processing|documentation|pre-?payment|fore-?clos|penal|bounce|return charges/i;
    const keep = rows.filter((r, i) => key.test(r) || words.some((w) => r.toLowerCase().includes(w)) || (/^\d+% of balance/i.test(r) && /pre-?payment|fore-?clos/i.test(rows[i - 1] || '')));
    lines.push(`- Fees and charges (${fees.url}), copy exactly as written${keep.length < rows.length ? `; ${rows.length - keep.length} other charges are on that page` : ''}:\n${keep.map((r) => `  - ${r}`).join('\n')}`);
    const pr = rows.find((r) => /processing/i.test(r) && (!/used/i.test(r) || /used|second[- ]hand/.test(t)));
    const pm = pr?.match(/up to\s*([\d.]+)\s*%\s*of loan amount/i);
    if (pm) procPct = +pm[1];
  }
  if (!lines.length) return { block: '' };

  // 4. worked out in code: EMI (only at a rate the user named, or AU's published starting rate) and the processing fee cap
  const amount = amountIn(t.replace(/\b\d+(?:\.\d+)?\s*(?:years?|yrs?|months?)\b/g, '').replace(/\d+(?:\.\d+)?\s*%/g, ''));
  const months = loanMonths(t);
  const userRate = t.match(/(?:at|@|rate(?: of)?|interest(?: of)?)\s*(\d{1,2}(?:\.\d+)?)\s*%/)?.[1];
  if (amount && amount >= 10000 && months) {
    const yrs = months % 12 ? `${months} months` : `${months / 12} years`;
    const at: { label: string; rate: number }[] = userRate ? [{ label: 'at the rate you gave', rate: +userRate }]
      : /self[- ]?employ|business/.test(t) ? starts.filter((s) => /self/i.test(s.label)) : starts.filter((s) => !/self/i.test(s.label) || starts.length === 1);
    for (const a of (at.length ? at : starts).slice(0, 2)) {
      const e = emi(amount, a.rate, months);
      lines.push(`- EMI for ${inr(amount)} over ${yrs} at ${a.rate.toFixed(2)}% p.a. (${userRate ? a.label : `${a.label} starting rate`}): **${inr(e.emi)} a month**; total interest ${inr(e.interest)}, total payment ${inr(e.total)} (reducing balance, monthly rests; indicative, the sanction letter is final).`);
    }
    if (!userRate && !starts.length) lines.push(`- AU's website gives no starting rate for this loan${fees && /interest rate \| up to/i.test(lines.join('\n')) ? ' (only a maximum, "Up to …")' : period ? ' (only the range charged in a past quarter)' : ''}, so no EMI is worked out. Do not assume a rate: say so, and ask the user for the rate in their offer letter (then use the calculate tool).`);
  }
  if (amount && procPct) lines.push(`- Processing fee for ${inr(amount)}: up to ${procPct}% of the loan amount = **up to ${inr((amount * procPct) / 100)}**.`);
  const block = `\n\nOfficial loan facts for the ${loan.name} (read in code from AU's loan pages; amounts worked out in code). Use exactly these rates, charges and amounts; do not calculate yourself, do not pick figures for another loan, and if something asked is not here or in the excerpts, say it isn't on AU's website:\n${lines.join('\n')}`;
  return { block, source: { title: `${loan.name}: rates and charges`, url, text: block } };
}
