/* =========================================================================
   Interactive visualizations. Each entry: { id, title, blurb, render(el) }.
   Plain DOM + inline SVG, no libraries.
   ========================================================================= */
(function () {
  "use strict";
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hl = (sql) => window.SQLM_highlight(sql);
  const sqlBox = (sql) => `<div class="codebox viz-sql"><pre class="sql"><code>${hl(sql)}</code></pre></div>`;

  // generic table: cols = [names], rows = [[...]], opts.rowClass(i,row) / opts.cellClass(i,j,row) / opts.rowAttr(i,row)
  function table(caption, cols, rows, opts = {}) {
    const head = `<tr>${cols.map((c, j) => `<th class="${opts.headClass ? opts.headClass(j) : ""}">${esc(c)}</th>`).join("")}</tr>`;
    const body = rows.map((r, i) => `<tr class="${opts.rowClass ? opts.rowClass(i, r) : ""}" ${opts.rowAttr ? opts.rowAttr(i, r) : ""}>${
      r.map((v, j) => {
        const cls = (opts.cellClass ? opts.cellClass(i, j, r) : "") + (v === null ? " null" : "");
        const attr = opts.cellAttr ? opts.cellAttr(i, j, r) : "";
        return `<td class="${cls}" ${attr}>${v === null ? "NULL" : esc(v)}</td>`;
      }).join("")}</tr>`).join("");
    return `<div class="vt-wrap">${caption ? `<div class="vt-caption">${esc(caption)}</div>` : ""}<table class="vt"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
  }
  function seg(name, options, current) {
    return `<div class="seg" data-seg="${name}">${options.map(([v, t]) =>
      `<button data-v="${esc(v)}" class="${String(v) === String(current) ? "on" : ""}">${esc(t)}</button>`).join("")}</div>`;
  }
  function onSeg(el, name, fn) {
    el.addEventListener("click", (e) => {
      const b = e.target.closest(`[data-seg="${name}"] button`);
      if (b) fn(b.dataset.v);
    });
  }

  const V = [];
  let vennSeq = 0;
  const dialect = () => (window.SQLM_dialect ? window.SQLM_dialect() : "auto");
  const DNAME = { mysql: "MySQL", postgres: "PostgreSQL", sqlserver: "SQL Server" };

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-order", title: "Logical query execution order",
    blurb: "You write `SELECT` first, but it runs fifth. Click any clause to see where it really runs and what that means for you.",
    render(el) {
      const C = [
        { k: "SELECT …", w: 1, r: 5, d: "Computes the output columns, aliases and <b>window functions</b>. Because it runs after WHERE/GROUP BY/HAVING, you can't filter on a window function in the same query; wrap it in a CTE." },
        { k: "DISTINCT", w: 2, r: 6, d: "Removes duplicate output rows, after SELECT has built them." },
        { k: "FROM / JOIN", w: 3, r: 1, d: "Builds the working set of rows: reads the tables and combines them. Join conditions in <b>ON</b> are applied here (this is why a filter in ON vs WHERE behaves differently with LEFT JOIN)." },
        { k: "WHERE", w: 4, r: 2, d: "Filters individual <b>rows</b>. Aggregates don't exist yet → no COUNT/SUM here. SELECT aliases don't exist yet either." },
        { k: "GROUP BY", w: 5, r: 3, d: "Collapses rows into groups: one output row per distinct key." },
        { k: "HAVING", w: 6, r: 4, d: "Filters <b>groups</b>, so aggregates are allowed: HAVING COUNT(*) >= 5." },
        { k: "ORDER BY", w: 7, r: 7, d: "Sorts the final rows. Runs after SELECT, so <b>aliases work here</b>." },
        { k: "LIMIT / OFFSET", w: 8, r: 8, d: "Keeps a slice of the sorted rows. Always pair with ORDER BY for deterministic results." },
      ];
      let sel = 0;
      const draw = () => {
        const list = (key) => C.slice().sort((a, b) => a[key] - b[key]).map((c) =>
          `<button class="order-step ${C.indexOf(c) === sel ? "on" : ""}" data-i="${C.indexOf(c)}"><span class="n">${c[key]}</span>${esc(c.k)}</button>`).join("");
        el.innerHTML = `
          <div class="order-cols">
            <div><div class="mini-label" style="margin-bottom:6px">How you write it</div><div class="order-list">${list("w")}</div></div>
            <div><div class="mini-label" style="margin-bottom:6px">How the engine runs it</div><div class="order-list">${list("r")}</div></div>
          </div>
          <div class="viz-explain"><b>${esc(C[sel].k)}</b>: written ${C[sel].w}${["st","nd","rd"][C[sel].w-1]||"th"}, runs ${C[sel].r}${["st","nd","rd"][C[sel].r-1]||"th"}. ${C[sel].d}</div>`;
      };
      el.addEventListener("click", (e) => { const b = e.target.closest(".order-step"); if (b) { sel = +b.dataset.i; draw(); } });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-joins", title: "JOIN types, row by row",
    blurb: "Same two tables, different joins. Watch which rows survive and where NULLs appear. Order 104 points to customer 5, who doesn't exist; Ben and Dee have no orders.",
    render(el) {
      const cust = [[1, "Ana"], [2, "Ben"], [3, "Cy"], [4, "Dee"]];
      const ord = [[101, 1, 30], [102, 1, 45], [103, 3, 20], [104, 5, 60]];
      const SQL = {
        inner: "SELECT c.id, c.name, o.order_id, o.customer_id, o.amount\nFROM customers c\nINNER JOIN orders o ON o.customer_id = c.id;",
        left: "SELECT c.id, c.name, o.order_id, o.customer_id, o.amount\nFROM customers c\nLEFT JOIN orders o ON o.customer_id = c.id;",
        right: "SELECT c.id, c.name, o.order_id, o.customer_id, o.amount\nFROM customers c\nRIGHT JOIN orders o ON o.customer_id = c.id;",
        full: "SELECT c.id, c.name, o.order_id, o.customer_id, o.amount\nFROM customers c\nFULL OUTER JOIN orders o ON o.customer_id = c.id;   -- PostgreSQL\n-- MySQL: LEFT JOIN ... UNION ... RIGHT JOIN ...",
        anti: "-- customers with NO orders\nSELECT c.id, c.name\nFROM customers c\nLEFT JOIN orders o ON o.customer_id = c.id\nWHERE o.order_id IS NULL;",
        semi: "-- customers with AT LEAST ONE order (no duplicates!)\nSELECT c.id, c.name\nFROM customers c\nWHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);",
        cross: "SELECT c.id, c.name, o.order_id, o.customer_id, o.amount\nFROM customers c\nCROSS JOIN orders o;    -- 4 × 4 = 16 rows, no ON",
      };
      const NOTE = {
        inner: "Only pairs that match on both sides. Ana appears twice (2 orders): joins can <b>multiply rows</b>.",
        left: "Every customer is kept. No match → right-side columns are NULL (Ben, Dee).",
        right: "Every order is kept. Order 104 has no customer → left-side columns are NULL.",
        full: "Everything from both sides; NULLs fill the gaps on either side.",
        anti: "LEFT JOIN, then keep rows where the right side is NULL = 'customers who never ordered'.",
        semi: "EXISTS keeps each customer once, no matter how many orders. Compare with INNER JOIN where Ana appears twice.",
        cross: "Every combination. Used to build a full grid (students × subjects) before LEFT JOINing facts.",
      };
      const regions = { inner: ["b"], left: ["l", "b"], right: ["b", "r"], full: ["l", "b", "r"], anti: ["l"], semi: ["b"], cross: [] };
      let mode = "left";
      function rows(m) {
        const out = [];
        const match = (c) => ord.filter((o) => o[1] === c[0]);
        if (m === "cross") { cust.forEach((c) => ord.forEach((o) => out.push([...c, ...o]))); return out; }
        if (m === "anti") return cust.filter((c) => !match(c).length).map((c) => [...c]);
        if (m === "semi") return cust.filter((c) => match(c).length).map((c) => [...c]);
        cust.forEach((c) => {
          const ms = match(c);
          if (ms.length) ms.forEach((o) => out.push([...c, ...o]));
          else if (m === "left" || m === "full") out.push([...c, null, null, null]);
        });
        if (m === "right" || m === "full") ord.forEach((o) => { if (!cust.some((c) => c[0] === o[1])) out.push([null, null, ...o]); });
        return out;
      }
      const uid = "vj" + (++vennSeq);   // unique ids: several copies can be on one page
      const venn = (on) => `
        <svg class="venn" viewBox="0 0 240 170" role="img" aria-label="Venn diagram">
          <defs>
            <mask id="${uid}L"><rect width="240" height="170" fill="white"/><circle cx="148" cy="78" r="62" fill="black"/></mask>
            <mask id="${uid}R"><rect width="240" height="170" fill="white"/><circle cx="92" cy="78" r="62" fill="black"/></mask>
            <clipPath id="${uid}B"><circle cx="148" cy="78" r="62"/></clipPath>
          </defs>
          <circle class="fill ${on.includes("l") ? "on" : ""}" cx="92" cy="78" r="62" mask="url(#${uid}L)"/>
          <circle class="fill ${on.includes("r") ? "on" : ""}" cx="148" cy="78" r="62" mask="url(#${uid}R)"/>
          <circle class="fill ${on.includes("b") ? "on" : ""}" cx="92" cy="78" r="62" clip-path="url(#${uid}B)"/>
          ${mode === "cross" ? `<rect x="30" y="16" width="180" height="124" rx="10" class="fill on" style="opacity:.25"/>` : ""}
          <circle class="c" cx="92" cy="78" r="62"/><circle class="c" cx="148" cy="78" r="62"/>
          <text x="52" y="164">customers</text><text x="150" y="164">orders</text>
        </svg>`;
      const draw = () => {
        const r = rows(mode);
        const cols = (mode === "anti" || mode === "semi") ? ["c.id", "c.name"] : ["c.id", "c.name", "o.order_id", "o.customer_id", "o.amount"];
        el.innerHTML = `
          <div class="viz-controls">${seg("join", [["inner", "INNER"], ["left", "LEFT"], ["right", "RIGHT"], ["full", "FULL OUTER"], ["anti", "ANTI (no match)"], ["semi", "SEMI (EXISTS)"], ["cross", "CROSS"]], mode)}</div>
          <div class="viz-grid">
            <div>${table("customers", ["id", "name"], cust)}<div style="height:10px"></div>${table("orders", ["order_id", "customer_id", "amount"], ord)}</div>
            <div style="display:grid;place-items:center">${venn(regions[mode])}</div>
            <div>${table(`result (${r.length} rows)`, cols, r, { rowClass: (i, row) => row.includes(null) ? "hl" : "" })}</div>
          </div>
          <div class="viz-explain">${NOTE[mode]}</div>
          ${sqlBox(SQL[mode])}`;
      };
      onSeg(el, "join", (v) => { mode = v; draw(); });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-groupby", title: "GROUP BY, WHERE vs HAVING",
    blurb: "WHERE removes <b>rows</b> before grouping; HAVING removes <b>groups</b> after aggregating. Toggle each and watch what changes.",
    render(el) {
      const data = [["Math", "Ann", 80], ["Art", "Dia", 70], ["Bio", "Fay", 55], ["Math", "Bo", 45], ["Bio", "Gus", 60],
                    ["Art", "Eve", 85], ["Bio", "Hal", 75], ["Math", "Cid", 90], ["Bio", "Ivy", 95]];
      const color = { Math: "g1", Art: "g2", Bio: "g3" };
      let useWhere = false, useHaving = false;
      const draw = () => {
        const kept = data.map((r) => !useWhere || r[2] >= 60);
        const groups = {};
        data.forEach((r, i) => { if (kept[i]) (groups[r[0]] = groups[r[0]] || []).push(r[2]); });
        const g = Object.keys(groups).sort().map((k) => [k, groups[k].length, (groups[k].reduce((a, b) => a + b, 0) / groups[k].length).toFixed(1)]);
        const sql = `SELECT class, COUNT(*) AS n, AVG(score) AS avg_score\nFROM scores\n${useWhere ? "WHERE score >= 60            -- row filter\n" : ""}GROUP BY class${useHaving ? "\nHAVING COUNT(*) >= 3          -- group filter" : ""};`;
        el.innerHTML = `
          <div class="viz-controls">
            <label class="toggle"><input type="checkbox" data-t="w" ${useWhere ? "checked" : ""}> WHERE score &gt;= 60</label>
            <label class="toggle"><input type="checkbox" data-t="h" ${useHaving ? "checked" : ""}> HAVING COUNT(*) &gt;= 3</label>
          </div>
          <div class="viz-grid" style="grid-template-columns: minmax(200px,1fr) 40px minmax(200px,1fr)">
            ${table("scores (input rows)", ["class", "student", "score"], data, {
              rowClass: (i) => kept[i] ? "" : "dim", cellClass: (i, j, r) => j === 0 ? color[r[0]] : "" })}
            <div class="arrow">→</div>
            ${table("result (one row per group)", ["class", "n", "avg_score"], g, {
              rowClass: (i, r) => useHaving && r[1] < 3 ? "dim" : "", cellClass: (i, j, r) => j === 0 ? color[r[0]] : "" })}
          </div>
          <div class="viz-explain">${useWhere ? "WHERE dropped Bo (45) and Fay (55) <i>before</i> grouping, so counts and averages changed. " : ""}${useHaving ? "HAVING dropped the faded groups <i>after</i> counting. It can see COUNT(*); WHERE can't." : (useWhere ? "" : "Each colour becomes one output row. Turn on the filters to compare.")}</div>
          ${sqlBox(sql)}`;
      };
      el.addEventListener("change", (e) => {
        if (e.target.dataset.t === "w") useWhere = e.target.checked;
        if (e.target.dataset.t === "h") useHaving = e.target.checked;
        draw();
      });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-rank", title: "ROW_NUMBER vs RANK vs DENSE_RANK",
    blurb: "Same ordering, three ways to number ties. Use the Top-N slider to see which rows `WHERE rank_col <= N` would keep, and turn on PARTITION BY to restart numbering per department.",
    render(el) {
      let data = [["Ana", "Eng", 100], ["Ben", "Eng", 90], ["Cy", "Sales", 90], ["Dee", "Eng", 90], ["Eli", "Sales", 80], ["Fay", "Sales", 80], ["Gus", "Eng", 70], ["Hal", "Sales", 60]];
      let topN = 2, part = false;
      const compute = () => {
        const rows = data.slice().sort((a, b) => (part ? a[1].localeCompare(b[1]) : 0) || b[2] - a[2] || a[0].localeCompare(b[0]));
        let key = null, rn = 0, rk = 0, dr = 0, prev = null;
        return rows.map((r) => {
          if (part && r[1] !== key) { key = r[1]; rn = 0; rk = 0; dr = 0; prev = null; }
          rn++;
          if (r[2] !== prev) { rk = rn; dr++; prev = r[2]; }
          return [r[0], r[1], r[2], rn, rk, dr];
        });
      };
      const draw = () => {
        const rows = compute();
        const counts = [3, 4, 5].map((j) => rows.filter((r) => r[j] <= topN).length);
        const over = part ? "PARTITION BY dept ORDER BY salary DESC" : "ORDER BY salary DESC";
        el.innerHTML = `
          <div class="viz-controls">
            <span class="mini-label">Top N</span><input type="range" aria-label="Top N" min="1" max="5" value="${topN}" data-r="n"><b>${topN}</b>
            <label class="toggle"><input type="checkbox" data-p ${part ? "checked" : ""}> PARTITION BY dept</label>
            <button class="btn small" data-shuffle>Random salaries</button>
          </div>
          ${table("", ["name", "dept", "salary", "ROW_NUMBER()", "RANK()", "DENSE_RANK()"], rows, {
            cellClass: (i, j, r) => (j >= 3 && r[j] <= topN ? "hl" : "") + (j === 1 && part ? (r[1] === "Eng" ? " g1" : " g4") : ""),
          })}
          <div class="stat-row">
            <div class="stat">ROW_NUMBER ≤ ${topN}<b>${counts[0]} rows</b>exactly N per group, ties cut arbitrarily</div>
            <div class="stat">RANK ≤ ${topN}<b>${counts[1]} rows</b>ties share a rank, then a gap (1,2,2,4)</div>
            <div class="stat">DENSE_RANK ≤ ${topN}<b>${counts[2]} rows</b>top N <i>distinct values</i> (1,2,2,3)</div>
          </div>
          ${sqlBox(`SELECT name, dept, salary,\n       ROW_NUMBER() OVER (${over}) AS rn,\n       RANK()       OVER (${over}) AS rnk,\n       DENSE_RANK() OVER (${over}) AS drnk\nFROM employees;`)}`;
      };
      el.addEventListener("input", (e) => { if (e.target.dataset.r === "n") { topN = +e.target.value; draw(); } });
      el.addEventListener("change", (e) => { if ("p" in e.target.dataset) { part = e.target.checked; draw(); } });
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-shuffle]")) {
          const pool = [60, 70, 80, 80, 90, 90, 100, 100];
          data = data.map((r) => [r[0], r[1], pool[Math.floor(Math.random() * pool.length)]]);
          draw();
        }
      });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-frame", title: "Window frames: running totals & rolling averages",
    blurb: "A frame decides which neighbouring rows the window function sees for the <b>current row</b> (red). Drag the slider to move the current row; switch frames to compare.",
    render(el) {
      const vals = [5, 3, 8, 6, 2, 9, 4, 7, 5, 6];
      const F = {
        r2: { t: "ROWS BETWEEN 2 PRECEDING AND CURRENT ROW", f: (i) => [i - 2, i], n: "3-row rolling window (Twitter rolling average)" },
        run: { t: "ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW", f: (i) => [0, i], n: "Running total: the default when you write only ORDER BY (Last Person to Fit in the Bus)" },
        c1: { t: "ROWS BETWEEN 1 PRECEDING AND 1 FOLLOWING", f: (i) => [i - 1, i + 1], n: "Centered window: smoothing" },
        r6: { t: "ROWS BETWEEN 6 PRECEDING AND CURRENT ROW", f: (i) => [i - 6, i], n: "7-day window (Restaurant Growth); first 6 rows are incomplete" },
        all: { t: "(empty OVER ())", f: () => [0, vals.length - 1], n: "Whole partition: every row sees the grand total (use for % of total)" },
      };
      let fk = "r2", cur = 5;
      const range = (i) => { const [a, b] = F[fk].f(i); return [Math.max(0, a), Math.min(vals.length - 1, b)]; };
      const agg = (i) => { const [a, b] = range(i); const s = vals.slice(a, b + 1); const sum = s.reduce((x, y) => x + y, 0); return [s.length, sum, (sum / s.length).toFixed(2)]; };
      const draw = () => {
        const [a, b] = range(cur), [cnt, sum, avg] = agg(cur);
        const W = 520, H = 150, bw = W / vals.length;
        const bars = vals.map((v, i) => {
          const h = v * 12, x = i * bw + 6, y = H - 22 - h;
          const cls = i === cur ? "cur" : (i >= a && i <= b ? "in" : "");
          return `<rect class="bar ${cls}" x="${x}" y="${y}" width="${bw - 12}" height="${h}" rx="4"/>
                  <text class="val" x="${x + (bw - 12) / 2}" y="${y - 4}" text-anchor="middle">${v}</text>
                  <text x="${x + (bw - 12) / 2}" y="${H - 6}" text-anchor="middle">d${i + 1}</text>`;
        }).join("");
        const frameRect = `<rect x="${a * bw + 2}" y="4" width="${(b - a + 1) * bw - 4}" height="${H - 26}" rx="8" fill="none" stroke="var(--accent)" stroke-width="2" stroke-dasharray="5 4"/>`;
        const rows = vals.map((v, i) => { const [c, s, av] = agg(i); return ["d" + (i + 1), v, c, s, av]; });
        el.innerHTML = `
          <div class="viz-controls">${seg("frame", Object.keys(F).map((k) => [k, k === "r2" ? "2 PRECEDING" : k === "run" ? "UNBOUNDED PRECEDING" : k === "c1" ? "1 PREC + 1 FOLL" : k === "r6" ? "6 PRECEDING" : "OVER ()"]), fk)}</div>
          <div class="viz-controls"><span class="mini-label">Current row</span><input type="range" aria-label="Current row" min="0" max="${vals.length - 1}" value="${cur}" data-r="cur"><b>d${cur + 1}</b></div>
          <div class="viz-grid" style="grid-template-columns: minmax(280px, 1.4fr) minmax(240px, 1fr)">
            <div>
              <svg class="bars" viewBox="0 0 ${W} ${H}">${frameRect}${bars}</svg>
              <div class="stat-row">
                <div class="stat">rows in frame<b>${cnt}</b></div>
                <div class="stat">SUM() OVER<b>${sum}</b></div>
                <div class="stat">AVG() OVER<b>${avg}</b></div>
              </div>
            </div>
            ${table("", ["day", "value", "frame rows", "SUM", "AVG"], rows, { rowClass: (i) => i === cur ? "hl" : "" })}
          </div>
          <div class="viz-explain"><b>${esc(F[fk].t)}</b>: ${esc(F[fk].n)}.</div>
          ${sqlBox(`SELECT day, value,\n       SUM(value) OVER w AS frame_sum,\n       AVG(value) OVER w AS frame_avg\nFROM daily\nWINDOW w AS (${fk === "all" ? "" : "ORDER BY day " + F[fk].t});`)}`;
      };
      onSeg(el, "frame", (v) => { fk = v; draw(); });
      el.addEventListener("input", (e) => { if (e.target.dataset.r === "cur") { cur = +e.target.value; draw(); } });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-laglead", title: "LAG / LEAD: looking at neighbour rows",
    blurb: "LAG pulls a value from N rows <b>before</b>, LEAD from N rows <b>after</b>, within the same ordered partition. Click a row to see where its values come from.",
    render(el) {
      const data = [["2024-01", 100], ["2024-02", 120], ["2024-03", 90], ["2024-04", 135], ["2024-05", 135], ["2024-06", 162]];
      let n = 1, sel = 3;
      const draw = () => {
        const rows = data.map((r, i) => {
          const lag = i - n >= 0 ? data[i - n][1] : null;
          const lead = i + n < data.length ? data[i + n][1] : null;
          const diff = lag === null ? null : r[1] - lag;
          const g = lag === null ? null : (100 * (r[1] - lag) / lag).toFixed(1) + "%";
          return [r[0], r[1], lag, lead, diff, g];
        });
        el.innerHTML = `
          <div class="viz-controls"><span class="mini-label">Offset N</span>${seg("n", [[1, "1"], [2, "2"], [3, "3"]], n)}</div>
          ${table("", ["month", "revenue", `LAG(revenue, ${n})`, `LEAD(revenue, ${n})`, "revenue - LAG", "growth %"], rows, {
            rowAttr: (i) => `data-row="${i}" style="cursor:pointer"`,
            rowClass: (i) => i === sel ? "hl" : "",
            cellClass: (i, j) => (j === 1 && (i === sel - n)) ? "g4" : (j === 1 && i === sel + n) ? "g3" : (j === 2 && i === sel) ? "g4" : (j === 3 && i === sel) ? "g3" : "",
          })}
          <div class="viz-explain">Row <b>${data[sel][0]}</b>: LAG reads the pink cell ${sel - n >= 0 ? `(${data[sel - n][0]})` : "(none → NULL)"}, LEAD reads the green cell ${sel + n < data.length ? `(${data[sel + n][0]})` : "(none → NULL)"}. The first ${n} row(s) have no previous value, so growth is NULL. Use <code>LAG(col, n, default)</code> to replace it.</div>
          ${sqlBox(`SELECT month, revenue,\n       LAG(revenue, ${n})  OVER (ORDER BY month) AS prev_rev,\n       LEAD(revenue, ${n}) OVER (ORDER BY month) AS next_rev,\n       ROUND(100.0 * (revenue - LAG(revenue, ${n}) OVER (ORDER BY month))\n             / LAG(revenue, ${n}) OVER (ORDER BY month), 1) AS growth_pct\nFROM monthly_revenue;`)}`;
      };
      onSeg(el, "n", (v) => { n = +v; draw(); });
      el.addEventListener("click", (e) => { const tr = e.target.closest("tr[data-row]"); if (tr) { sel = +tr.dataset.row; draw(); } });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-islands", title: "Gaps & islands: finding consecutive streaks",
    blurb: "Click days to toggle purchases. In a run of consecutive dates, <b>date − ROW_NUMBER()</b> stays constant, so that value labels each streak (island).",
    render(el) {
      const DAYS = 21;
      const on = new Set([1, 2, 3, 5, 6, 9, 10, 11, 12, 15, 18, 19, 20]);
      let minLen = 3;
      const fmt = (d) => new Date(2024, 5, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const draw = () => {
        const days = [...on].sort((a, b) => a - b);
        const rows = days.map((d, i) => ({ d, rn: i + 1, key: d - (i + 1) }));
        const islands = {};
        rows.forEach((r) => (islands[r.key] = islands[r.key] || []).push(r.d));
        const keys = Object.keys(islands).map(Number).sort((a, b) => a - b);
        const colorOf = (k) => "g" + ((keys.indexOf(k) % 6) + 1);
        const keyOfDay = Object.fromEntries(rows.map((r) => [r.d, r.key]));
        const cal = Array.from({ length: DAYS }, (_, i) => i + 1).map((d) => {
          const k = keyOfDay[d];
          const isOn = on.has(d);
          const streak = isOn && islands[k].length >= minLen;
          return `<button data-day="${d}" class="${isOn ? "on " + colorOf(k) : ""} ${streak ? "streak" : ""}" title="${fmt(d)}">${["S","M","T","W","T","F","S"][new Date(2024, 5, d).getDay()]}<b>${d}</b></button>`;
        }).join("");
        const tbl = rows.map((r) => [fmt(r.d), r.rn, fmt(r.key)]);
        const summary = keys.map((k) => {
          const a = islands[k];
          return `<span class="rchip ${colorOf(k)}" style="${a.length >= minLen ? "font-weight:700" : "opacity:.7"}">${fmt(a[0])}${a.length > 1 ? "–" + fmt(a[a.length - 1]) : ""}: ${a.length} day${a.length > 1 ? "s" : ""}</span>`;
        }).join(" ");
        el.innerHTML = `
          <div class="mini-label" style="margin-bottom:6px">June 2024 · purchase days (click to toggle)</div>
          <div class="cal">${cal}</div>
          <div class="viz-controls"><span class="mini-label">Streak length ≥</span>${seg("min", [[2, "2"], [3, "3"], [4, "4"], [5, "5"]], minLen)}</div>
          <div class="viz-grid" style="grid-template-columns: minmax(260px, 1fr) minmax(240px, 1fr)">
            ${table("", ["purchase_day", "ROW_NUMBER()", "day − rn  (island key)"], tbl, {
              cellClass: (i, j) => j === 2 ? colorOf(rows[i].key) : "" })}
            <div>
              <div class="mini-label" style="margin-bottom:6px">GROUP BY island key → streaks</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px">${summary || "<i>no days selected</i>"}</div>
              <div class="viz-explain">Streaks of ${minLen}+ days are outlined in green on the calendar: <b>${keys.filter((k) => islands[k].length >= minLen).length}</b> found. A gap makes ROW_NUMBER fall behind the date, so the key jumps and a new island starts.</div>
            </div>
          </div>
          ${sqlBox(`WITH days AS (\n  SELECT DISTINCT user_id, purchase_ts::date AS d FROM purchases\n),\ngrp AS (\n  SELECT user_id, d,\n         d - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY d)::int AS island\n  FROM days\n)\nSELECT user_id, MIN(d) AS streak_start, MAX(d) AS streak_end, COUNT(*) AS len\nFROM grp\nGROUP BY user_id, island\nHAVING COUNT(*) >= ${minLen};`)}`;
      };
      el.addEventListener("click", (e) => {
        const b = e.target.closest("[data-day]");
        if (b) { const d = +b.dataset.day; on.has(d) ? on.delete(d) : on.add(d); draw(); }
      });
      onSeg(el, "min", (v) => { minLen = +v; draw(); });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-pivot", title: "Pivot & unpivot",
    blurb: "Long ↔ wide. Pivot = GROUP BY the row key + one <code>SUM(CASE WHEN …)</code> per new column. Unpivot = one SELECT per column glued with <code>UNION ALL</code>. Hover a cell to see where it maps.",
    render(el) {
      const long = [[1, "Jan", 8000], [2, "Jan", 9000], [3, "Feb", 7000], [1, "Feb", 7000], [1, "Mar", 6000]];
      const months = ["Jan", "Feb", "Mar"];
      const ids = [1, 2, 3];
      const mc = { Jan: "g1", Feb: "g2", Mar: "g3" };
      let dir = "pivot";
      const wide = ids.map((id) => [id, ...months.map((m) => { const r = long.find((x) => x[0] === id && x[1] === m); return r ? r[2] : null; })]);
      const draw = () => {
        const L = table("department (long)", ["id", "month", "revenue"], long, {
          cellClass: (i, j, r) => j >= 1 ? mc[r[1]] : "", rowAttr: (i, r) => `data-k="${r[0]}|${r[1]}"` });
        const Wd = table("pivoted (wide)", ["id", "Jan_Revenue", "Feb_Revenue", "Mar_Revenue"], wide, {
          headClass: (j) => j ? mc[months[j - 1]] : "", cellAttr: (i, j, r) => j ? `data-k="${r[0]}|${months[j - 1]}"` : "" });
        const sqlP = `SELECT id,\n       SUM(CASE WHEN month = 'Jan' THEN revenue END) AS Jan_Revenue,\n       SUM(CASE WHEN month = 'Feb' THEN revenue END) AS Feb_Revenue,\n       SUM(CASE WHEN month = 'Mar' THEN revenue END) AS Mar_Revenue\nFROM department\nGROUP BY id;`;
        const sqlU = `SELECT id, 'Jan' AS month, Jan_Revenue AS revenue FROM wide WHERE Jan_Revenue IS NOT NULL\nUNION ALL\nSELECT id, 'Feb', Feb_Revenue FROM wide WHERE Feb_Revenue IS NOT NULL\nUNION ALL\nSELECT id, 'Mar', Mar_Revenue FROM wide WHERE Mar_Revenue IS NOT NULL;`;
        el.innerHTML = `
          <div class="viz-controls">${seg("dir", [["pivot", "Pivot: long → wide"], ["unpivot", "Unpivot: wide → long"]], dir)}</div>
          <div class="viz-grid" style="grid-template-columns: minmax(200px,1fr) 40px minmax(280px,1.3fr)">
            ${dir === "pivot" ? L : Wd}<div class="arrow">→</div>${dir === "pivot" ? Wd : L}
          </div>
          <div class="viz-explain">${dir === "pivot"
            ? "Each (id, month) row lands in one cell. Missing combinations become <b>NULL</b> (no ELSE in the CASE). Add ELSE 0 if zeros are wanted."
            : "Each non-NULL cell becomes one row. The <b>WHERE … IS NOT NULL</b> drops empty cells (LC 1795)."}</div>
          ${sqlBox(dir === "pivot" ? sqlP : sqlU)}`;
      };
      el.addEventListener("mouseover", (e) => {
        const c = e.target.closest("[data-k]");
        el.querySelectorAll(".pv-hl").forEach((x) => x.classList.remove("pv-hl", "hl"));
        if (c) el.querySelectorAll(`[data-k="${c.dataset.k}"]`).forEach((x) => x.classList.add("pv-hl", "hl"));
      });
      onSeg(el, "dir", (v) => { dir = v; draw(); });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-recursive", title: "Recursive CTE: walking an org chart",
    blurb: "A recursive CTE runs its anchor once, then repeats the recursive part using <b>only the rows added in the previous iteration</b>, until no new rows appear. Step through it.",
    render(el) {
      const emp = [[1, "Maya", null], [2, "Raj", 1], [3, "Sara", 1], [4, "Lena", 2], [5, "Tom", 2], [6, "Omar", 3], [7, "Kim", 3], [8, "Ivy", 5]];
      const pos = { 1: [320, 30], 2: [180, 100], 3: [460, 100], 4: [110, 170], 5: [250, 170], 6: [400, 170], 7: [530, 170], 8: [250, 240] };
      // iterations
      const iters = [];
      let frontier = emp.filter((e) => e[2] === null).map((e) => [...e, 1]);
      while (frontier.length) {
        iters.push(frontier);
        const ids = new Set(frontier.map((f) => f[0]));
        const lvl = frontier[0][3] + 1;
        frontier = emp.filter((e) => ids.has(e[2])).map((e) => [...e, lvl]);
      }
      let step = 0; // number of iterations shown (0..iters.length) ; iters.length+1 = "stopped"
      const draw = () => {
        const shown = iters.slice(0, step).flat();
        const shownIds = new Set(shown.map((r) => r[0]));
        const newIds = new Set(step > 0 && step <= iters.length ? iters[step - 1].map((r) => r[0]) : []);
        const lines = emp.filter((e) => e[2]).map((e) => {
          const [x1, y1] = pos[e[2]], [x2, y2] = pos[e[0]];
          return `<line x1="${x1}" y1="${y1 + 14}" x2="${x2}" y2="${y2 - 14}" class="${shownIds.has(e[0]) ? "on" : ""}"/>`;
        }).join("");
        const nodes = emp.map((e) => {
          const [x, y] = pos[e[0]];
          return `<g class="${shownIds.has(e[0]) ? "on" : ""} ${newIds.has(e[0]) ? "new" : ""}"><rect x="${x - 44}" y="${y - 16}" width="88" height="32"/><text x="${x}" y="${y - 1}">${e[1]}</text><text class="sub" x="${x}" y="${y + 11}">id ${e[0]} · mgr ${e[2] ?? "–"}</text></g>`;
        }).join("");
        let msg;
        if (step === 0) msg = "Nothing has run yet. Press <b>Step</b> to run the anchor query.";
        else if (step === 1) msg = "<b>Anchor</b>: <code>WHERE manager_id IS NULL</code> → Maya, level 1.";
        else if (step <= iters.length) msg = `<b>Iteration ${step - 1}</b>: join employees to the ${iters[step - 2].length} row(s) added last time → ${iters[step - 1].length} new row(s) at level ${step}.`;
        else msg = "<b>Done</b>: the recursive step returned 0 rows (nobody reports to Ivy), so recursion stops and all rows are UNIONed.";
        el.innerHTML = `
          <div class="viz-controls">
            <button class="btn primary small" data-a="step" ${step > iters.length ? "disabled" : ""}>Step ▶</button>
            <button class="btn small" data-a="all">Run all</button>
            <button class="btn small ghost" data-a="reset">Reset</button>
          </div>
          <div class="viz-grid" style="grid-template-columns: minmax(300px, 1.5fr) minmax(220px, 1fr)">
            <svg class="tree" viewBox="0 0 640 270">${lines}${nodes}</svg>
            ${table("org (CTE result so far)", ["id", "name", "manager_id", "lvl"], shown, { rowClass: (i, r) => newIds.has(r[0]) ? "hl" : "" })}
          </div>
          <div class="viz-explain">${msg}</div>
          ${sqlBox(`WITH RECURSIVE org AS (\n  SELECT id, name, manager_id, 1 AS lvl        -- anchor (runs once)\n  FROM employees\n  WHERE manager_id IS NULL\n  UNION ALL\n  SELECT e.id, e.name, e.manager_id, o.lvl + 1 -- recursive step\n  FROM employees e\n  JOIN org o ON e.manager_id = o.id           -- o = rows from the previous iteration\n)\nSELECT * FROM org ORDER BY lvl, id;`)}`;
      };
      el.addEventListener("click", (e) => {
        const b = e.target.closest("[data-a]"); if (!b) return;
        if (b.dataset.a === "step") step = Math.min(step + 1, iters.length + 1);
        if (b.dataset.a === "all") step = iters.length + 1;
        if (b.dataset.a === "reset") step = 0;
        draw();
      });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-null", title: "NULL and three-valued logic",
    blurb: "SQL conditions can be TRUE, FALSE or <b>UNKNOWN</b>. WHERE keeps only TRUE rows, so anything compared with NULL silently disappears. Pick a condition and see which rows survive.",
    render(el) {
      const T = "TRUE", F = "FALSE", U = "UNKNOWN";
      const NOT = (a) => a === U ? U : a === T ? F : T;
      const OR = (a, b) => a === T || b === T ? T : (a === U || b === U ? U : F);
      const AND = (a, b) => a === F || b === F ? F : (a === U || b === U ? U : T);
      const eq = (x, y) => x === null || y === null ? U : (x === y ? T : F);
      const rows = [[1, "Will", null], [2, "Jane", null], [3, "Alex", 2], [4, "Bill", null], [5, "Zack", 1], [6, "Mark", 2]];
      const C = {
        ne: { t: "referee_id <> 2", f: (r) => NOT(eq(r, 2)), n: "Looks right, but the 3 NULL rows evaluate to UNKNOWN and vanish. (LC 584 trap)" },
        fix: { t: "referee_id <> 2 OR referee_id IS NULL", f: (r) => OR(NOT(eq(r, 2)), r === null ? T : F), n: "Correct: explicitly keep the NULLs." },
        coal: { t: "COALESCE(referee_id, 0) <> 2", f: (r) => NOT(eq(r === null ? 0 : r, 2)), n: "Also correct: replace NULL with a value that can't match." },
        eqnull: { t: "referee_id = NULL", f: (r) => eq(r, null), n: "Always UNKNOWN, returns nothing. Use IS NULL." },
        isnull: { t: "referee_id IS NULL", f: (r) => r === null ? T : F, n: "IS NULL / IS NOT NULL are the only safe NULL tests (never UNKNOWN)." },
        notin: { t: "referee_id NOT IN (2, NULL)", f: (r) => NOT(OR(eq(r, 2), eq(r, null))), n: "NOT IN with a NULL in the list can never be TRUE, so the result is empty. That's why NOT EXISTS is safer than NOT IN (subquery)." },
      };
      let ck = "ne";
      const tv = (v) => `<span class="tv-${v[0]}">${v}</span>`;
      const vals = [T, F, U];
      const draw = () => {
        const res = rows.map((r) => C[ck].f(r[2]));
        const truth = (op) => `<table class="vt"><thead><tr><th>${op}</th>${vals.map((v) => `<th>${tv(v)}</th>`).join("")}</tr></thead><tbody>${
          vals.map((a) => `<tr><th>${tv(a)}</th>${vals.map((b) => `<td>${tv(op === "AND" ? AND(a, b) : OR(a, b))}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
        el.innerHTML = `
          <div class="viz-controls">${seg("cond", Object.keys(C).map((k) => [k, C[k].t]), ck)}</div>
          <div class="viz-grid" style="grid-template-columns: minmax(280px,1.3fr) minmax(200px,1fr) minmax(200px,1fr)">
            <div class="vt-wrap"><div class="vt-caption">customer · WHERE ${esc(C[ck].t)}</div>
              <table class="vt"><thead><tr><th>id</th><th>name</th><th>referee_id</th><th>condition</th><th>kept?</th></tr></thead><tbody>
              ${rows.map((r, i) => `<tr class="${res[i] === T ? "" : "dim"}"><td>${r[0]}</td><td>${r[1]}</td><td class="${r[2] === null ? "null" : ""}">${r[2] ?? "NULL"}</td><td>${tv(res[i])}</td><td>${res[i] === T ? "✓" : "✗"}</td></tr>`).join("")}
              </tbody></table></div>
            <div><div class="vt-caption">AND</div>${truth("AND")}</div>
            <div><div class="vt-caption">OR</div>${truth("OR")}<div class="vt-caption" style="margin-top:8px">NOT UNKNOWN = ${tv(U)}</div></div>
          </div>
          <div class="viz-explain"><b>${res.filter((x) => x === T).length} of ${rows.length}</b> rows kept. ${esc(C[ck].n)}</div>`;
      };
      onSeg(el, "cond", (v) => { ck = v; draw(); });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-condagg", title: "Conditional aggregation: many counters in one pass",
    blurb: "Each row is turned into small numbers by `CASE` (1/0, or the amount), then `SUM` adds them up per group. Pick a syntax: they all compute the same thing.",
    render(el) {
      const data = [[121, "US", "approved", 1000], [122, "US", "declined", 2000], [123, "US", "approved", 2000], [124, "DE", "approved", 2000], [125, "DE", "declined", 500], [126, "DE", "approved", 300]];
      const SYN = {
        case: ["Portable CASE", "SUM(CASE WHEN state = 'approved' THEN 1 ELSE 0 END)      AS approved_count,\n       SUM(CASE WHEN state = 'approved' THEN amount ELSE 0 END) AS approved_amount"],
        filter: ["PostgreSQL FILTER", "COUNT(*)    FILTER (WHERE state = 'approved') AS approved_count,\n       SUM(amount) FILTER (WHERE state = 'approved') AS approved_amount"],
        bool: ["MySQL boolean", "SUM(state = 'approved')                     AS approved_count,   -- TRUE = 1\n       SUM(IF(state = 'approved', amount, 0))      AS approved_amount"],
        iif: ["SQL Server IIF", "SUM(IIF(state = 'approved', 1, 0))          AS approved_count,\n       SUM(IIF(state = 'approved', amount, 0))     AS approved_amount"],
      };
      const d = dialect();
      let syn = d === "postgres" ? "filter" : d === "mysql" ? "bool" : d === "sqlserver" ? "iif" : "case";
      let pick = null;
      const color = { US: "g1", DE: "g2" };
      const draw = () => {
        const rows = data.map((r) => [...r, r[2] === "approved" ? 1 : 0, r[2] === "approved" ? r[3] : 0]);
        const out = ["DE", "US"].map((c) => {
          const g = rows.filter((r) => r[1] === c);
          return [c, g.length, g.reduce((a, r) => a + r[4], 0), g.reduce((a, r) => a + r[3], 0), g.reduce((a, r) => a + r[5], 0)];
        });
        el.innerHTML = `
          <div class="viz-controls">${seg("syn", Object.keys(SYN).map((k) => [k, SYN[k][0]]), syn)}</div>
          <div class="viz-grid" style="grid-template-columns: minmax(300px,1.4fr) 40px minmax(260px,1fr)">
            ${table("transactions + what CASE produces per row", ["id", "country", "state", "amount", "→ count", "→ amount"], rows, {
              cellClass: (i, j, r) => (j === 1 ? color[r[1]] : "") + (j >= 4 ? (r[j] ? " hl-cell" : " dimcell") : ""),
              rowClass: (i, r) => (pick && r[1] !== pick ? "dim" : ""), rowAttr: (i, r) => `data-pick="${r[1]}" style="cursor:pointer"` })}
            <div class="arrow">→</div>
            ${table("GROUP BY country", ["country", "trans_count", "approved_count", "total", "approved_amount"], out, {
              cellClass: (i, j, r) => (j === 0 ? color[r[0]] : "") + (j === 2 || j === 4 ? " hl-cell" : ""), rowClass: (i, r) => (pick && r[0] !== pick ? "dim" : "") })}
          </div>
          <div class="viz-explain">${pick ? `Rows of <b>${pick}</b>: add up the highlighted columns and you get its output row.` : "Click a row to follow one country."} One scan of the table gives every metric; no self-join, no subquery per metric.</div>
          ${sqlBox(`SELECT country,\n       COUNT(*)    AS trans_count,\n       ${SYN[syn][1]}\nFROM transactions\nGROUP BY country;`)}`;
      };
      onSeg(el, "syn", (v) => { syn = v; draw(); });
      el.addEventListener("click", (e) => { const r = e.target.closest("[data-pick]"); if (r) { pick = pick === r.dataset.pick ? null : r.dataset.pick; draw(); } });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-rates", title: "Rates & division: the same SQL, three answers",
    blurb: "Integer division is the #1 silent bug in rate questions. Move the sliders and compare what each database returns for the same expression.",
    render(el) {
      let n = 1, d = 3;
      const fx = (x, k) => (Number.isFinite(x) ? x.toFixed(k) : "");
      // exact a / b with k decimals (rounded), like a database's NUMERIC division
      const exact = (a, b, k) => {
        let q = Math.floor(a / b), r = a % b, digs = "";
        for (let i = 0; i <= k; i++) { r *= 10; digs += Math.floor(r / b); r %= b; }
        let n = BigInt(String(q) + digs); n = (n + 5n) / 10n;
        const str = n.toString().padStart(k + 1, "0");
        return str.slice(0, -k) + "." + str.slice(-k);
      };
      const trunc = (x) => String(Math.trunc(x));
      const draw = () => {
        const z = d === 0;
        const ERR = '<span class="err">ERROR: division by zero</span>', NUL = '<span class="null">NULL</span>';
        const R = [
          ["n / d", z ? NUL : fx(n / d, 4), z ? ERR : trunc(n / d), z ? ERR : trunc(n / d), "Two integers: PostgreSQL and SQL Server throw away the fraction!"],
          ["n * 1.0 / d", z ? NUL : fx(n / d, 5), z ? ERR : exact(n, d, 20), z ? ERR : fx(n / d, 6), "Multiply by 1.0 first: decimal maths everywhere."],
          ["ROUND(100.0 * n / d, 2)", z ? NUL : fx(100 * n / d, 2), z ? ERR : fx(100 * n / d, 2), z ? ERR : fx(Math.round(10000 * n / d) / 100, 6), "SQL Server keeps the scale: 33.330000 (same value)."],
          ["AVG(flag)  (n ones in d rows)", z ? NUL : fx(n / d, 4), z ? NUL : exact(n, d, 20), z ? NUL : trunc(n / d), "SQL Server: AVG of an INT column is an INT. Use AVG(flag * 1.0)."],
          ["n / NULLIF(d, 0)", z ? NUL : fx(n / d, 4), z ? NUL : trunc(n / d), z ? NUL : trunc(n / d), "NULLIF turns a zero denominator into NULL instead of an error."],
        ];
        const cur = dialect();
        const col = { mysql: 1, postgres: 2, sqlserver: 3 }[cur];
        el.innerHTML = `
          <div class="viz-controls">
            <label class="mini-label">n = <b>${n}</b> <input type="range" min="0" max="10" value="${n}" data-r="n"></label>
            <label class="mini-label">d = <b>${d}</b> <input type="range" min="0" max="10" value="${d}" data-r="d"></label>
          </div>
          <div class="vt-wrap"><table class="vt rates"><thead><tr><th>expression (n, d are INT)</th><th class="${col === 1 ? "cur" : ""}">MySQL</th><th class="${col === 2 ? "cur" : ""}">PostgreSQL</th><th class="${col === 3 ? "cur" : ""}">SQL Server</th><th>why</th></tr></thead>
          <tbody>${R.map((r) => `<tr><td><code>${esc(r[0])}</code></td>${[1, 2, 3].map((j) => `<td class="${col === j ? "cur" : ""}">${r[j]}</td>`).join("")}<td class="why">${r[4]}</td></tr>`).join("")}</tbody></table></div>
          <div class="viz-explain">Rule of thumb that works in every dialect: <code>ROUND(100.0 * SUM(CASE WHEN … THEN 1 ELSE 0 END) / COUNT(*), 2)</code>.</div>`;
      };
      el.addEventListener("input", (e) => { if (e.target.dataset.r) { if (e.target.dataset.r === "n") n = +e.target.value; else d = +e.target.value; draw(); } });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-dml", title: "Writes: DELETE, UPDATE and triggers, before → after",
    blurb: "Write statements change the table instead of returning rows. Pick one and compare the table before and after; the SQL follows the dialect you selected at the top.",
    render(el) {
      const person = [[1, "john@example.com"], [2, "bob@example.com"], [3, "john@example.com"], [4, "amy@example.com"], [5, "bob@example.com"]];
      const salary = [[1, "A", "m", 2500], [2, "B", "f", 1500], [3, "C", "m", 5500], [4, "D", "f", 500]];
      let mode = "delete", emp = [[1, "Asha", 100000], [2, "Ben", 90000]], audit = [], lastAudit = -1, err = "";
      const D = () => { const x = dialect(); return x === "auto" ? "mysql" : x; };
      const SQL = {
        delete: {
          mysql: "DELETE p1\nFROM Person p1\nJOIN Person p2\n  ON p1.email = p2.email AND p1.id > p2.id;",
          postgres: "DELETE FROM Person p1\nUSING Person p2\nWHERE p1.email = p2.email AND p1.id > p2.id;",
          sqlserver: "WITH d AS (\n  SELECT *, ROW_NUMBER() OVER (PARTITION BY email ORDER BY id) AS rn\n  FROM Person\n)\nDELETE FROM d WHERE rn > 1;      -- delete through the CTE",
        },
        update: {
          mysql: "UPDATE Salary\nSET sex = CASE sex WHEN 'm' THEN 'f' ELSE 'm' END;",
          postgres: "UPDATE Salary\nSET sex = CASE sex WHEN 'm' THEN 'f' ELSE 'm' END;",
          sqlserver: "UPDATE Salary\nSET sex = IIF(sex = 'm', 'f', 'm');",
        },
        trigger: {
          mysql: "CREATE TRIGGER trg_salary_audit\nAFTER UPDATE ON employees\nFOR EACH ROW\nBEGIN\n  IF NOT (OLD.salary <=> NEW.salary) THEN\n    INSERT INTO salary_audit (emp_id, old_salary, new_salary)\n    VALUES (OLD.id, OLD.salary, NEW.salary);\n  END IF;\nEND;",
          postgres: "CREATE FUNCTION log_salary_change() RETURNS TRIGGER LANGUAGE plpgsql AS $$\nBEGIN\n  IF NEW.salary IS DISTINCT FROM OLD.salary THEN\n    INSERT INTO salary_audit (emp_id, old_salary, new_salary)\n    VALUES (OLD.id, OLD.salary, NEW.salary);\n  END IF;\n  RETURN NEW;\nEND; $$;\n\nCREATE TRIGGER trg_salary_audit AFTER UPDATE ON employees\nFOR EACH ROW EXECUTE FUNCTION log_salary_change();",
          sqlserver: "CREATE TRIGGER trg_salary_audit ON employees\nAFTER UPDATE AS\nBEGIN\n  SET NOCOUNT ON;              -- fires once per statement:\n  INSERT INTO salary_audit (emp_id, old_salary, new_salary)\n  SELECT d.id, d.salary, i.salary\n  FROM deleted d JOIN inserted i ON i.id = d.id\n  WHERE d.salary <> i.salary;\nEND;",
        },
      };
      const draw = () => {
        let left = "", right = "", note = "";
        if (mode === "delete") {
          const keep = person.map((r) => !person.some((o) => o[1] === r[1] && o[0] < r[0]));
          left = table("Person (before)", ["id", "email"], person, { rowClass: (i) => (keep[i] ? "" : "gone") });
          right = table("Person (after)", ["id", "email"], person.filter((_, i) => keep[i]));
          note = "Each row whose email already appears with a <b>smaller id</b> is deleted (struck out). Rows 3 and 5 go.";
        } else if (mode === "update") {
          left = table("Salary (before)", ["id", "name", "sex", "salary"], salary);
          right = table("Salary (after)", ["id", "name", "sex", "salary"], salary.map((r) => [r[0], r[1], r[2] === "m" ? "f" : "m", r[3]]), { cellClass: (i, j) => (j === 2 ? "changed" : "") });
          note = "One UPDATE, no temp table: the CASE is evaluated for every row using its <b>old</b> value.";
        } else {
          left = table("employees", ["id", "name", "salary"], emp) +
            `<div class="viz-controls" style="margin-top:8px"><button class="btn small primary" data-act="raise">UPDATE … salary * 1.1 WHERE id = 1</button>
             <button class="btn small" data-act="noop">UPDATE … salary = salary (no change)</button><button class="btn small ghost" data-act="bad">INSERT salary −5</button></div>`;
          right = table("salary_audit (written by the trigger)", ["audit_id", "emp_id", "old_salary", "new_salary"], audit, { rowClass: (i) => (i === lastAudit ? "added" : "") });
          note = err ? `<span class="err">${esc(err)}</span>` : "You only run the UPDATE; the trigger writes the audit row by itself. A no-op update logs nothing because the trigger compares old and new.";
        }
        el.innerHTML = `
          <div class="viz-controls">${seg("dml", [["delete", "DELETE duplicates"], ["update", "UPDATE with CASE"], ["trigger", "AFTER UPDATE trigger"]], mode)}
            <span class="mini-label">SQL shown in <b>${DNAME[D()]}</b></span></div>
          <div class="viz-grid" style="grid-template-columns: minmax(240px,1fr) 40px minmax(240px,1fr)">
            <div>${left}</div><div class="arrow">→</div><div>${right}</div>
          </div>
          <div class="viz-explain">${note}</div>
          ${sqlBox(SQL[mode][D()])}`;
      };
      onSeg(el, "dml", (v) => { mode = v; err = ""; draw(); });
      el.addEventListener("click", (e) => {
        const b = e.target.closest("[data-act]"); if (!b) return;
        err = "";
        if (b.dataset.act === "raise") { const old = emp[0][2]; emp = emp.map((r) => (r[0] === 1 ? [1, r[1], Math.round(r[2] * 1.1)] : r)); audit.push([audit.length + 1, 1, old, emp[0][2]]); lastAudit = audit.length - 1; }
        if (b.dataset.act === "noop") lastAudit = -1;
        if (b.dataset.act === "bad") err = "ERROR: salary cannot be negative  (the BEFORE INSERT / INSTEAD OF trigger rejected the row)";
        draw();
      });
      draw();
    }
  });

  /* ------------------------------------------------------------------ */
  V.push({
    id: "v-dates", title: "Date maths in MySQL, PostgreSQL and SQL Server",
    blurb: "Same question, three spellings. Change the dates and see the expression for each dialect and the value it returns. The column for the dialect you picked at the top is highlighted.",
    render(el) {
      let a = "2024-03-15", b = "2024-02-27", nd = 7;
      const D = (s) => new Date(s + "T00:00:00Z");
      const iso = (x) => x.toISOString().slice(0, 10);
      const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const draw = () => {
        const A = D(a), B = D(b);
        const add = new Date(A); add.setUTCDate(add.getUTCDate() + nd);
        const R = [
          ["Add N days", `DATE_ADD(a, INTERVAL ${nd} DAY)`, `a + INTERVAL '${nd} days'  /  a + ${nd}`, `DATEADD(day, ${nd}, a)`, iso(add)],
          ["Days between (a − b)", "DATEDIFF(a, b)", "a - b", "DATEDIFF(day, b, a)", String(Math.round((A - B) / 864e5))],
          ["First of month", "DATE_FORMAT(a, '%Y-%m-01')", "DATE_TRUNC('month', a)", "DATETRUNC(month, a)", `${a.slice(0, 7)}-01`],
          ["'YYYY-MM' label", "DATE_FORMAT(a, '%Y-%m')", "TO_CHAR(a, 'YYYY-MM')", "FORMAT(a, 'yyyy-MM')", a.slice(0, 7)],
          ["'Mon-YYYY' label", "DATE_FORMAT(a, '%b-%Y')", "TO_CHAR(a, 'Mon-YYYY')", "FORMAT(a, 'MMM-yyyy')", `${MON[A.getUTCMonth()]}-${A.getUTCFullYear()}`],
          ["Year / month number", "YEAR(a), MONTH(a)", "EXTRACT(YEAR FROM a), EXTRACT(MONTH FROM a)", "YEAR(a), MONTH(a)", `${A.getUTCFullYear()}, ${A.getUTCMonth() + 1}`],
          ["Same day last month", "a - INTERVAL 1 MONTH", "a - INTERVAL '1 month'", "DATEADD(month, -1, a)", (() => { const x = new Date(A); const day = x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() - 1); const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); x.setUTCDate(Math.min(day, last)); return iso(x); })()],
          ["Day of week", "DAYOFWEEK(a)  -- 1 = Sun", "EXTRACT(DOW FROM a)  -- 0 = Sun", "DATEPART(weekday, a)  -- 1 = Sun*", `${A.getUTCDay() + 1} / ${A.getUTCDay()} / ${A.getUTCDay() + 1}`],
        ];
        const col = { mysql: 1, postgres: 2, sqlserver: 3 }[dialect()];
        el.innerHTML = `
          <div class="viz-controls">
            <label class="mini-label">a <input type="date" value="${a}" data-d="a"></label>
            <label class="mini-label">b <input type="date" value="${b}" data-d="b"></label>
            <label class="mini-label">N = <b>${nd}</b> <input type="range" min="1" max="60" value="${nd}" data-d="n"></label>
          </div>
          <div class="vt-wrap"><table class="vt rates"><thead><tr><th>task</th><th class="${col === 1 ? "cur" : ""}">MySQL</th><th class="${col === 2 ? "cur" : ""}">PostgreSQL</th><th class="${col === 3 ? "cur" : ""}">SQL Server</th><th>result</th></tr></thead>
          <tbody>${R.map((r) => `<tr><td>${esc(r[0])}</td>${[1, 2, 3].map((j) => `<td class="${col === j ? "cur" : ""}"><code>${esc(r[j])}</code></td>`).join("")}<td><b>${esc(r[4])}</b></td></tr>`).join("")}</tbody></table></div>
          <div class="viz-explain">Careful with argument order: MySQL <code>DATEDIFF(later, earlier)</code> but SQL Server <code>DATEDIFF(day, earlier, later)</code>. *SQL Server's weekday numbering depends on <code>SET DATEFIRST</code>.</div>`;
      };
      el.addEventListener("input", (e) => {
        const k = e.target.dataset.d; if (!k) return;
        if (k === "a" && e.target.value) a = e.target.value;
        if (k === "b" && e.target.value) b = e.target.value;
        if (k === "n") nd = +e.target.value;
        if (k === "n") draw(); 
      });
      el.addEventListener("change", (e) => { if (e.target.dataset.d === "a" || e.target.dataset.d === "b") draw(); });
      draw();
    }
  });

  window.VISUALS = V;
})();
