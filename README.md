# SQL Mastery: 10-Week Roadmap

A static study site for mastering SQL interview problems, from basics to advanced.
No build step, no dependencies: plain HTML/CSS/JS, so it runs straight on GitHub Pages.

## What's inside

- **Roadmap**: 99 problems (LeetCode + DataLemur + 2 custom exercises) in 10 weeks.
  Each problem has the task, the key idea, a full solution (plus alternative solutions), common traps,
  links to related patterns/visualizations, and a personal notes box.
  - Tick problems as solved, star them for review, filter by difficulty/platform/status, search (`/`).
  - **Practice mode** blurs solutions until you click *Reveal*.
  - **15-minute timer** on every problem (Week 10 is meant to be done timed).
- **Code to Remember**: reusable query patterns with the "signal words" that should trigger them:
  NULL handling, anti-joins, conditional aggregation, rates, relational division, top-N per group,
  running totals, rolling windows, LAG/LEAD, gaps & islands, retention, median/mode, pivot/unpivot,
  MySQL vs PostgreSQL date/string cheat sheets, DML, recursive CTEs, procedures and triggers.
- **Visualizations** (interactive): execution order, JOIN types, GROUP BY with WHERE vs HAVING,
  ROW_NUMBER/RANK/DENSE_RANK, window frames, LAG/LEAD, gaps & islands, pivot/unpivot,
  recursive CTE step-through, NULL three-valued logic.
- **Review**: flashcard drill over unsolved / starred / solved / per-week pools.

Progress, stars and notes are stored in your browser's `localStorage`. Use *Export progress* in the
footer to back them up or move them to another browser.

Dialects: LeetCode solutions are written for **MySQL** (LeetCode's default), DataLemur solutions for **PostgreSQL**.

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
- Patterns / cheat sheets: `assets/js/patterns.js`.
- Visualizations: `assets/js/visuals.js`.
