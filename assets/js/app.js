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

  /* ---------------- persistent state ---------------- */
  const KEY = "sqlm.state";
  const state = Object.assign(
    { done: {}, star: {}, notes: {}, practice: false },
    JSON.parse(localStorage.getItem(KEY) || "{}")
  );
  const save = () => localStorage.setItem(KEY, JSON.stringify(state));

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
    "RAISE EXCEPTION INTO TO ROW_COUNT SECOND MINUTE HOUR WEEK MONTH YEAR").split(" "));
  const FN_WINS = new Set("LEFT RIGHT IF REPLACE DATE YEAR MONTH DAY TRUNCATE ROW_COUNT".split(" "));
  const TOK = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.|'')*')|(`[^`]*`|"[^"\n]*")|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)/g;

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
  function updateProgress() {
    const n = ALL.filter((p) => state.done[p.id]).length;
    $("#progress-text").textContent = `${n}/${ALL.length}`;
    $("#progress-fill").style.width = (100 * n / ALL.length) + "%";
    WEEKS.forEach((w) => {
      const d = w.problems.filter((p) => state.done[p.id]).length;
      $$(`[data-wkcount="${w.n}"]`).forEach((el) => (el.textContent = `${d}/${w.problems.length}`));
      $$(`[data-wkbar="${w.n}"]`).forEach((el) => (el.style.width = (100 * d / w.problems.length) + "%"));
    });
  }

  /* ---------------- routing ---------------- */
  const views = ["roadmap", "patterns", "visuals", "review"];
  const rendered = {};
  function route() {
    const h = decodeURIComponent(location.hash.replace(/^#/, "")) || "roadmap";
    const [head, arg] = h.split("/");
    let view = head;
    if (head === "p") view = "roadmap";
    if (!views.includes(view)) view = "roadmap";

    views.forEach((v) => ($(`#view-${v}`).hidden = v !== view));
    $$(".tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === view));

    if (!rendered[view] || view === "review") { RENDER[view](); rendered[view] = true; }

    if (head === "p" && arg && BY_ID[arg]) {
      ui.open.add(arg);
      // make sure filters don't hide it
      if (!matches(BY_ID[arg])) { ui.query = ""; $("#search").value = ""; ui.diff.clear(); ui.platform = "all"; ui.status = "all"; renderRoadmapFilters(); }
      renderProblemLists();
      requestAnimationFrame(() => {
        const el = document.getElementById("prob-" + arg);
        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } else if (arg) {
      const el = document.getElementById(arg);
      if (el) requestAnimationFrame(() => {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
      });
    } else if (head !== "p") {
      window.scrollTo({ top: 0 });
    }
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
        <p>99 problems in learning order. Click a problem for the key idea, solution(s) and traps. Tick it when you can write it from memory.
        Turn on <b>Practice mode</b> to hide solutions until you've tried.</p>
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
      if (t) t.scrollIntoView({ behavior: "smooth" });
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
        <button class="star ${star ? "on" : ""}" data-star="${p.id}" title="Star for review" aria-label="Star for review">${star ? "★" : "☆"}</button>
        <span class="chev"><svg viewBox="0 0 16 16" width="14" height="14"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></span>
      </div>
      ${open ? problemDetail(p) : ""}
    </div>`;
  }

  function problemDetail(p, opts = {}) {
    const locked = state.practice && !ui.revealed.has(p.id) && !opts.unlocked;
    const blocks = [{ label: "Solution", sql: p.sql }].concat(p.alt || []);
    const pats = (p.patterns || []).filter((id) => PAT_BY_ID[id])
      .map((id) => `<a class="rchip" href="#patterns/pat-${id}">${esc(PAT_BY_ID[id].title)}</a>`).join("");
    const viz = (p.viz || []).filter((id) => VIZ_BY_ID[id])
      .map((id) => `<a class="rchip viz" href="#visuals/${id}">◐ ${esc(VIZ_BY_ID[id].title)}</a>`).join("");
    const linkText = p.platform === "Custom" ? "Open db-fiddle ↗" : `Open on ${p.platform} ↗`;
    return `
    <div class="pdetail">
      <div class="pd-actions">
        <a class="btn primary" href="${p.url}" target="_blank" rel="noopener">${linkText}</a>
        <button class="btn" data-timer="${p.id}">⏱ 15-min timer</button>
        <button class="btn" data-done="${p.id}">${state.done[p.id] ? "✓ Solved" : "Mark solved"}</button>
        <span class="dialect">${esc(p.dialect)}</span>
      </div>
      <p class="task"><b>Task</b>${md(p.task)}</p>
      <div class="idea ${locked ? "locked" : ""}"><span class="lbl">Key idea</span><span>${md(p.idea)}</span>${locked ? `<button class="btn small reveal" data-reveal="${p.id}">Show hint</button>` : ""}</div>
      ${codeBox(blocks, { locked, revealId: p.id })}
      ${p.gotchas && p.gotchas.length ? `<ul class="gotchas">${p.gotchas.map((g) => `<li>${md(g)}</li>`).join("")}</ul>` : ""}
      ${pats || viz ? `<div class="related">Related: ${pats}${viz}</div>` : ""}
      ${opts.noNotes ? "" : `<div class="notes"><label for="note-${p.id}">My notes</label>
        <textarea id="note-${p.id}" data-note="${p.id}" placeholder="Your own approach, mistakes you made, things to remember…">${esc(state.notes[p.id] || "")}</textarea></div>`}
    </div>`;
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
  }

  function rerenderProblem(id) {
    const el = document.getElementById("prob-" + id);
    if (el) el.outerHTML = problemRow(BY_ID[id]);
  }

  /* =======================================================================
     PATTERNS
     ======================================================================= */
  function renderPatterns() {
    const el = $("#view-patterns");
    const usedIn = (id) => ALL.filter((p) => (p.patterns || []).includes(id));
    const groups = window.PATTERN_GROUPS;
    el.innerHTML = `
      <div class="view-head">
        <h1>Code to remember</h1>
        <p>The reusable query shapes behind all 99 problems. Learn the <b>signals</b> (words in a question that should trigger a pattern)
        and the template. Each card links to the problems that use it.</p>
      </div>
      <div class="side-title">Before you submit: interview checklist</div>
      <div class="checklist">${window.CHECKLIST.map(([t, d]) => `<div class="check-item"><b>${esc(t)}</b>${esc(d)}</div>`).join("")}</div>
      <div class="pat-layout">
        <nav class="pat-toc">${groups.map((g) => `
          <div class="grp">${esc(g)}</div>
          ${window.PATTERNS.filter((p) => p.group === g).map((p) => `<a href="#patterns/pat-${p.id}">${esc(p.title)}</a>`).join("")}`).join("")}
        </nav>
        <div>${groups.map((g) => `
          <h2 class="pat-group-title">${esc(g)}</h2>
          ${window.PATTERNS.filter((p) => p.group === g).map((p) => {
            const probs = usedIn(p.id);
            return `
            <article class="pattern" id="pat-${p.id}">
              <h3>${esc(p.title)}</h3>
              ${p.why ? `<p class="why">${md(p.why)}</p>` : ""}
              ${p.signals && p.signals.length ? `<div class="signals"><span class="lbl">Signals</span>${p.signals.map((s) => `<span class="signal">${esc(s)}</span>`).join("")}</div>` : ""}
              ${p.table ? `<div class="vt-wrap"><table class="cmp-table"><thead><tr>${p.table.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
                <tbody>${p.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : ""}
              ${p.blocks.map((b) => codeBox([b])).join("")}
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
        <p>Interactive pictures of the concepts that are hardest to "see" from code alone. Click, drag the sliders, change the data.</p>
      </div>
      <div class="viz-nav">${window.VISUALS.map((v) => `<a class="rchip viz" href="#visuals/${v.id}">${esc(v.title)}</a>`).join("")}</div>
      ${window.VISUALS.map((v) => {
        const probs = ALL.filter((p) => (p.viz || []).includes(v.id));
        return `
        <article class="viz-card" id="${v.id}">
          <h3>${esc(v.title)}</h3>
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
            <span>Week ${p.week}</span><span>· ${esc(p.dialect)}</span>${state.star[p.id] ? "<span>★</span>" : ""}</div>
          <h2>${esc(label(p))}</h2>
          <p class="task" style="margin:0"><b>Task</b>${md(p.task)}</p>
          <div class="fc-steps">
            <a class="btn" href="${p.url}" target="_blank" rel="noopener">Open problem ↗</a>
            <button class="btn" data-timer="${p.id}">⏱ Start 15 min</button>
            ${ui.reviewStep < 1 ? `<button class="btn primary" id="rv-hint">Show key idea</button>` : ""}
            ${ui.reviewStep < 2 ? `<button class="btn ${ui.reviewStep === 1 ? "primary" : ""}" id="rv-sol">Show solution</button>` : ""}
          </div>
          ${ui.reviewStep >= 1 ? `<div class="idea"><span class="lbl">Key idea</span>${md(p.idea)}</div>` : ""}
          ${ui.reviewStep >= 2 ? `${codeBox([{ label: "Solution", sql: p.sql }].concat(p.alt || []))}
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

  const RENDER = { roadmap: renderRoadmap, patterns: renderPatterns, visuals: renderVisuals, review: renderReview };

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
    const t = e.target.closest("[data-done],[data-star],[data-toggle],[data-f],[data-cb],[data-copy],[data-reveal],[data-timer],#collapse-all,#rv-next,#rv-hint,#rv-sol");
    if (!t) return;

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
        ["done", "star", "notes"].forEach((k) => { if (d[k] && typeof d[k] === "object") state[k] = d[k]; });
        save(); Object.keys(rendered).forEach((k) => delete rendered[k]); route(); updateProgress(); toast("Progress imported");
      } catch (err) { toast("That file isn't a valid export"); }
    });
    e.target.value = "";
  });
  $("#reset-btn").addEventListener("click", () => {
    if (!confirm("Reset all progress, stars and notes? This can't be undone (export first if unsure).")) return;
    state.done = {}; state.star = {}; state.notes = {}; save();
    Object.keys(rendered).forEach((k) => delete rendered[k]); route(); updateProgress(); toast("Progress reset");
  });

  /* ---------------- boot ---------------- */
  window.addEventListener("hashchange", route);
  route();
  updateProgress();
})();
