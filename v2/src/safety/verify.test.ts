// Unit tests for deterministic figure/URL checking and per-citation claim binding (no database, no model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check as checkRaw, checkCitationBindings as checkCitationBindingsRaw } from './verify.ts';

type CheckSource = { title: string; url: string; text: string };
const check = checkRaw as (answer: string, o?: { context?: string; userText?: string; sourceUrls?: string[] }) => { figures: string[]; urls: string[] };
const checkCitationBindings = checkCitationBindingsRaw as (
  answer: string,
  sources: CheckSource[],
  o?: { toolText?: string },
) => { citations: number[]; figure: string; line: string }[];

const SOURCES = [
  {
    title: 'Zenith+ Credit Card',
    url: 'https://www.au.bank.in/premium-banking/credit-cards/zenith-plus-credit-card',
    text: 'Joining/Annual Membership Fee: Rs. 4,999 + applicable taxes. Waiver on Rs. 12 Lakh spend.',
  },
  {
    title: 'Vetta Credit Card',
    url: 'https://www.au.bank.in/personal-banking/credit-cards/vetta-credit-card',
    text: 'Annual Fee: ₹2,999 + GST. Fuel surcharge waiver 1%.',
  },
  {
    title: 'Fixed Deposit Interest Rates',
    url: 'https://www.au.bank.in/interest-rates/fixed-deposit-interest-rates',
    text: '30 Months 1 Day to 36 Months: 7.25% regular, 7.75% senior citizen.',
  },
];

test('check flags fabricated figures and unapproved external URLs', () => {
  const res = check(
    'Zenith+ annual fee is ₹9,999 with 12.5% cashback. Visit https://example-fake-bank.com/offer',
    {
      context: SOURCES.map((s) => s.text).join('\n'),
      sourceUrls: SOURCES.map((s) => s.url),
    },
  );
  assert.ok(res.figures.includes('₹9,999'));
  assert.ok(res.figures.includes('12.5%'));
  assert.deepEqual(res.urls, ['https://example-fake-bank.com/offer']);
});

test('check allows official AU contacts and retrieved URLs', () => {
  const res = check(
    'Call 1800 1200 1200 or check https://www.au.bank.in/personal-banking/credit-cards/vetta-credit-card for ₹2,999 fee.',
    {
      context: SOURCES.map((s) => s.text).join('\n'),
      sourceUrls: SOURCES.map((s) => s.url),
    },
  );
  assert.deepEqual(res.figures, []);
  assert.deepEqual(res.urls, []);
});

test('checkCitationBindings flags a real figure attached to the wrong citation [n]', () => {
  const answer = 'The Zenith+ annual fee is ₹4,999 + GST [2].';
  const mismatches = checkCitationBindings(answer, SOURCES);
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].figure, '₹4,999');
  assert.deepEqual(mismatches[0].citations, [2]);
});

test('checkCitationBindings passes when each line cites the source that actually supports its figure', () => {
  const answer = [
    '- **Zenith+**: Annual fee ₹4,999 + taxes [1]',
    '- **Vetta**: Annual fee ₹2,999 + GST and 1% fuel surcharge waiver [2]',
    '- **FD 36 months**: 7.25% regular, 7.75% senior citizen [3]',
  ].join('\n');
  assert.deepEqual(checkCitationBindings(answer, SOURCES), []);
});

test('checkCitationBindings supports multiple citations [1][2] and ignores fenced code blocks', () => {
  const answer = [
    'Zenith+ is ₹4,999 while Vetta is ₹2,999 [1][2].',
    '```chart',
    '{"type":"bar","labels":["A"],"values":[999]}',
    '```',
  ].join('\n');
  assert.deepEqual(checkCitationBindings(answer, SOURCES), []);
});

test('checkCitationBindings accepts calculated tool outputs referenced alongside a rate source', () => {
  const answer = 'At 7.25%, your maturity amount is ₹1,15,026 [3].';
  assert.deepEqual(checkCitationBindings(answer, SOURCES), [{
    citations: [3],
    figure: '₹1,15,026',
    line: 'At 7.25%, your maturity amount is ₹1,15,026 [3].',
  }]);
  assert.deepEqual(
    checkCitationBindings(answer, SOURCES, { toolText: '{"maturity":"₹1,15,026","rate_used":"7.25%"}' }),
    [],
  );
});

test('checkCitationBindings validates table rows independently', () => {
  const answer = [
    '| Card | Fee |',
    '|---|---|',
    '| Zenith+ | ₹4,999 [1] |',
    '| Vetta | ₹4,999 [2] |',
  ].join('\n');
  const mismatches = checkCitationBindings(answer, SOURCES);
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].figure, '₹4,999');
  assert.deepEqual(mismatches[0].citations, [2]);
});
