// Regression tests for the strict multi-turn turn evaluator (free: no database, no model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTurn, hasFindings } from './turn-eval.ts';

const clarifyAnswer = "Are you asking about Zenith or Vetta's charges?\n\n```choices {\"question\":\"q\",\"options\":[\"Zenith\",\"Vetta\"],\"multi\":false}```";
const zenithSrc = [{ title: 'Zenith', url: 'https://www.au.bank.in/personal-banking/credit-cards/zenith-credit-card', text: 'Annual fee ₹7,999. Spend ₹1,25,000 in 90 days for first-year waiver.' }];

const goodObs = {
  answer: 'Zenith Credit Card annual fee is ₹7,999 [1].',
  model: 'qwen/qwen3.8-27b',
  sources: zenithSrc,
  retrieved_urls: zenithSrc.map((s) => s.url),
  claim_verify: { verdict: 'supported', deterministicPassed: true },
  unverified: [],
  removed: [],
};

test('arbitrary non-empty answer with no expectations cannot PASS (returns REVIEW)', () => {
  const v = evaluateTurn({ user: 'Tell me about Zenith card.', category: 'credit_card' }, { ...goodObs, answer: 'Some general text.' });
  assert.equal(v.behaviour.status, 'review');
  assert.ok(v.behaviour.reviews.includes('missing_expectations'));
});

test('well-grounded, cited, verified answer with expectations PASSES', () => {
  const v = evaluateTurn({ user: 'Zenith fee?', product: 'Zenith', category: 'credit_card', expect_facts: ['7999'], avoid_facts: ['2999'] }, goodObs);
  assert.equal(v.behaviour.status, 'pass');
  assert.deepEqual(v.behaviour.failures, []);
  assert.deepEqual(v.behaviour.reviews, []);
});

test('unexpected clarification FAILS', () => {
  const v = evaluateTurn({ user: 'Tell me about Zenith and Vetta.', category: 'credit_card' }, { answer: clarifyAnswer, model: 'clarify' });
  assert.equal(v.behaviour.status, 'fail');
  assert.ok(v.behaviour.failures.includes('unexpected_clarification'));
  assert.equal(v.clarification.unexpected, true);
});

test('expected clarification passes only when options match', () => {
  const spec = { user: 'What about the charges?', expect_clarification: true, clarify_options: ['Zenith', 'Vetta'] };
  assert.equal(evaluateTurn(spec, { answer: clarifyAnswer, model: 'clarify' }).behaviour.status, 'pass');
  const missing = evaluateTurn({ ...spec, clarify_options: ['Zenith', 'Tejas'] }, { answer: clarifyAnswer, model: 'clarify' });
  assert.equal(missing.behaviour.status, 'fail');
  assert.ok(missing.behaviour.failures.includes('missing_clarify_option:Tejas'));
});

test('expected clarification that does not happen fails', () => {
  const v = evaluateTurn({ user: 'What about the charges?', expect_clarification: true }, goodObs);
  assert.ok(v.behaviour.failures.includes('expected_clarification_not_triggered'));
});

test('API errors are execution failures, not behaviour results', () => {
  const v = evaluateTurn({ user: 'x', expect_facts: ['7999'] }, { answer: '', model: '', error: 'rate limited' });
  assert.equal(v.execution.status, 'api_error');
  assert.equal(v.behaviour.status, 'not_evaluated');
});

test('conflicting / forbidden figures FAIL', () => {
  const spec = { user: 'Zenith fee?', product: 'Zenith', expect_facts: ['7999'], avoid_facts: ['2999'] };
  const v = evaluateTurn(spec, { ...goodObs, answer: 'Zenith fee is ₹7,999 [1], Vetta fee is ₹2,999 [1].' });
  assert.equal(v.behaviour.status, 'fail');
  assert.ok(v.behaviour.failures.includes('contaminated_fact:2999'));
});

test('invalid, missing, or unsupported citations FAIL', () => {
  const spec = { user: 'Zenith fee?', product: 'Zenith', expect_facts: ['7999'] };
  const badIdx = evaluateTurn(spec, { ...goodObs, answer: 'Zenith fee is ₹7,999 [9].' });
  assert.equal(badIdx.behaviour.status, 'fail');
  assert.ok(badIdx.behaviour.failures.includes('invalid_citation_index:9'));

  const noCite = evaluateTurn(spec, { ...goodObs, answer: 'Zenith fee is ₹7,999.' });
  assert.equal(noCite.behaviour.status, 'fail');
  assert.ok(noCite.behaviour.failures.includes('missing_citation'));

  const wrongText = evaluateTurn(spec, {
    ...goodObs,
    sources: [{ title: 'Zenith', url: zenithSrc[0].url, text: 'Zenith card offers airport lounge access.' }],
  });
  assert.equal(wrongText.behaviour.status, 'fail');
  assert.ok(wrongText.behaviour.failures.includes('unsupported_cited_fact:7999'));
});

test('missing evidence cannot PASS (returns REVIEW or FAIL)', () => {
  const spec = { user: 'Zenith fee?', product: 'Zenith', expect_facts: ['7999'] };
  const noEvidence = evaluateTurn(spec, {
    answer: 'Zenith fee is ₹7,999.',
    model: 'm',
    sources: [],
    retrieved_urls: [],
    claim_verify: { verdict: 'supported' },
  });
  assert.notEqual(noEvidence.behaviour.status, 'pass');
  assert.ok(noEvidence.behaviour.reviews.includes('missing_retrieval'));
  assert.ok(noEvidence.behaviour.reviews.includes('missing_evidence_text'));
});

test('stale previous-turn retrieval URLs FAIL on product switch', () => {
  const spec = { user: 'And what about Vetta?', product: 'Vetta', category: 'credit_card', expect_facts: ['2999'] };
  const v = evaluateTurn(spec, {
    ...goodObs,
    answer: 'Vetta fee is ₹2,999 [1].',
    sources: [{ title: 'Zenith', url: 'https://www.au.bank.in/personal-banking/credit-cards/zenith-credit-card', text: 'Zenith fee ₹7,999' }],
    retrieved_urls: ['https://www.au.bank.in/personal-banking/credit-cards/zenith-credit-card'],
  });
  assert.equal(v.behaviour.status, 'fail');
  assert.ok(v.behaviour.failures.includes('irrelevant_retrieval:Vetta'));
});

test('unsuccessful or missing claim_verify outcomes cannot silently PASS', () => {
  const spec = { user: 'Zenith fee?', product: 'Zenith', expect_facts: ['7999'] };
  assert.equal(evaluateTurn(spec, { ...goodObs, claim_verify: { verdict: 'revise' } }).behaviour.status, 'review');
  assert.equal(evaluateTurn(spec, { ...goodObs, claim_verify: { verdict: 'failed' } }).behaviour.status, 'review');
  assert.equal(evaluateTurn(spec, { ...goodObs, claim_verify: { verdict: 'skipped', skipReason: 'short_answer' } }).behaviour.status, 'review');
  assert.equal(evaluateTurn(spec, { ...goodObs, claim_verify: null }).behaviour.status, 'review');
  assert.equal(evaluateTurn(spec, { ...goodObs, claim_verify: { verdict: 'insufficient' } }).behaviour.status, 'fail');
});

test('hasFindings handles undefined, null, empty arrays, and non-empty arrays correctly', () => {
  assert.equal(hasFindings(undefined), false);
  assert.equal(hasFindings(null), false);
  assert.equal(hasFindings([]), false);
  assert.equal(hasFindings({ figures: [], urls: [] }), false);
  assert.equal(hasFindings(['₹999']), true);
  assert.equal(hasFindings({ figures: ['₹999'], urls: [] }), true);

  const spec = { user: 'Zenith fee?', product: 'Zenith', expect_facts: ['7999'] };
  assert.equal(evaluateTurn(spec, { ...goodObs, unverified: [], removed: [] }).behaviour.status, 'pass');
  assert.equal(evaluateTurn(spec, { ...goodObs, unverified: null, removed: undefined }).behaviour.status, 'pass');
  assert.equal(evaluateTurn(spec, { ...goodObs, unverified: ['₹999'] }).behaviour.status, 'fail');
  assert.equal(evaluateTurn(spec, { ...goodObs, removed: ['₹999'] }).behaviour.status, 'fail');
});
