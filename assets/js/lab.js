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

  // WITH [RECURSIVE] a AS (...), b AS (...) main
  function parseWith(stmt) {
    const toks = scan(stmt);
    if (!toks.length || toks[0].v !== "WITH") return null;
    let k = 1, recursive = false;
    if (toks[k] && toks[k].v === "RECURSIVE") { recursive = true; k++; }
    const ctes = [];
    while (k < toks.length) {
      const nameTok = toks[k]; if (!nameTok || nameTok.t !== "w") return null;
      k++;
      let colsTxt = "";
      if (toks[k] && toks[k].t === "(") { // column list
        const s = toks[k].s; const d = toks[k].d;
        while (k < toks.length && !(toks[k].t === ")" && toks[k].d === d)) k++;
        colsTxt = stmt.slice(s, toks[k].e); k++;
      }
      if (!toks[k] || toks[k].v !== "AS") return null;
      k++;
      if (toks[k] && toks[k].v === "NOT") k++;
      if (toks[k] && toks[k].v === "MATERIALIZED") k++;
      if (!toks[k] || toks[k].t !== "(") return null;
      const open = toks[k], d = open.d;
      while (k < toks.length && !(toks[k].t === ")" && toks[k].d === d)) k++;
      const close = toks[k]; if (!close) return null;
      ctes.push({ name: stmt.slice(nameTok.s, nameTok.e), cols: colsTxt, body: stmt.slice(open.e, close.s).replace(/^\s*\n|\s+$/g, ""), end: close.e });
      k++;
      if (toks[k] && toks[k].t === "," && toks[k].d === 0) { k++; continue; }
      break;
    }
    const last = ctes[ctes.length - 1];
    return { recursive, ctes, main: stmt.slice(last.end).trim(), mainStart: last.end };
  }
  function withPrefix(parsed, upto) {
    const list = parsed.ctes.slice(0, upto).map((c) => `${c.name}${c.cols ? " " + c.cols : ""} AS (\n${c.body}\n)`);
    return list.length ? `WITH ${parsed.recursive ? "RECURSIVE " : ""}${list.join(",\n")}\n` : "";
  }

  // top-level clauses of one SELECT (null for UNION etc.)
  const CLAUSES = ["SELECT", "FROM", "WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT", "OFFSET", "FETCH"];
  function clauses(sel) {
    const toks = scan(sel).filter((t) => t.d === 0 && t.t === "w");
    if (!toks.length || toks[0].v !== "SELECT") return null;
    if (toks.some((t) => ["UNION", "INTERSECT", "EXCEPT"].includes(t.v))) return null;
    const marks = [];
    toks.forEach((t, i) => {
      if (!CLAUSES.includes(t.v)) return;
      if ((t.v === "GROUP" || t.v === "ORDER") && !(toks[i + 1] && toks[i + 1].v === "BY")) return;
      if (marks.some((m) => m.k === t.v)) return;
      marks.push({ k: t.v, s: t.s, bodyStart: (t.v === "GROUP" || t.v === "ORDER") ? toks[i + 1].e : t.e });
    });
    const res = {};
    marks.forEach((m, i) => { res[m.k] = sel.slice(m.bodyStart, i + 1 < marks.length ? marks[i + 1].s : sel.length).trim().replace(/;\s*$/, ""); });
    return res;
  }
  function splitTop(s) {
    const toks = scan(s), parts = []; let start = 0;
    toks.forEach((t) => { if (t.t === "," && t.d === 0) { parts.push(s.slice(start, t.s)); start = t.e; } });
    parts.push(s.slice(start));
    return parts.map((p) => stripComments(p).trim()).filter(Boolean);
  }
  function selectItems(list) {
    return splitTop(list.replace(/^\s*DISTINCT\s+/i, "")).map((item) => {
      const m = /^([\s\S]*?)\s+(?:AS\s+)?("?[A-Za-z_][A-Za-z0-9_]*"?)$/i.exec(item);
      if (m && !/^(END|DESC|ASC)$/i.test(m[2]) && !/[.(]$/.test(m[1]) ) return { expr: m[1].trim(), alias: m[2].replace(/"/g, "").toLowerCase() };
      return { expr: item, alias: null };
    });
  }
  // GROUP BY items as expressions: [as written, with positions/aliases resolved]
  function groupExprs(cl) {
    const items = selectItems(cl.SELECT);
    const raw = splitTop(cl.GROUP);
    const resolved = raw.map((g) => {
      if (/^\d+$/.test(g)) return items[+g - 1] ? items[+g - 1].expr : g;
      const hit = items.find((it) => it.alias && it.alias === g.replace(/"/g, "").toLowerCase());
      return hit ? hit.expr : g;
    });
    const variants = [raw.some((g) => /^\d+$/.test(g)) ? null : raw, resolved].filter(Boolean);
    return variants.filter((v, i) => variants.findIndex((w) => w.join() === v.join()) === i);
  }

  /* ---------------------------------------------------------------------
     Build the list of visual stages for a query
     stage = {kind, title, sql (shown), run (executed), explain}
     --------------------------------------------------------------------- */
  function tablesUsed(sql, seed) {
    const words = new Set(scan(sql).filter((t) => t.t === "w").map((t) => t.v));
    return seed.tables.filter((t) => words.has(t.name.toUpperCase()));
  }
  function buildStages(sql, seed) {
    const stages = [];
    tablesUsed(sql, seed).forEach((t) => stages.push({
      kind: "input", title: t.name, chip: t.name,
      sql: `SELECT * FROM ${t.name.toLowerCase()};`, run: `SELECT * FROM ${t.name.toLowerCase()}`,
      explain: `Input table <code>${t.name}</code> from the sample data.`,
    }));
    const stmt = splitStatements(sql)[0];
    const parsed = parseWith(stmt);
    let main = stmt, prefix = "";
    if (parsed) {
      parsed.ctes.forEach((c, i) => {
        const isRec = parsed.recursive && new RegExp("\\b" + c.name + "\\b", "i").test(c.body);
        stages.push({
          kind: "cte", title: `WITH ${c.name}`, chip: c.name,
          sql: `${c.name} AS (\n${c.body}\n)`,
          run: withPrefix(parsed, i + 1) + `SELECT * FROM ${c.name}`,
          explain: isRec
            ? `Recursive CTE <code>${c.name}</code>: the anchor rows, plus every row the recursive part adds, level by level, until it adds none.`
            : `CTE <code>${c.name}</code>: a named intermediate result. Later steps read it like a table.`,
        });
      });
      main = parsed.main; prefix = withPrefix(parsed, parsed.ctes.length);
    }
    const cl = clauses(main);
    if (cl && cl.FROM) {
      const from = cl.FROM, where = cl.WHERE, hasJoin = /\bJOIN\b|,|\(/i.test(stripComments(from));
      if (hasJoin && (where || cl.GROUP)) stages.push({
        kind: "from", title: "FROM + JOIN", chip: "FROM / JOIN",
        sql: `FROM ${from}`, run: `${prefix}SELECT * FROM ${from}`,
        explain: "FROM and JOIN run first and build the working rows. Nothing has been filtered or grouped yet.",
      });
      if (where) stages.push({
        kind: "where", title: "WHERE", chip: "WHERE",
        sql: `WHERE ${where}`, run: `${prefix}SELECT ((${where}) IS TRUE) AS "__keep", * FROM ${from}`,
        explain: "WHERE tests every row. Rows where the condition is not TRUE (FALSE or NULL) are dropped.",
      });
      if (cl.GROUP) {
        const w = where ? ` WHERE ${where}` : "";
        const runs = groupExprs(cl).map((gx) => ({
          gx,
          rows: `${prefix}SELECT ${gx.map((g, i) => `${g} AS "__g${i}"`).join(", ")}, * FROM ${from}${w} ORDER BY ${gx.map((_, i) => i + 1).join(", ")}`,
          having: cl.HAVING ? `${prefix}SELECT ${gx.map((g, i) => `${g} AS "__g${i}"`).join(", ")}, ((${cl.HAVING}) IS TRUE) AS "__pass" FROM ${from}${w} GROUP BY ${cl.GROUP}` : null,
        }));
        const gx = runs[runs.length - 1].gx;
        stages.push({
          kind: "group", title: cl.HAVING ? "GROUP BY + HAVING" : "GROUP BY", chip: cl.HAVING ? "GROUP / HAVING" : "GROUP BY",
          sql: `GROUP BY ${cl.GROUP}${cl.HAVING ? `\nHAVING ${cl.HAVING}` : ""}`,
          runs, gcount: gx.length,
          explain: `Rows with the same <code>${esc(gx.join(", "))}</code> form one group (one colour band). Each group becomes ONE output row` +
            (cl.HAVING ? "; HAVING then drops whole groups (struck out)." : "."),
        });
      }
    }
    stages.push({
      kind: "result", title: "Result", chip: "Result",
      sql: parsed ? main : stmt, run: stmt,
      explain: cl && cl.ORDER ? "SELECT computes the output columns, then ORDER BY sorts them." : "The final output. (No ORDER BY, so row order isn't guaranteed.)",
    });
    return stages;
  }

  // write problems (UPDATE / DELETE / CREATE FUNCTION …) and scripts
  function buildScriptStages(sql, seed) {
    const stages = [];
    if (seed) tablesUsed(sql + " " + (seed.check || ""), seed).forEach((t) => stages.push({
      kind: "input", title: t.name + " (before)", chip: t.name,
      sql: `SELECT * FROM ${t.name.toLowerCase()};`, run: `SELECT * FROM ${t.name.toLowerCase()}`, explain: "The table before your statement runs.",
    }));
    const stmts = splitStatements(sql);
    if (seed) {
      stages.push({
        kind: "after", title: "After", chip: "After", sql: sql + (seed.check ? `\n\n-- then:\n${seed.check};` : ""),
        script: stmts, run: seed.check, explain: "The statement ran. Changed cells are highlighted, deleted rows are struck out.",
      });
      return stages;
    }
    // self-contained script (custom exercises): one stage per statement that shows rows
    const done = [];
    stmts.forEach((s) => {
      done.push(s);
      const lead = scan(s).filter((t) => t.t === "w").slice(0, 2).map((t) => t.v).join(" ");
      if (/^(SELECT|CALL|WITH)/.test(lead)) {
        stages.push({ kind: "script", title: lead.startsWith("SELECT") ? "SELECT" : lead.split(" ")[0], chip: lead.split(" ")[0], sql: s + ";", script: done.slice(0, -1), run: s, explain: "" });
      }
    });
    // statements written as comments with "should fail"
    (sql.match(/^--\s*(.+?;)\s*--\s*should fail.*$/gim) || []).forEach((line) => {
      const s = /^--\s*(.+?);\s*--/.exec(line)[1];
      stages.push({ kind: "fail", title: "Should fail", chip: "✕ bad input", sql: s + ";", script: stmts, run: s, explain: "This statement breaks a rule, so the database rejects it with your error message:" });
    });
    return stages;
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

  // compute what a stage shows: {html, count}
  async function renderStage(db, st, seed) {
    if (st.kind === "where") {
      const r = await q(db, st.run);
      const keep = r.rows.filter((x) => x[0] === "true" || x[0] === true).length;
      return {
        note: `WHERE keeps <b>${keep}</b> of ${r.rows.length} rows.`,
        html: tableHTML(r, { hideCols: [0], rowClass: (row) => (row[0] === "true" || row[0] === true ? "" : "dropped") }),
      };
    }
    if (st.kind === "group") {
      let r = null, run = null, lastErr = null;
      for (const cand of st.runs) {
        try { r = await q(db, cand.rows); run = cand; break; } catch (e) { lastErr = e; }
      }
      if (!r) throw lastErr;
      const k = st.gcount;
      const keyOf = (row) => row.slice(0, k).map(norm).join("\u0001");
      let pass = null;
      if (run.having) {
        const h = await q(db, run.having);
        pass = new Map(h.rows.map((row) => [row.slice(0, k).map(norm).join("\u0001"), row[k] === "true" || row[k] === true]));
      }
      const bands = new Map();
      r.rows.forEach((row) => { const key = keyOf(row); if (!bands.has(key)) bands.set(key, bands.size); });
      const nPass = pass ? [...bands.keys()].filter((key) => pass.get(key)).length : bands.size;
      return {
        note: `<b>${bands.size}</b> group${bands.size === 1 ? "" : "s"}` + (pass ? `, <b>${nPass}</b> pass HAVING` : "") + ` → ${nPass} output row${nPass === 1 ? "" : "s"}.`,
        html: tableHTML(r, {
          rowClass: (row) => `band${bands.get(keyOf(row)) % 6}` + (pass && !pass.get(keyOf(row)) ? " dropped" : ""),
          headClass: (i) => (i < k ? "gkey" : ""),
          headName: (c, i) => (i < k ? "group: " + run.gx[i] : c),
        }),
      };
    }
    if (st.kind === "after") {
      const before = {};
      for (const t of seed.tables) before[t.name.toLowerCase()] = await q(db, `SELECT * FROM ${t.name.toLowerCase()}`);
      for (const s of st.script) await db.query(s);
      const r = await q(db, st.run);
      // compare with the "before" table of the same shape, row by first column
      // the "before" table that has all the checked columns, projected to them
      let base = null;
      for (const b of Object.values(before)) {
        const idx = r.cols.map((c) => b.cols.indexOf(c));
        if (idx.every((x) => x >= 0)) { base = { cols: r.cols, rows: b.rows.map((row) => idx.map((x) => row[x])) }; break; }
      }
      if (!base) return { note: "Result after running the statement.", html: tableHTML(r) };
      const now = new Map(r.rows.map((row) => [row[0], row]));
      const old = new Map(base.rows.map((row) => [row[0], row]));
      const merged = { cols: r.cols, rows: [] };
      const gone = new Set();
      base.rows.forEach((row) => { if (now.has(row[0])) merged.rows.push(now.get(row[0])); else { merged.rows.push(row); gone.add(row); } });
      r.rows.forEach((row) => { if (!old.has(row[0])) merged.rows.push(row); });
      const changed = merged.rows.reduce((n, row) => n + (old.has(row[0]) && !gone.has(row) && row.some((v, i) => v !== old.get(row[0])[i]) ? 1 : 0), 0);
      return {
        note: `${gone.size ? `<b>${gone.size}</b> row(s) deleted. ` : ""}${changed ? `<b>${changed}</b> row(s) changed. ` : ""}${r.rows.length} row(s) now.`,
        html: tableHTML(merged, {
          rowClass: (row) => (gone.has(row) ? "dropped" : ""),
          cellClass: (row, ri, i) => (!gone.has(row) && old.has(row[0]) && old.get(row[0])[i] !== row[i] ? "changed" : (!old.has(row[0]) ? "added" : "")),
        }),
      };
    }
    if (st.kind === "script" || st.kind === "fail") {
      for (const s of st.script) await db.query(s);
      if (st.kind === "fail") {
        try { await db.query(st.run); return { note: "Unexpectedly succeeded.", html: "" }; }
        catch (e) { return { note: "Rejected ✓", html: `<div class="lab-err">ERROR: ${esc(e.message)}</div>` }; }
      }
      const r = await q(db, st.run);
      return { note: `${r.rows.length} row(s).`, html: tableHTML(r) };
    }
    const r = await q(db, st.run);
    return { note: `${r.rows.length} row${r.rows.length === 1 ? "" : "s"}.`, html: tableHTML(r) };
  }

  /* ---------------------------------------------------------------------
     UI: step-through visualizer
     --------------------------------------------------------------------- */
  function loadingHTML(msg) {
    return `<div class="lab-loading"><span class="spin"></span>${esc(msg || "Starting PostgreSQL in your browser (first time takes a few seconds)…")}</div>`;
  }
  function errHTML(e) {
    const m = e && e.message ? e.message : String(e);
    const net = /import|fetch|Failed|network|dynamically/i.test(m);
    return `<div class="lab-err">${net ? "Couldn't load the in-browser PostgreSQL engine (needs internet access to cdn.jsdelivr.net). " : ""}${esc(m)}</div>`;
  }

  function mountSteps(el, p, sql, seed, note) {
    const script = !seed || !!seed.check;
    const stages = script ? buildScriptStages(sql, seed) : buildStages(sql, seed);
    let cur = stages.findIndex((s) => s.kind !== "input");
    if (cur < 0) cur = 0;
    el.innerHTML = `
      ${note ? `<div class="lab-note">${note}</div>` : ""}
      <div class="lab-pipe">${stages.map((s, i) => `${i ? '<span class="arrow">→</span>' : ""}<button class="lab-chip k-${s.kind}" data-st="${i}">${esc(s.chip)}</button>`).join("")}</div>
      <div class="lab-stage"></div>`;
    const box = el.querySelector(".lab-stage");
    const show = async (i) => {
      cur = i;
      el.querySelectorAll(".lab-chip").forEach((b) => b.classList.toggle("on", +b.dataset.st === i));
      const st = stages[i];
      box.innerHTML = `
        <div class="lab-head"><span class="lab-step">Step ${i + 1} of ${stages.length}</span><b>${esc(st.title)}</b>
          <span class="lab-count"></span>
          <span class="lab-nav"><button class="btn small" data-go="-1" ${i ? "" : "disabled"}>◀ Prev</button><button class="btn small primary" data-go="1" ${i < stages.length - 1 ? "" : "disabled"}>Next ▶</button></span></div>
        <div class="lab-split">
          <div class="lab-sql"><pre class="sql"><code>${hl(st.sql)}</code></pre></div>
          <div class="lab-res">${loadingHTML()}</div>
        </div>
        <p class="lab-explain">${st.explain}</p>`;
      try {
        const out = await withData(seed, (db) => renderStage(db, st, seed));
        if (cur !== i) return;
        box.querySelector(".lab-res").innerHTML = out.html;
        box.querySelector(".lab-count").innerHTML = out.note || "";
      } catch (e) {
        if (cur !== i) return;
        box.querySelector(".lab-res").innerHTML = errHTML(e);
      }
    };
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-st],[data-go]");
      if (!b) return;
      if (b.dataset.st) show(+b.dataset.st);
      else show(Math.max(0, Math.min(stages.length - 1, cur + +b.dataset.go)));
    });
    show(cur);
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
      const sql = ta.value.trim();
      if (a === "clear") { ta.value = ""; localStorage.removeItem(KEYT); out.innerHTML = ""; ta.focus(); return; }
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

  const api = { setupSQL, scan, splitStatements, parseWith, clauses, groupExprs, buildStages, buildScriptStages, renderStage, withData, q, runScript, sameResult, norm,
    mountSteps, mountTry, sampleHTML, tableHTML, getDB, errHTML, _setDB: (p) => { dbPromise = p; } };
  root.SQLM_LAB = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
