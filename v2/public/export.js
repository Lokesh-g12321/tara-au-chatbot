// Tara downloads: answer → PDF / Word (.docx) / Excel (.xlsx); chart → PNG / Excel / CSV; table → Excel / CSV;
// calculator → PNG / Excel. Office files are real OOXML zips written here (no libraries); PDF uses the browser's
// "Save as PDF" print dialog so text stays selectable and charts stay sharp.
(() => {
  const enc = new TextEncoder();
  const xmlEsc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const htmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const slug = (t) => (clean(t).toLowerCase().replace(/[^a-z0-9ऀ-෿]+/gi, '-').replace(/^-|-$/g, '').slice(0, 50) || 'tara');
  const stamp = () => new Date().toLocaleString('en-IN');

  function save(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // ---------- zip (stored, no compression) ----------
  const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(files) { // files: [{ name, data: string | Uint8Array }]
    const parts = [], central = []; let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); // UTF-8 names
      h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
      parts.push(new Uint8Array(h.buffer), name, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const size = central.reduce((s, x) => s + x.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, size, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)]);
  }

  // ---------- Excel (.xlsx) ----------
  // "₹1,50,000", "7.25%", "6.5 % p.a." → numbers Excel can sum and chart; everything else stays text.
  const NUM = /^(₹|rs\.?|inr)?\s*-?[\d,]*\.?\d+\s*(%)?\s*(p\.?a\.?)?$/i;
  function cell(v) {
    const t = clean(v);
    if (t && NUM.test(t)) {
      const n = Number(t.replace(/[^\d.-]/g, ''));
      if (isFinite(n)) return /%/.test(t) ? { n: +(n / 100).toFixed(10), fmt: 2 } : /₹|rs|inr/i.test(t) ? { n, fmt: 3 } : { n, fmt: 0 };
    }
    return { s: t };
  }
  const colName = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  function xlsx(sheets) { // sheets: [{ name, rows: [[...]], header: true }]
    const used = new Set();
    sheets = sheets.filter((s) => s.rows.length).map((s, i) => {
      let n = clean(s.name).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28) || `Sheet${i + 1}`;
      while (used.has(n.toLowerCase())) n = n.slice(0, 25) + ' ' + (i + 1);
      used.add(n.toLowerCase()); return { ...s, name: n };
    });
    if (!sheets.length) sheets = [{ name: 'Tara', rows: [['No data']] }];
    const sheetXml = (s) => {
      const widths = [];
      const rows = s.rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
        const ref = colName(ci) + (ri + 1), c = ri === 0 && s.header !== false ? { s: clean(v) } : cell(v);
        widths[ci] = Math.max(widths[ci] || 8, Math.min(60, clean(v).length + 2));
        const style = ri === 0 && s.header !== false ? 1 : c.fmt || 0;
        return c.n !== undefined ? `<c r="${ref}" s="${style}"><v>${c.n}</v></c>` : `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xmlEsc(c.s)}</t></is></c>`;
      }).join('')}</row>`).join('');
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        (s.header !== false ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '') +
        `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData></worksheet>`;
    };
    const files = [
      { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
      { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
      { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
      // styles: 0 normal · 1 bold header · 2 percent 0.00% · 3 rupees #,##0
      { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;₹&quot;#,##0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFE8F7"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="10" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
      ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
    ];
    return new Blob([zip(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  // ---------- Word (.docx) ----------
  // blocks: { h }, { p: [runs] }, { li: [runs], n }, { table: rows }, { img: { data, w, h } }; runs: { t, b, link }
  function docx(blocks, title) {
    const media = [];
    const run = (r) => {
      const rp = `${r.b ? '<w:b/>' : ''}${r.link ? '<w:color w:val="5B2A86"/><w:u w:val="single"/>' : ''}`;
      return `<w:r>${rp ? `<w:rPr>${rp}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlEsc(r.t)}</w:t></w:r>`;
    };
    const para = (runs, style, extra = '') => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>${runs.map(run).join('')}</w:p>`;
    let body = '';
    for (const b of blocks) {
      if (b.h) body += para([{ t: b.h }], b.level === 1 ? 'Heading1' : 'Heading2');
      else if (b.p) body += para(b.p, '', '<w:spacing w:after="120"/>');
      else if (b.li) body += para([{ t: (b.n ? `${b.n}. ` : '• ') }, ...b.li], '', '<w:ind w:left="360" w:hanging="260"/><w:spacing w:after="60"/>');
      else if (b.table) {
        const cols = Math.max(...b.table.map((r) => r.length)), w = Math.floor(9000 / cols);
        body += `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((k) => `<w:${k} w:val="single" w:sz="4" w:color="D9D4E6"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${'<w:gridCol w:w="' + w + '"/>'.repeat(cols)}</w:tblGrid>` +
          b.table.map((r, ri) => `<w:tr>${Array.from({ length: cols }, (_, ci) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="EFE8F7"/>' : ''}</w:tcPr>${para([{ t: clean(r[ci]), b: ri === 0 }])}</w:tc>`).join('')}</w:tr>`).join('') + '</w:tbl>' + para([]);
      } else if (b.img) {
        const id = media.length + 1; media.push(b.img.data);
        const maxW = 6.2 * 914400, cx = Math.min(maxW, b.img.w * 9525), cy = Math.round(cx * (b.img.h / b.img.w));
        body += `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Chart ${id}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="chart${id}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
      }
    }
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Nirmala UI"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="120" w:after="160"/></w:pPr><w:rPr><w:b/><w:color w:val="5B2A86"/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="200" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style></w:styles>`;
    const files = [
      { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
      { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
      { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEsc(title)}</dc:title><dc:creator>Tara · AU Bank assistant</dc:creator></cp:coreProperties>` },
      { name: 'word/document.xml', data: doc },
      { name: 'word/styles.xml', data: styles },
      { name: 'word/_rels/document.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media.map((_, i) => `<Relationship Id="img${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.png"/>`).join('')}</Relationships>` },
      ...media.map((d, i) => ({ name: `word/media/image${i + 1}.png`, data: d })),
    ];
    return new Blob([zip(files)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  // ---------- images of visuals ----------
  // Copy computed styles inline and draw the element through an SVG foreignObject onto a canvas (2x for sharpness).
  async function pngOf(el) {
    const r = el.getBoundingClientRect(), W = Math.ceil(r.width), H = Math.ceil(r.height), scale = 2;
    const clone = el.cloneNode(true);
    const src = [el, ...el.querySelectorAll('*')], dst = [clone, ...clone.querySelectorAll('*')];
    src.forEach((s, i) => {
      const cs = getComputedStyle(s); let css = '';
      for (const p of cs) css += `${p}:${cs.getPropertyValue(p)};`;
      dst[i].setAttribute('style', css);
      if (s.tagName === 'INPUT') dst[i].setAttribute('value', s.value);
    });
    clone.querySelectorAll('.dl, .viz-toggle').forEach((x) => x.remove());
    const bg = getComputedStyle(document.body).getPropertyValue('--panel').trim() || '#ffffff';
    const xml = new XMLSerializer().serializeToString(clone);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="background:${bg};width:${W}px;height:${H}px">${xml}</div></foreignObject></svg>`;
    const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await img.decode();
    const c = document.createElement('canvas'); c.width = W * scale; c.height = (H + 24) * scale;
    const g = c.getContext('2d'); g.scale(scale, scale); g.fillStyle = bg; g.fillRect(0, 0, W, H + 24); g.drawImage(img, 0, 0);
    g.fillStyle = getComputedStyle(document.body).getPropertyValue('--muted').trim() || '#666';
    g.font = '11px ' + getComputedStyle(document.body).fontFamily;
    g.fillText(`Source: au.bank.in · Tara, AU Bank assistant · ${new Date().toLocaleDateString('en-IN')}`, 8, H + 16);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
    return { blob, data: new Uint8Array(await blob.arrayBuffer()), w: W, h: H + 24 };
  }

  // ---------- reading an answer ----------
  const rowsOf = (table) => [...table.rows].map((r) => [...r.cells].map((c) => clean(c.textContent)));
  const titleOf = (el) => clean(el.querySelector('.ct')?.textContent) || 'Data';
  const VISUAL = 'figure, .calc, .stats, .steps, .compare, .callout, .checklist';
  // Data tables inside one visual (chart table view, calculator schedule, stat tiles, checklist items).
  function sheetsOf(el) {
    const out = [];
    if (el.matches('.calc')) {
      out.push({ name: titleOf(el), rows: [['Item', 'Value'], ...[...el.querySelectorAll('.cf')].map((f) => [clean(f.querySelector('span').textContent), f.querySelector('input').value]),
        ...[...el.querySelectorAll('.tile')].map((t) => [clean(t.querySelector('.tl').textContent), clean(t.querySelector('.tv').textContent)])] });
      el.querySelectorAll('figure .viz-table table').forEach((t) => { const r = rowsOf(t); r[0][0] = 'Year'; out.push({ name: 'Year by year', rows: r }); });
    } else if (el.matches('figure')) {
      const t = el.querySelector('.viz-table table'); if (t) { const r = rowsOf(t); r[0][0] = r[0][0] || 'Item'; out.push({ name: titleOf(el), rows: r }); }
    } else if (el.matches('.stats')) out.push({ name: 'Key figures', rows: [['Figure', 'Value', 'Note'], ...[...el.querySelectorAll('.tile')].map((t) => [clean(t.querySelector('.tl')?.textContent), clean(t.querySelector('.tv')?.textContent), clean(t.querySelector('.tn')?.textContent)])] });
    else if (el.matches('.compare')) out.push({ name: 'Comparison', rows: [['Name', 'Tag', 'Highlights', 'Best for'], ...[...el.querySelectorAll('.pcard')].map((c) => [clean(c.querySelector('.pc-name')?.textContent), clean(c.querySelector('.pc-tag')?.textContent), [...c.querySelectorAll('li')].map((l) => clean(l.textContent)).join('; '), clean(c.querySelector('.pc-best')?.textContent).replace(/^Best for\s*/, '')])] });
    else if (el.matches('.steps')) out.push({ name: 'Steps', rows: [['Step', 'What to do', 'Details'], ...[...el.querySelectorAll('li')].map((l, i) => [i + 1, clean(l.querySelector('.st')?.textContent), clean(l.querySelector('.sx')?.textContent)])] });
    else if (el.matches('.checklist')) out.push({ name: titleOf(el) === 'Data' ? 'Checklist' : titleOf(el), rows: [['Item', 'Done'], ...[...el.querySelectorAll('li')].map((l) => [clean(l.querySelector('span')?.firstChild?.textContent || l.textContent), l.querySelector('input')?.checked ? 'Yes' : ''])] });
    return out;
  }
  const runsOf = (node) => {
    const runs = [];
    const walk = (n, b, link) => {
      if (n.nodeType === 3) { if (n.textContent) runs.push({ t: n.textContent.replace(/\s+/g, ' '), b, link }); return; }
      if (n.nodeType !== 1) return;
      if (n.tagName === 'BR') { runs.push({ t: ' ' }); return; }
      const bb = b || /^(STRONG|B)$/.test(n.tagName), ll = link || n.tagName === 'A';
      n.childNodes.forEach((c) => walk(c, bb, ll));
      if (n.tagName === 'A' && /^https?:/.test(n.getAttribute('href') || '') && n.textContent !== n.getAttribute('href')) runs.push({ t: ` (${n.getAttribute('href')})` });
    };
    walk(node, false, false);
    return runs;
  };
  function context(msgEl) {
    const prev = msgEl.previousElementSibling;
    return { q: prev && prev.classList.contains('user') ? clean(prev.textContent) : '', bubble: msgEl.querySelector('.bubble'),
      sources: [...msgEl.querySelectorAll('.sources a')].map((a) => ({ t: clean(a.textContent), url: a.href })) };
  }

  async function answerDocx(msgEl) {
    const { q, bubble, sources } = context(msgEl), blocks = [{ h: 'Tara · AU Small Finance Bank assistant', level: 1 }, { p: [{ t: stamp() }] }];
    if (q) blocks.push({ p: [{ t: 'Question: ', b: true }, { t: q }] });
    for (const el of bubble.children) {
      if (el.matches('p')) blocks.push({ p: runsOf(el) });
      else if (el.matches('h3, h4')) blocks.push({ h: clean(el.textContent) });
      else if (el.matches('ul, ol')) [...el.children].forEach((li, i) => blocks.push({ li: runsOf(li), n: el.matches('ol') ? i + 1 : 0 }));
      else if (el.matches('.tbl, table')) blocks.push({ table: rowsOf(el.matches('table') ? el : el.querySelector('table')) });
      else if (el.matches('.tbl-tools')) continue;
      else if (el.matches(VISUAL) || el.querySelector(VISUAL)) {
        const v = el.matches(VISUAL) ? el : el.querySelector(VISUAL);
        const title = v.querySelector('.ct')?.textContent; if (title && !v.matches('figure, .calc')) blocks.push({ h: clean(title) });
        try { blocks.push({ img: await pngOf(v) }); } catch { sheetsOf(v).forEach((s) => blocks.push({ table: s.rows })); }
      } else if (clean(el.textContent)) blocks.push({ p: runsOf(el) });
    }
    if (sources.length) { blocks.push({ h: 'Sources' }); sources.forEach((s) => blocks.push({ li: [{ t: s.t + ' ' }, { t: s.url, link: true }] })); }
    blocks.push({ p: [{ t: 'AI-generated answer. Please confirm rates and charges on au.bank.in.' }] });
    save(docx(blocks, q || 'Tara answer'), `tara-${slug(q)}.docx`);
  }

  function answerXlsx(msgEl) {
    const { q, bubble, sources } = context(msgEl), sheets = [];
    bubble.querySelectorAll('.tbl table').forEach((t, i) => sheets.push({ name: `Table ${i + 1}`, rows: rowsOf(t) }));
    bubble.querySelectorAll(VISUAL).forEach((v) => { if (!v.parentElement.closest('.calc')) sheets.push(...sheetsOf(v)); });
    const text = [...bubble.children].filter((el) => el.matches('p, h3, h4, ul, ol')).flatMap((el) => (el.matches('ul, ol') ? [...el.children].map((li) => '• ' + clean(li.textContent)) : [clean(el.textContent)]));
    sheets.push({ name: 'Answer', header: false, rows: [['Question', q], ['Date', stamp()], [], ...text.map((t) => [t]), [], ...sources.map((s) => ['Source', s.t, s.url])] });
    save(xlsx(sheets), `tara-${slug(q)}.xlsx`);
  }

  function answerPdf(msgEl) {
    const { q, bubble, sources } = context(msgEl), body = bubble.cloneNode(true);
    body.querySelectorAll('.dl, .viz-toggle, .tbl-tools').forEach((x) => x.remove());
    body.querySelectorAll('.calc input').forEach((i) => i.setAttribute('value', bubble.querySelector(`.calc input[data-k="${i.dataset.k}"]`)?.value ?? i.value));
    const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.appendChild(f);
    const d = f.contentDocument;
    d.open(); d.write(`<!DOCTYPE html><html data-theme="light"><head><meta charset="utf-8"><title>tara-${htmlEsc(slug(q))}</title><link rel="stylesheet" href="/styles.css">
      <style>body{background:#fff;padding:24px;height:auto}.pdf-head{display:flex;justify-content:space-between;border-bottom:2px solid var(--accent);padding-bottom:8px;margin-bottom:14px}
      .pdf-q{font-weight:700;font-size:16px;margin:0 0 12px}.bubble{border:0!important;box-shadow:none!important;padding:0!important}.viz,figure,table{break-inside:avoid}
      .pdf-src{font-size:12px;color:#555;margin-top:16px;border-top:1px solid #ddd;padding-top:8px}.pdf-src a{color:#555}</style></head>
      <body><div class="pdf-head"><b>Tara · AU Small Finance Bank assistant</b><span>${stamp()}</span></div>
      ${q ? `<p class="pdf-q">Q: ${htmlEsc(q)}</p>` : ''}<div class="bubble">${body.innerHTML}</div>
      ${sources.length ? `<div class="pdf-src"><b>Sources</b><ul>${sources.map((s) => `<li>${htmlEsc(s.t)}: <a href="${htmlEsc(s.url)}">${htmlEsc(s.url)}</a></li>`).join('')}</ul></div>` : ''}
      <p class="pdf-src">AI-generated answer. Please confirm rates and charges on au.bank.in.</p></body></html>`);
    d.close();
    let printed = false;
    const go = () => { if (printed) return; printed = true; f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 60000); };
    f.onload = go; setTimeout(go, 800);
  }

  // ---------- menus ----------
  const FORMATS = {
    answer: [['pdf', 'PDF document'], ['docx', 'Word (.docx)'], ['xlsx', 'Excel (.xlsx)']],
    chart: [['png', 'Image (PNG)'], ['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV']],
    calc: [['png', 'Image (PNG)'], ['xlsx', 'Excel (.xlsx)']],
    table: [['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV']],
  };
  const menu = (kind, label = (window.TaraIcon ? window.TaraIcon('download', { size: 14 }) : '') + ' Download') => `<div class="dl" data-kind="${kind}"><button type="button" class="dl-btn" aria-haspopup="true" title="Download">${label}</button>` +
    `<div class="dl-menu" role="menu" hidden>${FORMATS[kind].map(([f, l]) => `<button type="button" role="menuitem" data-fmt="${f}">${l}</button>`).join('')}</div></div>`;

  async function run(kind, fmt, host) {
    const csv = (rows, name) => save(new Blob(['﻿' + rows.map((r) => r.map((v) => { const t = clean(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), name + '.csv');
    if (kind === 'answer') {
      const msg = host.closest('.msg');
      if (fmt === 'pdf') answerPdf(msg); else if (fmt === 'docx') await answerDocx(msg); else answerXlsx(msg);
    } else if (kind === 'table') {
      const t = host.closest('.tbl-tools').previousElementSibling.querySelector('table'), rows = rowsOf(t);
      fmt === 'csv' ? csv(rows, 'tara-table') : save(xlsx([{ name: 'Table', rows }]), 'tara-table.xlsx');
    } else {
      const v = host.closest('.calc') || host.closest('figure'), name = 'tara-' + slug(titleOf(v));
      if (fmt === 'png') save((await pngOf(v)).blob, name + '.png');
      else if (fmt === 'csv') csv(sheetsOf(v)[0].rows, name);
      else save(xlsx(sheetsOf(v)), name + '.xlsx');
    }
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.dl-btn'), item = e.target.closest('.dl-menu [data-fmt]');
    document.querySelectorAll('.dl-menu').forEach((m) => { if (!btn || m !== btn.nextElementSibling) m.hidden = true; });
    if (btn) { btn.nextElementSibling.hidden = !btn.nextElementSibling.hidden; return; }
    if (!item) return;
    const dl = item.closest('.dl'); item.closest('.dl-menu').hidden = true;
    const b = dl.querySelector('.dl-btn'), label = b.innerHTML; b.textContent = '…'; b.disabled = true;
    try { await run(dl.dataset.kind, item.dataset.fmt, dl); } catch (err) { console.error('download failed', err); b.textContent = 'Failed'; setTimeout(() => (b.innerHTML = label), 2000); return; } finally { b.disabled = false; }
    b.innerHTML = label;
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.dl-menu').forEach((m) => (m.hidden = true)); });

  window.TaraExport = { menu, xlsx, docx, zip };
})();
