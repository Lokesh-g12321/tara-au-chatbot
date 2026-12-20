// Deposit rate questions ("7 year FD rate", "65 year old, 20 month FD") are answered from a row picked in code, not by the
// model reading a 12-row table: tests showed models taking the neighbouring row (36–45 months instead of 60–120) or
// saying "no senior rate" when the senior table wasn't among the excerpts. The rows found here go first in the context.
import { depositRate, depositTop, fdMaturity, rdMaturity, inr as inrFmt, type FdVariant } from './tools.ts';
import { isRateStale, formatFreshnessDate, DEFAULT_RATE_MAX_AGE_DAYS } from '../safety/policy.ts';

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, 'twenty four': 24, 'thirty six': 36, half: 0.5 };

// Tenures named in the text, in months. Ranges ("12-15 months", "1 to 2 years") are left to the model.
export function tenures(text: string): number[] {
  let s = ' ' + text.toLowerCase().replace(/[‑–—]/g, '-') + ' ';
  for (const w of Object.keys(WORDS).sort((a, b) => b.length - a.length)) s = s.replace(new RegExp(`\\b${w}\\b`, 'g'), String(WORDS[w]));
  s = s.replace(/(\d)\s*-\s*(year|yr|month|day)/g, '$1 $2').replace(/\b(\d+(?:\.\d+)?)\s*m\b/g, '$1 months').replace(/\b(\d+(?:\.\d+)?)\s*y\b/g, '$1 years');
  // a slab label copied from AU's table ("30 months 1 day to 36 months") names one row: use its upper end
  const label = s.match(/(\d+)\s*months?\s*1\s*days?\s*to\s*(?:less than\s*)?(\d+)\s*months?/);
  if (label) return [+label[2] - (/less than/.test(label[0]) ? 0.5 : 0)];
  if (/\d+(?:\.\d+)?\s*(?:-|to|or)\s*\d+(?:\.\d+)?\s*(?:years?|yrs?|months?|days?)\b/.test(s)) return [];
  const out: number[] = [];
  // "2 years 6 months", "1 year and 3 months" -> one tenure
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(years?|yrs?)(?:\s*(?:and\s*)?(\d+)\s*months?)?|(\d+(?:\.\d+)?)\s*months?|(\d+)\s*days?/g)) {
    const months = m[1] ? +m[1] * 12 + (m[3] ? +m[3] : 0) : m[4] ? +m[4] : +m[5] / 30.4;
    if (months > 0 && months <= 120 && !out.includes(months)) out.push(months);
  }
  // "65 year old", "aged 70" are ages, not tenures
  return out.filter((mo) => !new RegExp(`\\b${mo / 12}\\s*(?:years?|yrs?)[- ]*old`).test(s));
}

const SENIOR = /senior|sr\.?\s*citizen|retired|pensioner|\b(?:[6-9]\d)\s*(?:years?|yrs?)[- ]*old|\baged?\s*[6-9]\d\b|\b(?:father|mother|dad|mom|grand(?:father|mother|pa|ma)|parents?)\b.*\b[6-9]\d\b/i;

export async function rateFacts(text: string): Promise<{ block: string; source?: { title: string; url: string; text: string } }> {
  const t = text.toLowerCase();
  const type = /\brd\b|recurring/.test(t) ? 'rd' : /\bfd\b|fixed deposit|term deposit|\bdeposit\b|tax sav/.test(t) ? 'fd' : null;
  if (!type || /quarterly payout|fcnr|bulk|\b(?:[3-9]|\d{2,})\s*(?:cr|crore)/.test(t)) return { block: '' };
  const variant: FdVariant = type === 'fd' && /non[- ]?callable/.test(t) ? 'noncallable' : type === 'fd' && /monthly (?:payout|interest)/.test(t) ? 'monthly' : 'regular';
  const list = tenures(text).slice(0, 3);
  if (!list.length) return variant === 'regular' && TOP.test(t) ? topFacts(type, SENIOR.test(text)) : { block: '' };
  const seniorAsked = SENIOR.test(text) && variant === 'regular';
  // an amount (not an age or a tenure) -> maturity worked out here, so the model never does arithmetic
  const amount = amountIn(text.replace(/\b\d+(?:\.\d+)?\s*(?:years?|yrs?|months?|days?)\b/gi, ''));
  const rdMonthly = type === 'rd' && /per month|monthly|every month|a month|\/month|p\.?m\b/.test(t);
  const lines: string[] = [], rows: string[] = [];
  let url = '';
  let staleDate: string | null = null;
  for (const months of list) {
    const label = Number.isInteger(months) ? `${months} months` : `${Math.round(months * 30.4)} days`;
    for (const senior of seniorAsked ? [true] : variant === 'regular' ? [false, true] : [false]) {
      const r = await depositRate(type, months, senior, variant);
      if (!r) continue;
      url = r.url;
      if (!staleDate && isRateStale(r.lastSeen)) staleDate = formatFreshnessDate(r.lastSeen);
      const who = variant === 'noncallable' ? 'Non-callable' : variant === 'monthly' ? 'Monthly payout' : senior ? 'Senior citizen (60+)' : 'Regular';
      lines.push(`- ${who} ${type.toUpperCase()}, ${label}: **${r.rate.toFixed(2)}% p.a.** — row "${r.row}" of "${r.heading}"${r.effective ? ` (${r.effective})` : ''}`);
      rows.push(`${r.heading}\n${r.text}`);
      // whole-year tenures sit on a slab edge (12 months is the last day of one slab; 12 months 1 day starts the next)
      if (Number.isInteger(months) && months % 12 === 0) {
        const next = await depositRate(type, months + 1 / 31, senior, variant);
        if (next && next.row !== r.row) {
          lines.push(`  - Slab edge: exactly ${months} months is the row above; from ${months} months 1 day it is **${next.rate.toFixed(2)}% p.a.** (row "${next.row}"). Give both.`);
          rows.push(`${next.heading}\n${next.text}`);
        }
      }
      if (amount && variant === 'regular' && (type === 'fd' || rdMonthly)) {
        const m = type === 'fd' ? fdMaturity(amount, r.rate, months / 12) : rdMaturity(amount, r.rate, Math.round(months));
        const paid = type === 'fd' ? amount : amount * Math.round(months);
        lines.push(`  - ${type === 'fd' ? `${inrFmt(amount)} deposited` : `${inrFmt(amount)} a month (${inrFmt(paid)} paid in)`}: maturity **${inrFmt(m)}**, interest ${inrFmt(m - paid)} (${type === 'fd' ? 'yearly compounding on each anniversary, per AU FD terms' : 'quarterly compounding'}; before TDS, indicative). Use these amounts; do not calculate yourself.`);
      }
    }
  }
  if (!lines.length) return { block: '' };
  const source = { title: `${type === 'fd' ? 'Fixed Deposit' : 'Recurring Deposit'} interest rates (official table rows)`, url, text: [...new Set(rows)].join('\n\n') };
  const scope = variant === 'noncallable' ? 'non-callable deposits of ₹1 Crore 1 Thousand to < ₹3 crore' : 'amounts below ₹3 crore';
  const who = variant !== 'regular' ? '' : seniorAsked ? '\nThe user is a senior citizen: give the senior citizen rate.' : '\nGive the regular rate; also mention the senior citizen rate.';
  const staleNote = staleDate
    ? `\nFreshness warning: this rate table was last checked on ${staleDate} (over ${DEFAULT_RATE_MAX_AGE_DAYS} days ago). Clearly tell the user these rates may be outdated and should be confirmed on au.bank.in before acting.`
    : '';
  const block = `\n\nOfficial rate lookup (done in code from AU's current rate tables, ${scope}). Use exactly these rates and amounts for the tenure asked; do not pick another row from the excerpts, and copy amount ranges exactly as written:\n${lines.join('\n')}${who}${staleNote}`;
  return { block, source };
}

// "Highest FD rate", "best RD rate for seniors": the top rate of the official table and the tenures that pay it. Product pages and
// news items also show "up to X%" banners, which can be older or newer than the table; the table is the answer, the banner is named.
const TOP = /\b(?:highest|maximum|max|best|top|most|up ?to|peak)\b|ekkuva|adhik|sabse|zyada|jyada|jaasti|athik|kooduthal|beshi/i;
async function topFacts(type: 'fd' | 'rd', senior: boolean): Promise<{ block: string; source?: { title: string; url: string; text: string } }> {
  const lines: string[] = [], texts: string[] = [];
  let url = '';
  for (const s of senior ? [true] : [false, true]) {
    const r = await depositTop(type, s);
    if (!r) continue;
    url = r.url;
    lines.push(`- Highest ${s ? 'senior citizen (60+)' : 'regular'} ${type.toUpperCase()} rate: **${r.rate.toFixed(2)}% p.a.**, for ${r.rows.map((x: string) => `"${x}"`).join(', ')} — "${r.heading}"${r.effective ? ` (${r.effective})` : ''}`);
    texts.push(`${r.heading}${r.effective ? ` (${r.effective})` : ''}\n${r.text}`);
  }
  if (!lines.length) return { block: '' };
  const block = `\n\nOfficial rate lookup (done in code from AU's current rate tables, amounts below ₹3 crore). These are the highest rates in the table; use them as the answer and name the tenure:\n${lines.join('\n')}\nIf a product page, banner or news excerpt shows a different "up to" rate, still give these table rates as the answer, and add one line that the page also states "up to <that rate>" and the user should confirm on au.bank.in.`;
  return { block, source: { title: `${type === 'fd' ? 'Fixed Deposit' : 'Recurring Deposit'} interest rates (official table)`, url, text: texts.join('\n\n') } };
}

// Savings interest for a stated balance. AU pays slab by slab up to ₹100 crore (the 6.50% slab applies only to the part
// above ₹10 lakh), so "₹10 lakh at 6.50%" is wrong: the slabs are read from the live page and the blend worked out here.
import { q } from '../db/pool.ts';
const UNIT: Record<string, number> = { lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, l: 1e5, crore: 1e7, crores: 1e7, cr: 1e7, k: 1e3, thousand: 1e3 };
export function amountIn(text: string): number | null {
  let best: number | null = null;
  for (const m of text.toLowerCase().matchAll(/(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|l|crores?|cr|k|thousand)?\b/g)) {
    const n = parseFloat(m[1].replace(/,/g, '')) * (m[2] ? UNIT[m[2]] : 1);
    if ((m[2] || n >= 1000) && n > 0) best = n;
  }
  return best;
}
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export function slabsFrom(text: string): { lo: number; hi: number; rate: number }[] {
  const amt = (n: string, u: string) => parseFloat(n) * (/crore/i.test(u) ? 1e7 : 1e5);
  const out: { lo: number; hi: number; rate: number }[] = [];
  for (const m of text.matchAll(/(?:Less than INR ([\d.]+) (Lakhs?|Crores?)|INR ([\d.]+) (Lakhs?|Crores?) to less than INR ([\d.]+) (Lakhs?|Crores?))\s*\|\s*([\d.]+)%/gi)) {
    const [lo, hi] = m[1] ? [0, amt(m[1], m[2])] : [amt(m[3], m[4]), amt(m[5], m[6])];
    out.push({ lo, hi, rate: +m[7] });
  }
  return out;
}
const money = (n: number) => n >= 1e7 ? `₹${+(n / 1e7).toFixed(2)} crore` : n >= 1e5 ? `₹${+(n / 1e5).toFixed(2)} lakh` : inr(n);
export async function savingsFacts(text: string): Promise<{ block: string; source?: { title: string; url: string; text: string } }> {
  if (!/saving|\bsb\b|\bs\/?a\b|a\/c/i.test(text) || /\bfd\b|fixed|\brd\b|recurring/i.test(text)) return { block: '' };
  const bal = amountIn(text);
  if (bal && bal >= 100e7) return { block: '' }; // ₹100 crore+ uses AU's flat rules, stated plainly on the page
  if (!bal && !/interest|rate|%|earn/i.test(text)) return { block: '' };
  const r = (await q(`select d.url, string_agg(c.text, E'\\n' order by c.id) t from chunks c join documents d on d.id = c.doc_id
    where d.active and d.url like '%/interest-rates/savings-account-interest-rates' group by d.url`)).rows[0];
  if (!r) return { block: '' };
  const flatText = r.t.replace(/\s*\n\s*\|\s*/g, ' | ');
  const all = slabsFrom(flatText), slabs = all.filter((s) => s.hi <= 100e7);
  const flat = all.find((s) => s.lo === 100e7);
  const top = flatText.match(/INR ([\d.]+) Crores? & above \| ([\d.]+)%/i);
  if (slabs.length < 3) return { block: '' };
  const wef = r.t.match(/w\.e\.f\.[^\n]*/)?.[0] || '';
  if (!bal) { // no balance given: the slab table and when the flat rates apply, so no one reads "7%" as the rate for every balance
    const table = slabs.map((x) => `${x.lo ? `${money(x.lo)} to < ${money(x.hi)}` : `below ${money(x.hi)}`}: ${x.rate.toFixed(2)}%`).join('; ');
    const block = `\n\nOfficial savings rates (read in code from AU's slab table${wef ? `, ${wef}` : ''}): ${table}. Up to ₹100 crore each rate applies only to the part of the balance inside its slab (incremental). ${flat ? `A flat ${flat.rate.toFixed(2)}% on the entire balance applies ONLY when the balance itself is ${money(flat.lo)} or more (up to < ${money(flat.hi)}); a balance under ${money(flat.lo)} never gets ${flat.rate.toFixed(2)}% on any part` : ''}${top ? `; from ₹${top[1]} crore, ${(+top[2]).toFixed(2)}% applies to the part above ₹${top[1]} crore` : ''}. Never say an ordinary balance earns the top rate${flat ? ` (${flat.rate.toFixed(2)}%)` : ''}; it is "up to". Give the slab table, and offer to work out the interest for the user's balance.`;
    return { block, source: { title: 'Savings Account Interest Rates', url: r.url, text: block.trim() } };
  }
  const parts: string[] = []; let interest = 0;
  for (const s of slabs) {
    const part = Math.max(0, Math.min(bal, s.hi) - s.lo);
    if (!part) continue;
    interest += part * s.rate / 100;
    parts.push(`${inr(part)} at ${s.rate.toFixed(2)}%`);
  }
  const eff = (interest / bal) * 100;
  const cur = slabs.find((s) => bal >= s.lo && bal < s.hi);
  const eff_ = wef;
  const block = `\n\nOfficial savings interest for a balance of ${inr(bal)} (worked out in code from AU's slab table${eff_ ? `, ${eff_}` : ''}). Up to ₹100 crore, each slab's rate applies only to the part of the balance inside that slab:\n- ${parts.join(' + ')}\n- Interest about **${inr(interest)} a year** (about ${inr(interest / 12)} a month), an effective **${eff.toFixed(2)}% p.a.** on the whole balance${cur && cur.lo > 0 ? `; the slab rate for money above ${inr(cur.lo)} is ${cur.rate.toFixed(2)}%` : ''}.\nState the effective rate and the yearly interest; never say the whole balance earns the top slab's rate.`;
  return { block, source: { title: 'Savings Account Interest Rates', url: r.url, text: block.trim() } };
}
