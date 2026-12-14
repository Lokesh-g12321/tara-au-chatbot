// Local receiver for the Chrome crawler (tools/crawl-in-tab.js). Listens on 127.0.0.1:5288 only.
// The au.bank.in tab sends pages through a small "bridge" window served from here (au.bank.in's CSP blocks
// fetch() to localhost), and every batch is appended to a JSON-lines file.
//
//   node tools/receiver.js            legacy: append to data/pages.jsonl
//   node tools/receiver.js --fresh    each crawl goes to its own data/crawl-YYYY-MM-DD-HHMM.jsonl, a summary is
//                                     written to the matching .done.json, and the receiver exits when the crawl ends
//   --copy                            also put tools/crawl-in-tab.js on the clipboard (macOS pbcopy)
// `npm run crawl` in v2 runs: node ../tools/receiver.js --fresh --copy
const http = require('http'), fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const DATA = path.join(__dirname, '..', 'data');
const FRESH = process.argv.includes('--fresh');
const LISTS = process.env.LISTS_DIR || DATA;
let OUT = path.join(DATA, 'pages.jsonl');
let saved = 0, quit = null;

const AU = 'https://www.au.bank.in';
const H = { 'Access-Control-Allow-Origin': AU, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true' };

// Bridge page: receives messages from the AU tab and forwards them to this server.
const BRIDGE = `<!doctype html><title>Tara crawl bridge</title><body style="font:14px system-ui;padding:12px">
<b>Tara crawl bridge</b><pre id=l>ready</pre><script>
let n = 0;
const post = (p, body) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
addEventListener('message', async (e) => {
  if (e.origin !== '${AU}') return;
  const d = e.data || {}, reply = (x) => e.source.postMessage({ ack: d.id, ...x }, e.origin);
  try {
    if (d.get) { // hand a work list (e.g. pages to re-crawl) back to the AU tab
      const list = await fetch('/list/' + encodeURIComponent(d.get)).then((r) => r.json()).catch(() => null);
      return reply({ list });
    }
    if (d.start) { const r = await post('/start', d.start); l.textContent = 'crawl started (' + d.start.mode + ')'; return reply({ ok: r.ok }); }
    if (d.done) { const r = await post('/done', d.done); l.textContent = 'done: ' + n + ' pages saved'; return reply({ ok: r.ok }); }
    if (d.pages) { const r = await post('/', d.pages); n += d.pages.length; l.textContent = 'saved ' + n; return reply({ ok: r.ok }); }
  } catch (err) { reply({ ok: false, error: String(err) }); }
});
if (opener) opener.postMessage({ bridge: 'ready' }, '${AU}');
</script>`;

const body = async (req) => { let b = ''; for await (const c of req) b += c; return JSON.parse(b || 'null'); };
const stamp = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; }; // local time

http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return res.writeHead(204, H).end();
    if (req.method === 'GET' && req.url.startsWith('/bridge')) return res.writeHead(200, { 'Content-Type': 'text/html' }).end(BRIDGE);
    if (req.method === 'GET' && req.url.startsWith('/list/')) { // only files in the list dir, by plain name
      const name = decodeURIComponent(req.url.slice(6)).replace(/[^a-z0-9_-]/gi, '');
      const f = path.join(LISTS, name + '.json');
      return fs.existsSync(f) ? res.writeHead(200, { 'Content-Type': 'application/json' }).end(fs.readFileSync(f)) : res.writeHead(404).end('[]');
    }
    if (req.method !== 'POST') return res.writeHead(404, H).end();

    if (req.url === '/start') {
      const { mode } = (await body(req)) || {};
      if (FRESH) { OUT = path.join(DATA, `crawl-${stamp()}${mode === 'rates' ? '-rates' : mode === 'list' ? '-list' : ''}.jsonl`); fs.writeFileSync(OUT, ''); }
      saved = 0;
      console.log(`\nCrawl started (${mode === 'rates' ? 'products & rates only' : mode === 'list' ? 'pages from data/crawl-list.json' : 'full'}) -> ${OUT}`);
      return res.writeHead(200, H).end('ok');
    }
    if (req.url === '/done') {
      const sum = (await body(req)) || {};
      if (FRESH) fs.writeFileSync(OUT.replace(/\.jsonl$/, '.done.json'), JSON.stringify({ ...sum, file: path.basename(OUT), linesWritten: saved }, null, 2));
      console.log(`\nCrawl ${sum.stopped ? 'STOPPED early' : 'finished'}: ${sum.saved} of ${sum.total} pages saved, ${sum.nFailed || 0} failed, ${sum.short || 0} too short.`);
      if (sum.nFailed) console.log('  first failures:', (sum.failed || []).slice(0, 5).join(' · '));
      console.log(`\nNext: cd ~/aureka/v2 && npm run crawl:apply`);
      res.writeHead(200, H).end('ok');
      if (FRESH) { // stay up a little in case the panel's "Retry failed" button is used
        clearTimeout(quit); quit = setTimeout(() => { console.log('Receiver closed.'); process.exit(0); }, 120000);
        console.log('(receiver closes in 2 minutes; the panel\'s Retry button still works until then)');
      }
      return;
    }
    clearTimeout(quit);
    const arr = await body(req);
    if (!Array.isArray(arr)) throw new Error('expected an array of pages');
    fs.appendFileSync(OUT, arr.map((p) => JSON.stringify(p)).join('\n') + '\n');
    saved += arr.length;
    process.stdout.write(`\r  ${saved} pages saved`);
    res.writeHead(200, H).end(String(arr.length));
  } catch (e) { res.writeHead(400, H).end(e.message); }
}).listen(5288, '127.0.0.1', () => {
  console.log(`Tara crawl receiver on 127.0.0.1:5288 -> ${FRESH ? 'data/crawl-<date>.jsonl (new file per crawl)' : OUT}`);
  if (process.argv.includes('--copy')) {
    try { execFileSync('pbcopy', { input: fs.readFileSync(path.join(__dirname, 'crawl-in-tab.js')) }); console.log('crawl-in-tab.js is on your clipboard.'); }
    catch { console.log('Could not copy; open tools/crawl-in-tab.js and copy it yourself.'); }
  }
  console.log(`
  1. Open https://www.au.bank.in in Chrome
  2. DevTools > Console (Cmd+Option+J), paste, press Enter  (Chrome may ask you to type "allow pasting" first)
  3. In the Tara crawler panel choose Full or Products & rates only, press Start, keep the tab open
  4. When it says Done, run: cd ~/aureka/v2 && npm run crawl:apply
`);
});
