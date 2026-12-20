// Unit tests for claim-verifier output parsing and the single fallback retry (no database, no model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVerdict, checkWithFallback } from './verdict.ts';

test('parseVerdict accepts valid verdicts, with or without code fences', () => {
  assert.deepEqual(parseVerdict('{"verdict":"supported"}'), { verdict: 'supported' });
  assert.equal(parseVerdict('```json\n{"verdict":"revise","issues":["x"],"revised_answer":"y"}\n```')?.verdict, 'revise');
});

test('parseVerdict never guesses: a misspelled key such as {"verict":"supported"} is rejected, not treated as supported', () => {
  assert.equal(parseVerdict('{"verict": "supported"}'), null);
  assert.equal(parseVerdict('{"verdict":"suported"}'), null);
  assert.equal(parseVerdict('{"verdict":"supported"'), null);
  assert.equal(parseVerdict('supported'), null);
  assert.equal(parseVerdict(null), null);
});

test('checkWithFallback: a malformed first answer is retried once on the fallback model and a valid verdict is used', async () => {
  const seen: (string | undefined)[] = [];
  const r = await checkWithFallback(async (model) => {
    seen.push(model);
    return { raw: model ? '{"verdict":"supported"}' : '{"verict": "supported"}', elapsedMs: 100 };
  }, { fallbackModel: 'small-model', timeoutMs: 12000 });
  assert.deepEqual(seen, [undefined, 'small-model']);
  assert.equal(r.parsed?.verdict, 'supported');
  assert.equal(r.attempts, 2);
});

test('checkWithFallback: a valid first answer costs exactly one model call', async () => {
  let calls = 0;
  const r = await checkWithFallback(async () => { calls++; return { raw: '{"verdict":"supported"}', elapsedMs: 50 }; }, { fallbackModel: 'small-model', timeoutMs: 12000 });
  assert.equal(calls, 1);
  assert.equal(r.parsed?.verdict, 'supported');
});

test('checkWithFallback: still-malformed output after the retry is reported as invalid_json with a preview, never as supported', async () => {
  const r = await checkWithFallback(async () => ({ raw: '{"verict": "supported"}', elapsedMs: 80 }), { fallbackModel: 'small-model', timeoutMs: 12000 });
  assert.equal(r.parsed, null);
  assert.equal(r.errorReason, 'invalid_json');
  assert.match(r.rawPreview ?? '', /verict/);
});

test('checkWithFallback: empty answers are classified as timeout or model_error', async () => {
  const slow = await checkWithFallback(async () => ({ raw: null, elapsedMs: 12000 }), { timeoutMs: 12000 });
  assert.equal(slow.errorReason, 'timeout');
  const fast = await checkWithFallback(async () => ({ raw: null, elapsedMs: 300 }), { timeoutMs: 12000 });
  assert.equal(fast.errorReason, 'model_error');
  assert.equal(fast.parsed, null);
});
