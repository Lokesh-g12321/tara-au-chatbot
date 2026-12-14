// Tara crawler for au.bank.in, run inside a normal Chrome tab on https://www.au.bank.in
// (the site answers 403 to scripts, so the crawl uses the browser the site already trusts).
//
// How to use (or just run `npm run crawl` in ~/aureka/v2, which starts the receiver and copies this file):
//   1. `npm run crawl` in ~/aureka/v2  -> local receiver on 127.0.0.1:5288, this script on the clipboard
//   2. open https://www.au.bank.in in Chrome, open DevTools > Console, paste, press Enter
//   3. in the panel that appears choose "Full crawl" or "Products & rates only" and press Start
//   4. when the panel says Done, run `npm run crawl:apply` in ~/aureka/v2
//
// Same extraction as the 8 Dec 2026 crawl that built data/pages.jsonl (sitemaps -> product pages + blogs,
// .detail-rte content, headings as "## ", list items as "- ", table cells as " | "), so unchanged pages keep
// the same content hash and are not re-embedded. It only reads public pages and sends them to your own Mac.
// au.bank.in's CSP blocks fetch() to localhost, so pages go through a small bridge window served by the receiver.
(() => {
  const RECEIVER = 'http://127.0.0.1:5288';
  if (location.hostname !== 'www.au.bank.in') { console.warn('Open https://www.au.bank.in first, then paste this again.'); return; }
  document.getElementById('__tara_crawl')?.remove();

  // Product areas worth answering from (first path segment); everything else in sitemap.xml is skipped.
  const KEEP = /^(personal-banking|support|business-banking|premium-banking|interest-rates?|nri-banking|cards|loans?|safe-banking|service-fee|faq|investment|insurance-mutual-funds|netbanking|au-salary-account|digital-banking-units|aadhaar-services)$/;
  // "Products & rates only" mode: pages that carry rates, fees and limits.
  const RATES = /interest-rate|rates?\b|fixed-deposit|recurring-deposit|savings-account|service-fee|charges|limit|loan/i;

  const textOf = (root) => {
    root.querySelectorAll('h1,h2,h3,h4').forEach((h) => h.prepend('\n## '));
    root.querySelectorAll('li').forEach((li) => li.prepend('\n- '));
    root.querySelectorAll('p,br,tr,div').forEach((p) => p.append('\n'));
    root.querySelectorAll('td,th').forEach((c) => c.append(' | '));
    return (root.textContent || '').replace(/[ \t ]+/g, ' ').replace(/\n\s*\n+/g, '\n');
  };

  // Product / support pages: the .detail-rte block, else <main> without header, footer, nav, cookie banners.
  const extractProduct = (html, url) => {
    let d = new DOMParser().parseFromString(html, 'text/html');
    if (!/class="detail-rte/.test(html)) {
      d.querySelectorAll('header,footer,nav,[class*="header"],[class*="footer"],[class*="breadcrumb"],[class*="cookie"],[class*="modal"]').forEach((e) => e.remove());
      d = new DOMParser().parseFromString('<html><head><title>' + (d.title || '') + '</title></head><body><main>' + (d.querySelector('main') || d.body).innerHTML + '</main></body></html>', 'text/html');
    }
    const body = d.querySelector('.detail-rte') || d.querySelector('main') || d.body;
    body.querySelectorAll('script,style,noscript,svg,iframe,form,button').forEach((e) => e.remove());
    const title = (d.querySelector('h1')?.textContent || d.title || '').trim();
    return { url, title, description: d.querySelector('meta[name="description"]')?.content || '', rte: !!d.querySelector('.detail-rte'), text: textOf(body).trim() };
  };

  // Blog posts: the block holding every .detail-rte, without table of contents, ratings, share and related links.
  const extractBlog = (html, url) => {
    const d = new DOMParser().parseFromString(html, 'text/html');
    const rtes = [...d.querySelectorAll('.detail-rte')];
    let root = rtes[0];
    if (rtes.length > 1) while (root && !rtes.every((e) => root.contains(e))) root = root.parentElement;
    root = root || d.querySelector('main') || d.body;
    const title = (d.querySelector('h1')?.textContent || d.title || '').replace(/\s+/g, ' ').trim();
    root.querySelectorAll('script,style,noscript,svg,iframe,form,button,h1,[class*="toc"],[class*="table-of"],[class*="rating"],[class*="share"],[class*="social"],[class*="related"]').forEach((e) => e.remove());
    root.querySelectorAll('h2,h3').forEach((h) => {
      if (!/table of contents/i.test(h.textContent)) return;
      const n = h.nextElementSibling;
      if (n && /^(UL|OL|DIV)$/.test(n.tagName) && n.textContent.length < 1500) n.remove();
      h.remove();
    });
    const text = textOf(root).replace(/\n## \s*\n/g, '\n').trim();
    return { url, title, description: d.querySelector('meta[name="description"]')?.content || '', rte: rtes.length > 0, text };
  };

  // ---------- panel ----------
  const ui = document.createElement('div');
  ui.id = '__tara_crawl';
  ui.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;width:330px;background:#fff;color:#1d1b22;border-radius:14px;box-shadow:0 12px 40px rgba(40,10,70,.35);font:14px/1.45 system-ui,sans-serif;padding:16px;border-top:5px solid #6a2f97';
  ui.innerHTML = `<b style="font-size:15px">Tara crawler</b>
    <label style="display:block;margin-top:10px"><input type="radio" name="__tm" value="full" checked> Full crawl <span style="color:#777">(~2,900 pages, ~25 min)</span></label>
    <label style="display:block"><input type="radio" name="__tm" value="rates"> Products &amp; rates only <span style="color:#777">(quick)</span></label>
    <label style="display:block"><input type="radio" name="__tm" value="list"> Only the pages in data/crawl-list.json <span style="color:#777">(missing pages)</span></label>
    <div style="display:flex;gap:8px;margin-top:12px"><button id="__tc_go" style="flex:1;height:36px;border:0;border-radius:9px;background:#6a2f97;color:#fff;font-weight:600;cursor:pointer">Start</button>
    <button id="__tc_x" style="height:36px;border:1px solid #ddd;border-radius:9px;background:#fff;padding:0 12px;cursor:pointer">Close</button></div>
    <div id="__tc_bar" style="height:6px;background:#eee;border-radius:9px;margin-top:12px;overflow:hidden"><i style="display:block;height:100%;width:0;background:#6a2f97;transition:width .3s"></i></div>
    <div id="__tc_s" style="margin-top:8px;color:#555;font-size:13px">Keep this tab open while it runs.</div>`;
  document.body.appendChild(ui);
  const $ = (s) => ui.querySelector(s);
  const status = (t) => { $('#__tc_s').textContent = t; };
  let stop = false;
  $('#__tc_x').onclick = () => { stop = true; try { window.__taraBridge?.close(); } catch {} ui.remove(); };

  // ---------- bridge (popup window on the receiver's origin) ----------
  const acks = {};
  window.addEventListener('message', (e) => { if (e.origin === RECEIVER && e.data && e.data.ack) acks[e.data.ack] = e.data; });
  const send = async (msg) => {
    const id = 'm' + Math.random().toString(36).slice(2);
    window.__taraBridge.postMessage({ id, ...msg }, RECEIVER);
    for (let i = 0; i < 100 && !acks[id]; i++) await new Promise((r) => setTimeout(r, 100));
    const a = acks[id]; delete acks[id];
    return a;
  };

  // The bridge pop-up can be closed or reloaded mid-crawl. Then the crawl pauses, keeps unsaved pages, and asks
  // for one click (pop-ups need a click) to reopen the bridge and carry on.
  const openBridge = () => { window.__taraBridge = window.open(RECEIVER + '/bridge', 'aubridge', 'width=320,height=200'); };
  let reconnect = null;
  const waitForBridge = () => new Promise((resolve) => {
    status('The bridge window was closed or reloaded. Click Reconnect to continue (nothing is lost).');
    const btn = $('#__tc_go'); btn.disabled = false; btn.style.opacity = '1'; btn.textContent = 'Reconnect';
    reconnect = () => { openBridge(); btn.disabled = true; btn.style.opacity = '.5'; btn.textContent = 'Running…'; setTimeout(resolve, 1500); };
  });
  const sendPages = async (pages) => { // returns only once the receiver has the pages
    for (;;) {
      if (stop) return false;
      if (window.__taraBridge && !window.__taraBridge.closed) { const a = await send({ pages }); if (a?.ok) return true; }
      await waitForBridge();
    }
  };

  let p = null, failedUrls = [];
  const run = async (queue) => {
    let buf = [], idx = 0, sending = Promise.resolve();
    const flush = () => {
      if (!buf.length) return sending;
      const pages = buf; buf = [];
      sending = sending.then(async () => { if (await sendPages(pages)) p.saved += pages.length; });
      return sending;
    };
    const show = () => {
      $('#__tc_bar i').style.width = (100 * p.done / Math.max(1, p.total)).toFixed(1) + '%';
      if (!reconnect || $('#__tc_go').textContent !== 'Reconnect') status(`${p.done} / ${p.total} pages · ${p.saved} saved${failedUrls.length ? ` · ${failedUrls.length} failed` : ''}`);
    };
    const worker = async () => {
      while (!stop && idx < queue.length) {
        const [url, source] = queue[idx++];
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const r = await fetch(url);
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const html = await r.text();
            const pg = source === 'blog' ? extractBlog(html, url) : extractProduct(html, url);
            pg.source = source;
            if (pg.text.length < 200) p.short++; else buf.push(pg);
            break;
          } catch (e) {
            if (attempt === 2) failedUrls.push([url, source, e.message]);
            else await new Promise((r) => setTimeout(r, attempt ? 5000 : 2000));
          }
        }
        p.done++; show();
        if (buf.length >= 20) await flush();
        await new Promise((r) => setTimeout(r, 250)); // gentle: 4 workers
      }
    };
    show();
    await Promise.all([worker(), worker(), worker(), worker()]);
    await flush();
  };

  const finish = async () => {
    const failed = failedUrls.map(([u, , m]) => u.replace('https://www.au.bank.in', '') + ' ' + m);
    for (;;) { // the done message must reach the receiver too
      if (window.__taraBridge && !window.__taraBridge.closed) {
        const a = await send({ done: { ...p, stopped: stop, failed: failed.slice(0, 50), nFailed: failed.length, at: new Date().toISOString() } });
        if (a?.ok) break;
      }
      await waitForBridge();
    }
    $('#__tc_bar i').style.width = '100%';
    status(`Done: ${p.saved} pages saved, ${failed.length} failed, ${p.short} too short. Now run: npm run crawl:apply`);
    const btn = $('#__tc_go');
    if (failed.length) { // one more pass over the failures, then the receiver gets an updated summary
      btn.disabled = false; btn.style.opacity = '1'; btn.textContent = `Retry ${failed.length} failed`;
      btn.onclick = async () => {
        btn.disabled = true; btn.style.opacity = '.5'; btn.textContent = 'Running…';
        if (!window.__taraBridge || window.__taraBridge.closed) { openBridge(); await new Promise((r) => setTimeout(r, 1500)); }
        const again = failedUrls; failedUrls = []; p.total += again.length;
        await run(again.map(([u, src]) => [u, src]));
        await finish();
      };
    } else { btn.textContent = 'Done'; try { window.__taraBridge.close(); } catch {} }
  };

  $('#__tc_go').onclick = async () => {
    if (reconnect) { const r = reconnect; reconnect = null; return r(); }
    if (p) return;
    const mode = ui.querySelector('input[name="__tm"]:checked').value;
    $('#__tc_go').disabled = true; $('#__tc_go').style.opacity = '.5'; $('#__tc_go').textContent = 'Running…';
    openBridge(); // must open inside the click, or Chrome blocks the pop-up
    await new Promise((r) => setTimeout(r, 1500));
    if (!window.__taraBridge || window.__taraBridge.closed) return status('Could not open the bridge window. Allow pop-ups for au.bank.in and make sure `npm run crawl` is running.');
    const hello = await send({ start: { mode } });
    if (!hello?.ok) return status('Receiver did not answer. Is `npm run crawl` running in ~/aureka/v2?');

    if (mode === 'list') { // a prepared work list of [url, 'product'|'blog'] from data/crawl-list.json
      const got = await send({ get: 'crawl-list' });
      const queue = (got?.list || []).filter((x) => Array.isArray(x) && String(x[0]).startsWith('https://www.au.bank.in/'));
      if (!queue.length) return status('No work list found (data/crawl-list.json is missing or empty).');
      p = { mode, total: queue.length, done: 0, saved: 0, short: 0 };
      window.__taraCrawl = p;
      await run(queue);
      return finish();
    }
    status('Reading sitemaps…');
    const locs = async (u) => [...(await (await fetch(u)).text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
    const main = await locs('/sitemap.xml');
    const blogs = mode === 'full' ? await locs('/blog-sitemap.xml') : [];
    let products = main.filter((u) => KEEP.test(new URL(u).pathname.split('/')[1] || ''));
    if (mode === 'rates') products = products.filter((u) => RATES.test(new URL(u).pathname));
    const queue = [...new Map([...products.map((u) => [u, 'product']), ...blogs.map((u) => [u, 'blog'])]).entries()];
    p = { mode, total: queue.length, done: 0, saved: 0, short: 0 };
    window.__taraCrawl = p;
    await run(queue);
    await finish();
  };
})();
