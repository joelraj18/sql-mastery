/* =========================================================================
   SQL Mastery: app logic (no build step, no dependencies)
   ========================================================================= */
(function () {
  "use strict";

  /* ---------------- data prep ---------------- */
  const WEEKS = window.WEEKS;
  const ALL = [];
  WEEKS.forEach((w) => w.problems.forEach((p, i) => {
    p.week = w.n; p.idx = i + 1; ALL.push(p);
  }));
  const BY_ID = Object.fromEntries(ALL.map((p) => [p.id, p]));
  const PAT_BY_ID = Object.fromEntries(window.PATTERNS.map((p) => [p.id, p]));
  const VIZ_BY_ID = Object.fromEntries(window.VISUALS.map((v) => [v.id, v]));
  const SOL = window.SOLUTIONS || {}, SEEDS = window.SEEDS || {};
  const LAB = window.SQLM_LAB, GROUP = window.SQLM_GROUP;

  // pattern groups: colour + short code (FD1, JN2 …) to make them easy to recall
  const GROUPS = window.PATTERN_GROUPS;
  const GCODE = { "Foundations": "FD", "Joins": "JN", "Aggregation": "AG", "Window Functions": "WF", "Analytics": "AN", "Dates & Strings": "DS", "Write & Procedural": "WP" };
  const gIndex = (g) => GROUPS.indexOf(g);
  window.PATTERNS.forEach((p) => {
    const same = window.PATTERNS.filter((q) => q.group === p.group);
    p.code = (GCODE[p.group] || "P") + (same.indexOf(p) + 1);
    p.gi = gIndex(p.group);
  });
  const PDIAL = window.PATTERN_DIALECTS || {};

  // every problem gets concept visuals: its own list + ones implied by its patterns
  const PAT2VIZ = {
    skeleton: "v-order", null: "v-null", union: "v-setops", joins: "v-joins", "anti-join": "v-joins", "self-join": "v-joins", "cross-join": "v-joins",
    "cond-agg": "v-condagg", rates: "v-rates", division: "v-division", "window-syntax": "v-rank", "top-n": "v-rank", nth: "v-rank", latest: "v-rank",
    running: "v-frame", rolling: "v-frame", "lag-lead": "v-laglead", islands: "v-islands", retention: "v-retention", "median-mode": "v-median",
    pivot: "v-pivot", dates: "v-dates", strings: "v-strings", dml: "v-dml", recursive: "v-recursive", procs: "v-dml", triggers: "v-dml",
  };
  ALL.forEach((p) => {
    const list = (p.viz || []).slice();
    (p.patterns || []).forEach((id) => { const v = PAT2VIZ[id]; if (v && !list.includes(v)) list.push(v); });
    if (!list.length) list.push("v-order");
    p.vizAll = list.filter((id) => VIZ_BY_ID[id]).slice(0, 4);
  });

  // SQL dialect: "auto" = MySQL for LeetCode / custom, PostgreSQL for DataLemur
  const DIALECTS = { mysql: "MySQL", postgres: "PostgreSQL", sqlserver: "SQL Server" };
  const ENGINE = { mysql: "MySQL 8", postgres: "PostgreSQL 16", sqlserver: "SQL Server 2022" };
  let dialect = localStorage.getItem("sqlm.dialect") || "auto";
  if (dialect !== "auto" && !DIALECTS[dialect]) dialect = "auto";
  window.SQLM_dialect = () => dialect;
  const dialectFor = (p) => (dialect !== "auto" ? dialect : p.platform === "DataLemur" ? "postgres" : "mysql");
  function solutionBlocks(p, d = dialectFor(p)) {
    const s = SOL[p.id] && SOL[p.id][d];
    return s && s.length ? s : [{ label: "Solution", sql: p.sql }].concat(p.alt || []);
  }

  /* ---------------- persistent state ---------------- */
  const saved = window.SQLM_shared("sqlm.state", { done: {}, star: {}, notes: {}, practice: false }, () => fromOtherTab());
  const state = saved.live, save = saved.save;

  /* ---------------- ui state ---------------- */
  const ui = {
    open: new Set(),          // expanded problem ids
    revealed: new Set(),      // practice-mode reveals
    diff: new Set(),          // Easy / Medium / Hard filter
    platform: "all",
    status: "all",
    query: "",
    reviewPool: "todo",
    reviewId: null,
    reviewStep: 0,
    ptab: {},                 // problem id -> open tab
  };

  /* ---------------- helpers ---------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // tiny inline markdown: `code`
  const md = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  const label = (p) => (p.num ? `${p.num}. ${p.title}` : p.title);

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 1600);
  }

  /* ---------------- SQL syntax highlighting ---------------- */
  const KW = new Set(("SELECT FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET JOIN LEFT RIGHT INNER OUTER FULL CROSS ON AS AND OR NOT IN IS NULL " +
    "DISTINCT CASE WHEN THEN ELSE END WITH RECURSIVE UNION ALL OVER PARTITION ROWS RANGE BETWEEN PRECEDING FOLLOWING CURRENT ROW " +
    "UNBOUNDED INTERVAL DAY DAYS EXISTS LIKE ILIKE DESC ASC INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE FUNCTION PROCEDURE " +
    "TRIGGER RETURNS RETURN BEGIN DECLARE IF ELSEIF LOOP FOR EACH AFTER BEFORE PRIMARY KEY DEFAULT INT INTEGER DECIMAL VARCHAR TEXT " +
    "NUMERIC TIMESTAMP DATE SERIAL REFERENCES CHECK USING LATERAL FILTER WITHIN WINDOW CALL SIGNAL SQLSTATE MESSAGE_TEXT LANGUAGE " +
    "REPLACE TRUE FALSE OUT DELIMITER ALTER ADD COLUMN INDEX DROP TRUNCATE EXECUTE CONFLICT DO DUPLICATE OF TRIGGER DIAGNOSTICS GET " +
    "RAISE EXCEPTION INTO TO ROW_COUNT SECOND MINUTE HOUR WEEK MONTH YEAR TOP FETCH NEXT ONLY GO EXEC OUTPUT NOCOUNT THROW IDENTITY " +
    "INSTEAD APPLY MERGE MATCHED NVARCHAR DATETIME2 DATETIME BIGINT FLOAT DOUBLE PRECISION BOOLEAN WITH TIES OPTION MAXRECURSION " +
    "DISTINCT FROM COLLATE NOT MATERIALIZED SOME ANY RETURNING USING").split(" "));
  const FN_WINS = new Set("LEFT RIGHT IF REPLACE DATE YEAR MONTH DAY TRUNCATE ROW_COUNT".split(" "));
  const TOK = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.|'')*')|(`[^`]*`|"[^"\n]*"|\[[A-Za-z_][A-Za-z0-9_ ]*\]|@@?[A-Za-z_][A-Za-z0-9_]*)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)/g;

  function highlight(sql) {
    let out = "", last = 0, m;
    TOK.lastIndex = 0;
    while ((m = TOK.exec(sql))) {
      out += esc(sql.slice(last, m.index));
      const [tok, com, str, ident, num, word] = m;
      if (com) out += `<span class="t-com">${esc(tok)}</span>`;
      else if (str) out += `<span class="t-str">${esc(tok)}</span>`;
      else if (ident) out += `<span class="t-id">${esc(tok)}</span>`;
      else if (num) out += `<span class="t-num">${tok}</span>`;
      else if (word) {
        const up = word.toUpperCase();
        const nextParen = /^\s*\(/.test(sql.slice(TOK.lastIndex));
        if (nextParen && (!KW.has(up) || FN_WINS.has(up))) out += `<span class="t-fn">${esc(tok)}</span>`;
        else if (KW.has(up)) out += `<span class="t-kw">${esc(tok)}</span>`;
        else out += esc(tok);
      }
      last = TOK.lastIndex;
    }
    return out + esc(sql.slice(last));
  }
  window.SQLM_highlight = highlight;

  // blocks: [{label, sql}]
  let codeSeq = 0;
  function codeBox(blocks, opts = {}) {
    const id = "cb" + (++codeSeq);
    const tabs = blocks.length > 1
      ? `<div class="code-tabs" role="tablist">${blocks.map((b, i) =>
          `<button class="${i ? "" : "on"}" data-cb="${id}" data-i="${i}" role="tab">${esc(b.label)}</button>`).join("")}</div>`
      : (blocks[0].label && opts.showLabel !== false ? `<div class="code-label">${esc(blocks[0].label)}</div>` : "");
    const pres = blocks.map((b, i) =>
      `<pre class="sql" data-cb="${id}" data-i="${i}" ${i ? "hidden" : ""}><code>${highlight(b.sql)}</code></pre>`).join("");
    const lock = opts.locked ? `<button class="btn primary small reveal" data-reveal="${opts.revealId}">Reveal solution</button>` : "";
    return `<div class="codebox ${opts.locked ? "locked" : ""}" id="${id}">${tabs}${pres}${lock}<button class="copy-btn" data-copy="${id}">Copy</button></div>`;
  }
  window.SQLM_codeBox = codeBox;

  /* ---------------- progress ---------------- */
  function updateProgress(quiet) {
    const n = ALL.filter((p) => state.done[p.id]).length;
    $("#progress-text").textContent = `${n}/${ALL.length}`;
    $("#progress-fill").style.width = (100 * n / ALL.length) + "%";
    WEEKS.forEach((w) => {
      const d = w.problems.filter((p) => state.done[p.id]).length;
      $$(`[data-wkcount="${w.n}"]`).forEach((el) => (el.textContent = `${d}/${w.problems.length}`));
      $$(`[data-wkbar="${w.n}"]`).forEach((el) => (el.style.width = (100 * d / w.problems.length) + "%"));
    });
    if (GROUP && !quiet) GROUP.onProgress();
  }

  /* ---------------- routing ---------------- */
  const views = ["roadmap", "patterns", "visuals", "review", "group"];
  // first load: jump (layout is still settling); later navigation: smooth
  let firstRoute = true;
  const smooth = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
  function scrollToEl(el) {
    if (!firstRoute) { el.scrollIntoView({ behavior: smooth(), block: "start" }); return; }
    el.scrollIntoView({ block: "start" });
    setTimeout(() => el.scrollIntoView({ block: "start" }), 350);
  }
  const rendered = {};
  function route() {
    const h = decodeURIComponent(location.hash.replace(/^#/, "")) || "roadmap";
    const [head, arg] = h.split("/");
    let view = head;
    if (head === "p") view = "roadmap";
    if (head === "join") {
      view = "group";
      if (GROUP && arg) GROUP.handleJoin(arg);
      history.replaceState(null, "", "#group");
    }
    if (!views.includes(view)) view = "roadmap";

    views.forEach((v) => ($(`#view-${v}`).hidden = v !== view));
    $$(".tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === view));

    if (!rendered[view] || view === "review" || view === "group") { RENDER[view](); rendered[view] = true; }

    if (head === "p" && arg && BY_ID[arg]) {
      ui.open.add(arg);
      // make sure filters don't hide it
      if (!matches(BY_ID[arg])) { ui.query = ""; $("#search").value = ""; ui.diff.clear(); ui.platform = "all"; ui.status = "all"; renderRoadmapFilters(); }
      renderProblemLists();
      requestAnimationFrame(() => {
        const el = document.getElementById("prob-" + arg);
        if (el) scrollToEl(el);
      });
    } else if (arg && head !== "join") {
      const el = document.getElementById(arg);
      if (el) requestAnimationFrame(() => {
        scrollToEl(el);
        el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
      });
    } else if (head !== "p") {
      window.scrollTo({ top: 0 });
    }
    mountPanels();
    requestAnimationFrame(() => { firstRoute = false; });
  }

  /* =======================================================================
     ROADMAP
     ======================================================================= */
  function matches(p) {
    if (ui.diff.size && !ui.diff.has(p.diff)) return false;
    if (ui.platform !== "all" && p.platform !== ui.platform) return false;
    if (ui.status === "todo" && state.done[p.id]) return false;
    if (ui.status === "done" && !state.done[p.id]) return false;
    if (ui.status === "starred" && !state.star[p.id]) return false;
    if (ui.query) {
      const hay = [p.title, p.num, p.platform, p.diff, p.dialect, p.task, p.idea, ...(p.tags || []), "week " + p.week].join(" ").toLowerCase();
      return ui.query.toLowerCase().split(/\s+/).every((t) => hay.includes(t));
    }
    return true;
  }

  function renderRoadmap() {
    const el = $("#view-roadmap");
    el.innerHTML = `
      <div class="view-head">
        <h1>10-week roadmap: basics → advanced</h1>
        <p>99 problems in learning order. Click a problem for the key idea, the solution in your dialect, a <b>step-by-step visualizer</b> that runs it on sample data,
        and a sandbox to try your own query. Tick it when you can write it from memory. Turn on <b>Practice mode</b> to hide solutions until you've tried.</p>
        <p class="dl-line"><span class="dl-lbl">⬇ Printable workbook (PDF):</span>
          <a class="btn small" href="downloads/SQL-Mastery-workbook-MySQL.pdf" download>MySQL edition</a>
          <a class="btn small" href="downloads/SQL-Mastery-workbook-PostgreSQL.pdf" download>PostgreSQL edition</a>
          <span class="muted">All 99 problems with their tables and expected output, two ruled spaces to write your code, and an answer key at the back with every solution in that dialect. For offline practice.</span></p>
      </div>
      <div class="roadmap">
        <aside class="sidebar">
          <div>
            <div class="side-title">Weeks</div>
            <nav class="week-nav">${WEEKS.map((w) => `
              <a href="#wk-${w.n}" data-weeklink="${w.n}">
                <span class="wk-name">W${w.n} · ${esc(w.title)}</span>
                <span class="wk-count" data-wkcount="${w.n}"></span>
                <span class="wk-bar"><i data-wkbar="${w.n}"></i></span>
              </a>`).join("")}
            </nav>
          </div>
          <div class="filters" id="filters"></div>
        </aside>
        <div id="weeks"></div>
      </div>`;
    renderRoadmapFilters();
    renderProblemLists();
    // week links scroll without changing the hash route
    $$("[data-weeklink]", el).forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      const t = document.getElementById("wk-" + a.dataset.weeklink);
      if (t) t.scrollIntoView({ behavior: smooth() });
    }));
  }

  function renderRoadmapFilters() {
    const f = $("#filters"); if (!f) return;
    const chip = (group, val, text, on) => `<button class="fchip ${on ? "on" : ""}" data-f="${group}" data-v="${val}">${text}</button>`;
    f.innerHTML = `
      <div class="side-title">Filter</div>
      <div class="chip-row">${["Easy", "Medium", "Hard"].map((d) => chip("diff", d, d, ui.diff.has(d))).join("")}</div>
      <div class="chip-row">${[["all", "All"], ["LeetCode", "LeetCode"], ["DataLemur", "DataLemur"], ["Custom", "Custom"]]
        .map(([v, t]) => chip("platform", v, t, ui.platform === v)).join("")}</div>
      <div class="chip-row">${[["all", "All"], ["todo", "To do"], ["done", "Solved"], ["starred", "★ Starred"]]
        .map(([v, t]) => chip("status", v, t, ui.status === v)).join("")}</div>
      <label class="toggle"><input type="checkbox" id="practice-toggle" ${state.practice ? "checked" : ""}> Practice mode (hide solutions)</label>
      <button class="btn small ghost" id="collapse-all">Collapse all</button>`;
  }

  function problemRow(p) {
    const done = !!state.done[p.id], star = !!state.star[p.id], open = ui.open.has(p.id);
    const tags = (p.tags || []).slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`).join("");
    return `
    <div class="prob ${done ? "done" : ""} ${open ? "open" : ""}" id="prob-${p.id}" data-id="${p.id}">
      <div class="prob-row" data-toggle="${p.id}">
        <button class="check" data-done="${p.id}" title="Mark solved" aria-label="Mark solved" aria-pressed="${done}">
          <svg viewBox="0 0 16 16" width="12" height="12"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <span class="p-idx">${p.week}.${p.idx}</span>
        <div class="p-main">
          <div class="p-title">${esc(label(p))}</div>
          <div class="p-sub"><span class="plat ${p.platform}">${p.platform}</span>${tags}</div>
        </div>
        <span class="diff ${p.diff}">${p.diff}</span>
        ${coachBtn(p)}
        <button class="star ${star ? "on" : ""}" data-star="${p.id}" title="Star for review" aria-label="Star for review">${star ? "★" : "☆"}</button>
        <span class="chev"><svg viewBox="0 0 16 16" width="14" height="14"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></span>
      </div>
      ${open ? problemDetail(p) : ""}
    </div>`;
  }

  const COACH_ICON = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6c-.5.4-1.3.1-1.3-.6V16A2.5 2.5 0 0 1 4 13.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.5 8.5h7M8.5 11.5h4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  function coachBtn(p) {
    const n = window.SQLM_COACH ? window.SQLM_COACH.count(p.id) : 0;
    return `<button class="coach-btn ${n ? "has" : ""}" data-coach="${p.id}" title="Talk it through with the coach (voice or text)" aria-label="Open coach chat for ${esc(p.title)}">${COACH_ICON}<span class="cc">${n || ""}</span></button>`;
  }
  const patChip = (pt) => `<a class="rchip pchip" style="--gc:var(--grp${pt.gi})" href="#patterns/pat-${pt.id}"><b>${pt.code}</b>${esc(pt.title)}</a>`;
  function dialectBar(p) {
    const d = dialectFor(p);
    return `<div class="dial-bar"><span class="mini-label">Dialect</span>
      <div class="seg small">${Object.entries(DIALECTS).map(([k, t]) => `<button class="${k === d ? "on" : ""}" data-dial="${k}">${t}</button>`).join("")}</div>
      <span class="verified" title="This version was run on the problem's sample data and returned the same rows as the original solution">✓ checked on ${ENGINE[d]}</span></div>`;
  }
  const PTABS = [["solution", "Solution"], ["viz", "▶ Visualize"], ["try", "Try it"], ["data", "Sample data"], ["concepts", "Concepts"]];
  function problemDetail(p, opts = {}) {
    const locked = state.practice && !ui.revealed.has(p.id) && !opts.unlocked;
    const blocks = solutionBlocks(p);
    const pats = (p.patterns || []).filter((id) => PAT_BY_ID[id]).map((id) => patChip(PAT_BY_ID[id])).join("");
    const viz = (p.vizAll || []).map((id) => `<a class="rchip viz" href="#visuals/${id}">◐ ${esc(VIZ_BY_ID[id].title)}</a>`).join("");
    const linkText = p.platform === "Custom" ? "Open db-fiddle ↗" : `Open on ${p.platform} ↗`;
    const tab = opts.tab || ui.ptab[p.id] || "solution";
    const tabs = PTABS.map(([k, t]) => `<button role="tab" aria-selected="${k === tab}" class="${k === tab ? "on" : ""}" data-ptab="${k}" data-pid="${p.id}">${t}${k === "concepts" ? ` <span class="cnt">${(p.vizAll || []).length}</span>` : ""}</button>`).join("");
    let body;
    if (tab === "solution") body = `${dialectBar(p)}${codeBox(blocks, { locked, revealId: p.id })}
      ${p.gotchas && p.gotchas.length ? `<ul class="gotchas">${p.gotchas.map((g) => `<li>${md(g)}</li>`).join("")}</ul>` : ""}`;
    else if (tab === "viz" && locked) body = `<div class="lab-note">The step-through shows the solution. Try it yourself first, or <button class="btn small reveal" data-reveal="${p.id}">reveal</button>.</div>`;
    else body = `<div class="ptab-panel" data-panel="${tab}" data-pid="${p.id}"></div>`;
    return `
    <div class="pdetail">
      <div class="pd-actions">
        <a class="btn primary" href="${p.url}" target="_blank" rel="noopener">${linkText}</a>
        <button class="btn" data-coach="${p.id}" data-coach-inline="1">💬 Talk it through</button>
        <button class="btn" data-timer="${p.id}">⏱ 15-min timer</button>
        <button class="btn" data-done="${p.id}">${state.done[p.id] ? "✓ Solved" : "Mark solved"}</button>
        <span class="dialect">${esc(DIALECTS[dialectFor(p)])}</span>
      </div>
      <p class="task"><b>Task</b>${md(p.task)}</p>
      <div class="idea ${locked ? "locked" : ""}"><span class="lbl">Key idea</span><span>${md(p.idea)}</span>${locked ? `<button class="btn small reveal" data-reveal="${p.id}">Show hint</button>` : ""}</div>
      <div class="ptabs" role="tablist" aria-label="${esc(p.title)}">${tabs}</div>
      <div class="ptab-body" role="tabpanel">${body}</div>
      ${pats || viz ? `<div class="related">Related: ${pats}${viz}</div>` : ""}
      ${opts.noNotes ? "" : `<div class="notes"><label for="note-${p.id}">My notes</label>
        <textarea id="note-${p.id}" data-note="${p.id}" placeholder="Your own approach, mistakes you made, things to remember…">${esc(state.notes[p.id] || "")}</textarea></div>`}
    </div>`;
  }

  // fill the visualizer / sandbox / data / concept panels that are on screen
  function mountPanels() {
    $$(".ptab-panel:not([data-mounted])").forEach((el) => {
      el.dataset.mounted = "1";
      const p = BY_ID[el.dataset.pid], seed = SEEDS[p.id], kind = el.dataset.panel;
      const pgSol = SOL[p.id] && SOL[p.id].postgres ? SOL[p.id].postgres[0].sql : p.sql;
      const d = dialectFor(p);
      if (kind === "viz") {
        const note = d !== "postgres" ? `Runs on real PostgreSQL in your browser, so this walk-through uses the PostgreSQL version of the solution (${DIALECTS[d]} logic is the same).` : "";
        window.SQLM_STEPS.mount(el, p, pgSol, seed, note);
      } else if (kind === "try") {
        LAB.mountTry(el, p, pgSol, seed, { onSolved: () => { if (!state.done[p.id]) { state.done[p.id] = Date.now(); save(); updateProgress(); toast("Nice! Marked as solved ✓"); } } });
      } else if (kind === "data") {
        if (!seed) { el.innerHTML = `<div class="lab-note">This exercise creates its own tables: the setup is at the top of the solution.</div>`; return; }
        el.innerHTML = `<div class="lab-note">The example data from the problem, used by the visualizer and the sandbox. Copy the setup script to run it in db-fiddle or your own database (${DIALECTS[d]}).</div>
          ${LAB.sampleHTML(seed)}${codeBox([{ label: `Setup script (${DIALECTS[d]})`, sql: LAB.setupSQL(seed, d, true) }])}`;
      } else if (kind === "concepts") {
        el.innerHTML = (p.vizAll || []).map((id) => `<div class="concept"><h4>${esc(VIZ_BY_ID[id].title)}</h4><p class="blurb">${VIZ_BY_ID[id].blurb.replace(/`([^`]+)`/g, "<code>$1</code>")}</p><div class="viz-body" data-cviz="${id}"></div></div>`).join("");
        $$("[data-cviz]", el).forEach((box) => VIZ_BY_ID[box.dataset.cviz].render(box));
      }
    });
  }

  function renderProblemLists() {
    const box = $("#weeks"); if (!box) return;
    let total = 0;
    box.innerHTML = WEEKS.map((w) => {
      const list = w.problems.filter(matches);
      total += list.length;
      if (!list.length) return "";
      return `
      <section class="week" id="wk-${w.n}">
        <div class="week-head">
          <span class="wk-label">Week ${w.n}</span>
          <h2>${esc(w.title)}</h2>
          ${w.timed ? `<span class="timed-note">⏱ 15 min each</span>` : ""}
          <span class="wk-stat" data-wkcount="${w.n}"></span>
        </div>
        <p class="week-goal">${esc(w.goal)}</p>
        <div class="plist">${list.map(problemRow).join("")}</div>
      </section>`;
    }).join("") || `<div class="empty">No problems match these filters.</div>`;
    document.body.classList.toggle("practice", !!state.practice);
    updateProgress();
    mountPanels();
  }

  function rerenderProblem(id) {
    const el = document.getElementById("prob-" + id);
    if (el) el.outerHTML = problemRow(BY_ID[id]);
    mountPanels();
  }

  // Another tab changed something. Only the marks are painted again, so open panels, query results and the
  // place where you are typing stay as they are. (That tab also sends the progress to the group.)
  function fromOtherTab() {
    const pt = $("#practice-toggle"), list = $$(".prob").map((el) => el.dataset.id).join();
    if (pt && pt.checked !== !!state.practice) { pt.checked = !!state.practice; ui.revealed.clear(); renderProblemLists(); }
    else if (rendered.roadmap && list !== ALL.filter(matches).map((p) => p.id).join()) renderProblemLists();
    else $$(".prob").forEach(paintMarks);
    updateProgress(true);
    if (!$("#view-review").hidden) renderReview();
  }
  function paintMarks(el) {
    const id = el.dataset.id, done = !!state.done[id], star = !!state.star[id];
    el.classList.toggle("done", done);
    $(".check", el).setAttribute("aria-pressed", done);
    $(".star", el).classList.toggle("on", star); $(".star", el).textContent = star ? "★" : "☆";
    const btn = $(".pd-actions [data-done]", el), note = $("[data-note]", el), text = state.notes[id] || "";
    if (btn) btn.textContent = done ? "✓ Solved" : "Mark solved";
    if (note && note.value !== text && !(document.hasFocus() && note === document.activeElement)) note.value = text;
  }

  /* =======================================================================
     PATTERNS
     ======================================================================= */
  // blocks / table of a pattern for the current dialect
  function patternBlocks(pt) {
    const L = PDIAL[pt.id] || {};
    const show = (only) => !only || dialect === "auto" ? (!only || only.some((x) => x !== "sqlserver")) : only.includes(dialect);
    const out = [];
    pt.blocks.forEach((b) => {
      const o = L[b.label] || {};
      if (!show(o.only)) return;
      const sql = dialect !== "auto" && o.v && o.v[dialect] ? o.v[dialect] : b.sql;
      out.push({ label: o.label || b.label, sql });
    });
    (L.add || []).forEach((b) => { if (show(b.only)) out.push({ label: b.label, sql: b.sql }); });
    return out;
  }
  function patternTable(pt) {
    const L = PDIAL[pt.id] || {};
    const head = pt.table.head.slice(), rows = pt.table.rows.map((r) => r.slice());
    if (L.cols) { head.push("SQL Server"); rows.forEach((r, i) => r.push(L.cols[i] || "")); }
    const col = { mysql: head.indexOf("MySQL"), postgres: head.indexOf("PostgreSQL"), sqlserver: head.indexOf("SQL Server") }[dialect];
    return `<div class="vt-wrap"><table class="cmp-table"><thead><tr>${head.map((h, i) => `<th class="${i === col ? "cur" : ""}">${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i === col ? "cur" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function renderPatterns() {
    const el = $("#view-patterns");
    const usedIn = (id) => ALL.filter((p) => (p.patterns || []).includes(id));
    const byGroup = (g) => window.PATTERNS.filter((p) => p.group === g);
    el.innerHTML = `
      <div class="view-head">
        <h1>Code to remember</h1>
        <p>The reusable query shapes behind all 99 problems, colour-coded by family. Learn the <b>signals</b> (words in a question that should trigger a pattern)
        and the template. Each card links to the problems that use it. Snippets follow the dialect picked at the top
        (<b>${dialect === "auto" ? "Auto: MySQL and PostgreSQL side by side" : DIALECTS[dialect]}</b>).</p>
      </div>
      <div class="grp-legend">${GROUPS.map((g, i) => `<a class="gl" style="--gc:var(--grp${i})" href="#patterns/grp-${i}"><span class="gcode">${GCODE[g]}</span>${esc(g)}<span class="gn">${byGroup(g).length}</span></a>`).join("")}</div>
      <div class="side-title">Before you submit: interview checklist</div>
      <div class="checklist">${window.CHECKLIST.map(([t, d]) => `<div class="check-item"><b>${esc(t)}</b>${esc(d)}</div>`).join("")}</div>
      <div class="pat-layout">
        <nav class="pat-toc">${GROUPS.map((g, i) => `
          <div class="grp" style="--gc:var(--grp${i})"><span class="gdot"></span>${esc(g)}</div>
          ${byGroup(g).map((p) => `<a href="#patterns/pat-${p.id}" style="--gc:var(--grp${i})"><span class="pcode">${p.code}</span>${esc(p.title)}</a>`).join("")}`).join("")}
        </nav>
        <div>${GROUPS.map((g, gi) => `
          <h2 class="pat-group-title" id="grp-${gi}" style="--gc:var(--grp${gi})"><span class="gcode">${GCODE[g]}</span>${esc(g)}</h2>
          ${byGroup(g).map((p) => {
            const probs = usedIn(p.id);
            const L = PDIAL[p.id] || {};
            return `
            <article class="pattern" id="pat-${p.id}" style="--gc:var(--grp${gi})">
              <h3><span class="pcode">${p.code}</span>${esc(dialect !== "auto" && L.title ? L.title : p.title)}</h3>
              ${p.why ? `<p class="why">${md(p.why)}</p>` : ""}
              ${p.signals && p.signals.length ? `<div class="signals"><span class="lbl">Signals</span>${p.signals.map((s) => `<span class="signal">${esc(s)}</span>`).join("")}</div>` : ""}
              ${p.table ? patternTable(p) : ""}
              ${patternBlocks(p).map((b) => codeBox([b])).join("")}
              ${p.notes && p.notes.length ? `<ul class="notes">${p.notes.map((n) => `<li>${md(n)}</li>`).join("")}</ul>` : ""}
              ${probs.length ? `<div class="used-in">Used in: ${probs.map((q) => `<a class="rchip" href="#p/${q.id}">${esc(label(q))}</a>`).join("")}</div>` : ""}
            </article>`;
          }).join("")}`).join("")}
        </div>
      </div>`;
  }

  /* =======================================================================
     VISUALS
     ======================================================================= */
  function renderVisuals() {
    const el = $("#view-visuals");
    el.innerHTML = `
      <div class="view-head">
        <h1>Visualizations</h1>
        <p>Interactive pictures of the concepts that are hardest to "see" from code alone. Click, drag the sliders, change the data.
        Every problem also has its own <b>▶ Visualize</b> tab that runs its solution step by step on the problem's sample data.</p>
      </div>
      <div class="viz-nav">${window.VISUALS.map((v) => `<a class="rchip viz" href="#visuals/${v.id}">${esc(v.title)}</a>`).join("")}</div>
      ${window.VISUALS.map((v) => {
        const probs = ALL.filter((p) => (p.vizAll || []).includes(v.id));
        return `
        <article class="viz-card" id="${v.id}">
          <h2>${esc(v.title)}</h2>
          <p class="blurb">${v.blurb.replace(/`([^`]+)`/g, "<code>$1</code>")}</p>
          <div class="viz-body" data-viz="${v.id}"></div>
          ${probs.length ? `<div class="used-in" style="margin-top:14px">Practice: ${probs.map((q) => `<a class="rchip" href="#p/${q.id}">${esc(q.num ? q.num + ". " + q.title : q.title)}</a>`).join("")}</div>` : ""}
        </article>`;
      }).join("")}`;
    window.VISUALS.forEach((v) => v.render($(`[data-viz="${v.id}"]`, el)));
  }

  /* =======================================================================
     REVIEW (flashcards)
     ======================================================================= */
  function reviewPool() {
    const v = ui.reviewPool;
    if (v === "todo") return ALL.filter((p) => !state.done[p.id]);
    if (v === "done") return ALL.filter((p) => state.done[p.id]);
    if (v === "starred") return ALL.filter((p) => state.star[p.id]);
    if (v.startsWith("w")) return ALL.filter((p) => p.week === +v.slice(1));
    return ALL;
  }
  function pickRandom() {
    const pool = reviewPool();
    if (!pool.length) { ui.reviewId = null; return; }
    let next = pool[Math.floor(Math.random() * pool.length)];
    if (pool.length > 1 && next.id === ui.reviewId) next = pool[(pool.indexOf(next) + 1) % pool.length];
    ui.reviewId = next.id; ui.reviewStep = 0;
  }
  function renderReview() {
    const el = $("#view-review");
    if (!ui.reviewId || !reviewPool().some((p) => p.id === ui.reviewId)) pickRandom();
    const p = ui.reviewId && BY_ID[ui.reviewId];
    const poolOpts = [["todo", "Not solved yet"], ["starred", "★ Starred"], ["done", "Solved (spaced review)"], ["all", "All problems"]]
      .concat(WEEKS.map((w) => ["w" + w.n, `Week ${w.n}: ${w.title}`]));
    el.innerHTML = `
      <div class="view-head">
        <h1>Review</h1>
        <p>Flashcard drill. Read the task, write the query on paper or in the editor, then reveal the key idea and the solution.
        Use the 15-minute timer to simulate an interview.</p>
      </div>
      <div class="review-wrap">
        <div class="review-controls">
          <label for="pool" class="mini-label">Pool</label>
          <select id="pool">${poolOpts.map(([v, t]) => `<option value="${v}" ${ui.reviewPool === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
          <button class="btn" id="rv-next">Next random →</button>
        </div>
        ${p ? `
        <div class="flash-card">
          <div class="fc-meta"><span class="plat ${p.platform}">${p.platform}</span><span class="diff ${p.diff}">${p.diff}</span>
            <span>Week ${p.week}</span><span>· ${esc(DIALECTS[dialectFor(p)])}</span>${state.star[p.id] ? "<span>★</span>" : ""}</div>
          <h2>${esc(label(p))}</h2>
          <p class="task" style="margin:0"><b>Task</b>${md(p.task)}</p>
          <div class="fc-steps">
            <a class="btn" href="${p.url}" target="_blank" rel="noopener">Open problem ↗</a>
            <button class="btn" data-timer="${p.id}">⏱ Start 15 min</button>
            ${ui.reviewStep < 1 ? `<button class="btn primary" id="rv-hint">Show key idea</button>` : ""}
            ${ui.reviewStep < 2 ? `<button class="btn ${ui.reviewStep === 1 ? "primary" : ""}" id="rv-sol">Show solution</button>` : ""}
          </div>
          ${ui.reviewStep >= 1 ? `<div class="idea"><span class="lbl">Key idea</span>${md(p.idea)}</div>` : ""}
          ${ui.reviewStep >= 2 ? `${dialectBar(p)}${codeBox(solutionBlocks(p))}
            ${p.gotchas && p.gotchas.length ? `<ul class="gotchas">${p.gotchas.map((g) => `<li>${md(g)}</li>`).join("")}</ul>` : ""}` : ""}
          <div class="fc-steps">
            <button class="btn" data-done="${p.id}">${state.done[p.id] ? "✓ Solved" : "Mark solved"}</button>
            <button class="btn" data-star="${p.id}">${state.star[p.id] ? "★ Starred" : "☆ Star for later"}</button>
            <a class="btn ghost" href="#p/${p.id}">Open in roadmap</a>
          </div>
        </div>` : `<div class="flash-card empty">Nothing in this pool. Pick another one above.</div>`}
        <div class="review-stats">${reviewPool().length} problems in this pool.</div>
      </div>`;
  }

  const RENDER = { roadmap: renderRoadmap, patterns: renderPatterns, visuals: renderVisuals, review: renderReview, group: () => GROUP && GROUP.render() };

  /* =======================================================================
     DIALECT SWITCH: re-render everything that shows SQL
     ======================================================================= */
  function setDialect(d) {
    dialect = d; localStorage.setItem("sqlm.dialect", d);
    $("#dialect").value = d;
    ["patterns", "visuals"].forEach((k) => delete rendered[k]);
    const cur = views.find((v) => !$(`#view-${v}`).hidden);
    if (cur === "patterns" || cur === "visuals") { const y = window.scrollY; RENDER[cur](); rendered[cur] = true; window.scrollTo(0, y); }
    if (rendered.roadmap) renderProblemLists();
    if (cur === "review") renderReview();
    toast(d === "auto" ? "Auto: MySQL for LeetCode, PostgreSQL for DataLemur" : `All SQL now in ${DIALECTS[d]}`);
  }

  /* =======================================================================
     TIMER
     ======================================================================= */
  const timer = { end: 0, remaining: 0, running: false, iv: null, label: "" };
  function fmt(sec) {
    const neg = sec < 0; sec = Math.abs(sec);
    return (neg ? "+" : "") + String(Math.floor(sec / 60)).padStart(2, "0") + ":" + String(sec % 60).padStart(2, "0");
  }
  function tick() {
    const left = timer.running ? Math.round((timer.end - Date.now()) / 1000) : timer.remaining;
    const box = $("#timer");
    $("#timer-time").textContent = fmt(left);
    box.classList.toggle("warn", left <= 120 && left > 0);
    box.classList.toggle("over", left <= 0);
    if (left === 0 && timer.running) toast("⏱ Time's up! Check the solution.");
  }
  function startTimer(lbl, minutes = 15) {
    timer.label = lbl; timer.end = Date.now() + minutes * 60000; timer.running = true;
    $("#timer-label").textContent = lbl; $("#timer").hidden = false; $("#timer-pause").textContent = "Pause";
    clearInterval(timer.iv); timer.iv = setInterval(tick, 1000); tick();
  }
  $("#timer-pause").addEventListener("click", () => {
    if (timer.running) { timer.remaining = Math.round((timer.end - Date.now()) / 1000); timer.running = false; $("#timer-pause").textContent = "Resume"; }
    else { timer.end = Date.now() + timer.remaining * 1000; timer.running = true; $("#timer-pause").textContent = "Pause"; }
    tick();
  });
  $("#timer-reset").addEventListener("click", () => startTimer(timer.label));
  $("#timer-close").addEventListener("click", () => { clearInterval(timer.iv); timer.running = false; $("#timer").hidden = true; });

  /* =======================================================================
     EVENTS (delegated)
     ======================================================================= */
  document.addEventListener("click", (e) => {
    const t = e.target.closest("[data-coach],[data-done],[data-star],[data-toggle],[data-f],[data-cb],[data-copy],[data-reveal],[data-timer],[data-ptab],[data-dial],#collapse-all,#rv-next,#rv-hint,#rv-sol");
    if (!t) return;

    if (t.dataset.ptab) {
      ui.ptab[t.dataset.pid] = t.dataset.ptab;
      rerenderProblem(t.dataset.pid);
      const nb = document.querySelector(`#prob-${CSS.escape(t.dataset.pid)} [data-ptab="${t.dataset.ptab}"]`);
      if (nb && e.detail === 0) nb.focus(); // keyboard activation: keep focus on the tab
      return;
    }
    if (t.dataset.dial) { if (t.dataset.dial !== dialect) setDialect(t.dataset.dial); return; }

    if (t.dataset.coach) {
      e.stopPropagation();
      if (window.SQLM_COACH) window.SQLM_COACH.open(BY_ID[t.dataset.coach]);
      else toast("The coach couldn't load. Check your connection and reload.");
      return;
    }
    if (t.dataset.done) {
      e.stopPropagation();
      const id = t.dataset.done;
      state.done[id] ? delete state.done[id] : (state.done[id] = Date.now());
      save(); updateProgress();
      if (!$("#view-roadmap").hidden) { if (matches(BY_ID[id])) rerenderProblem(id); else renderProblemLists(); }
      if (!$("#view-review").hidden) renderReview();
      if (state.done[id]) toast("Nice! Marked as solved ✓");
      return;
    }
    if (t.dataset.star) {
      e.stopPropagation();
      const id = t.dataset.star;
      state.star[id] ? delete state.star[id] : (state.star[id] = 1);
      save();
      if (!$("#view-roadmap").hidden) { if (matches(BY_ID[id])) rerenderProblem(id); else renderProblemLists(); }
      if (!$("#view-review").hidden) renderReview();
      return;
    }
    if (t.dataset.toggle) {
      if (e.target.closest("a")) return;
      const id = t.dataset.toggle;
      ui.open.has(id) ? ui.open.delete(id) : ui.open.add(id);
      rerenderProblem(id);
      return;
    }
    if (t.dataset.f) {
      const g = t.dataset.f, v = t.dataset.v;
      if (g === "diff") ui.diff.has(v) ? ui.diff.delete(v) : ui.diff.add(v);
      else ui[g] = ui[g] === v && v !== "all" ? "all" : v;
      renderRoadmapFilters(); renderProblemLists();
      return;
    }
    if (t.dataset.cb) {
      const id = t.dataset.cb, i = t.dataset.i;
      $$(`button[data-cb="${id}"]`).forEach((b) => b.classList.toggle("on", b.dataset.i === i));
      $$(`pre[data-cb="${id}"]`).forEach((p) => (p.hidden = p.dataset.i !== i));
      return;
    }
    if (t.dataset.copy) {
      const pre = $(`#${t.dataset.copy} pre:not([hidden])`);
      navigator.clipboard.writeText(pre.textContent).then(() => toast("Copied to clipboard"), () => toast("Copy failed"));
      return;
    }
    if (t.dataset.reveal) {
      e.stopPropagation();
      ui.revealed.add(t.dataset.reveal); rerenderProblem(t.dataset.reveal);
      return;
    }
    if (t.dataset.timer) {
      e.stopPropagation();
      startTimer(label(BY_ID[t.dataset.timer]));
      return;
    }
    if (t.id === "collapse-all") { ui.open.clear(); renderProblemLists(); return; }
    if (t.id === "rv-next") { pickRandom(); renderReview(); return; }
    if (t.id === "rv-hint") { ui.reviewStep = 1; renderReview(); return; }
    if (t.id === "rv-sol") { ui.reviewStep = 2; renderReview(); return; }
  });

  document.addEventListener("change", (e) => {
    if (e.target.id === "dialect") { setDialect(e.target.value); return; }
    if (e.target.id === "practice-toggle") {
      state.practice = e.target.checked; save(); ui.revealed.clear(); renderProblemLists();
      toast(state.practice ? "Practice mode on: solutions hidden" : "Practice mode off");
    }
    if (e.target.id === "pool") { ui.reviewPool = e.target.value; pickRandom(); renderReview(); }
  });

  let noteTimer;
  document.addEventListener("input", (e) => {
    if (e.target.dataset && e.target.dataset.note) {
      const id = e.target.dataset.note, v = e.target.value;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => { if (v.trim()) state.notes[id] = v; else delete state.notes[id]; save(); }, 300);
    }
  });

  // search
  const search = $("#search");
  search.addEventListener("input", () => {
    ui.query = search.value.trim();
    if ($("#view-roadmap").hidden) location.hash = "#roadmap";
    renderProblemLists();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !/input|textarea|select/i.test(document.activeElement.tagName)) { e.preventDefault(); search.focus(); }
    if (e.key === "Escape" && document.activeElement === search) { search.value = ""; ui.query = ""; renderProblemLists(); search.blur(); }
  });

  // theme
  $("#theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("sqlm.theme", next);
  });

  // export / import / reset
  $("#export-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "sql-mastery-progress.json"; a.click();
    URL.revokeObjectURL(a.href);
  });
  $("#import-file").addEventListener("change", (e) => {
    const f = e.target.files[0]; if (!f) return;
    f.text().then((txt) => {
      try {
        const d = JSON.parse(txt);
        saved.take();
        ["done", "star", "notes"].forEach((k) => { if (d[k] && typeof d[k] === "object") state[k] = d[k]; });
        save(); Object.keys(rendered).forEach((k) => delete rendered[k]); route(); updateProgress(); toast("Progress imported");
      } catch (err) { toast("That file isn't a valid export"); }
    });
    e.target.value = "";
  });
  $("#reset-btn").addEventListener("click", () => {
    if (!confirm("Reset all progress, stars and notes? This can't be undone (export first if unsure).")) return;
    saved.take(); state.done = {}; state.star = {}; state.notes = {}; save();
    Object.keys(rendered).forEach((k) => delete rendered[k]); route(); updateProgress(); toast("Progress reset");
  });

  /* ---------------- boot ---------------- */
  window.SQLM_toast = toast;
  window.SQLM_APP = {
    ALL, WEEKS, state, save,
    refresh() { updateProgress(); if (rendered.roadmap) renderProblemLists(); },
    // used by the coach chat
    BY_ID, toast, dialectFor,
    isLocked: (p) => !!state.practice && !ui.revealed.has(p.id),
    openTab(id, tab) {
      ui.open.add(id); ui.ptab[id] = tab;
      const el = document.getElementById("prob-" + id);
      if (el) { rerenderProblem(id); scrollToEl(document.getElementById("prob-" + id)); }
    },
  };
  $("#dialect").value = dialect;
  // keep sticky offsets right when the top bar wraps onto two lines
  const setTbh = () => {
    const tb = $(".topbar");
    document.documentElement.style.setProperty("--tbh", (getComputedStyle(tb).position === "sticky" ? tb.offsetHeight : 0) + "px");
  };
  setTbh(); window.addEventListener("resize", setTbh);
  if (GROUP) GROUP.boot();
  // arrow keys move between a problem's tabs
  document.addEventListener("keydown", (e) => {
    const tb = e.target.closest && e.target.closest('[role="tab"][data-ptab]');
    if (!tb || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const all = Array.from(tb.parentElement.querySelectorAll('[role="tab"]'));
    const i = all.indexOf(tb);
    const j = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length;
    e.preventDefault();
    const pid = tb.dataset.pid, k = all[j].dataset.ptab;
    ui.ptab[pid] = k; rerenderProblem(pid);
    const nb = document.querySelector(`#prob-${CSS.escape(pid)} [data-ptab="${k}"]`); if (nb) nb.focus();
  });
  window.addEventListener("hashchange", route);
  route();
  updateProgress();
})();
