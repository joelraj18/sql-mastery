/* =========================================================================
   More concept visuals: set operations, relational division, median &
   mode, retention, and string functions. Same shape as visuals.js:
   { id, title, blurb, render(el) }, appended to window.VISUALS.
   ========================================================================= */
(function () {
  "use strict";
  const V = window.VISUALS;
  if (!V) return;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hl = (sql) => window.SQLM_highlight(sql);
  const sqlBox = (sql) => `<div class="codebox viz-sql"><pre class="sql"><code>${hl(sql)}</code></pre></div>`;
  const dialect = () => (window.SQLM_dialect ? window.SQLM_dialect() : "auto");
  const seg = (name, options, current, cls = "") =>
    `<div class="seg ${cls}" data-seg="${name}">${options.map(([v, t]) => `<button data-v="${esc(v)}" class="${String(v) === String(current) ? "on" : ""}">${esc(t)}</button>`).join("")}</div>`;
  const onSeg = (el, name, fn) => el.addEventListener("click", (e) => { const b = e.target.closest(`[data-seg="${name}"] button`); if (b) fn(b.dataset.v); });
  const dcol = () => ({ mysql: 1, postgres: 2, sqlserver: 3 }[dialect()] || 0);
  const dpick = (fallback = "postgres") => (dialect() === "auto" ? fallback : dialect());
  const quote = (s) => (s === null ? '<span class="null">NULL</span>' : `<span class="sq">'${esc(String(s)).replace(/ /g, '<span class="sp">·</span>')}'</span>`);

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-setops", after: "v-pivot", title: "Set operations: UNION, UNION ALL, INTERSECT, EXCEPT",
    blurb: "Two queries with the same columns, combined row by row. `UNION ALL` just stacks them; the others compare whole rows and drop duplicates. Click a name to change it, or swap the two queries.",
    render(el) {
      const POOL = ["Ana", "Ben", "Cy", "Dee", "Eve"];
      let A = ["Ana", "Ben", "Ben", "Cy"], B = ["Cy", "Dee", "Ana"], op = "UNION ALL", swapped = false;
      const EXPL = {
        "UNION ALL": () => `Stacks every row of both queries: ${A.length} + ${B.length} = <b>${A.length + B.length}</b> rows. Nothing is compared, so it is the fastest. Use it when duplicates can't happen or should count (unpivot, both sides of a friendship).`,
        UNION: () => "Stacks the rows, then keeps <b>one copy</b> of each distinct row, including repeats inside the same query. That needs a sort or hash, so it is slower than UNION ALL.",
        INTERSECT: () => "Rows that appear in <b>both</b> queries, once each. Like <code>WHERE x IN (second query)</code> plus DISTINCT, except that NULLs count as equal.",
        EXCEPT: () => `Rows of the <b>first</b> query that never appear in the second, once each. Order matters: swap the queries and the answer changes. Same idea as an anti-join (<code>NOT EXISTS</code>).`,
      };
      const ALT = {
        INTERSECT: "-- same result without INTERSECT (older MySQL):\nSELECT DISTINCT name FROM q1\nWHERE name IN (SELECT name FROM q2);",
        EXCEPT: "-- same result without EXCEPT (older MySQL):\nSELECT DISTINCT name FROM q1 a\nWHERE NOT EXISTS (SELECT 1 FROM q2 b WHERE b.name = a.name);",
      };
      const draw = () => {
        const inB = new Set(B);
        const seen = new Set();
        let rows;
        if (op === "UNION ALL") rows = A.map((v) => ({ v, s: 0, keep: true })).concat(B.map((v) => ({ v, s: 1, keep: true })));
        else if (op === "UNION") rows = A.map((v) => ({ v, s: 0 })).concat(B.map((v) => ({ v, s: 1 }))).map((r) => { const k = !seen.has(r.v); seen.add(r.v); return { ...r, keep: k, why: k ? "" : "duplicate" }; });
        else rows = A.map((v) => {
          const hit = inB.has(v), dup = seen.has(v); seen.add(v);
          const keep = (op === "INTERSECT" ? hit : !hit) && !dup;
          return { v, s: 0, keep, why: keep ? "" : op === "INTERSECT" && !hit ? "not in query 2" : op === "EXCEPT" && hit ? "also in query 2" : "duplicate" };
        });
        const n = rows.filter((r) => r.keep).length;
        const used = op === "INTERSECT" || op === "EXCEPT";
        const src = (arr, k) => `<div class="vt-wrap"><div class="vt-caption">query ${k + 1}${swapped ? (k ? " (was 1)" : " (was 2)") : ""}</div><table class="vt"><thead><tr><th>name</th></tr></thead><tbody>${
          arr.map((v, i) => `<tr><td class="${k ? "g2" : "g1"} vclick" data-cell="${k}:${i}" title="click to change">${esc(v)}${used && k === 0 ? (inB.has(v) ? ' <span class="vmark ok">in 2</span>' : ' <span class="vmark">not in 2</span>') : ""}</td></tr>`).join("")
        }</tbody></table><div class="vmini"><button class="btn small ghost" data-add="${k}">+ row</button><button class="btn small ghost" data-del="${k}" ${arr.length > 1 ? "" : "disabled"}>− row</button></div></div>`;
        el.innerHTML = `
          <div class="viz-controls">${seg("op", ["UNION ALL", "UNION", "INTERSECT", "EXCEPT"].map((o) => [o, o]), op)}<button class="btn small ghost" data-swap>⇄ swap queries</button></div>
          <div class="viz-grid" style="grid-template-columns: minmax(130px,.6fr) minmax(130px,.6fr) 40px minmax(240px,1.2fr)">
            ${src(A, 0)}${src(B, 1)}
            <div class="arrow">→</div>
            <div class="vt-wrap"><div class="vt-caption">${esc(op)} → ${n} row${n === 1 ? "" : "s"}</div><table class="vt"><thead><tr><th>from</th><th>name</th><th><span class="sr-only">kept or why not</span></th></tr></thead><tbody>${
              rows.map((r) => `<tr class="${r.keep ? "" : "gone"}"><td class="${r.s ? "g2" : "g1"}">query ${r.s + 1}</td><td>${esc(r.v)}</td><td class="why-cell">${r.keep ? '<span class="vmark ok">kept</span>' : `<span class="vmark">${esc(r.why)}</span>`}</td></tr>`).join("")
            }</tbody></table></div>
          </div>
          <div class="viz-explain">${EXPL[op]()} The column count and types must match; names come from the first query, and an ORDER BY at the end sorts the combined result.</div>
          ${sqlBox(`SELECT name FROM q1\n${op}\nSELECT name FROM q2;` + (ALT[op] ? `\n\n${ALT[op]}` : ""))}
          ${used ? `<div class="viz-foot">MySQL has INTERSECT and EXCEPT only from 8.0.31; Oracle calls EXCEPT <code>MINUS</code>.</div>` : ""}`;
      };
      onSeg(el, "op", (v) => { op = v; draw(); });
      el.addEventListener("click", (e) => {
        const c = e.target.closest("[data-cell]");
        if (c) { const [k, i] = c.dataset.cell.split(":").map(Number); const arr = k ? B : A; arr[i] = POOL[(POOL.indexOf(arr[i]) + 1) % POOL.length]; return draw(); }
        const a = e.target.closest("[data-add]"); if (a) { const arr = +a.dataset.add ? B : A; if (arr.length < 7) arr.push(POOL[arr.length % POOL.length]); return draw(); }
        const d = e.target.closest("[data-del]"); if (d) { const arr = +d.dataset.del ? B : A; if (arr.length > 1) arr.pop(); return draw(); }
        if (e.target.closest("[data-swap]")) { [A, B] = [B, A]; swapped = !swapped; draw(); }
      });
      draw();
    },
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-division", after: "v-groupby", title: "“Bought every product”: relational division",
    blurb: "Who has a row for every item of a list? Count each customer's <b>distinct</b> matches and keep those whose count equals the size of the list. Click the grid to change purchases (0 → 1 → 2 rows).",
    render(el) {
      const ALLP = ["A", "B", "C", "D"];
      const buys = { 1: { A: 1, B: 1, C: 1 }, 2: { A: 2, B: 1 }, 3: { A: 1, B: 1, C: 2, D: 1 }, 4: { C: 1 } };
      let withD = false, cnt = "distinct", way = "count";
      const draw = () => {
        const P = withD ? ALLP : ALLP.slice(0, 3), K = P.length;
        const res = Object.keys(buys).map((c) => {
          const b = buys[c];
          const dist = P.filter((p) => b[p]).length, star = P.reduce((s, p) => s + (b[p] || 0), 0);
          const val = cnt === "distinct" ? dist : star;
          const missing = P.filter((p) => !b[p]);
          const pass = way === "count" ? val === K : !missing.length;
          return { c, b, dist, star, val, missing, pass, wrong: pass !== !missing.length };
        });
        const wrong = res.filter((r) => r.wrong);
        const head = `<tr><th>customer</th>${P.map((p) => `<th>${p}</th>`).join("")}<th class="hl">${way === "count" ? (cnt === "distinct" ? "COUNT(DISTINCT product)" : "COUNT(product)") : "products never bought"}</th><th>kept?</th></tr>`;
        const body = res.map((r) => `<tr class="${r.pass ? "pass" : ""}"><td><b>${r.c}</b></td>${P.map((p) => `<td class="vclick ${r.b[p] ? "hl-cell" : "dimcell"}" data-buy="${r.c}:${p}" title="click to change">${r.b[p] ? "✓" + (r.b[p] > 1 ? `<sup>×${r.b[p]}</sup>` : "") : "·"}</td>`).join("")}<td class="hl">${
          way === "count" ? `${r.val} ${r.val === K ? "=" : "≠"} ${K}` : r.missing.length ? r.missing.join(", ") : "none"}</td><td>${r.pass ? '<span class="vmark ok">yes</span>' : '<span class="vmark">no</span>'}${r.wrong ? ' <span class="vmark bad">wrong!</span>' : ""}</td></tr>`).join("");
        const sql = way === "count"
          ? `SELECT customer_id\nFROM Customer\nGROUP BY customer_id\nHAVING ${cnt === "distinct" ? "COUNT(DISTINCT product_key)" : "COUNT(product_key)      -- counts repeat purchases too!"}\n     = (SELECT COUNT(*) FROM Product);   -- ${K} products`
          : "SELECT DISTINCT c.customer_id\nFROM Customer c\nWHERE NOT EXISTS (            -- there is no product…\n  SELECT 1 FROM Product p\n  WHERE NOT EXISTS (          -- …that this customer never bought\n    SELECT 1 FROM Customer c2\n    WHERE c2.customer_id = c.customer_id\n      AND c2.product_key = p.product_key));";
        el.innerHTML = `
          <div class="viz-controls">${seg("way", [["count", "HAVING COUNT = total"], ["exists", "NOT EXISTS, twice"]], way)}
            ${way === "count" ? seg("cnt", [["distinct", "COUNT(DISTINCT …)"], ["star", "COUNT(…) (bug)"]], cnt) : ""}
            <label class="chk"><input type="checkbox" data-d ${withD ? "checked" : ""}> Product table also has D</label></div>
          <div class="vt-wrap"><div class="vt-caption">purchases (Customer rows) per product in the Product table</div><table class="vt division"><thead>${head}</thead><tbody>${body}</tbody></table></div>
          <div class="viz-explain">${wrong.length
            ? `<code>COUNT(product_key)</code> also counts repeat purchases. ${[
                ...wrong.filter((r) => r.pass).map((r) => `Customer <b>${r.c}</b> reaches ${K} without ever buying ${r.missing.join(", ")}, so it is wrongly kept.`),
                ...wrong.filter((r) => !r.pass).map((r) => `Customer <b>${r.c}</b> bought everything but counts ${r.val} ≠ ${K}, so it is wrongly dropped.`),
              ].join(" ")} Always count <b>DISTINCT</b> items.`
            : way === "count" ? `Each customer's distinct products are counted and compared with the size of the Product table (${K}). Add D to the catalogue and see who still qualifies.`
            : "Double negation: keep a customer when there is <b>no</b> product they did <b>not</b> buy. Repeats can't fool it, and it also works when the list to match comes from a subquery."}</div>
          ${sqlBox(sql)}`;
      };
      onSeg(el, "way", (v) => { way = v; draw(); });
      onSeg(el, "cnt", (v) => { cnt = v; draw(); });
      el.addEventListener("change", (e) => { if (e.target.matches("[data-d]")) { withD = e.target.checked; draw(); } });
      el.addEventListener("click", (e) => {
        const c = e.target.closest("[data-buy]"); if (!c) return;
        const [cu, p] = c.dataset.buy.split(":"); buys[cu][p] = ((buys[cu][p] || 0) + 1) % 3; draw();
      });
      draw();
    },
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-median", after: "v-division", title: "Median & mode: the middle value and the most common one",
    blurb: "Sort the values: the median is the middle one, or the average of the two middles. With a frequency table, a running total tells you which value sits in the middle without expanding any rows. Use + / − to change the counts.",
    render(el) {
      const data = [[1, 2], [2, 2], [3, 3], [4, 1]];
      let view = "freq", sd = dpick("postgres");
      const draw = () => {
        const N = data.reduce((s, r) => s + r[1], 0);
        const mids = N ? (N % 2 ? [(N + 1) / 2] : [N / 2, N / 2 + 1]) : [];
        const exp = data.flatMap(([v, f]) => Array(f).fill(v));
        const med = mids.length ? mids.reduce((s, m) => s + exp[m - 1], 0) / mids.length : null;
        let cum = 0;
        const rows = data.map(([v, f], i) => { const from = cum + 1; cum += f; return { v, f, i, from, to: cum, mid: f > 0 && cum >= N / 2 && cum - f <= N / 2 }; });
        const maxF = Math.max(0, ...data.map((r) => r[1]));
        const modes = data.filter((r) => r[1] === maxF && maxF > 0).map((r) => r[0]);
        const strip = exp.map((v, k) => `<div class="mbox g${(data.findIndex((r) => r[0] === v) % 5) + 1} ${mids.includes(k + 1) ? "mid" : ""}"><b>${v}</b><i>${k + 1}</i></div>`).join("");
        const SQL = {
          freq: `-- frequency table: one row per value, num_users = how many times it occurs\nWITH c AS (\n  SELECT searches, num_users,\n         SUM(num_users) OVER (ORDER BY searches) AS cum_to,   -- running total\n         SUM(num_users) OVER ()                  AS n\n  FROM search_frequency\n)\nSELECT ROUND(AVG(searches), 1) AS median\nFROM c\nWHERE cum_to >= n / 2.0                -- reaches the middle…\n  AND cum_to - num_users <= n / 2.0;   -- …and starts at or before it`,
          raw: {
            postgres: "SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x) AS median,\n       MODE()                WITHIN GROUP (ORDER BY x) AS mode   -- one value, even on ties\nFROM t;",
            sqlserver: "SELECT DISTINCT\n       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x) OVER () AS median\nFROM t;          -- it is a window function in SQL Server",
            mysql: "-- MySQL has no PERCENTILE_CONT: number the rows, keep the middle one(s)\nSELECT AVG(x) AS median\nFROM (\n  SELECT x,\n         ROW_NUMBER() OVER (ORDER BY x) AS rn,\n         COUNT(*)     OVER ()           AS n\n  FROM t\n) s\nWHERE rn IN (FLOOR((n + 1) / 2), FLOOR(n / 2) + 1);",
          },
          mode: "-- every value tied for most common (portable)\nWITH f AS (\n  SELECT x, COUNT(*) AS c,\n         RANK() OVER (ORDER BY COUNT(*) DESC) AS r\n  FROM t\n  GROUP BY x\n)\nSELECT x FROM f WHERE r = 1;",
        };
        el.innerHTML = `
          <div class="viz-controls">${seg("view", [["freq", "Frequency table"], ["raw", "Raw values"], ["mode", "Mode"]], view)}
            ${view === "raw" ? seg("sd", [["postgres", "PostgreSQL"], ["sqlserver", "SQL Server"], ["mysql", "MySQL"]], sd, "small") : ""}</div>
          <div class="viz-grid" style="grid-template-columns: minmax(330px,1fr) minmax(280px,1.2fr)">
            <div class="vt-wrap"><div class="vt-caption">search_frequency</div><table class="vt"><thead><tr><th>searches</th><th>num_users</th><th>cum_to</th><th>positions</th><th><span class="sr-only">note</span></th></tr></thead><tbody>${
              rows.map((r) => `<tr class="${view === "mode" ? (modes.includes(r.v) ? "hl" : "") : r.mid ? "hl" : ""}"><td class="g${(r.i % 5) + 1}"><b>${r.v}</b></td><td><span class="vstep"><button data-f="${r.i}:-1" ${r.f ? "" : "disabled"}>−</button><b>${r.f}</b><button data-f="${r.i}:1" ${r.f < 6 ? "" : "disabled"}>+</button></span></td><td>${r.to}</td><td class="dimcell">${r.f ? (r.from === r.to ? r.from : `${r.from}–${r.to}`) : "—"}</td><td>${
                view === "mode" ? (modes.includes(r.v) ? '<span class="vmark ok">most common</span>' : "") : r.mid ? '<span class="vmark ok">middle</span>' : ""}</td></tr>`).join("")
            }</tbody></table></div>
            <div><div class="vt-caption">expanded and sorted: ${N} value${N === 1 ? "" : "s"}</div><div class="mstrip">${strip || '<span class="dimcell">no rows</span>'}</div>
              <div class="mres">${view === "mode"
                ? `mode = <b>${modes.join(", ") || "—"}</b>${modes.length > 1 ? ` <span class="vmark bad">tie</span>` : ""} <span class="dimcell">(appears ${maxF}×)</span>`
                : `N = ${N} → middle position${mids.length > 1 ? "s" : ""} <b>${mids.join(" and ") || "—"}</b> → median = <b>${med === null ? "NULL" : mids.length > 1 ? `(${exp[mids[0] - 1]} + ${exp[mids[1] - 1]}) / 2 = ${+med.toFixed(2)}` : med}</b>`}</div></div>
          </div>
          <div class="viz-explain">${view === "freq"
            ? "Never expand a frequency table just to find its middle. The running total <code>cum_to</code> gives each value's range of positions; the median is the value (or the average of the two values) whose range contains the middle position(s)."
            : view === "raw" ? "With one row per value, PostgreSQL and SQL Server have <code>PERCENTILE_CONT(0.5)</code>, which averages the two middles for an even count. <code>PERCENTILE_DISC</code> would return a real value instead."
            : "The mode is the most frequent value. Ties are common: <code>RANK()</code> over the counts keeps all of them, while <code>MODE()</code> and <code>ORDER BY … LIMIT 1</code> silently pick one."}</div>
          ${sqlBox(view === "raw" ? SQL.raw[sd] : SQL[view])}`;
      };
      onSeg(el, "view", (v) => { view = v; draw(); });
      onSeg(el, "sd", (v) => { sd = v; draw(); });
      el.addEventListener("click", (e) => {
        const b = e.target.closest("[data-f]"); if (!b) return;
        const [i, d] = b.dataset.f.split(":").map(Number); data[i][1] = Math.max(0, Math.min(6, data[i][1] + d)); draw();
      });
      draw();
    },
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-retention", after: "v-islands", title: "Retention: active this period and the one before",
    blurb: "Retention compares each user's activity in a period with the period before: a self-join or <code>EXISTS</code> on the same user, one period earlier. Click cells to change who was active and pick the month to analyse.",
    render(el) {
      const M = ["Jan", "Feb", "Mar", "Apr"];
      const U = ["u1", "u2", "u3", "u4", "u5", "u6"];
      const act = { u1: [1, 1, 1, 1], u2: [1, 1, 0, 0], u3: [1, 0, 1, 1], u4: [0, 0, 1, 1], u5: [0, 1, 1, 0], u6: [1, 0, 0, 1] };
      let m = 2, q = "retained";
      const ST = {
        retained: ["retained", "g3", "active now and last month"],
        back: ["reactivated", "g6", "active now, missed last month, seen before"],
        fresh: ["new", "g1", "first month ever"],
        churn: ["churned", "g4", "active last month, not now"],
      };
      const status = (u) => {
        const a = act[u], now = a[m], prev = a[m - 1], before = a.slice(0, m - 1).some(Boolean);
        if (now && prev) return "retained";
        if (now && before) return "back";
        if (now) return "fresh";
        if (prev) return "churn";
        return "";
      };
      const prevExpr = { mysql: "DATE_SUB(cur.month, INTERVAL 1 MONTH)", postgres: "cur.month - INTERVAL '1 month'", sqlserver: "DATEADD(month, -1, cur.month)" }[dpick("postgres")];
      const draw = () => {
        const sts = Object.fromEntries(U.map((u) => [u, status(u)]));
        const count = (k) => U.filter((u) => sts[u] === k).length;
        const lastN = U.filter((u) => act[u][m - 1]).length;
        const SQL = {
          retained: `SELECT COUNT(DISTINCT cur.user_id) AS retained\nFROM activity cur\nWHERE cur.month = '2024-${String(m + 1).padStart(2, "0")}-01'\n  AND EXISTS (SELECT 1 FROM activity prev\n              WHERE prev.user_id = cur.user_id\n                AND prev.month = ${prevExpr});`,
          back: `SELECT COUNT(DISTINCT cur.user_id) AS reactivated\nFROM activity cur\nWHERE cur.month = '2024-${String(m + 1).padStart(2, "0")}-01'\n  AND NOT EXISTS (SELECT 1 FROM activity prev          -- missed last month\n                  WHERE prev.user_id = cur.user_id\n                    AND prev.month = ${prevExpr})\n  AND EXISTS (SELECT 1 FROM activity old               -- but not brand new\n              WHERE old.user_id = cur.user_id\n                AND old.month < ${prevExpr});`,
          join: `-- the same "retained" count as a self-join: each row meets its own previous month\nSELECT cur.month, COUNT(DISTINCT cur.user_id) AS retained\nFROM activity cur\nJOIN activity prev\n  ON prev.user_id = cur.user_id\n AND prev.month   = ${prevExpr}\nGROUP BY cur.month\nORDER BY cur.month;`,
        };
        el.innerHTML = `
          <div class="viz-controls"><span class="mini-label">analyse</span>${seg("m", M.slice(1).map((x, i) => [i + 1, x]), m)}${seg("q", [["retained", "Retained (EXISTS)"], ["back", "Reactivated (NOT EXISTS)"], ["join", "Every month (self-join)"]], q, "small")}</div>
          <div class="viz-grid" style="grid-template-columns: minmax(300px,1.2fr) minmax(220px,.8fr)">
            <div class="vt-wrap"><div class="vt-caption">activity (● = user active that month)</div><table class="vt retention"><thead><tr><th>user</th>${M.map((x, i) => `<th class="${i === m ? "cur" : i === m - 1 ? "prevm" : ""}">${x}${i === m ? " (now)" : i === m - 1 ? " (last)" : ""}</th>`).join("")}<th>status in ${M[m]}</th></tr></thead><tbody>${
              U.map((u) => `<tr><td><b>${u}</b></td>${M.map((x, i) => `<td class="vclick ${i === m ? "cur" : i === m - 1 ? "prevm" : ""} ${i > m ? "dimcell" : ""}" data-a="${u}:${i}">${act[u][i] ? "●" : '<span class="dimcell">·</span>'}</td>`).join("")}<td>${sts[u] ? `<span class="vtag ${ST[sts[u]][1]}">${ST[sts[u]][0]}</span>` : ""}</td></tr>`).join("")
            }</tbody></table></div>
            <div class="vt-wrap"><div class="vt-caption">${M[m]} summary</div><table class="vt"><tbody>${
              Object.keys(ST).map((k) => `<tr class="${(q === "retained" || q === "join") && k === "retained" || q === "back" && k === "back" ? "hl" : ""}"><td><span class="vtag ${ST[k][1]}">${ST[k][0]}</span></td><td><b>${count(k)}</b></td><td class="dimcell">${ST[k][2]}</td></tr>`).join("")
            }<tr><td>retention rate</td><td colspan="2"><b>${lastN ? `${count("retained")} / ${lastN} = ${Math.round((100 * count("retained")) / lastN)}%` : "—"}</b> <span class="dimcell">of last month's users</span></td></tr></tbody></table></div>
          </div>
          <div class="viz-explain">${q === "back"
            ? "Reactivated = active now, <b>not</b> active last month (<code>NOT EXISTS</code>), yet seen some time before. Drop the last condition if brand-new users should count too: read the question carefully."
            : q === "join" ? "The self-join pairs each activity row with the same user's row one month earlier; rows without a partner disappear (inner join), so grouping by month counts the retained users of every month at once."
            : "For each user active in the chosen month, look for the <b>same user</b> one month earlier. Found → retained. The same shape answers \"logged in again the next day\" (lc550): only the step changes."}</div>
          ${sqlBox(SQL[q])}`;
      };
      onSeg(el, "m", (v) => { m = +v; draw(); });
      onSeg(el, "q", (v) => { q = v; draw(); });
      el.addEventListener("click", (e) => { const c = e.target.closest("[data-a]"); if (!c) return; const [u, i] = c.dataset.a.split(":"); act[u][+i] = act[u][+i] ? 0 : 1; draw(); });
      draw();
    },
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-strings", after: "v-dates", title: "Strings: functions, LIKE and regex, STRING_AGG",
    blurb: "The same string task is spelled differently in every database, and a few of them disagree on the answer (bytes vs characters, NULL in CONCAT, case in LIKE). Type your own text and compare.",
    render(el) {
      let tab = "fn", s = "jOSÉ smith  ", pat = "jo%", rx = "^[A-Za-z][A-Za-z0-9_.-]*@leetcode[.]com$", distinct = true, ordered = true;
      const NAMES = ["John", "joan", "JOSÉ", "Bo_Jo", "Anne", "jo"];
      const MAILS = ["winston@leetcode.com", "jonathanisgreat", "annabelle@leetcode.com", "sally.come@leetcode.com", "david69@gmail.com", "_bob@leetcode.com", "quarz#2@leetcode.com", "Carl@LEETCODE.COM"];
      const SALES = [["2020-05-30", "Headphone"], ["2020-06-01", "Pencil"], ["2020-06-02", "Mask"], ["2020-05-30", "Basketball"], ["2020-06-01", "Bible"], ["2020-06-02", "Mask"], ["2020-05-30", "T-Shirt"]];
      const chars = (x) => Array.from(x);
      const bytes = (x) => new TextEncoder().encode(x).length;
      const likeRe = (p, ci) => { try { return new RegExp("^" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".") + "$", ci ? "is" : "s"); } catch (e) { return null; } };
      const drawFn = () => {
        const t = s.trim();
        const cap = (x) => (x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : x);
        const pos = s.indexOf(" ") + 1;
        // [task, [mysql code, result], [postgres code, result], [sql server code, result]]
        const R = [
          ["length in characters", ["CHAR_LENGTH(s)", chars(s).length], ["LENGTH(s)", chars(s).length], ["LEN(s)", chars(s.replace(/ +$/, "")).length, "LEN ignores trailing spaces"]],
          ["length in bytes", ["LENGTH(s)", bytes(s), "bytes, not characters!"], ["OCTET_LENGTH(s)", bytes(s)], ["DATALENGTH(s)", bytes(s), "for VARCHAR (UTF-8); NVARCHAR uses 2 per char"]],
          ["trim spaces", ["TRIM(s)", t], ["TRIM(s)", t], ["TRIM(s)", t, "2017+; older: LTRIM(RTRIM(s))"]],
          ["capitalise", ["CONCAT(UPPER(LEFT(s, 1)),\n       LOWER(SUBSTRING(s, 2)))", cap(s)], ["UPPER(LEFT(s, 1)) ||\nLOWER(SUBSTRING(s FROM 2))", cap(s)], ["UPPER(LEFT(s, 1)) +\nLOWER(SUBSTRING(s, 2, LEN(s)))", cap(s)]],
          ["first 3 characters", ["LEFT(s, 3)", chars(s).slice(0, 3).join("")], ["LEFT(s, 3)", chars(s).slice(0, 3).join("")], ["LEFT(s, 3)", chars(s).slice(0, 3).join("")]],
          ["position of ' '", ["LOCATE(' ', s)", pos], ["POSITION(' ' IN s)", pos], ["CHARINDEX(' ', s)", pos]],
          ["replace ' ' with '_'", ["REPLACE(s, ' ', '_')", s.replace(/ /g, "_")], ["REPLACE(s, ' ', '_')", s.replace(/ /g, "_")], ["REPLACE(s, ' ', '_')", s.replace(/ /g, "_")]],
          ["glue with NULL", ["CONCAT(s, NULL)", null, "any NULL → NULL"], ["s || NULL\nCONCAT(s, NULL)", [null, s], "|| gives NULL, CONCAT skips it"], ["s + NULL\nCONCAT(s, NULL)", [null, s], "+ gives NULL, CONCAT skips it"]],
        ];
        const col = dcol();
        const show = (r) => (typeof r === "number" ? `<b>${r}</b>` : Array.isArray(r) ? r.map(quote).join(" / ") : quote(r));
        return `
          <div class="viz-controls"><label class="mini-label">s = <input class="vtext" data-s value="${esc(s)}" spellcheck="false"></label><span class="dimcell">spaces show as ·</span></div>
          <div class="vt-wrap"><table class="vt rates strings"><thead><tr><th>task</th><th class="${col === 1 ? "cur" : ""}">MySQL</th><th class="${col === 2 ? "cur" : ""}">PostgreSQL</th><th class="${col === 3 ? "cur" : ""}">SQL Server</th></tr></thead><tbody>${
            R.map((r) => `<tr><td>${esc(r[0])}</td>${[1, 2, 3].map((j) => `<td class="${col === j ? "cur" : ""}"><code>${esc(r[j][0]).replace(/\n/g, "<br>")}</code><div class="sres">→ ${show(r[j][1])}${r[j][2] ? `<span class="snote">${esc(r[j][2])}</span>` : ""}</div></td>`).join("")}</tr>`).join("")
          }</tbody></table></div>
          <div class="viz-explain">Traps: MySQL <code>LENGTH()</code> counts <b>bytes</b> (É is 2), so use <code>CHAR_LENGTH()</code> for "more than 15 characters". <code>CONCAT</code> with a NULL argument is NULL in MySQL but skips it elsewhere. SQL Server's <code>LEN()</code> ignores trailing spaces.</div>`;
      };
      const drawLike = () => {
        const ci = likeRe(pat, true), cs = likeRe(pat, false);
        const mark = (ok) => (ok ? '<span class="vmark ok">match</span>' : '<span class="vmark">no</span>');
        let rxi = null, rxs = null, bad = "";
        try { rxi = new RegExp(rx, "i"); rxs = new RegExp(rx); } catch (e) { bad = e.message; }
        return `
          <div class="viz-controls"><label class="mini-label">name LIKE <input class="vtext" data-pat value="${esc(pat)}" spellcheck="false"></label><span class="dimcell"><code>%</code> = any run of characters, <code>_</code> = exactly one</span></div>
          <div class="vt-wrap"><table class="vt"><thead><tr><th>name</th><th>MySQL LIKE<br><span class="dimcell">case-insensitive*</span></th><th>PostgreSQL LIKE<br><span class="dimcell">case-sensitive</span></th><th>PostgreSQL ILIKE</th><th>SQL Server LIKE<br><span class="dimcell">case-insensitive*</span></th></tr></thead><tbody>${
            NAMES.map((n) => `<tr><td>${esc(n)}</td><td>${mark(ci && ci.test(n))}</td><td>${mark(cs && cs.test(n))}</td><td>${mark(ci && ci.test(n))}</td><td>${mark(ci && ci.test(n))}</td></tr>`).join("")
          }</tbody></table></div>
          <div class="viz-controls" style="margin-top:16px"><label class="mini-label">regex <input class="vtext wide" data-rx value="${esc(rx)}" spellcheck="false"></label></div>
          ${bad ? `<div class="lab-err">${esc(bad)}</div>` : `<div class="vt-wrap"><table class="vt"><thead><tr><th>mail</th><th>MySQL REGEXP_LIKE(mail, re)<br><span class="dimcell">case-insensitive*</span></th><th>PostgreSQL mail ~ re<br><span class="dimcell">case-sensitive (~* ignores case)</span></th></tr></thead><tbody>${
            MAILS.map((m2) => { const a = rxi.test(m2), b = rxs.test(m2); return `<tr class="${a !== b ? "hl" : ""}"><td>${esc(m2)}</td><td>${mark(a)}</td><td>${mark(b)}</td></tr>`; }).join("")
          }</tbody></table></div>`}
          <div class="viz-explain">*With the default case-insensitive collation. That's why <b>Carl@LEETCODE.COM</b> passes in MySQL but not PostgreSQL (highlighted). Escape the dot (<code>[.]</code> or <code>\\.</code>): a bare <code>.</code> matches any character. SQL Server has no regex before 2025, only LIKE with <code>[a-z]</code> classes.</div>`;
      };
      const drawAgg = () => {
        const dates = [...new Set(SALES.map((r) => r[0]))].sort();
        const out = dates.map((d) => {
          let ps = SALES.filter((r) => r[0] === d).map((r) => r[1]);
          const n = new Set(ps).size;
          if (distinct) ps = [...new Set(ps)];
          if (ordered) ps = ps.slice().sort();
          return [d, n, ps.join(",")];
        });
        const dd = distinct ? "DISTINCT " : "", ob = ordered ? " ORDER BY product" : "";
        const sql = {
          mysql: `GROUP_CONCAT(${dd}product${ob} SEPARATOR ',')`,
          postgres: `STRING_AGG(${dd}product, ','${ob})`,
          sqlserver: `STRING_AGG(product, ',')${ordered ? " WITHIN GROUP (ORDER BY product)" : ""}${distinct ? "\n       -- no DISTINCT here: de-duplicate in a subquery first" : ""}`,
        }[dpick("mysql")];
        return `
          <div class="viz-controls"><label class="chk"><input type="checkbox" data-dist ${distinct ? "checked" : ""}> DISTINCT</label><label class="chk"><input type="checkbox" data-ord ${ordered ? "checked" : ""}> ORDER BY product</label></div>
          <div class="viz-grid" style="grid-template-columns: minmax(220px,.8fr) 40px minmax(300px,1.2fr)">
            <div class="vt-wrap"><div class="vt-caption">activities</div><table class="vt"><thead><tr><th>sell_date</th><th>product</th></tr></thead><tbody>${
              SALES.map((r) => `<tr><td class="g${dates.indexOf(r[0]) + 1}">${r[0]}</td><td>${esc(r[1])}</td></tr>`).join("")}</tbody></table></div>
            <div class="arrow">→</div>
            <div class="vt-wrap"><div class="vt-caption">GROUP BY sell_date</div><table class="vt"><thead><tr><th>sell_date</th><th>num_sold</th><th>products</th></tr></thead><tbody>${
              out.map((r, i) => `<tr><td class="g${i + 1}">${r[0]}</td><td>${r[1]}</td><td class="hl-cell">${esc(r[2])}</td></tr>`).join("")}</tbody></table></div>
          </div>
          <div class="viz-explain">A string aggregate glues a group's values into one string. Without <b>ORDER BY</b> inside it the order is whatever the database read first (here: insertion order), so always sort when the answer is checked. Without <b>DISTINCT</b>, Mask appears twice on 06-02.</div>
          ${sqlBox(`SELECT sell_date,\n       COUNT(DISTINCT product) AS num_sold,\n       ${sql} AS products\nFROM Activities\nGROUP BY sell_date\nORDER BY sell_date;`)}`;
      };
      const draw = (keepFocus) => {
        const f = keepFocus && document.activeElement && el.contains(document.activeElement) ? [document.activeElement.dataset, document.activeElement.selectionStart] : null;
        el.innerHTML = `<div class="viz-controls">${seg("tab", [["fn", "Functions"], ["like", "LIKE & regex"], ["agg", "STRING_AGG / GROUP_CONCAT"]], tab)}</div>` + (tab === "fn" ? drawFn() : tab === "like" ? drawLike() : drawAgg());
        if (f) { const k = Object.keys(f[0])[0]; const inp = el.querySelector(`[data-${k}]`); if (inp) { inp.focus(); try { inp.setSelectionRange(f[1], f[1]); } catch (e) { /* not a text input */ } } }
      };
      onSeg(el, "tab", (v) => { tab = v; draw(); });
      el.addEventListener("input", (e) => {
        const d = e.target.dataset;
        if ("s" in d) s = e.target.value; else if ("pat" in d) pat = e.target.value; else if ("rx" in d) rx = e.target.value; else return;
        draw(true);
      });
      el.addEventListener("change", (e) => {
        if (e.target.matches("[data-dist]")) { distinct = e.target.checked; draw(); }
        if (e.target.matches("[data-ord]")) { ordered = e.target.checked; draw(); }
      });
      draw();
    },
  });

  // put each new visual next to the one it builds on
  for (const v of V.slice()) {
    if (!v.after) continue;
    const at = V.indexOf(v), to = V.findIndex((x) => x.id === v.after);
    if (to < 0) continue;
    V.splice(at, 1);
    V.splice(V.findIndex((x) => x.id === v.after) + 1, 0, v);
  }
})();
