// Integration test for the clarification wiring in answerTurn (Cases A-D). No database, no network: the DB pool, retrieval and
// LLM gateway are replaced with scripted stand-ins. Run with: node --experimental-test-module-mocks --test src/agent/agent.clarify.test.ts
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.LLM_API_KEY ||= 'test-placeholder-key';
const url = (rel: string) => new URL(rel, import.meta.url).href;

const searches: string[] = [];
let rewriteReply = '';
const completeCalls: string[] = [];

mock.module(url('../db/pool.ts'), {
  namedExports: {
    pool: { end: async () => {} },
    vec: () => '[]',
    q: async (sql: string) => {
      if (/insert into conversations/.test(sql)) return { rows: [{ id: '11111111-1111-1111-1111-111111111111' }], rowCount: 1 };
      if (/insert into messages/.test(sql)) return { rows: [{ id: 'm1' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  },
});
mock.module(url('../retrieval/hybrid.ts'), {
  namedExports: {
    indexVersion: () => 'test',
    search: async (query: string) => {
      searches.push(query);
      return [{ title: 'Credit Card', url: 'https://www.au.bank.in/personal-banking/credit-cards/x', text: 'Annual fee details.', via: 'vector', score: 0.5 }];
    },
  },
});
mock.module(url('../llm/gateway.ts'), {
  namedExports: {
    RateLimited: class extends Error {},
    complete: async (_m: unknown, o: { purpose: string }) => {
      completeCalls.push(o.purpose);
      return o.purpose === 'rewrite' ? rewriteReply : o.purpose === 'claim_verify' ? '{"verdict":"supported"}' : null;
    },
    chatStream: async function* () {
      yield { type: 'text', text: 'Here is what AU Bank lists for this card on its website.' };
      yield { type: 'done', model: 'stub-model', usage: { total_tokens: 1 } };
    },
  },
});

const { answerTurn } = await import('./agent.ts');

async function ask(messages: { role: 'user' | 'assistant'; content: string }[], rewrite: string) {
  searches.length = 0; completeCalls.length = 0; rewriteReply = rewrite;
  let answer = '', model = '', debug: Record<string, any> = {};
  await answerTurn({ messages, lang: 'auto', debug: true, evaluation: true }, (e) => {
    if (typeof e.t === 'string') answer += e.t;
    if (typeof e.retract === 'number') answer = answer.slice(0, Math.max(0, answer.length - e.retract));
    if (e.debug) debug = { ...debug, ...(e.debug as object) };
    if (e.done) model = String(e.model);
  }, new AbortController().signal);
  return { answer, model, debug };
}

test('Case A: "Tell me about Zenith and Vetta credit cards." is answered even if the rewriter says AMBIGUOUS', async () => {
  const r = await ask([{ role: 'user', content: 'Tell me about Zenith and Vetta credit cards.' }], 'AMBIGUOUS: Zenith, Vetta | details');
  assert.notEqual(r.model, 'clarify');
  assert.ok(!/```choices/.test(r.answer));
  assert.equal(r.debug.ambiguity?.accepted, false);
  assert.equal(r.debug.ambiguity?.reason, 'explicit_product');
  assert.ok(searches.some((s) => /vetta/i.test(s)) && searches.some((s) => /zenith/i.test(s)), `searches: ${searches}`);
});

test('Case B: "What is its annual fee?" after one product resolves in code and retrieves fresh evidence for that product', async () => {
  const r = await ask([
    { role: 'user', content: 'Which AU credit card offers railway lounge visits?' },
    { role: 'assistant', content: 'The Zenith+ credit card offers railway lounge visits. [1]' },
    { role: 'user', content: 'What is its annual fee?' },
  ], 'AMBIGUOUS: Zenith+, Altura | annual fee');
  assert.notEqual(r.model, 'clarify');
  assert.equal(r.debug.ambiguity?.resolvedProduct, 'Zenith+');
  assert.ok(/zenith\+ credit card/i.test(searches[searches.length - 1]), `last search: ${searches[searches.length - 1]}`);
  assert.match(String(r.debug.query), /Zenith\+ credit card/);
});

test('Case C: two products discussed together + "What about the charges?" still asks which one', async () => {
  const r = await ask([
    { role: 'user', content: 'Tell me about Zenith and Vetta credit cards.' },
    { role: 'assistant', content: 'Zenith and Vetta are both AU credit cards.' },
    { role: 'user', content: 'What about the charges?' },
  ], 'AMBIGUOUS: Zenith, Vetta | charges');
  assert.equal(r.model, 'clarify');
  assert.match(r.answer, /Zenith or Vetta/);
  assert.match(r.answer, /```choices/);
  assert.equal(r.debug.ambiguity?.accepted, true);
  assert.ok(!completeCalls.includes('claim_verify') && !completeCalls.includes('repair'), `calls: ${completeCalls}`);
});

test('Case D: Zenith -> Vetta switch retrieves Vetta only, with no clarification and no Zenith in the query', async () => {
  const r = await ask([
    { role: 'user', content: 'What is the annual fee of the Zenith credit card?' },
    { role: 'assistant', content: 'The Zenith annual fee is ₹7,999. [1]' },
    { role: 'user', content: 'And what about Vetta?' },
  ], 'Vetta credit card annual fee');
  assert.notEqual(r.model, 'clarify');
  assert.ok(searches.every((s) => !/zenith/i.test(s.split('And what about Vetta')[0]) || /vetta/i.test(s)), `searches: ${searches}`);
  assert.ok(/vetta/i.test(searches[searches.length - 1]) && !/zenith/i.test(searches[searches.length - 1]), `last: ${searches[searches.length - 1]}`);
});

test('no extra LLM call: a vetoed ambiguity uses the same single rewrite call', async () => {
  await ask([{ role: 'user', content: 'Tell me about Zenith and Vetta credit cards.' }], 'AMBIGUOUS: Zenith, Vetta | details');
  assert.equal(completeCalls.filter((c) => c === 'rewrite').length, 1);
});
