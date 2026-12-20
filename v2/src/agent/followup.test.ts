// Unit & regression tests for Phase 2 multi-turn conversational reliability (no DB, no LLM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  stripCitations,
  shouldUseRateFallback,
  shouldUseLoanFallback,
  buildRetrievalQuery,
  parseRewriteOutput,
  isUnresolvedFollowup,
  resolveClarificationReply,
  decideAmbiguity,
  productQueryBase,
  findProducts,
} from './followup.ts';

test('Path A: loanFacts fallback blocked on Home Loan -> Vetta credit card', () => {
  const prev = ['What is the home loan processing fee?'];
  assert.equal(shouldUseLoanFallback('What about the Vetta card fee?', prev), false);
  assert.equal(shouldUseLoanFallback('And for Zenith credit card?', prev), false);
  assert.equal(shouldUseLoanFallback('What about FD for 2 years?', prev), false);
});

test('Path A: loanFacts fallback still allowed on legitimate loan follow-up', () => {
  const prev = ['What is the home loan processing fee?'];
  assert.equal(shouldUseLoanFallback('What about for 15 years?', prev), true);
  assert.equal(shouldUseLoanFallback('And for 20 lakh?', prev), true);
});

test('Path B: rateFacts fallback blocked on FD -> regular spends on Zenith', () => {
  const prev = ['What is the FD rate for 13 months?'];
  assert.equal(shouldUseRateFallback('What about regular spends on Zenith?', prev), false);
  assert.equal(shouldUseRateFallback('What about Vetta annual fee?', prev), false);
  assert.equal(shouldUseRateFallback('How about home loan rates?', prev), false);
});

test('Path B: rateFacts fallback still allowed on legitimate deposit follow-up', () => {
  const prev = ['What is the FD rate for 13 months?'];
  assert.equal(shouldUseRateFallback('What about senior citizens?', prev), true);
  assert.equal(shouldUseRateFallback('And for regular?', prev), true);
  assert.equal(shouldUseRateFallback('How about 24 months?', prev), true);
});

test('Path C: buildRetrievalQuery strips stale product names on product switch', () => {
  const r1 = buildRetrievalQuery('What about Vetta card?', 'Zenith Vetta credit card annual fee', ['Zenith credit card annual fee']);
  assert.equal(r1.switched, true);
  assert.equal(r1.targetProduct, 'Vetta');
  assert.equal(r1.prevProduct, 'Zenith');
  assert.ok(!/zenith/i.test(r1.query), `expected Zenith stripped, got: ${r1.query}`);
  assert.ok(/vetta/i.test(r1.query));

  const r2 = buildRetrievalQuery('Vetta card annual fee', 'Home Loan Vetta card annual fee', ['Home loan processing fee']);
  assert.equal(r2.switched, true);
  assert.ok(!/home loan/i.test(r2.query), `expected Home Loan stripped, got: ${r2.query}`);
  assert.ok(!/\bloan\b/i.test(r2.query), `expected loan stripped, got: ${r2.query}`);
  assert.ok(/vetta/i.test(r2.query));
});

test('Path C: buildRetrievalQuery preserves normal follow-up when not switching', () => {
  const r = buildRetrievalQuery('What about senior citizens?', 'RD interest rates senior citizens', ['RD rate for 13 months']);
  assert.equal(r.switched, false);
  assert.equal(r.query, 'RD interest rates senior citizens What about senior citizens?');
});

test('stripCitations removes old [n] markers outside fenced blocks and markdown links', () => {
  const input = 'RD rate is 7.10% p.a. [1] and senior is 7.60% [2]. See [AU](https://www.au.bank.in)!\n```chart\n{"values":[1]}\n```';
  const out = stripCitations(input);
  assert.ok(!/\[1\]|\[2\]/.test(out.split('```')[0]));
  assert.ok(out.includes('[AU](https://www.au.bank.in)'));
  assert.ok(out.includes('"values":[1]'));
});

test('parseRewriteOutput handles AMBIGUOUS, normal query, and failure', () => {
  assert.deepEqual(parseRewriteOutput('AMBIGUOUS: Zenith, Vetta | charges'), {
    kind: 'ambiguous',
    candidates: ['Zenith', 'Vetta'],
    topic: 'charges',
  });
  assert.deepEqual(parseRewriteOutput('"Vetta credit card annual fee"'), {
    kind: 'query',
    query: 'Vetta credit card annual fee',
  });
  assert.deepEqual(parseRewriteOutput(null), { kind: 'failed' });
  assert.deepEqual(parseRewriteOutput(''), { kind: 'failed' });
  assert.deepEqual(parseRewriteOutput('x'.repeat(250)), { kind: 'failed' });
});

test('resolveClarificationReply continues pending clarification cleanly', () => {
  const history = [
    { role: 'user' as const, content: 'Tell me about Zenith and Vetta.' },
    { role: 'assistant' as const, content: 'Zenith and Vetta are both AU Bank credit cards.' },
    { role: 'user' as const, content: 'What about the charges?' },
    { role: 'assistant' as const, content: 'Are you asking about Zenith or Vetta\'s charges?\n\n```choices {"question":"Are you asking about Zenith or Vetta\'s charges?","options":["Zenith","Vetta"],"multi":false}```' },
    { role: 'user' as const, content: 'Zenith' },
  ];
  const resolved = resolveClarificationReply('Zenith', history);
  assert.equal(resolved, 'Zenith the charges');
});

test('isUnresolvedFollowup detects ambiguous bare follow-ups only', () => {
  assert.equal(isUnresolvedFollowup('What is its annual fee?'), true);
  assert.equal(isUnresolvedFollowup('And the eligibility?'), true);
  assert.equal(isUnresolvedFollowup('What is the Zenith credit card annual fee?'), false);
  assert.equal(isUnresolvedFollowup('Tell me about Home Loan processing fee'), false);
});

// ---- Clarification regression tests (Phase 2 final fixes): the rewriter may say AMBIGUOUS, code decides ----

const ZV_ASK = 'Tell me about Zenith and Vetta credit cards.';

test('Case A: explicit multi-product request is never ambiguous (first turn and later turns)', () => {
  const first = decideAmbiguity(ZV_ASK, [], '');
  assert.deepEqual(first, { accept: false, reason: 'explicit_product', product: null });
  const later = decideAmbiguity(ZV_ASK, ['What is the FD rate for 13 months?'], 'The 13 month FD rate is 7.10% p.a.');
  assert.equal(later.accept, false);
  assert.equal(later.accept === false && later.reason, 'explicit_product');
  assert.equal(findProducts(ZV_ASK).map((p) => p.name).join(','), 'Zenith,Vetta');
});

test('Case B: "its" after one product named by the assistant resolves to that product', () => {
  const d = decideAmbiguity('What is its annual fee?', ['Which AU credit card offers railway lounge visits?'],
    'The Zenith+ credit card offers complimentary railway lounge visits each quarter.');
  assert.equal(d.accept, false);
  assert.equal(d.accept === false && d.reason, 'single_referent');
  assert.equal(d.accept === false && d.product?.name, 'Zenith+');
  const resolved = d.accept === false ? d.product : null;
  assert.equal(resolved && productQueryBase(resolved), 'Zenith+ credit card');
});

test('Case B: a product the user named wins over an incidental mention in the assistant reply', () => {
  const d = decideAmbiguity('Does it have a fuel surcharge waiver?', ['What is the annual fee of the Zenith credit card?'],
    'The Zenith credit card annual fee is ₹7,999. Zenith+ has a different fee.');
  assert.equal(d.accept === false && d.product?.name, 'Zenith');
});

test('Case B: after an explicit switch (Zenith -> Vetta) "its" means the latest product', () => {
  const d = decideAmbiguity('What is its first-year spend waiver?',
    ['What is the annual fee of the Zenith credit card?', 'And what about Vetta?'], 'The Vetta annual fee is ₹2,999.');
  assert.equal(d.accept === false && d.product?.name, 'Vetta');
});

test('Case C: two products named together + vague "charges" is genuinely ambiguous, candidates come from the conversation', () => {
  const d = decideAmbiguity('What about the charges?', [ZV_ASK], 'Zenith and Vetta are AU credit cards. Zenith is premium; Vetta is lifestyle.');
  assert.deepEqual(d, { accept: true, candidates: ['Zenith', 'Vetta'] });
});

test('Case D: explicit switch names the new product, so it is never ambiguous and never resolved to the old one', () => {
  const d = decideAmbiguity('And what about Vetta?', ['What is the annual fee of the Zenith credit card?'], 'The Zenith annual fee is ₹7,999.');
  assert.deepEqual(d, { accept: false, reason: 'explicit_product', product: null });
  const q = buildRetrievalQuery('And what about Vetta?', 'Zenith Vetta credit card annual fee', ['What is the annual fee of the Zenith credit card?']);
  assert.equal(q.switched, true);
  assert.ok(!/zenith/i.test(q.query) && /vetta/i.test(q.query), q.query);
});

test('no earlier context, a self-contained question, or no referent at all: ambiguity is rejected without inventing a product', () => {
  assert.equal(decideAmbiguity('What is its annual fee?', [], '').accept, false);
  assert.equal(decideAmbiguity('Tell me about credit card benefits in detail please', ['hello'], 'Hi!').accept, false);
  const none = decideAmbiguity('What about the charges?', ['hello there'], 'Hi! How can I help?');
  assert.deepEqual(none, { accept: false, reason: 'no_referent', product: null });
});

test('ordinal reference ("the first card") is not resolved to the most recent product', () => {
  const prev = ['What is the annual fee for Tejas credit card?', 'What is the personal loan processing fee?'];
  const d = decideAmbiguity('What was the fuel surcharge waiver on the first card again?', prev, 'The personal loan processing fee is 4%.');
  assert.deepEqual(d, { accept: false, reason: 'ordinal_unresolved', product: null });
  const two = decideAmbiguity('What was the fee on the first card again?', ['Compare Tejas and Vetta credit cards', 'What is the personal loan fee?'], 'It is 4%.');
  assert.deepEqual(two, { accept: true, candidates: ['Tejas', 'Vetta'] });
});

test('"first-year" / "second year" are not ordinal references', () => {
  const d = decideAmbiguity('How do I waive the second year fee?', ['What is the Zenith+ annual fee?'], 'Zenith+ annual fee is ₹4,999.');
  assert.equal(d.accept === false && d.reason, 'single_referent');
});
