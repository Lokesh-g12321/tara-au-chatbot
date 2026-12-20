// Tools the model can call. Each has a Zod schema (validated before running; also exported as JSON Schema for the model
// and for the MCP server). Tools return data, never prose: exact figures come from the database or from code, so the
// model only arranges them. Add a tool here and it is available to the chat agent and to MCP clients.
import { z } from 'zod';
import { q } from '../db/pool.ts';
import { search, type Hit } from '../retrieval/hybrid.ts';
import type { ToolSpec } from '../llm/gateway.ts';

export type ToolContext = { addSource: (h: { title: string; url: string; text: string }) => number };
type Tool<S extends z.ZodType> = { name: string; label: (a: z.infer<S>) => string; description: string; schema: S; run: (a: z.infer<S>, ctx: ToolContext) => Promise<unknown> };
const tool = <S extends z.ZodType>(t: Tool<S>) => t;

// Rate-table products, read from the knowledge base at start-up (they change when AU adds a rate page).
let PRODUCTS: string[] = [];
export async function loadToolData() {
  PRODUCTS = (await q(`select distinct product from rate_tables where url ~ '/interest-rates?/' order by 1`)).rows.map((r) => r.product);
}

const r2 = (n: number) => Math.round(n * 100) / 100;

// Tenure labels from AU's tables -> a range in months (days as fractions), so the matching row is picked by code, not by the model.
// "30 Months 1 Day to 36 Months" -> [30.03, 36]; "45 Months 1 Day to less than 60 Months" -> [45.03, 59.99]; "2 Year" -> [24, 24]
function point(s: string): number | null {
  let m = 0, found = false;
  for (const [, n, unit] of s.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*(years?|yrs?|months?|days?)/g)) {
    found = true; m += /^y/.test(unit) ? +n * 12 : /^m/.test(unit) ? +n : +n / 31;
  }
  return found ? m : null;
}
export function tenureRange(label: string): [number, number] | null {
  const [a, b] = label.split(/\bto\b/i);
  const lo = point(a || ''); if (lo === null) return null;
  if (!b) return [lo, lo];
  const hi = point(b); if (hi === null) return null;
  return [lo, /less than|</i.test(b) ? hi - 0.001 : hi];
}
const inRange = (label: string, months: number) => { const r = tenureRange(label); return !!r && months >= r[0] - 1e-9 && months <= r[1] + 1e-9; };

// The official rate row for a deposit tenure. FD: senior citizens have their own table; RD: a senior column.
// Rate tables are versioned. Only the tables saved in a page's latest crawl count (all tables of one page are saved
// together, so they share last_seen); older versions stay for audit. Needed because AU puts the date in some headings.
export type FdVariant = 'regular' | 'noncallable' | 'monthly';
async function depositTable(type: 'fd' | 'rd', senior: boolean, variant: FdVariant) {
  const product = type === 'fd' ? 'fixed_deposit' : 'recurring_deposits';
  const tables = (await q(`select distinct on (heading) url, heading, effective, columns, rows, last_seen from rate_tables
    where product = $1 and url ~ '/interest-rates?/' and last_seen = (select max(r2.last_seen) from rate_tables r2 where r2.url = rate_tables.url) order by heading, last_seen desc`, [product])).rows;
  const t = type === 'fd'
    ? variant === 'noncallable' ? tables.find((x) => /non-callable/i.test(x.heading))
      : variant === 'monthly' ? tables.find((x) => /monthly/i.test(x.heading) && !/senior/i.test(x.heading))
      : tables.find((x) => (senior ? /senior/i : /^1\.a\)|domestic/i).test(x.heading) && !/monthly|non-callable/i.test(x.heading))
    : tables[0];
  return t ? { t, col: type === 'rd' && senior ? t.columns.findIndex((c: string) => /senior/i.test(c)) : 1 } : null;
}
export async function depositRate(type: 'fd' | 'rd', months: number, senior: boolean, variant: FdVariant = 'regular') {
  const found = await depositTable(type, senior, variant);
  if (!found) return null;
  const { t } = found;
  const row: string[] | undefined = t.rows.find((r: string[]) => inRange(r[0], months));
  if (!row) return null;
  const col = found.col;
  const rate = parseFloat(row[col > 0 ? col : 1]);
  if (!isFinite(rate)) return null;
  return { rate, row: row.join(' | '), heading: t.heading, effective: t.effective, lastSeen: t.last_seen ?? null, url: t.url, text: [t.columns.join(' | '), row.join(' | ')].join('\n') };
}
// The highest rate in a deposit table and the tenure rows that pay it ("highest FD rate for seniors").
export async function depositTop(type: 'fd' | 'rd', senior: boolean) {
  const found = await depositTable(type, senior, 'regular');
  if (!found) return null;
  const { t } = found, col = found.col > 0 ? found.col : 1;
  const rated = t.rows.map((r: string[]) => ({ r, rate: parseFloat(r[col]) })).filter((x: { rate: number }) => isFinite(x.rate));
  if (!rated.length) return null;
  const rate = Math.max(...rated.map((x: { rate: number }) => x.rate));
  return { rate, rows: rated.filter((x: { rate: number }) => x.rate === rate).map((x: { r: string[] }) => x.r[0]), heading: t.heading, effective: t.effective, lastSeen: t.last_seen ?? null, url: t.url,
    text: [t.columns.join(' | '), ...t.rows.map((r: string[]) => r.join(' | '))].join('\n') };
}
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
// Deposit maths, shared by the calculate tool and the rate lookup (rate-facts.ts), so both always give the same amount.
// FD: AU FD terms (note 11 under the FD rate tables): interest compounds on an anniversary basis, i.e. yearly; a part year
// earns simple interest. RD: quarterly compounding on each instalment.
export function fdMaturity(amount: number, ratePct: number, years: number) {
  const r = ratePct / 100, whole = Math.floor(years + 1e-9), part = years - whole;
  return amount * (1 + r) ** whole * (1 + r * part);
}
export function rdMaturity(monthly: number, ratePct: number, months: number) {
  const r = ratePct / 100; let m = 0;
  for (let i = 0; i < months; i++) m += monthly * (1 + r / 4) ** (4 * (months - i) / 12);
  return m;
}
export { inr };

export const TOOLS = [
  tool({
    name: 'search_au_website',
    label: (a) => `Searching au.bank.in for “${a.query}”`,
    description: 'Search au.bank.in when the given excerpts miss part of the question. Returns numbered excerpts.',
    schema: z.object({ query: z.string().min(2).max(200).describe('English query') }),
    run: async (a, ctx) => (await search(a.query, 4)).map((h: Hit) => ({ n: ctx.addSource(h), title: h.title, url: h.url, text: h.text.slice(0, 900) })),
  }),
  tool({
    name: 'get_rate_table',
    label: (a) => `Checking official ${a.product.replace(/_/g, ' ')} rates${a.tenure_months ? ` for ${a.tenure_months} months` : ''}`,
    description: 'Official AU interest-rate table rows (with effective date) for one product, when the excerpts lack the rate.',
    schema: z.object({
      product: z.string().describe('Product key from the tool list'),
      heading_contains: z.string().optional().describe('Heading filter, e.g. Senior Citizen'),
      tenure_months: z.number().positive().max(240).optional().describe('Deposit tenure in months (3 years = 36): returns only the matching row'),
    }),
    run: async (a, ctx) => {
      const product = PRODUCTS.includes(a.product) ? a.product : PRODUCTS.find((p) => p.includes(a.product.toLowerCase().replace(/\s+/g, '_'))) || a.product;
      const rows = (await q(`select distinct on (heading) url, heading, effective, columns, rows from rate_tables
        where product = $1 and url ~ '/interest-rates?/' and last_seen = (select max(r2.last_seen) from rate_tables r2 where r2.url = rate_tables.url) ${a.heading_contains ? 'and heading ilike $2' : ''} order by heading, last_seen desc`,
        a.heading_contains ? [product, `%${a.heading_contains}%`] : [product])).rows;
      if (!rows.length) return { error: `No rate table for "${a.product}". Available: ${PRODUCTS.join(', ')}` };
      return rows.slice(0, a.heading_contains ? 2 : 3).map((t) => {
        const rows = a.tenure_months ? t.rows.filter((r: string[]) => inRange(r[0], a.tenure_months!)) : t.rows;
        const text = [t.columns.join(' | '), ...rows.map((r: string[]) => r.join(' | '))].join('\n') + (a.tenure_months && !rows.length ? '\n(no row for this tenure)' : '');
        return { n: ctx.addSource({ title: `${t.heading}${t.effective ? ' (' + t.effective + ')' : ''}`, url: t.url, text }), heading: t.heading, effective: t.effective, url: t.url, table: text };
      });
    },
  }),
  tool({
    name: 'calculate',
    label: (a) => `Calculating ${a.type.toUpperCase()}${a.rate === undefined && (a.type === 'fd' || a.type === 'rd') ? ' at the official rate' : ''}`,
    description: 'Exact maturity / interest / EMI amounts (never compute them yourself). amount = deposit or loan; monthly instalment for rd/sip.',
    schema: z.object({
      type: z.enum(['fd', 'rd', 'emi', 'sip']),
      amount: z.number().positive(),
      rate: z.number().positive().max(40).optional().describe('Annual %. Leave out for AU fd/rd: the official rate for the tenure is looked up'),
      years: z.number().positive().max(40),
      senior_citizen: z.boolean().optional(),
    }),
    run: async (a, ctx) => {
      const months = Math.round(a.years * 12);
      let used: Record<string, unknown> = {};
      let rate = a.rate;
      if (rate === undefined) {
        if (a.type === 'emi' || a.type === 'sip') return { error: 'rate is required for emi and sip' };
        const found = await depositRate(a.type, a.years * 12, !!a.senior_citizen);
        if (!found) return { error: `No official ${a.type.toUpperCase()} rate row for ${months} months` };
        rate = found.rate;
        used = { rate_used: found.rate + '%', row: found.row, table: found.heading, effective: found.effective, n: ctx.addSource({ title: `${found.heading}${found.effective ? ' (' + found.effective + ')' : ''}`, url: found.url, text: found.text }) };
      }
      const r = rate / 100;
      if (a.type === 'emi') {
        const m = r / 12, emi = (a.amount * m * (1 + m) ** months) / ((1 + m) ** months - 1);
        return { ...used, emi: inr(emi), total_interest: inr(emi * months - a.amount), total_payment: inr(emi * months), months, note: 'Indicative; the bank sanction letter is final.' };
      }
      if (a.type === 'fd') {
        const maturity = fdMaturity(a.amount, rate, a.years);
        return { ...used, maturity: inr(maturity), interest: inr(maturity - a.amount), compounding: 'yearly (anniversary basis, per AU FD terms)', note: 'Before TDS; indicative.' };
      }
      if (a.type === 'rd') {
        const m = rdMaturity(a.amount, rate, months);
        return { ...used, maturity: inr(m), deposited: inr(a.amount * months), interest: inr(m - a.amount * months), note: 'Indicative, quarterly compounding.' };
      }
      const i = r / 12, fv = a.amount * (((1 + i) ** months - 1) / i) * (1 + i);
      return { future_value: inr(fv), invested: inr(a.amount * months), gains: inr(fv - a.amount * months), assumed_return: r2(rate!) + '%', note: 'Market-linked; returns are not guaranteed.' };
    },
  }),
  tool({
    name: 'find_branches',
    label: (a) => `Finding AU branches near ${a.location}`,
    description: 'Map link for AU branches/ATMs near a place (no live timings).',
    schema: z.object({ location: z.string().min(2).max(80) }),
    run: async (a) => ({
      map_url: `https://www.google.com/maps/search/${encodeURIComponent('AU Small Finance Bank near ' + a.location)}`,
      note: 'Share this map link. Branch timings and addresses are on the map / AU website; you do not have them.',
    }),
  }),
];

export const toolSpecs = (): ToolSpec[] => TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: z.toJSONSchema(t.schema) as object } }));
export const toolGuide = () => `\n\nTOOLS: use only when the excerpts below lack what you need, or for amounts. Call tools before writing any
answer text. Rate products: ${PRODUCTS.join(', ')}. Cite tool results by their n, like excerpts.`;

export async function runTool(name: string, rawArgs: string, ctx: ToolContext): Promise<{ label: string; result: unknown; ok: boolean }> {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { label: name, ok: false, result: { error: `Unknown tool ${name}` } };
  let args: unknown; try { args = JSON.parse(rawArgs || '{}'); } catch { return { label: name, ok: false, result: { error: 'Arguments were not valid JSON' } }; }
  const parsed = (t.schema as z.ZodType).safeParse(args);
  if (!parsed.success) return { label: name, ok: false, result: { error: 'Invalid arguments: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') } };
  try { return { label: (t.label as any)(parsed.data), ok: true, result: await (t.run as any)(parsed.data, ctx) }; }
  catch (e) { return { label: (t.label as any)(parsed.data), ok: false, result: { error: (e as Error).message } }; }
}
