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
    let ti = 0;
    const add = (kind, label, mut) => { const s = clone(seed); mut(s); out.push({ kind, label, seed: s, table: ti }); };
    seed.tables.forEach((t, i) => {
      ti = i;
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
    [/function round\(double precision, integer\) does not exist/i, "In PostgreSQL `ROUND(x, 2)` needs a numeric value: write `ROUND(x::numeric, 2)` (or multiply by `1.0` and cast)."],
    [/missing FROM-clause entry for table "([^"]+)"/i, (m) => `You wrote \`${m[1]}.something\`, but no table or alias called \`${m[1]}\` is in FROM/JOIN. Check the alias you gave the table.`],
    [/invalid reference to FROM-clause entry for table "([^"]+)"/i, (m) => `Once you give \`${m[1]}\` an alias (\`FROM ${m[1]} t\`), you must use the alias (\`t.col\`), not the table name.`],
    [/operator does not exist: (\w[\w ]*?) ([^\s\w]+) (\w[\w ]*)/i, (m) => `You compared a ${m[1]} with a ${m[3]} using \`${m[2]}\`. The two sides must have the same type: quote text values ('x'), or cast one side (\`col::date\`, \`col::int\`).`],
    [/invalid input syntax for type (\w+)(?: precision)?: "([^"]*)"/i, (m) => `The value '${m[2]}' can't be read as a ${m[1]}. Check the literal's format (dates look like '2024-01-31').`],
    [/unterminated quoted (string|identifier)/i, "A quote was opened but never closed. Text values use single quotes on both sides: 'like this'."],
    [/syntax error at end of input/i, "The query ended too early: usually a missing closing parenthesis `)` or an unfinished clause (e.g. a trailing AND or comma)."],
    [/argument of (WHERE|HAVING|AND|OR|JOIN\/ON) must be type boolean/i, (m) => `${m[1]} needs a true/false condition (like \`col = 5\`), not just a value.`],
    [/each (UNION|INTERSECT|EXCEPT) query must have the same number of columns/i, (m) => `Every part of a ${m[1]} must return the same number of columns, in the same order.`],
    [/(UNION|CASE) types (\w[\w ]*) and (\w[\w ]*) cannot be matched/i, (m) => `The ${m[1]} mixes ${m[2]} and ${m[3]} values. Make every branch the same type (cast one of them).`],
    [/for SELECT DISTINCT, ORDER BY expressions must appear in select list/i, "With SELECT DISTINCT you can only ORDER BY columns that are in the SELECT list."],
    [/column "([^"]+)" must appear in the GROUP BY clause/i, (m) => `\`${m[1]}\` is in SELECT but not in GROUP BY. After grouping there is one row per group, so every other column needs an aggregate (COUNT, SUM, MAX…) or must be added to GROUP BY.`],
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


  /* ---------------- techniques used (for "solve it another way") ---------------- */
  const TECH = [
    ["window", "window functions", /\bOVER\s*\(/i],
    ["cte", "CTEs (WITH)", /^\s*WITH\b/i],
    ["subquery", "subqueries", /(?<!\bAS\s{0,20})\(\s*SELECT\b/i],
    ["selfjoin", "a self-join", null],
    ["leftjoin", "LEFT JOIN", /\bLEFT\s+(OUTER\s+)?JOIN\b/i],
    ["exists", "EXISTS / NOT EXISTS", /\bEXISTS\s*\(/i],
    ["groupby", "GROUP BY", /\bGROUP\s+BY\b/i],
    ["limit", "LIMIT / OFFSET", /\b(LIMIT|OFFSET|FETCH\s+FIRST)\b/i],
    ["union", "UNION", /\bUNION\b/i],
    ["case", "CASE", /\bCASE\b/i],
    ["distinct", "DISTINCT", /\bSELECT\s+DISTINCT\b/i],
  ];
  function techniques(sql) {
    const s = strip(sql || "");
    const out = new Set();
    TECH.forEach(([k, , re]) => { if (re && re.test(s)) out.add(k); });
    const from = [...s.matchAll(/\bFROM\s+([A-Za-z_]\w*)/gi)].map((m) => m[1].toLowerCase());
    const join = [...s.matchAll(/\bJOIN\s+([A-Za-z_]\w*)|,\s*([A-Za-z_]\w*)\s+(?:AS\s+)?[A-Za-z_]\w*\s*(?=WHERE|$)/gi)].map((m) => (m[1] || m[2]).toLowerCase());
    if (join.some((n, i) => from.includes(n) || join.indexOf(n) !== i)) out.add("selfjoin");
    return out;
  }
  const techName = (k) => (TECH.find((t) => t[0] === k) || [k, k])[1];

  /* ---------------- fill-in-the-blanks skeleton (a hint, not the answer) ---------------- */
  const KEEP = new Set(("SELECT AS FROM WHERE AND OR NOT IN IS NULL JOIN LEFT RIGHT INNER OUTER FULL CROSS ON USING GROUP BY ORDER HAVING LIMIT OFFSET " +
    "DISTINCT WITH RECURSIVE UNION ALL EXCEPT INTERSECT CASE WHEN THEN ELSE END OVER PARTITION ROWS RANGE BETWEEN PRECEDING FOLLOWING CURRENT ROW " +
    "UNBOUNDED ASC DESC EXISTS LIKE COUNT SUM AVG MIN MAX ROW_NUMBER RANK DENSE_RANK NTILE LAG LEAD FIRST_VALUE LAST_VALUE COALESCE NULLIF ROUND CAST " +
    "INTERVAL EXTRACT DATE_TRUNC FILTER NULLS FIRST LAST LATERAL VALUES STRING_AGG GENERATE_SERIES ABS GREATEST LEAST").split(" "));
  function skeleton(sql) {
    const src = String(sql || "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
    const toks = LAB().scan(src);
    let out = "", at = 0;
    const gap = (g) => g.replace(/\b\d+(\.\d+)?\b/g, "___");
    toks.forEach((t) => {
      out += gap(src.slice(at, t.s));
      if (t.t === "str") out += "___";
      else if (t.t === "w") out += KEEP.has(t.v) ? src.slice(t.s, t.e).toUpperCase() : "___";
      else out += src.slice(t.s, t.e);
      at = t.e;
    });
    out += gap(src.slice(at));
    let prev;
    do {
      prev = out;
      out = out.replace(/___\s*\.\s*___/g, "___").replace(/___(\s+AS)?\s+___/gi, "___").replace(/___\s*(::|[-+*/%|])\s*___/g, "___").replace(/___\s*\(\s*___\s*\)/g, "___");
    } while (out !== prev);
    return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /* ---------------- performance review + index ideas ---------------- */
  const NOT_ALIAS = /^(ON|USING|LEFT|RIGHT|INNER|FULL|CROSS|JOIN|WHERE|GROUP|ORDER|HAVING|LIMIT|UNION|WINDOW|NATURAL|OUTER|LATERAL)$/i;
  function aliasMap(s, seed) {
    const names = new Map((seed ? seed.tables : []).map((t) => [t.name.toLowerCase(), t]));
    const m = new Map();
    for (const x of s.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi)) {
      const t = names.get(x[1].toLowerCase()); if (!t) continue;
      const a = x[2] && !NOT_ALIAS.test(x[2]) ? x[2].toLowerCase() : t.name.toLowerCase();
      m.set(a, t); m.set(t.name.toLowerCase(), t);
    }
    return m;
  }
  const colOf = (t, c) => (t.cols.find((x) => x[0].toLowerCase() === c.toLowerCase()) || [null])[0];
  // the text of every WHERE / ON clause (roughly: up to the next clause keyword)
  const condTexts = (s) => [...s.matchAll(/\b(WHERE|ON|HAVING)\b([\s\S]*?)(?=\b(?:GROUP|ORDER|HAVING|LIMIT|UNION|JOIN|LEFT|RIGHT|INNER|FULL|CROSS|WINDOW|SELECT|WHERE)\b|;|$)/gi)].map((m) => ({ kw: m[1].toUpperCase(), text: m[2] }));

  function indexIdeas(sql, seed) {
    const s = strip(sql || ""), A = aliasMap(s, seed), ideas = [];
    const single = new Set([...A.values()]).size === 1 ? [...A.values()][0] : null;
    const add = (t, cols, why) => {
      if (!t || !cols.length || cols.some((c) => !c)) return;
      if (cols.length === 1 && t.cols[0] && t.cols[0][0] === cols[0] && /id$/i.test(cols[0])) return; // the primary key is indexed already
      const key = t.name + "(" + cols.join(", ") + ")";
      if (!ideas.some((x) => x.key === key)) ideas.push({ key, sql: `CREATE INDEX ON ${t.name} (${cols.join(", ")});`, why });
    };
    const ref = (a, c) => { const t = a ? A.get(a.toLowerCase()) : single; return t ? [t, colOf(t, c)] : [null, null]; };
    condTexts(s).forEach(({ kw, text }) => {
      if (kw === "HAVING") return;
      for (const m of text.matchAll(/\b(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)\s*(=|<=|>=|<|>|\bIN\b|\bBETWEEN\b)\s*(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*|'|\d|\()/gi)) {
        if (m[5] === "(" && !/IN/i.test(m[3])) continue; // compared with a subquery
        const [t1, c1] = ref(m[1], m[2]);
        if (kw === "ON") {
          const [t2, c2] = m[4] ? ref(m[4], m[5]) : [null, null];
          if (t1 && c1) add(t1, [c1], "the JOIN looks up rows by this column");
          if (t2 && c2) add(t2, [c2], "the JOIN looks up rows by this column");
        } else if (t1 && c1 && /^['\d(]/.test(m[5])) add(t1, [c1], "the WHERE filters on this column");
      }
    });
    for (const m of s.matchAll(/PARTITION\s+BY\s+(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)(?:\s+ORDER\s+BY\s+(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)(\s+DESC)?)?/gi)) {
      const [t, c] = ref(m[1], m[2]);
      const o = m[4] && t ? colOf(t, m[4]) : null;
      if (t && c) add(t, o ? [c, o + (m[5] ? " DESC" : "")] : [c], "the window sorts each partition; an index in that order can avoid the sort");
    }
    return ideas.slice(0, 3);
  }

  function perfReview(sql, seed, planText) {
    const s = strip(sql || ""), S = s.toUpperCase(), out = [];
    const add = (id, msg) => { if (!out.some((x) => x.id === id)) out.push({ id, msg }); };
    condTexts(s).forEach(({ kw, text }) => {
      if (kw === "HAVING") return;
      const f = /\b(YEAR|MONTH|DAY|EXTRACT|DATE|LOWER|UPPER|TRIM|SUBSTR|SUBSTRING|CAST|DATE_TRUNC|DATE_FORMAT|TO_CHAR|COALESCE|IFNULL)\s*\(\s*(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)\b(?!\s*\()/i.exec(text);
      if (f && !/^(SELECT)$/i.test(f[2])) {
        const fn = f[1].toUpperCase(), c = f[2];
        const fix = /^(LOWER|UPPER|TRIM)$/.test(fn) ? `Store the value already normalised, or add an expression index: \`CREATE INDEX ON t (${fn}(${c}))\`.`
          : /^(COALESCE|IFNULL)$/.test(fn) ? `Spell it out instead: \`(${c} = x OR ${c} IS NULL)\` can use an index on \`${c}\`.`
          : /^(SUBSTR|SUBSTRING)$/.test(fn) ? `For a prefix, \`${c} LIKE 'abc%'\` can use an index; a substring in the middle can't.`
          : `Compare the bare column with a range instead, e.g. \`${c} >= '2024-01-01' AND ${c} < '2025-01-01'\`.`;
        add("sargable", `\`${fn}(${c} …)\` in ${kw} wraps the column in a function, so a plain index on \`${c}\` can't be used (the condition isn't "sargable"). ${fix} On small tables or in a one-off query this is fine; say the trade-off out loud.`);
      }
      else if (/[A-Za-z_]\w*\s*::\s*\w+\s*(=|<|>|<=|>=)/.test(text)) add("sargable", "Casting a column (`col::type`) inside a condition stops an index on it from being used. Cast the constant instead.");
      if (kw === "ON" && /\bOR\b/i.test(text)) add("or-join", "`OR` inside a JOIN's ON stops PostgreSQL from using a hash or merge join, so it may compare every pair of rows. Two joins combined with UNION ALL are often faster.");
    });
    if (/\bLIKE\s+'%/i.test(sql || "")) add("like", "`LIKE '%…'` with a leading wildcard can't use a normal B-tree index, so it scans the whole table.");
    if (/\bSELECT\s+DISTINCT\b/.test(S) && /\bJOIN\b/.test(S)) add("distinct-join", "`DISTINCT` after a JOIN often hides a fan-out (one row multiplied by its matches). It works, but the join builds the duplicate rows first. A semi-join (`EXISTS`) or aggregating before the join avoids that.");
    if (/\bUNION\b(?!\s+ALL)/.test(S)) add("union", "`UNION` sorts or hashes the rows to remove duplicates. If the parts can't overlap (or duplicates are wanted), `UNION ALL` skips that work.");
    if (/\bNOT\s+IN\s*\(\s*SELECT\b/.test(S)) add("not-in", "`NOT IN (SELECT …)` is hard for the planner (and is wrong when the subquery returns a NULL). `NOT EXISTS` becomes an anti-join, which scales better.");
    // ORDER BY inside a subquery / CTE with no LIMIT: wasted sort
    const toks = LAB().scan(sql || ""), opens = [];
    toks.forEach((t, i) => {
      if (t.t === "(") opens.push(i);
      else if (t.t === ")") opens.pop();
      else if (t.t === "w" && t.v === "ORDER" && t.d > 0 && opens.length) {
        const o = opens[opens.length - 1], first = toks[o + 1];
        if (!first || first.t !== "w" || (first.v !== "SELECT" && first.v !== "WITH")) return;
        let j = o + 1, lim = false;
        for (; j < toks.length && !(toks[j].t === ")" && toks[j].d === t.d - 1); j++) if (toks[j].d === t.d && toks[j].t === "w" && /^(LIMIT|OFFSET|FETCH)$/.test(toks[j].v)) lim = true;
        if (!lim) add("inner-order", "An ORDER BY inside a subquery or CTE (without LIMIT) does nothing for the final result: the outer query can reorder rows. It only costs a sort. Sort once, at the end.");
      }
    });
    const plan = planText || "";
    if (/^\s*(->\s*)?SubPlan\b/m.test(plan) || /[^d] SubPlan \d/.test(plan.replace(/hashed SubPlan/g, ""))) add("correlated", "The plan has a **SubPlan**: a correlated subquery that runs once per outer row (like a loop). On a big table that's slow. A JOIN, a window function or a pre-aggregated CTE usually does it in one pass.");
    const scans = {};
    for (const m of plan.matchAll(/Seq Scan on (\w+)/g)) scans[m[1]] = (scans[m[1]] || 0) + 1;
    Object.entries(scans).forEach(([t, n]) => { if (n >= 3) add("rescans", `The plan reads \`${t}\` ${n} times. A window function or a single CTE can often get the same answer in one pass.`); });
    return out;
  }

  /* ---------------- trace: what each step did on the sample data ---------------- */
  const untag = (h) => String(h || "").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  async function trace(sql, seed, budgetMs) {
    const ST = root.SQLM_STEPS;
    if (!ST || !seed) return null;
    let stages;
    try { stages = ST.plan(sql, seed); } catch (e) { return null; }
    if (!stages || !stages.length) return null;
    const t0 = Date.now(), out = [];
    for (const st of stages.slice(0, 16)) {
      if (Date.now() - t0 > (budgetMs || 3000)) { out.push({ title: "…", note: "(stopped: trace took too long)" }); break; }
      let v = null;
      try { const d = await LAB().withData(seed, (db) => ST.compute(db, st)); v = ST.view(st, d); } catch (e) { v = { note: "error: " + (e.message || e) }; }
      const ex = untag((v && v.explain) || st.explain).replace(/Hover[^.]*\.\s*/g, "").replace(/Click[^.]*\.\s*/g, "");
      out.push({ kind: st.kind, sec: st.sec || "", title: untag(st.title), note: untag(v && v.note), explain: ex.length > 260 ? ex.slice(0, 257).replace(/\s\S*$/, "") + "…" : ex });
    }
    return out;
  }
  // "Where did my row go?": follow one value of a missing row through the
  // query's FROM/JOIN and WHERE steps and name the first one that drops it
  async function journey(sql, seed, missingKeys, extraKeys) {
    const ST = root.SQLM_STEPS, N = LAB().norm;
    if (!ST || !seed || !missingKeys || !missingKeys.length) return null;
    let stages;
    try { stages = ST.plan(sql, seed); } catch (e) { return null; }
    if (!stages || !stages.length) return null;
    // a value of the missing row that really is in the input tables (prefer text such as a name)
    const inSeed = new Set();
    seed.tables.forEach((t) => t.rows.forEach((r) => r.forEach((v) => v !== null && inSeed.add(N(v)))));
    const vals = missingKeys[0].split(" | ").filter((v) => v !== "NULL" && inSeed.has(v));
    const needle = vals.find((v) => !/^-?\d+(\.\d+)?$/.test(v)) || vals[0];
    if (needle == null) return null;
    // the same value in an extra row means a wrong value, not a missing row
    if ((extraKeys || []).some((k) => k.split(" | ").includes(needle))) return null;
    const has = (r) => r.rows.some((row) => row.some((v) => v !== null && N(v) === needle));
    const steps = [];
    let present = false, drop = null;
    for (const st of stages.slice(0, 16)) {
      let q = null;
      if (st.kind === "input") q = st.run;
      else if (st.kind === "join" && st.from) q = `${st.P || ""}SELECT * FROM ${st.from}`;
      else if (st.kind === "where" && st.from && st.where) q = `${st.P || ""}SELECT * FROM ${st.from} WHERE ${st.where}`;
      if (!q) { steps.push({ kind: st.kind, sec: st.sec || "", title: untag(st.title), skip: true }); continue; }
      let r;
      try { r = await LAB().withData(seed, (db) => LAB().q(db, q)); } catch (e) { return null; }
      const h = has(r);
      steps.push({ kind: st.kind, sec: st.sec || "", title: untag(st.title), has: h, n: r.rows.length });
      if (st.kind === "input") { present = present || h; continue; }
      if (present && !h && !drop) { drop = { kind: st.kind, title: untag(st.title), sec: st.sec || "", cond: st.kind === "where" ? st.where : st.from }; break; }
    }
    if (!present) return null;
    if (!drop) {
      const later = [...new Set(stages.filter((x) => !["input", "join", "where"].includes(x.kind)).map((x) => untag(x.title)))];
      drop = { kind: "later", title: later.join(" / ") || "the final SELECT", sec: "" };
    }
    return { needle, steps: steps.filter((x) => !x.skip), drop };
  }
  // Extra or wrong rows: follow the row's key (a result column that is also a
  // column of the data) through the FROM/JOIN/WHERE steps. A JOIN that makes
  // more rows for one key than any single table has is a fan-out (double
  // counting); a key that shouldn't be in the answer at all was never filtered.
  async function extraTrace(sql, seed, res, extraKeys, expect) {
    const ST = root.SQLM_STEPS, N = LAB().norm;
    if (!ST || !seed || !extraKeys || !extraKeys.length || !res) return null;
    let stages;
    try { stages = ST.plan(sql, seed); } catch (e) { return null; }
    if (!stages || !stages.length) return null;
    const seedCols = new Map();
    seed.tables.forEach((t) => t.cols.forEach((c) => seedCols.set(c[0].toLowerCase(), c[1])));
    const vals = extraKeys[0].split(" | ");
    if (vals.length !== res.cols.length) return null;
    // the key: a result column named like a data column, text first, with a value
    // a result column may be an alias: "e.name AS Employee" tracks name
    const base = (c) => {
      const lc = c.replace(/^.*\./, "").toLowerCase();
      if (seedCols.has(lc)) return lc;
      const m = new RegExp(`(?:\\b\\w+\\.)?(\\w+)\\s+AS\\s+["\`]?${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["\`]?(?![\\w])`, "i").exec(sql);
      return m && seedCols.has(m[1].toLowerCase()) ? m[1].toLowerCase() : null;
    };
    const cand = res.cols.map((c, i) => ({ col: base(c), i, val: vals[i] })).filter((x) => x.col && x.val !== "NULL");
    const key = cand.find((x) => !/^-?\d+(\.\d+)?$/.test(x.val)) || cand[0];
    if (!key) return null;
    const count = (r) => { const idx = r.cols.map((c, i) => (c.toLowerCase() === key.col ? i : -1)).filter((i) => i >= 0); return r.rows.filter((row) => idx.some((i) => row[i] !== null && N(row[i]) === key.val)).length; };
    const inExpected = expect.rows.some((row) => row.some((v) => v !== null && N(v) === key.val));
    const steps = [];
    let maxIn = 0, lastWhere = null, fan = null;
    for (const st of stages.slice(0, 16)) {
      let q = null;
      if (st.kind === "input") q = st.run;
      else if (st.kind === "join" && st.from) q = `${st.P || ""}SELECT * FROM ${st.from}`;
      else if (st.kind === "where" && st.from && st.where) q = `${st.P || ""}SELECT * FROM ${st.from} WHERE ${st.where}`;
      if (!q) continue;
      let r;
      try { r = await LAB().withData(seed, (db) => LAB().q(db, q)); } catch (e) { return null; }
      const n = count(r);
      steps.push({ kind: st.kind, sec: st.sec || "", title: untag(st.title), n });
      if (st.kind === "input") maxIn = Math.max(maxIn, n);
      else if (st.kind === "join" && !fan && maxIn > 0 && n > maxIn) fan = { title: untag(st.title), sec: st.sec || "", n, maxIn, from: st.from };
      if (st.kind === "where") lastWhere = st.where;
    }
    if (!maxIn) return null;
    const keyText = `${key.col} = ${key.val}`;
    if (fan) return { type: "fanout", key: keyText, steps: steps.filter((x) => x.kind !== "input" || x.n), fan };
    if (!inExpected) return { type: "kept", key: keyText, steps: steps.filter((x) => x.kind !== "input" || x.n), where: lastWhere };
    return null;
  }
  // Same rows, different numbers: pair rows by their text columns (or by sort
  // order) and name the most common kind of numeric difference
  function valueDiff(mine, exp) {
    if (!mine || !exp || mine.cols.length !== exp.cols.length || !exp.rows.length || !mine.rows.length) return null;
    const N = LAB().norm, isNum = (v) => v !== null && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(String(v).trim());
    const nc = exp.cols.length, all = [...Array(nc).keys()];
    const keyIdx = all.filter((i) => exp.rows.some((r) => r[i] !== null && !isNum(r[i])));
    const pairs = [];
    if (keyIdx.length) {
      const m = new Map();
      mine.rows.forEach((r) => { const k = keyIdx.map((i) => N(r[i])).join(" | "); if (!m.has(k)) m.set(k, r); });
      exp.rows.forEach((e) => { const r = m.get(keyIdx.map((i) => N(e[i])).join(" | ")); if (r) pairs.push([keyIdx.map((i) => e[i]).join(" | "), r, e]); });
    } else if (mine.rows.length === exp.rows.length) {
      const srt = (rows) => rows.slice().sort((a, b) => String(N(a[0])).localeCompare(String(N(b[0])), undefined, { numeric: true }));
      const a = srt(mine.rows), b = srt(exp.rows);
      if (nc > 1 && a.some((r, i) => N(r[0]) !== N(b[i][0]))) return null; // first column is the key and doesn't line up
      a.forEach((r, i) => pairs.push([nc > 1 ? String(b[i][0]) : "", r, b[i]]));
    }
    if (!pairs.length) return null;
    const dec = (v) => { const m = /\.(\d+)$/.exec(String(v).trim()); return m ? m[1].replace(/0+$/, "").length : 0; };
    const near = (x, y) => Math.abs(x - y) <= 0.011 * Math.max(1, Math.abs(y));
    function kind(mv, ev) {
      if (mv === null && ev !== null && N(ev) === "0") return { k: "null-zero" };
      if (!isNum(mv) || !isNum(ev)) return { k: "other" };
      const a = +mv, b = +ev;
      if (b !== 0 && near(a, b * 100)) return { k: "pct" };
      if (a !== 0 && near(b, a * 100)) return { k: "frac" };
      if (Number.isInteger(a) && !Number.isInteger(b) && a === Math.trunc(b)) return { k: "intdiv" };
      if (b !== 0 && a / b >= 1.9 && Math.abs(a / b - Math.round(a / b)) < 0.02) return { k: "times", x: Math.round(a / b) };
      if (Number.isInteger(a) && Number.isInteger(b) && Math.abs(a - b) <= 2) return { k: "off", x: a - b };
      const de = dec(ev), dm = dec(mv);
      if (dm > de && Math.abs(Math.round(a * 10 ** de) / 10 ** de - b) < 1e-9) return { k: "round", d: de };
      if (dm < de && Math.abs(Math.round(b * 10 ** dm) / 10 ** dm - a) < 1e-9) return { k: "round-early", d: de };
      return { k: "other" };
    }
    const hits = [];
    pairs.forEach(([key, r, e]) => all.forEach((i) => { if (keyIdx.includes(i) || N(r[i]) === N(e[i])) return; hits.push({ key, col: exp.cols[i], mine: r[i], exp: e[i], ...kind(r[i], e[i]) }); }));
    if (!hits.length) return null;
    const by = {};
    hits.forEach((h) => { const id = h.k + (h.x || ""); (by[id] = by[id] || []).push(h); });
    const best = Object.values(by).sort((a, b) => (b.length - a.length) || ((a[0].k === "other") - (b[0].k === "other")))[0];
    const h0 = best[0];
    return { kind: h0.k, x: h0.x, d: h0.d, col: h0.col, n: best.length, total: hits.length, ex: best.slice(0, 3).map((h) => ({ key: h.key, mine: h.mine, exp: h.exp })) };
  }
  async function explainPlan(sql, seed, compat) {
    const one = LAB().splitStatements ? LAB().splitStatements(sql) : [sql];
    if (!seed || seed.check || one.length !== 1 || !/^\s*(SELECT|WITH)\b/i.test(one[0])) return "";
    try {
      return await LAB().withData(seed, async (db) => {
        if (compat) await db.exec(COMPAT_SQL);
        const r = await LAB().q(db, "EXPLAIN (COSTS OFF) " + one[0].replace(/;\s*$/, ""));
        return r.rows.map((x) => x[0]).slice(0, 40).join("\n");
      });
    } catch (e) { return ""; }
  }
  // the expected answer on the sample data (for "explain the problem")
  async function expected(args) {
    const { seed, refs } = args;
    if (!seed || !refs || !refs.length) return { none: true };
    try { return { result: trim(await runOn(seed, refs[0], false)) }; } catch (e) { return { none: true, err: e.message }; }
  }


  /* ---------------- "spot the bug": one small, realistic change to a correct query ---------------- */
  // k = what to look for when judging the learner's answer
  const MUTATIONS = [
    { id: "is-null", re: /\bIS\s+NULL\b/i, to: "= NULL", what: "`IS NULL` was changed to `= NULL`, which is never true", k: /=\s*null|is null|never true|unknown/i },
    { id: "or-null", re: /\s+OR\s+[\w.]+\s+IS\s+NULL\b/i, to: "", what: "the `OR … IS NULL` part was removed, so rows with a NULL are dropped", k: /null/i },
    { id: "left", re: /\bLEFT\s+(OUTER\s+)?JOIN\b/i, to: "JOIN", what: "`LEFT JOIN` became an inner `JOIN`, so rows without a match disappear", k: /left|outer|inner|no match|unmatched|without a match/i },
    { id: "dense", re: /\bDENSE_RANK\s*\(\s*\)/i, to: "ROW_NUMBER()", what: "`DENSE_RANK()` became `ROW_NUMBER()`, which breaks ties arbitrarily", k: /row_number|row number|dense|rank|tie/i },
    { id: "rank", re: /\bRANK\s*\(\s*\)/i, to: "ROW_NUMBER()", what: "`RANK()` became `ROW_NUMBER()`, which keeps only one of several tied rows", k: /row_number|row number|rank|tie/i },
    { id: "dense-rank", re: /\bDENSE_RANK\s*\(\s*\)/i, to: "RANK()", what: "`DENSE_RANK()` became `RANK()`, which leaves gaps after ties", k: /dense|rank|gap|tie/i },
    { id: "gte", re: />=/, to: ">", what: "`>=` became `>`, so the boundary value itself is excluded", k: />=|>|equal|boundary|inclusive|off.by.one/i },
    { id: "lte", re: /<=/, to: "<", what: "`<=` became `<`, so the boundary value itself is excluded", k: /<=|<|equal|boundary|inclusive|off.by.one/i },
    { id: "union", re: /\bUNION\s+ALL\b/i, to: "UNION", what: "`UNION ALL` became `UNION`, which silently removes duplicate rows", k: /union|duplicate|dedup/i },
    { id: "count-distinct", re: /\bCOUNT\s*\(\s*DISTINCT\s+/i, to: "COUNT(", what: "`COUNT(DISTINCT …)` became `COUNT(…)`, so duplicates are counted twice", k: /distinct|duplicate|twice|unique/i },
    { id: "distinct", re: /\bSELECT\s+DISTINCT\b/i, to: "SELECT", what: "`DISTINCT` was removed, so duplicate rows come back", k: /distinct|duplicate|unique/i },
    { id: "not-exists", re: /\bNOT\s+EXISTS\b/i, to: "EXISTS", what: "`NOT EXISTS` became `EXISTS`, the exact opposite set", k: /exists|opposite|not/i },
    { id: "coalesce", re: /\bCOALESCE\s*\(\s*([^,()]+?)\s*,\s*[^()]+?\)/i, to: "$1", what: "the `COALESCE(…, default)` was removed, so NULLs leak through", k: /coalesce|null|default|ifnull/i },
    { id: "intdiv", re: /(\*\s*1\.0\b|\b1\.0\s*\*|\b100\.0\b|::\s*(numeric|decimal|float)\b)/i, to: (m) => (/100\.0/.test(m) ? "100" : ""), what: "the `1.0` / cast was removed, so integer division drops the fraction", k: /integer|division|1\.0|decimal|cast|fraction|numeric|float/i },
    { id: "partition", re: /\bPARTITION\s+BY\s+[^)]*?(?=\bORDER\s+BY\b)/i, to: "", what: "`PARTITION BY` was removed, so the window runs over the whole table instead of per group", k: /partition|per group|whole table|group/i },
    { id: "frame", re: /\b(\d+)\s+PRECEDING\b/i, to: (m, n) => `${+n + 1} PRECEDING`, what: "the window frame is one row too wide (an off-by-one in `PRECEDING`)", k: /preceding|frame|off.by.one|window|one too many|\d/i },
    { id: "gt", re: /([\w)])\s*>\s*(?![=>])/, to: "$1 >= ", what: "`>` became `>=`, so rows exactly equal to the limit are now included", k: />=|>|equal|boundary|inclusive|strict|tie|same/i },
    { id: "lt", re: /([\w)])\s*<\s*(?![=>])/, to: "$1 <= ", what: "`<` became `<=`, so rows exactly equal to the limit are now included", k: /<=|<|equal|boundary|inclusive|strict|same/i },
    { id: "desc", re: /\bDESC\b/i, to: "ASC", what: "a sort direction was flipped (`DESC` became `ASC`), so it picks the wrong end", k: /desc|asc|order|direction|lowest|highest|smallest|largest|reverse/i },
    { id: "max-min", re: /\bMAX\s*\(/i, to: "MIN(", what: "`MAX(` became `MIN(`", k: /max|min/i },
    { id: "lag-lead", re: /\bLAG\s*\(/i, to: "LEAD(", what: "`LAG` became `LEAD`, so it looks at the next row instead of the previous one", k: /lag|lead|previous|next/i },
    { id: "lead-lag", re: /\bLEAD\s*\(/i, to: "LAG(", what: "`LEAD` became `LAG`, so it looks at the previous row instead of the next one", k: /lag|lead|previous|next/i },
    { id: "sum-case", re: /\bSUM\s*\(\s*CASE\b/i, to: "COUNT(CASE", what: "`SUM(CASE … THEN 1 ELSE 0 END)` became `COUNT(…)`, which counts the zeros too (COUNT counts every non-NULL value)", k: /count|sum|zero|0|non.?null/i },
    { id: "not-in", re: /\bNOT\s+IN\b/i, to: "IN", what: "`NOT IN` became `IN`, the exact opposite set", k: /not in|\bin\b|opposite/i },
    { id: "interval", re: /\bINTERVAL\s+'(\d+)/i, to: (m, n) => `INTERVAL '${+n + 1}`, what: "the INTERVAL is one unit too long (an off-by-one in the date gap)", k: /interval|day|off.by.one|gap|date|\d/i },
    { id: "plus-one", re: /([\w)])\s*\+\s*1\b(?!\.)/, to: "$1 + 2", what: "a `+ 1` became `+ 2` (an off-by-one in the comparison)", k: /\+ ?1|\+ ?2|off.by.one|one|consecutive|next/i },
    { id: "and-or", re: /(\bWHERE\b[^;]*?)\bAND\b/i, to: "$1OR", what: "an `AND` in WHERE became `OR`, so rows meeting only one condition slip in", k: /\band\b|\bor\b|both|either/i },
    { id: "having-gt", re: /\bHAVING\s+([^><=]+?)>\s*(\d+)/i, to: (m, a, n) => `HAVING ${a}>= ${n}`, what: "the HAVING threshold `>` became `>=`, so groups exactly at the limit slip in", k: />=|>|equal|boundary|threshold|having/i },
  ];
  function mutants(sql) {
    const out = [];
    MUTATIONS.forEach((m) => {
      if (!m.re.test(sql)) return;
      const bug = sql.replace(m.re, m.to);
      if (bug !== sql && !out.some((x) => x.sql === bug)) out.push({ id: m.id, sql: bug, what: m.what });
    });
    return out;
  }
  const mutationKey = (id) => (MUTATIONS.find((m) => m.id === id) || {}).k;
  // the mutants that really break (checked like a learner's query), subtle ones first
  async function bugPuzzles(args) {
    const { id, refs, seed } = args;
    if (!seed || !refs || !refs.length) return { list: [] };
    const list = [];
    for (const m of mutants(refs[0]).slice(0, 8)) {
      const r = await check({ id, sql: m.sql, refs, seed, task: args.task || "" });
      if (!r.ran || r.error || r.ok) continue;
      const bad = (r.variants || []).filter((v) => !v.ok);
      list.push({ id: m.id, sql: m.sql, what: m.what, subtle: !!r.base.ok, breaks: r.base.ok ? (bad[0] ? bad[0].label : "an edge case") : "the sample data itself",
        example: r.base.ok ? r.example || null : { label: "the sample data", data: null, mine: r.base.mine, expect: r.base.expect } });
    }
    list.sort((a, b) => b.subtle - a.subtle);
    return { list };
  }

  /* ---------------- "one change fixes it": search single-token repairs of the learner's query ---------------- */
  // `to` returns one or more replacements for the matched text
  const REPAIRS = [
    { id: "eq-null", re: /(?<![<>!])=\s*NULL\b/gi, to: () => "IS NULL", area: "the NULL check", what: "`= NULL` is never true: it should be `IS NULL`" },
    { id: "ne-null", re: /(<>|!=)\s*NULL\b/gi, to: () => "IS NOT NULL", area: "the NULL check", what: "`<> NULL` is never true: it should be `IS NOT NULL`" },
    { id: "inner-left", re: /\b(?:INNER\s+)?JOIN\b/gi, skip: /\b(LEFT|RIGHT|FULL|CROSS|OUTER|NATURAL)\s+$/i, to: () => "LEFT JOIN", area: "the JOIN", what: "this needs a `LEFT JOIN`: an inner `JOIN` drops the rows that have no match" },
    { id: "left-inner", re: /\bLEFT\s+(?:OUTER\s+)?JOIN\b/gi, to: () => "JOIN", area: "the JOIN", what: "this needs an inner `JOIN`: the `LEFT JOIN` keeps rows that have no match" },
    { id: "rownum", re: /\bROW_NUMBER\s*\(\s*\)/gi, to: () => ["DENSE_RANK()", "RANK()"], area: "the ranking function", what: "`ROW_NUMBER()` breaks ties arbitrarily: tied rows need the same rank" },
    { id: "rank", re: /(?<!_)\bRANK\s*\(\s*\)/gi, to: () => ["DENSE_RANK()", "ROW_NUMBER()"], area: "the ranking function", what: "the ranking function treats ties differently from what the problem needs" },
    { id: "dense", re: /\bDENSE_RANK\s*\(\s*\)/gi, to: () => ["RANK()", "ROW_NUMBER()"], area: "the ranking function", what: "the ranking function treats ties differently from what the problem needs" },
    { id: "gt", re: /(?<![<>!=])>(?![=>])/g, to: () => ">=", area: "the comparison", what: "the boundary value itself must be included: `>=`, not `>`" },
    { id: "gte", re: />=/g, to: () => ">", area: "the comparison", what: "the boundary value itself must be excluded: `>`, not `>=`" },
    { id: "lt", re: /(?<![<>!=])<(?![=>])/g, to: () => "<=", area: "the comparison", what: "the boundary value itself must be included: `<=`, not `<`" },
    { id: "lte", re: /<=/g, to: () => "<", area: "the comparison", what: "the boundary value itself must be excluded: `<`, not `<=`" },
    { id: "union-all", re: /\bUNION\b(?!\s+ALL\b)/gi, to: () => "UNION ALL", area: "how the parts are combined", what: "`UNION` removes duplicate rows that should stay: use `UNION ALL`" },
    { id: "union", re: /\bUNION\s+ALL\b/gi, to: () => "UNION", area: "how the parts are combined", what: "`UNION ALL` keeps duplicates that should be removed: use `UNION`" },
    { id: "count-distinct", re: /\bCOUNT\s*\(\s*(?!DISTINCT\b|\*)/gi, to: () => "COUNT(DISTINCT ", area: "what gets counted", what: "duplicates are counted more than once: count `DISTINCT` values" },
    { id: "count-plain", re: /\bCOUNT\s*\(\s*DISTINCT\s+/gi, to: () => "COUNT(", area: "what gets counted", what: "every row should be counted here, not distinct values" },
    { id: "count-star", re: /\bCOUNT\s*\(\s*(?!\*|DISTINCT\b)[\w.]+\s*\)/gi, to: () => "COUNT(*)", area: "what gets counted", what: "`COUNT(column)` skips NULLs: `COUNT(*)` counts every row" },
    { id: "add-distinct", re: /\bSELECT\s+(?!DISTINCT\b)/gi, to: () => "SELECT DISTINCT ", area: "duplicates in the output", what: "the result has duplicate rows: it needs `SELECT DISTINCT`" },
    { id: "rm-distinct", re: /\bSELECT\s+DISTINCT\s+/gi, to: () => "SELECT ", area: "duplicates in the output", what: "`DISTINCT` removes rows that should stay" },
    { id: "desc", re: /\bDESC\b/gi, to: () => "ASC", area: "the sort order", what: "the sort direction is flipped" },
    { id: "asc", re: /\bASC\b/gi, to: () => "DESC", area: "the sort order", what: "the sort direction is flipped" },
    { id: "add-desc", re: /\bORDER\s+BY\s+[\w.]+(?:\s*\([^()]*\))?(?!\s*(?:ASC|DESC)\b)/gi, to: (m) => m + " DESC", area: "the sort order", what: "it sorts the wrong way: it needs `DESC`" },
    { id: "min-max", re: /\bMIN\s*\(/gi, to: () => "MAX(", area: "the aggregate", what: "`MIN` should be `MAX`" },
    { id: "max-min", re: /\bMAX\s*\(/gi, to: () => "MIN(", area: "the aggregate", what: "`MAX` should be `MIN`" },
    { id: "lag-lead", re: /\bLAG\s*\(/gi, to: () => "LEAD(", area: "LAG / LEAD", what: "it looks at the wrong neighbouring row: `LEAD`, not `LAG`" },
    { id: "lead-lag", re: /\bLEAD\s*\(/gi, to: () => "LAG(", area: "LAG / LEAD", what: "it looks at the wrong neighbouring row: `LAG`, not `LEAD`" },
    { id: "not-in", re: /\bNOT\s+IN\b/gi, to: () => "IN", area: "the subquery condition", what: "the condition is inverted: `IN`, not `NOT IN`" },
    { id: "in", re: /\bIN\s*\(/gi, skip: /\bNOT\s+$/i, to: () => "NOT IN (", area: "the subquery condition", what: "the condition is inverted: `NOT IN`, not `IN`" },
    { id: "not-exists", re: /\bNOT\s+EXISTS\b/gi, to: () => "EXISTS", area: "the subquery condition", what: "the condition is inverted: `EXISTS`, not `NOT EXISTS`" },
    { id: "exists", re: /\bEXISTS\b/gi, skip: /\bNOT\s+$/i, to: () => "NOT EXISTS", area: "the subquery condition", what: "the condition is inverted: `NOT EXISTS`, not `EXISTS`" },
    { id: "and-or", re: /\bAND\b/gi, skip: /\bBETWEEN\s+\S+\s+$/i, to: () => "OR", area: "how the conditions combine", what: "the conditions should be joined with `OR`, not `AND`" },
    { id: "or-and", re: /\bOR\b/gi, to: () => "AND", area: "how the conditions combine", what: "the conditions should be joined with `AND`, not `OR`" },
    { id: "int-div", re: /(?<![\w.*])([\w.]+(?:\s*\([^()]*\))?)\s*\/\s*(?=[\w(])/gi, to: (m, a) => `${a} * 1.0 / `, area: "the division", what: "integer division drops the fraction: multiply by `1.0` first" },
    { id: "or-null", raw: true, re: /(?<![\w.])([A-Za-z_][\w.]*)\s*(<>|!=|NOT\s+IN\s*\([^()]*\))\s*('[^']*'|-?\d+(?:\.\d+)?|[A-Za-z_][\w.]*)?/gi, skip: /\bIS\s+$/i, to: (m, col) => `(${m.trim()} OR ${col} IS NULL)`, area: "NULL handling", what: "rows where the column is NULL are dropped: `<>` and `NOT IN` are never true for NULL, so add `OR … IS NULL`" },
    { id: "coalesce", re: /\b(?:SUM|AVG|MAX|MIN|COUNT)\s*\([^()]*\)/gi, skip: /\bCOALESCE\s*\(\s*$/i, to: (m) => `COALESCE(${m}, 0)`, area: "NULL handling", what: "an aggregate over no rows gives NULL: wrap it in `COALESCE(…, 0)`" },
    { id: "sum-case", re: /\bCOUNT\s*\(\s*CASE\b/gi, to: () => "SUM(CASE", area: "how the conditions are counted", what: "`COUNT(CASE … ELSE 0 END)` counts the zeros too: use `SUM`" },
    { id: "plus-n", re: /([+-])\s*(\d+)\b(?!\s*(?:PRECEDING|FOLLOWING|\.))/g, to: (m, op, n) => [`${op} ${+n + 1}`, +n > 1 ? `${op} ${+n - 1}` : null].filter(Boolean), area: "the arithmetic", what: "the number is off by one" },
    { id: "frame", re: /\b(\d+)\s+PRECEDING\b/gi, to: (m, n) => [`${+n - 1} PRECEDING`, `${+n + 1} PRECEDING`].filter((x) => !/^-/.test(x)), area: "the window frame", what: "the window frame is off by one row" },
    { id: "interval", raw: true, re: /\bINTERVAL\s*'(\d+)/gi, to: (m, n) => [`INTERVAL '${+n - 1}`, `INTERVAL '${+n + 1}`], area: "the date arithmetic", what: "the INTERVAL is off by one" },
  ];
  // blank out string literals and comments, so repairs never edit inside them
  const maskSQL = (sql) => sql.replace(/'(?:[^']|'')*'|"[^"]*"|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => " ".repeat(m.length));
  function repairs(sql, max, cols) {
    const masked = maskSQL(sql), out = [], seen = new Set([sql]);
    // a window with no PARTITION BY: try restarting it per each column of the data
    let mw; const reW = /\bOVER\s*\(\s*(?!PARTITION\b)/gi;
    while ((mw = reW.exec(masked))) {
      const at = mw.index + mw[0].length;
      (cols || []).forEach((c) => {
        const fixed = sql.slice(0, at) + `PARTITION BY ${c} ` + sql.slice(at);
        if (seen.has(fixed)) return;
        seen.add(fixed);
        out.push({ id: "partition", area: "the window (OVER …)", what: `the window runs over the whole table: it needs \`PARTITION BY ${c}\` to restart for each ${c}`, at, len: 0, rep: `PARTITION BY ${c} `, sql: fixed, late: true });
      });
    }
    for (const r of REPAIRS) {
      r.re.lastIndex = 0;
      const src = r.raw ? sql : masked;
      let m;
      while ((m = r.re.exec(src))) {
        if (!m[0].length) { r.re.lastIndex++; continue; }
        if (r.skip && r.skip.test(src.slice(Math.max(0, m.index - 40), m.index))) continue;
        const orig = sql.slice(m.index, m.index + m[0].length);
        const groups = m.slice(1).map((g, i) => (g == null ? g : sql.substr(m.index + m[0].indexOf(g), g.length)));
        [].concat(r.to(orig, ...groups)).forEach((rep) => {
          const fixed = sql.slice(0, m.index) + rep + sql.slice(m.index + m[0].length);
          if (seen.has(fixed)) return;
          seen.add(fixed);
          out.push({ id: r.id, area: r.area, what: r.what, at: m.index, len: m[0].length, rep, sql: fixed });
        });
      }
    }
    // token swaps first, then the (many) PARTITION BY guesses
    out.sort((a, b) => (a.late ? 1 : 0) - (b.late ? 1 : 0));
    return out.slice(0, max || 60);
  }
  // fast pass/fail: sample data first (most candidates fail there), then every edge case
  async function passesAll(id, seed, refs, sql) {
    const S = LAB().sameResult, V = await validVariants(id, seed, refs, 10);
    const mine = await runMine(seed, sql);
    if (mine.err || !S(mine.res, V.base)) return false;
    for (const v of V.list) { const r = await runMine(v.seed, mine.sql); if (r.err || !S(r.res, v.expect)) return false; }
    return true;
  }
  async function oneFix(args) {
    const { id, sql, refs, seed } = args, t0 = Date.now(), budget = args.budget || 4000;
    if (!seed || !refs || !refs.length || !sql) return { fix: null };
    const cols = [...new Set(seed.tables.flatMap((t) => t.cols.map((c) => c[0])))];
    const cands = repairs(sql, 60, cols);
    let tried = 0;
    for (const c of cands) {
      if (Date.now() - t0 > budget) return { fix: null, tried, total: cands.length, ms: Date.now() - t0, outOfTime: true };
      tried++;
      if (!(await passesAll(id, seed, refs, c.sql))) continue;
      const ls = sql.slice(0, c.at).split("\n").length, lines = sql.split("\n"), fl = c.sql.split("\n");
      return { fix: { id: c.id, area: c.area, what: c.what, line: ls, lines: lines.length, before: lines[ls - 1].trim(), after: (fl[ls - 1] || "").trim(), token: c.len ? sql.substr(c.at, c.len) : "", rep: c.rep, insert: !c.len, sql: c.sql }, tried, total: cands.length, ms: Date.now() - t0 };
    }
    return { fix: null, tried, total: cands.length, ms: Date.now() - t0 };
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
    out.ranSql = mine.sql;
    const V = await validVariants(id, seed, refs, 10);
    const S = LAB().sameResult;
    out.base = { ok: S(mine.res, V.base), mineRows: mine.res.rows.length, mineCols: mine.res.cols.length, expRows: V.base.rows.length, expCols: V.base.cols.length, mine: trim(mine.res), expect: trim(V.base) };
    out.colsNote = colsNote(mine.res, V.base);
    if (!out.base.ok && mine.res.cols.length === V.base.cols.length) Object.assign(out.base, rowDiff(mine.res, V.base));
    if (!out.base.ok && !out.colsNote) out.valueDiff = valueDiff(mine.res, V.base);
    if (!out.base.ok && out.base.extraN && !out.colsNote) { try { out.extraTrace = await extraTrace(mine.sql, seed, mine.res, out.base.extra, V.base); } catch (e) { out.extraTrace = null; } }
    if (!out.base.ok && out.base.missingN && !(out.extraTrace && out.extraTrace.type === "fanout")) { try { out.journey = await journey(mine.sql, seed, out.base.missing, out.base.extra); } catch (e) { out.journey = null; } }
    out.variants = [];
    for (const v of V.list) {
      const r = await runMine(v.seed, mine.sql);
      const ok = !r.err && S(r.res, v.expect);
      out.variants.push({ kind: v.kind, label: v.label, ok, err: r.err || null, mineRows: r.res ? r.res.rows.length : null, expRows: v.expect.rows.length });
      if (!ok && !out.example) {
        const t = v.seed.tables[v.table];
        out.example = { label: v.label, data: t ? { name: t.name, cols: t.cols.map((c) => c[0]), rows: t.rows.slice(0, 8), more: Math.max(0, t.rows.length - 8) } : null, mine: r.res ? trim(r.res) : null, expect: trim(v.expect), err: r.err || null };
      }
    }
    out.confidence = V.refsAgree >= 2 ? "high" : "medium";
    out.ok = out.base.ok && out.variants.every((v) => v.ok);
    const compat = mine.sql !== sql;
    out.trace = await trace(mine.sql, seed, 3000);
    out.plan = await explainPlan(mine.sql, seed, compat);
    out.perf = perfReview(sql, seed, out.plan);
    out.indexes = indexIdeas(sql, seed);
    out.tech = [...techniques(sql)];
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
      if (r.journey) L.push(`Row tracker: the expected value '${r.journey.needle}' is in the input data, but ${r.journey.drop.kind === "later" ? `it survives the FROM/JOIN/WHERE steps and is lost later (${r.journey.drop.title})` : `the ${r.journey.drop.title} step${r.journey.drop.sec && r.journey.drop.sec !== "Input" ? ` in ${r.journey.drop.sec}` : ""} drops it (${r.journey.drop.cond})`}.`);
      if (r.valueDiff && r.valueDiff.kind !== "other") L.push(`Value check: in column ${r.valueDiff.col} the learner's numbers differ from the expected ones in a pattern: ${r.valueDiff.kind}${r.valueDiff.x ? " x" + r.valueDiff.x : ""} (e.g. ${r.valueDiff.ex.map((e) => `${e.key ? e.key + ": " : ""}${e.mine} vs expected ${e.exp}`).join("; ")}).`);
      if (r.extraTrace) L.push(r.extraTrace.type === "fanout" ? `Row tracker (extra/wrong rows): for ${r.extraTrace.key}, ${r.extraTrace.fan.title} produces ${r.extraTrace.fan.n} rows though no single input table has more than ${r.extraTrace.fan.maxIn}: the JOIN fans out (one row matches several), so aggregates over it double count.` : `Row tracker (extra rows): ${r.extraTrace.key} should not be in the answer at all, but ${r.extraTrace.where ? `it passes WHERE ${r.extraTrace.where}` : "no WHERE condition removes it"}.`);
      if (r.trace && r.trace.length) L.push("How the learner's query ran on the sample data, step by step: " + r.trace.filter((t) => t.note).map((t) => `${t.sec && t.sec !== "Input" ? t.sec + " › " : ""}${t.title}: ${t.note}`).join(" → "));
      if (r.example && r.example.mine) L.push(`Example of the failing edge case (${r.example.label}): expected ${r.example.expect.rows.length} row(s) ${r.example.expect.rows.slice(0, 3).map((x) => "(" + x.join(", ") + ")").join(" ")}, the learner's query gave ${r.example.mine.rows.length} row(s) ${r.example.mine.rows.slice(0, 3).map((x) => "(" + x.join(", ") + ")").join(" ")}.`);
    } else if (r.note) L.push(r.note);
    r.lint.forEach((l) => L.push("Possible trap: " + l.msg.replace(/`/g, "")));
    return L.join("\n");
  }

  // performance notes as text for the model
  function perfText(r) {
    if (!r) return "";
    const L = [];
    (r.perf || []).forEach((p) => L.push("Performance: " + p.msg.replace(/[`*]/g, "")));
    (r.indexes || []).forEach((x) => L.push(`Index idea: ${x.sql} (${x.why})`));
    if (r.plan) L.push("EXPLAIN plan:\n" + r.plan.split("\n").slice(0, 14).join("\n"));
    return L.join("\n");
  }

  const api = { check, expected, journey, extraTrace, valueDiff, mutants, bugPuzzles, mutationKey, repairs, oneFix, REPAIRS, lint, variants, validVariants, shim, explainError, factsText, perfText, runMine, skeleton, techniques, techName, TECH, perfReview, indexIdeas, trace, COMPAT_SQL, _cache: cache };
  root.SQLM_CHECK = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
