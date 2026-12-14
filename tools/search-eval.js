// Free search test: no model calls, runs in seconds.
// For every question with an expected answer (tools/eval-cases*.js), runs Tara's real search (rag.js) and checks whether the
// expected facts are inside the excerpts the model would be given (top 5 sections, first 1,000 characters each, as server.js sends).
// If the search misses, the model cannot answer correctly, so this finds most accuracy problems before spending any API tokens.
//
//   node tools/search-eval.js            -> prints a per-topic table, writes data/eval/search-report.md
//   node tools/search-eval.js --misses   -> also lists every missed question with the pages that were returned
//
// Not covered here: questions in Indian scripts or romanized Indian languages (the server first rewrites them into English with
// a model call, which this free test cannot do) and questions without an `expect` (traps, how-tos, off-topic).
const fs = require('fs');
const path = require('path');
const rag = require(process.env.RAG_FILE || '../rag'); // RAG_FILE: test another version of the search
// The server's question splitter (splitAsks / searchAsks), taken from server.js so the test matches it exactly.
let splitAsks = () => [], searchAsks = null;
if (process.env.SPLIT) eval(require('fs').readFileSync(require('path').join(__dirname, '../server.js'), 'utf8').match(/const ASK_WORDS[\s\S]*?\n\/\/ Repeated after/)[0].replace('// Repeated after', '').replace(/^const /gm, 'var ').replace(/^function (\w+)/gm, '$1 = function'));

const SHOW_MISSES = process.argv.includes('--misses');
const sets = [['100', require('./eval-cases')], ['250', require('./eval-cases-250')]];
const plain = (s) => s.replace(/(\d),(?=\d)/g, '$1');
// Same detection the server uses to decide a model rewrite is needed (non-Latin script or a romanized Indian language).
const ROMAN = /\b(entha|vastundi|evvalavu|vatti|eshtu|ethra|kitna|kitne|kya|hai|milta|mahine|ki|ku|maasam|ekkuva|vaddi|bhai)\b/i;

rag.load();
const rows = [];
let skipped = 0;
for (const [set, cases] of sets) {
  for (const c of cases) {
    if (c.kind !== 'fact' || !c.expect) continue;
    if (/[^\x00-\x7F]/.test(c.q) || ROMAN.test(c.q)) { skipped++; continue; }
    // Follow-ups: the server rewrites them using the earlier questions; joining the user turns is the closest free stand-in.
    const query = [...(c.history || []).filter((m) => m.role === 'user').map((m) => m.content), c.q].join(' ');
    // SPLIT=1: search the way the server does, one search per part of a multi-part question
    const asks = process.env.SPLIT ? splitAsks(query) : [];
    const hits = asks.length > 1 ? searchAsks(asks) : rag.search(query, 5);
    const texts = hits.map((h) => plain(h.text.slice(0, 1000)));
    const all = plain(texts.join('\n'));
    const missing = c.expect.filter((p) => !new RegExp(p, 'i').test(all));
    // rank of the first excerpt that alone contains every expected fact (1 = top), or 0 when no single excerpt does
    const rank = texts.findIndex((t) => c.expect.every((p) => new RegExp(p, 'i').test(t))) + 1;
    const avoid = (c.avoid || []).filter((p) => new RegExp(p, 'im').test(all)); // e.g. Zenith+ fee shown for a Zenith question
    rows.push({ set, cat: c.cat, id: c.id, q: c.q, found: !missing.length, top1: rank === 1, rank, missing, avoid, pages: hits.map((h) => h.url.replace('https://www.au.bank.in', '')) });
  }
}

const pct = (n, d) => (d ? Math.round((100 * n) / d) + '%' : '-');
const cats = [...new Set(rows.map((r) => r.cat))];
const line = (name, rs) => {
  const f = rs.filter((r) => r.found).length, t = rs.filter((r) => r.top1).length, a = rs.filter((r) => r.avoid.length).length;
  return `| ${name} | ${rs.length} | ${f} (${pct(f, rs.length)}) | ${t} (${pct(t, rs.length)}) | ${a} |`;
};
const table = ['| Topic | Questions | Answer found in excerpts | Answer in top excerpt | Confusing excerpt shown* |', '|---|---|---|---|---|',
  ...cats.map((c) => line(c, rows.filter((r) => r.cat === c))), line('**All**', rows)].join('\n');
const misses = rows.filter((r) => !r.found).map((r) => `- **${r.id}** (${r.cat}): ${r.q}\n  - missing: ${r.missing.join(', ')}\n  - returned: ${r.pages.join(' · ')}`).join('\n');
const found = rows.filter((r) => r.found).length;
const md = `# Search test (free, no model calls)\n\n${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ` +
  `${rows.length} questions with known answers · ${skipped} Indian-language questions skipped (need the model rewrite)\n\n` +
  `**Search accuracy: ${pct(found, rows.length)}** of questions get the correct fact into the excerpts Tara reads.\n\n${table}\n\n` +
  `\\* "Confusing excerpt shown": the excerpts also contain a figure the answer must not use (e.g. the Zenith+ fee for a Zenith question).\n\n` +
  `## Missed (${rows.length - found})\n\n${misses || 'None.'}\n`;
fs.mkdirSync(path.join(__dirname, '..', 'data', 'eval'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '..', 'data', 'eval', 'search-report.md'), md);
console.log(`\nSearch accuracy: ${pct(found, rows.length)} (${found}/${rows.length}) · skipped ${skipped} Indian-language questions\n`);
console.log(table);
if (SHOW_MISSES) console.log('\n' + misses);
console.log('\nFull report: data/eval/search-report.md');
