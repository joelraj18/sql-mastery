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
CREATE OR REPLACE FUNCTION compat."left"(a date, n int) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT pg_catalog.left(a::text, n)';
CREATE OR REPLACE FUNCTION compat."left"(a timestamp, n int) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT pg_catalog.left(a::text, n)';
CREATE OR REPLACE FUNCTION compat."right"(a date, n int) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT pg_catalog.right(a::text, n)';
CREATE OR REPLACE FUNCTION compat."substring"(a date, f int, n int) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT pg_catalog.substr(a::text, f, n)';
CREATE OR REPLACE FUNCTION compat."substring"(a timestamp, f int, n int) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT pg_catalog.substr(a::text, f, n)';
CREATE OR REPLACE FUNCTION compat.round(a double precision, d int) RETURNS numeric LANGUAGE sql IMMUTABLE AS 'SELECT round(a::numeric, d)';
CREATE OR REPLACE FUNCTION compat.bsum_sf(s bigint, b boolean) RETURNS bigint LANGUAGE sql IMMUTABLE AS 'SELECT CASE WHEN b IS NULL THEN s ELSE COALESCE(s, 0) + b::int END';
CREATE OR REPLACE AGGREGATE compat.sum(boolean) (SFUNC = compat.bsum_sf, STYPE = bigint);
CREATE OR REPLACE FUNCTION compat.bavg_sf(s bigint[], b boolean) RETURNS bigint[] LANGUAGE sql IMMUTABLE AS 'SELECT CASE WHEN b IS NULL THEN s ELSE ARRAY[s[1] + b::int, s[2] + 1] END';
CREATE OR REPLACE FUNCTION compat.bavg_ff(s bigint[]) RETURNS numeric LANGUAGE sql IMMUTABLE AS 'SELECT CASE WHEN s[2] = 0 THEN NULL ELSE s[1]::numeric / s[2] END';
CREATE OR REPLACE AGGREGATE compat.avg(boolean) (SFUNC = compat.bavg_sf, STYPE = bigint[], FINALFUNC = compat.bavg_ff, INITCOND = '{0,0}');
SET search_path TO public, compat;`;

  // MySQL / SQL Server → PostgreSQL. Paren-aware, so nested calls and arguments survive.
  const maskQ = (sql) => sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => " ".repeat(m.length));
  function closeParen(m, open) {
    let d = 0;
    for (let i = open; i < m.length; i++) { if (m[i] === "(") d++; else if (m[i] === ")" && --d === 0) return i; }
    return -1;
  }
  function topSplit(text, sep) { // split on a top-level separator (comma) outside strings/parens
    const m = maskQ(text), out = [];
    let d = 0, a = 0;
    for (let i = 0; i < m.length; i++) { if (m[i] === "(") d++; else if (m[i] === ")") d--; else if (!d && m[i] === sep) { out.push(text.slice(a, i).trim()); a = i + 1; } }
    out.push(text.slice(a).trim());
    return out;
  }
  // end of a clause list starting at i (masked text): a closing paren, ; or the next clause keyword at depth 0
  function clauseEnd(m, i, stop) {
    let d = 0;
    const kw = stop || /^(LIMIT|OFFSET|FETCH|UNION|INTERSECT|EXCEPT|ROWS|RANGE|GROUPS|WINDOW|FOR|HAVING|ORDER|SELECT|FROM|WHERE|QUALIFY)\b/i;
    for (let j = i; j < m.length; j++) {
      const c = m[j];
      if (c === "(") d++;
      else if (c === ")") { if (d === 0) return j; d--; }
      else if (c === ";" && d === 0) return j;
      else if (d === 0 && /\w/.test(c) && !/\w/.test(m[j - 1] || "") && kw.test(m.slice(j, j + 9))) return j;
    }
    return m.length;
  }
  // the same query with NULLs sorted the other way round in every ORDER BY (MySQL / SQL Server order:
  // NULLs first ascending, last descending): an answer that changes depends on the database
  function nullsFlip(sql) {
    const m = maskQ(sql), at = [];
    const re = /\bORDER\s+BY\b/gi;
    let x;
    while ((x = re.exec(m))) {
      const a = x.index + x[0].length, e = clauseEnd(m, a);
      let d = 0, st = a;
      for (let j = a; j <= e; j++) {
        const c = j < e ? m[j] : ",";
        if (c === "(") d++; else if (c === ")") d--;
        else if (c === "," && d === 0) {
          const item = m.slice(st, j);
          if (!/\bNULLS\s+(FIRST|LAST)\s*$/i.test(item) && item.trim()) at.push([st + item.replace(/\s+$/, "").length, /\bDESC\s*$/i.test(item) ? " NULLS LAST" : " NULLS FIRST"]);
          st = j + 1;
        }
      }
    }
    at.sort((p, q) => q[0] - p[0]);
    let out = sql;
    for (const [i, t] of at) out = out.slice(0, i) + t + out.slice(i);
    return out;
  }
  // columns the query groups or partitions by
  function groupCols(sql) {
    const m = maskQ(sql), out = new Set();
    const re = /\b(GROUP|PARTITION)\s+BY\b/gi;
    let x;
    while ((x = re.exec(m))) {
      const a = x.index + x[0].length, e = clauseEnd(m, a);
      (sql.slice(a, e).match(/[A-Za-z_]\w*/g) || []).forEach((w) => out.add(w.toLowerCase()));
    }
    return out;
  }
  // rewrite every NAME( … ) call, innermost/rightmost first; fn(args, inner) returns the replacement or null to keep it
  function calls(s, name, fn) {
    const re = new RegExp("(^|[^\\w.\"])(" + name + ")\\s*\\(", "gi");
    const hits = [];
    let x;
    const m0 = maskQ(s);
    while ((x = re.exec(m0))) hits.push(x.index + x[1].length);
    for (let k = hits.length - 1; k >= 0; k--) {
      const at = hits[k], m = maskQ(s), open = m.indexOf("(", at), close = closeParen(m, open);
      if (open < 0 || close < 0) continue;
      const inner = s.slice(open + 1, close), r = fn(topSplit(inner, ","), inner);
      if (r != null) s = s.slice(0, at) + r + s.slice(close + 1);
    }
    return s;
  }
  const UNIT = { year: "year", yy: "year", yyyy: "year", quarter: "quarter", qq: "quarter", q: "quarter", month: "month", mm: "month", m: "month", week: "week", wk: "week", ww: "week", iso_week: "week", isowk: "week", isoww: "week", day: "day", dd: "day", d: "day", dayofyear: "day", dy: "day", y: "day", weekday: "day", dw: "day", hour: "hour", hh: "hour", minute: "minute", mi: "minute", n: "minute", second: "second", ss: "second", s: "second" };
  const unitOf = (u) => UNIT[String(u || "").replace(/['"]/g, "").trim().toLowerCase()];
  const ts = (x) => `CAST(${x} AS timestamp)`;
  const MYFMT = { Y: "YYYY", y: "YY", m: "MM", c: "FMMM", d: "DD", e: "FMDD", b: "Mon", M: "FMMonth", H: "HH24", k: "FMHH24", h: "HH12", I: "HH12", i: "MI", s: "SS", S: "SS", p: "AM", W: "FMDay", a: "Dy", j: "DDD", "%": "%" };
  const myFmt = (f) => f.replace(/%([A-Za-z%])/g, (m, k) => MYFMT[k] || m);
  const netFmt = (f) => f.replace(/yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|ss|tt/g, (t) => ({ yyyy: "YYYY", yy: "YY", MMMM: "FMMonth", MMM: "Mon", MM: "MM", M: "FMMM", dddd: "FMDay", ddd: "Dy", dd: "DD", d: "FMDD", HH: "HH24", H: "FMHH24", hh: "HH12", h: "FMHH12", mm: "MI", ss: "SS", tt: "AM" })[t]);
  const lit = (a) => /^'(?:[^']|'')*'$/.test(a.trim());
  function shim(sql, dialect) {
    const notes = [];
    let s = sql;
    const note = (n) => { if (n && !notes.includes(n)) notes.push(n); };
    const rep = (re, to, n) => { const m = maskQ(s); if (re.test(m) || (re.lastIndex = 0, re.test(s))) { const before = s; s = s.replace(re, to); if (s !== before) note(n); } re.lastIndex = 0; };
    const fn = (name, f, n) => { const before = s; s = calls(s, name, f); if (s !== before) note(n); };
    // identifiers: keep the case of an output alias (`Cancellation Rate`), fold the rest like PostgreSQL does
    rep(/(\bAS\s+)`([^`]+)`/gi, (m, a, id) => a + '"' + id + '"', "backtick identifiers");
    rep(/`([^`]+)`/g, (m, id) => '"' + id.toLowerCase() + '"', "backtick identifiers");
    rep(/(\bAS\s+)\[([^\]]+)\]/gi, (m, a, id) => a + '"' + id + '"', "[bracket] identifiers");
    if (!/\bLIKE\s+'[^']*\[/i.test(s)) rep(/\[([A-Za-z_][A-Za-z0-9_ ]*)\]/g, (m, id) => '"' + id.toLowerCase() + '"', "[bracket] identifiers");
    else s = s.replace(/'(?:[^']|'')*'|\[([A-Za-z_][A-Za-z0-9_ ]*)\]/g, (m, id) => (id ? '"' + id.toLowerCase() + '"' : m));
    rep(/\bLIMIT\s+(\d+)\s*,\s*(\d+)/gi, "LIMIT $2 OFFSET $1", "LIMIT a, b");
    rep(/\bINTERVAL\s+(-?\d+)\s+(DAY|MONTH|YEAR|HOUR|MINUTE|SECOND|WEEK|QUARTER)S?\b/gi, "INTERVAL '$1 $2'", "INTERVAL n DAY");
    rep(/\bINTERVAL\s+([A-Za-z_]\w*\s*\([^()]*\)(?:\s+OVER\s*\([^()]*\))?|[A-Za-z_][\w.]*)\s+(DAY|MONTH|YEAR|HOUR|MINUTE|SECOND|WEEK)S?\b/gi, "(($1) * INTERVAL '1 $2')", "INTERVAL expr DAY");
    rep(/<=>/g, " IS NOT DISTINCT FROM ", "<=> (null-safe =)");
    // MySQL REGEXP/RLIKE follow the column's collation: case-insensitive by default; BINARY makes it case-sensitive
    rep(/\b(NOT\s+)?(?:REGEXP|RLIKE)\s+BINARY\b/gi, (m, not) => (not ? " !~ " : " ~ "), "REGEXP BINARY");
    rep(/\b(NOT\s+)?(?:REGEXP|RLIKE)\b(?!_)/gi, (m, not) => (not ? " !~* " : " ~* "), "REGEXP (case-insensitive, like MySQL's default collation)");
    rep(/('\d{4}-\d{2}-\d{2}(?:[ T][\d:.]+)?')(\s*[-+]\s*(?:INTERVAL\b|\(\())/g, "CAST($1 AS timestamp)$2", null);
    rep(/\b(UCASE|LCASE)\s*\(/gi, (m, f) => (/^u/i.test(f) ? "UPPER(" : "LOWER("), "UCASE/LCASE");
    rep(/\b(SUBSTR|MID)\s*\(/gi, "SUBSTRING(", null);
    rep(/\bAS\s+(?:UN)?SIGNED(\s+INTEGER)?\b/gi, "AS int", "CAST AS SIGNED");
    rep(/\bAS\s+(?:DATETIME2?|SMALLDATETIME)\b/gi, "AS timestamp", "DATETIME");
    rep(/\bAS\s+NVARCHAR\b/gi, "AS varchar", null);
    rep(/\bCOLLATE\s+(?:"[^"]+"|\w*(?:_C[SI]_A[SI]|utf8\w*|_bin)\w*)/gi, "", "COLLATE (dropped; PostgreSQL compares case-sensitively)");
    rep(/\bCROSS\s+APPLY\b/gi, "CROSS JOIN LATERAL", "CROSS APPLY");
    rep(/\b(ISNULL|NVL)\s*\(/gi, "COALESCE(", "ISNULL()");
    // SQL Server LIKE '[a-z]%' character classes → SIMILAR TO
    rep(/\b(NOT\s+)?LIKE\s+('(?:[^']|'')*\[(?:[^']|'')*')/gi, (m, not, pat) => `${not || ""}SIMILAR TO ${pat.replace(/[|*+?{}()]/g, "\\$&")}`, "LIKE '[…]' patterns");
    // date and time functions
    fn("DATEADD", (a) => a.length === 3 && unitOf(a[0]) ? `(${ts(a[2])} + (${a[1]}) * INTERVAL '${/^q/i.test(a[0]) ? "3 month" : "1 " + unitOf(a[0])}')` : null, "DATEADD");
    fn("DATEDIFF", (a) => {
      if (a.length === 2) return `(CAST(${a[0]} AS date) - CAST(${a[1]} AS date))`;
      const u = a.length === 3 && unitOf(a[0]);
      if (!u) return null;
      const A = ts(a[1]), B = ts(a[2]);
      if (u === "year") return `(EXTRACT(YEAR FROM ${B}) - EXTRACT(YEAR FROM ${A}))::int`;
      if (u === "quarter") return `((EXTRACT(YEAR FROM ${B}) - EXTRACT(YEAR FROM ${A})) * 4 + EXTRACT(QUARTER FROM ${B}) - EXTRACT(QUARTER FROM ${A}))::int`;
      if (u === "month") return `((EXTRACT(YEAR FROM ${B}) - EXTRACT(YEAR FROM ${A})) * 12 + EXTRACT(MONTH FROM ${B}) - EXTRACT(MONTH FROM ${A}))::int`;
      if (u === "week") return `((CAST(date_trunc('week', ${B} + INTERVAL '1 day') AS date) - CAST(date_trunc('week', ${A} + INTERVAL '1 day') AS date)) / 7)`;
      if (u === "day") return `(CAST(${B} AS date) - CAST(${A} AS date))`;
      const sec = { hour: 3600, minute: 60, second: 1 }[u];
      return `(EXTRACT(EPOCH FROM (date_trunc('${u}', ${B}) - date_trunc('${u}', ${A}))) / ${sec})::bigint`;
    }, "DATEDIFF");
    fn("TIMESTAMPDIFF", (a) => {
      const u = a.length === 3 && unitOf(a[0]);
      if (!u) return null;
      const A = ts(a[1]), B = ts(a[2]);
      if (u === "year") return `EXTRACT(YEAR FROM age(${B}, ${A}))::int`;
      if (u === "month" || u === "quarter") return `((EXTRACT(YEAR FROM age(${B}, ${A})) * 12 + EXTRACT(MONTH FROM age(${B}, ${A})))${u === "quarter" ? " / 3" : ""})::int`;
      const sec = { week: 604800, day: 86400, hour: 3600, minute: 60, second: 1 }[u];
      return `TRUNC(EXTRACT(EPOCH FROM (${B} - ${A})) / ${sec})::bigint`;
    }, "TIMESTAMPDIFF");
    fn("DATEPART", (a) => {
      const k = String(a[0] || "").toLowerCase().replace(/['"]/g, ""), f = { weekday: "dow", dw: "dow", dayofyear: "doy", dy: "doy", y: "doy", iso_week: "week", isowk: "week", isoww: "week" }[k] || unitOf(k);
      return a.length === 2 && f ? `(CAST(EXTRACT(${f} FROM ${ts(a[1])}) AS int)${f === "dow" ? " + 1" : ""})` : null;
    }, "DATEPART");
    fn("DATENAME", (a) => a.length === 2 && /^(month|mm|m)$/i.test(a[0]) ? `to_char(${ts(a[1])}, 'FMMonth')` : a.length === 2 && /^(weekday|dw)$/i.test(a[0]) ? `to_char(${ts(a[1])}, 'FMDay')` : null, "DATENAME");
    fn("DATETRUNC", (a) => a.length === 2 && unitOf(a[0]) ? `date_trunc('${unitOf(a[0])}', ${ts(a[1])})` : null, "DATETRUNC");
    fn("EOMONTH", (a) => a.length === 1 ? `CAST(date_trunc('month', ${ts(a[0])}) + INTERVAL '1 month - 1 day' AS date)` : null, "EOMONTH");
    fn("LAST_DAY", (a) => a.length === 1 ? `CAST(date_trunc('month', ${ts(a[0])}) + INTERVAL '1 month - 1 day' AS date)` : null, "LAST_DAY");
    fn("WEEKDAY", (a) => a.length === 1 ? `(CAST(EXTRACT(ISODOW FROM ${ts(a[0])}) AS int) - 1)` : null, "WEEKDAY");
    fn("DAYOFWEEK", (a) => a.length === 1 ? `(CAST(EXTRACT(DOW FROM ${ts(a[0])}) AS int) + 1)` : null, "DAYOFWEEK");
    fn("DAYOFMONTH", (a) => a.length === 1 ? `CAST(EXTRACT(DAY FROM ${ts(a[0])}) AS int)` : null, null);
    fn("QUARTER", (a) => a.length === 1 ? `CAST(EXTRACT(QUARTER FROM ${ts(a[0])}) AS int)` : null, null);
    fn("DAYNAME", (a) => a.length === 1 ? `to_char(${ts(a[0])}, 'FMDay')` : null, null);
    fn("MONTHNAME", (a) => a.length === 1 ? `to_char(${ts(a[0])}, 'FMMonth')` : null, null);
    fn("DATE_FORMAT", (a) => a.length === 2 && lit(a[1]) ? `to_char(${ts(a[0])}, ${myFmt(a[1])})` : null, "DATE_FORMAT");
    fn("FORMAT", (a) => a.length === 2 && lit(a[1]) && /[yMdHhms]/.test(a[1]) ? `to_char(${ts(a[0])}, ${netFmt(a[1])})` : null, "FORMAT(date, …)");
    // other functions
    fn("TRUNCATE", (a) => a.length === 2 ? `TRUNC(${a[0]}, ${a[1]})` : null, "TRUNCATE(x, d)");
    fn("ADDDATE", (a) => a.length === 2 ? (/^\(?\s*INTERVAL\b/i.test(a[1]) ? `(${ts(a[0])} + ${a[1]})` : `(CAST(${a[0]} AS date) + (${a[1]}))`) : null, "ADDDATE");
    fn("SUBDATE", (a) => a.length === 2 ? (/^\(?\s*INTERVAL\b/i.test(a[1]) ? `(${ts(a[0])} - ${a[1]})` : `(CAST(${a[0]} AS date) - (${a[1]}))`) : null, "SUBDATE");
    fn("IIF", (a) => a.length === 3 ? `(CASE WHEN ${a[0]} THEN ${a[1]} ELSE ${a[2]} END)` : null, "IIF()");
    fn("IF", (a) => a.length === 3 ? `(CASE WHEN ${a[0]} THEN ${a[1]} ELSE ${a[2]} END)` : null, null);
    fn("CHARINDEX", (a) => a.length === 2 ? `POSITION(${a[0]} IN ${a[1]})` : null, "CHARINDEX");
    fn("LOCATE", (a) => a.length === 2 ? `POSITION(${a[0]} IN ${a[1]})` : null, "LOCATE");
    fn("INSTR", (a) => a.length === 2 ? `POSITION(${a[1]} IN ${a[0]})` : null, "INSTR");
    fn("SUBSTRING_INDEX", (a) => {
      if (a.length !== 3 || !/^-?\d+$/.test(a[2])) return null;
      const n = +a[2], arr = `string_to_array(${a[0]}, ${a[1]})`;
      return n > 0 ? `array_to_string((${arr})[1:${n}], ${a[1]})` : `array_to_string((${arr})[array_length(${arr}, 1) - ${-n - 1}:], ${a[1]})`;
    }, "SUBSTRING_INDEX");
    fn("CONVERT", (a) => {
      if (a.length < 2) return null;
      const T = (t) => t.replace(/^n?varchar\b/i, "varchar").replace(/^datetime2?\b|^smalldatetime\b/i, "timestamp").replace(/^(un)?signed(\s+integer)?$/i, "bigint").replace(/^char$/i, "text");
      if (/^(n?varchar|n?char|date|datetime2?|smalldatetime|time|int|bigint|float|real|decimal|numeric|money)\b/i.test(a[0])) return `CAST(${a[1]} AS ${T(a[0])})`;
      if (a.length === 2 && /^(date|datetime|time|char|signed|unsigned|decimal|binary)\b/i.test(a[1])) return `CAST(${a[0]} AS ${T(a[1])})`;
      return null;
    }, "CONVERT()");
    fn("GROUP_CONCAT", (a, inner) => {
      const m = maskQ(inner);
      let body = inner, sep = "','", order = "";
      const si = m.search(/\bSEPARATOR\b/i);
      if (si >= 0) { sep = inner.slice(si + 9).trim(); body = inner.slice(0, si); }
      const oi = maskQ(body).search(/\bORDER\s+BY\b/i);
      if (oi >= 0) { order = body.slice(oi).replace(/^ORDER\s+BY\s+/i, "").trim(); body = body.slice(0, oi); }
      const dist = /^\s*DISTINCT\b/i.test(body);
      if (dist) body = body.replace(/^\s*DISTINCT\s+/i, "");
      const parts = topSplit(body.trim(), ","), e = parts.length > 1 ? `CONCAT(${parts.join(", ")})` : parts[0];
      let ord = "";
      if (order) {
        const oe = order.replace(/\s+(ASC|DESC)\s*$/i, "").trim(), dir = (/\s(ASC|DESC)\s*$/i.exec(order) || [""])[0];
        ord = !dist ? ` ORDER BY ${order}` : oe.toLowerCase() === e.trim().toLowerCase() ? ` ORDER BY CAST(${e} AS text)${dir}` : "";
      }
      return `STRING_AGG(${dist ? "DISTINCT " : ""}CAST(${e} AS text), ${sep}${ord})`;
    }, "GROUP_CONCAT");
    // STRING_AGG(x, ',') WITHIN GROUP (ORDER BY y)  →  STRING_AGG(x, ',' ORDER BY y)
    for (let k = 0; k < 10; k++) {
      const m = maskQ(s), w = /\)\s*WITHIN\s+GROUP\s*\(\s*ORDER\s+BY\b/i.exec(m);
      if (!w) break;
      const c1 = w.index, o2 = m.indexOf("(", c1 + 1), c2 = closeParen(m, o2);
      let d = 0, o1 = -1;
      for (let i = c1; i >= 0; i--) { if (m[i] === ")") d++; else if (m[i] === "(" && --d === 0) { o1 = i; break; } }
      if (o1 < 0 || c2 < 0 || !/STRING_AGG\s*$/i.test(m.slice(0, o1))) break;
      const args = topSplit(s.slice(o1 + 1, c1), ","), ord = s.slice(o2 + 1, c2).trim();
      s = s.slice(0, o1 + 1) + `CAST(${args[0]} AS text), ${args.slice(1).join(", ")} ${ord})` + s.slice(c2 + 1);
      note("STRING_AGG … WITHIN GROUP");
    }
    // PERCENTILE_CONT(p) WITHIN GROUP (ORDER BY x) OVER () → the plain aggregate (PostgreSQL has no window form)
    rep(/(\bPERCENTILE_(?:CONT|DISC)\s*\([^()]*\)\s*WITHIN\s+GROUP\s*\([^()]*\))\s*OVER\s*\(\s*\)/gi, "$1", "PERCENTILE_CONT … OVER ()");
    // SELECT TOP n anywhere (subqueries too) → LIMIT n / FETCH FIRST n ROWS WITH TIES at the end of that query
    for (let k = 0; k < 10; k++) {
      const m = maskQ(s), t = /\bSELECT\s+(DISTINCT\s+)?TOP\s*\(?\s*(\d+)\s*\)?(\s+PERCENT)?(\s+WITH\s+TIES)?\s+/i.exec(m);
      if (!t || t[3]) break;
      let d = 0, end = m.length;
      for (let i = t.index; i < m.length; i++) { if (m[i] === "(") d++; else if (m[i] === ")") { if (d === 0) { end = i; break; } d--; } else if (m[i] === ";" && d === 0) { end = i; break; } }
      const tail = t[4] ? ` FETCH FIRST ${t[2]} ROWS WITH TIES` : ` LIMIT ${t[2]}`;
      const body = s.slice(t.index + t[0].length, end).replace(/\s+$/, "");
      s = s.slice(0, t.index) + `SELECT ${t[1] || ""}` + body + tail + s.slice(t.index + t[0].length + s.slice(t.index + t[0].length, end).length);
      note("SELECT TOP n");
    }
    // a CTE that reads itself needs WITH RECURSIVE in PostgreSQL
    if (/^\s*WITH\s+(?!RECURSIVE\b)/i.test(maskQ(s))) {
      const m = maskQ(s), re = /([A-Za-z_]\w*)\s*(?:\([^()]*\))?\s+AS\s*\(/gi;
      let c, rec = false;
      while ((c = re.exec(m))) { const o = m.indexOf("(", c.index + c[1].length + (c[0].length - c[1].length) - 1), e = closeParen(m, o); if (e > 0 && new RegExp("\\b" + c[1] + "\\b", "i").test(m.slice(o, e))) { rec = true; break; } }
      if (rec) { const at = maskQ(s).search(/\bWITH\b/i); s = s.slice(0, at) + s.slice(at).replace(/^WITH\s+/i, "WITH RECURSIVE "); note("recursive CTE without RECURSIVE"); }
    }
    // DELETE a FROM t a JOIN t2 b ON … [WHERE …]  →  DELETE FROM t a USING t2 b WHERE …
    rep(/^\s*DELETE\s+(\w+)\s+FROM\s+(\w+)\s+(?:AS\s+)?(\w+)\s+(?:INNER\s+)?JOIN\s+([\s\S]+?)\s+ON\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+?))?\s*(;?)\s*$/i,
      (m, a, t, al, j, on, w, semi) => (a.toLowerCase() === al.toLowerCase() ? `DELETE FROM ${t} ${al} USING ${j} WHERE (${on})${w ? ` AND (${w})` : ""}${semi}` : m), "DELETE a FROM … JOIN");
    void dialect;
    return { sql: s, notes };
  }
  // MySQL's / always gives a decimal (7 / 2 = 3.5); PostgreSQL and SQL Server truncate integers
  function mysqlDiv(sql) {
    const m = maskQ(sql).replace(/"[^"]*"/g, (x) => " ".repeat(x.length));
    if (!/\//.test(m)) return sql;
    // the operand after each /: (…), name(…) [OVER (…)], or a name/number
    const operand = (i) => {
      let j = i;
      while (/\s/.test(m[j] || "")) j++;
      const a = j;
      if (m[j] === "(") { const c = closeParen(m, j); return c < 0 ? null : [a, c + 1]; }
      const w = /^[-+]?[A-Za-z_0-9.]+/.exec(m.slice(j));
      if (!w || /^(CASE|INTERVAL|NOT|EXISTS|SELECT|ARRAY|DATE|TIMESTAMP)$/i.test(w[0])) return null; // keep it simple: no NULLIF
      j += w[0].length;
      let k = j; while (/\s/.test(m[k] || "")) k++;
      if (m[k] === "(") {
        const c = closeParen(m, k); if (c < 0) return null; j = c + 1;
        for (;;) { // FILTER (WHERE …) and OVER (…) belong to the call
          const o = /^\s*(?:FILTER|OVER)\s*\(/i.exec(m.slice(j)); if (!o) break;
          const c2 = closeParen(m, j + o[0].length - 1); if (c2 < 0) return null; j = c2 + 1;
        }
        if (/^\s*OVER\s+[A-Za-z_]/i.test(m.slice(j))) return null; // OVER named_window
      }
      if (/^\s*::/.test(m.slice(j))) return null; // b::numeric: leave the cast where it is
      return [a, j];
    };
    let out = "", i = 0;
    while (i < sql.length) {
      if (m[i] !== "/") { out += sql[i++]; continue; }
      const r = operand(i + 1);
      if (!r) { out += "* 1.0 /"; i++; continue; }
      out += `* 1.0 / NULLIF(${sql.slice(r[0], r[1])}, 0)`;
      i = r[1];
    }
    return out;
  }
  // PostgreSQL wants DISTINCT/UNION ORDER BY on output columns: sort the finished result instead
  function wrapOrder(sql) {
    const m = maskQ(sql);
    let d = 0, at = -1;
    for (let i = 0; i < m.length; i++) { if (m[i] === "(") d++; else if (m[i] === ")") d--; else if (!d && /^ORDER\s+BY\b/i.test(m.slice(i, i + 12)) && /\W/.test(m[i - 1] || " ")) at = i; }
    if (at < 0) return null;
    const ord = sql.slice(at).replace(/^ORDER\s+BY\s+/i, "").replace(/;\s*$/, "").replace(/\b[A-Za-z_]\w*\.(?=[A-Za-z_"])/g, "");
    return { wrapped: `SELECT * FROM (${sql.slice(0, at)}) AS _q ORDER BY ${ord}`, dropped: sql.slice(0, at) };
  }

  /* ---------------- running ---------------- */
  async function runOn(seed, sql, compat) {
    return LAB().withData(seed, async (db) => {
      if (compat) await db.exec(COMPAT_SQL);
      const r = await LAB().runScript(db, sql);
      return seed && seed.check ? LAB().q(db, seed.check) : r;
    });
  }
  function groupKeyFix(sql, err) {
    const m = /column "([A-Za-z_]\w*)\.([A-Za-z_]\w*)" must appear in the GROUP BY/i.exec(err || "") || /column "([A-Za-z_]\w*)" must appear in the GROUP BY/i.exec(err || "");
    if (!m) return null;
    const qual = m[2] ? m[1] : "", col = m[2] || m[1], mask = maskQ(sql);
    const re = /\bGROUP\s+BY\s+/gi;
    let g;
    while ((g = re.exec(mask))) {
      let d = 0, end = mask.length;
      for (let i = g.index + g[0].length; i < mask.length; i++) { if (mask[i] === "(") d++; else if (mask[i] === ")") { if (!d) { end = i; break; } d--; } else if (!d && (mask[i] === ";" || /^(HAVING|ORDER|LIMIT|UNION|WINDOW|OFFSET|FETCH)\b/i.test(mask.slice(i, i + 7)) && /\s/.test(mask[i - 1]))) { end = i; break; } }
      const list = sql.slice(g.index + g[0].length, end), keys = topSplit(list, ",").map((x) => x.trim());
      const hasKey = keys.some((k) => { const q = /^(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)$/.exec(k); return q && (q[1] || "").toLowerCase() === qual.toLowerCase() && /(^id$|_id$|id$)/i.test(q[2]); });
      if (hasKey) { const at = g.index + g[0].length + list.replace(/\s+$/, "").length; return sql.slice(0, at) + `, ${qual ? qual + "." : ""}${col}` + sql.slice(at); }
    }
    return null;
  }
  // run the learner's SQL; on a PostgreSQL error retry translated from MySQL / SQL Server (with helper functions).
  // With dialect "mysql", / is MySQL's decimal division. `compat` (from an earlier run) skips straight to helpers.
  async function runMine(seed, sql, dialect, compat, opts) {
    const notes = [], orig = sql;
    if (dialect === "mysql") { const d = mysqlDiv(sql); if (d !== sql) { sql = d; notes.push("MySQL / (decimal division)"); } }
    const KN = "GROUP BY a key column (its other columns are allowed: one value per key)";
    const got = (r, ns, c) => ({ res: r.res, sql: r.sql, notes: r.keyFix ? ns.concat([KN]) : ns, compat: c || undefined });
    if (compat) { try { return got(await runKey(seed, sql, true), notes, true); } catch (e) { return { err: e.message || String(e) }; } }
    const portable = async (out) => {
      if (sql === orig || out.err || !(opts && opts.portable)) return out;
      try { const raw = await runOn(seed, out.compat ? shim(orig, dialect).sql : orig, !!out.compat); if (!LAB().sameResult(raw, out.res)) out.divDiffers = true; } catch (e) { /* the raw form doesn't run: nothing to compare */ }
      return out;
    };
    let e1;
    try { return await portable(got(await runKey(seed, sql, false), notes)); }
    catch (e) { e1 = e.message || String(e); }
    const sh = shim(sql, dialect), m = maskQ(sh.sql), used = [];
    (m.match(/\b(IFNULL|IF|YEAR|MONTH|DAY|DATE_ADD|DATE_SUB|CURDATE|GETDATE|LEN)\s*\(/gi) || []).forEach((x) => { const n = x.replace(/\s*\($/, "").toUpperCase() + "()"; if (!used.includes(n)) used.push(n); });
    if (/\b(SUM|AVG)\s*\((?:(?!\bCASE\b)[^()])*?(=|<>|!=|<|>)/i.test(m)) used.push("SUM/AVG of a condition");
    if (/\bROUND\s*\(\s*CAST\s*\([^()]*AS\s+(FLOAT|REAL|DOUBLE)/i.test(m)) used.push("ROUND(float, n)");
    const all = notes.concat(sh.notes, used.filter((u) => !sh.notes.includes(u)));
    if (!all.length) all.push("MySQL/SQL Server helper functions");
    let e2;
    try { return await portable(got(await runKey(seed, sh.sql, true), all, true)); } catch (e) { e2 = e.message || String(e); }
    if (/ORDER BY expressions must appear in select list|invalid UNION\/INTERSECT\/EXCEPT ORDER BY/i.test(e2)) {
      const w = wrapOrder(sh.sql);
      if (w) for (const q of [w.wrapped, w.dropped]) { try { return { res: await runOn(seed, q, true), sql: q, notes: all.concat(["ORDER BY moved outside DISTINCT/UNION"]), compat: true }; } catch (e) { /* next */ } }
    }
    // MySQL/SQL Server users: the error after translation is the real one; PostgreSQL users: their own error
    if (sql !== orig) { const r = await runMine(seed, orig, null, false); if (!r.err) return r; } // the / rewrite broke it: run it as written
    return { err: dialect && dialect !== "postgres" ? e2 : e1 };
  }
  // runOn, retrying a GROUP BY that leaves out columns of the grouped key's own row
  async function runKey(seed, sql, compat) {
    for (let k = 0; ; k++) {
      try { return { res: await runOn(seed, sql, compat), sql, keyFix: k > 0 }; }
      catch (e) { const f = k < 4 && groupKeyFix(sql, e.message || String(e)); if (!f) throw e; sql = f; }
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

  // Boundary data taken from the reference's own comparisons: a value exactly on `area >= 3000000`,
  // on both ends of a BETWEEN, a string exactly N long for CHAR_LENGTH(x) > N, and equal values
  // for column-vs-column comparisons (w1.temperature > w2.temperature). Catches > vs >= slips.
  function boundaryVariants(seed, sql) {
    if (!sql || !seed || !seed.tables) return [];
    const src = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " "), out = [], seen = new Set();
    const LIT = "('(?:[^']|'')*'|-?\\d+(?:\\.\\d+)?)";
    const where = (col) => { const r = []; seed.tables.forEach((t, ti) => t.cols.forEach(([cn, ty], ci) => { if (cn.toLowerCase() === col.toLowerCase() && t.rows.length) r.push({ t, ti, ci, ty }); })); return r; };
    const dateOf = (v) => Date.parse(String(v).replace(" ", "T"));
    // date arithmetic in UTC (timestamps here have no zone, so no daylight-saving jumps)
    const pad2 = (x) => String(x).padStart(2, "0");
    const utc = (v) => { const x = String(v).replace(" ", "T"); return new Date(x.length === 10 ? x + "T00:00:00Z" : x + "Z"); };
    const fmt = (d, ty) => { const day = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; return ty === "date" ? day : `${day} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`; };
    // each candidate carries `flip`: the reference with this one comparison loosened/tightened; it only
    // counts if the flipped query answers differently on it (checked in validVariants)
    const FL = { ">=": ">", ">": ">=", "<=": "<", "<": "<=", "=": "<>" };
    const push = (kind, label, ti, mut, flip, group) => { const key = label + "|" + (group || ""); if (seen.has(key)) return; seen.add(key); const sd = clone(seed); mut(sd); out.push({ kind, label, seed: sd, table: ti, flip, group }); };
    const flipAt = (m, opIdx, op, to) => src.slice(0, m.index + opIdx) + (to || FL[op]) + src.slice(m.index + opIdx + op.length);
    const near = (t, ci, dist) => t.rows.map((r, k) => [k, r[ci] === null ? Infinity : dist(r[ci])]).filter((x) => x[1] > 0 && x[1] < Infinity).sort((a, b) => a[1] - b[1]).slice(0, 3).map((x) => x[0]);
    const onValue = (col, raw, op, flip, gid) => {
      const lit = raw.replace(/^'|'$/g, "").replace(/''/g, "'");
      where(col).forEach(({ t, ti, ci, ty }) => {
        let val, dist;
        if (NUMT.has(ty) && /^-?\d+(\.\d+)?$/.test(lit)) { val = +lit; if (ty !== "num" && ty !== "float" && !Number.isInteger(val)) return; dist = (v) => Math.abs(+v - val); }
        else if (ty === "date" && /^\d{4}-\d{2}-\d{2}$/.test(lit)) { val = lit; dist = (v) => Math.abs(dateOf(v) - dateOf(val)); }
        else if (ty === "ts" && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(lit)) { val = lit.length === 10 ? lit + " 00:00:00" : lit; dist = (v) => Math.abs(dateOf(v) - dateOf(val)); }
        else return;
        near(t, ci, dist).forEach((j, n) => push("boundary", `${t.name}.${t.cols[ci][0]} is exactly ${lit} in one row (the edge of ${op})`, ti, (sd) => { sd.tables[ti].rows[j][ci] = val; }, flip, gid + ":" + n));
      });
    };
    let m;
    let gid = 0;
    const bounds = [];
    const cmp = new RegExp(`(?:\\b\\w+\\.)?\\b([A-Za-z_]\\w*)(\\s*\\)?\\s*)(>=|<=|>|<)\\s*${LIT}`, "g");
    while ((m = cmp.exec(src))) {
      if (/^(AND|OR|NOT|WHERE|ON|HAVING|THEN|ELSE|WHEN)$/i.test(m[1])) continue;
      if (m[2].includes(")") && !/\b(MIN|MAX)\s*\(\s*(?:\w+\.)?$/i.test(src.slice(0, m.index + m[0].indexOf(m[1])))) continue; // f(col) > x: only MIN/MAX keep the value
      const f = flipAt(m, m[1].length + m[0].indexOf(m[1]) + m[2].length, m[3]);
      if (!m[2].includes(")")) bounds.push({ col: m[1].toLowerCase(), op: m[3], raw: m[4], flip: f });
      onValue(m[1], m[4], m[3], f, gid++);
    }
    const rev = new RegExp(`${LIT}\\s*(>=|<=|>|<)\\s*(?:\\w+\\.)?([A-Za-z_]\\w*)\\b(?!\\s*\\()`, "g");
    while ((m = rev.exec(src))) onValue(m[3], m[1], m[2], flipAt(m, m[0].indexOf(m[2], m[1].length), m[2]), gid++);
    const btw = new RegExp(`((?:\\b\\w+\\.)?\\b([A-Za-z_]\\w*))\\s+BETWEEN\\s+${LIT}\\s+AND\\s+${LIT}`, "gi");
    while ((m = btw.exec(src))) {
      const ex = src.slice(0, m.index) + `(${m[1]} > ${m[3]} AND ${m[1]} < ${m[4]})` + src.slice(m.index + m[0].length);
      onValue(m[2], m[3], "BETWEEN", ex, gid++); onValue(m[2], m[4], "BETWEEN", ex, gid++);
    }
    // string length on the edge
    const len = /\b(?:CHAR_LENGTH|CHARACTER_LENGTH|LENGTH|LEN)\s*\(\s*(?:\w+\.)?([A-Za-z_]\w*)\s*\)\s*(>=|<=|>|<|=)\s*(\d+)/gi;
    while ((m = len.exec(src))) {
      const n = +m[3], op = m[2];
      where(m[1]).forEach(({ t, ti, ci, ty }) => {
        if (ty !== "text") return;
        const g = gid++, fl = flipAt(m, m[0].lastIndexOf(op, m[0].length - m[3].length), op);
        near(t, ci, (v) => Math.abs(String(v).length - n)).forEach((j, k) => push("boundary", `${t.name}.${t.cols[ci][0]} is exactly ${n} characters long in one row (the edge of ${op})`, ti, (sd) => { const v = String(sd.tables[ti].rows[j][ci]); sd.tables[ti].rows[j][ci] = (v + "x".repeat(n)).slice(0, n); }, fl, g + ":" + k));
      });
    }
    // a tie inside one partition of a ranking window: RANK()/DENSE_RANK() on one key (ROW_NUMBER would
    // drop a tied row), or a tie on the first of several keys (the next key has to break it)
    const rk = /\b(ROW_NUMBER|RANK|DENSE_RANK)\s*\(\s*\)\s*OVER\s*\(\s*(?:PARTITION\s+BY\s+([^()]*?)\s+)?ORDER\s+BY\s+([^()]*?)\s*\)/gi;
    while ((m = rk.exec(src))) {
      const keys = m[3].split(","), k0 = /^\s*(?:\w+\.)?([A-Za-z_]\w*)(\s+(?:ASC|DESC))?\s*$/i.exec(keys[0]);
      if (!k0 || (keys.length === 1 && /^ROW_NUMBER$/i.test(m[1]))) continue;
      let fl, tail = "", fl0 = null;
      if (keys.length === 1) fl = src.slice(0, m.index) + "ROW_NUMBER" + src.slice(m.index + m[1].length);
      else {
        const k1 = keys[1], k1at = m.index + m[0].indexOf(m[3]) + keys[0].length + 1, k1t = k1.replace(/\s+$/, "");
        const tog = /\bDESC$/i.test(k1t) ? k1t.replace(/\s*\bDESC$/i, "") : /\bASC$/i.test(k1t) ? k1t.replace(/\bASC$/i, "DESC") : k1t + " DESC";
        fl = src.slice(0, k1at) + tog + src.slice(k1at + k1t.length);
        tail = `, so ${k1.trim().replace(/^\w+\./, "").replace(/\s+(ASC|DESC)$/i, "")} has to break it`;
        // the first key's own direction (when the sample ties it everywhere)
        const k0at = m.index + m[0].indexOf(m[3]), k0t = keys[0].replace(/\s+$/, "");
        const tog0 = /\bDESC$/i.test(k0t) ? k0t.replace(/\s*\bDESC$/i, "") : /\bASC$/i.test(k0t) ? k0t.replace(/\bASC$/i, "DESC") : k0t + " DESC";
        fl0 = src.slice(0, k0at) + tog0 + src.slice(k0at + k0t.length);
      }
      const desc = /DESC/i.test(k0[2] || ""), g = "rk" + gid++;
      const parts = (m[2] || "").split(",").map((x) => x.trim().replace(/^\w+\./, "")).filter(Boolean);
      where(k0[1]).forEach(({ t, ti, ci, ty }) => {
        if (!NUMT.has(ty) && ty !== "date" && ty !== "ts") return;
        const pc = parts.map((pn) => t.cols.findIndex((c) => c[0].toLowerCase() === pn.toLowerCase()));
        if (pc.some((x) => x < 0)) return; // partition column lives in another table: skip
        const groups = new Map();
        t.rows.forEach((r, k) => { if (r[ci] === null) return; const key = JSON.stringify(pc.map((x) => r[x])); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(k); });
        const cmpv = (a, b) => (ty === "date" || ty === "ts" ? dateOf(a) - dateOf(b) : a - b) * (desc ? -1 : 1);
        let n = 0;
        const better = (v) => (NUMT.has(ty) ? (desc ? +v + 1 : +v - 1) : fmt(new Date(utc(v).getTime() + (desc ? 1 : -1) * 864e5), ty)); // sorts just before v
        for (const ks of groups.values()) {
          if (n >= 3) break;
          const sorted = ks.slice().sort((a, b) => cmpv(t.rows[a][ci], t.rows[b][ci]));
          if (sorted.length >= 2 && fl0 && cmpv(t.rows[sorted[0]][ci], t.rows[sorted[sorted.length - 1]][ci]) === 0) {
            const last = sorted[sorted.length - 1], nv = better(t.rows[sorted[0]][ci]);
            push("tie", `one ${t.name} row has ${desc ? "a later" : "an earlier"} ${t.cols[ci][0]} than the rest of its ${parts.join(" + ") || "rows"}`, ti, (sd) => { sd.tables[ti].rows[last][ci] = nv; }, fl0, g + "d:" + n++);
            continue;
          }
          if (sorted.length < 2 || cmpv(t.rows[sorted[0]][ci], t.rows[sorted[1]][ci]) === 0) continue;
          const [top, second] = sorted;
          push("tie", `a tie for the ${keys.length > 1 ? "first" : "top"} ${t.cols[ci][0]}${pc.length ? ` within one ${parts.join(" + ")}` : ""} (${t.name})${tail}`, ti, (sd) => { sd.tables[ti].rows[second][ci] = sd.tables[ti].rows[top][ci]; }, fl, g + ":" + n++);
        }
      });
    }
    // a + b > c (triangle-style): one row where the sum lands exactly on c
    const sum = /(?:\b\w+\.)?\b([A-Za-z_]\w*)\s*\+\s*(?:\w+\.)?([A-Za-z_]\w*)\s*(>=|<=|>|<)\s*(?:\w+\.)?([A-Za-z_]\w*)\b(?!\s*[(.+\-*\/])/g;
    while ((m = sum.exec(src))) {
      const g = gid++, op = m[3], fl = flipAt(m, m[0].lastIndexOf(op, m[0].length - m[4].length), op);
      seed.tables.forEach((t, ti) => {
        const ix = [m[1], m[2], m[4]].map((n) => t.cols.findIndex((c) => c[0].toLowerCase() === n.toLowerCase()));
        if (ix.some((x) => x < 0 || !NUMT.has(t.cols[x][1]))) return;
        const [a, b, c] = ix;
        t.rows.map((r, k) => [k, r[a] === null || r[b] === null || r[c] === null ? Infinity : Math.abs(+r[a] + +r[b] - +r[c])])
          .filter((x) => x[1] > 0 && x[1] < Infinity).sort((x, y) => x[1] - y[1]).slice(0, 3)
          .forEach(([k], n) => push("boundary", `${t.cols[a][0]} + ${t.cols[b][0]} is exactly ${t.cols[c][0]} in one ${t.name} row (the edge of ${op})`, ti, (sd) => { const r = sd.tables[ti].rows[k]; r[c] = +r[a] + +r[b]; }, fl, g + ":" + n));
      });
    }
    // t2 - t1 <= INTERVAL 'n unit': two events exactly n units apart (within the same LAG/LEAD partition)
    const ivl = /(?:\b\w+\.)?\b([A-Za-z_]\w*)\s*-\s*(?:\w+\.)?([A-Za-z_]\w*)\s*(>=|<=|>|<)\s*INTERVAL\s*'\s*(\d+)\s*(second|minute|hour|day|week|month)s?\s*'/gi;
    while ((m = ivl.exec(src))) {
      const g = gid++, op = m[3], n = +m[4], unit = m[5].toLowerCase();
      const fl = flipAt(m, m[0].indexOf(op, m[1].length + 1), op);
      const addU = (v) => { const d = utc(v); if (unit === "month") d.setUTCMonth(d.getUTCMonth() + n); else d.setTime(d.getTime() + n * { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5 }[unit]); return d; };
      where(m[1]).forEach(({ t, ti, ci, ty }) => {
        if (ty !== "ts" && ty !== "date") return;
        const col = t.cols[ci][0];
        const pm = new RegExp(`\\b(?:LAG|LEAD)\\s*\\(\\s*(?:\\w+\\.)?${col}\\b[^()]*\\)\\s*OVER\\s*\\(\\s*PARTITION\\s+BY\\s+([^()]*?)\\s+ORDER\\s+BY`, "i").exec(src);
        const pc = pm ? pm[1].split(",").map((x) => t.cols.findIndex((c) => c[0].toLowerCase() === x.trim().replace(/^\w+\./, "").toLowerCase())) : [];
        if (pc.some((x) => x < 0)) return;
        const groups = new Map();
        t.rows.forEach((r, k) => { if (r[ci] === null) return; const key = JSON.stringify(pc.map((x) => r[x])); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(k); });
        const pairs = [];
        for (const ks of groups.values()) {
          const sorted = ks.slice().sort((a, b) => dateOf(t.rows[a][ci]) - dateOf(t.rows[b][ci]));
          for (let i = 1; i < sorted.length; i++) {
            const want = addU(t.rows[sorted[i - 1]][ci]).getTime(), have = utc(t.rows[sorted[i]][ci]).getTime();
            if (want !== have) pairs.push([sorted[i - 1], sorted[i], Math.abs(want - have)]);
          }
        }
        pairs.sort((a, b) => a[2] - b[2]).slice(0, 3).forEach(([i0, i1], k) =>
          push("boundary", `two ${t.name} rows are exactly ${n} ${unit}${n > 1 ? "s" : ""} apart${pc.length ? " (same " + pm[1].trim() + ")" : ""}: the edge of ${op}`, ti, (sd) => { sd.tables[ti].rows[i1][ci] = fmt(addU(sd.tables[ti].rows[i0][ci]), ty); }, fl, g + ":" + k));
      });
    }
    // a range lo <= col < hi: move EVERY row inside it onto one edge (one row moved rarely matters when
    // the same user/group has other rows in the range)
    const litOf = (ty, raw) => {
      const lit = raw.replace(/^'|'$/g, "");
      if (NUMT.has(ty) && /^-?\d+(\.\d+)?$/.test(lit)) return { val: +lit, key: +lit, k: (v) => +v };
      if ((ty === "date" || ty === "ts") && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(lit)) {
        const val = ty === "ts" && lit.length === 10 ? lit + " 00:00:00" : lit;
        if (ty === "date" && lit.length > 10) return null;
        return { val, key: utc(val).getTime(), k: (v) => utc(v).getTime() };
      }
      return null;
    };
    bounds.forEach((lo) => {
      if (lo.op !== ">=" && lo.op !== ">") return;
      bounds.forEach((hi) => {
        if (hi.col !== lo.col || (hi.op !== "<" && hi.op !== "<=")) return;
        where(lo.col).forEach(({ t, ti, ci, ty }) => {
          const a = litOf(ty, lo.raw), b = litOf(ty, hi.raw);
          if (!a || !b || a.key >= b.key) return;
          const ins = (v) => { const x = a.k(v); return (lo.op === ">=" ? x >= a.key : x > a.key) && (hi.op === "<" ? x < b.key : x <= b.key); };
          const rows = t.rows.map((r, k) => (r[ci] !== null && ins(r[ci]) ? k : -1)).filter((k) => k >= 0);
          if (rows.length < 2) return;
          const g = "rg" + gid++, show = (x) => String(x.val).replace(/ 00:00:00$/, "");
          push("boundary", `every ${t.name}.${t.cols[ci][0]} from ${show(a)} to ${show(b)} moved to exactly ${show(a)} (the edge of ${lo.op})`, ti, (sd) => { rows.forEach((k) => { sd.tables[ti].rows[k][ci] = a.val; }); }, lo.flip, g + ":0");
          push("boundary", `every ${t.name}.${t.cols[ci][0]} from ${show(a)} to ${show(b)} moved to exactly ${show(b)} (the edge of ${hi.op})`, ti, (sd) => { rows.forEach((k) => { sd.tables[ti].rows[k][ci] = b.val; }); }, hi.flip, g + "h:0");
        });
      });
    });
    // a threshold on a count or a computed value (HAVING COUNT(*) >= 5, run_len >= 3): one row fewer or one
    // more can land the count exactly on the edge
    const thr = /(?:\b(COUNT|SUM)\s*\([^()]*\)|(?:\b\w+\.)?\b([A-Za-z_]\w*))\s*(>=|<=|>|<)\s*(\d+)\b(?!\s*[.\-:])/gi;
    const colNames = new Set(seed.tables.flatMap((t) => t.cols.map((c) => c[0].toLowerCase())));
    while ((m = thr.exec(src))) {
      if (m[2] && (colNames.has(m[2].toLowerCase()) || /^(AND|OR|NOT|WHERE|ON|HAVING|THEN|ELSE|WHEN|LIMIT|OFFSET|INTERVAL)$/i.test(m[2]))) continue;
      if (m[2] && /\)\s*$/.test(src.slice(0, m.index))) continue;
      const op = m[3], fl = flipAt(m, m[0].lastIndexOf(op, m[0].length - m[4].length), op), g = "th" + gid++, what = m[0].replace(/\s+/g, " ").trim();
      let n = 0;
      seed.tables.forEach((t, ti) => {
        if (t.rows.length < 2) return;
        const pk = pkIndex(t);
        t.rows.slice(0, 10).forEach((r, k) => {
          const id = `${t.cols[0][0]} = ${r[0]}`;
          push("boundary", `${t.name} without the row ${id} (a count lands on the edge of ${what})`, ti, (sd) => { sd.tables[ti].rows.splice(k, 1); }, fl, g + ":" + n++);
          push("boundary", `${t.name} with ${pk >= 0 ? "a copy of the row " + id + " (new id)" : "the row " + id + " twice"} (a count lands on the edge of ${what})`, ti, (sd) => { const tt = sd.tables[ti], c = tt.rows[k].slice(); if (pk >= 0) c[0] = Math.max(...tt.rows.map((x) => x[0])) + 1; tt.rows.push(c); }, fl, g + ":" + n++);
        });
      });
    }
    // UNION ALL: a value of one half equal to the value in the same output column of the other half, so
    // UNION would drop a row. Columns are paired by position across the two select lists.
    const um = maskQ(src);
    if (/\bUNION\s+ALL\b/i.test(um)) {
      const fl = src.replace(/\bUNION\s+ALL\b/gi, "UNION");
      const depthAt = (i) => { let d = 0; for (let j = 0; j < i; j++) { if (um[j] === "(") d++; else if (um[j] === ")") d--; } return d; };
      const listAt = (i) => { // select list starting right after SELECT at i
        const st = i + /^SELECT\s+(?:DISTINCT\s+)?/i.exec(um.slice(i))[0].length;
        return topSplit(src.slice(st, clauseEnd(um, st, /^FROM\b/i)), ",").map((x) => { const e = x.replace(/\s+(?:AS\s+)?"?\w+"?\s*$/i, (t) => (/^\s*[\w.]+\s*$/.test(x) ? t : "")).trim(); const k = /^(?:\w+\.)?(\w+)$/.exec(e) || /^(?:\w+\.)?(\w+)\s+(?:AS\s+)?"?\w+"?$/i.exec(x.trim()); return k ? k[1].toLowerCase() : null; });
      };
      const pairs = new Set(), ure = /\bUNION\s+ALL\b/gi;
      let x;
      while ((x = ure.exec(um))) {
        const r = /^[\s(]*/.exec(um.slice(x.index + x[0].length)), ri = x.index + x[0].length + r[0].length;
        if (!/^SELECT\b/i.test(um.slice(ri))) continue;
        let li = -1;
        const before = um.slice(0, x.index).replace(/\s+$/, "");
        if (before.endsWith(")")) { let d = 0; for (let j = before.length - 1; j >= 0; j--) { if (um[j] === ")") d++; else if (um[j] === "(" && --d === 0) { li = j + 1 + /^\s*/.exec(um.slice(j + 1))[0].length; break; } } }
        else { const d0 = depthAt(x.index), re2 = /\bSELECT\b/gi; let y; while ((y = re2.exec(um)) && y.index < x.index) if (depthAt(y.index) === d0) li = y.index; }
        if (li < 0 || !/^SELECT\b/i.test(um.slice(li))) continue;
        const L = listAt(li), R = listAt(ri);
        L.forEach((n, i) => { if (n && R[i]) pairs.add(n + "|" + R[i]); });
      }
      const g = "un" + gid++, colsOf = (n) => { const r = []; seed.tables.forEach((t, ti) => t.cols.forEach(([cn, ty], ci) => { if (cn.toLowerCase() === n && t.rows.length) r.push({ t, ti, ci, cn, ty }); })); return r; };
      let n = 0;
      [...pairs].forEach((pr) => {
        const [na, nb] = pr.split("|");
        for (const A of colsOf(na)) for (const B of colsOf(nb)) for (const [a, b] of [[A, B], [B, A]]) {
          if ((a.ti === b.ti && a.ci === b.ci) || (NUMT.has(a.ty) !== NUMT.has(b.ty)) || (a.ty === "text") !== (b.ty === "text")) continue;
          const vals = [...new Set(a.t.rows.map((r) => r[a.ci]).filter((v) => v !== null))].slice(0, 5);
          let k2 = 0;
          b.t.rows.slice(0, 5).forEach((r, k) => vals.forEach((v) => {
            if (r[b.ci] === v || k2 >= 25) return;
            k2++;
            push("union", `a ${b.t.name}.${b.cn} equals a ${a.t.name}.${a.cn} (${typeof v === "string" ? `'${v}'` : v}): both halves of the UNION ALL give the same row`, b.ti, (sd) => { sd.tables[b.ti].rows[k][b.ci] = v; }, fl, g + ":" + n++);
          }));
        }
      });
    }
    // column vs column on a numeric measure: make every value equal
    const cc = /(?:\b\w+\.)?\b([A-Za-z_]\w*)\s*(>=|<=|>|<)\s*(?:\w+\.)?([A-Za-z_]\w*)\b(?!\s*\()/g;
    while ((m = cc.exec(src))) {
      [m[1], m[3]].forEach((col) => where(col).forEach(({ t, ti, ci, ty }) => {
        if (!NUMT.has(ty) && ty !== "date" && ty !== "ts") return;
        if (ty !== "date" && ty !== "ts" && isKeyName(t.cols[ci][0])) return;
        if (!where(m[1] === col ? m[3] : m[1]).length) return; // the other side must be a column too
        const v = t.rows.map((r) => r[ci]).find((x) => x !== null);
        if (v == null || new Set(t.rows.map((r) => r[ci])).size < 2) return;
        if (ty === "date" || ty === "ts") return; // equal dates break the data's meaning; numbers are safe
        push("boundary", `every ${t.name}.${t.cols[ci][0]} is the same value (${v}): the edge of ${m[2]}`, ti, (sd) => { sd.tables[ti].rows.forEach((r) => { if (r[ci] !== null) r[ci] = v; }); }, flipAt(m, m[0].indexOf(m[2], m[1].length), m[2]), "cc" + gid++);
      }));
    }
    return out;
  }
  function variants(seed, sql) {
    if (!seed || !seed.tables) return [];
    const out = boundaryVariants(seed, sql);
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
        if (j >= 0) { add("null", `${t.name}.${cn} is NULL in one row`, (s) => { s.tables[ti].rows[j][ci] = null; }); out[out.length - 1].at = { ti: i, j, col: cn }; }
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
    const good = [], nf = nullsFlip(refs[0]), gc = groupCols(refs[0]);
    for (const v of variants(seed, refs[0])) {
      const rs = [];
      let ok = true;
      for (const r of refs) { const x = await tryRun(v.seed, r); if (x.err) { ok = false; break; } rs.push(x.res); }
      if (!ok || rs.some((x) => !S(x, rs[0]))) continue;
      if (v.flip) {
        const g = String(v.group || "").replace(/:\d+$/, "");
        if (good.some((x) => x.flip && String(x.group || "").replace(/:\d+$/, "") === g)) continue; // one per comparison
        if (v.flip) { const f = await tryRun(v.seed, v.flip); if (!f.err && S(f.res, rs[0])) continue; } // > vs >= gives the same answer here: useless
      }
      let alt = null;
      if (v.kind === "null" && v.at) {
        // NULLs sorted the other way give another answer: depends on the database, not a fair test
        if (nf !== refs[0]) { const f = await tryRun(v.seed, nf); if (!f.err && !S(f.res, rs[0])) continue; }
        // a NULL group key: keeping a NULL group or leaving that row out are both reasonable answers
        if (gc.has(v.at.col.toLowerCase())) {
          const sd = clone(v.seed); sd.tables[v.at.ti].rows.splice(v.at.j, 1);
          const a = await tryRun(sd, refs[0]);
          if (!a.err && !S(a.res, rs[0])) alt = a.res;
        }
      }
      good.push({ ...v, expect: rs[0], alt, changes: !S(rs[0], base) });
    }
    // boundary data discriminates even when it doesn't change the answer (> vs >= does change it)
    const order = { boundary: 0, union: 0, tie: 1, null: 2, dup: 3, empty: 4, single: 5 };
    const pri = (v) => v.changes || !!v.flip;
    good.sort((a, b) => (pri(b) - pri(a)) || (order[a.kind] - order[b.kind]));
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
  const withDB = (seed, compat, fn) => LAB().withData(seed, async (db) => { if (compat) await db.exec(COMPAT_SQL); return fn(db); });
  async function trace(sql, seed, budgetMs, compat) {
    const ST = root.SQLM_STEPS;
    if (!ST || !seed) return null;
    let stages;
    try { stages = ST.plan(sql, seed); } catch (e) { return null; }
    if (!stages || !stages.length) return null;
    const t0 = Date.now(), out = [];
    for (const st of stages.slice(0, 16)) {
      if (Date.now() - t0 > (budgetMs || 3000)) { out.push({ title: "…", note: "(stopped: trace took too long)" }); break; }
      let v = null;
      try { const d = await withDB(seed, compat, (db) => ST.compute(db, st)); v = ST.view(st, d); } catch (e) { v = { note: "error: " + (e.message || e) }; }
      const ex = untag((v && v.explain) || st.explain).replace(/Hover[^.]*\.\s*/g, "").replace(/Click[^.]*\.\s*/g, "");
      out.push({ kind: st.kind, sec: st.sec || "", title: untag(st.title), note: untag(v && v.note), explain: ex.length > 260 ? ex.slice(0, 257).replace(/\s\S*$/, "") + "…" : ex });
    }
    return out;
  }
  // "Where did my row go?": follow one value of a missing row through the
  // query's FROM/JOIN and WHERE steps and name the first one that drops it
  async function journey(sql, seed, missingKeys, extraKeys, compat) {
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
      try { r = await withDB(seed, compat, (db) => LAB().q(db, q)); } catch (e) { return null; }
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
  async function extraTrace(sql, seed, res, extraKeys, expect, compat) {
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
      try { r = await withDB(seed, compat, (db) => LAB().q(db, q)); } catch (e) { return null; }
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
      if (de > 0 && dm === de && Math.abs(Math.abs(a - b) - 10 ** -de) < 1e-9) return { k: "last-digit", d: de, x: a < b ? -1 : 1 };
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
  const matchV = (S, res, v) => S(res, v.expect) || (!!v.alt && S(res, v.alt));
  // fast pass/fail: sample data first (most candidates fail there), then every edge case
  async function passesAll(id, seed, refs, sql, dialect) {
    const S = LAB().sameResult, V = await validVariants(id, seed, refs, 12);
    const mine = await runMine(seed, sql, dialect);
    if (mine.err || !S(mine.res, V.base)) return false;
    for (const v of V.list) { const r = await runMine(v.seed, mine.sql, null, mine.compat); if (r.err || !matchV(S, r.res, v)) return false; }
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
      if (!(await passesAll(id, seed, refs, c.sql, args.dialect))) continue;
      const ls = sql.slice(0, c.at).split("\n").length, lines = sql.split("\n"), fl = c.sql.split("\n");
      return { fix: { id: c.id, area: c.area, what: c.what, line: ls, lines: lines.length, before: lines[ls - 1].trim(), after: (fl[ls - 1] || "").trim(), token: c.len ? sql.substr(c.at, c.len) : "", rep: c.rep, insert: !c.len, sql: c.sql }, tried, total: cands.length, ms: Date.now() - t0 };
    }
    return { fix: null, tried, total: cands.length, ms: Date.now() - t0 };
  }

  /* ---------------- the full check ---------------- */
  // args: { id, sql, refs: [postgres sql...], seed, task }
  async function check(args) {
    const { id, sql, refs, seed, dialect } = args;
    const t0 = Date.now();
    const tsCols = seed ? seed.tables.flatMap((t) => t.cols.filter((c) => c[1] === "ts").map((c) => c[0])) : [];
    const task = args.task || "";
    const out = { ran: false, lint: lint(sql, { ref: refs && refs[0], tsCols, wantsOrder: /\b(order(ed)? by|sorted|ascending|descending)\b/i.test(task), allowStar: /\b(delete|update|all columns)\b/i.test(task) }) };
    if (!seed || !refs || !refs.length) { out.note = "This exercise has no sample data, so the query wasn't run."; return out; }
    if (!strip(sql || "").replace(/[\s;]+/g, "")) { out.note = "There's no SQL to check yet: the query is empty (or only comments). Write it in Try it, or paste it here."; return out; }
    const mine = await runMine(seed, sql, dialect, false, { portable: true });
    out.ran = true;
    if (mine.err) {
      out.error = mine.err; out.errorHelp = explainError(mine.err);
      if (dialect && dialect !== "postgres" && /\bCREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:FUNCTION|PROCEDURE|PROC|TRIGGER)\b|^\s*DELIMITER\b/im.test(sql))
        out.errorHelp = `This is ${dialect === "mysql" ? "MySQL" : "SQL Server"} procedural code (functions, procedures and triggers differ the most between databases), and the checker runs PostgreSQL in your browser, so it can't run it. Compare your logic with the solution in your dialect, or write the PostgreSQL version to check it here.`;
      out.ms = Date.now() - t0; return out;
    }
    out.shim = mine.notes;
    out.dialect = dialect || "postgres";
    if (dialect === "mysql") out.lint = out.lint.filter((l) => l.id !== "int-div"); // MySQL's / is decimal; the portability tip covers it
    if (mine.divDiffers) out.divDiffers = true;
    out.ranSql = mine.sql;
    const V = await validVariants(id, seed, refs, 12);
    const S = LAB().sameResult;
    out.base = { ok: S(mine.res, V.base), mineRows: mine.res.rows.length, mineCols: mine.res.cols.length, expRows: V.base.rows.length, expCols: V.base.cols.length, mine: trim(mine.res), expect: trim(V.base) };
    out.colsNote = colsNote(mine.res, V.base);
    // rows right, order different: a note, not a fail (judges only check order when the task asks for one).
    // Checked on the sample and on every edge case where the rows match (a one-row sample shows no order).
    const okeys = out.base.ok ? orderKeys(refs[0], V.base.cols) : null;
    const misorder = (res, exp) => okeys && res.rows.length > 1 && inOrder(exp, okeys) && !inOrder(res, okeys);
    const setOrderNote = (where) => { if (!out.orderNote) out.orderNote = `The rows match${where}, but not in the model answer's order (ORDER BY ${okeys.map((k) => k.name + (k.desc ? " DESC" : "")).join(", ")}). If the task says "ordered by …", add that ORDER BY: without it the order isn't guaranteed.`; };
    if (misorder(mine.res, V.base)) setOrderNote("");
    if (!out.base.ok && mine.res.cols.length === V.base.cols.length) Object.assign(out.base, rowDiff(mine.res, V.base));
    if (!out.base.ok && !out.colsNote) out.valueDiff = valueDiff(mine.res, V.base);
    if (!out.base.ok && out.base.extraN && !out.colsNote) { try { out.extraTrace = await extraTrace(mine.sql, seed, mine.res, out.base.extra, V.base, mine.compat); } catch (e) { out.extraTrace = null; } }
    if (!out.base.ok && out.base.missingN && !(out.extraTrace && out.extraTrace.type === "fanout")) { try { out.journey = await journey(mine.sql, seed, out.base.missing, out.base.extra, mine.compat); } catch (e) { out.journey = null; } }
    out.variants = [];
    for (const v of V.list) {
      const r = await runMine(v.seed, mine.sql, null, mine.compat);
      const ok = !r.err && matchV(S, r.res, v);
      if (ok && misorder(r.res, S(r.res, v.expect) ? v.expect : v.alt)) setOrderNote(` (seen on the edge case "${v.label}")`);
      out.variants.push({ kind: v.kind, label: v.label, ok, err: r.err || null, mineRows: r.res ? r.res.rows.length : null, expRows: v.expect.rows.length });
      if (!ok && !out.example) {
        const t = v.seed.tables[v.table];
        out.example = { label: v.label, data: t ? { name: t.name, cols: t.cols.map((c) => c[0]), rows: t.rows.slice(0, 8), more: Math.max(0, t.rows.length - 8) } : null, mine: r.res ? trim(r.res) : null, expect: trim(v.expect), err: r.err || null };
      }
    }
    out.confidence = V.refsAgree >= 2 ? "high" : "medium";
    out.ok = out.base.ok && out.variants.every((v) => v.ok);
    const compat = !!mine.compat;
    out.trace = await trace(mine.sql, seed, 3000, mine.compat);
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
  // the reference's final ORDER BY, when every key is an output column (name or position): [{i, desc, name}]
  function orderKeys(sql, cols) {
    const m = maskQ(sql), re = /\bORDER\s+BY\b/gi, depth = (i) => { let d = 0; for (let j = 0; j < i; j++) { if (m[j] === "(") d++; else if (m[j] === ")") d--; } return d; };
    let x, at = -1;
    while ((x = re.exec(m))) if (depth(x.index) === 0) at = x.index + x[0].length;
    if (at < 0) return null;
    const names = cols.map((c) => String(c).toLowerCase()), out = [];
    // the final SELECT list, to match ORDER BY expressions (COUNT(*), e.salary) with the column computing them
    const sre = /\bSELECT\b/gi, nz = (e) => e.toLowerCase().replace(/\s+/g, "");
    let sel = -1;
    while ((x = sre.exec(m)) && x.index < at) if (depth(x.index) === 0) sel = x.index;
    let exprs = [];
    if (sel >= 0) {
      const st = sel + /^SELECT\s+(?:DISTINCT\s+)?/i.exec(m.slice(sel))[0].length;
      exprs = topSplit(sql.slice(st, clauseEnd(m, st, /^FROM\b/i)), ",").map((it) => nz(it.replace(/\s+(?:AS\s+)?("[^"]+"|\w+)$/i, (t, a) => (/^[\w.]+$/.test(it.trim()) ? t : ""))));
      if (exprs.length !== cols.length) exprs = [];
    }
    for (const it of topSplit(sql.slice(at, clauseEnd(m, at)), ",")) {
      const k = /^(.*?)(?:\s+(ASC|DESC))?(?:\s+NULLS\s+(FIRST|LAST))?$/is.exec(it.trim());
      if (!k) return null;
      const e = k[1].trim().replace(/^"(.*)"$/, "$1").replace(/^\w+\.(?=\w+$)/, "");
      let i = /^\d+$/.test(e) ? +e - 1 : names.indexOf(e.toLowerCase());
      if (i < 0) i = exprs.indexOf(nz(k[1].trim()));
      if (i < 0 || i >= cols.length) return null;
      const desc = /DESC/i.test(k[2] || "");
      out.push({ i, desc, nf: k[3] ? /FIRST/i.test(k[3]) : desc, name: cols[i] });
    }
    return out.length ? out : null;
  }
  function inOrder(res, keys) {
    const val = (v) => (v instanceof Date ? v.getTime() : typeof v === "number" ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? +v : v === null ? null : String(v));
    const cmp = (a, b) => {
      for (const { i, desc, nf } of keys) {
        const x = val(a[i]), y = val(b[i]);
        if (x === y) continue;
        if (x === null) return nf ? -1 : 1; // PostgreSQL default: NULLs last ascending, first descending
        if (y === null) return nf ? 1 : -1;
        const c = typeof x === typeof y ? (x < y ? -1 : 1) : String(x) < String(y) ? -1 : 1;
        return desc ? -c : c;
      }
      return 0;
    };
    for (let r = 1; r < res.rows.length; r++) if (cmp(res.rows[r - 1], res.rows[r]) > 0) return false;
    return true;
  }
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
      const dn = { mysql: "MySQL", sqlserver: "SQL Server", postgres: "PostgreSQL" }[r.dialect] || "PostgreSQL";
      if (r.shim && r.shim.length) L.push(r.dialect && r.dialect !== "postgres" ? `The learner writes ${dn}; it was translated to run (${r.shim.join(", ")}). Judge it as ${dn}; don't call those constructs errors.` : `The query uses MySQL/SQL Server syntax (${r.shim.join(", ")}) that real PostgreSQL rejects; it was translated to check the logic. Mention the PostgreSQL form.`);
      if (r.divDiffers) L.push("Its / relies on MySQL's decimal division: in PostgreSQL/SQL Server integer / integer truncates and the numbers would differ. Worth a portability remark (multiply by 1.0).");
      L.push(r.base.ok ? "On the sample data the query returns exactly the expected rows." :
        `On the sample data the result is WRONG: ${r.base.mineRows} row(s) x ${r.base.mineCols} col(s), expected ${r.base.expRows} x ${r.base.expCols}.`);
      if (r.colsNote) L.push(r.colsNote);
      if (r.orderNote) L.push(r.orderNote + " (Not counted as wrong.)");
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

  const api = { check, expected, journey, extraTrace, valueDiff, mutants, bugPuzzles, mutationKey, repairs, oneFix, REPAIRS, lint, variants, validVariants, shim, explainError, factsText, perfText, runMine, skeleton, techniques, techName, TECH, perfReview, indexIdeas, trace, COMPAT_SQL, _mysqlDiv: mysqlDiv, _nullsFlip: nullsFlip, _orderKeys: orderKeys, _inOrder: inOrder, _groupCols: groupCols, _cache: cache };
  root.SQLM_CHECK = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
