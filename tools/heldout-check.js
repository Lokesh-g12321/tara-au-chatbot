// Runs a held-out question file against the search. Usage: [RAG_FILE=path] node tools/heldout-check.js tools/heldout-search-2.js
const rag = require(process.env.RAG_FILE || '../rag'); rag.load();
const H = require(require('path').resolve(process.argv[2]));
let ok = 0;
for (const [q, e] of H) {
  const t = rag.search(q, 5).map((h) => h.text.slice(0, 1000)).join('\n');
  const hit = new RegExp(e, 'i').test(t) || new RegExp(e, 'i').test(t.replace(/(\d),(?=\d)/g, '$1'));
  ok += hit; if (process.argv.includes('-v') || !hit) console.log(hit ? '✓' : '✗', q);
}
console.log(`${ok}/${H.length}`);
