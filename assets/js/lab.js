/* =========================================================================
   Lab: per-problem visualizer, sample data and "try it yourself" sandbox.
   Runs real PostgreSQL in the browser (PGlite, loaded on first use).
   The core (SQL splitting, stage building) has no DOM access so it can be
   tested in Node.
   ========================================================================= */
(function (root) {
  "use strict";

  const PGLITE_URL = "https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.3/dist/index.js";

  /* ---------------------------------------------------------------------
     Sample data → CREATE TABLE / INSERT for each dialect
     --------------------------------------------------------------------- */
  const TYPES = {
    mysql:     { int: "INT", bigint: "BIGINT", num: "DECIMAL(12,2)", float: "DOUBLE", text: "VARCHAR(255)", date: "DATE", ts: "DATETIME" },
    postgres:  { int: "INT", bigint: "BIGINT", num: "NUMERIC(12,2)", float: "NUMERIC", text: "VARCHAR(255)", date: "DATE", ts: "TIMESTAMP" },
    sqlserver: { int: "INT", bigint: "BIGINT", num: "DECIMAL(12,2)", float: "FLOAT", text: "VARCHAR(255)", date: "DATE", ts: "DATETIME2(0)" },
  };
  const RESERVED = new Set("user date timestamp open order group rank key desc range rows row window values".split(" "));
  function qid(d, name) {
    if (!RESERVED.has(name.toLowerCase())) return d === "postgres" ? name.toLowerCase() : name;
    return d === "mysql" ? "`" + name + "`" : d === "sqlserver" ? "[" + name + "]" : '"' + name.toLowerCase() + '"';
  }
  function lit(v, t) {
    if (v === null || v === undefined) return "NULL";
    if (["int", "bigint", "num", "float"].includes(t)) return String(v);
    return "'" + String(v).replace(/'/g, "''") + "'";
  }
  function setupSQL(seed, d, pretty) {
    const out = [];
    seed.tables.forEach((t) => {
      const tn = d === "postgres" ? t.name.toLowerCase() : t.name;
      const cols = t.cols.map(([c, ty]) => `${qid(d, c)} ${TYPES[d][ty]}`);
      out.push(pretty ? `CREATE TABLE ${tn} (\n  ${cols.join(",\n  ")}\n);` : `CREATE TABLE ${tn} (${cols.join(", ")});`);
      if (t.rows.length) {
        const vals = t.rows.map((r) => "(" + r.map((v, i) => lit(v, t.cols[i][1])).join(", ") + ")");
        out.push(`INSERT INTO ${tn} (${t.cols.map(([c]) => qid(d, c)).join(", ")}) VALUES\n  ${vals.join(",\n  ")};`);
      }
      if (pretty) out.push("");
    });
    return out.join("\n");
  }

  /* ---------------------------------------------------------------------
     A small SQL scanner: knows strings, comments, $$ bodies and parentheses
     --------------------------------------------------------------------- */
  function scan(sql) {
    const toks = [];
    let i = 0, depth = 0;
    const n = sql.length;
    while (i < n) {
      const c = sql[i], c2 = sql.slice(i, i + 2);
      if (c2 === "--") { const j = sql.indexOf("\n", i); i = j < 0 ? n : j; continue; }
      if (c2 === "/*") { const j = sql.indexOf("*/", i + 2); i = j < 0 ? n : j + 2; continue; }
      if (c === "'" || c === '"' || c === "`") {
        let j = i + 1;
        while (j < n) { if (sql[j] === c) { if (sql[j + 1] === c) { j += 2; continue; } break; } j++; }
        toks.push({ t: "str", s: i, e: j + 1, d: depth }); i = j + 1; continue;
      }
      if (c === "$") {
        const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
        if (m) { const j = sql.indexOf(m[0], i + m[0].length); const e = j < 0 ? n : j + m[0].length; toks.push({ t: "str", s: i, e, d: depth }); i = e; continue; }
      }
      if (/[A-Za-z_]/.test(c)) {
        let j = i + 1; while (j < n && /[A-Za-z0-9_]/.test(sql[j])) j++;
        toks.push({ t: "w", v: sql.slice(i, j).toUpperCase(), s: i, e: j, d: depth }); i = j; continue;
      }
      if (c === "(") { toks.push({ t: "(", s: i, e: i + 1, d: depth }); depth++; i++; continue; }
      if (c === ")") { depth--; toks.push({ t: ")", s: i, e: i + 1, d: depth }); i++; continue; }
      if (c === "," || c === ";") { toks.push({ t: c, s: i, e: i + 1, d: depth }); i++; continue; }
      i++;
    }
    return toks;
  }
  const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");

  function splitStatements(sql) {
    const toks = scan(sql), out = [];
    let start = 0;
    toks.forEach((t) => { if (t.t === ";" && t.d === 0) { out.push(sql.slice(start, t.s)); start = t.e; } });
    out.push(sql.slice(start));
    return out.map((s) => s.trim()).filter((s) => stripComments(s).trim());
  }

  /* ---------------------------------------------------------------------
     Phones and documents turn ' " - -- and the space into curly quotes, other
     dashes and special spaces. PostgreSQL can't read those, so they become the
     plain characters again. Quotes and dashes that stand in straight quotes or in
     a comment are left alone.
     --------------------------------------------------------------------- */
  const ODD = /[\u2010-\u2015\u2018-\u201f\u2212\u00a0\u2000-\u200d\u202f\u205f\u2060\u3000\ufeff]/;
  const quotes = (s) => s.replace(/[\u2018-\u201b]/g, "'").replace(/[\u201c-\u201f]/g, '"');
  const dashes = (s) => s.replace(/[\u2014\u2015]/g, "--").replace(/[\u2010-\u2013\u2212]/g, "-");
  function tidy(sql) {
    if (!ODD.test(sql)) return sql;
    const s = sql.replace(/[\u200b-\u200d\u2060\ufeff]/g, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
    const out = s.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--.*|\/\*[^]*?\*\/|([\u2018-\u201b][^'\u2018-\u201b]*['\u2018-\u201b]|[\u201c-\u201f][^"\u201c-\u201f]*["\u201c-\u201f])|[\u2010-\u2015\u2018-\u201f\u2212]/g,
      (m, curly) => (curly ? quotes(m) : m.length === 1 ? dashes(quotes(m)) : m));
    // a string that starts with one kind of quote and ends with the other: then every quote counts
    const open = (q) => scan(q).some((t) => t.t === "str" && t.e > q.length), all = dashes(quotes(s));
    return open(out) && !open(all) ? all : out;
  }

  /* ---------------------------------------------------------------------
     Engine (PGlite) and value formatting
     --------------------------------------------------------------------- */
  let dbPromise = null, queue = Promise.resolve();
  function getDB() {
    if (!dbPromise) {
      dbPromise = import(/* webpackIgnore: true */ PGLITE_URL).then(async (m) => {
        const db = new m.PGlite();
        await db.waitReady;
        return db;
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }
  // run fn(db) exclusively, on a fresh copy of the sample data
  function withData(seed, fn) {
    const job = queue.then(async () => {
      const db = await getDB();
      // a clean session every run: an earlier query may have left a transaction open, a TEMP table that
      // hides a data table, SET values, prepared statements or cursors
      try { await db.exec("ROLLBACK"); } catch (e) { /* no transaction open */ }
      try { await db.exec("DISCARD ALL"); } catch (e) { /* keep going: the schema reset below still runs */ }
      await db.exec("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; SET search_path TO public;");
      if (seed) await db.exec(setupSQL(seed, "postgres"));
      return fn(db);
    });
    queue = job.catch(() => {});
    return job;
  }
  const pad = (n) => String(n).padStart(2, "0");
  function fmtVal(v, type) {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) {
      const d = `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
      if (type === 1082) return d;
      const t = `${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}`;
      return t === "00:00:00" && type !== 1114 ? d : `${d} ${t}`;
    }
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  }
  async function q(db, sql) {
    const r = await db.query(sql, [], { rowMode: "array" });
    return { cols: r.fields.map((f) => f.name), types: r.fields.map((f) => f.dataTypeID), rows: r.rows.map((row) => row.map((v, i) => fmtVal(v, r.fields[i].dataTypeID))) };
  }
  // run a script; return the last result that has columns
  async function runScript(db, sql) {
    const stmts = splitStatements(sql);
    let last = null;
    for (const s of stmts) {
      const r = await db.query(s, [], { rowMode: "array" });
      if (r.fields && r.fields.length) last = { cols: r.fields.map((f) => f.name), types: r.fields.map((f) => f.dataTypeID), rows: r.rows.map((row) => row.map((v, i) => fmtVal(v, r.fields[i].dataTypeID))) };
      else last = { cols: [], rows: [], affected: r.affectedRows };
    }
    return last;
  }
  function norm(v) {
    if (v === null) return "NULL";
    const s = String(v).trim();
    if (/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(s)) { const f = Math.round(parseFloat(s) * 100) / 100; return String(f); }
    return s.replace(/ 00:00:00$/, "");
  }
  function sameResult(a, b) {
    if (!a || !b) return false;
    if (a.cols.length !== b.cols.length || a.rows.length !== b.rows.length) return false;
    const key = (r) => r.rows.map((row) => row.map(norm).join("\u0001")).sort().join("\u0002");
    return key(a) === key(b);
  }

  /* ---------------------------------------------------------------------
     DOM helpers
     --------------------------------------------------------------------- */
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hl = (s) => (root.SQLM_highlight ? root.SQLM_highlight(s) : esc(s));
  const MAXROWS = 60;

  function tableHTML(res, opt = {}) {
    if (!res || !res.cols.length) return `<div class="lab-empty">${res && res.affected != null ? `${res.affected} row(s) affected` : "No columns returned."}</div>`;
    const hide = new Set(opt.hideCols || []);
    const cols = res.cols.map((c, i) => ({ c, i })).filter((x) => !hide.has(x.i));
    const rows = res.rows.slice(0, MAXROWS);
    const body = rows.map((r, ri) => {
      const cls = opt.rowClass ? opt.rowClass(r, ri) : "";
      return `<tr class="${cls}">${cols.map(({ i }) => {
        const v = r[i], cc = opt.cellClass ? opt.cellClass(r, ri, i) : "";
        return `<td class="${cc}">${v === null ? '<span class="null">NULL</span>' : esc(v)}</td>`;
      }).join("")}</tr>`;
    }).join("");
    const more = res.rows.length > MAXROWS ? `<div class="lab-more">… ${res.rows.length - MAXROWS} more rows</div>` : "";
    return `<div class="vt-wrap lab-tw"><table class="vt lab-t"><thead><tr>${cols.map(({ c, i }) =>
      `<th class="${opt.headClass ? opt.headClass(i) : ""}">${esc(opt.headName ? opt.headName(c, i) : c)}</th>`).join("")}</tr></thead><tbody>${body ||
      `<tr><td colspan="${cols.length}" class="lab-none">(no rows)</td></tr>`}</tbody></table></div>${more}`;
  }

  /* ---------------------------------------------------------------------
     UI helpers
     --------------------------------------------------------------------- */
  function loadingHTML(msg) {
    return `<div class="lab-loading"><span class="spin"></span>${esc(msg || "Starting PostgreSQL in your browser (first time takes a few seconds)…")}</div>`;
  }
  function errHTML(e) {
    const m = e && e.message ? e.message : String(e);
    const net = /import|fetch|Failed|network|dynamically/i.test(m);
    return `<div class="lab-err">${net ? "Couldn't load the in-browser PostgreSQL engine (needs internet access to cdn.jsdelivr.net). " : ""}${esc(m)}</div>`;
  }

  /* ---------------------------------------------------------------------
     UI: try-it sandbox
     --------------------------------------------------------------------- */
  function mountTry(el, p, refSQL, seed, opts) {
    const KEYT = "sqlm.try." + p.id;
    const schema = seed ? seed.tables.map((t) => `<code>${esc(t.name.toLowerCase())}</code>(${t.cols.map((c) => esc(c[0])).join(", ")})`).join(" · ") : "";
    const saved = localStorage.getItem(KEYT);
    el.innerHTML = `
      <div class="lab-note">Write a <b>PostgreSQL</b> query and run it on the sample data, right in your browser. ${schema ? "Tables: " + schema : ""}</div>
      <textarea class="lab-editor" spellcheck="false" placeholder="-- your query here, then Ctrl/⌘ + Enter">${esc(saved || "")}</textarea>
      <div class="lab-actions">
        <button class="btn primary" data-act="run">▶ Run</button>
        ${refSQL ? `<button class="btn" data-act="check">✓ Check answer</button>` : ""}
        <button class="btn ghost" data-act="clear">Clear</button>
        <span class="mini-label">Ctrl/⌘ + Enter runs</span>
      </div>
      <div class="lab-out"></div>`;
    const ta = el.querySelector("textarea"), out = el.querySelector(".lab-out");
    ta.addEventListener("input", () => localStorage.setItem(KEYT, ta.value));
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Tab") { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText("  ", s, ta.selectionEnd, "end"); }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); act("run"); }
    });
    const runIt = (sql) => withData(seed, async (db) => {
      const r = await runScript(db, sql);
      return seed && seed.check ? await q(db, seed.check) : r;
    });
    const act = async (a) => {
      if (a === "clear") { ta.value = ""; localStorage.removeItem(KEYT); out.innerHTML = ""; ta.focus(); return; }
      const text = tidy(ta.value), sql = text.trim();
      if (text !== ta.value) {     // show the query that runs, and keep the cursor where it was
        const at = tidy(ta.value.slice(0, ta.selectionStart)).length;
        ta.value = text; localStorage.setItem(KEYT, text);
        if (ta === document.activeElement) ta.setSelectionRange(at, at);
      }
      if (!sql) { out.innerHTML = `<div class="lab-note">Type a query first.</div>`; return; }
      out.innerHTML = loadingHTML("Running…");
      try {
        const mine = await runIt(sql);
        if (a === "run") { out.innerHTML = `<div class="lab-count">${mine.rows.length} row(s)</div>` + tableHTML(mine); return; }
        const ref = await runIt(refSQL);
        const ok = sameResult(mine, ref);
        out.innerHTML = ok
          ? `<div class="lab-verdict ok">✓ Correct: same rows as the reference solution (row order ignored).${opts && opts.onSolved ? ` <button class="btn small primary" data-act="solved">Mark solved</button>` : ""}</div>` + tableHTML(mine)
          : `<div class="lab-verdict bad">✗ Not the same yet: you returned ${mine.rows.length} row(s) × ${mine.cols.length} col(s); expected ${ref.rows.length} × ${ref.cols.length}.</div>
             <div class="lab-two"><div><div class="mini-label">Yours</div>${tableHTML(mine)}</div><div><div class="mini-label">Expected</div>${tableHTML(ref)}</div></div>`;
      } catch (e) { out.innerHTML = errHTML(e); }
    };
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "solved") { opts.onSolved(); b.disabled = true; b.textContent = "✓ Solved"; return; }
      act(b.dataset.act);
    });
  }

  /* ---------------------------------------------------------------------
     UI: sample data tables (no engine needed)
     --------------------------------------------------------------------- */
  function sampleHTML(seed) {
    return `<div class="lab-samples">${seed.tables.map((t) => `
      <div class="lab-sample"><div class="mini-label">${esc(t.name)} <span class="muted">(${t.rows.length} rows)</span></div>
      ${tableHTML({ cols: t.cols.map((c) => c[0]), rows: t.rows.map((r) => r.map((v) => (v === null ? null : String(v)))) })}</div>`).join("")}</div>`;
  }

  const api = { setupSQL, scan, tidy, splitStatements, withData, q, runScript, sameResult, norm,
    mountTry, sampleHTML, tableHTML, getDB, errHTML, _setDB: (p) => { dbPromise = p; } };
  root.SQLM_LAB = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
