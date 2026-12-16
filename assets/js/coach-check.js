/* =========================================================================
   Coach checker: the facts the AI coach is allowed to rely on.
   - runs the learner's query against every reference solution on the
     sample data AND on generated edge-case variants of it (duplicates,
     ties, NULLs, empty tables)
   - lints for classic SQL interview traps
   - explains common PostgreSQL errors in plain words
   No DOM access: runs in a Web Worker (workers/check-worker.js) and in Node.
   Needs SQLM_LAB (lab.js) for the engine helpers.
   ========================================================================= */
(function (root) {
  "use strict";
  const LAB = () => root.SQLM_LAB;

  /* ---------------- MySQL / SQL Server compatibility ---------------- */
  // Learners often type MySQL (LeetCode) or T-SQL. If PostgreSQL rejects the
  // query, we retry once with these small rewrites + helper functions.
  const COMPAT_SQL = `
CREATE SCHEMA IF NOT EXISTS compat;
CREATE OR REPLACE FUNCTION compat."if"(c boolean, a anycompatible, b anycompatible) RETURNS anycompatible LANGUAGE sql IMMUTABLE AS 'SELECT CASE WHEN c THEN a ELSE b END';
CREATE OR REPLACE FUNCTION compat.ifnull(a anycompatible, b anycompatible) RETURNS anycompatible LANGUAGE sql IMMUTABLE AS 'SELECT COALESCE(a, b)';
CREATE OR REPLACE FUNCTION compat.datediff(a date, b date) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT a - b';
CREATE OR REPLACE FUNCTION compat.year(a timestamp) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT EXTRACT(YEAR FROM a)::int';
CREATE OR REPLACE FUNCTION compat.month(a timestamp) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT EXTRACT(MONTH FROM a)::int';
CREATE OR REPLACE FUNCTION compat.day(a timestamp) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT EXTRACT(DAY FROM a)::int';
CREATE OR REPLACE FUNCTION compat.date_add(a timestamp, i interval) RETURNS timestamp LANGUAGE sql IMMUTABLE AS 'SELECT a + i';
CREATE OR REPLACE FUNCTION compat.date_sub(a timestamp, i interval) RETURNS timestamp LANGUAGE sql IMMUTABLE AS 'SELECT a - i';
CREATE OR REPLACE FUNCTION compat.curdate() RETURNS date LANGUAGE sql STABLE AS 'SELECT CURRENT_DATE';
CREATE OR REPLACE FUNCTION compat.getdate() RETURNS timestamp LANGUAGE sql STABLE AS 'SELECT LOCALTIMESTAMP';
CREATE OR REPLACE FUNCTION compat.len(a text) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT LENGTH(a)';
SET search_path TO public, compat;`;

  function shim(sql) {
    const notes = [];
    let s = sql;
    const rep = (re, to, note) => { if (re.test(s)) { s = s.replace(re, to); if (note && !notes.includes(note)) notes.push(note); } };
    rep(/`([^`]+)`/g, (m, id) => '"' + id.toLowerCase() + '"', "backtick identifiers");
    rep(/\[([A-Za-z_][A-Za-z0-9_ ]*)\]/g, (m, id) => '"' + id.toLowerCase() + '"', "[bracket] identifiers");
    rep(/\bLIMIT\s+(\d+)\s*,\s*(\d+)/gi, "LIMIT $2 OFFSET $1", "LIMIT a, b");
    rep(/\bINTERVAL\s+(-?\d+)\s+(DAY|MONTH|YEAR|HOUR|MINUTE|SECOND|WEEK)S?\b/gi, "INTERVAL '$1 $2'", "INTERVAL n DAY");
    rep(/\bISNULL\s*\(/gi, "COALESCE(", "ISNULL()");
    rep(/\bSELECT\s+TOP\s*\(?\s*(\d+)\s*\)?\s+([\s\S]*?)(;?\s*)$/i, (m, n, rest, end) => /\bLIMIT\b/i.test(rest) ? m : `SELECT ${rest} LIMIT ${n}${end}`, "SELECT TOP n");
    rep(/\bSEPARATOR\s+('[^']*')\s*\)/gi, ", $1)", null);
    rep(/\bGROUP_CONCAT\s*\(\s*(DISTINCT\s+)?([^,()]+?)\s*(ORDER BY [^,()]+?)?\s*,\s*('[^']*')\s*\)/gi,
      (m, d, e, o, sep) => `STRING_AGG(${d || ""}(${e})::text, ${sep}${o ? " " + o : ""})`, "GROUP_CONCAT");
    rep(/\bGROUP_CONCAT\s*\(\s*(DISTINCT\s+)?([^()]+?)\s*(ORDER BY [^()]+?)?\s*\)/gi,
      (m, d, e, o) => `STRING_AGG(${d || ""}(${e})::text, ','${o ? " " + o : ""})`, "GROUP_CONCAT");
    return { sql: s, notes };
  }

  /* ---------------- running ---------------- */
  async function runOn(seed, sql, compat) {
    return LAB().withData(seed, async (db) => {
      if (compat) await db.exec(COMPAT_SQL);
      const r = await LAB().runScript(db, sql);
      return seed && seed.check ? LAB().q(db, seed.check) : r;
    });
  }
  // run the learner's SQL; on a PostgreSQL error retry with the shim
  async function runMine(seed, sql) {
    try { return { res: await runOn(seed, sql, false), sql, notes: [] }; }
    catch (e1) {
      const sh = shim(sql);
      try { return { res: await runOn(seed, sh.sql, true), sql: sh.sql, notes: sh.notes.length ? sh.notes : ["MySQL helper functions"] }; }
      catch (e2) { return { err: e1.message || String(e1) }; }
    }
  }
  const tryRun = async (seed, sql) => { try { return { res: await runOn(seed, sql, false) }; } catch (e) { return { err: e.message || String(e) }; } };

  /* ---------------- edge-case data ---------------- */
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const NUMT = new Set(["int", "bigint", "num", "float"]);
  function pkIndex(t) {
    const c = t.cols[0];
    if (!c || !/^(id|.*_?id)$/i.test(c[0]) || !NUMT.has(c[1])) return -1;
    const v = t.rows.map((r) => r[0]);
    return v.every((x) => x !== null) && new Set(v).size === v.length ? 0 : -1;
  }
  const isKeyName = (n) => /(^id$|_id$|Id$)/.test(n);

  function variants(seed) {
    if (!seed || !seed.tables) return [];
    const out = [];
    const add = (kind, label, mut) => { const s = clone(seed); mut(s); out.push({ kind, label, seed: s }); };
    seed.tables.forEach((t, ti) => {
      if (!t.rows.length) return;
      // empty table
      add("empty", `${t.name} has no rows`, (s) => { s.tables[ti].rows = []; });
      // a single row
      if (t.rows.length > 1) add("single", `${t.name} has only one row`, (s) => { s.tables[ti].rows = s.tables[ti].rows.slice(0, 1); });
      // duplicates: every row again (new ids if the first column is a key)
      const pk = pkIndex(t);
      add("dup", pk >= 0 ? `every ${t.name} row appears twice (same values, new ids)` : `every ${t.name} row appears twice`, (s) => {
        const tt = s.tables[ti], max = pk >= 0 ? Math.max(...tt.rows.map((r) => r[0])) : 0;
        tt.rows = tt.rows.concat(tt.rows.map((r) => { const c = r.slice(); if (pk >= 0) c[0] = c[0] + max + 100; return c; }));
      });
      t.cols.forEach(([cn, ty], ci) => {
        if (ci === pk) return;
        // a tie for the top value of a numeric measure
        if (NUMT.has(ty) && !isKeyName(cn)) {
          const vals = [...new Set(t.rows.map((r) => r[ci]).filter((v) => v !== null))].sort((a, b) => b - a);
          if (vals.length >= 2) add("tie", `a tie for the highest ${cn} in ${t.name}`, (s) => { s.tables[ti].rows.forEach((r) => { if (r[ci] === vals[1]) r[ci] = vals[0]; }); });
        }
        // a NULL where there was a value
        const j = t.rows.findIndex((r) => r[ci] !== null);
        if (j >= 0) add("null", `${t.name}.${cn} is NULL in one row`, (s) => { s.tables[ti].rows[j][ci] = null; });
      });
    });
    return out;
  }

  // Keep the variants every reference solution runs on and agrees about;
  // prefer the ones that change the expected answer (they discriminate).
  const cache = new Map();
  async function validVariants(id, seed, refs, max) {
    if (cache.has(id)) return cache.get(id);
    const S = LAB().sameResult, base = await runOn(seed, refs[0], false);
    // some "alt" entries are practice variations of the question: only keep
    // the solutions that answer the same question on the sample data
    const same = [refs[0]];
    for (const r of refs.slice(1)) { const x = await tryRun(seed, r); if (!x.err && S(x.res, base)) same.push(r); }
    refs = same;
    const good = [];
    for (const v of variants(seed)) {
      const rs = [];
      let ok = true;
      for (const r of refs) { const x = await tryRun(v.seed, r); if (x.err) { ok = false; break; } rs.push(x.res); }
      if (!ok || rs.some((x) => !S(x, rs[0]))) continue;
      good.push({ ...v, expect: rs[0], changes: !S(rs[0], base) });
    }
    const order = { tie: 0, null: 1, dup: 2, empty: 3, single: 4 };
    good.sort((a, b) => (b.changes - a.changes) || (order[a.kind] - order[b.kind]));
    const out = { base, list: good.slice(0, max || 10), refsAgree: refs.length };
    cache.set(id, out);
    return out;
  }

  /* ---------------- lint: classic traps ---------------- */
  const AGG = /^(COUNT|SUM|AVG|MIN|MAX)$/;
  function clauseSpans(toks) {
    // spans of WHERE clauses: [startTokenIndex, endTokenIndex) at the WHERE's depth
    const spans = [];
    toks.forEach((t, i) => {
      if (t.t !== "w" || t.v !== "WHERE") return;
      let j = i + 1;
      while (j < toks.length) {
        const u = toks[j];
        if (u.d < t.d || (u.t === ";" && u.d === t.d)) break;
        if (u.d === t.d && u.t === "w" && /^(GROUP|ORDER|HAVING|LIMIT|UNION|EXCEPT|INTERSECT|WINDOW|RETURNING|OFFSET)$/.test(u.v)) break;
        if (u.t === ")" && u.d < t.d) break;
        j++;
      }
      spans.push([i + 1, j, t.d]);
    });
    return spans;
  }
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ").replace(/'(?:[^']|'')*'/g, "''");

  function lint(sql, ctx) {
    ctx = ctx || {};
    const out = [];
    const add = (id, msg) => out.push({ id, msg });
    const s = strip(sql), S = s.toUpperCase();
    const toks = LAB().scan(sql);
    const ref = ctx.ref ? strip(ctx.ref).toUpperCase() : "";

    if (/(=|<>|!=)\s*NULL\b/.test(S)) add("eq-null", "`= NULL` / `<> NULL` is never true: comparisons with NULL give UNKNOWN. Use `IS NULL` / `IS NOT NULL`.");
    if (/\bNOT\s+IN\s*\(\s*SELECT\b/.test(S)) add("not-in-null", "`NOT IN (SELECT …)` returns no rows at all if the subquery yields a NULL. Prefer `NOT EXISTS`, or filter NULLs inside the subquery.");
    clauseSpans(toks).forEach(([a, b, d]) => {
      for (let k = a; k < b; k++) {
        const t = toks[k];
        if (t.t === "w" && t.d === d && AGG.test(t.v) && toks[k + 1] && toks[k + 1].t === "(") { add("agg-where", `\`${t.v}()\` in WHERE: WHERE filters rows before grouping, so aggregates aren't available yet. Filter groups with HAVING (or aggregate in a CTE first).`); break; }
      }
      for (let k = a; k < b; k++) {
        const t = toks[k];
        if (t.t === "w" && t.d === d && t.v === "OVER") { add("win-where", "A window function in WHERE: windows are computed after WHERE. Compute it in a CTE/subquery and filter outside."); break; }
      }
    });
    // LEFT JOIN turned into an inner join by a WHERE on the right table
    const lj = [...s.matchAll(/\bLEFT\s+(?:OUTER\s+)?JOIN\s+([A-Za-z_][\w.]*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi)];
    lj.forEach((m) => {
      const alias = (m[2] && !/^(ON|USING|LEFT|RIGHT|INNER|JOIN|WHERE|GROUP|ORDER)$/i.test(m[2])) ? m[2] : m[1];
      const after = s.slice(m.index);
      const w = /\bWHERE\b([\s\S]*?)(\bGROUP\b|\bORDER\b|\bHAVING\b|\bLIMIT\b|\)|$)/i.exec(after);
      if (w && new RegExp(`\\b${alias}\\.\\w+\\s*(=|<>|!=|<=|>=|<|>|\\bIN\\b|\\bLIKE\\b|\\bBETWEEN\\b)`, "i").test(w[1]) &&
          !new RegExp(`\\b${alias}\\.\\w+\\s+IS\\s+NULL\\b`, "i").test(w[1]))
        add("left-where", `A WHERE condition on \`${alias}\` (the right side of a LEFT JOIN) drops the unmatched rows, because their \`${alias}\` columns are NULL. Move that condition into the \`ON\` clause if you want to keep them.`);
    });
    if (/\bLIMIT\s+1\b/.test(S) && !/\b(DISTINCT|OFFSET)\b/.test(S) && ref && !/\bLIMIT\b/.test(ref)) add("limit-ties", "`LIMIT 1` keeps exactly one row. If several rows can tie for the top, the expected answer may need all of them: use `RANK()`/`DENSE_RANK()` or compare with `MAX()`.");
    if (/\bSELECT\s+\*\s+FROM\b/.test(S) && !ctx.allowStar) add("star", "`SELECT *` in the final answer: return exactly the columns asked for, in the asked order. Interviewers notice.");
    if (ref && /\bUNION\s+ALL\b/.test(ref) && /\bUNION\b(?!\s+ALL)/.test(S)) add("union", "`UNION` removes duplicate rows (and costs a sort). Use `UNION ALL` when duplicates should stay.");
    if (ref && /COUNT\s*\(\s*DISTINCT\b/.test(ref) && /COUNT\s*\(/.test(S) && !/COUNT\s*\(\s*DISTINCT\b/.test(S)) add("count-distinct", "Think about duplicates: can the same thing be counted twice here? `COUNT(DISTINCT …)` may be needed.");
    if (/(COUNT|SUM)\s*\([^()]*\)\s*\/\s*(COUNT|SUM)\s*\(/.test(S) && !/(\*\s*1\.0|1\.0\s*\*|::\s*(NUMERIC|DECIMAL|FLOAT|REAL)|CAST\s*\(|100\.0)/.test(S))
      add("int-div", "Integer division: in PostgreSQL and SQL Server `int / int` drops the fraction (3/4 = 0). Multiply by `1.0` or cast first.");
    if (/\bBETWEEN\b/.test(S) && ctx.tsCols && ctx.tsCols.some((c) => new RegExp(`\\b${c}\\s+BETWEEN\\b`, "i").test(s)))
      add("between-ts", "`BETWEEN '2020-01-01' AND '2020-01-31'` on a timestamp stops at midnight of the 31st. Use `>= start AND < next_day`.");
    if (/\bHAVING\b/.test(S) && !/\bGROUP\s+BY\b/.test(S) && !/\bOVER\b/.test(S)) add("having-nogroup", "HAVING without GROUP BY treats the whole table as one group. Did you mean WHERE, or forget GROUP BY?");
    if (/\bORDER\s+BY\b/.test(S) === false && ctx.wantsOrder) add("order", "The task asks for a specific order, but there's no ORDER BY. Without it, row order is not guaranteed.");
    return out;
  }

  /* ---------------- PostgreSQL errors in plain words ---------------- */
  const ERRS = [
    [/must appear in the GROUP BY clause or be used in an aggregate function/i, "Every SELECT column must either be in GROUP BY or inside an aggregate (one value per group)."],
    [/aggregate functions are not allowed in WHERE/i, "Aggregates can't go in WHERE (it runs before grouping). Use HAVING."],
    [/window functions are not allowed in WHERE/i, "Window functions run after WHERE. Compute them in a CTE/subquery, then filter."],
    [/column "([^"]+)" does not exist/i, (m) => `Column \`${m[1]}\` doesn't exist here. A SELECT alias can't be used in WHERE (it doesn't exist yet), or check the table/alias prefix.`],
    [/relation "([^"]+)" does not exist/i, (m) => `Table \`${m[1]}\` doesn't exist. Check the table name (see the Sample data tab).`],
    [/is ambiguous/i, "That column exists in more than one joined table: prefix it with the table alias."],
    [/syntax error at or near "([^"]+)"/i, (m) => `Syntax error near \`${m[1]}\`. Often a missing comma, a stray comma before FROM, or a dialect-only function.`],
    [/subquery in FROM must have an alias/i, "A subquery in FROM needs an alias: `FROM (…) AS t`."],
    [/more than one row returned by a subquery/i, "A scalar subquery returned several rows. Use IN / EXISTS, or make it return one value (MAX, LIMIT 1)."],
    [/division by zero/i, "Division by zero: wrap the divisor in `NULLIF(x, 0)`."],
    [/function (\w+)\(.*\) does not exist/i, (m) => `\`${m[1]}()\` doesn't exist in PostgreSQL (dialect-specific?) or the argument types don't match.`],
  ];
  function explainError(msg) {
    for (const [re, f] of ERRS) { const m = re.exec(msg || ""); if (m) return typeof f === "function" ? f(m) : f; }
    return "";
  }

  /* ---------------- the full check ---------------- */
  // args: { id, sql, refs: [postgres sql...], seed, task }
  async function check(args) {
    const { id, sql, refs, seed } = args;
    const t0 = Date.now();
    const tsCols = seed ? seed.tables.flatMap((t) => t.cols.filter((c) => c[1] === "ts").map((c) => c[0])) : [];
    const task = args.task || "";
    const out = { ran: false, lint: lint(sql, { ref: refs && refs[0], tsCols, wantsOrder: /\b(order(ed)? by|sorted|ascending|descending)\b/i.test(task), allowStar: /\b(delete|update|all columns)\b/i.test(task) }) };
    if (!seed || !refs || !refs.length) { out.note = "This exercise has no sample data, so the query wasn't run."; return out; }
    const mine = await runMine(seed, sql);
    out.ran = true;
    if (mine.err) { out.error = mine.err; out.errorHelp = explainError(mine.err); out.ms = Date.now() - t0; return out; }
    out.shim = mine.notes;
    const V = await validVariants(id, seed, refs, 10);
    const S = LAB().sameResult;
    out.base = { ok: S(mine.res, V.base), mineRows: mine.res.rows.length, mineCols: mine.res.cols.length, expRows: V.base.rows.length, expCols: V.base.cols.length, mine: trim(mine.res), expect: trim(V.base) };
    out.colsNote = colsNote(mine.res, V.base);
    if (!out.base.ok && mine.res.cols.length === V.base.cols.length) Object.assign(out.base, rowDiff(mine.res, V.base));
    out.variants = [];
    for (const v of V.list) {
      const r = await runMine(v.seed, mine.sql);
      const ok = !r.err && S(r.res, v.expect);
      out.variants.push({ kind: v.kind, label: v.label, ok, err: r.err || null, mineRows: r.res ? r.res.rows.length : null, expRows: v.expect.rows.length });
    }
    out.confidence = V.refsAgree >= 2 ? "high" : "medium";
    out.ok = out.base.ok && out.variants.every((v) => v.ok);
    out.ms = Date.now() - t0;
    return out;
  }
  // multiset difference of rows (order ignored), a few examples each way
  function rowDiff(mine, exp) {
    const N = LAB().norm, key = (row) => row.map(N).join(" | ");
    const cnt = new Map();
    exp.rows.forEach((r) => cnt.set(key(r), (cnt.get(key(r)) || 0) + 1));
    const extra = [];
    mine.rows.forEach((r) => { const k = key(r); if (cnt.get(k)) cnt.set(k, cnt.get(k) - 1); else extra.push(k); });
    const missing = [];
    cnt.forEach((n, k) => { for (let i = 0; i < n; i++) missing.push(k); });
    return { missing: missing.slice(0, 4), missingN: missing.length, extra: extra.slice(0, 4), extraN: extra.length };
  }
  const trim = (r) => ({ cols: r.cols, rows: r.rows.slice(0, 8), more: Math.max(0, r.rows.length - 8) });
  function colsNote(a, b) {
    if (a.cols.length !== b.cols.length) return `You return ${a.cols.length} column(s); expected ${b.cols.length} (${b.cols.join(", ")}).`;
    const an = a.cols.map((c) => c.toLowerCase()), bn = b.cols.map((c) => c.toLowerCase());
    if (an.join() !== bn.join()) return `Column names differ: yours (${a.cols.join(", ")}) vs expected (${b.cols.join(", ")}). Judges usually compare names, so alias them.`;
    return "";
  }

  // plain-text facts for the language model (and the offline coach)
  function factsText(r) {
    if (!r) return "";
    const L = [];
    if (r.error) { L.push(`Running the learner's query FAILED with: ${r.error}`); if (r.errorHelp) L.push(`Meaning: ${r.errorHelp}`); }
    else if (r.ran) {
      L.push(r.base.ok ? "On the sample data the query returns exactly the expected rows." :
        `On the sample data the result is WRONG: ${r.base.mineRows} row(s) x ${r.base.mineCols} col(s), expected ${r.base.expRows} x ${r.base.expCols}.`);
      if (r.colsNote) L.push(r.colsNote);
      if (r.base.missingN) L.push(`Rows MISSING from the learner's result (${r.base.missingN}): ${r.base.missing.map((x) => "(" + x + ")").join(", ")}${r.base.missingN > r.base.missing.length ? ", …" : ""}`);
      if (r.base.extraN) L.push(`EXTRA or wrong rows in the learner's result (${r.base.extraN}): ${r.base.extra.map((x) => "(" + x + ")").join(", ")}${r.base.extraN > r.base.extra.length ? ", …" : ""}`);
      const bad = (r.variants || []).filter((v) => !v.ok);
      const vdesc = (v) => v.label + (v.err ? " (it errors)" : v.mineRows === v.expRows ? " (different values)" : ` (${v.mineRows} rows vs ${v.expRows} expected)`);
      if (r.variants && r.variants.length) {
        if (!bad.length) L.push(`On all ${r.variants.length} generated edge-case datasets (duplicates, ties, NULLs, empty tables) it gives the same answer as the reference.`);
        else if (r.base.ok) L.push(`It passes the sample data but FAILS on generated edge-case data: ${bad.map(vdesc).join("; ")}.`);
        else L.push(`It also differs on edge-case data such as: ${bad.slice(0, 2).map(vdesc).join("; ")}.`);
      }
      if (bad.length && r.confidence !== "high") L.push("(Only one reference solution exists, so an edge case may be ruled out by the problem's constraints.)");
      if (r.shim && r.shim.length) L.push(`Note: it was run on PostgreSQL after translating: ${r.shim.join(", ")}.`);
    } else if (r.note) L.push(r.note);
    r.lint.forEach((l) => L.push("Possible trap: " + l.msg.replace(/`/g, "")));
    return L.join("\n");
  }

  const api = { check, lint, variants, validVariants, shim, explainError, factsText, runMine, COMPAT_SQL, _cache: cache };
  root.SQLM_CHECK = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
