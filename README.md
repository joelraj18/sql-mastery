# SQL Mastery: 10-Week Roadmap

A static study site for mastering SQL interview problems, from basics to advanced.
No build step, no dependencies: plain HTML/CSS/JS, so it runs straight on GitHub Pages.

## What's inside

- **Roadmap**: 99 problems (LeetCode + DataLemur + 2 custom exercises) in 10 weeks.
  Each problem has the task, the key idea, a full solution (plus alternative solutions), common traps,
  links to related patterns/visualizations, and a personal notes box. Every problem has tabs:
  - **Solution** in the dialect you picked.
  - **▶ Visualize**: an animated, step-by-step walk-through of the solution on the problem's sample data,
    computed by real PostgreSQL in your browser ([PGlite](https://pglite.dev), loaded from jsdelivr the first
    time you open it). The query is split into the steps the database performs, grouped by section (each CTE,
    subquery, UNION part, then the main query), and the SQL for the current step is highlighted:
    - **JOIN**: both source tables above the joined rows; hover a joined row to see which source rows made it,
      unmatched sides are NULL-shaded.
    - **WHERE**: one ✓ / ✗ / NULL column per condition (split at AND / OR); dropped rows are struck out.
    - **GROUP BY / HAVING**: rows slide into colour bands, each band collapses into one summary row showing
      the aggregates (and the value each aggregate reads, e.g. the CASE inside a conditional SUM).
    - **Window functions**: partitions as colour bands, PARTITION / ORDER columns tagged; the animation walks
      each row and highlights its frame (running totals, rolling averages), the row LAG/LEAD copies from, or
      the rows a rank is computed against and its ties. Hover any value to see the same.
    - **SELECT / CASE**: new columns shaded, each CASE value tagged with the branch that fired.
    - **DISTINCT / ORDER BY / LIMIT**: duplicates struck, rows re-sorted, rows past the LIMIT/OFFSET cut.
    - **UNION**, correlated and uncorrelated subqueries, recursive CTEs, SQL functions (lc177).
    - **Writes**: DELETE/UPDATE preview of which rows change, then a before → after diff of every table
      (so trigger side effects show up), and the trigger rejecting bad input.

    *▶ Play all* runs every step in order; *↺ Replay* re-runs one; ← / → step through once you've clicked
    into the visualizer. Animations are skipped when your system asks for reduced motion.
  - **Try it**: write your own query, run it on the sample data and *Check answer* against the reference.
  - **Sample data**: the example tables, plus a setup script for your dialect (paste into db-fiddle).
  - **Concepts**: the interactive concept visuals that apply to that problem.
  - Tick problems as solved, star them for review, filter by difficulty/platform/status, search (`/`).
    The problem tabs are keyboard friendly too (← / →, Home, End).
  - **Practice mode** blurs solutions until you click *Reveal*.
  - **15-minute timer** on every problem (Week 10 is meant to be done timed).
- **SQL dialect switcher** (top bar): *Auto* (MySQL for LeetCode, PostgreSQL for DataLemur), **MySQL**,
  **PostgreSQL** or **SQL Server**. Every solution, alternative and pattern snippet switches. Each translated
  solution was run on MySQL 8, PostgreSQL 16 and SQL Server 2022 against the sample data and returns the same rows.
- **Code to Remember**: colour-coded by family (FD Foundations, JN Joins, AG Aggregation, WF Window functions,
  AN Analytics, DS Dates & strings, WP Write & procedural), each pattern with a short code (e.g. WF2) used everywhere
  it is linked. Reusable query patterns with the "signal words" that should trigger them:
  NULL handling, anti-joins, conditional aggregation, rates, relational division, top-N per group,
  running totals, rolling windows, LAG/LEAD, gaps & islands, retention, median/mode, pivot/unpivot,
  MySQL / PostgreSQL / SQL Server date & string cheat sheets, DML, recursive CTEs, procedures and triggers.
- **Visualizations** (interactive): execution order, JOIN types, GROUP BY with WHERE vs HAVING,
  relational division ("bought every product", with the COUNT(*) trap), median & mode (frequency tables with a
  running total), ROW_NUMBER/RANK/DENSE_RANK, window frames, LAG/LEAD, gaps & islands, retention
  (retained / reactivated / new / churned per month), pivot/unpivot, UNION / UNION ALL / INTERSECT / EXCEPT,
  recursive CTE step-through, NULL three-valued logic, conditional aggregation, rates & integer division per dialect,
  DELETE/UPDATE/trigger before → after, date maths per dialect, and string functions / LIKE / regex /
  STRING_AGG per dialect.
- **Review**: flashcard drill over unsolved / starred / solved / per-week pools.
- **Group**: everyone gets a unique public ID (e.g. `3FA9-C21B`), a private access code (`SQLM-XXXX-XXXX-XXXX`)
  and an optional name. Share your progress link; opening a friend's link adds them to your progress board
  (solved count and a per-week heat strip). Use your access code to sign in on another device.
  With live sync turned on (below), progress updates automatically and everyone who joins the same group name
  sees each other, with a green dot for who is **online now** (and which problem they're on, unless they turn
  that off), "last seen" times, a **Recent activity** feed and a count of people online on the Group tab.
  The board refreshes itself every 20 seconds.

Progress, stars and notes are stored in your browser's `localStorage`. Use *Export progress* in the
footer to back them up or move them to another browser.

## Live group progress (optional, free)

Share links work with no setup. For automatic sync across people and devices:

1. Create a free project at [supabase.com](https://supabase.com).
2. In its **SQL editor**, run [`supabase/schema.sql`](supabase/schema.sql). It creates one locked table and four
   functions (`sqlm_save`, `sqlm_load`, `sqlm_group`, `sqlm_ping`). Visitors can only call those functions; a row
   can only be changed with the access code that created it. After pulling a newer version of this site, run the
   file again: it upgrades in place and keeps your data.
3. In **Project Settings → API Keys**, copy the project URL and the **publishable** key (`sb_publishable_…`;
   older projects show a legacy `anon` key starting `eyJ…`, which also works) into
   [`assets/js/config.js`](assets/js/config.js) (optionally set `defaultGroup`), commit and push.

(Anyone can also paste a URL and key on the Group page to try it without editing the repo.)

> Some DataLemur links in the original list have moved. The site uses the current URLs:
> Patient Support 2/3/4 → `uncategorized-calls-percentage`, `patient-call-history`, `long-calls-growth`;
> Senior Managers → `senior-managers-reportees`; IBM db2 → `sql-ibm-db2-product-analytics`;
> Best-Selling Product → `best-selling-products`.

## Publish on GitHub Pages

1. Push this repository to GitHub.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Source: Deploy from a branch**, pick your branch
   (e.g. `main`) and folder **`/ (root)`**, then **Save**.
4. After a minute the site is live at `https://<your-username>.github.io/<repo-name>/`.

## Run locally

Open `index.html` directly in a browser, or serve the folder:

```bash
python3 -m http.server 8000
```

then visit http://localhost:8000.

## Editing content

- Problems: `assets/js/data.js` (one object per problem: `task`, `idea`, `sql`, `alt`, `gotchas`, `patterns`, `viz`).
- Solutions in all three dialects: `assets/js/solutions.js` (generated and engine-checked; edit it directly
  if you change a solution).
- Sample data per problem: `assets/js/seeds.js` (tables, column types, rows).
- Patterns / cheat sheets: `assets/js/patterns.js` (the `PATTERN_DIALECTS` block at the end holds the
  per-dialect versions).
- Concept visualizations: `assets/js/visuals.js` and `assets/js/visuals2.js`; which ones a problem shows comes
  from its `viz` list plus its patterns (`PAT2VIZ` in `assets/js/app.js`).
- Per-problem step-through visualizer: `assets/js/steps.js` (parses the solution into steps, runs each on PGlite,
  renders and animates it). Sandbox and the PGlite loader: `assets/js/lab.js`.
- Group / IDs / sync: `assets/js/group.js`, settings in `assets/js/config.js`.
