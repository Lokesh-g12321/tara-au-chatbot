// Search test for Indian-language questions and follow-ups: the questions the free test (search-eval.js) skips.
// Mirrors the server: the question is first rewritten into an English search query by the small rewrite model
// (one cheap call, ~300-500 tokens), then searched with the rewrite plus the original words.
// Rewrites are cached in data/eval/rewrites.json, so re-running after search changes costs nothing.
//
//   node tools/search-eval-lang.js            -> per-language table, misses listed
//   node tools/search-eval-lang.js --fresh    -> ignore the cache and rewrite again
const fs = require('fs');
const path = require('path');
const rag = require(process.env.RAG_FILE || '../rag');

const ROOT = path.join(__dirname, '..');
const env = Object.fromEntries(fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')
  .map((l) => l.match(/^\s*([A-Z_]+)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
const BASE_URL = (env.LLM_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
const KEY = env.LLM_API_KEY || env.GROQ_API_KEY;
const IS_GROQ = BASE_URL.includes('groq.com');
const MODEL = env.LLM_REWRITE_MODEL || (IS_GROQ ? 'openai/gpt-oss-20b' : env.LLM_MODEL);
// Use the server's own rewrite instructions, so this test stays in step with server.js.
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const REWRITE_PROMPT = SERVER.match(/role: 'system', content: '(Convert a bank customer[^]*?)' \},\n/)[1].replace(/\\'/g, "'");

const CACHE_FILE = path.join(ROOT, 'data', 'eval', 'rewrites.json');
const cache = !process.argv.includes('--fresh') && fs.existsSync(CACHE_FILE) ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) : {};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function rewrite(userTurns) {
  const key = userTurns.join(' || ');
  if (cache[key]) return cache[key];
  const latest = userTurns[userTurns.length - 1], earlier = userTurns.slice(-3, -1).join(' | ');
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL, temperature: 0, max_tokens: 400,
        ...(IS_GROQ && MODEL.startsWith('openai/gpt-oss') ? { include_reasoning: false, reasoning_effort: 'low' } : {}),
        messages: [{ role: 'system', content: REWRITE_PROMPT },
          { role: 'user', content: (earlier ? `Earlier questions: ${earlier}\n` : '') + `Latest question: ${latest}` }],
      }),
    });
    if (r.status === 429) { await r.text().catch(() => ''); await sleep(15000); continue; }
    if (!r.ok) { console.log(`  rewrite failed: HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 120)}`); return null; }
    const out = ((await r.json()).choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim().split('\n').pop();
    const q = out && out.length < 200 ? out.replace(/^["']|["']$/g, '') : null;
    if (q) { cache[key] = q; fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1)); }
    await sleep(2500);
    return q;
  }
  return null;
}

const LANG = [[/[ऀ-ॿ]/, 'Hindi/Marathi (Devanagari)'], [/[஀-௿]/, 'Tamil'], [/[ఀ-౿]/, 'Telugu'], [/[ಀ-೿]/, 'Kannada'],
  [/[ഀ-ൿ]/, 'Malayalam'], [/[ঀ-৿]/, 'Bengali'], [/[઀-૿]/, 'Gujarati'], [/[਀-੿]/, 'Punjabi']];
const ROMAN = /\b(entha|vastundi|evvalavu|vatti|eshtu|ethra|kitna|kitne|kya|hai|milta|mahine|ki|ku|maasam|ekkuva|vaddi|bhai)\b/i;
const langOf = (c) => (c.history && c.history.length ? 'Follow-up (English)' : (LANG.find(([re]) => re.test(c.q)) || [, ROMAN.test(c.q) ? 'Romanized Indian language' : 'Other'])[1]);

(async () => {
  rag.load();
  const cases = [...require('./eval-cases'), ...require('./eval-cases-250')]
    .filter((c) => c.kind === 'fact' && c.expect && (/[^\x00-\x7F]/.test(c.q) || ROMAN.test(c.q) || (c.history && c.history.length)));
  const rows = [];
  for (const [i, c] of cases.entries()) {
    const turns = [...(c.history || []).filter((m) => m.role === 'user').map((m) => m.content), c.q];
    const rw = await rewrite(turns);
    const hits = rag.search(rw ? `${rw} ${c.q}` : c.q, 5);
    const all = hits.map((h) => h.text.slice(0, 1000)).join('\n'), plain = all.replace(/(\d),(?=\d)/g, '$1');
    const missing = c.expect.filter((p) => !new RegExp(p, 'i').test(all) && !new RegExp(p, 'i').test(plain));
    rows.push({ c, lang: langOf(c), rw, ok: !missing.length, missing, pages: hits.map((h) => h.url.replace('https://www.au.bank.in', '')) });
    process.stdout.write(`\r${i + 1}/${cases.length}`);
  }
  const pct = (n, d) => Math.round((100 * n) / d) + '%';
  const groups = [...new Set(rows.map((r) => r.lang))];
  const ok = rows.filter((r) => r.ok).length;
  console.log(`\n\nIndian-language + follow-up search accuracy: ${pct(ok, rows.length)} (${ok}/${rows.length}) · rewrite model ${MODEL}\n`);
  console.log('| Language | Questions | Right fact found |\n|---|---|---|');
  for (const g of groups) { const rs = rows.filter((r) => r.lang === g); const n = rs.filter((r) => r.ok).length; console.log(`| ${g} | ${rs.length} | ${n} (${pct(n, rs.length)}) |`); }
  const misses = rows.filter((r) => !r.ok);
  if (misses.length) console.log('\nMissed:');
  for (const r of misses) console.log(`- ${r.c.id} [${r.lang}]: ${r.c.q}\n    rewrite: ${r.rw || '(failed)'}\n    missing: ${r.missing.join(', ')}\n    pages: ${r.pages.join(' · ')}`);
})();
