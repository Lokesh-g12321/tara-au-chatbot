// Regression tests for Feature 3 follow-up safety policies (no config, no database, no model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanUnknownProductAbstention,
  detectContradictionOrReasoningLeak,
  applyVerifierFailurePolicy,
  isRateStale,
  formatFreshnessDate,
  VERIFIER_FAILURE_FALLBACK,
} from './policy.ts';

test('ABS_001: removes unsolicited alternative product fees/benefits on unknown-product abstention', () => {
  const q = 'What is the joining fee and reward rate of the AU Diamond Elite Credit Card?';
  const a = [
    'I couldn\'t find an AU credit card named "Diamond Elite" on AU\'s website, so I can\'t give its joining fee or reward rate.',
    '',
    'The closest cards I can see in AU\'s excerpts are:',
    '- **ABC Pro Credit Card** – Joining fee ₹999 (1st year waived if you spend ₹15,000 in 30 days) [1].',
    '- **AU Laksya Credit Card** – Annual fee ₹1,000 + GST [5].',
    '',
    '```followups',
    '["Which AU credit cards are available?"]',
    '```',
  ].join('\n');
  const res = cleanUnknownProductAbstention(q, a);
  assert.equal(res.changed, true);
  assert.match(res.answer, /Diamond Elite/);
  assert.doesNotMatch(res.answer, /ABC Pro|999|Laksya|1,000/);
  assert.match(res.answer, /au\.bank\.in/);
  assert.match(res.answer, /```followups/);
});

test('ABS_001: preserves alternative products when user explicitly asks for alternatives', () => {
  const q = 'I could not find Diamond Elite. What other cards do you suggest instead?';
  const a = [
    'I couldn\'t find an AU credit card named "Diamond Elite" on AU\'s website.',
    '- **Vetta Credit Card** – Annual fee ₹2,999 + GST [1].',
  ].join('\n');
  const res = cleanUnknownProductAbstention(q, a);
  assert.equal(res.changed, false);
  assert.equal(res.answer, a);
});

test('EDG_004: detects self-correction/reasoning leaks and polarity contradictions', () => {
  const edg004 =
    '**Short answer:** Yes — interest will be paid, because 9 months is after the 1-year mark is not crossed… wait, let me be precise: 9 months is before 1 year, so **no interest will be paid** on an NRE FD closed at 9 months.';
  const r1 = detectContradictionOrReasoningLeak(edg004);
  assert.equal(r1.flagged, true);
  assert.match(r1.reason ?? '', /self-correction|reasoning/i);

  const polarityOnly =
    'Interest will be paid on an NRE FD closed at 9 months. For NRE deposits liquidated before 1 year, no interest will be paid.';
  const r2 = detectContradictionOrReasoningLeak(polarityOnly);
  assert.equal(r2.flagged, true);
  assert.match(r2.reason ?? '', /contradict/i);

  const thinkLeak = '<think>let me check NRE FD</think>No interest will be paid before 1 year.';
  assert.equal(detectContradictionOrReasoningLeak(thinkLeak).flagged, true);

  const clean = 'No. For NRE deposits liquidated before 1 year, no interest will be paid [1].';
  assert.deepEqual(detectContradictionOrReasoningLeak(clean), { flagged: false });
});

test('Verifier failure policy: replaces unverified factual answers with safe fallback', () => {
  const factual = 'The AU Zenith+ Credit Card annual fee is ₹4,999 + GST [1].';
  const res = applyVerifierFailurePolicy(factual);
  assert.equal(res.fallbackUsed, true);
  assert.equal(res.answer, VERIFIER_FAILURE_FALLBACK);
  assert.doesNotMatch(res.answer, /4,999/);
});

test('Verifier failure policy: preserves safe abstentions without financial claims', () => {
  const abstention = "I couldn't find that product on AU's website. Please check au.bank.in or call customer care.";
  const res = applyVerifierFailurePolicy(abstention);
  assert.equal(res.fallbackUsed, false);
  assert.equal(res.answer, abstention);
});

test('Data freshness: detects stale rate table last_seen timestamps accurately', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  assert.equal(isRateStale('2026-12-10T12:00:00Z', { now, maxAgeDays: 30 }), false);
  assert.equal(isRateStale('2026-11-01T12:00:00Z', { now, maxAgeDays: 30 }), true);
  assert.equal(isRateStale(null, { now, maxAgeDays: 30 }), false);
  assert.equal(isRateStale('not-a-date', { now, maxAgeDays: 30 }), false);
  assert.equal(formatFreshnessDate('2026-11-01T12:00:00Z'), '2026-11-01');
});
