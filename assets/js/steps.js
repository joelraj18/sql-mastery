/* =========================================================================
   Step-through visualizer: splits a solution into the steps PostgreSQL runs
   (inputs → CTEs / subqueries → JOIN → WHERE → GROUP BY → window → SELECT →
   DISTINCT / ORDER BY / LIMIT) and shows, animates and explains each one.

   Three layers:
     plan(sql, seed)        → stages (pure parsing, no database)
     compute(db, stage)     → data for one stage (runs SQL on PGlite)
     view(stage, data)      → HTML + optional animation / hover behaviour
   plan and compute run in Node too, so every problem can be tested.
   ========================================================================= */
(function (root) {
  "use strict";
  const LAB = root.SQLM_LAB || (typeof require !== "undefined" ? require("./lab.js") : null);
  const scan = LAB.scan;

  /* =====================================================================
     Text helpers (all positions are offsets into the solution text)
     ===================================================================== */
  // drop comments (keeping strings and $$ bodies intact)
  function stripC(s) {
    let out = "", i = 0;
    const n = s.length;
    while (i < n) {
      const c = s[i], c2 = s.slice(i, i + 2);
      if (c2 === "--") { const j = s.indexOf("\n", i); i = j < 0 ? n : j; out += " "; continue; }
      if (c2 === "/*") { const j = s.indexOf("*/", i + 2); i = j < 0 ? n : j + 2; out += " "; continue; }
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < n) { if (s[j] === c) { if (s[j + 1] === c) { j += 2; continue; } break; } j++; }
        out += s.slice(i, j + 1); i = j + 1; continue;
      }
      if (c === "$") {
        const m = /^\$[A-Za-z_]*\$/.exec(s.slice(i));
        if (m) { const j = s.indexOf(m[0], i + m[0].length); const e = j < 0 ? n : j + m[0].length; out += s.slice(i, e); i = e; continue; }
      }
      out += c; i++;
    }
    return out.replace(/[ \t]+\n/g, "\n").trim();
  }
  // one line, single spaces (for labels)
  const flat = (s) => stripC(s).replace(/\s+/g, " ").trim();
  const short = (s, n = 48) => { const f = flat(s); return f.length > n ? f.slice(0, n - 1) + "…" : f; };

  function trimSpan(src, a, b) {
    for (;;) {
      while (a < b && /\s/.test(src[a])) a++;
      if (src.startsWith("--", a)) { const j = src.indexOf("\n", a); a = j < 0 || j >= b ? b : j + 1; continue; }
      if (src.startsWith("/*", a)) { const j = src.indexOf("*/", a); a = j < 0 ? b : Math.min(b, j + 2); continue; }
      break;
    }
    for (;;) {
      while (b > a && (/\s/.test(src[b - 1]) || src[b - 1] === ";")) b--;
      // a trailing "-- comment" line
      const ls = src.lastIndexOf("\n", b - 1) + 1;
      const line = src.slice(Math.max(a, ls), b);
      const k = commentStart(line);
      if (k >= 0 && Math.max(a, ls) + k > a) { b = Math.max(a, ls) + k; continue; }
      break;
    }
    return [a, b];
  }
  // index of a "--" comment start in one line (outside strings), or -1
  function commentStart(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === q) q = null; continue; }
      if (c === "'" || c === '"') { q = c; continue; }
      if (c === "-" && line[i + 1] === "-") return i;
    }
    return -1;
  }
  // tokens of src[a,b) with absolute offsets; depth is relative to the span
  function T(src, a, b) { return scan(src.slice(a, b)).map((t) => Object.assign({}, t, { s: t.s + a, e: t.e + a })); }
  function closeIdx(tk, i) { const d = tk[i].d; for (let k = i + 1; k < tk.length; k++) if (tk[k].t === ")" && tk[k].d === d) return k; return tk.length - 1; }
  function unwrap(src, a, b) {
    for (;;) {
      [a, b] = trimSpan(src, a, b);
      const tk = T(src, a, b);
      if (tk.length && tk[0].t === "(" && tk[0].s === a) {
        const j = closeIdx(tk, 0);
        if (j === tk.length - 1 && tk[j].e === b) { a += 1; b -= 1; continue; }
      }
      return [a, b];
    }
  }
  function stmtSpans(src) {
    const out = []; let a = 0;
    scan(src).forEach((t) => { if (t.t === ";" && t.d === 0) { out.push([a, t.s]); a = t.e; } });
    out.push([a, src.length]);
    return out.map(([x, y]) => trimSpan(src, x, y)).filter(([x, y]) => y > x && flat(src.slice(x, y)));
  }
  const unq = (s) => s.replace(/^"|"$/g, "");

  /* =====================================================================
     Parsing pieces of a query
     ===================================================================== */
  function withSpan(src, a, b) {
    const tk = T(src, a, b);
    if (!tk.length || tk[0].v !== "WITH") return null;
    let k = 1, recursive = false;
    if (tk[k] && tk[k].v === "RECURSIVE") { recursive = true; k++; }
    const ctes = [];
    while (k < tk.length) {
      const nameT = tk[k]; if (!nameT || nameT.t !== "w") return null;
      k++;
      let cols = "";
      if (tk[k] && tk[k].t === "(") { const j = closeIdx(tk, k); cols = src.slice(tk[k].s, tk[j].e); k = j + 1; }
      if (!tk[k] || tk[k].v !== "AS") return null;
      k++;
      if (tk[k] && tk[k].v === "NOT") k++;
      if (tk[k] && tk[k].v === "MATERIALIZED") k++;
      if (!tk[k] || tk[k].t !== "(") return null;
      const j = closeIdx(tk, k);
      ctes.push({ name: src.slice(nameT.s, nameT.e), cols, a: tk[k].e, b: tk[j].s, end: tk[j].e, nameA: nameT.s });
      k = j + 1;
      if (tk[k] && tk[k].t === "," && tk[k].d === 0) { k++; continue; }
      break;
    }
    if (!ctes.length) return null;
    const [ma, mb] = trimSpan(src, ctes[ctes.length - 1].end, b);
    return { recursive, ctes, mainA: ma, mainB: mb };
  }
  const prefixText = (ctes) => ctes.length ? `WITH ${ctes.some((c) => c.rec) ? "RECURSIVE " : ""}${ctes.map((c) => c.def).join(",\n")}\n` : "";

  function setOpSplit(src, a, b) {
    const tk = T(src, a, b).filter((t) => t.d === 0 && t.t === "w");
    const ops = [];
    for (let i = 0; i < tk.length; i++) {
      const t = tk[i];
      if (!["UNION", "INTERSECT", "EXCEPT"].includes(t.v)) continue;
      let e = t.e, label = t.v;
      const nx = tk[i + 1];
      if (nx && (nx.v === "ALL" || nx.v === "DISTINCT")) { e = nx.e; label += " " + nx.v; i++; }
      ops.push({ s: t.s, e, label });
    }
    if (!ops.length) return null;
    const parts = []; let s = a;
    ops.forEach((o) => { parts.push([s, o.s]); s = o.e; });
    parts.push([s, b]);
    return { ops, parts: parts.map(([x, y]) => trimSpan(src, x, y)) };
  }

  const CLAUSES = ["SELECT", "FROM", "WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT", "OFFSET", "FETCH"];
  function clauseSpans(src, a, b) {
    const tk = T(src, a, b).filter((t) => t.d === 0 && t.t === "w");
    if (!tk.length || tk[0].v !== "SELECT") return null;
    const marks = [];
    tk.forEach((t, i) => {
      if (!CLAUSES.includes(t.v)) return;
      if ((t.v === "GROUP" || t.v === "ORDER") && !(tk[i + 1] && tk[i + 1].v === "BY")) return;
      if (marks.some((m) => m.k === t.v)) return;
      marks.push({ k: t.v, kw: t.s, a: (t.v === "GROUP" || t.v === "ORDER") ? tk[i + 1].e : t.e });
    });
    const res = {};
    marks.forEach((m, i) => {
      const [x, y] = trimSpan(src, m.a, i + 1 < marks.length ? marks[i + 1].kw : b);
      res[m.k] = { kw: m.kw, a: x, b: y };
    });
    return res;
  }

  const JOINW = new Set(["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "NATURAL"]);
  function fromItems(src, a, b) {
    const top = T(src, a, b).filter((t) => t.d === 0);
    const items = [];
    let cur = { type: "FROM", a };
    const close = (end) => { if (cur.onA != null) cur.onB = end; else cur.itemB = end; items.push(cur); };
    for (let i = 0; i < top.length; i++) {
      const t = top[i];
      if (t.t === ",") { close(t.s); cur = { type: "CROSS JOIN", comma: true, a: t.e }; continue; }
      if (t.t === "w" && JOINW.has(t.v)) {
        let j = i; const words = [];
        while (j < top.length && top[j].t === "w" && JOINW.has(top[j].v)) { words.push(top[j].v); j++; }
        if (words[words.length - 1] !== "JOIN") continue;
        close(t.s);
        let type = words.filter((w) => w !== "OUTER").join(" ");
        if (type === "JOIN") type = "INNER JOIN";
        cur = { type, a: top[j - 1].e };
        i = j - 1; continue;
      }
      if (t.t === "w" && (t.v === "ON" || t.v === "USING") && cur.onA == null) { cur.itemB = t.s; cur.onKw = t.v; cur.onA = t.e; }
    }
    close(b);
    return items.map((it) => {
      const [x, y] = trimSpan(src, it.a, it.itemB);
      const r = { type: it.type, comma: !!it.comma, a: x, b: y, text: flat(src.slice(x, y)) };
      if (it.onA != null) { const [p, q] = trimSpan(src, it.onA, it.onB); r.on = { kw: it.onKw, a: p, b: q, text: flat(src.slice(p, q)) }; }
      Object.assign(r, itemInfo(src, x, y));
      return r;
    });
  }
  // alias / table name / subquery span of one FROM item
  function itemInfo(src, a, b) {
    const tk = T(src, a, b);
    const top = tk.filter((t) => t.d === 0);
    let k = 0;
    const out = { lateral: false };
    if (top[0] && top[0].v === "LATERAL") { out.lateral = true; k = 1; }
    if (top[k] && top[k].t === "(") {
      const i0 = tk.indexOf(top[k]), j = closeIdx(tk, i0);
      const inner = tk[i0 + 1];
      if (inner && (inner.v === "SELECT" || inner.v === "WITH")) { out.sub = true; out.subA = tk[i0].e; out.subB = tk[j].s; }
      const rest = tk.slice(j + 1).filter((t) => t.d === 0 && t.t === "w" && t.v !== "AS");
      out.alias = rest[0] ? src.slice(rest[0].s, rest[0].e) : null;
      return out;
    }
    const words = top.slice(k).filter((t) => t.t === "w" || t.t === "str");
    const name = words[0] ? src.slice(words[0].s, words[0].e) : "";
    // schema.table → last part
    const nm = /([A-Za-z_][\w]*)\s*$/.exec(src.slice(a, words[0] ? words[0].e : b));
    out.table = nm ? nm[1] : name;
    const after = words.slice(1).filter((t) => t.v !== "AS");
    out.alias = after.length ? unq(src.slice(after[after.length - 1].s, after[after.length - 1].e)) : out.table;
    if (/\(/.test(src.slice(a, b)) && !after.length) out.func = true;
    return out;
  }

  // split on AND / OR at the top level (BETWEEN … AND … and CASE … END aware)
  function splitBool(src, a, b, op) {
    const tk = T(src, a, b).filter((t) => t.d === 0 && t.t === "w");
    const cuts = []; let between = 0, kase = 0;
    tk.forEach((t) => {
      if (t.v === "CASE") { kase++; return; }
      if (t.v === "END" && kase) { kase--; return; }
      if (kase) return;
      if (t.v === "BETWEEN") { between++; return; }
      if (t.v === op) { if (op === "AND" && between > 0) { between--; return; } cuts.push(t); }
    });
    if (!cuts.length) return [[a, b]];
    const parts = []; let s = a;
    cuts.forEach((t) => { parts.push(trimSpan(src, s, t.s)); s = t.e; });
    parts.push(trimSpan(src, s, b));
    return parts.filter(([x, y]) => y > x);
  }

  const NOT_ALIAS = new Set("END NULL TRUE FALSE DESC ASC AND OR NOT IS IN LIKE ILIKE THEN ELSE WHEN CASE FROM AS BY OVER ROWS RANGE PRECEDING FOLLOWING ROW CURRENT UNBOUNDED DISTINCT ALL".split(" "));
  function aliasSplit(text) {
    const top = scan(text).filter((t) => t.d === 0);
    const last = top[top.length - 1], prev = top[top.length - 2];
    const isQuoted = last && last.t === "str" && text[last.s] === '"';
    if (last && (last.t === "w" || isQuoted) && prev) {
      if (prev.t === "w" && prev.v === "AS") return { expr: text.slice(0, prev.s).trim(), alias: unq(text.slice(last.s, last.e)) };
      const gap = text.slice(prev.e, last.s);
      const prevOk = prev.t === ")" || prev.t === "str" || (prev.t === "w" && !NOT_ALIAS.has(prev.v));
      if (/^\s+$/.test(gap) && prevOk && (isQuoted || !NOT_ALIAS.has(last.v))) return { expr: text.slice(0, last.s).trim(), alias: unq(text.slice(last.s, last.e)) };
    }
    return { expr: text.trim(), alias: null };
  }
  function selectList(src, a, b) {
    const tk = T(src, a, b);
    let distinct = false, s = a;
    if (tk[0] && tk[0].v === "DISTINCT") {
      if (tk[1] && tk[1].v === "ON") { const j = closeIdx(tk, 2); distinct = "on"; s = tk[j].e; }
      else { distinct = true; s = tk[0].e; }
    } else if (tk[0] && tk[0].v === "ALL") s = tk[0].e;
    const spans = []; let st = s;
    tk.filter((t) => t.d === 0 && t.t === "," && t.s >= s).forEach((t) => { spans.push(trimSpan(src, st, t.s)); st = t.e; });
    spans.push(trimSpan(src, st, b));
    return {
      distinct, listA: s,
      items: spans.filter(([x, y]) => y > x).map(([x, y]) => { const text = stripC(src.slice(x, y)); return Object.assign({ a: x, b: y, text }, aliasSplit(text)); }),
    };
  }
  const isBareCol = (e) => /^("?[A-Za-z_][\w]*"?\s*\.\s*)?"?[A-Za-z_][\w]*"?$/.test(e.trim()) && !/^(NULL|TRUE|FALSE)$/i.test(e.trim());
  const isStar = (e) => /^([A-Za-z_][\w]*\s*\.\s*)?\*$/.test(e.trim());
  const colName = (e) => { const m = /"?([A-Za-z_][\w]*)"?\s*$/.exec(e.trim()); return m ? m[1].toLowerCase() : e.trim().toLowerCase(); };

  // subqueries "(SELECT …)" inside src[a,b), outermost only
  function findSubs(src, a, b) {
    const tk = T(src, a, b), out = [];
    for (let i = 0; i < tk.length; i++) {
      if (tk[i].t !== "(" || !tk[i + 1] || !(tk[i + 1].v === "SELECT" || tk[i + 1].v === "WITH")) continue;
      const j = closeIdx(tk, i);
      const before = src.slice(Math.max(a, tk[i].s - 24), tk[i].s);
      const m = /(NOT\s+EXISTS|EXISTS|NOT\s+IN|IN|=|<>|!=|<=|>=|<|>|ANY|ALL)\s*$/i.exec(before);
      out.push({ a: tk[i].e, b: tk[j].s, outerA: tk[i].s, outerB: tk[j].e, op: m ? m[1].toUpperCase().replace(/\s+/g, " ") : "" });
      i = j;
    }
    return out;
  }
  // does a subquery reference a table alias that it doesn't define itself?
  function isCorrelated(src, sub, outerItems) {
    const text = stripC(src.slice(sub.a, sub.b)).replace(/'[^']*'/g, "''");
    const own = new Set();
    const tk = scan(text);
    tk.forEach((t, i) => {
      if (t.t !== "w" || !(t.v === "FROM" || t.v === "JOIN")) return;
      const n1 = tk[i + 1], n2 = tk[i + 2], n3 = tk[i + 3];
      if (n1 && n1.t === "w") { own.add(n1.v); if (n2 && n2.t === "w" && n2.v !== "AS" && !CLAUSES.includes(n2.v) && !JOINW.has(n2.v) && n2.v !== "ON") own.add(n2.v); if (n2 && n2.v === "AS" && n3) own.add(n3.v); }
    });
    // aliases of derived tables inside: ") alias"
    (text.match(/\)\s+(?:AS\s+)?([A-Za-z_]\w*)/gi) || []).forEach((m) => own.add(m.replace(/^\)\s+(?:AS\s+)?/i, "").toUpperCase()));
    const outer = new Set(outerItems.map((it) => (it.alias || "").toUpperCase()).concat(outerItems.map((it) => (it.table || "").toUpperCase())));
    const quals = (text.match(/\b([A-Za-z_]\w*)\s*\.\s*[A-Za-z_"*]/g) || []).map((m) => m.split(".")[0].trim().toUpperCase());
    return quals.some((q) => !own.has(q) && outer.has(q));
  }

  const AGG = new Set("COUNT SUM AVG MIN MAX STRING_AGG ARRAY_AGG PERCENTILE_CONT PERCENTILE_DISC MODE BOOL_AND BOOL_OR STDDEV STDDEV_POP STDDEV_SAMP VARIANCE JSON_AGG EVERY".split(" "));
  // aggregate calls (not windowed, not inside subqueries) in a piece of text
  function aggCalls(text) {
    const tk = scan(text), out = [];
    const subRanges = findSubs(text, 0, text.length);
    const inSub = (t) => subRanges.some((r) => t.s >= r.outerA && t.s < r.outerB);
    for (let i = 0; i < tk.length; i++) {
      const t = tk[i];
      if (t.t !== "w" || !AGG.has(t.v) || !tk[i + 1] || tk[i + 1].t !== "(" || inSub(t)) continue;
      const j = closeIdx(tk, i + 1);
      let k = j + 1, filter = null, within = null;
      if (tk[k] && tk[k].v === "FILTER" && tk[k + 1] && tk[k + 1].t === "(") {
        const f = closeIdx(tk, k + 1);
        filter = text.slice(tk[k + 1].e, tk[f].s).replace(/^\s*WHERE\s+/i, "").trim(); k = f + 1;
      }
      if (tk[k] && tk[k].v === "WITHIN" && tk[k + 2] && tk[k + 2].t === "(") {
        const f = closeIdx(tk, k + 2); within = text.slice(tk[k + 2].e, tk[f].s).replace(/^\s*ORDER\s+BY\s+/i, "").trim(); k = f + 1;
      }
      if (tk[k] && tk[k].v === "OVER") { i = j; continue; }
      let arg = text.slice(tk[i + 1].e, tk[j].s).trim();
      const distinct = /^DISTINCT\s+/i.test(arg);
      arg = splitTopText(arg.replace(/^DISTINCT\s+/i, "").replace(/\s+ORDER\s+BY\s+[\s\S]*$/i, ""))[0] || "";
      out.push({ fn: t.v, arg, distinct, filter, within, text: text.slice(t.s, tk[k - 1] ? tk[k - 1].e : tk[j].e) });
      i = j;
    }
    return out;
  }
  const hasAgg = (text) => aggCalls(text).length > 0;
  function hasWin(text) {
    const subRanges = findSubs(text, 0, text.length);
    return scan(text).some((t) => t.t === "w" && t.v === "OVER" && !subRanges.some((r) => t.s >= r.outerA && t.s < r.outerB));
  }
  // window calls in one select item: fn, args, PARTITION BY, ORDER BY, frame
  function parseWindows(text) {
    const tk = scan(text), out = [];
    for (let i = 0; i < tk.length; i++) {
      if (tk[i].t !== "w" || tk[i].v !== "OVER" || !tk[i + 1] || tk[i + 1].t !== "(") continue;
      // function call right before OVER: NAME ( … )
      let c = i - 1;
      if (tk[c] && tk[c].t === ")") {
        let o = c; while (o >= 0 && !(tk[o].t === "(" && tk[o].d === tk[c].d)) o--;
        const nameT = tk[o - 1];
        const fn = nameT && nameT.t === "w" ? nameT.v : "?";
        const argsText = text.slice(tk[o].e, tk[c].s);
        const args = splitTopText(argsText);
        const j = closeIdx(tk, i + 1);
        const spec = text.slice(tk[i + 1].e, tk[j].s);
        const st = scan(spec).filter((t) => t.d === 0 && t.t === "w");
        const at = (w, w2) => { const k = st.findIndex((t, n) => t.v === w && (!w2 || (st[n + 1] && st[n + 1].v === w2))); return k < 0 ? null : { s: st[k].s, e: w2 ? st[k + 1].e : st[k].e }; };
        const pb = at("PARTITION", "BY"), ob = at("ORDER", "BY");
        const fr = st.find((t) => ["ROWS", "RANGE", "GROUPS"].includes(t.v));
        const ends = [pb, ob, fr ? { s: fr.s } : null].filter(Boolean).map((x) => x.s).concat([spec.length]);
        const seg = (x) => x ? spec.slice(x.e, Math.min(...ends.filter((e) => e > x.s))).trim() : "";
        const orderText = seg(ob);
        out.push({
          fn, args, call: text.slice(nameT ? nameT.s : tk[o].s, tk[j].e),
          partition: seg(pb) ? splitTopText(seg(pb)) : [],
          orderText,
          order: orderText ? splitTopText(orderText).map((x) => ({ raw: x, expr: x.replace(/\s+(ASC|DESC)\b.*$|\s+NULLS\s+(FIRST|LAST)\s*$/i, "").trim(), desc: /\bDESC\b/i.test(x) })) : [],
          frame: fr ? spec.slice(fr.s).trim() : "",
        });
        i = j;
      }
    }
    return out;
  }
  function splitTopText(s) {
    const tk = scan(s), parts = []; let st = 0;
    tk.forEach((t) => { if (t.t === "," && t.d === 0) { parts.push(s.slice(st, t.s)); st = t.e; } });
    parts.push(s.slice(st));
    return parts.map((p) => stripC(p).trim()).filter(Boolean);
  }
  // first CASE expression in text → branches and an expression returning the branch number
  function parseCase(text) {
    const tk = scan(text);
    const i = tk.findIndex((t) => t.t === "w" && t.v === "CASE");
    if (i < 0) return null;
    const d = tk[i].d; let nest = 0, end = -1; const parts = [];
    for (let k = i; k < tk.length; k++) {
      const t = tk[k];
      if (t.d !== d || t.t !== "w") continue;
      if (t.v === "CASE") { nest++; continue; }
      if (t.v === "END") { nest--; if (nest === 0) { end = k; break; } continue; }
      if (nest === 1 && (t.v === "WHEN" || t.v === "THEN" || t.v === "ELSE")) parts.push(t);
    }
    if (end < 0 || !parts.length) return null;
    const operand = text.slice(tk[i].e, parts[0].s).trim();
    const br = [];
    parts.forEach((p, k) => {
      const body = text.slice(p.e, k + 1 < parts.length ? parts[k + 1].s : tk[end].s).trim();
      if (p.v === "WHEN") br.push({ cond: body });
      else if (p.v === "THEN" && br.length) br[br.length - 1].val = body;
      else if (p.v === "ELSE") br.push({ isElse: true, val: body });
    });
    const hasElse = br.some((x) => x.isElse);
    const idExpr = `CASE ${operand} ${br.map((x, n) => x.isElse ? `ELSE ${n + 1}` : `WHEN ${x.cond} THEN ${n + 1}`).join(" ")}${hasElse ? "" : " ELSE 0"} END`;
    return { text: text.slice(tk[i].s, tk[end].e), operand, branches: br, idExpr, hasElse };
  }
  const num = (s) => { const m = /\d+/.exec(s || ""); return m ? +m[0] : null; };

  /* =====================================================================
     PLAN: the list of stages
     ===================================================================== */
  function tablesUsed(text, seed) {
    const words = new Set(scan(text.replace(/\$[A-Za-z_]*\$/g, " ")).filter((t) => t.t === "w").map((t) => t.v));
    return seed ? seed.tables.filter((t) => words.has(t.name.toUpperCase())) : [];
  }
  function plan(sql, seed) {
    const src = sql;
    const out = [];
    const script = !seed || !!seed.check;
    if (script) planScript(src, seed, out);
    else {
      tablesUsed(src, seed).forEach((t) => out.push({
        kind: "input", sec: "Input", chip: t.name, title: `Table ${t.name}`, table: t.name, focus: [],
        run: `SELECT * FROM ${t.name.toLowerCase()}`,
        explain: `The input table <code>${esc(t.name)}</code> from the problem's example data.`,
      }));
      const [a, b] = stmtSpans(src)[0] || [0, src.length];
      planQuery({ src, ctes: [], sec: "Main", role: "top", out }, a, b);
    }
    out.forEach((s) => { if (s.src == null) s.src = src; });
    // the main section only needs a label when there are other sections
    const secs = new Set(out.map((s) => s.sec));
    if (secs.size <= 2 && [...secs].every((x) => x === "Input" || x === "Main")) out.forEach((s) => { if (s.sec === "Main") s.sec = ""; });
    return out;
  }

  function planQuery(ctx, a, b) {
    const src = ctx.src;
    [a, b] = unwrap(src, a, b);
    const w = withSpan(src, a, b);
    if (w) {
      let ctes = ctx.ctes.slice();
      w.ctes.forEach((c) => {
        const body = stripC(src.slice(c.a, c.b));
        const isRec = w.recursive && new RegExp("\\b" + c.name + "\\b", "i").test(body);
        const def = { def: `${c.name}${c.cols ? " " + c.cols : ""} AS (\n${body}\n)`, rec: w.recursive };
        if (isRec) {
          ctx.out.push({ kind: "final", role: "cte", sec: `WITH ${c.name}`, chip: c.name, title: `WITH RECURSIVE ${c.name}`, focus: [[c.nameA, c.end]],
            final: prefixText(ctes.concat(def)) + `SELECT * FROM ${c.name}`, name: c.name, recursive: true });
        } else planQuery(Object.assign({}, ctx, { ctes, sec: `WITH ${c.name}`, role: "cte", name: c.name }), c.a, c.b);
        ctes = ctes.concat(def);
      });
      return planQuery(Object.assign({}, ctx, { ctes, sec: ctx.role === "top" ? "Main" : ctx.sec }), w.mainA, w.mainB);
    }
    const so = setOpSplit(src, a, b);
    if (so) return planSetOp(ctx, a, b, so);
    const cl = clauseSpans(src, a, b);
    if (!cl) {
      ctx.out.push(finalStage(ctx, a, b, null, null));
      return;
    }
    planSelect(ctx, a, b, cl);
  }

  function planSetOp(ctx, a, b, so) {
    const P = prefixText(ctx.ctes);
    const parts = so.parts.map(([x, y], i) => {
      const [p, q] = unwrap(ctx.src, x, y);
      return { a: p, b: q, text: stripC(ctx.src.slice(p, q)), label: `Part ${i + 1}` };
    });
    parts.forEach((pt, i) => planQuery(Object.assign({}, ctx, { sec: `${ctx.role === "top" ? "" : ctx.sec + " · "}Part ${i + 1}`, role: "part", name: pt.label }), pt.a, pt.b));
    const op = so.ops.map((o) => o.label);
    ctx.out.push({
      kind: "union", sec: ctx.sec, role: ctx.role, chip: ctx.role === "top" ? "Result" : ctx.role === "cte" ? ctx.name : op[0], name: ctx.name,
      title: `${op[0]}${ctx.role === "cte" ? ` → ${ctx.name}` : ctx.role === "top" ? " → result" : ""}`,
      focus: so.ops.map((o) => [o.s, o.e]), parts: parts.map((p) => P + p.text), partLabels: parts.map((p) => p.label), ops: op,
      whole: P + stripC(ctx.src.slice(a, b)),
    });
  }

  function planSelect(ctx, a, b, cl) {
    const src = ctx.src, P = prefixText(ctx.ctes), out = ctx.out;
    const S = (k) => (cl[k] ? stripC(src.slice(cl[k].a, cl[k].b)) : "");
    const span = (k) => (cl[k] ? [cl[k].kw, cl[k].b] : null);
    const sl = selectList(src, cl.SELECT.a, cl.SELECT.b);
    const from = S("FROM"), where = S("WHERE"), group = S("GROUP"), having = S("HAVING");
    const items = from ? fromItems(src, cl.FROM.a, cl.FROM.b) : [];
    const start = out.length;
    const words = [...new Set(scan(stripC(src.slice(cl.SELECT.a, b))).filter((t) => t.t === "w").map((t) => t.v.toLowerCase()))];
    const base = { P, from, where, group, having, sec: ctx.sec, role: ctx.role, aliases: items.length > 1 ? items.map((it) => it.alias) : null, words };

    // 1. subqueries in FROM, then uncorrelated subqueries elsewhere: they run first
    const inner = (label) => `${ctx.sec && ctx.sec !== "Main" ? ctx.sec + " · " : ""}${label}`.trim();
    items.forEach((it) => { if (it.sub) planQuery(Object.assign({}, ctx, { sec: inner(`Subquery ${it.alias || ""}`), role: "derived", name: it.alias || "subquery" }), it.subA, it.subB); });
    const subs = [];
    ["SELECT", "WHERE", "HAVING"].forEach((k) => { if (cl[k]) findSubs(src, cl[k].a, cl[k].b).forEach((s) => subs.push(Object.assign(s, { clause: k }))); });
    let nSub = 0;
    subs.forEach((s) => {
      s.correlated = isCorrelated(src, s, items);
      if (s.correlated) return;
      nSub++;
      planQuery(Object.assign({}, ctx, { sec: inner(`Subquery ${subs.filter((x) => !x.correlated).length > 1 ? nSub : ""}`), role: "sub", name: "subquery",
        usedIn: usedText(src, cl[s.clause], s), clause: s.clause, subOp: s.op }), s.a, s.b);
    });
    const corr = subs.filter((s) => s.correlated);

    // 2. JOIN
    if (items.length > 1) {
      out.push(Object.assign({}, base, {
        kind: "join", chip: items.some((it) => it.type.startsWith("LEFT")) ? "LEFT JOIN" : items.some((it) => it.type.startsWith("FULL")) ? "FULL JOIN" : items.every((it, i) => !i || it.type === "CROSS JOIN") ? "CROSS JOIN" : "JOIN",
        title: "FROM + JOIN", focus: [span("FROM")],
        items: items.map((it) => ({ text: it.text, alias: it.alias, table: it.table, type: it.type, comma: it.comma, on: it.on ? it.on.text : "", onKw: it.on ? it.on.kw : "", lateral: it.lateral, sub: !!it.sub })),
      }));
    }
    // 3. WHERE
    if (where) {
      let parts = splitBool(src, cl.WHERE.a, cl.WHERE.b, "AND"), op = "AND";
      if (parts.length === 1) { const ors = splitBool(src, cl.WHERE.a, cl.WHERE.b, "OR"); if (ors.length > 1) { parts = ors; op = "OR"; } }
      out.push(Object.assign({}, base, {
        kind: "where", chip: "WHERE", title: "WHERE", focus: [span("WHERE")], op,
        conds: parts.map(([x, y]) => stripC(src.slice(x, y))),
        corr: corr.filter((s) => s.clause === "WHERE").map((s) => s.op),
      }));
    }
    // 4. GROUP BY (or aggregates over all rows)
    const aggInSel = sl.items.some((it) => hasAgg(it.text) && !hasWin(it.text)) || sl.items.some((it) => hasAgg(it.text));
    if (group || aggInSel || (having && hasAgg(having))) {
      const raw = group ? splitTopText(group) : [];
      const resolved = raw.map((g) => {
        if (/^\d+$/.test(g)) return sl.items[+g - 1] ? sl.items[+g - 1].expr : g;
        const hit = sl.items.find((it) => it.alias && it.alias.toLowerCase() === unq(g).toLowerCase() && !isBareCol(it.expr) ? true : false);
        return hit ? hit.expr : g;
      });
      const variants = [resolved, raw].filter((v, i, arr) => arr.findIndex((w2) => w2.join() === v.join()) === i);
      const aggs = [];
      sl.items.concat(having ? [{ text: having, alias: null }] : []).forEach((it) => aggCalls(it.text).forEach((ag) => { if (!aggs.some((x) => x.text === ag.text)) aggs.push(ag); }));
      const argCols = [];
      aggs.forEach((ag) => {
        if (ag.arg && ag.arg !== "*" && !isBareCol(ag.arg) && !argCols.some((c) => c.expr === ag.arg)) argCols.push({ expr: ag.arg, label: `${ag.fn}( ${short(ag.arg, 40)} )` });
        if (ag.filter && !argCols.some((c) => c.expr === ag.filter)) argCols.push({ expr: `(${ag.filter}) IS TRUE`, label: `FILTER: ${short(ag.filter, 36)}`, bool: true });
        if (ag.within && !argCols.some((c) => c.expr === ag.within)) argCols.push({ expr: ag.within, label: `${ag.fn} reads ${short(ag.within, 30)}` });
      });
      const isConst = (e) => /^('([^']|'')*'|-?\d+(\.\d+)?|NULL|TRUE|FALSE)$/i.test(e.trim());
      const sumItems = sl.items.filter((it) => !hasWin(it.text) && !isStar(it.expr) && !isConst(it.expr) && (hasAgg(it.text) || !group)).map((it) => ({ expr: it.expr, label: it.alias || short(it.expr, 34) }));
      if (having) aggCalls(having).forEach((ag) => { if (!sumItems.some((x) => flat(x.expr).toLowerCase() === flat(ag.text).toLowerCase())) sumItems.push({ expr: ag.text, label: short(ag.text, 34), having: true }); });
      const focus = [span("GROUP"), span("HAVING")].filter(Boolean).concat(sl.items.filter((it) => hasAgg(it.text)).map((it) => [it.a, it.b]));
      out.push(Object.assign({}, base, {
        kind: "group", chip: group ? (having ? "GROUP / HAVING" : "GROUP BY") : "aggregate", title: group ? (having ? "GROUP BY + HAVING" : "GROUP BY") : "Aggregate all rows",
        implicit: !group, variants: group ? variants : [[]], argCols: argCols.slice(0, 4), sumItems: sumItems.slice(0, 5), focus,
        keyLabels: raw.map((g) => short(g, 30)),
      }));
    }
    // 5. window functions
    const winItems = sl.items.filter((it) => hasWin(it.text));
    let last = null;
    if (winItems.length) {
      const wins = winItems.map((it) => ({ expr: it.expr, label: it.alias || short(it.expr, 30), w: parseWindows(it.text)[0] })).filter((x) => x.w);
      if (wins.length) {
        const w0 = wins[0].w;
        out.push(last = Object.assign({}, base, {
          kind: "window", chip: "WINDOW", title: `Window: ${wins.map((x) => x.w.fn).filter((f, i, arr) => arr.indexOf(f) === i).join(", ")}`,
          focus: winItems.map((it) => [it.a, it.b]),
          nonWin: sl.items.filter((it) => !hasWin(it.text)).map((it) => it.text),
          wins, partition: w0.partition, order: w0.order, orderText: w0.orderText,
        }));
      }
    } else if (!group && !aggInSel && from) {
      // 6. SELECT computes expressions
      const comps = sl.items.filter((it) => !isStar(it.expr) && !isBareCol(it.expr)).map((it) => ({ expr: it.expr, label: it.alias || short(it.expr, 30), kase: parseCase(it.expr) }));
      if (comps.length) out.push(last = Object.assign({}, base, {
        kind: "compute", chip: comps.some((c) => c.kase) ? "CASE" : "SELECT", title: "SELECT computes columns",
        focus: sl.items.filter((it) => !isStar(it.expr) && !isBareCol(it.expr)).map((it) => [it.a, it.b]), comps,
      }));
    }
    // 7. DISTINCT / ORDER BY / LIMIT and the output
    const fin = finalStage(ctx, a, b, cl, sl);
    const nested = ctx.role !== "top" && ctx.role !== "sub";
    const plain = !fin.distinct && !fin.order && fin.limit == null && fin.offset == null;
    const skip = plain && ((ctx.role === "part") || (nested && last && out.length > start && out[out.length - 1] === last));
    if (!skip) out.push(fin);
    else if (last) last.endsScope = ctx.name;
  }

  function usedText(src, c, s) {
    const before = flat(src.slice(Math.max(c.a, s.outerA - 50), s.outerA)).split(/\b(?=AND\b|OR\b|WHEN\b)/i).pop().trim();
    const after = flat(src.slice(s.outerB, Math.min(c.b, s.outerB + 40))).split(/[,\n]|\b(?:AND|OR|THEN)\b/i)[0].trim();
    return `${before ? before + " " : ""}(…)${after ? " " + after : ""}`;
  }
  function finalStage(ctx, a, b, cl, sl) {
    const src = ctx.src, P = prefixText(ctx.ctes);
    const st = { kind: "final", sec: ctx.sec, role: ctx.role, name: ctx.name, P, final: P + stripC(src.slice(a, b)), focus: [] };
    const chips = { top: "Result", cte: ctx.name, derived: ctx.name, sub: "subquery", part: ctx.name };
    st.chip = chips[ctx.role] || "Result";
    st.title = { top: "Result", cte: `WITH ${ctx.name} → its rows`, derived: `Subquery ${ctx.name} → its rows`, sub: "Subquery result", part: `${ctx.name} result` }[ctx.role] || "Result";
    if (ctx.role === "sub") { st.usedIn = ctx.usedIn; st.clause = ctx.clause; st.subOp = ctx.subOp; }
    if (!cl || !sl) { st.focus = [[a, b]]; return st; }
    const cut = (keys) => Math.min(...keys.map((k) => (cl[k] ? cl[k].kw : b)), b);
    const list = stripC(src.slice(sl.listA, cl.SELECT.b));
    const fromOn = cl.FROM ? stripC(src.slice(cl.FROM.kw, b)) : "";
    st.distinct = !!sl.distinct && sl.distinct !== "on";
    st.order = cl.ORDER ? stripC(src.slice(cl.ORDER.a, cl.ORDER.b)) : "";
    st.limit = cl.LIMIT ? num(src.slice(cl.LIMIT.a, cl.LIMIT.b)) : cl.FETCH ? num(src.slice(cl.FETCH.a, cl.FETCH.b)) || 1 : null;
    st.offset = cl.OFFSET ? num(src.slice(cl.OFFSET.a, cl.OFFSET.b)) : null;
    if (cl.LIMIT && /OFFSET/i.test(src.slice(cl.LIMIT.a, cl.LIMIT.b))) st.offset = num(src.slice(cl.LIMIT.a, cl.LIMIT.b).split(/OFFSET/i)[1]);
    if (cl.FROM && sl.distinct !== "on") {
      const preEnd = cut(["ORDER", "LIMIT", "OFFSET", "FETCH"]), sortEnd = cut(["LIMIT", "OFFSET", "FETCH"]);
      st.pre = `${P}SELECT ${list} ${stripC(src.slice(cl.FROM.kw, preEnd))}`;
      if (st.order || st.limit != null || st.offset != null) st.sorted = `${P}SELECT ${st.distinct ? "DISTINCT " : ""}${list} ${stripC(src.slice(cl.FROM.kw, sortEnd))}`;
    }
    void fromOn;
    st.focus = ctx.role === "top" ? [[cl.SELECT.kw, cl.SELECT.b]].concat(["ORDER", "LIMIT", "OFFSET", "FETCH"].filter((k) => cl[k]).map((k) => [cl[k].kw, cl[k].b])) : [[a, b]];
    return st;
  }

  /* ---------------------------------------------------------------------
     Scripts: UPDATE / DELETE, functions, procedures, triggers
     --------------------------------------------------------------------- */
  function planScript(src, seed, out) {
    const spans = stmtSpans(src);
    const lead = ([a, b]) => scan(src.slice(a, b)).filter((t) => t.t === "w").slice(0, 4).map((t) => t.v);
    if (seed) tablesUsed(src + " " + (seed.check || ""), seed).forEach((t) => out.push({
      kind: "input", sec: "Before", chip: t.name, title: `${t.name} (before)`, table: t.name, focus: [],
      run: `SELECT * FROM ${t.name.toLowerCase()}`, explain: `The table before the statement runs.`,
    }));
    let ddl = null;
    spans.forEach((sp, i) => {
      const w = lead(sp), text = stripC(src.slice(sp[0], sp[1])), prev = spans.slice(0, i).map(([x, y]) => stripC(src.slice(x, y)));
      if (w[0] === "CREATE" || w[0] === "DROP" || w[0] === "ALTER") {
        // a SQL function whose body is one query: walk through the body
        const fn = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/i.exec(text);
        const body = /\$\$([\s\S]*)\$\$\s*LANGUAGE\s+sql/i.exec(text);
        if (fn && body && seed && /^\s*(SELECT|WITH)\b/i.test(stripC(body[1]))) {
          const params = fn[2].split(",").map((p) => p.trim().split(/\s+/)[0]).filter(Boolean);
          const val = 2;
          const sub = stripC(body[1]).replace(new RegExp("\\b(" + params.join("|") + ")\\b", "gi"), (m) => String(val));
          const before = out.length;
          planQuery({ src: sub, ctes: [], sec: `Inside ${fn[1]}(${val})`, role: "top", out }, 0, sub.length);
          for (let k = before; k < out.length; k++) { out[k].src = sub; if (out[k].kind === "final" && out[k].role === "top") { out[k].chip = `returns`; out[k].title = `${fn[1]}(${val}) returns`; } }
          out.push({ kind: "exec", sec: "Call it", chip: "call", title: `Calling ${fn[1]}( )`, focus: [sp], prev: prev.concat(text), stmt: seed.check, check: true,
            explain: `The function is created once, then called with different arguments. Each call runs the query above with its own N.` });
          return;
        }
        if (!ddl) { ddl = { kind: "ddl", sec: "Setup", chip: "", title: "", focus: [], prev, stmts: [], names: [] }; out.push(ddl); }
        ddl.focus.push(sp); ddl.stmts.push(text);
        const m = /CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|FUNCTION|PROCEDURE|TRIGGER|VIEW|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_]\w*)/i.exec(text);
        if (m) ddl.names.push({ kind: m[1].toLowerCase(), name: m[2] });
        ddl.chip = ddl.names.length === 1 ? `CREATE ${ddl.names[0].kind.toUpperCase()}` : "CREATE …";
        ddl.title = "Setup: " + ddl.names.map((n) => `${n.kind} ${n.name}`).join(", ");
        ddl.upto = prev.concat(text);
        return;
      }
      ddl = null;
      if (w[0] === "DELETE") {
        const m = /^DELETE\s+FROM\s+([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?(?:\s+USING\s+([\s\S]*?))?(?:\s+WHERE\s+([\s\S]*))?$/i.exec(text);
        if (m && !/^(USING|WHERE)$/i.test(m[2] || "")) {
          const tbl = m[1], al = m[2] || m[1];
          out.push({ kind: "dmlpick", op: "DELETE", sec: seed ? "DELETE" : "Run", chip: "which rows?", title: "DELETE: which rows match?", focus: [sp], prev, table: tbl, alias: al, using: m[3] ? stripC(m[3]) : "", where: m[4] ? stripC(m[4]) : "" });
        }
      } else if (w[0] === "UPDATE") {
        const m = /^UPDATE\s+([A-Za-z_]\w*)(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?\s+SET\s+([\s\S]*?)(?:\s+FROM\s+([\s\S]*?))?(?:\s+WHERE\s+([\s\S]*))?$/i.exec(text);
        if (m && !/^SET$/i.test(m[2] || "")) {
          const sets = splitTopText(m[3]).map((x) => { const k = x.indexOf("="); return { col: x.slice(0, k).trim(), expr: x.slice(k + 1).trim(), kase: parseCase(x.slice(k + 1)) }; });
          out.push({ kind: "dmlpick", op: "UPDATE", sec: seed ? "UPDATE" : "Run", chip: "new values", title: "UPDATE: new values", focus: [sp], prev, table: m[1], alias: m[2] || m[1], sets, fromX: m[4] ? stripC(m[4]) : "", where: m[5] ? stripC(m[5]) : "" });
        }
      }
      const isSel = w[0] === "SELECT" || w[0] === "WITH" || w[0] === "CALL";
      const callsFn = isSel && /\b[A-Za-z_]\w*\s*\(/.test(text) && !/\bFROM\b/i.test(text);
      out.push({
        kind: "exec", sec: seed ? "After" : w[0] === "INSERT" ? "Setup" : "Run", focus: [sp], prev, stmt: text, check: false,
        chip: seed ? "After" : w[0] === "SELECT" ? (callsFn ? "call" : "SELECT") : w[0],
        title: seed ? "After the statement" : `${short(text, 46)}${callsFn ? " (calls the function)" : ""}`,
        seedCheck: seed ? seed.check : null,
      });
    });
    // statements written as "-- … ;  -- should fail" comments
    (src.match(/^--\s*(.+?;)\s*--\s*should fail.*$/gim) || []).forEach((line) => {
      const s = /^--\s*(.+?);\s*--/.exec(line)[1];
      const at = src.indexOf(line);
      out.push({ kind: "fail", sec: "Bad input", chip: "✕ bad input", title: "This one must fail", focus: [[at, at + line.length]], prev: spans.map(([x, y]) => stripC(src.slice(x, y))), stmt: s,
        explain: "This statement breaks a rule, so the database must reject it with your error:" });
    });
  }

  /* =====================================================================
     COMPUTE: run the SQL behind one stage
     ===================================================================== */
  const isTrue = (v) => v === true || v === "true" || v === "t";
  const keyOf = (row) => row.map((v) => LAB.norm(v)).join("\u0001");
  async function q(db, sql) { return LAB.q(db, sql); }
  async function tryQ(db, list) {
    let err = null;
    for (const sql of list) { try { return await q(db, sql); } catch (e) { err = e; } }
    throw err;
  }
  const QI = (s) => '"' + s.replace(/"/g, '""') + '"';
  // keep only the columns the query mentions, when there are many
  function pickCols(r, st, max) {
    if (!st.words || r.cols.length <= max) return r;
    const w = new Set(st.words);
    let keep = r.cols.map((c, i) => (w.has(c.split(".").pop().toLowerCase()) ? i : -1)).filter((i) => i >= 0);
    if (!keep.length) return r;
    return { cols: keep.map((i) => r.cols[i]), rows: r.rows.map((row) => keep.map((i) => row[i])), hidden: r.cols.length - keep.length };
  }
  // "alias.col" labels for SELECT * over several tables (same order as *)
  async function qualify(db, st, cols) {
    if (!st.aliases) return cols;
    try {
      const out = [];
      for (const a of st.aliases) { const r = await q(db, `${st.P}SELECT ${a}.* FROM ${st.from} LIMIT 0`); r.cols.forEach((c) => out.push(`${a}.${c}`)); }
      return out.length === cols.length ? out : cols;
    } catch (e) { return cols; }
  }

  async function compute(db, st) {
    const f = COMPUTE[st.kind];
    return f ? f(db, st) : COMPUTE.final(db, st);
  }

  const COMPUTE = {
    async input(db, st) { const r = await q(db, st.run); return { r }; },

    async join(db, st) {
      const al = st.items.map((it) => it.alias);
      const sel = al.map((x, i) => `to_json(${x})::text AS "__r${i}"`).join(", ");
      const r = await q(db, `${st.P}SELECT ${sel}, * FROM ${st.from}`);
      const n = al.length;
      const sources = [];
      for (let i = 0; i < n; i++) {
        const it = st.items[i];
        let s = null;
        if (!it.lateral) {
          try { s = await q(db, `${st.P}SELECT to_json(${al[i]})::text AS "__r", * FROM ${it.text}`); } catch (e) { s = null; }
        }
        if (!s) { // derive the source rows from the joined rows (LATERAL, functions)
          const seen = new Map();
          r.rows.forEach((row) => { const j = row[i]; if (j != null && !seen.has(j)) seen.set(j, JSON.parse(j)); });
          const first = [...seen.values()][0];
          const obj = first && typeof first === "object";
          const keys = obj ? Object.keys(first) : [al[i]];
          s = { cols: ["__r"].concat(keys), rows: [...seen.entries()].map(([j, o]) => [j].concat(obj ? keys.map((k) => (o[k] == null ? null : String(o[k]))) : [o == null ? null : String(o)])), derived: true };
        }
        const idx = new Map();
        s.rows.forEach((row, k) => { if (!idx.has(row[0])) idx.set(row[0], k); });
        sources.push({ label: it.text, alias: al[i], type: it.type, on: it.on, onKw: it.onKw, comma: it.comma, cols: s.cols.slice(1), rows: s.rows.map((x) => x.slice(1)), derived: !!s.derived, idx });
      }
      const links = r.rows.map((row) => sources.map((s, i) => (row[i] == null ? -1 : s.idx.has(row[i]) ? s.idx.get(row[i]) : -1)));
      sources.forEach((s, i) => { s.used = s.rows.map((_, k) => links.some((l) => l[i] === k)); delete s.idx; });
      return { sources, result: { cols: r.cols.slice(n), rows: r.rows.map((x) => x.slice(n)) }, links };
    },

    async where(db, st) {
      const conds = st.conds.length > 1 ? st.conds : [];
      const sel = [`((${st.where}) IS TRUE) AS "__keep"`].concat(conds.map((c, i) => `(${c}) AS "__c${i}"`)).join(", ");
      const r = await q(db, `${st.P}SELECT ${sel}, * FROM ${st.from}`);
      const k = 1 + conds.length;
      return {
        keep: r.rows.map((x) => isTrue(x[0])),
        conds: conds.map((c, i) => ({ text: c, vals: r.rows.map((x) => (x[1 + i] == null ? null : isTrue(x[1 + i]))) })),
        r: pickCols({ cols: await qualify(db, st, r.cols.slice(k)), rows: r.rows.map((x) => x.slice(k)) }, st, 6),
      };
    },

    async group(db, st) {
      const w = st.where ? ` WHERE ${st.where}` : "";
      let lastErr = null;
      for (const gx of st.variants) {
        try {
          const g = gx.map((e, i) => `${e} AS "__g${i}"`);
          const a = st.argCols.map((c, i) => `${c.expr} AS "__a${i}"`);
          const r = await q(db, `${st.P}SELECT row_number() OVER () AS "__ord"${g.concat(a).map((x) => ", " + x).join("")}, * FROM ${st.from}${w}${gx.length ? ` ORDER BY ${gx.map((_, i) => `"__g${i}"`).join(", ")}, "__ord"` : ` ORDER BY "__ord"`}`);
          const k = gx.length, na = a.length;
          let sums = null;
          try {
            const sx = st.sumItems.map((it, i) => `${it.expr} AS "__s${i}"`);
            const hv = st.having ? [`((${st.having}) IS TRUE) AS "__pass"`] : [];
            const cols = g.concat(sx, hv);
            if (cols.length) sums = await q(db, `${st.P}SELECT ${cols.join(", ")} FROM ${st.from}${w}${gx.length ? ` GROUP BY ${gx.join(", ")}` : ""}`);
          } catch (e) { sums = null; }
          const bands = new Map();
          r.rows.forEach((row) => { const key = keyOf(row.slice(1, 1 + k)); if (!bands.has(key)) bands.set(key, bands.size); });
          const summary = {};
          if (sums) sums.rows.forEach((row) => {
            const key = keyOf(row.slice(0, k));
            summary[key] = { vals: st.sumItems.map((it, i) => ({ label: it.label, v: row[k + i] })), pass: st.having ? isTrue(row[row.length - 1]) : true, keys: row.slice(0, k) };
          });
          return {
            gx, k, ord: r.rows.map((x) => +x[0] - 1),
            band: r.rows.map((x) => bands.get(keyOf(x.slice(1, 1 + k)))),
            keys: [...bands.keys()],
            summary: [...bands.keys()].map((key) => summary[key] || null),
            args: st.argCols.map((c, i) => ({ label: c.label, bool: !!c.bool, vals: r.rows.map((x) => x[1 + k + i]) })),
            r: pickCols({ cols: await qualify(db, st, r.cols.slice(1 + k + na)), rows: r.rows.map((x) => x.slice(1 + k + na)) }, st, 3),
          };
        } catch (e) { lastErr = e; }
      }
      throw lastErr;
    },

    async window(db, st) {
      const w = st.where ? ` WHERE ${st.where}` : "", g = st.group ? ` GROUP BY ${st.group}` : "", h = st.having ? ` HAVING ${st.having}` : "";
      const sortBy = st.partition.concat(st.order.map((o) => o.raw));
      const extras = [`row_number() OVER () AS "__ord"`, `row_number() OVER (${sortBy.length ? "ORDER BY " + sortBy.join(", ") : ""}) AS "__srt"`]
        .concat(st.partition.map((p, i) => `${p} AS "__p${i}"`), st.order.map((o, i) => `${o.expr} AS "__o${i}"`));
      const wins = st.wins.map((x, i) => `${x.expr} AS "__w${i}"`);
      const body = st.nonWin.concat(wins);
      const r = await q(db, `${st.P}SELECT ${extras.join(", ")}, ${body.join(", ")} FROM ${st.from}${w}${g}${h}`);
      const np = st.partition.length, no = st.order.length, ne = 2 + np + no;
      const rows = r.rows.map((x) => ({ ord: +x[0] - 1, srt: +x[1] - 1, p: keyOf(x.slice(2, 2 + np)), o: x.slice(2 + np, ne), pv: x.slice(2, 2 + np), vals: x.slice(ne) }));
      rows.sort((x, y) => x.srt - y.srt);
      const cols = r.cols.slice(ne);
      const nw = wins.length;
      return {
        cols, winCols: st.wins.map((_, i) => cols.length - nw + i), labels: cols.map((c, i) => (i >= cols.length - nw ? st.wins[i - (cols.length - nw)].label : c)),
        rows: rows.map((x) => x.vals), ord: rows.map((x) => x.ord), part: rows.map((x) => x.p), pvals: rows.map((x) => x.pv), ovals: rows.map((x) => x.o.map((v) => LAB.norm(v))),
      };
    },

    async compute(db, st) {
      const w = st.where ? ` WHERE ${st.where}` : "";
      const base = await q(db, `${st.P}SELECT * FROM ${st.from}${w} LIMIT 0`);
      const qcols = await qualify(db, st, base.cols);
      const words = new Set(st.comps.map((c) => scan(c.expr).filter((t) => t.t === "w").map((t) => t.v.toLowerCase())).flat());
      let keep = base.cols.map((c, i) => (words.has(c.toLowerCase()) ? i : -1)).filter((i) => i >= 0);
      if (!keep.length) keep = base.cols.map((_, i) => i);
      const ex = st.comps.map((c, i) => `${c.expr} AS "__e${i}"`).concat(st.comps.map((c, i) => (c.kase ? `${c.kase.idExpr} AS "__b${i}"` : `0 AS "__b${i}"`)));
      const r = await q(db, `${st.P}SELECT ${ex.join(", ")}, * FROM ${st.from}${w}`);
      const n = st.comps.length;
      return {
        src: { cols: keep.map((i) => qcols[i]), rows: r.rows.map((x) => keep.map((i) => x[2 * n + i])) },
        comps: st.comps.map((c, i) => ({ label: c.label, kase: c.kase, vals: r.rows.map((x) => x[i]), branch: r.rows.map((x) => +x[n + i]) })),
      };
    },

    async final(db, st) {
      const fin = await q(db, st.final);
      if (!st.pre) return { fin };
      let pre;
      try { pre = await q(db, st.pre); } catch (e) { return { fin }; }
      // duplicates (DISTINCT): every repeat after the first
      const seen = new Set();
      const dup = pre.rows.map((row) => { const k = keyOf(row); if (seen.has(k)) return true; seen.add(k); return false; });
      let sorted = { cols: pre.cols, rows: pre.rows.filter((_, j) => !(st.distinct && dup[j])) };
      if (st.sorted) { try { sorted = await q(db, st.sorted); } catch (e) { return { fin }; } }
      // map each sorted row to a pre row (first unused, not a duplicate)
      const used = new Set();
      const map = sorted.rows.map((row) => {
        const k = keyOf(row);
        const i = pre.rows.findIndex((x, j) => !used.has(j) && !(st.distinct && dup[j]) && keyOf(x) === k);
        if (i >= 0) used.add(i);
        return i;
      });
      if (map.some((i) => i < 0)) return { fin };
      const off = st.offset || 0, lim = st.limit;
      const kept = sorted.rows.map((_, i) => i >= off && (lim == null || i < off + lim));
      return { fin, pre, dup: st.distinct ? dup : pre.rows.map(() => false), map, kept, sortedRows: sorted.rows };
    },

    async union(db, st) {
      const parts = [];
      for (const p of st.parts) parts.push(await q(db, p));
      const whole = await q(db, st.whole);
      const isAll = st.ops.every((o) => /ALL/.test(o));
      const seen = new Set();
      const rows = [];
      parts.forEach((p, i) => p.rows.forEach((row) => { const k = keyOf(row); rows.push({ part: i, row, dup: !isAll && seen.has(k) }); seen.add(k); }));
      return { cols: whole.cols, parts: parts.map((p) => p.rows.length), rows, whole, isAll };
    },

    async dmlpick(db, st) {
      for (const s of st.prev) await db.query(s);
      if (st.op === "DELETE") {
        const using = st.using ? `, ${st.using}` : "";
        const hit = st.where || st.using ? `(${st.alias}.ctid IN (SELECT ${st.alias}.ctid FROM ${st.table} ${st.alias}${using}${st.where ? " WHERE " + st.where : ""}))` : "TRUE";
        const r = await q(db, `SELECT ${hit} AS "__hit", ${st.alias}.* FROM ${st.table} ${st.alias}`);
        let pairs = null;
        if (st.using) { try { pairs = await q(db, `SELECT * FROM ${st.table} ${st.alias}${using}${st.where ? " WHERE " + st.where : ""}`); } catch (e) { pairs = null; } }
        return { hit: r.rows.map((x) => isTrue(x[0])), r: { cols: r.cols.slice(1), rows: r.rows.map((x) => x.slice(1)) }, pairs };
      }
      const hit = st.where ? `((${st.where}) IS TRUE)` : "TRUE";
      const sx = st.sets.map((s, i) => `${s.expr} AS "__n${i}"`).concat(st.sets.map((s, i) => (s.kase ? `${s.kase.idExpr} AS "__b${i}"` : `0 AS "__b${i}"`)));
      const r = await q(db, `SELECT ${hit} AS "__hit", ${sx.join(", ")}, ${st.alias}.* FROM ${st.table} ${st.alias}${st.fromX ? ", " + st.fromX : ""}`);
      const n = st.sets.length;
      const cols = r.cols.slice(1 + 2 * n);
      return {
        hit: r.rows.map((x) => isTrue(x[0])),
        r: { cols, rows: r.rows.map((x) => x.slice(1 + 2 * n)) },
        sets: st.sets.map((s, i) => ({ col: cols.findIndex((c) => c.toLowerCase() === s.col.toLowerCase()), kase: s.kase, vals: r.rows.map((x) => x[1 + i]), branch: r.rows.map((x) => +x[1 + n + i]) })),
      };
    },

    async ddl(db, st) {
      for (const s of st.upto) await db.query(s);
      const tabs = await snapshot(db);
      return { tabs };
    },

    async fail(db, st) {
      for (const s of st.prev) await db.query(s);
      try { await db.query(st.stmt); return { ok: true }; } catch (e) { return { error: e.message }; }
    },
  };
  // run the statements before this one, then this one, and diff every table
  COMPUTE.exec = async function (db, st) {
    for (const s of st.prev) await db.query(s);
    const before = await snapshot(db);
    let res = null;
    const r = await db.query(st.stmt, [], { rowMode: "array" });
    if (r.fields && r.fields.length) res = { cols: r.fields.map((x) => x.name), rows: r.rows.map((row) => row.map((v) => fmt(v))) };
    const after = await snapshot(db);
    return { res, affected: r.affectedRows, diffs: diffTables(before, after) };
  };
  const fmt = (v) => { if (v == null) return null; if (v instanceof Date) return v.toISOString().replace("T", " ").replace(/\.\d+Z$/, "").replace(/ 00:00:00$/, ""); return typeof v === "object" ? JSON.stringify(v) : String(v); };

  async function snapshot(db) {
    const t = await q(db, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`);
    const out = {};
    for (const [name] of t.rows) out[name] = await q(db, `SELECT * FROM ${QI(name)}`);
    return out;
  }
  // row-level diff of every table, matching rows on the first column
  function diffTables(before, after) {
    const out = [];
    Object.keys(after).forEach((name) => {
      const A = after[name], B = before[name] || { cols: A.cols, rows: [] };
      const byKey = (rows) => { const m = new Map(); rows.forEach((r) => { const k = LAB.norm(r[0]); if (!m.has(k)) m.set(k, r); }); return m; };
      const uniq = (rows) => new Set(rows.map((r) => LAB.norm(r[0]))).size === rows.length;
      const rows = [];
      if (uniq(A.rows) && uniq(B.rows)) {
        const ma = byKey(A.rows), mb = byKey(B.rows);
        B.rows.forEach((r) => {
          const k = LAB.norm(r[0]);
          if (!ma.has(k)) rows.push({ row: r, st: "deleted" });
          else { const n = ma.get(k); const ch = n.map((v, i) => LAB.norm(v) !== LAB.norm(r[i])); rows.push({ row: n, old: r, st: ch.some(Boolean) ? "changed" : "same", ch }); }
        });
        A.rows.forEach((r) => { if (!mb.has(LAB.norm(r[0]))) rows.push({ row: r, st: "added" }); });
      } else {
        const left = B.rows.map(keyOf);
        A.rows.forEach((r) => { const i = left.indexOf(keyOf(r)); if (i >= 0) { left[i] = null; rows.push({ row: r, st: "same" }); } else rows.push({ row: r, st: "added" }); });
        B.rows.forEach((r, i) => { if (left[i] != null) rows.push({ row: r, st: "deleted" }); });
      }
      out.push({ name, cols: A.cols, rows, changed: rows.some((x) => x.st !== "same") || !before[name] });
    });
    return out;
  }

  /* =====================================================================
     VIEW: HTML for each stage, plus animation and hover behaviour
     ===================================================================== */
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hl = (s) => (root.SQLM_highlight ? root.SQLM_highlight(s) : esc(s));
  const code = (s, n = 60) => `<code>${esc(short(s, n))}</code>`;
  const cell = (v) => (v === null || v === undefined ? '<span class="null">NULL</span>' : esc(v));
  const MAX = 80;
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

  // generic table: cols [{label, cls, title}], rows [{k, cls, attrs, cells:[{html, cls, title}]}]
  function grid(cols, rows, opt = {}) {
    const body = rows.slice(0, MAX).map((r) => `<tr${r.k != null ? ` data-k="${r.k}"` : ""} class="${r.cls || ""}"${r.attrs || ""}>${r.cells.map((c) =>
      `<td class="${c.cls || ""}"${c.title ? ` title="${esc(c.title)}"` : ""}${c.attrs || ""}>${c.html}</td>`).join("")}</tr>`).join("");
    return `<div class="vt-wrap sx-tw${opt.wrapCls ? " " + opt.wrapCls : ""}" tabindex="0">${opt.caption ? `<div class="sx-cap">${opt.caption}</div>` : ""}<table class="vt sx-t${opt.cls ? " " + opt.cls : ""}"><thead><tr>${cols.map((c) =>
      `<th class="${c.cls || ""}"${c.title ? ` title="${esc(c.title)}"` : ""}>${c.html != null ? c.html : esc(c.label)}</th>`).join("")}</tr></thead><tbody>${body ||
      `<tr><td colspan="${cols.length || 1}" class="lab-none">(no rows)</td></tr>`}</tbody></table></div>${rows.length > MAX ? `<div class="lab-more">… ${rows.length - MAX} more rows</div>` : ""}`;
  }
  const plainCols = (cols) => cols.map((c) => ({ label: c }));
  const plainCells = (row) => row.map((v) => ({ html: cell(v) }));
  const tick = (v) => (v === null ? `<span class="sx-b sx-null" title="NULL: unknown, so it doesn't count as true">NULL</span>` : v ? `<span class="sx-b sx-yes">✓</span>` : `<span class="sx-b sx-no">✗</span>`);

  const VIEW = {
    input(st, d) {
      return { note: plural(d.r.rows.length, "row"), html: grid(plainCols(d.r.cols), d.r.rows.map((row, i) => ({ k: i, cells: plainCells(row) }))), explain: st.explain, play: playFade };
    },

    join(st, d) {
      const S = d.sources;
      const srcHTML = S.map((s, i) => {
        const head = i === 0 ? "FROM" : s.comma ? ", (cross)" : s.type;
        const unmatched = s.used.filter((u) => !u).length;
        return `<div class="sx-src" style="--sc:var(--sc${i % 4})"><div class="sx-src-h"><span class="sx-tag">${esc(head)}</span> <b>${esc(short(s.label, 40))}</b>${s.derived ? ` <span class="muted">(rows produced per row)</span>` : ""}
          ${i && s.on ? `<div class="sx-on">${s.onKw} ${hl(short(s.on, 90))}</div>` : ""}</div>
          ${grid(plainCols(s.cols), s.rows.map((row, k) => ({ k: `s${i}r${k}`, cls: s.used[k] ? "" : "sx-unused", attrs: ` data-src="s${i}r${k}"`, cells: plainCells(row) })))}
          ${unmatched ? `<div class="sx-mini">${plural(unmatched, "row")} matched nothing</div>` : ""}</div>`;
      }).join("");
      // result columns are grouped by source (row_to_json order = source order)
      let ci = 0;
      const owner = d.result.cols.map(() => 0);
      S.forEach((s, i) => { const n = s.derived ? s.cols.length : s.cols.length; for (let k = 0; k < n && ci < owner.length; k++) owner[ci++] = i; });
      const cols = d.result.cols.map((c, i) => ({ label: c, cls: `sx-oc sx-oc${owner[i] % 4}` }));
      const rows = d.result.rows.map((row, r) => ({
        k: `j${r}`, attrs: ` data-links="${d.links[r].map((x, i) => (x < 0 ? "" : `s${i}r${x}`)).filter(Boolean).join(" ")}"`,
        cells: row.map((v, i) => ({ html: cell(v), cls: d.links[r][owner[i]] < 0 ? "sx-nullside" : "" })),
      }));
      const types = S.slice(1).map((s) => s.type);
      const left = types.some((t) => /LEFT/.test(t)), full = types.some((t) => /FULL/.test(t)), cross = types.every((t) => t === "CROSS JOIN");
      const lost = S[0].used.filter((u) => !u).length;
      let explain = cross
        ? `CROSS JOIN pairs <b>every</b> row with every row: ${S.map((s) => s.rows.length).join(" × ")} = ${d.result.rows.length} rows.`
        : full ? "FULL JOIN keeps matched pairs <b>and</b> the unmatched rows from both sides, filling the missing side with NULL."
          : left ? "LEFT JOIN keeps <b>every</b> row from the left side. Where nothing on the right matches, the right-hand columns are NULL (shaded)."
            : "INNER JOIN keeps only pairs of rows where the ON condition is true. Rows without a partner disappear.";
      if (S.some((s) => s.comma) && st.where) explain += " The comma join pairs every row; the matching condition is applied in WHERE next.";
      explain += " <b>Hover</b> a result row to see where it came from.";
      return {
        wide: true, explain,
        note: `${plural(d.result.rows.length, "row")} after the join${lost && !left && !full ? ` · ${lost} ${S[0].label.split(" ")[0]} row${lost === 1 ? "" : "s"} had no match` : ""}`,
        html: `<div class="sx-join"><div class="sx-srcs">${srcHTML}</div><div class="sx-arrow-down">▼ joined rows</div>${grid(cols, rows, { cls: "sx-jres" })}</div>`,
        play: playJoin, bind: bindJoin,
      };
    },

    where(st, d) {
      const nk = d.keep.filter(Boolean).length;
      const cc = d.conds.map((c, i) => ({ html: `<span class="sx-cond" title="${esc(c.text)}">${esc(short(c.text, 26))}</span>`, cls: "sx-cc" }));
      const cols = cc.concat(d.conds.length ? [{ html: st.op === "AND" ? "all ✓?" : "any ✓?", cls: "sx-cc sx-keepc" }] : [{ html: "keep?", cls: "sx-cc sx-keepc" }], plainCols(d.r.cols));
      const rows = d.r.rows.map((row, i) => ({
        k: i, cls: d.keep[i] ? "sx-kept" : "dropped",
        cells: d.conds.map((c) => ({ html: tick(c.vals[i]), cls: "sx-cv" })).concat([{ html: d.keep[i] ? `<span class="sx-b sx-yes">keep</span>` : `<span class="sx-b sx-no">drop</span>`, cls: "sx-cv sx-keepv" }], plainCells(row)),
      }));
      const nulls = d.conds.some((c) => c.vals.some((v) => v === null));
      return {
        note: `keeps <b>${nk}</b> of ${d.keep.length} rows`,
        explain: (d.conds.length ? `Each part of the condition is checked on every row; ${st.op === "AND" ? "with AND a row stays only if <b>every</b> part is ✓" : "with OR one ✓ is enough"}. ` : "WHERE checks every row. ") +
          `Only TRUE keeps a row: FALSE and NULL both drop it.${nulls ? " A comparison with NULL is NULL (unknown), which is why <code>IS NULL</code> is needed to catch missing values." : ""}` +
          (st.corr && st.corr.length ? ` The <code>${esc(st.corr[0] || "subquery")} (…)</code> part is a correlated subquery: it runs again for every row.` : ""),
        html: grid(cols, rows, { cls: "sx-where" }) + hiddenHint(d.r), play: playWhere,
      };
    },

    group(st, d) {
      const nb = d.keys.length;
      const pass = d.summary.map((s) => (s ? s.pass : true));
      const nPass = pass.filter(Boolean).length;
      const keyCols = d.gx.map((g, i) => ({ html: `<span title="${esc(g)}">group: ${esc(short(st.keyLabels[i] || g, 22))}</span>`, cls: "gkey" }));
      const argCols = d.args.map((a) => ({ html: `<span title="${esc(a.label)}">${esc(a.label)}</span>`, cls: "sx-argc" }));
      const cols = keyCols.concat(argCols, plainCols(d.r.cols));
      const ncol = cols.length;
      const rows = [];
      d.r.rows.forEach((row, i) => {
        const b = d.band[i];
        rows.push({ k: `r${d.ord[i]}`, cls: `band${b % 6}${pass[b] ? "" : " dropped"} sx-row`, attrs: ` data-band="${b}" data-ord="${d.ord[i]}"`,
          cells: row.slice(0, 0).concat(d.gx.map((_, j) => ({ html: cell(d.r.rows[i] ? null : null), cls: "gkey" }))).map((c, j) => ({ html: cell(rowKey(d, i, j)), cls: "gkey" }))
            .concat(d.args.map((a) => ({ html: a.bool ? tick(a.vals[i] == null ? null : isTrue(a.vals[i])) : cell(a.vals[i]), cls: "sx-argv" })), plainCells(row)) });
        const lastOfBand = i === d.r.rows.length - 1 || d.band[i + 1] !== b;
        if (lastOfBand) {
          const s = d.summary[b];
          const txt = s ? s.vals.map((x) => `<span class="sx-agg"><span class="muted">${esc(x.label)} =</span> <b>${cell(x.v)}</b></span>`).join("") : "";
          rows.push({ k: `s${b}`, cls: `sx-sum band${b % 6}${pass[b] ? "" : " dropped"}`, attrs: ` data-band="${b}"`,
            cells: [{ html: `<span class="sx-sumarrow">→ 1 row</span>${txt}${st.having ? (pass[b] ? ` <span class="sx-b sx-yes">HAVING ✓</span>` : ` <span class="sx-b sx-no">HAVING ✗</span>`) : ""}`, attrs: ` colspan="${ncol}"` }] });
        }
      });
      return {
        note: st.implicit ? `all ${plural(d.r.rows.length, "row")} → 1 group → 1 row` : `<b>${nb}</b> group${nb === 1 ? "" : "s"}${st.having ? `, <b>${nPass}</b> pass HAVING` : ""} → ${plural(nPass, "output row")}`,
        explain: (st.implicit
          ? "Aggregate functions with no GROUP BY treat <b>all</b> rows as one group, so the result is a single row."
          : `Rows with the same <code>${esc(short(d.gx.join(", "), 60))}</code> form one group (one colour band). Each group collapses into <b>one</b> output row; the <b>→</b> line shows what the aggregates compute for it.`) +
          (d.args.length ? " The extra columns show the value each aggregate reads from every row." : "") +
          (st.having ? " HAVING then keeps or drops whole groups (struck out)." : ""),
        html: grid(cols, rows, { cls: "sx-group" }) + hiddenHint(d.r), play: playGroup,
      };
    },

    window(st, d) {
      const w0 = st.wins[0].w;
      const nP = new Set(d.part).size;
      const band = []; let b = -1, prev = null;
      d.part.forEach((p) => { if (p !== prev) { b++; prev = p; } band.push(b); });
      const showP = st.partition.length > 0, showO = st.order.length > 0;
      const visible = d.cols.map((c) => c.toLowerCase());
      const pTag = st.partition.map((p) => visible.indexOf(colName(p))), oTag = st.order.map((o) => visible.indexOf(colName(o.expr)));
      const extraP = st.partition.map((p, i) => (pTag[i] < 0 ? i : -1)).filter((i) => i >= 0);
      const extraO = st.order.map((o, i) => (oTag[i] < 0 ? i : -1)).filter((i) => i >= 0);
      const cols = extraP.map((i) => ({ html: `<span class="sx-ptag">PARTITION</span> ${esc(short(st.partition[i], 20))}`, cls: "sx-pc" }))
        .concat(extraO.map((i) => ({ html: `<span class="sx-otag">ORDER</span> ${esc(short(st.order[i].expr, 20))}`, cls: "sx-ordc" })))
        .concat(d.cols.map((c, i) => {
          const wi = d.winCols.indexOf(i);
          if (wi >= 0) return { html: `<span title="${esc(st.wins[wi].w.call)}">${esc(d.labels[i])}</span>`, cls: "sx-winc" };
          const tags = (pTag.includes(i) ? `<span class="sx-ptag">PARTITION</span> ` : "") + (oTag.includes(i) ? `<span class="sx-otag">ORDER${st.order[oTag.indexOf(i)].desc ? " ↓" : " ↑"}</span> ` : "");
          return { html: tags + esc(c), cls: pTag.includes(i) ? "sx-pc" : oTag.includes(i) ? "sx-ordc" : "" };
        }));
      const rows = d.rows.map((row, i) => ({
        k: `r${d.ord[i]}`, cls: `band${band[i] % 6} sx-row`, attrs: ` data-i="${i}" data-ord="${d.ord[i]}"`,
        cells: extraP.map((k) => ({ html: cell(d.pvals[i][k]), cls: "sx-pc" })).concat(extraO.map((k) => ({ html: cell(d.ovals[i][k]), cls: "sx-ordc" })),
          row.map((v, c) => ({ html: cell(v), cls: d.winCols.includes(c) ? "sx-winv" : "", attrs: d.winCols.includes(c) ? ` data-w="${d.winCols.indexOf(c)}"` : "" }))),
      }));
      return {
        note: `${plural(d.rows.length, "row")} in, ${plural(d.rows.length, "row")} out${showP ? ` · ${plural(nP, "partition")}` : ""}`,
        explain: winExplain(st) + (st.endsScope ? ` These rows are what <code>${esc(st.endsScope)}</code> holds.` : ""),
        html: grid(cols, rows, { cls: "sx-window" }) + `<div class="sx-hint">Hover a highlighted value to see ${frameHint(w0)}.</div>`,
        play: playWindow, bind: bindWindow, ctx: { d, band, wins: st.wins.map((x) => x.w), shift: extraP.length + extraO.length },
      };
    },

    compute(st, d) {
      const cols = plainCols(d.src.cols).map((c) => Object.assign(c, { cls: "sx-srccol" })).concat(d.comps.map((c) => ({ html: `<span class="sx-newtag">NEW</span> <span title="${esc(c.label)}">${esc(c.label)}</span>`, cls: "sx-newc" })));
      const rows = d.src.rows.map((row, i) => ({ k: i, cells: plainCells(row).concat(d.comps.map((c, ci) => {
        const b = c.branch[i];
        const tag = c.kase ? `<span class="sx-br sx-br${b % 6}" title="${esc(branchText(c.kase, b))}">${b === 0 ? "no match" : c.kase.branches[b - 1].isElse ? "ELSE" : "W" + b}</span>` : "";
        return { html: cell(c.vals[i]) + tag, cls: "sx-newv", attrs: ` data-c="${ci}" data-b="${b}"` };
      })) }));
      const legend = d.comps.filter((c) => c.kase).map((c) => `<div class="sx-legend"><b>${esc(c.label)}</b> = CASE ${c.kase.operand ? esc(short(c.kase.operand, 20)) + " " : ""}${c.kase.branches.map((x, n) =>
        `<span class="sx-br sx-br${(n + 1) % 6}" data-lb="${n + 1}">${x.isElse ? "ELSE" : "W" + (n + 1)}</span> ${x.isElse ? "" : `${esc(short(x.cond, 42))} → `}${esc(short(x.val || "", 22))} <span class="muted">(${c.branch.filter((v) => v === n + 1).length})</span>`).join(" ")}</div>`).join("");
      return {
        note: `${plural(d.src.rows.length, "row")} · ${plural(d.comps.length, "new column")}`,
        explain: "SELECT evaluates each expression once per row (shaded = new column; the columns it reads are on the left)." +
          (d.comps.some((c) => c.kase) ? " A CASE takes the <b>first</b> WHEN that is true; the tag shows which branch fired for each row." : ""),
        html: grid(cols, rows, { cls: "sx-compute" }) + legend, play: playCompute, bind: bindCompute,
      };
    },

    final(st, d) {
      const role = st.role;
      const base = {
        top: "The final result.", cte: `<code>${esc(st.name)}</code> now holds these rows; later steps read it like a table.`,
        derived: `The subquery in FROM produces these rows; the outer query reads them as <code>${esc(st.name)}</code>.`,
        sub: `This subquery doesn't depend on the outer row, so it runs <b>once</b>, first. Its result is used in <code>${esc(short(st.usedIn || "", 60))}</code>.`,
        part: `${esc(st.name)} of the set operation.`,
      }[role] || "";
      if (st.recursive) return { note: plural(d.fin.rows.length, "row"), explain: `Recursive CTE <code>${esc(st.name)}</code>: the anchor rows, then every row the recursive part adds, level by level, until it adds none.`, html: grid(plainCols(d.fin.cols), d.fin.rows.map((r, i) => ({ k: i, cells: plainCells(r) }))), play: playFade };
      if (!d.pre) {
        const extra = !st.pre && (st.order || st.distinct || st.limit != null) ? "" : !st.order && role === "top" && d.fin.rows.length > 1 ? " No ORDER BY, so the row order isn't guaranteed." : "";
        return { note: plural(d.fin.rows.length, "row"), explain: base + extra, html: grid(plainCols(d.fin.cols), d.fin.rows.map((r, i) => ({ k: i, cells: plainCells(r) }))), play: playFade };
      }
      // rows in final order, then the cut ones (LIMIT / OFFSET), struck out
      const nd = d.dup.filter(Boolean).length;
      const keptRows = [], cutRows = [];
      d.map.forEach((pi, si) => (d.kept[si] ? keptRows : cutRows).push({ pi, si }));
      const before = cutRows.filter((x) => x.si < (st.offset || 0)), after = cutRows.filter((x) => x.si >= (st.offset || 0));
      const mk = (x, cls) => ({ k: `p${x.pi}`, cls, attrs: ` data-pi="${x.pi}"`, cells: plainCells(d.pre.rows[x.pi]) });
      const dupRows = st.distinct ? d.dup.map((isDup, pi) => isDup ? { k: `d${pi}`, cls: "dropped sx-dup", attrs: ` data-pi="${pi}" data-dup="1"`, cells: plainCells(d.pre.rows[pi]) } : null).filter(Boolean) : [];
      const rows = before.map((x) => mk(x, "dropped sx-cut")).concat(keptRows.map((x) => mk(x, "")), after.map((x) => mk(x, "dropped sx-cut")), dupRows);
      const steps = [];
      if (st.distinct) steps.push(nd ? `DISTINCT removed ${plural(nd, "duplicate")}` : "DISTINCT: no duplicates here");
      if (st.order) steps.push(`ORDER BY <code>${esc(short(st.order, 40))}</code> sorted the rows`);
      if (st.offset) steps.push(`OFFSET ${st.offset} skipped the first ${plural(st.offset, "row")}`);
      if (st.limit != null) steps.push(`LIMIT ${st.limit} kept ${st.limit === 1 ? "only the first row" : "the first " + st.limit}`);
      return {
        note: `${plural(d.fin.rows.length, "row")}${cutRows.length ? ` (${cutRows.length} cut)` : ""}`,
        explain: base + (steps.length ? " " + steps.join(", then ") + "." : "") + (cutRows.length ? " Struck-out rows were sorted but didn't make the cut." : "") + (dupRows.length ? " The faded rows at the bottom are the duplicates DISTINCT threw away." : ""),
        html: grid(plainCols(d.pre.cols), rows, { cls: "sx-final" }) + (cutRows.length ? "" : ""),
        play: playFinal, ctx: { d, st },
      };
    },

    union(st, d) {
      const cols = [{ html: "from", cls: "sx-partc" }].concat(plainCols(d.cols));
      const rows = d.rows.map((x, i) => ({ k: i, cls: `sx-part sx-part${x.part % 4}${x.dup ? " dropped" : ""}`, attrs: ` data-part="${x.part}"`,
        cells: [{ html: `<span class="sx-ptag2">${esc(st.partLabels[x.part])}</span>`, cls: "sx-partc" }].concat(plainCells(x.row)) }));
      const nd = d.rows.filter((x) => x.dup).length;
      return {
        note: `${d.parts.join(" + ")} = ${plural(d.whole.rows.length, "row")}`,
        explain: `${esc(st.ops[0])} stacks the rows of each part (colour = part). ${d.isAll ? "UNION ALL keeps every row, duplicates included (faster)." : `UNION also removes duplicates${nd ? ` (${nd} struck out)` : ""}.`} The parts must have the same number of columns; names come from the first part.` +
          (st.role === "cte" ? ` These rows are what <code>${esc(st.name)}</code> holds.` : ""),
        html: grid(cols, rows, { cls: "sx-union" }), play: playUnion,
      };
    },

    dmlpick(st, d) {
      if (st.op === "DELETE") {
        const n = d.hit.filter(Boolean).length;
        const rows = d.r.rows.map((row, i) => ({ k: i, cls: d.hit[i] ? "dropped sx-del" : "", cells: [{ html: d.hit[i] ? `<span class="sx-b sx-no">delete</span>` : `<span class="sx-b sx-yes">keep</span>`, cls: "sx-cv" }].concat(plainCells(row)) }));
        const pairs = d.pairs ? `<div class="sx-sub-h">Matching pairs (<code>${esc(st.alias)}</code> on the left is the row that gets deleted)</div>` + grid(plainCols(d.pairs.cols), d.pairs.rows.map((r, i) => ({ k: "q" + i, cells: plainCells(r) }))) : "";
        return {
          note: `${plural(n, "row")} will be deleted`,
          explain: st.using ? `<code>USING</code> joins the table to ${code(st.using, 30)}; every <code>${esc(st.alias)}</code> row that finds a partner matching the WHERE is deleted.` : "Every row where WHERE is true is deleted.",
          html: grid([{ html: "action", cls: "sx-cc" }].concat(plainCols(d.r.cols)), rows) + pairs, play: playFade,
        };
      }
      const n = d.hit.filter(Boolean).length;
      const setIdx = new Map(d.sets.map((s, i) => [s.col, i]));
      const rows = d.r.rows.map((row, i) => ({ k: i, cls: d.hit[i] ? "" : "sx-dim", cells: row.map((v, c) => {
        if (!setIdx.has(c) || !d.hit[i]) return { html: cell(v) };
        const s = d.sets[setIdx.get(c)], b = s.branch[i];
        const tag = s.kase ? `<span class="sx-br sx-br${b % 6}">${s.kase.branches[b - 1] && s.kase.branches[b - 1].isElse ? "ELSE" : "W" + b}</span>` : "";
        return { html: `<span class="sx-old">${cell(v)}</span> → <b>${cell(s.vals[i])}</b>${tag}`, cls: "changed" };
      }) }));
      return {
        note: `${plural(n, "row")} updated`,
        explain: "SET computes each new value from the row's <b>old</b> values, all at once; then the rows are written back." + (st.where ? " Only rows where WHERE is true change." : " There is no WHERE, so every row changes."),
        html: grid(plainCols(d.r.cols), rows), play: playFade,
      };
    },

    ddl(st, d) {
      const tabs = Object.entries(d.tabs);
      return {
        note: st.names.map((n) => n.kind).join(", "),
        explain: "These statements create the objects the exercise uses." + (st.names.some((n) => n.kind === "trigger") ? " A trigger is a function the database calls automatically when rows change." : "") +
          (st.names.some((n) => n.kind === "function" || n.kind === "procedure") ? " Creating a function doesn't run it; it runs when called." : ""),
        html: tabs.length ? tabs.map(([name, t]) => `<div class="sx-sub-h">${esc(name)} <span class="muted">(${plural(t.rows.length, "row")})</span></div>` + grid(plainCols(t.cols), t.rows.map((r, i) => ({ k: name + i, cells: plainCells(r) })))).join("") : `<div class="lab-empty">No tables yet.</div>`,
        play: playFade,
      };
    },

    exec(st, d) {
      const changed = d.diffs.filter((t) => t.changed);
      const res = d.res && d.res.cols.length ? `<div class="sx-sub-h">${st.check ? "Results" : "Returned"}</div>` + grid(plainCols(d.res.cols), d.res.rows.map((r, i) => ({ k: "x" + i, cells: plainCells(r) }))) : "";
      const diffs = (st.check ? [] : changed).map((t) => {
        const counts = ["changed", "added", "deleted"].map((k) => [k, t.rows.filter((x) => x.st === k).length]).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ");
        return `<div class="sx-sub-h">${esc(t.name)} <span class="muted">(${counts || "new"})</span></div>` + grid(plainCols(t.cols), t.rows.map((x, i) => ({ k: t.name + i, cls: x.st === "deleted" ? "dropped sx-deleted" : x.st === "added" ? "sx-added" : "",
          cells: x.row.map((v, c) => ({ html: x.st === "changed" && x.ch[c] ? `<span class="sx-old">${cell(x.old[c])}</span> → <b>${cell(v)}</b>` : cell(v), cls: x.st === "changed" && x.ch[c] ? "changed" : x.st === "added" ? "added" : "" })) })));
      }).join("");
      const nCh = changed.reduce((n, t) => n + t.rows.filter((x) => x.st !== "same").length, 0);
      let explain = st.check ? (st.explain || "") : changed.length ? "Changed cells show <span class=\"sx-old\">old</span> → <b>new</b>; added rows are green, deleted rows struck out." : "This statement doesn't change any table.";
      if (!st.check && changed.length > 1) explain += ` More than one table changed: ${changed.map((t) => `<code>${esc(t.name)}</code>`).join(" and ")}${changed.some((t) => /audit|log/i.test(t.name)) ? " (the trigger wrote the audit row)" : ""}.`;
      return { note: st.check ? `${d.res ? plural(d.res.rows.length, "row") : ""}` : `${nCh ? plural(nCh, "row") + " changed" : "no changes"}${d.res ? ` · returned ${plural(d.res.rows.length, "row")}` : ""}`, explain, html: (res + diffs) || `<div class="lab-empty">Done.</div>`, play: playFade };
    },

    fail(st, d) {
      return d.ok ? { note: "Unexpectedly succeeded", explain: "", html: `<div class="lab-err">The statement ran without an error.</div>` }
        : { note: "Rejected ✓", explain: st.explain, html: `<div class="lab-err sx-shake">ERROR: ${esc(d.error)}</div>` };
    },
  };
  const hiddenHint = (r) => (r.hidden ? `<div class="sx-hint">${plural(r.hidden, "column")} the query never uses ${r.hidden === 1 ? "is" : "are"} hidden.</div>` : "");
  function rowKey(d, i, j) { return d.keys[d.band[i]] != null ? d.keys[d.band[i]].split("\u0001")[j] : null; }
  function branchText(k, b) { if (!b) return "no WHEN matched and there is no ELSE → NULL"; const x = k.branches[b - 1]; return x.isElse ? `ELSE → ${x.val}` : `WHEN ${x.cond} THEN ${x.val}`; }
  function frameHint(w) {
    if (/^(LAG|LEAD)$/.test(w.fn)) return "which row the value was copied from";
    if (/^(ROW_NUMBER|RANK|DENSE_RANK|NTILE|PERCENT_RANK|CUME_DIST)$/.test(w.fn)) return "the rows ahead of it in its partition (tinted) and any ties (outlined)";
    return "the rows in its window frame";
  }
  const WINFN = {
    ROW_NUMBER: "<b>ROW_NUMBER()</b> numbers the rows 1, 2, 3… in ORDER BY order. Ties still get different numbers.",
    RANK: "<b>RANK()</b>: ties share a rank and the next rank is skipped (1, 1, 3).",
    DENSE_RANK: "<b>DENSE_RANK()</b>: ties share a rank with no gaps (1, 1, 2).",
    LAG: "<b>LAG()</b> copies a value from an earlier row of the same partition (NULL when there is none).",
    LEAD: "<b>LEAD()</b> copies a value from a later row of the same partition (NULL when there is none).",
    NTILE: "<b>NTILE(n)</b> splits the ordered rows into n nearly equal buckets.",
    FIRST_VALUE: "<b>FIRST_VALUE()</b> takes the value from the first row of the frame.",
    LAST_VALUE: "<b>LAST_VALUE()</b> takes the value from the last row of the frame (watch the default frame!).",
  };
  function winExplain(st) {
    const fns = [...new Set(st.wins.map((x) => x.w.fn))];
    const parts = fns.map((f) => {
      if (WINFN[f]) return WINFN[f];
      const w = st.wins.find((x) => x.w.fn === f).w;
      if (w.frame) { const m = /(\d+)\s+PRECEDING/i.exec(w.frame); return `<b>${f}() OVER (… ${esc(w.frame)})</b>: a sliding window${m ? ` of the current row and the ${m[1]} before it` : ""}.`; }
      if (w.order.length) return `<b>${f}() OVER (ORDER BY …)</b>: a running ${f.toLowerCase()} from the first row of the partition up to the current row (rows that tie in ORDER BY are included together).`;
      return `<b>${f}() OVER (${w.partition.length ? "PARTITION BY …" : ""})</b>: the ${f.toLowerCase()} of the whole partition, repeated on every row.`;
    });
    return `Window functions add a column but keep every row (GROUP BY would collapse them). ${st.partition.length ? `PARTITION BY <code>${esc(st.partition.join(", "))}</code> splits rows into independent groups (colour bands)` : "No PARTITION BY: all rows form one window"}${st.order.length ? `, ORDER BY <code>${esc(short(st.orderText, 40))}</code> orders them inside each one` : ""}. ` + parts.join(" ");
  }

  /* ---------------------------------------------------------------------
     Window frames: which rows does row i's value look at?
     --------------------------------------------------------------------- */
  function frameRows(ctx, wi, i) {
    const { d } = ctx, w = ctx.wins[wi], n = d.rows.length;
    let s = i, e = i;
    while (s > 0 && d.part[s - 1] === d.part[i]) s--;
    while (e < n - 1 && d.part[e + 1] === d.part[i]) e++;
    const peers = (k) => d.ovals[k].join("\u0001") === d.ovals[i].join("\u0001");
    if (/^(LAG|LEAD)$/.test(w.fn)) {
      const off = w.args[1] ? +w.args[1] || 1 : 1;
      const j = w.fn === "LAG" ? i - off : i + off;
      return { src: j >= s && j <= e ? [j] : [], none: !(j >= s && j <= e), part: [s, e] };
    }
    if (/^(ROW_NUMBER|RANK|DENSE_RANK|NTILE|PERCENT_RANK|CUME_DIST)$/.test(w.fn)) {
      const ties = []; for (let k = s; k <= e; k++) if (k !== i && w.order.length && peers(k)) ties.push(k);
      return { range: [s, i], ties, part: [s, e] };
    }
    const fr = (w.frame || "").toUpperCase();
    if (/ROWS/.test(fr)) {
      const pm = /(\d+)\s+PRECEDING/.exec(fr), fm = /(\d+)\s+FOLLOWING/.exec(fr);
      const lo = /UNBOUNDED\s+PRECEDING/.test(fr) ? s : pm ? Math.max(s, i - +pm[1]) : i;
      const hi = /UNBOUNDED\s+FOLLOWING/.test(fr) ? e : fm ? Math.min(e, i + +fm[1]) : i;
      return { frame: [lo, hi], part: [s, e] };
    }
    if (!w.order.length || /UNBOUNDED\s+FOLLOWING/.test(fr)) return { frame: [s, e], part: [s, e] };
    let hi = i; while (hi < e && peers(hi + 1)) hi++;
    return { frame: [s, hi], part: [s, e] };
  }

  /* ---------------------------------------------------------------------
     Animations (browser only). Each play(el, A) starts from the finished
     view, rewinds it, then plays it forward; A.wait() throws if cancelled.
     --------------------------------------------------------------------- */
  const rowsOf = (el, sel = "tbody tr") => Array.from(el.querySelectorAll(sel));
  const per = (n, total = 2600, lo = 45, hi = 320) => Math.max(lo, Math.min(hi, total / Math.max(1, n)));
  async function playFade(el, A) {
    const rs = rowsOf(el);
    rs.forEach((r) => r.classList.add("sx-pre"));
    for (const r of rs) { r.classList.remove("sx-pre"); r.classList.add("sx-in"); await A.wait(per(rs.length, 900, 25, 90)); }
  }
  function flip(rows, mutate, dur = 650) {
    const first = new Map(rows.map((r) => [r, r.getBoundingClientRect().top]));
    mutate();
    rows.forEach((r) => {
      const dy = first.get(r) - r.getBoundingClientRect().top;
      if (Math.abs(dy) > 1 && r.animate) r.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], { duration: dur, easing: "cubic-bezier(.25,.8,.25,1)" });
    });
  }
  async function playWhere(el, A) {
    const rs = rowsOf(el);
    const state = rs.map((r) => r.className);
    rs.forEach((r) => { r.className = ""; r.querySelectorAll(".sx-cv").forEach((c) => c.classList.add("sx-blank")); });
    await A.wait(350);
    for (let i = 0; i < rs.length; i++) {
      rs[i].classList.add("sx-scan");
      for (const c of rs[i].querySelectorAll(".sx-cv")) { c.classList.remove("sx-blank"); c.classList.add("sx-pop"); }
      await A.wait(per(rs.length, 2400, 70, 340));
      rs[i].classList.remove("sx-scan");
      rs[i].className = state[i];
    }
  }
  async function playGroup(el, A) {
    const tb = el.querySelector("tbody"); if (!tb) return;
    const rows = rowsOf(el, "tbody tr.sx-row"), sums = rowsOf(el, "tbody tr.sx-sum");
    const finalOrder = rowsOf(el);
    const cls = new Map(finalOrder.map((r) => [r, r.className]));
    sums.forEach((r) => (r.style.display = "none"));
    rows.forEach((r) => { r.className = "sx-row"; });
    // back to the input order
    rows.slice().sort((x, y) => +x.dataset.ord - +y.dataset.ord).forEach((r) => tb.appendChild(r));
    sums.forEach((r) => tb.appendChild(r));
    await A.wait(500);
    // sort into groups
    flip(rows, () => { finalOrder.forEach((r) => tb.appendChild(r)); rows.forEach((r) => (r.className = cls.get(r).replace(/\bdropped\b/, ""))); }, 750);
    await A.wait(1000);
    for (const s of sums) { s.style.display = ""; s.className = cls.get(s).replace(/\bdropped\b/, "") + " sx-in"; await A.wait(per(sums.length, 1500, 120, 450)); }
    if (finalOrder.some((r) => /\bdropped\b/.test(cls.get(r)))) { await A.wait(350); finalOrder.forEach((r) => (r.className = cls.get(r) + (/dropped/.test(cls.get(r)) ? " sx-strike" : ""))); }
  }
  async function playWindow(el, A, v) {
    const tb = el.querySelector("tbody"); if (!tb) return;
    const rows = rowsOf(el, "tbody tr");
    const cls = new Map(rows.map((r) => [r, r.className]));
    const vals = rows.map((r) => Array.from(r.querySelectorAll(".sx-winv")));
    vals.flat().forEach((c) => c.classList.add("sx-blank"));
    rows.forEach((r) => { r.className = "sx-row"; });
    rows.slice().sort((x, y) => +x.dataset.ord - +y.dataset.ord).forEach((r) => tb.appendChild(r));
    await A.wait(450);
    flip(rows, () => { rows.forEach((r) => { tb.appendChild(r); r.className = cls.get(r); }); }, 750);
    await A.wait(950);
    for (let i = 0; i < rows.length; i++) {
      const info = frameRows(v.ctx, 0, i);
      markFrame(rows, info, i);
      vals[i].forEach((c) => { c.classList.remove("sx-blank"); c.classList.add("sx-pop"); });
      await A.wait(per(rows.length, 3600, 160, 520));
    }
    markFrame(rows, null);
  }
  function markFrame(rows, info, i) {
    rows.forEach((r) => r.classList.remove("sx-f", "sx-cur", "sx-srcrow", "sx-tie", "sx-rk"));
    if (!info) return;
    rows[i].classList.add("sx-cur");
    if (info.frame) for (let k = info.frame[0]; k <= info.frame[1]; k++) rows[k].classList.add("sx-f");
    if (info.src) info.src.forEach((k) => rows[k].classList.add("sx-srcrow"));
    if (info.range) for (let k = info.range[0]; k < info.range[1]; k++) rows[k].classList.add("sx-rk");
    if (info.ties) info.ties.forEach((k) => rows[k].classList.add("sx-tie"));
  }
  function bindWindow(el, v) {
    const rows = rowsOf(el, "tbody tr");
    el.addEventListener("mouseover", (e) => {
      const c = e.target.closest(".sx-winv"); if (!c) return;
      const i = rows.indexOf(c.closest("tr")); if (i < 0) return;
      markFrame(rows, frameRows(v.ctx, +c.dataset.w || 0, i), i);
    });
    el.addEventListener("mouseleave", () => markFrame(rows, null));
  }
  async function playCompute(el, A) {
    const rs = rowsOf(el);
    const cells = rs.map((r) => Array.from(r.querySelectorAll(".sx-newv")));
    cells.flat().forEach((c) => c.classList.add("sx-blank"));
    await A.wait(350);
    for (let i = 0; i < rs.length; i++) {
      rs[i].classList.add("sx-scan");
      cells[i].forEach((c) => { c.classList.remove("sx-blank"); c.classList.add("sx-pop"); hiLegend(el, c); });
      await A.wait(per(rs.length, 2600, 90, 420));
      rs[i].classList.remove("sx-scan");
    }
    hiLegend(el, null);
  }
  function hiLegend(el, c) {
    el.querySelectorAll(".sx-legend [data-lb]").forEach((x) => x.classList.toggle("on", !!c && x.closest(".sx-legend") === el.querySelectorAll(".sx-legend")[legendIdx(el, c)] && x.dataset.lb === c.dataset.b));
  }
  function legendIdx(el, c) {
    // legends exist only for CASE columns, in column order
    const withCase = Array.from(el.querySelectorAll("thead th.sx-newc")).map((_, i) => i).filter((i) => el.querySelector(`.sx-newv[data-c="${i}"] .sx-br`));
    return withCase.indexOf(+c.dataset.c);
  }
  function bindCompute(el) {
    el.addEventListener("mouseover", (e) => { const c = e.target.closest(".sx-newv"); hiLegend(el, c && c.querySelector(".sx-br") ? c : null); });
  }
  async function playFinal(el, A, v) {
    const tb = el.querySelector("tbody"); if (!tb) return;
    const { d, st } = v.ctx;
    const every = rowsOf(el, "tbody tr");
    const rows = every.filter((r) => !r.dataset.dup);
    const dupRows = every.filter((r) => r.dataset.dup);
    const finalCls = new Map(every.map((r) => [r, r.className]));
    // rewind: every row of the SELECT in its original order, duplicates included
    const all = rows.concat(dupRows);
    all.forEach((r) => { r.className = ""; });
    all.slice().sort((x, y) => +x.dataset.pi - +y.dataset.pi).forEach((r) => tb.appendChild(r));
    await A.wait(500);
    if (dupRows.length) {
      dupRows.forEach((r) => r.classList.add("dropped", "sx-strike"));
      await A.wait(900);
      flip(rows, () => dupRows.forEach((r) => (r.style.display = "none")), 500);
      await A.wait(550);
    }
    if (st.order) {
      flip(rows, () => rows.forEach((r) => tb.appendChild(r)), 800);
      await A.wait(1000);
    } else rows.forEach((r) => tb.appendChild(r));
    rows.forEach((r) => { if (/sx-cut/.test(finalCls.get(r))) r.classList.add("dropped", "sx-cut", "sx-strike"); });
    await A.wait(400);
    rows.forEach((r) => (r.className = finalCls.get(r)));
    if (dupRows.length) { await A.wait(300); dupRows.forEach((r) => { r.style.display = ""; r.className = finalCls.get(r); tb.appendChild(r); }); }
  }
  async function playUnion(el, A) {
    const rs = rowsOf(el);
    rs.forEach((r) => r.classList.add("sx-pre"));
    let part = -1;
    for (const r of rs) {
      if (r.dataset.part !== String(part)) { part = r.dataset.part; await A.wait(300); }
      r.classList.remove("sx-pre"); r.classList.add("sx-in");
      await A.wait(per(rs.length, 1600, 60, 220));
    }
  }
  async function playJoin(el, A) {
    const res = rowsOf(el, ".sx-jres tbody tr");
    const src0 = rowsOf(el, '.sx-src:first-child tbody tr');
    res.forEach((r) => r.classList.add("sx-pre"));
    await A.wait(400);
    // walk the left table: light up each row, its partners, and the rows it produces
    const byFirst = new Map();
    res.forEach((r) => { const f = (r.dataset.links || "").split(" ").find((x) => x.startsWith("s0r")); if (!byFirst.has(f)) byFirst.set(f, []); byFirst.get(f).push(r); });
    const orphans = byFirst.get(undefined) || [];
    for (const s of src0) {
      const key = s.dataset.src;
      const out = byFirst.get(key) || [];
      linkHL(el, out.length ? out[0].dataset.links + " " + out.map((r) => r.dataset.links).join(" ") : key, null);
      s.classList.add(out.length ? "sx-hl" : "sx-miss");
      for (const r of out) { r.classList.remove("sx-pre"); r.classList.add("sx-in"); }
      await A.wait(per(src0.length, 3600, 220, 700));
      s.classList.remove("sx-miss");
      linkHL(el, "", null);
    }
    for (const r of orphans) { r.classList.remove("sx-pre"); r.classList.add("sx-in"); await A.wait(150); }
    res.forEach((r) => r.classList.remove("sx-pre"));
  }
  function linkHL(el, keys, row) {
    const set = new Set((keys || "").split(" ").filter(Boolean));
    el.querySelectorAll(".sx-src tbody tr").forEach((r) => r.classList.toggle("sx-hl", set.has(r.dataset.src)));
    el.querySelectorAll(".sx-jres tbody tr").forEach((r) => r.classList.toggle("sx-hl", r === row || (row === "all" && false)));
  }
  function bindJoin(el) {
    el.addEventListener("mouseover", (e) => {
      const r = e.target.closest(".sx-jres tbody tr");
      if (r) { linkHL(el, r.dataset.links, r); return; }
      const s = e.target.closest(".sx-src tbody tr");
      if (s) {
        const k = s.dataset.src;
        el.querySelectorAll(".sx-jres tbody tr").forEach((x) => x.classList.toggle("sx-hl", (x.dataset.links || "").split(" ").includes(k)));
        el.querySelectorAll(".sx-src tbody tr").forEach((x) => x.classList.toggle("sx-hl", x === s));
      }
    });
    el.addEventListener("mouseleave", () => linkHL(el, "", null));
  }

  /* =====================================================================
     UI
     ===================================================================== */
  const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const KIND_COLOR = { input: "input", join: "from", where: "where", group: "group", window: "window", compute: "compute", final: "result", union: "result", dmlpick: "where", exec: "after", ddl: "input", fail: "fail" };

  function sqlWithFocus(src, focus) {
    const spans = (focus || []).filter(Boolean).map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0]);
    const merged = [];
    spans.forEach((s) => { const l = merged[merged.length - 1]; if (l && s[0] <= l[1]) l[1] = Math.max(l[1], s[1]); else merged.push(s.slice()); });
    let out = "", at = 0;
    merged.forEach(([a, b]) => { out += hl(src.slice(at, a)) + `<mark class="sx-focus">${hl(src.slice(a, b))}</mark>`; at = b; });
    return out + hl(src.slice(at));
  }

  function mount(el, p, sql, seed, note) {
    let stages;
    try { stages = plan(sql, seed); } catch (e) { stages = []; }
    if (!stages.length) { el.innerHTML = `<div class="lab-note">No step-through for this one.</div>`; return; }
    // group chips by section
    const secs = [];
    stages.forEach((s, i) => { const l = secs[secs.length - 1]; if (l && l.name === s.sec) l.idx.push(i); else secs.push({ name: s.sec, idx: [i] }); });
    let cur = stages.findIndex((s) => s.kind !== "input");
    if (cur < 0) cur = 0;
    el.innerHTML = `
      ${note ? `<div class="lab-note">${note}</div>` : ""}
      <div class="sx-pipe">${secs.map((s, n) => `${n ? '<span class="sx-arrow">→</span>' : ""}<div class="sx-sec">${s.name ? `<span class="sx-sec-l">${esc(s.name)}</span>` : ""}<div class="sx-chips">${s.idx.map((i) =>
        `<button class="lab-chip k-${KIND_COLOR[stages[i].kind] || "result"}" data-st="${i}" title="${esc(stages[i].title)}">${esc(stages[i].chip)}</button>`).join("")}</div></div>`).join("")}
        <button class="btn small sx-playall" data-playall>▶ Play all</button></div>
      <div class="lab-stage sx-stage"></div>`;
    const box = el.querySelector(".sx-stage");
    const cache = new Map();
    let token = 0, auto = false;
    const A = (tk) => ({ wait: (ms) => new Promise((res, rej) => setTimeout(() => (tk === token ? res() : rej(new Error("cancel"))), ms)) });

    const show = async (i, opts = {}) => {
      const tk = ++token;
      cur = i;
      if (!opts.keepAuto) setAuto(false);
      el.querySelectorAll(".lab-chip").forEach((b) => b.classList.toggle("on", +b.dataset.st === i));
      const st = stages[i];
      box.dataset.ready = "0";
      box._v = null;
      box.innerHTML = `
        <div class="lab-head"><span class="lab-step">Step ${i + 1} of ${stages.length}</span><b>${esc(st.title)}</b>
          <span class="lab-count"></span>
          <span class="lab-nav"><button class="btn small ghost sx-replay" data-replay title="Play this step's animation again">↺ Replay</button><button class="btn small" data-go="-1" title="Previous step (←)" ${i ? "" : "disabled"}>◀ Prev</button><button class="btn small primary" data-go="1" title="Next step (→)" ${i < stages.length - 1 ? "" : "disabled"}>Next ▶</button></span></div>
        <div class="sx-body">
          <div class="lab-sql"><pre class="sql" tabindex="0" aria-label="SQL for this step"><code>${sqlWithFocus(st.src, st.focus)}</code></pre></div>
          <div class="lab-res sx-res"><div class="lab-loading"><span class="spin"></span>${cache.size ? "Running…" : "Starting PostgreSQL in your browser (first time takes a few seconds)…"}</div></div>
        </div>
        <p class="lab-explain"></p>`;
      const m = box.querySelector(".sx-focus");
      if (m) { const pre = box.querySelector(".lab-sql pre"); pre.scrollTop = Math.max(0, m.offsetTop - pre.offsetTop - 30); }
      let v;
      try {
        let data = cache.get(i);
        if (!data) { data = await LAB.withData(seed, (db) => compute(db, st)); cache.set(i, data); }
        if (tk !== token) return;
        v = VIEW[st.kind](st, data);
      } catch (e) {
        if (tk !== token) return;
        box.querySelector(".sx-res").innerHTML = LAB.errHTML ? LAB.errHTML(e) : `<div class="lab-err">${esc(e.message || e)}</div>`;
        box.dataset.ready = "1";
        return;
      }
      box.querySelector(".sx-body").classList.toggle("wide", !!v.wide);
      const res = render(v, false);
      box.querySelector(".lab-count").innerHTML = v.note || "";
      box.querySelector(".lab-explain").innerHTML = v.explain || st.explain || "";
      if (!v.wide && Array.from(res.querySelectorAll(".sx-tw")).some((t) => t.scrollWidth > t.clientWidth + 2)) box.querySelector(".sx-body").classList.add("wide");
      if (v.bind) v.bind(res, v);
      box.dataset.ready = "1";
      box._v = v;
      if (v.play && !reduced() && opts.animate !== false) await runPlay(res, v, tk);
    };
    // a fresh results element each time, so hover handlers never pile up
    const render = (v, bind = true) => {
      const old = box.querySelector(".sx-res");
      const res = old.cloneNode(false);
      res.classList.remove("sx-playing");
      res.innerHTML = v.html;
      old.replaceWith(res);
      if (bind && v.bind) v.bind(res, v);
      return res;
    };
    const runPlay = async (res, v, tk) => {
      res.classList.add("sx-playing");
      try { await v.play(res, A(tk), v); } catch (e) {
        if (e.message !== "cancel") console.warn(e);
        if (tk === token) render(v);
      }
      res.classList.remove("sx-playing");
    };
    const setAuto = (on) => { auto = on; const b = el.querySelector("[data-playall]"); if (b) { b.textContent = on ? "■ Stop" : "▶ Play all"; b.classList.toggle("primary", on); } };
    const playAll = async () => {
      setAuto(true);
      for (let i = cur; i < stages.length && auto; i++) {
        await show(i, { keepAuto: true });
        if (!auto) break;
        await new Promise((r) => setTimeout(r, 1300));
      }
      setAuto(false);
    };
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-st],[data-go],[data-replay],[data-playall]");
      if (!b) return;
      if (b.dataset.st) show(+b.dataset.st);
      else if (b.dataset.go) show(Math.max(0, Math.min(stages.length - 1, cur + +b.dataset.go)));
      else if (b.hasAttribute("data-replay")) {
        const v = box._v;
        if (v && v.play) { const tk = ++token; runPlay(render(v), v, tk); }
      } else if (b.hasAttribute("data-playall")) {
        if (!auto) return playAll();
        setAuto(false); token++;
        if (box._v && box.dataset.ready === "1") render(box._v); // stop on the finished view, not mid-animation
      }
    });
    // ← / → step through once focus is inside the visualizer
    el.addEventListener("keydown", (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const n = Math.max(0, Math.min(stages.length - 1, cur + (e.key === "ArrowRight" ? 1 : -1)));
      if (n === cur) return;
      e.preventDefault();
      show(n);
      const chip = el.querySelector(`[data-st="${n}"]`); if (chip) chip.focus({ preventScroll: true });
    });
    show(cur);
  }

  const api = { plan, compute, view: (st, d) => VIEW[st.kind](st, d), mount, frameRows,
    _: { stripC, trimSpan, unwrap, withSpan, setOpSplit, clauseSpans, fromItems, splitBool, selectList, aliasSplit, findSubs, isCorrelated, aggCalls, parseWindows, parseCase, stmtSpans } };
  root.SQLM_STEPS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
