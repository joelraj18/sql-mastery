// Builds downloads/SQL-Mastery-practice-workbook.pdf: every problem with its tables, the expected output
// (the reference solution run on the sample data), two ruled boxes to write in, and an answer key.
// Run from anywhere:  npm i @electric-sql/pglite playwright && node tools/make-workbook.mjs
import { PGlite } from '@electric-sql/pglite';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = new PGlite(); await db.waitReady;
globalThis.window = globalThis;
const R = ROOT + '/assets/js/';
require(R+'data.js'); require(R+'solutions.js'); require(R+'seeds.js');
const LAB = require(R+'lab.js'); LAB._setDB(Promise.resolve(db));
const fs = require('fs');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tbl = (name, cols, rows, cap) => `<figure class="t"><figcaption>${esc(name)}</figcaption><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map((r) => `<tr>${r.map((v) => `<td>${v === null ? '<i>NULL</i>' : esc(v)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${cols.length || 1}"><i>(no rows)</i></td></tr>`}</tbody></table>${cap ? `<div class="cap">${cap}</div>` : ''}</figure>`;
const TY = { int: 'int', bigint: 'bigint', num: 'decimal', float: 'float', text: 'varchar', date: 'date', ts: 'datetime' };
const LINES = '<div class="ln"></div>'.repeat(34);
let pages = '', idx = '', key = '', n = 0;
for (const w of window.WEEKS) {
  idx += `<h3>Week ${w.n} · ${esc(w.title)}</h3><ol start="${n + 1}">`;
  for (const [i, p] of w.problems.entries()) {
    n++;
    const seed = window.SEEDS[p.id], sol = window.SOLUTIONS[p.id] || {};
    let exp = '';
    if (seed && sol.postgres && sol.postgres[0]) {
      try {
        const r = await LAB.withData(seed, async (d) => { const x = await LAB.runScript(d, sol.postgres[0].sql); return seed.check ? LAB.q(d, seed.check) : x; });
        if (r && r.cols && r.cols.length) exp = tbl(seed.check ? 'Expected table after your statement(s)' : 'Expected output', r.cols, r.rows, seed.check ? '' : 'Row order doesn\'t matter unless the task asks for one.');
      } catch (e) { console.error('expected failed', p.id, e.message); }
    }
    const tables = seed ? seed.tables.map((t) => tbl(`${t.name}`, t.cols.map(([c, ty]) => `${c} (${TY[ty] || ty})`), t.rows)).join('') : '';
    const plat = p.platform === 'LeetCode' ? `LeetCode ${p.num}` : p.platform === 'DataLemur' ? 'DataLemur' : p.platform;
    pages += `<section class="page" id="q${n}">
      <header><div class="meta">Week ${w.n} · Q${i + 1} &nbsp;|&nbsp; ${esc(plat)} &nbsp;|&nbsp; <b class="d-${esc(p.diff)}">${esc(p.diff)}</b>${w.n === 10 ? ' &nbsp;|&nbsp; ⏱ Timed: 15 minutes' : ''}</div>
      <h2><span class="num">${n}.</span> ${esc(p.title)}</h2>
      <div class="tags">${(p.tags || []).map((t) => `<span>${esc(t)}</span>`).join('')} <span class="dl">Write it in: ${esc(p.dialect || 'any SQL')}</span></div></header>
      <p class="task">${esc(p.task)}</p>
      ${tables ? `<div class="grid">${tables}</div>` : '<p class="muted">No sample tables for this exercise: write the statement(s) from the task.</p>'}
      ${exp ? `<div class="grid exp">${exp}</div>` : ''}
      <div class="boxes"><div class="box"><div class="lbl">Attempt 1 &nbsp;<span>Date: ________ &nbsp; Time: ______</span></div>${LINES}</div><div class="box"><div class="lbl">Attempt 2 &nbsp;<span>Date: ________ &nbsp; Time: ______</span></div>${LINES}</div></div>
    </section>`;
    idx += `<li>${esc(p.title)} <span class="muted">· ${esc(plat)} · ${esc(p.diff)}</span></li>`;
    const main = (p.sql || (sol.postgres && sol.postgres[0] && sol.postgres[0].sql) || '').trim();
    key += `<div class="ans"><h4>${n}. ${esc(p.title)} <span class="muted">(${esc(p.dialect || 'SQL')})</span></h4><pre>${esc(main)}</pre>${p.idea ? `<p class="idea"><b>Idea:</b> ${esc(p.idea)}</p>` : ''}</div>`;
  }
  idx += '</ol>';
}
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>SQL Mastery · Offline practice workbook</title><style>
@page { size: A4; margin: 12mm 12mm 14mm; }
* { box-sizing: border-box; }
body { font: 10pt/1.4 "DejaVu Sans", Arial, sans-serif; color: #111; margin: 0; }
.cover { height: 270mm; display: flex; flex-direction: column; justify-content: center; text-align: center; }
.cover h1 { font-size: 30pt; margin: 0 0 6mm; } .cover p { font-size: 12pt; color: #333; margin: 2mm 0; }
.howto { text-align: left; max-width: 140mm; margin: 12mm auto 0; font-size: 10pt; border: 1px solid #bbb; border-radius: 3mm; padding: 5mm 7mm; }
.index { break-before: page; columns: 2; column-gap: 8mm; font-size: 8.6pt; }
.index h2 { column-span: all; } .index h3 { font-size: 9.5pt; margin: 3mm 0 1mm; break-after: avoid; } .index ol { margin: 0; padding-left: 7mm; } .index li { margin: 0.4mm 0; }
.page { break-before: page; height: 270mm; display: flex; flex-direction: column; }
.page.long { height: auto; }
header .meta { font-size: 8.5pt; color: #555; }
h2 { font-size: 15pt; margin: 1mm 0 1.5mm; } .num { color: #2563eb; }
.tags span { display: inline-block; font-size: 7.5pt; border: 1px solid #ccc; border-radius: 2mm; padding: 0 1.6mm; margin: 0 1mm 1mm 0; color: #444; }
.tags .dl { border-color: #2563eb; color: #1d4ed8; }
.d-Easy { color: #15803d; } .d-Medium { color: #b45309; } .d-Hard { color: #b91c1c; }
.task { font-size: 11pt; margin: 2mm 0 3mm; padding: 2.5mm 3.5mm; background: #f3f4f6; border-left: 3px solid #2563eb; }
.grid { display: flex; flex-wrap: wrap; gap: 3mm 5mm; align-items: flex-start; }
.grid.exp { margin-top: 3mm; }
figure.t { margin: 0; font-size: 7.6pt; max-width: 100%; }
figure.t figcaption { font-weight: bold; font-size: 8.5pt; margin-bottom: 0.6mm; }
.exp figure.t figcaption { color: #15803d; }
table { border-collapse: collapse; } th, td { border: 1px solid #bbb; padding: 0.3mm 1.6mm; text-align: left; vertical-align: top; word-break: break-word; } th { background: #e5e7eb; font-weight: 600; }
.cap { color: #666; font-size: 7pt; margin-top: 0.5mm; } .muted { color: #666; } i { color: #888; }
.boxes { flex: 1; display: flex; flex-direction: column; gap: 4mm; margin-top: 4mm; min-height: 135mm; }
.page.long .boxes { break-before: page; height: 265mm; flex: none; }
.box { flex: 1; min-height: 0; overflow: hidden; border: 1.2px solid #555; border-radius: 2mm; padding: 1.5mm 3mm; }
.ln { height: 8mm; border-bottom: 0.3mm solid #c9d0da; }
.lbl { font-weight: bold; font-size: 9pt; background: #fff; display: inline-block; padding-right: 2mm; } .lbl span { font-weight: normal; color: #666; font-size: 8pt; }
.key { break-before: page; } .key h2 { font-size: 16pt; }
.ans { break-inside: avoid; margin: 0 0 4mm; } .ans h4 { margin: 0 0 1mm; font-size: 10pt; }
pre { font: 8pt/1.35 "DejaVu Sans Mono", monospace; background: #f6f8fa; border: 1px solid #ddd; border-radius: 1.5mm; padding: 2mm 3mm; margin: 0; white-space: pre-wrap; }
.idea { margin: 1mm 0 0; font-size: 8.5pt; color: #333; }
</style></head><body>
<section class="cover"><h1>SQL Mastery</h1><p><b>Offline practice workbook</b></p><p>${n} problems · 10 weeks · start to end</p>
<div class="howto"><b>How to use it</b><ul><li>One problem per page: the task, the tables with their sample rows, and the expected output on that data.</li><li>Write your query in <b>Attempt 1</b>. Trace it by hand on the sample rows and compare with the expected output.</li><li>Come back a few days later and solve it again from memory in <b>Attempt 2</b>.</li><li>Week 10 problems are timed: 15 minutes each.</li><li>Model solutions are in the <b>Answer key</b> at the back. Try first!</li></ul></div></section>
<section class="index"><h2>Contents</h2>${idx}</section>
${pages}
<section class="key"><h2>Answer key</h2><p class="muted">One model solution per problem, in the dialect shown (the website has the alternatives and the other dialects).</p>${key}</section>
</body></html>`;
// render to PDF: long pages move their writing boxes to a page of their own
const { chromium } = require('playwright');
const b = await chromium.launch(), pg = await b.newPage({ viewport: { width: 703, height: 1000 } });
await pg.setContent(html, { waitUntil: 'load' }); await pg.emulateMedia({ media: 'print' });
await pg.evaluate(() => document.querySelectorAll('.page').forEach((s) => { if (s.scrollHeight > s.clientHeight + 2) s.classList.add('long'); }));
const out = ROOT + '/downloads/SQL-Mastery-practice-workbook.pdf';
fs.mkdirSync(path.dirname(out), { recursive: true });
await pg.pdf({ path: out, format: 'A4', printBackground: true, displayHeaderFooter: true, headerTemplate: '<div></div>',
  footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#888">SQL Mastery · offline practice · page <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
  margin: { top: '12mm', bottom: '14mm', left: '12mm', right: '12mm' } });
await b.close();
console.log('problems', n, '->', out);
