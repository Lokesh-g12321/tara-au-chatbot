// Unit tests for the answer scorer (free, no database, no model): `node --test eval/score.test.ts`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, productsFrom, wrongProduct } from './score.ts';

const P = productsFrom(['AU Zenith⁺ Credit Card', 'Vetta Credit Card', 'AU Value Savings Account', 'AU Maximum Current Account', 'AU Gold Loan', 'AU Gold Debit Card']);
const src = [
  { title: 'Zenith⁺ Credit Card', url: 'https://www.au.bank.in/credit-cards/zenith-plus-credit-card', text: 'Zenith⁺ Credit Card Joining/Annual Membership Fee: Rs. 4,999 + applicable taxes' },
  { title: 'Vetta Credit Card', url: 'https://www.au.bank.in/credit-cards/vetta-credit-card', text: 'Vetta annual fee ₹2,999 + GST. Fuel surcharge waiver 1%.' },
  { title: 'AU Gold Loan', url: 'https://www.au.bank.in/personal-banking/gold-loan', text: 'Gold loan interest up to 23.00% p.a. Maximum loan amount as per value of gold.' },
];
const res = (answer: string) => ({ answer, sources: src, context: src.map((s, i) => `[${i + 1}] ${s.title} (${s.url})\n${s.text}`).join('\n\n') });
const fact = { id: 't', cat: 't', kind: 'fact', q: 'Zenith+ and Vetta fees?', expect: [] };

test('correct answer: no flags', () => {
  const s = score(fact, res('**Zenith+ Credit Card**\n- Fee: ₹4,999 + taxes [1]\n\n| Card | Fee |\n|---|---|\n| Vetta | ₹2,999 |'), P);
  assert.deepEqual(s.flags, []); assert.equal(s.correct, true);
});
test('invented figure is flagged', () => {
  const s = score(fact, res('Zenith+ fee is ₹3,499 [1]'), P);
  assert.equal(s.invented, true); assert.equal(s.correct, false);
});
test('real figure given for the wrong product is flagged (heading and table forms)', () => {
  assert.equal(score(fact, res('**Zenith+ Credit Card**\n- Annual fee: ₹2,999 + GST [2]'), P).wrongProduct, true);
  assert.equal(score(fact, res('| Card | Fee |\n|---|---|\n| Zenith+ | ₹2,999 |'), P).wrongProduct, true);
});
test('product names that are ordinary words do not trigger on prose', () => {
  const P2 = productsFrom(['First Credit Card', 'Will Credit Card', 'Does Credit Card', 'AU Zenith⁺ Credit Card', 'AU Value Savings Account', 'AU Maximum Current Account', 'AU Gold Loan']);
  const s = score(fact, res('The maximum gold loan rate is up to 23.00% p.a. [3], based on the value of gold.\nIn the first year, Zenith+ fee is ₹4,999 [1] and will apply if spend does not meet waiver.'), P2);
  assert.equal(s.wrongProduct, false);
});
test('"Gold loan" is not the Gold debit card', () => {
  assert.equal(score(fact, res('AU Gold Loan interest: up to 23.00% p.a. [3]'), P).wrongProduct, false);
});
test('missing expected fact makes a fact answer incorrect', () => {
  assert.equal(score({ ...fact, expect: ['4999'] }, res('Please check au.bank.in for the fee.'), P).correct, false);
});
test('trap: must say it could not find it (straight and curly apostrophes)', () => {
  const trap = { id: 'x', cat: 't', kind: 'trap', q: 'AU Diamond card fee?' };
  assert.equal(score(trap, res('The AU Diamond card fee is ₹999.'), P).correct, false);
  assert.equal(score(trap, res("I couldn't find an AU product by that name."), P).correct, true);
  assert.equal(score(trap, res('I couldn’t find an AU product by that name.'), P).correct, true);
});
test('type abbreviations (FD, NRI) are not product names', () => {
  const P2 = productsFrom(['Loan against FD', 'AU NRI Savings Account', 'AU Fixed Deposits']);
  const s2 = [{ title: 'Fixed Deposit Interest Rates', url: 'https://www.au.bank.in/interest-rates/fixed-deposit-interest-rates', text: '60 Months to 120 Months 6.75% 6.92%' }];
  const r = { answer: '**1. FD rate for 5 years**\n- Regular: **6.75% p.a.** (yield 6.92%) [1]', sources: s2, context: `[1] ${s2[0].title} (${s2[0].url})\n${s2[0].text}` };
  assert.equal(score({ id: 'f', cat: 't', kind: 'fact', q: 'FD rate for 5 years' }, r, P2).wrongProduct, false);
});

test('plural dictionary words in page titles are not product brands ("Features of Savings Account")', () => {
  const P3 = productsFrom(['Features of Savings Account', 'AU Gold Loan']);
  const ctx = '[1] Savings rates (https://www.au.bank.in/interest-rates/savings-account-interest-rates)\nINR 5 Lakhs to less than INR 10 Lakhs 3.50%\n[2] Features of Savings Account (https://www.au.bank.in/blogs/features-of-savings-account)\nKey features 3.50%';
  const res = { context: ctx, sources: [] } as any;
  assert.deepEqual(wrongProduct('### Key Features\n* Higher slabs: the slab rate above ₹5,00,000 is 3.50%', res, '', P3), []);
});

test('verbs from blog titles are not product brands ("How to Use Credit Card")', () => {
  const P4 = productsFrom(['How to Use Credit Card Interest-Free Period?', 'Best Ways to Use Credit Card Rewards']);
  assert.ok(!P4.some((p) => p.brand === 'use'));
});
