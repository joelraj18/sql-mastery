# SQL Mastery: 10-Week Roadmap

A static study site for mastering SQL interview problems, from basics to advanced.
No build step, no dependencies: plain HTML/CSS/JS, so it runs straight on GitHub Pages.

## What's inside

- **Printable workbooks** (`downloads/SQL-Mastery-workbook-MySQL.pdf` and `…-PostgreSQL.pdf`, linked at the top
  of the Roadmap): every problem on its own A4 page with its tables, the expected output on the sample data and
  two ruled boxes to write your code in, plus an answer key at the back with every solution in that edition's
  dialect. For offline practice.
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
- **Coach chat** (💬 on every problem): a chat room per problem for practising how you think and talk in an
  interview. Type, or press the mic and just talk.
  - **Coach** mode critiques your approach (flaws, missing cases, better patterns); **Interviewer** mode runs a
    mock interview (clarifying questions, pushback, follow-ups, a rubric score); **Talk track** gives you the
    words to say at each step and rewrites your explanation.
  - **Check my query** runs your SQL (from *Try it* or pasted in the chat) on real PostgreSQL against the
    reference solution on the sample data *and* on generated edge-case data (duplicates, ties, NULLs, empty
    tables, and **boundary data** built from the solution's own comparisons: a value exactly on
    `area >= 3000000`, both ends of a `BETWEEN`, a string exactly N long for `CHAR_LENGTH(x) > N`, equal values
    for `w1.temperature > w2.temperature`, a row where `x + y` equals `z`, two events exactly
    `INTERVAL '10 minutes'` apart within the same `LAG` partition, every row of a date range moved onto
    its start, one row fewer or one more so a count lands on `HAVING COUNT(*) >= 5` or `run_len >= 3`, and for a
    `UNION ALL` a value that both halves return in the same output column (a movie titled like the top user),
    which `UNION` would silently de-duplicate; each is kept only if flipping `>`/`>=` changes the answer, so a
    `>` vs `>=` slip can't pass as correct; likewise a tie for the top value *inside one group* of a
    `RANK() OVER (PARTITION BY …)`, kept only if `ROW_NUMBER()` would answer differently, or a tie on the
    first of several window sort keys so the next one has to break it). Edge cases that would only test a
    database quirk are left out: a NULL whose expected answer changes when NULLs sort the other way
    (PostgreSQL puts them first in `DESC`, MySQL last), and for a NULL in a `GROUP BY`/`PARTITION BY` key
    both keeping a NULL group and leaving that row out count as right. Plus lint for classic traps (`= NULL`, `NOT IN` + NULL, WHERE on a LEFT JOIN's right table,
    integer division, `LIMIT 1` with ties…). The AI only judges correctness from these results, so it can't
    hallucinate a verdict. Row order is not judged (like LeetCode, unless the task asks), but when your rows are
    right and come back in a different order from the model answer's `ORDER BY` (on the sample or on any edge
    case; `ORDER BY COUNT(*) DESC` is matched to the column that computes it), the check says so.
  - **Your dialect is respected.** MySQL and SQL Server queries are translated to run in the browser's
    PostgreSQL. That covers `DATEADD`/`DATEDIFF(day, …)`/`DATEPART`/`DATETRUNC`, `DATE_FORMAT`/`FORMAT`,
    `TIMESTAMPDIFF`, `TOP n` (also in subqueries, `WITH TIES`), `IIF`/`IF`, `GROUP_CONCAT … SEPARATOR`,
    `STRING_AGG … WITHIN GROUP`, `SUM(cond)`/`AVG(cond)`, `<=>`, `CAST AS SIGNED`, `CROSS APPLY`, `LIKE '[a-z]%'`,
    recursive CTEs without `RECURSIVE`, `DELETE a FROM … JOIN`, `REGEXP` (case-insensitive, as in MySQL),
    `LEFT(date, 7)`, `TRUNCATE(x, d)`, `ADDDATE`, `UCASE`, a GROUP BY on a key column with its other columns
    selected, backticks/brackets and more. With MySQL picked,
    `/` is MySQL's decimal division (and `x / 0` is NULL), so a correct MySQL query isn't called integer
    division. When it would give different numbers in PostgreSQL/SQL Server you get a portability tip.
    Checked against the site's own solutions: 128/131 MySQL and 125/128 SQL Server versions pass (the rest
    are procedural code, which gets a clear "can't run this here" message, and one practice variant).
    Picked PostgreSQL but wrote MySQL syntax? It still checks the logic and warns you it wouldn't run.
  - **Local AI**: a Qwen3 model runs in the browser with WebLLM (WebGPU; Chrome/Edge on a laptop or desktop).
    Pick Balanced 4B (2.3 GB, default), Best 8B (4.6 GB), Fast 1.7B (1.0 GB) or Tiny 0.6B (0.3 GB); a pop-up
    asks before downloading. **Voice** uses Whisper (base.en, 77 MB; tiny and small also offered) in a Web
    Worker, with SQL-word clean-up (“co alesce” → `COALESCE`). Replies can be read aloud. Everything runs on
    your device: nothing you say or type is sent anywhere.
  - **Level** (Beginner / Intermediate / Expert, asked on first use, changeable at the top of the chat)
    changes the tone, depth and quick actions:
    - *Beginner*: **Explain the problem** (plain words, what each table holds, the expected output on the
      sample data), **Explain a term** (a 36-term glossary: JOIN, GROUP BY vs HAVING, NULL, window functions…,
      with examples on a made-up schema so they never give away an answer), hints that build up from a nudge
      to a fill-in-the-blanks skeleton, and every SQL term explained in replies.
    - *Expert*: **Performance review** (EXPLAIN plan, correlated SubPlans, non-sargable filters, repeated
      scans, index ideas, complexity of the approach), **Solve it another way** (a challenge to drop the
      technique you used, verified on the next check), **Harder follow-ups**, trade-offs for the talk track,
      and stats against an expert bar (correct on the first check, no hints, time vs the interview target).
  - Every check card shows **your result vs the expected one** (differing rows highlighted), the **edge case
    that breaks it** (its data, the expected and your output), **how your query ran step by step** (rows after
    each JOIN / WHERE / GROUP BY…) and **▶ Step through it visually**, which opens the step-through visualizer
    on your own query.
  - **Where did my row go?** When an expected row is missing, the check follows one of its values (e.g. a
    name) through your query's tables, JOINs and WHERE clauses and names the step that drops it, with why
    (an inner JOIN with no match, a condition that's NULL rather than TRUE…). For **extra or wrong rows** it
    follows the row's key instead: a JOIN that makes more rows for one key than any table has is flagged as a
    fan-out (why COUNT/SUM come out too big), and a row that shouldn't be there names the WHERE it slips through.
  - **Why are my numbers wrong?** When your rows line up with the expected ones but a value differs, the
    check compares the pairs and names the likely cause: integer division (`6` vs `6.96`), a percentage
    vs a fraction (×100), double counting (every value exactly ×2), counts off by one (`COUNT(*)` after a
    LEFT JOIN, a `>` vs `>=` boundary), rounding, or NULL where 0 was expected.
  - **Read my query** (Beginner) / **Narrate my query** (Talk track): your own SQL in plain English, in the
    order the database runs it (FROM → JOIN → WHERE → GROUP BY → SELECT → ORDER BY → LIMIT), with what each
    JOIN keeps or drops, what one output row means, and warnings for the classic traps (`<>` dropping NULL
    rows, a WHERE that turns a LEFT JOIN into an inner one, LIMIT without ORDER BY). In Talk track it's in
    the first person, ready to say out loud. Instant and exact: no model involved. After a check it adds
    the real row counts at each step; typing "explain my query" works too; UPDATE/DELETE, procedures and
    triggers are read as well (which rows change, what each SET does, the self-join DELETE trap).
  - With the AI model on, every prompt carries a one-line **session summary** (checks so far, what the last
    one failed on, hints used, solution seen, interview time), so the coach keeps its bearings after older
    turns are trimmed from its short context.
  - After your first correct check: **Mark this one solved** and a suggestion for the next unsolved problem
    with the same pattern, opened in the coach with one click.
  - **One change fixes it:** after a failed check, the coach tries single-token edits of *your* query
    (`= NULL` → `IS NULL`, `JOIN` → `LEFT JOIN`, `ROW_NUMBER` → `DENSE_RANK`, `>` ↔ `>=`, adding
    `COUNT(DISTINCT …)`, `OR … IS NULL`, `* 1.0`, a missing `PARTITION BY`, flipped `ASC`/`DESC`, `IN`/`EXISTS` and more) and runs each one on the
    sample and edge-case data. If one passes everything, it tells you where to look (Beginner and Intermediate:
    the area and line; Expert: just "one token away" at first), and **Show me the change** reveals a before/after
    diff you can put in *Try it*. Your next hint points at the same spot, and the AI is told the fix but asked to
    guide you to it rather than give it away.
  - **Spot the bug** (Intermediate / Expert): the reference solution with one planted bug (`>` → `>=`,
    `LEFT JOIN` → `JOIN`, `DENSE_RANK` → `ROW_NUMBER`, a dropped `IS NULL`, `UNION ALL` → `UNION`…). Each
    puzzle is checked on the edge-case data first, so the bug really breaks something; subtle ones still pass
    the sample data. Say what's wrong (judged without the AI), or paste a fix and the coach checks it. The
    reveal shows the data that exposes the bug, what the buggy query returns and the right answer.
  - **Quiz me** (Beginner): "which term is this?" with four options, from the glossary, starting with the
    concepts this problem uses.
  - **Speaking pace:** spoken messages show their length and words per minute (🎙 0:42 · 138 wpm). Filler
    words (um, like, basically, you know…) and pace feed the reply, the Talk track and the interview score.
  - **Interview clock:** in Interviewer mode, a timer against the target time for the problem's difficulty
    (Easy 5, Medium 12, Hard 20 min) turns amber at 75% and red past the target. If you go quiet for two
    minutes (75 s at Expert), the interviewer nudges you to keep talking, as a real one would.
  - **My progress & weak spots** (⋯ menu): what trips you up across every room (NULLs, ties, duplicates,
    `= NULL`, integer division, column names…), first-try accuracy, hints, bug and quiz scores, and the
    problems worth another go. Each weak spot has a **Practise it** button that opens an unsolved problem
    drilling that pattern. The coach warns you when a new problem has a trap you've fallen into before,
    and when a failed check repeats one of your patterns.
    - **Due for review:** solved problems come back 1, 3, 7, 14 and 30 days after each day you solved them.
      Opening one offers **Start from memory** (Interviewer mode with the clock running).
    - **Interview scores:** every *Score me* is kept, so you see each rubric area (Clarify, Plan, Correctness,
      Communication, Testing, Optimisation, Delivery) over time and which one to work on. The AI is told your
      weakest area too.
  - **Hints first:** if the AI writes out (nearly) the full solution without being asked, that code is folded
    behind "Show it anyway?". Your own queries are never folded.
  - Without WebGPU you get the built-in **offline coach**: the same query checks, progressive hints, edge
    cases, a scripted mock interview, talk-track scripts and a self-check score, all from per-problem
    interview notes (`assets/js/coach-data.js`).
  - Rooms are saved in IndexedDB and stay until you clear this site's data. ⋯ menu: all rooms, export a chat
    as Markdown, clear a chat, manage/remove downloaded models. Keys: Enter sends, Shift+Enter new line,
    Ctrl/⌘+M starts/stops the mic (or hold the mic button), Esc cancels a recording or closes the chat.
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
- Group / IDs / sync: `assets/js/group.js`, settings in `assets/js/config.js`. The top of `group.js` also keeps
  progress and profile the same in all open tabs.
- Printable workbooks: after changing problems, solutions or sample data, rebuild both PDFs with
  `npm i @electric-sql/pglite playwright && node tools/make-workbook.mjs`.
- Coach chat: UI, rooms, prompts and the offline coach in `assets/js/coach.js`; models, voice and the
  killable query-check worker in `assets/js/coach-ai.js` (+ `assets/js/workers/`); query checks, edge-case data
  and lint, plus the step trace, EXPLAIN, performance review, index ideas and hint skeletons, in
  `assets/js/coach-check.js`; per-problem interview notes and the beginner glossary in `assets/js/coach-data.js`.
