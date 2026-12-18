// Tara speech rules: how an answer is read aloud.
// Step 1, tag(): every piece of the answer gets a tag saying WHAT it is.
// Step 2, read(): each tag has one rule for HOW it is spoken (or that it is not spoken).
// The voice only ever speaks the output of read(), so a phone number can never be read as an amount, etc.
//
//   TAG        WHAT IT IS                                   HOW IT IS READ
//   heading    "## Fees"                                     read, then a pause
//   item       list item                                     read, then a short pause
//   text       ordinary words                                as written
//   phone      1800 1200 1200, +91 141 7141000, 8383838399   digit by digit in groups: "1 8 0 0, 1 2 0 0, 1 2 0 0"
//   amount     ₹1,00,000 · Rs 499 + GST · ₹5 lakh · ₹2.5L    Indian money words: "rupees 1 lakh", "rupees 499 plus G S T"
//   percent    7.40% · 7.40% p.a.                            "7.4 percent", "7.4 percent per annum"
//   range      7.40%–7.90% · 6.5 to 7%                       "7.4 to 7.9 percent"
//   span       30–36 months · 1-5 years                      "30 to 36 months"
//   code       IFSC AUBL0002011 · SWIFT AUBLINBB             spelled one character at a time: "A U B L 0 0 0 2 0 1 1"
//   site       au.bank.in                                    "A U dot bank dot I N"
//   email      customercare@aubank.in                        "customercare at aubank dot in"
//   acronym    FD, EMI, KYC, UPI, AU ...                     letter by letter: "F D", "E M I"
//   abbr       p.a. · e.g. · i.e. · w.e.f. · T&C · & · ~ · / "per annum", "for example", "that is", "with effect from" ...
//   link       [Apply here](https://…)                       only the link text
//   note       a table / chart / calculator                  not read; one short line: "The details are in the table on screen."
//   skip       citation numbers [1], web addresses, follow-up suggestions, emojis, markdown symbols   not read at all
//
// Debug in the browser console:  TaraSpeech.preview('Call 1800 1200 1200 for ₹5,000 at 7.40% p.a.')
(function () {
  const WORDS = {
    en: { rupees: 'rupees', crore: 'crore', lakh: 'lakh', thousand: 'thousand', paise: 'paise', and: 'and', to: 'to', percent: 'percent',
      plus: 'plus', at: 'at', dot: 'dot', perAnnum: 'per annum', gst: 'plus G S T', table: 'The details are in the table on screen.',
      visual: 'The details are shown on screen.', abbr: { 'e.g.': 'for example', 'i.e.': 'that is', 'w.e.f.': 'with effect from', 'approx.': 'approximately', vs: 'versus', 'T&C': 'terms and conditions', '&': 'and', '~': 'about', '/': 'or', '+': 'plus' } },
    hi: { rupees: 'रुपये', crore: 'करोड़', lakh: 'लाख', thousand: 'हज़ार', paise: 'पैसे', and: 'और', to: 'से', percent: 'प्रतिशत',
      plus: 'प्लस', at: 'एट', dot: 'डॉट', perAnnum: 'सालाना', gst: 'प्लस जी एस टी', table: 'पूरी जानकारी स्क्रीन पर तालिका में है।',
      visual: 'पूरी जानकारी स्क्रीन पर है।', abbr: { 'e.g.': 'जैसे', 'i.e.': 'यानी', 'w.e.f.': 'से लागू', 'approx.': 'लगभग', vs: 'बनाम', 'T&C': 'नियम और शर्तें', '&': 'और', '~': 'लगभग', '/': 'या', '+': 'प्लस' } },
  };
  WORDS.mr = WORDS.hi; // same script and money words
  const SCRIPT_LANG = [[/[ऀ-ॿ]/, 'hi-IN'], [/[ঀ-৿]/, 'bn-IN'], [/[਀-੿]/, 'pa-IN'], [/[઀-૿]/, 'gu-IN'], [/[଀-୿]/, 'or-IN'],
    [/[஀-௿]/, 'ta-IN'], [/[ఀ-౿]/, 'te-IN'], [/[ಀ-೿]/, 'kn-IN'], [/[ഀ-ൿ]/, 'ml-IN'], [/[؀-ۿ]/, 'ur-IN']];
  const langOf = (t) => (SCRIPT_LANG.find(([re]) => re.test(t)) || [null, 'en-IN'])[1];

  // Inline rules, in priority order (an earlier rule wins when two start at the same place).
  const ACRONYMS = 'AU|FDs?|RDs?|EMIs?|KYC|UPI|NRIs?|ATMs?|GST|NEFT|RTGS|IMPS|OTPs?|CVV|MCLR|EBLR|RBI|TDS|ITR|IFSC|MICR|NACH|PPF|NPS|SIPs?|DICGC|PAN|NRE|NRO|FCNR|CIBIL|SMS|IVR|POS|ECS';
  const RULES = [
    ['link', /\[([^\]\n]+)\]\((?:[^)\s]+)\)/],
    ['skip', /\[\d{1,3}\]|https?:\/\/\S+|www\.\S+/],
    ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/],
    ['site', /\b(?:[\w-]+\.)+(?:in|com|org|co\.in)\b(?:\/\S*)?/],
    ['phone', /(?:\+91[\s-]?)?\b(?:1800|1860)[\s-]?\d{3,4}[\s-]?\d{3,4}\b|\+\d{1,3}[\s-]?\d{2,5}[\s-]?\d{3,8}(?:[\s-]?\d{3,4})?\b|\b0\d{2,4}[\s-]\d{6,8}\b|\b[6-9]\d{4}\s?\d{5}\b/],
    ['amount', /(?:₹|\bRs\.?|\bINR)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:lakhs?|crores?|cr|L|K|thousand)\b)?(?:\s?\+\s?GST)?/],
    ['range', /\d+(?:\.\d+)?\s?%?\s?(?:–|—|-|to)\s?\d+(?:\.\d+)?\s?%(?:\s?p\.\s?a\.)?/],
    ['percent', /\d+(?:\.\d+)?\s?%(?:\s?p\.\s?a\.)?/],
    ['span', /\b\d+\s?(?:–|—|-|to)\s?\d+\s?(?:months?|years?|yrs?|days?|weeks?)\b/],
    ['code', /\b(?:SWIFT|MICR)(?:\s+code)?(?:\s+is)?\s*:?\s*[A-Z0-9]{8,11}\b|\b[A-Z]{4}0[A-Z0-9]{6}\b/],
    ['acronym', new RegExp(`\\b(?:${ACRONYMS})\\b`)],
    ['abbr', /\bp\.\s?a\.|\be\.g\.|\bi\.e\.|\bw\.e\.f\.?|\bapprox\.|\bvs\.?(?=\s)|\bT&C\b|&|~(?=\s?\d)|(?<=[A-Za-z])\/(?=[A-Za-z])|\s\/\s|\s\+\s/],
  ];
  const ANY = new RegExp(RULES.map(([, re], i) => `(?<r${i}>${re.source})`).join('|'), 'g');

  function tagLine(line, block, out) {
    let last = 0;
    for (const m of line.matchAll(ANY)) {
      if (m.index > last) out.push({ block, tag: 'text', text: line.slice(last, m.index) });
      const i = Object.keys(m.groups).findIndex((k) => m.groups[k] !== undefined);
      out.push({ block, tag: RULES[i][0], text: m[0] });
      last = m.index + m[0].length;
    }
    if (last < line.length) out.push({ block, tag: 'text', text: line.slice(last) });
  }

  // Step 1: answer markdown -> tagged pieces. `block` numbers which pause-separated block a piece belongs to.
  function tag(md) {
    const out = []; let block = 0, saidTable = false, saidVisual = false;
    const parts = String(md || '').replace(/\r/g, '').split(/(```[^\n]*\n[\s\S]*?(?:```|$))/);
    for (const part of parts) {
      if (part.startsWith('```')) {
        const kind = (part.match(/^```(\w*)/) || [])[1] || '';
        if (/^(followups|visual)$/.test(kind) || !kind || saidVisual) out.push({ block: ++block, tag: 'skip', text: part });
        else { saidVisual = true; out.push({ block: ++block, tag: 'note', text: part, note: 'visual' }); }
        continue;
      }
      for (const raw of part.split('\n')) {
        if (!raw.trim()) continue;
        if (/^\s*\|.*\|\s*$/.test(raw)) { // table row
          if (!saidTable) { saidTable = true; out.push({ block: ++block, tag: 'note', text: raw, note: 'table' }); } else out.push({ block, tag: 'skip', text: raw });
          continue;
        }
        let line = raw, kind = 'text';
        if (/^\s*#{1,6}\s/.test(line)) { kind = 'heading'; line = line.replace(/^\s*#{1,6}\s+/, ''); }
        else if (/^\s*(?:[-*+•]|\d+[.)])\s+/.test(line)) { kind = 'item'; line = line.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, ''); }
        line = line.replace(/\*\*|__|`|^>\s?/g, '').replace(/(^|\s)[*_](\S)/g, '$1$2').replace(/(\S)[*_](?=\s|$|[.,;:!?])/g, '$1');
        block++;
        out.push({ block, tag: kind === 'text' ? 'para' : kind, text: '' });
        tagLine(line, block, out);
      }
    }
    return out.filter((p) => p.text || p.tag === 'heading' || p.tag === 'item' || p.tag === 'para');
  }

  // Indian number words: 150000 -> "1 lakh 50 thousand" (the voice reads the numerals in its own language).
  function indian(n, w) {
    const parts = []; const cr = Math.floor(n / 1e7); n %= 1e7; const lk = Math.floor(n / 1e5); n %= 1e5; const th = Math.floor(n / 1e3); n %= 1e3;
    if (cr) parts.push(`${cr} ${w.crore}`); if (lk) parts.push(`${lk} ${w.lakh}`); if (th) parts.push(`${th} ${w.thousand}`);
    if (n || !parts.length) parts.push(String(n));
    return parts.join(' ');
  }
  const num = (s) => String(parseFloat(s)); // 7.40 -> 7.4
  const spell = (s) => s.split('').join(' ');
  function phone(s, w) {
    const groups = [];
    for (const g of s.match(/\+|\d+/g) || []) {
      if (g === '+') { groups.push(w.plus); continue; }
      if (g.length <= 5) { groups.push(spell(g)); continue; }
      const sizes = { 6: [3, 3], 7: [3, 4], 8: [4, 4], 9: [3, 3, 3], 10: [5, 5], 11: [4, 3, 4], 12: [4, 4, 4] }[g.length] || [];
      let i = 0; for (const k of sizes) { groups.push(spell(g.slice(i, i + k))); i += k; }
      for (; i < g.length; i += 3) groups.push(spell(g.slice(i, i + 3)));
    }
    return groups.join(', ');
  }
  function amount(s, w, base) {
    const m = s.match(/(?:₹|Rs\.?|INR)\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(lakhs?|crores?|cr|L|K|thousand)\b)?(\s?\+\s?GST)?/);
    if (!m) return s;
    const [, n, unit, gst] = m, plain = n.replace(/,/g, '');
    let words;
    if (unit) words = `${num(plain)} ${/^cr/i.test(unit) ? w.crore : /^l/i.test(unit) ? w.lakh : w.thousand}`;
    else {
      const [i, d] = plain.split('.'); words = indian(parseInt(i, 10), w);
      if (d && +d) words += ` ${w.and} ${+(d + '0').slice(0, 2)} ${w.paise}`;
    }
    return (base === 'hi' || base === 'mr' ? `${words} ${w.rupees}` : `${w.rupees} ${words}`) + (gst ? ` ${w.gst}` : '');
  }

  // Step 2: one rule per tag -> the words the voice says.
  function say(p, w, base) {
    const t = p.text;
    switch (p.tag) {
      case 'skip': return '';
      case 'note': return ` ${w[p.note]} `;
      case 'link': return t.replace(/^\[([^\]]+)\].*$/, '$1');
      case 'phone': return ` ${phone(t, w)} `;
      case 'amount': return ` ${amount(t, w, base)} `;
      case 'percent': return ` ${num(t)} ${w.percent}${/p\.\s?a\./.test(t) ? ' ' + w.perAnnum : ''} `;
      case 'range': { const [a, b] = t.match(/\d+(?:\.\d+)?/g); return ` ${num(a)} ${w.to} ${num(b)} ${w.percent}${/p\.\s?a\./.test(t) ? ' ' + w.perAnnum : ''} `; }
      case 'span': { const [, a, b, unit] = t.match(/(\d+)\s?(?:–|—|-|to)\s?(\d+)\s?(\w+)/); return ` ${a} ${w.to} ${b} ${unit} `; }
      case 'code': { const m = t.match(/^(.*?)([A-Z0-9]{8,11})$/); return ` ${m[1]}${spell(m[2])} `; }
      case 'site': return ` ${t.replace(/\/.*$/, '').split('.').map((x) => (/^(au|in)$/i.test(x) ? spell(x.toUpperCase()) : x)).join(` ${w.dot} `)} `;
      case 'email': return ` ${t.replace('@', ` ${w.at} `).replace(/\./g, ` ${w.dot} `)} `;
      case 'acronym': { const plural = /[A-Z]s$/.test(t); return ` ${spell(plural ? t.slice(0, -1) : t)}${plural ? 's' : ''} `; }
      case 'abbr': { const k = t.replace(/\s/g, ''); const key = /^p\.a\.$/.test(k) ? null : /^w\.e\.f/.test(k) ? 'w.e.f.' : /^vs/.test(k) ? 'vs' : k; return ` ${key ? w.abbr[key] || t : w.perAnnum} `; }
      default: return t; // text, heading, item, para
    }
  }

  const clean = (s) => s.replace(/\p{Extended_Pictographic}|[\u{FE0F}\u{200D}→←↔•·|#*_`>]/gu, ' ').replace(/\s+([,.;:!?।)])/g, '$1').replace(/\(\s+/g, '(').replace(/\s+(['’]s\b)/g, '$1').replace(/\s{2,}/g, ' ').trim();

  // Tagged pieces -> utterances: each heading / item / paragraph is its own utterance (natural pause); long ones are split by sentence.
  function utterances(md, langHint) {
    const pieces = tag(md), plain = pieces.filter((p) => p.tag === 'text').map((p) => p.text).join(' ');
    const lang = langHint || langOf(plain), base = lang.slice(0, 2), w = WORDS[base] || WORDS.en;
    const blocks = new Map();
    for (const p of pieces) blocks.set(p.block, (blocks.get(p.block) || '') + say(p, w, base));
    const out = [];
    for (const b of blocks.values()) {
      const s = clean(b); if (!s) continue;
      if (s.length <= 220) { out.push(s); continue; }
      let cur = '';
      for (const sent of s.match(/[^.!?।]+[.!?।]*\s*/g) || [s]) { if (cur && (cur + sent).length > 220) { out.push(cur.trim()); cur = ''; } cur += sent; }
      if (cur.trim()) out.push(cur.trim());
    }
    return { lang, parts: out };
  }

  window.TaraSpeech = {
    tag, utterances, langOf,
    // console helper: shows each piece with its tag and what will be spoken
    preview(md, lang) { const base = (lang || langOf(md)).slice(0, 2), w = WORDS[base] || WORDS.en; return tag(md).filter((p) => p.text).map((p) => `[${p.tag}] ${JSON.stringify(p.text)} -> ${JSON.stringify(clean(say(p, w, base)))}`).join('\n'); },
  };
})();
