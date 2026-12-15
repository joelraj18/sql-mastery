/* =========================================================================
   Patterns: the code shapes worth memorising.
   "signals" = words in a problem statement that should trigger the pattern.
   ========================================================================= */
window.PATTERN_GROUPS = [
  "Foundations", "Joins", "Aggregation", "Window Functions",
  "Analytics", "Dates & Strings", "Write & Procedural"
];

window.PATTERNS = [
/* ---------------- Foundations ---------------- */
{
  id: "skeleton", group: "Foundations", title: "Query skeleton & execution order",
  signals: ["any problem"],
  why: "You WRITE in one order but the engine RUNS in another. This explains almost every 'why can't I use this alias / aggregate here' error.",
  blocks: [{ label: "Write order vs run order", sql: `SELECT   DISTINCT col, AGG(x) AS a, WIN() OVER (...)   -- 5. (window fns here) 6. DISTINCT
FROM     t1 JOIN t2 ON ...                              -- 1. build rows
WHERE    row_condition                                  -- 2. filter rows (no aggregates!)
GROUP BY col                                            -- 3. make groups
HAVING   AGG(x) > 10                                    -- 4. filter groups
ORDER BY a DESC                                         -- 7. aliases OK here
LIMIT    10 OFFSET 0;                                   -- 8.` }],
  notes: [
    "WHERE can't use aggregates or window functions → use HAVING, or wrap in a CTE.",
    "SELECT aliases aren't visible in WHERE (standard SQL). MySQL allows them in GROUP BY / HAVING; PostgreSQL allows them in GROUP BY and ORDER BY only.",
    "To filter on a window function result, compute it in a CTE/subquery and filter outside."
  ]
},
{
  id: "null", group: "Foundations", title: "NULL handling",
  signals: ["not equal to", "no value", "missing", "including those without"],
  why: "NULL means 'unknown'. Any comparison with it is UNKNOWN (not TRUE), so rows silently disappear.",
  blocks: [
    { label: "Comparisons", sql: `WHERE col IS NULL / IS NOT NULL         -- never = NULL
WHERE col <> 2 OR col IS NULL            -- keep NULLs explicitly
WHERE COALESCE(col, 0) <> 2              -- or replace them
-- NULL-safe equality
WHERE a <=> b                            -- MySQL
WHERE a IS NOT DISTINCT FROM b           -- PostgreSQL / standard` },
    { label: "Functions", sql: `COALESCE(a, b, 0)     -- first non-NULL (portable)
IFNULL(a, 0)          -- MySQL       |  NULLIF(x, 0) → NULL if x = 0
x / NULLIF(y, 0)      -- safe division: NULL instead of error` },
    { label: "Aggregates & NULL", sql: `COUNT(*)      -- counts rows (incl. NULLs)
COUNT(col)    -- skips NULLs
SUM/AVG/MIN/MAX(col)  -- skip NULLs; over 0 rows → NULL (COUNT → 0)
-- NOT IN trap: if the subquery returns ANY NULL, NOT IN returns nothing
WHERE id NOT IN (SELECT maybe_null_col FROM t)   -- dangerous
WHERE NOT EXISTS (SELECT 1 FROM t WHERE t.col = x.id)  -- safe` }
  ],
  notes: ["AVG ignores NULLs: AVG(bonus) ≠ AVG(COALESCE(bonus, 0)).", "GROUP BY puts all NULLs into one group."]
},
{
  id: "union", group: "Foundations", title: "UNION / UNION ALL tricks",
  signals: ["combine", "both columns", "categories even if 0", "unpivot", "two answers in one column"],
  why: "Stack rows from several queries. Great for unpivoting, 'both sides of a relationship', and fixed category lists.",
  blocks: [
    { label: "Stack both sides of a pair", sql: `SELECT requester_id AS id FROM friends
UNION ALL
SELECT accepter_id       FROM friends;      -- each friendship counts for both people` },
    { label: "Fixed categories (zero counts survive)", sql: `SELECT 'Low' AS category, COUNT(CASE WHEN income < 20000 THEN 1 END) AS n FROM accounts
UNION ALL
SELECT 'High', COUNT(CASE WHEN income > 50000 THEN 1 END) FROM accounts;` },
    { label: "ORDER BY/LIMIT per part (MySQL)", sql: `(SELECT name FROM a ORDER BY x DESC LIMIT 1)
UNION ALL
(SELECT title FROM b ORDER BY y DESC LIMIT 1);` }
  ],
  notes: ["UNION removes duplicates (slower). UNION ALL keeps them. Default to UNION ALL unless you need de-duplication.", "Columns are matched by position, names come from the first query."]
},
/* ---------------- Joins ---------------- */
{
  id: "joins", group: "Joins", title: "INNER vs LEFT, and ON vs WHERE",
  signals: ["for every / each X (even if none)", "including", "0 if none"],
  why: "LEFT JOIN keeps every row on the left. Where you put a filter decides whether those rows survive.",
  blocks: [
    { label: "Filter in ON keeps unmatched rows", sql: `-- every user, with their 2019 order count (0 if none)
SELECT u.user_id, COUNT(o.order_id) AS orders_2019
FROM users u
LEFT JOIN orders o
  ON o.buyer_id = u.user_id
 AND YEAR(o.order_date) = 2019        -- ✅ in ON: users w/o 2019 orders stay
GROUP BY u.user_id;
-- WHERE YEAR(o.order_date) = 2019     -- ❌ in WHERE: turns it into an INNER JOIN` },
    { label: "Same table, two roles", sql: `FROM calls c
JOIN phone_info caller   ON c.caller_id   = caller.caller_id
JOIN phone_info receiver ON c.receiver_id = receiver.caller_id` },
    { label: "FULL OUTER JOIN in MySQL", sql: `SELECT ... FROM a LEFT  JOIN b ON a.id = b.id
UNION
SELECT ... FROM a RIGHT JOIN b ON a.id = b.id;` }
  ],
  notes: ["After a LEFT JOIN, COUNT(right_table.col), not COUNT(*), to get 0 for no matches.", "Joins on non-unique keys multiply rows. Check grain before SUM."]
},
{
  id: "anti-join", group: "Joins", title: "Anti-join: rows with NO match",
  signals: ["never", "did not", "without", "missing", "not in"],
  why: "Three ways to say 'A rows that have no B row'. Know all three, prefer NOT EXISTS.",
  blocks: [{ label: "Three equivalent forms", sql: `-- 1) LEFT JOIN + IS NULL
SELECT c.* FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE o.id IS NULL;                 -- test the right table's key

-- 2) NOT EXISTS (NULL-safe, usually fastest)
SELECT c.* FROM customers c
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);

-- 3) NOT IN (only if subquery column can't be NULL!)
SELECT * FROM customers
WHERE id NOT IN (SELECT customer_id FROM orders WHERE customer_id IS NOT NULL);` }],
  notes: ["Semi-join (has at least one match): EXISTS (…) or IN (…). Avoid JOIN + DISTINCT for that."]
},
{
  id: "self-join", group: "Joins", title: "Self-join",
  signals: ["manager", "previous day", "pairs", "combinations", "compare rows in same table"],
  why: "Join a table to itself with role-named aliases: employee/manager, today/yesterday, topping1/topping2.",
  blocks: [
    { label: "Hierarchy (employee → manager)", sql: `SELECT e.name
FROM employee e
JOIN employee m ON e.manager_id = m.id
WHERE e.salary > m.salary;` },
    { label: "Row vs previous date", sql: `-- MySQL
JOIN weather y ON DATEDIFF(t.record_date, y.record_date) = 1
-- PostgreSQL
JOIN weather y ON t.record_date = y.record_date + 1` },
    { label: "Combinations without repeats", sql: `FROM toppings a
JOIN toppings b ON a.name < b.name
JOIN toppings c ON b.name < c.name     -- '<' = combinations, '<>' = permutations` }
  ],
  notes: []
},
{
  id: "cross-join", group: "Joins", title: "CROSS JOIN: build the full grid",
  signals: ["every combination", "each student for each subject", "including 0"],
  why: "When the answer needs rows for pairs that may not exist in the data, generate all pairs first, then LEFT JOIN the facts.",
  blocks: [{ label: "Grid + LEFT JOIN + COUNT", sql: `SELECT s.student_id, sub.subject_name, COUNT(e.student_id) AS attended
FROM students s
CROSS JOIN subjects sub
LEFT JOIN exams e
  ON e.student_id = s.student_id AND e.subject_name = sub.subject_name
GROUP BY s.student_id, sub.subject_name;` }],
  notes: ["Also used with calendars: CROSS JOIN a date series to fill missing days."]
},
/* ---------------- Aggregation ---------------- */
{
  id: "cond-agg", group: "Aggregation", title: "Conditional aggregation",
  signals: ["count of X and count of Y", "approved vs total", "per category columns", "odd/even"],
  why: "Many metrics in one pass over the table. The single most useful analytics pattern.",
  blocks: [
    { label: "Portable (CASE)", sql: `SELECT country,
       COUNT(*)                                              AS total,
       SUM(CASE WHEN state = 'approved' THEN 1 ELSE 0 END)  AS approved_cnt,
       SUM(CASE WHEN state = 'approved' THEN amount ELSE 0 END) AS approved_amt,
       COUNT(CASE WHEN state = 'approved' THEN 1 END)       AS approved_cnt2  -- NULL not counted
FROM transactions
GROUP BY country;` },
    { label: "MySQL booleans", sql: `SUM(state = 'approved')        -- TRUE = 1, FALSE = 0
AVG(status <> 'completed')     -- = rate directly
IF(cond, a, b)` },
    { label: "PostgreSQL FILTER", sql: `COUNT(*)    FILTER (WHERE event_type = 'click')
SUM(amount) FILTER (WHERE state = 'approved')` }
  ],
  notes: []
},
{
  id: "rates", group: "Aggregation", title: "Rates & percentages",
  signals: ["rate", "percentage", "fraction", "ratio", "CTR", "share"],
  why: "Getting the numerator AND denominator right (and avoiding integer division) is what these questions test.",
  blocks: [
    { label: "Templates", sql: `-- rate = AVG of a 0/1 flag
ROUND(AVG(CASE WHEN action = 'confirmed' THEN 1 ELSE 0 END), 2)

-- percentage, avoiding integer division (PostgreSQL!)
ROUND(100.0 * SUM(CASE WHEN cond THEN 1 ELSE 0 END) / COUNT(*), 2)
ROUND(COUNT(x)::DECIMAL / COUNT(*), 2)          -- or CAST(... AS DECIMAL)

-- safe division
numerator / NULLIF(denominator, 0)

-- weighted average (NOT AVG(price))
SUM(price * units) / SUM(units)` },
    { label: "Keep the denominator with LEFT JOIN", sql: `SELECT ROUND(COUNT(t.email_id)::DECIMAL / COUNT(e.email_id), 2)
FROM emails e
LEFT JOIN texts t
  ON t.email_id = e.email_id
 AND t.signup_action = 'Confirmed';     -- condition in ON, not WHERE` }
  ],
  notes: ["PostgreSQL: 1/2 = 0, ROUND(double, n) fails → cast to NUMERIC/DECIMAL.", "SQL Server: 1/2 = 0 too, and AVG of an INT column is an INT. Multiply by 1.0.", "MySQL: 1/2 = 0.5000 (decimal), so less dangerous."]
},
{
  id: "division", group: "Aggregation", title: "Relational division: 'bought ALL' / 'ONLY'",
  signals: ["all products", "every category", "only in", "exclusively"],
  why: "'For all' can't be expressed with a simple WHERE. Compare counts per group instead.",
  blocks: [
    { label: "ALL", sql: `SELECT customer_id
FROM purchases
GROUP BY customer_id
HAVING COUNT(DISTINCT product_id) = (SELECT COUNT(*) FROM products);` },
    { label: "ONLY within a range / set", sql: `HAVING MIN(sale_date) >= '2019-01-01'
   AND MAX(sale_date) <= '2019-03-31'          -- every sale in Q1

HAVING SUM(CASE WHEN product NOT IN ('A','B') THEN 1 ELSE 0 END) = 0  -- only A/B` }
  ],
  notes: []
},
/* ---------------- Window Functions ---------------- */
{
  id: "window-syntax", group: "Window Functions", title: "Window function syntax",
  signals: ["for each row, also show…", "rank", "previous", "running", "within each group"],
  why: "A window function computes over related rows WITHOUT collapsing them (unlike GROUP BY).",
  blocks: [
    { label: "Anatomy", sql: `FUNC(expr) OVER (
  PARTITION BY group_cols        -- restart per group (optional)
  ORDER BY sort_cols             -- order inside the group
  ROWS BETWEEN 2 PRECEDING AND CURRENT ROW   -- frame (optional)
)` },
    { label: "The toolbox", sql: `ROW_NUMBER()  RANK()  DENSE_RANK()  NTILE(4)  PERCENT_RANK()
LAG(col, n, default)  LEAD(col, n, default)
FIRST_VALUE(col)  LAST_VALUE(col)  NTH_VALUE(col, n)
SUM / AVG / COUNT / MIN / MAX (col) OVER (...)
COUNT(*) OVER (PARTITION BY x)        -- group size on every row
SUM(x)  OVER ()                       -- grand total on every row` },
    { label: "Named window", sql: `SELECT LAG(d, 1) OVER w, LAG(d, 2) OVER w
FROM t
WINDOW w AS (PARTITION BY user_id ORDER BY d);` }
  ],
  notes: [
    "With ORDER BY and no frame, the default frame is RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW (a running total, and ties are included together!).",
    "LAST_VALUE needs ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING to see the real last row.",
    "Can't use window functions in WHERE/GROUP BY/HAVING: wrap in a CTE."
  ]
},
{
  id: "top-n", group: "Window Functions", title: "Top-N per group",
  signals: ["top 3 in each", "highest per department", "best-selling per category", "Nth event per user"],
  why: "The most asked window-function question. Aggregate → rank → filter.",
  blocks: [{ label: "Template", sql: `WITH ranked AS (
  SELECT dept, name, salary,
         DENSE_RANK() OVER (PARTITION BY dept ORDER BY salary DESC) AS rnk
  FROM employees
)
SELECT dept, name, salary
FROM ranked
WHERE rnk <= 3;` }],
  notes: [
    "ROW_NUMBER: exactly N rows, ties broken arbitrarily (add tie-breakers!).",
    "RANK: ties share rank, then gaps (1,1,3). 'Top N rows incl. ties.'",
    "DENSE_RANK: ties share rank, no gaps (1,1,2). 'Top N distinct values.'",
    "PostgreSQL shortcut for top-1: SELECT DISTINCT ON (dept) … ORDER BY dept, salary DESC.",
    "SQL Server: TOP (n) WITH TIES returns the top n rows plus any rows tied with the last one."
  ]
},
{
  id: "nth", group: "Window Functions", title: "Nth highest value (return NULL if missing)",
  signals: ["second highest", "Nth highest", "return null if none"],
  why: "Classic: must handle duplicates and the 'doesn't exist' case.",
  blocks: [{ label: "Three ways", sql: `-- scalar subquery → NULL when empty
SELECT (SELECT DISTINCT salary FROM employee
        ORDER BY salary DESC LIMIT 1 OFFSET 1) AS second_highest;

-- MAX below MAX
SELECT MAX(salary) FROM employee
WHERE salary < (SELECT MAX(salary) FROM employee);

-- DENSE_RANK (generalises to N)
SELECT MAX(salary) FROM (
  SELECT salary, DENSE_RANK() OVER (ORDER BY salary DESC) AS r FROM employee
) t WHERE r = 2;` }],
  notes: []
},
{
  id: "latest", group: "Window Functions", title: "First / latest row per group",
  signals: ["first order", "most recent", "launch month", "price as of date"],
  why: "Pick one row per entity based on a date.",
  blocks: [
    { label: "ROW_NUMBER", sql: `WITH r AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY order_date) AS rn
  FROM orders
)
SELECT * FROM r WHERE rn = 1;            -- DESC for latest` },
    { label: "Tuple IN (MySQL / PG)", sql: `SELECT * FROM orders
WHERE (customer_id, order_date) IN (
  SELECT customer_id, MIN(order_date) FROM orders GROUP BY customer_id
);` },
    { label: "As of a date (with default)", sql: `... WHERE change_date <= '2019-08-16'   -- filter BEFORE ranking
-- then LEFT JOIN from the full entity list, COALESCE(price, default)` }
  ],
  notes: ["Use RANK instead of ROW_NUMBER if several rows can tie on the latest date and you need them all."]
},
{
  id: "running", group: "Window Functions", title: "Running totals / cumulative sums",
  signals: ["cumulative", "so far", "running", "until the limit"],
  why: "SUM() OVER (ORDER BY …) adds up everything up to the current row.",
  blocks: [{ label: "Template", sql: `SELECT turn, weight,
       SUM(weight) OVER (ORDER BY turn) AS running_weight,
       SUM(weight) OVER (ORDER BY turn
                         ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS explicit,
       100.0 * SUM(weight) OVER (ORDER BY turn) / SUM(weight) OVER () AS pct_of_total
FROM queue;` }],
  notes: ["If ORDER BY values tie, the default RANGE frame adds the tied rows together. Use ROWS for a strict row-by-row total."]
},
{
  id: "rolling", group: "Window Functions", title: "Rolling / moving averages",
  signals: ["rolling", "moving average", "last 7 days", "3-day average"],
  why: "Frame clause limits the window to the N previous rows (or a date range).",
  blocks: [{ label: "ROWS vs RANGE", sql: `-- last 3 ROWS (fine when exactly one row per day, no gaps)
AVG(x) OVER (PARTITION BY user_id ORDER BY d
             ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)

-- last 7 calendar DAYS (handles gaps)
SUM(x) OVER (ORDER BY d RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW)   -- MySQL
SUM(x) OVER (ORDER BY d RANGE BETWEEN INTERVAL '6 days' PRECEDING AND CURRENT ROW) -- PostgreSQL` }],
  notes: ["Aggregate to one row per day BEFORE applying the frame.", "To only show complete windows, filter ROW_NUMBER() >= N outside."]
},
{
  id: "lag-lead", group: "Window Functions", title: "LAG / LEAD: compare with neighbours",
  signals: ["previous", "next", "growth", "change", "within X minutes", "swap", "session start/stop"],
  why: "Look one (or n) rows back/forward inside a partition without a self-join.",
  blocks: [
    { label: "Growth %", sql: `SELECT yr, product_id, spend,
       LAG(spend) OVER (PARTITION BY product_id ORDER BY yr) AS prev,
       ROUND(100.0 * (spend - LAG(spend) OVER (PARTITION BY product_id ORDER BY yr))
             / LAG(spend) OVER (PARTITION BY product_id ORDER BY yr), 2) AS yoy_pct
FROM yearly;` },
    { label: "Gap to previous event", sql: `WITH g AS (
  SELECT *, LAG(ts) OVER (PARTITION BY card, merchant, amount ORDER BY ts) AS prev_ts
  FROM payments
)
SELECT COUNT(*) FROM g WHERE ts - prev_ts <= INTERVAL '10 minutes';` },
    { label: "Pair start with stop", sql: `SELECT status, ts AS start_ts,
       LEAD(ts) OVER (PARTITION BY server_id ORDER BY ts) AS stop_ts
FROM server_events;     -- keep rows WHERE status = 'start'` }
  ],
  notes: ["LAG(col, n, default): the third arg replaces the NULL at the edge."]
},
/* ---------------- Analytics ---------------- */
{
  id: "islands", group: "Analytics", title: "Gaps & islands (consecutive streaks)",
  signals: ["consecutive days/years/weeks", "streak", "3 or more in a row"],
  why: "In a run of consecutive values, value − ROW_NUMBER() is constant. That constant labels the island.",
  blocks: [
    { label: "Integers / ids", sql: `WITH g AS (
  SELECT *, id - ROW_NUMBER() OVER (ORDER BY id) AS grp
  FROM stadium WHERE people >= 100
)
SELECT * FROM (
  SELECT *, COUNT(*) OVER (PARTITION BY grp) AS run_len FROM g
) t WHERE run_len >= 3;` },
    { label: "Dates (PostgreSQL)", sql: `WITH days AS (SELECT DISTINCT user_id, ts::date AS d FROM tx),
g AS (
  SELECT user_id, d,
         d - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY d)::int AS grp
  FROM days
)
SELECT user_id, MIN(d) AS start, MAX(d) AS finish, COUNT(*) AS len
FROM g GROUP BY user_id, grp HAVING COUNT(*) >= 3;` },
    { label: "Dates (MySQL)", sql: `DATE_SUB(d, INTERVAL ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY d) DAY) AS grp` }
  ],
  notes: ["De-duplicate first (DISTINCT day/week), otherwise duplicates break the arithmetic.", "For fixed small N, LAG(d, N-1) and checking d − lag = N−1 also works."]
},
{
  id: "retention", group: "Analytics", title: "Retention, reactivation, day-1",
  signals: ["active in both months", "returned", "reactivated", "logged in the next day"],
  why: "Compare a user's activity in period P with period P−1 using EXISTS / NOT EXISTS.",
  blocks: [
    { label: "Retained (active now AND last month)", sql: `SELECT COUNT(DISTINCT c.user_id)
FROM actions c
WHERE DATE_TRUNC('month', c.d) = '2022-07-01'
  AND EXISTS (SELECT 1 FROM actions p
              WHERE p.user_id = c.user_id
                AND DATE_TRUNC('month', p.d) = DATE_TRUNC('month', c.d) - INTERVAL '1 month');` },
    { label: "Reactivated (now, NOT last month)", sql: `... AND NOT EXISTS (same subquery) ...` },
    { label: "Day-1 retention (MySQL)", sql: `WITH f AS (SELECT player_id, MIN(event_date) AS first_day FROM activity GROUP BY player_id)
SELECT ROUND(COUNT(a.player_id) / COUNT(*), 2)
FROM f LEFT JOIN activity a
  ON a.player_id = f.player_id AND a.event_date = f.first_day + INTERVAL 1 DAY;` }
  ],
  notes: []
},
{
  id: "median-mode", group: "Analytics", title: "Median, percentiles, mode",
  signals: ["median", "percentile", "most frequent", "mode"],
  why: "PostgreSQL has ordered-set aggregates; MySQL needs a window-function workaround.",
  blocks: [
    { label: "PostgreSQL", sql: `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x)   -- interpolated median
PERCENTILE_DISC(0.5) WITHIN GROUP (ORDER BY x)   -- actual value
MODE() WITHIN GROUP (ORDER BY x)                  -- one mode
-- expand a frequency table
FROM freq CROSS JOIN LATERAL generate_series(1, freq.num_users)` },
    { label: "MySQL median", sql: `SELECT AVG(x) AS median FROM (
  SELECT x,
         ROW_NUMBER() OVER (ORDER BY x) AS rn,
         COUNT(*)     OVER ()           AS n
  FROM t
) s
WHERE rn IN (FLOOR((n + 1) / 2), CEIL((n + 1) / 2));` },
    { label: "Mode with ties", sql: `SELECT x FROM t GROUP BY x
HAVING COUNT(*) = (SELECT MAX(c) FROM (SELECT COUNT(*) c FROM t GROUP BY x) m);` }
  ],
  notes: []
},
{
  id: "pivot", group: "Analytics", title: "Pivot & unpivot",
  signals: ["one column per month", "rows to columns", "columns to rows"],
  why: "Long → wide with conditional aggregation; wide → long with UNION ALL.",
  blocks: [
    { label: "Pivot (long → wide)", sql: `SELECT id,
       SUM(CASE WHEN month = 'Jan' THEN revenue END) AS Jan_Revenue,
       SUM(CASE WHEN month = 'Feb' THEN revenue END) AS Feb_Revenue
FROM department
GROUP BY id;` },
    { label: "Unpivot (wide → long)", sql: `SELECT product_id, 'store1' AS store, store1 AS price FROM products WHERE store1 IS NOT NULL
UNION ALL
SELECT product_id, 'store2', store2 FROM products WHERE store2 IS NOT NULL;` }
  ],
  notes: []
},
/* ---------------- Dates & Strings ---------------- */
{
  id: "dates", group: "Dates & Strings", title: "Date functions: MySQL vs PostgreSQL",
  signals: ["per month", "year", "days between", "within N days", "last 30 days"],
  why: "LeetCode = MySQL, DataLemur = PostgreSQL. Date syntax is where they differ most.",
  table: {
    head: ["Task", "MySQL", "PostgreSQL"],
    rows: [
      ["Year / month number", "YEAR(d), MONTH(d)", "EXTRACT(YEAR FROM d), DATE_PART('month', d)"],
      ["'2024-03' label", "DATE_FORMAT(d, '%Y-%m')", "TO_CHAR(d, 'YYYY-MM')"],
      ["'Mar-2024' label", "DATE_FORMAT(d, '%b-%Y')", "TO_CHAR(d, 'Mon-YYYY')"],
      ["Truncate to month", "DATE_FORMAT(d, '%Y-%m-01')", "DATE_TRUNC('month', d)"],
      ["Add days", "DATE_ADD(d, INTERVAL 1 DAY)", "d + INTERVAL '1 day'  /  date + 1"],
      ["Days between", "DATEDIFF(later, earlier)", "later::date - earlier::date"],
      ["Timestamp → date", "DATE(ts)", "ts::date  /  CAST(ts AS DATE)"],
      ["Seconds between", "TIMESTAMPDIFF(SECOND, a, b)", "EXTRACT(EPOCH FROM b - a)"],
      ["Day of week", "DAYOFWEEK(d)  (1 = Sun)", "EXTRACT(DOW FROM d)  (0 = Sun)"],
      ["Today", "CURDATE(), NOW()", "CURRENT_DATE, NOW()"]
    ]
  },
  blocks: [{ label: "Safe date ranges", sql: `-- half-open: no end-of-day / month-length bugs
WHERE ts >= '2020-02-01' AND ts < '2020-03-01'

-- BETWEEN is inclusive on BOTH ends; with timestamps '2022-08-04' = midnight
WHERE ts BETWEEN '2022-08-01' AND '2022-08-04'   -- ❌ misses most of Aug 4` }],
  notes: []
},
{
  id: "strings", group: "Dates & Strings", title: "String functions & regex",
  signals: ["capitalize", "length", "valid email", "comma-separated list", "starts with"],
  why: "",
  table: {
    head: ["Task", "MySQL", "PostgreSQL"],
    rows: [
      ["Length (characters)", "CHAR_LENGTH(s)", "LENGTH(s)"],
      ["Concatenate", "CONCAT(a, b)", "a || b  /  CONCAT(a, b)"],
      ["Substring", "SUBSTRING(s, 2), LEFT(s, 1), RIGHT(s, 3)", "SUBSTRING(s, 2), LEFT(s, 1), RIGHT(s, 3)"],
      ["Case", "UPPER, LOWER", "UPPER, LOWER, INITCAP"],
      ["Group into list", "GROUP_CONCAT(DISTINCT x ORDER BY x SEPARATOR ',')", "STRING_AGG(DISTINCT x, ',' ORDER BY x)"],
      ["Pattern", "LIKE 'Turbo%'  (case-insens. by default)", "LIKE (case-sens.), ILIKE (insens.)"],
      ["Regex match", "REGEXP_LIKE(s, '^a', 'c') / s REGEXP '^a'", "s ~ '^a'  (~* insensitive)"],
      ["Position", "LOCATE('@', s)", "POSITION('@' IN s)"],
      ["Replace / trim", "REPLACE(s, a, b), TRIM(s)", "REPLACE(s, a, b), TRIM(s)"]
    ]
  },
  blocks: [{ label: "Regex cheat", sql: `^  start      $  end        .  any char (escape: \\. or [.])
[A-Za-z]  one letter    [A-Za-z0-9_.-]*  zero+ of these    +  one or more
-- valid email: starts with letter, allowed chars, exact domain
'^[A-Za-z][A-Za-z0-9_.-]*@leetcode[.]com$'` }],
  notes: ["SQL strings are 1-indexed."]
},
/* ---------------- Write & Procedural ---------------- */
{
  id: "dml", group: "Write & Procedural", title: "DELETE / UPDATE / INSERT",
  signals: ["delete duplicates", "swap values", "update in place"],
  why: "",
  blocks: [
    { label: "Delete duplicates, keep smallest id", sql: `-- MySQL
DELETE p1 FROM person p1
JOIN person p2 ON p1.email = p2.email AND p1.id > p2.id;
-- PostgreSQL
DELETE FROM person p1 USING person p2
WHERE p1.email = p2.email AND p1.id > p2.id;
-- Any engine: keep ROW_NUMBER = 1
DELETE FROM person WHERE id IN (
  SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY email ORDER BY id) rn
                  FROM person) t WHERE rn > 1);` },
    { label: "Update with CASE / join", sql: `UPDATE salary SET sex = CASE sex WHEN 'm' THEN 'f' ELSE 'm' END;

-- MySQL update from another table
UPDATE emp e JOIN dept d ON e.dept_id = d.id SET e.bonus = d.bonus_pct * e.salary;
-- PostgreSQL
UPDATE emp e SET bonus = d.bonus_pct * e.salary FROM dept d WHERE e.dept_id = d.id;` },
    { label: "Insert / upsert", sql: `INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y');
INSERT INTO t (a, b) SELECT a, b FROM staging;
-- MySQL upsert
INSERT INTO t (id, v) VALUES (1, 10) ON DUPLICATE KEY UPDATE v = VALUES(v);
-- PostgreSQL upsert
INSERT INTO t (id, v) VALUES (1, 10) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v;` },
    { label: "DDL basics", sql: `CREATE TABLE orders (
  id          INT PRIMARY KEY,
  customer_id INT NOT NULL REFERENCES customers(id),
  amount      DECIMAL(10,2) CHECK (amount >= 0),
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE orders ADD COLUMN status VARCHAR(20) DEFAULT 'new';
CREATE INDEX idx_orders_customer ON orders(customer_id);
TRUNCATE TABLE t;   -- remove all rows fast     DROP TABLE t;   -- remove table` }
  ],
  notes: ["Run a SELECT with the same WHERE before any DELETE/UPDATE.", "Wrap risky changes in BEGIN … ROLLBACK/COMMIT."]
},
{
  id: "recursive", group: "Write & Procedural", title: "Recursive CTE",
  signals: ["hierarchy", "org chart", "all levels", "generate a sequence", "path"],
  why: "An anchor query + a recursive query that references the CTE itself, repeated until it returns no rows.",
  blocks: [
    { label: "Org chart with levels", sql: `WITH RECURSIVE org AS (
  SELECT id, name, manager_id, 1 AS lvl          -- anchor: the root(s)
  FROM employees
  WHERE manager_id IS NULL
  UNION ALL
  SELECT e.id, e.name, e.manager_id, o.lvl + 1   -- step: children of previous level
  FROM employees e
  JOIN org o ON e.manager_id = o.id
)
SELECT * FROM org ORDER BY lvl;` },
    { label: "Generate numbers / dates", sql: `WITH RECURSIVE nums AS (
  SELECT 1 AS n
  UNION ALL
  SELECT n + 1 FROM nums WHERE n < 10        -- stop condition!
)
SELECT * FROM nums;
-- PostgreSQL shortcut: SELECT generate_series('2024-01-01'::date, '2024-01-31', '1 day');` }
  ],
  notes: ["Always have a termination condition. Use a depth counter if data may contain cycles.", "MySQL 8+ and PostgreSQL need the RECURSIVE keyword; SQL Server must leave it out and needs UNION ALL."]
},
{
  id: "procs", group: "Write & Procedural", title: "Stored procedures & functions",
  signals: ["reusable", "parameterised", "CALL"],
  why: "",
  blocks: [
    { label: "MySQL procedure", sql: `DELIMITER $$
CREATE PROCEDURE get_dept_total(IN p_dept VARCHAR(20), OUT p_total DECIMAL(12,2))
BEGIN
  DECLARE v_cnt INT DEFAULT 0;
  SELECT COUNT(*), SUM(salary) INTO v_cnt, p_total
  FROM employees WHERE dept = p_dept;
  IF v_cnt = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'unknown dept';
  END IF;
END $$
DELIMITER ;

CALL get_dept_total('Eng', @t);  SELECT @t;` },
    { label: "MySQL function", sql: `CREATE FUNCTION getNthHighestSalary(N INT) RETURNS INT
BEGIN
  SET N = N - 1;
  RETURN (SELECT DISTINCT salary FROM Employee ORDER BY salary DESC LIMIT 1 OFFSET N);
END` },
    { label: "PostgreSQL function (plpgsql)", sql: `CREATE OR REPLACE FUNCTION dept_total(p_dept TEXT)
RETURNS NUMERIC LANGUAGE plpgsql AS $$
DECLARE v_total NUMERIC;
BEGIN
  SELECT SUM(salary) INTO v_total FROM employees WHERE dept = p_dept;
  RETURN COALESCE(v_total, 0);
END; $$;

SELECT dept_total('Eng');
-- PG 11+: CREATE PROCEDURE ... ; CALL proc(...);` }
  ],
  notes: []
},
{
  id: "triggers", group: "Write & Procedural", title: "Triggers",
  signals: ["audit log", "automatically when", "validate on insert"],
  why: "Code that runs automatically BEFORE/AFTER INSERT/UPDATE/DELETE, once per row. OLD = previous row, NEW = new row.",
  blocks: [
    { label: "MySQL", sql: `CREATE TRIGGER trg_audit
AFTER UPDATE ON employees
FOR EACH ROW
BEGIN
  INSERT INTO salary_audit(emp_id, old_salary, new_salary)
  VALUES (OLD.id, OLD.salary, NEW.salary);
END;

CREATE TRIGGER trg_validate
BEFORE INSERT ON employees
FOR EACH ROW
BEGIN
  IF NEW.salary < 0 THEN SET NEW.salary = 0; END IF;   -- BEFORE can modify NEW
END;` },
    { label: "PostgreSQL (function + trigger)", sql: `CREATE FUNCTION audit_fn() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO salary_audit(emp_id, old_salary, new_salary)
  VALUES (OLD.id, OLD.salary, NEW.salary);
  RETURN NEW;
END; $$;

CREATE TRIGGER trg_audit AFTER UPDATE ON employees
FOR EACH ROW EXECUTE FUNCTION audit_fn();` }
  ],
  notes: ["INSERT triggers have only NEW, DELETE triggers only OLD, UPDATE has both."]
}
];

/* Interview checklist shown at the top of the Patterns page */
window.CHECKLIST = [
  ["Grain", "What is one row of the output? One row of each input? Will a join multiply rows?"],
  ["NULLs", "Can the column be NULL? Does a comparison or NOT IN silently drop rows?"],
  ["Ties", "ROW_NUMBER vs RANK vs DENSE_RANK? Is there a tie-breaker in the spec?"],
  ["Duplicates", "COUNT(DISTINCT …)? Same person/day appearing twice?"],
  ["Empty / missing", "Should 0 or NULL rows appear (LEFT JOIN, CROSS JOIN grid, scalar subquery)?"],
  ["Division", "Integer division? Divide by zero? Correct denominator?"],
  ["Dates", "Inclusive end? Timestamp vs date? Year boundary?"],
  ["Output", "Exact column names, rounding, sort order?"]
];

/* =========================================================================
   Dialect layer for the patterns above.
   When a dialect is picked at the top of the page:
     only: block is shown only for these dialects (all are shown in "Auto")
     v:    per-dialect version of the block's code
   add: extra blocks, cols: extra table column per row (SQL Server).
   ========================================================================= */
window.PATTERN_DIALECTS = {
  skeleton: {
    "Write order vs run order": { v: { sqlserver: `SELECT   DISTINCT TOP (10) col, AGG(x) AS a, WIN() OVER (...)  -- 5. window fns 6. DISTINCT 8. TOP
FROM     t1 JOIN t2 ON ...                              -- 1. build rows
WHERE    row_condition                                  -- 2. filter rows (no aggregates!)
GROUP BY col                                            -- 3. make groups
HAVING   AGG(x) > 10                                    -- 4. filter groups
ORDER BY a DESC;                                        -- 7. aliases OK here
-- paging instead of TOP: ORDER BY a DESC OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY;` } }
  },
  null: {
    "Comparisons": { v: {
      mysql: `WHERE col IS NULL / IS NOT NULL         -- never = NULL
WHERE col <> 2 OR col IS NULL            -- keep NULLs explicitly
WHERE COALESCE(col, 0) <> 2              -- or replace them
WHERE a <=> b                            -- NULL-safe equality (MySQL)`,
      postgres: `WHERE col IS NULL / IS NOT NULL         -- never = NULL
WHERE col <> 2 OR col IS NULL            -- keep NULLs explicitly
WHERE COALESCE(col, 0) <> 2              -- or replace them
WHERE a IS NOT DISTINCT FROM b           -- NULL-safe equality`,
      sqlserver: `WHERE col IS NULL / IS NOT NULL         -- never = NULL
WHERE col <> 2 OR col IS NULL            -- keep NULLs explicitly
WHERE ISNULL(col, 0) <> 2                -- or replace them (COALESCE works too)
WHERE a IS NOT DISTINCT FROM b           -- NULL-safe equality (SQL Server 2022+)` } },
    "Functions": { v: {
      postgres: `COALESCE(a, b, 0)     -- first non-NULL (portable)
NULLIF(x, 0)          -- NULL if x = 0
x / NULLIF(y, 0)      -- safe division: NULL instead of error`,
      sqlserver: `COALESCE(a, b, 0)     -- first non-NULL (portable)
ISNULL(a, 0)          -- SQL Server, exactly 2 args  |  NULLIF(x, 0) → NULL if x = 0
x / NULLIF(y, 0)      -- safe division: NULL instead of error` } }
  },
  union: {
    "ORDER BY/LIMIT per part (MySQL)": { label: "ORDER BY / LIMIT per part", v: {
      postgres: `(SELECT name FROM a ORDER BY x DESC LIMIT 1)
UNION ALL
(SELECT title FROM b ORDER BY y DESC LIMIT 1);`,
      sqlserver: `SELECT * FROM (SELECT TOP 1 name  FROM a ORDER BY x DESC) t1
UNION ALL
SELECT * FROM (SELECT TOP 1 title FROM b ORDER BY y DESC) t2;   -- wrap each part` } }
  },
  joins: {
    "Filter in ON keeps unmatched rows": { v: { postgres: `-- every user, with their 2019 order count (0 if none)
SELECT u.user_id, COUNT(o.order_id) AS orders_2019
FROM users u
LEFT JOIN orders o
  ON o.buyer_id = u.user_id
 AND EXTRACT(YEAR FROM o.order_date) = 2019   -- ✅ in ON: users w/o 2019 orders stay
GROUP BY u.user_id;
-- WHERE EXTRACT(YEAR FROM o.order_date) = 2019  -- ❌ in WHERE: turns it into an INNER JOIN` } },
    "FULL OUTER JOIN in MySQL": { label: "FULL OUTER JOIN", v: {
      postgres: `SELECT ... FROM a FULL OUTER JOIN b ON a.id = b.id;   -- built in`,
      sqlserver: `SELECT ... FROM a FULL OUTER JOIN b ON a.id = b.id;   -- built in` } }
  },
  "self-join": {
    "Row vs previous date": { v: {
      mysql: `JOIN weather y ON DATEDIFF(t.record_date, y.record_date) = 1`,
      postgres: `JOIN weather y ON t.record_date = y.record_date + 1`,
      sqlserver: `JOIN weather y ON y.record_date = DATEADD(day, -1, t.record_date)` } }
  },
  "cond-agg": {
    "MySQL booleans": { only: ["mysql"] },
    "PostgreSQL FILTER": { only: ["postgres"] },
    add: [{ label: "SQL Server IIF", only: ["sqlserver"], sql: `SUM(IIF(state = 'approved', 1, 0))          -- no booleans inside SUM/AVG
AVG(CASE WHEN status <> 'completed' THEN 1.0 ELSE 0 END)   -- 1.0, not 1: AVG of INT is INT!` }]
  },
  rates: {
    "Templates": { v: {
      mysql: `-- rate = AVG of a 0/1 flag (MySQL can AVG the boolean directly)
ROUND(AVG(action = 'confirmed'), 2)

-- percentage (MySQL '/' is already decimal division)
ROUND(100 * SUM(cond) / COUNT(*), 2)

-- safe division: x / 0 gives NULL in MySQL, but say it explicitly
numerator / NULLIF(denominator, 0)

-- weighted average (NOT AVG(price))
SUM(price * units) / SUM(units)`,
      sqlserver: `-- rate = AVG of a 0/1 flag: use 1.0 or SQL Server returns an INT
ROUND(AVG(CASE WHEN action = 'confirmed' THEN 1.0 ELSE 0 END), 2)

-- percentage, avoiding integer division (INT / INT = INT!)
ROUND(100.0 * SUM(CASE WHEN cond THEN 1 ELSE 0 END) / COUNT(*), 2)
CAST(COUNT(x) AS DECIMAL(10,4)) / COUNT(*)

-- safe division
numerator / NULLIF(denominator, 0)

-- weighted average (NOT AVG(price))
SUM(price * units) * 1.0 / SUM(units)` } },
    "Keep the denominator with LEFT JOIN": { v: {
      mysql: `SELECT ROUND(COUNT(t.email_id) / COUNT(e.email_id), 2)
FROM emails e
LEFT JOIN texts t
  ON t.email_id = e.email_id
 AND t.signup_action = 'Confirmed';     -- condition in ON, not WHERE`,
      sqlserver: `SELECT ROUND(COUNT(t.email_id) * 1.0 / COUNT(e.email_id), 2)
FROM emails e
LEFT JOIN texts t
  ON t.email_id = e.email_id
 AND t.signup_action = 'Confirmed';     -- condition in ON, not WHERE` } }
  },
  nth: {
    "Three ways": { v: { sqlserver: `-- scalar subquery → NULL when empty
SELECT (SELECT DISTINCT salary FROM employee
        ORDER BY salary DESC OFFSET 1 ROWS FETCH NEXT 1 ROWS ONLY) AS second_highest;

-- MAX below MAX
SELECT MAX(salary) FROM employee
WHERE salary < (SELECT MAX(salary) FROM employee);

-- DENSE_RANK (generalises to N)
SELECT MAX(salary) FROM (
  SELECT salary, DENSE_RANK() OVER (ORDER BY salary DESC) AS r FROM employee
) t WHERE r = 2;` } }
  },
  latest: {
    "Tuple IN (MySQL / PG)": { only: ["mysql", "postgres"] },
    add: [{ label: "Join to the MIN (SQL Server: no tuple IN)", only: ["sqlserver"], sql: `SELECT o.*
FROM orders o
JOIN (SELECT customer_id, MIN(order_date) AS first_date
      FROM orders GROUP BY customer_id) f
  ON f.customer_id = o.customer_id AND f.first_date = o.order_date;` }]
  },
  rolling: {
    "ROWS vs RANGE": { v: {
      mysql: `-- last 3 ROWS (fine when exactly one row per day, no gaps)
AVG(x) OVER (PARTITION BY user_id ORDER BY d
             ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)

-- last 7 calendar DAYS (handles gaps)
SUM(x) OVER (ORDER BY d RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW)`,
      postgres: `-- last 3 ROWS (fine when exactly one row per day, no gaps)
AVG(x) OVER (PARTITION BY user_id ORDER BY d
             ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)

-- last 7 calendar DAYS (handles gaps)
SUM(x) OVER (ORDER BY d RANGE BETWEEN INTERVAL '6 days' PRECEDING AND CURRENT ROW)`,
      sqlserver: `-- last 3 ROWS (fine when exactly one row per day, no gaps)
AVG(x * 1.0) OVER (PARTITION BY user_id ORDER BY d
                   ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)

-- last 7 calendar DAYS: RANGE can't take an interval in SQL Server → join the window
SELECT d.day, SUM(w.x) AS x_7d
FROM daily d
JOIN daily w ON w.day BETWEEN DATEADD(day, -6, d.day) AND d.day
GROUP BY d.day;` } }
  },
  "lag-lead": {
    "Gap to previous event": { v: {
      mysql: `WITH g AS (
  SELECT *, LAG(ts) OVER (PARTITION BY card, merchant, amount ORDER BY ts) AS prev_ts
  FROM payments
)
SELECT COUNT(*) FROM g WHERE prev_ts >= ts - INTERVAL 10 MINUTE;`,
      sqlserver: `WITH g AS (
  SELECT *, LAG(ts) OVER (PARTITION BY card, merchant, amount ORDER BY ts) AS prev_ts
  FROM payments
)
SELECT COUNT(*) FROM g WHERE prev_ts >= DATEADD(minute, -10, ts);` } }
  },
  islands: {
    "Dates (PostgreSQL)": { only: ["postgres"] },
    "Dates (MySQL)": { only: ["mysql"] },
    add: [{ label: "Dates (SQL Server)", only: ["sqlserver"], sql: `WITH days AS (SELECT DISTINCT user_id, CAST(ts AS DATE) AS d FROM tx),
g AS (
  SELECT user_id, d,
         DATEADD(day, -ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY d), d) AS grp
  FROM days
)
SELECT user_id, MIN(d) AS start, MAX(d) AS finish, COUNT(*) AS len
FROM g GROUP BY user_id, grp HAVING COUNT(*) >= 3;` }]
  },
  retention: {
    "Retained (active now AND last month)": { v: {
      mysql: `SELECT COUNT(DISTINCT c.user_id)
FROM actions c
WHERE c.d >= '2022-07-01' AND c.d < '2022-08-01'
  AND EXISTS (SELECT 1 FROM actions p
              WHERE p.user_id = c.user_id
                AND DATE_FORMAT(p.d, '%Y-%m') = DATE_FORMAT(c.d - INTERVAL 1 MONTH, '%Y-%m'));`,
      sqlserver: `SELECT COUNT(DISTINCT c.user_id)
FROM actions c
WHERE DATETRUNC(month, c.d) = '2022-07-01'
  AND EXISTS (SELECT 1 FROM actions p
              WHERE p.user_id = c.user_id
                AND DATETRUNC(month, p.d) = DATEADD(month, -1, DATETRUNC(month, c.d)));` } },
    "Day-1 retention (MySQL)": { label: "Day-1 retention", v: {
      postgres: `WITH f AS (SELECT player_id, MIN(event_date) AS first_day FROM activity GROUP BY player_id)
SELECT ROUND(COUNT(a.player_id)::numeric / COUNT(*), 2)
FROM f LEFT JOIN activity a
  ON a.player_id = f.player_id AND a.event_date = f.first_day + 1;`,
      sqlserver: `WITH f AS (SELECT player_id, MIN(event_date) AS first_day FROM activity GROUP BY player_id)
SELECT ROUND(COUNT(a.player_id) * 1.0 / COUNT(*), 2)
FROM f LEFT JOIN activity a
  ON a.player_id = f.player_id AND a.event_date = DATEADD(day, 1, f.first_day);` } }
  },
  "median-mode": {
    "PostgreSQL": { only: ["postgres"] },
    "MySQL median": { only: ["mysql"] },
    add: [{ label: "SQL Server", only: ["sqlserver"], sql: `-- PERCENTILE_CONT is a WINDOW function here: add OVER () and DISTINCT
SELECT DISTINCT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x) OVER () AS median
FROM t;
-- expand a frequency table (SQL Server 2022+)
FROM freq CROSS APPLY GENERATE_SERIES(1, freq.num_users) g` }]
  },
  dates: { title: "Date functions across dialects", cols: [
    "YEAR(d), MONTH(d)", "FORMAT(d, 'yyyy-MM')", "FORMAT(d, 'MMM-yyyy')", "DATETRUNC(month, d)", "DATEADD(day, 1, d)",
    "DATEDIFF(day, earlier, later)", "CAST(ts AS DATE)", "DATEDIFF(second, a, b)", "DATEPART(weekday, d)  (1 = Sun*)", "CAST(GETDATE() AS DATE), GETDATE()"] },
  strings: { title: "String functions & regex across dialects", cols: [
    "LEN(s)  (ignores trailing spaces)", "a + b  /  CONCAT(a, b)", "SUBSTRING(s, 2, LEN(s)), LEFT(s, 1), RIGHT(s, 3)", "UPPER, LOWER",
    "STRING_AGG(x, ',') WITHIN GROUP (ORDER BY x)  (no DISTINCT)", "LIKE (case depends on collation; usually insensitive)",
    "No regex before 2025: LIKE '[A-Za-z]%'  /  2025: REGEXP_LIKE", "CHARINDEX('@', s)", "REPLACE(s, a, b), TRIM(s)"],
    "Regex cheat": { v: { sqlserver: `-- SQL Server 2022 has no regex: LIKE supports character classes
LIKE '[A-Za-z]%'            -- starts with a letter
NOT LIKE '%[^A-Za-z0-9_.-]%' -- only allowed characters
RIGHT(mail, 13) = '@leetcode.com' COLLATE Latin1_General_CS_AS   -- case-sensitive compare` } } },
  dml: {
    "Delete duplicates, keep smallest id": { v: {
      mysql: `DELETE p1 FROM person p1
JOIN person p2 ON p1.email = p2.email AND p1.id > p2.id;`,
      postgres: `DELETE FROM person p1 USING person p2
WHERE p1.email = p2.email AND p1.id > p2.id;`,
      sqlserver: `WITH d AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY email ORDER BY id) AS rn
  FROM person
)
DELETE FROM d WHERE rn > 1;          -- delete through a CTE
-- or: DELETE p1 FROM person p1 JOIN person p2 ON p1.email = p2.email AND p1.id > p2.id;` } },
    "Update with CASE / join": { v: {
      mysql: `UPDATE salary SET sex = CASE sex WHEN 'm' THEN 'f' ELSE 'm' END;
UPDATE emp e JOIN dept d ON e.dept_id = d.id SET e.bonus = d.bonus_pct * e.salary;`,
      postgres: `UPDATE salary SET sex = CASE sex WHEN 'm' THEN 'f' ELSE 'm' END;
UPDATE emp e SET bonus = d.bonus_pct * e.salary FROM dept d WHERE e.dept_id = d.id;`,
      sqlserver: `UPDATE salary SET sex = IIF(sex = 'm', 'f', 'm');
UPDATE e SET bonus = d.bonus_pct * e.salary
FROM emp e JOIN dept d ON e.dept_id = d.id;` } },
    "Insert / upsert": { v: {
      mysql: `INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y');
INSERT INTO t (a, b) SELECT a, b FROM staging;
INSERT INTO t (id, v) VALUES (1, 10) ON DUPLICATE KEY UPDATE v = VALUES(v);   -- upsert`,
      postgres: `INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y');
INSERT INTO t (a, b) SELECT a, b FROM staging;
INSERT INTO t (id, v) VALUES (1, 10) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v;   -- upsert`,
      sqlserver: `INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y');
INSERT INTO t (a, b) SELECT a, b FROM staging;
MERGE t AS tgt                                   -- upsert
USING (VALUES (1, 10)) AS src (id, v) ON tgt.id = src.id
WHEN MATCHED THEN UPDATE SET v = src.v
WHEN NOT MATCHED THEN INSERT (id, v) VALUES (src.id, src.v);` } },
    "DDL basics": { v: { sqlserver: `CREATE TABLE orders (
  id          INT IDENTITY(1,1) PRIMARY KEY,
  customer_id INT NOT NULL REFERENCES customers(id),
  amount      DECIMAL(10,2) CHECK (amount >= 0),
  created_at  DATETIME2 DEFAULT SYSDATETIME()
);
ALTER TABLE orders ADD status VARCHAR(20) DEFAULT 'new';   -- no COLUMN keyword
CREATE INDEX idx_orders_customer ON orders(customer_id);
TRUNCATE TABLE t;   -- remove all rows fast     DROP TABLE t;   -- remove table` } }
  },
  recursive: {
    "Org chart with levels": { v: { sqlserver: `WITH org AS (                                     -- no RECURSIVE keyword in SQL Server
  SELECT id, name, manager_id, 1 AS lvl          -- anchor: the root(s)
  FROM employees
  WHERE manager_id IS NULL
  UNION ALL                                      -- must be UNION ALL
  SELECT e.id, e.name, e.manager_id, o.lvl + 1   -- step: children of previous level
  FROM employees e
  JOIN org o ON e.manager_id = o.id
)
SELECT * FROM org ORDER BY lvl
OPTION (MAXRECURSION 1000);                      -- default limit is 100 levels` } },
    "Generate numbers / dates": { v: { sqlserver: `WITH nums AS (
  SELECT 1 AS n
  UNION ALL
  SELECT n + 1 FROM nums WHERE n < 10        -- stop condition!
)
SELECT * FROM nums;
-- SQL Server 2022 shortcut: SELECT value FROM GENERATE_SERIES(1, 10);` } }
  },
  procs: {
    "MySQL procedure": { only: ["mysql"] },
    "MySQL function": { only: ["mysql"] },
    "PostgreSQL function (plpgsql)": { only: ["postgres"] },
    add: [{ label: "SQL Server procedure", only: ["sqlserver"], sql: `CREATE PROCEDURE get_dept_total
  @dept  NVARCHAR(20),
  @total DECIMAL(12,2) OUTPUT
AS
BEGIN
  SET NOCOUNT ON;
  IF NOT EXISTS (SELECT 1 FROM employees WHERE dept = @dept)
    THROW 50000, 'unknown dept', 1;
  SELECT @total = SUM(salary) FROM employees WHERE dept = @dept;
END;
GO
DECLARE @t DECIMAL(12,2);
EXEC get_dept_total @dept = 'Eng', @total = @t OUTPUT;
SELECT @t;` }, { label: "SQL Server function", only: ["sqlserver"], sql: `CREATE FUNCTION dbo.getNthHighestSalary(@N INT) RETURNS INT
AS
BEGIN
  RETURN (SELECT DISTINCT salary FROM Employee
          ORDER BY salary DESC OFFSET @N - 1 ROWS FETCH NEXT 1 ROWS ONLY);
END;
GO
SELECT dbo.getNthHighestSalary(2);     -- scalar functions need the schema prefix` }]
  },
  triggers: {
    "MySQL": { only: ["mysql"] },
    "PostgreSQL (function + trigger)": { only: ["postgres"] },
    add: [{ label: "SQL Server", only: ["sqlserver"], sql: `-- fires once per STATEMENT; old rows in "deleted", new rows in "inserted"
CREATE TRIGGER trg_audit ON employees
AFTER UPDATE AS
BEGIN
  SET NOCOUNT ON;
  INSERT INTO salary_audit (emp_id, old_salary, new_salary)
  SELECT d.id, d.salary, i.salary
  FROM deleted d JOIN inserted i ON i.id = d.id
  WHERE d.salary <> i.salary;
END;
GO
-- no BEFORE triggers: validate with INSTEAD OF (or a CHECK constraint)
CREATE TRIGGER trg_validate ON employees
INSTEAD OF INSERT AS
BEGIN
  IF EXISTS (SELECT 1 FROM inserted WHERE salary < 0)
    THROW 50001, 'salary cannot be negative', 1;
  INSERT INTO employees (id, name, salary) SELECT id, name, salary FROM inserted;
END;` }]
  }
};
