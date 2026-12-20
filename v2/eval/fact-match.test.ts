// Unit tests for the multi-turn fact matcher (free: no database, no model): `node --test eval/fact-match.test.ts`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factMatches, normalizeText, citationStats, textIncludes } from './fact-match.ts';

test('narrow no-break space before % (gpt-oss-120b style) still matches', () => {
  assert.equal(factMatches('Regular: **7.10\u202f% p.a.** [1]', '7.10%'), true);
  assert.equal(factMatches('Senior citizens: 7.60\u00a0% p.a.', '7.60%'), true);
  assert.equal(factMatches('Fuel surcharge waiver of 1\u202f% on fuel spends', '1%'), true);
});

test('non-breaking hyphen and en dash do not hide a fact', () => {
  assert.equal(factMatches('13\u2011to\u201115 months: 7.10 %', '7.10%'), true);
  assert.equal(normalizeText('13\u201315 months'), '13-15 months');
});

test('Indian-grouped rupees equal the lakh form: "1.25" is satisfied by ₹1,25,000 and ₹1.25 lakh', () => {
  assert.equal(factMatches('Waived if you spend ₹1,25,000 within 90 days', '1.25'), true);
  assert.equal(factMatches('Waived on ₹1.25 Lakhs of spends', '1.25'), true);
  assert.equal(factMatches('Waived on spends of ₹125000', '1.25'), true);
  assert.equal(factMatches('within 90 days', '90'), true);
});

test('"8 lakh" is satisfied by 8 Lakhs and 8,00,000', () => {
  assert.equal(factMatches('You need ₹8 Lakhs in net retail spends', '8 lakh'), true);
  assert.equal(factMatches('You need ₹8,00,000 in net retail spends', '8 lakh'), true);
  assert.equal(factMatches('You need ₹9,00,000', '8 lakh'), false);
});

test('equivalence does not loosen unrelated numbers', () => {
  assert.equal(factMatches('annual fee is ₹4,999', '1.25'), false);
  assert.equal(factMatches('rate is 7.10%', '1.25'), false);
  assert.equal(factMatches('fee ₹12,999', '2999'), false);
  assert.equal(factMatches('fee ₹2,999 + GST', '2999'), true);
});

test('number boundaries: 1% is not found inside 11% or 0.1%', () => {
  assert.equal(factMatches('Charges are 11% p.a.', '1%'), false);
  assert.equal(factMatches('Charges are 0.1% p.a.', '1%'), false);
  assert.equal(factMatches('Charges are 12.99% p.a.', '12.99%'), true);
  assert.equal(factMatches('Charges are 12.9% p.a.', '12.99%'), false);
});

test('values that are genuinely absent still fail (nothing is made to pass)', () => {
  assert.equal(factMatches('I could not find the recurring deposit rate for 13-15 months.', '7.10%'), false);
  assert.equal(factMatches('RD rate is 7.00% for senior citizens', '7.60%'), false);
});

test('textIncludes normalises spaces and case', () => {
  assert.equal(textIncludes('Are you asking about Zenith\u00a0or Vetta?', 'zenith or vetta'), true);
  assert.equal(textIncludes('home loan fee', 'Home Loan'), true);
});

test('citationStats finds out-of-range markers and ignores code blocks and links', () => {
  const r = citationStats('Fee ₹2,999 [1] and waiver [3]. See [AU](https://au.bank.in)\n```chart\n{"values":[9]}\n```', 2);
  assert.deepEqual(r.cited, [1, 3]);
  assert.deepEqual(r.outOfRange, [3]);
});
