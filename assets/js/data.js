/* =========================================================================
   SQL Mastery: problem data
   - LeetCode problems use MySQL (LeetCode's default)
   - DataLemur problems use PostgreSQL (DataLemur's engine)
   Each problem: task (what is asked), idea (the key insight), sql (main
   solution), alt (other ways), gotchas (traps), patterns (links to the
   Patterns page), viz (links to the Visualizations page).
   ========================================================================= */

const LC = (slug) => `https://leetcode.com/problems/${slug}/`;
const DL = (slug) => `https://datalemur.com/questions/${slug}`;

window.WEEKS = [
/* ------------------------------------------------------------------ */
{
  n: 1, title: "Basics + Aggregation",
  goal: "SELECT / WHERE / NULL handling / GROUP BY / HAVING / COUNT(DISTINCT). Get the query skeleton automatic.",
  problems: [
  {
    id: "lc1757", num: 1757, title: "Recyclable and Low Fat Products", platform: "LeetCode",
    url: LC("recyclable-and-low-fat-products"), diff: "Easy", dialect: "MySQL",
    tags: ["filter"], patterns: ["skeleton"], viz: ["v-order"],
    task: "Return product_id of products that are both low fat ('Y') and recyclable ('Y').",
    idea: "Two conditions that must both hold, so combine them with AND in WHERE.",
    sql: `SELECT product_id
FROM Products
WHERE low_fats = 'Y'
  AND recyclable = 'Y';`,
    gotchas: ["String literals use single quotes. Double quotes mean identifiers in standard SQL / PostgreSQL."]
  },
  {
    id: "lc584", num: 584, title: "Find Customer Referee", platform: "LeetCode",
    url: LC("find-customer-referee"), diff: "Easy", dialect: "MySQL",
    tags: ["filter", "null"], patterns: ["null"], viz: ["v-null"],
    task: "Names of customers who were NOT referred by customer id = 2 (including those referred by nobody).",
    idea: "`referee_id <> 2` is UNKNOWN when referee_id is NULL, so those rows get silently dropped. Add `OR referee_id IS NULL`.",
    sql: `SELECT name
FROM Customer
WHERE referee_id <> 2
   OR referee_id IS NULL;`,
    alt: [
      { label: "COALESCE", sql: `SELECT name
FROM Customer
WHERE COALESCE(referee_id, 0) <> 2;` },
      { label: "NULL-safe equal (MySQL)", sql: `SELECT name
FROM Customer
WHERE NOT (referee_id <=> 2);` }
    ],
    gotchas: ["Any comparison with NULL (=, <>, <, >) is UNKNOWN, never TRUE. This is the #1 basic trap.", "`= NULL` never works. Use `IS NULL`."]
  },
  {
    id: "lc595", num: 595, title: "Big Countries", platform: "LeetCode",
    url: LC("big-countries"), diff: "Easy", dialect: "MySQL",
    tags: ["filter"], patterns: ["skeleton", "union"], viz: [],
    task: "Countries with area >= 3,000,000 OR population >= 25,000,000; return name, population, area.",
    idea: "A plain OR filter. (UNION of two queries also works and can use two different indexes.)",
    sql: `SELECT name, population, area
FROM World
WHERE area >= 3000000
   OR population >= 25000000;`,
    alt: [{ label: "UNION (index-friendly)", sql: `SELECT name, population, area FROM World WHERE area >= 3000000
UNION
SELECT name, population, area FROM World WHERE population >= 25000000;` }],
    gotchas: [">= not >: read the boundary wording carefully."]
  },
  {
    id: "lc1148", num: 1148, title: "Article Views I", platform: "LeetCode",
    url: LC("article-views-i"), diff: "Easy", dialect: "MySQL",
    tags: ["filter", "distinct"], patterns: ["skeleton"], viz: [],
    task: "Authors who viewed at least one of their own articles, sorted by id ascending.",
    idea: "Compare two columns of the same row (author_id = viewer_id), then DISTINCT because an author may view several times.",
    sql: `SELECT DISTINCT author_id AS id
FROM Views
WHERE author_id = viewer_id
ORDER BY id;`,
    gotchas: ["Without DISTINCT you get duplicates.", "ORDER BY can use the SELECT alias (it runs after SELECT)."]
  },
  {
    id: "lc1683", num: 1683, title: "Invalid Tweets", platform: "LeetCode",
    url: LC("invalid-tweets"), diff: "Easy", dialect: "MySQL",
    tags: ["string"], patterns: ["strings"], viz: [],
    task: "tweet_id of tweets whose content has more than 15 characters.",
    idea: "Use CHAR_LENGTH (counts characters). LENGTH in MySQL counts bytes, which differs for multi-byte text.",
    sql: `SELECT tweet_id
FROM Tweets
WHERE CHAR_LENGTH(content) > 15;`,
    gotchas: ["MySQL LENGTH() = bytes, CHAR_LENGTH() = characters. In PostgreSQL LENGTH() = characters."]
  },
  {
    id: "lc620", num: 620, title: "Not Boring Movies", platform: "LeetCode",
    url: LC("not-boring-movies"), diff: "Easy", dialect: "MySQL",
    tags: ["filter", "math"], patterns: ["skeleton"], viz: [],
    task: "Movies with an odd id and description not 'boring', ordered by rating descending.",
    idea: "Odd check with `id % 2 = 1` (or MOD(id, 2) = 1), then sort.",
    sql: `SELECT *
FROM Cinema
WHERE id % 2 = 1
  AND description <> 'boring'
ORDER BY rating DESC;`,
    gotchas: ["`%` works in MySQL and PostgreSQL; MOD() is the portable form."]
  },
  {
    id: "lc596", num: 596, title: "Classes With at Least 5 Students", platform: "LeetCode",
    url: LC("classes-with-at-least-5-students"), diff: "Easy", dialect: "MySQL",
    tags: ["group-by", "having"], patterns: ["skeleton"], viz: ["v-groupby"],
    task: "Classes that have at least 5 students.",
    idea: "Filter on an aggregate → HAVING (WHERE runs before grouping and can't see COUNT).",
    sql: `SELECT class
FROM Courses
GROUP BY class
HAVING COUNT(student) >= 5;`,
    gotchas: ["WHERE filters rows, HAVING filters groups.", "If (student, class) could repeat, use COUNT(DISTINCT student)."]
  },
  {
    id: "lc1729", num: 1729, title: "Find Followers Count", platform: "LeetCode",
    url: LC("find-followers-count"), diff: "Easy", dialect: "MySQL",
    tags: ["group-by"], patterns: ["skeleton"], viz: ["v-groupby"],
    task: "For each user, the number of followers, ordered by user_id.",
    idea: "One row per user → GROUP BY user_id, COUNT the followers.",
    sql: `SELECT user_id, COUNT(follower_id) AS followers_count
FROM Followers
GROUP BY user_id
ORDER BY user_id;`,
    gotchas: ["COUNT(col) ignores NULLs; COUNT(*) counts rows."]
  },
  {
    id: "lc2356", num: 2356, title: "Number of Unique Subjects Taught by Each Teacher", platform: "LeetCode",
    url: LC("number-of-unique-subjects-taught-by-each-teacher"), diff: "Easy", dialect: "MySQL",
    tags: ["group-by", "distinct"], patterns: ["skeleton"], viz: ["v-groupby"],
    task: "For each teacher, the number of unique subjects they teach (same subject can appear in several departments).",
    idea: "COUNT(DISTINCT subject_id) inside the group de-duplicates subjects taught in multiple departments.",
    sql: `SELECT teacher_id, COUNT(DISTINCT subject_id) AS cnt
FROM Teacher
GROUP BY teacher_id;`,
    gotchas: ["COUNT(subject_id) would double count a subject taught in two departments."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 2, title: "Joins",
  goal: "INNER vs LEFT, anti-joins (LEFT JOIN … IS NULL), self-joins, CROSS JOIN for 'every combination', joins + aggregation.",
  problems: [
  {
    id: "lc175", num: 175, title: "Combine Two Tables", platform: "LeetCode",
    url: LC("combine-two-tables"), diff: "Easy", dialect: "MySQL",
    tags: ["left-join"], patterns: ["joins"], viz: ["v-joins"],
    task: "Every person's first/last name with their city and state; NULL if no address.",
    idea: "'Every person, even without a match' means LEFT JOIN from Person.",
    sql: `SELECT p.firstName, p.lastName, a.city, a.state
FROM Person p
LEFT JOIN Address a
  ON p.personId = a.personId;`,
    gotchas: ["INNER JOIN would drop people without an address."]
  },
  {
    id: "lc181", num: 181, title: "Employees Earning More Than Their Managers", platform: "LeetCode",
    url: LC("employees-earning-more-than-their-managers"), diff: "Easy", dialect: "MySQL",
    tags: ["self-join"], patterns: ["self-join"], viz: ["v-joins"],
    task: "Employees who earn more than their manager.",
    idea: "Self-join: one copy of the table is the employee (e), another is the manager (m), linked by e.managerId = m.id.",
    sql: `SELECT e.name AS Employee
FROM Employee e
JOIN Employee m
  ON e.managerId = m.id
WHERE e.salary > m.salary;`,
    gotchas: ["Name the aliases by role (e, m), not t1/t2. It prevents swapped conditions."]
  },
  {
    id: "lc183", num: 183, title: "Customers Who Never Order", platform: "LeetCode",
    url: LC("customers-who-never-order"), diff: "Easy", dialect: "MySQL",
    tags: ["anti-join"], patterns: ["anti-join"], viz: ["v-joins"],
    task: "Customers who never placed an order.",
    idea: "Anti-join: LEFT JOIN orders and keep rows where the right side is NULL.",
    sql: `SELECT c.name AS Customers
FROM Customers c
LEFT JOIN Orders o
  ON c.id = o.customerId
WHERE o.id IS NULL;`,
    alt: [
      { label: "NOT EXISTS (safest)", sql: `SELECT c.name AS Customers
FROM Customers c
WHERE NOT EXISTS (
  SELECT 1 FROM Orders o WHERE o.customerId = c.id
);` },
      { label: "NOT IN", sql: `SELECT name AS Customers
FROM Customers
WHERE id NOT IN (SELECT customerId FROM Orders);` }
    ],
    gotchas: ["NOT IN returns nothing if the subquery contains a NULL. Prefer NOT EXISTS.", "Check IS NULL on a column that is never NULL in the right table (its key)."]
  },
  {
    id: "lc1378", num: 1378, title: "Replace Employee ID With The Unique Identifier", platform: "LeetCode",
    url: LC("replace-employee-id-with-the-unique-identifier"), diff: "Easy", dialect: "MySQL",
    tags: ["left-join"], patterns: ["joins"], viz: ["v-joins"],
    task: "Each employee's unique_id (NULL if none) and name.",
    idea: "Keep all employees → LEFT JOIN EmployeeUNI.",
    sql: `SELECT u.unique_id, e.name
FROM Employees e
LEFT JOIN EmployeeUNI u
  ON e.id = u.id;`,
    gotchas: ["Order of tables matters for LEFT JOIN: the 'keep everything' table goes first."]
  },
  {
    id: "lc1068", num: 1068, title: "Product Sales Analysis I", platform: "LeetCode",
    url: LC("product-sales-analysis-i"), diff: "Easy", dialect: "MySQL",
    tags: ["inner-join"], patterns: ["joins"], viz: ["v-joins"],
    task: "product_name, year and price for each sale.",
    idea: "Each sale needs its product name → INNER JOIN on product_id.",
    sql: `SELECT p.product_name, s.year, s.price
FROM Sales s
JOIN Product p
  ON s.product_id = p.product_id;`,
    gotchas: []
  },
  {
    id: "lc1581", num: 1581, title: "Customer Who Visited but Did Not Make Any Transactions", platform: "LeetCode",
    url: LC("customer-who-visited-but-did-not-make-any-transactions"), diff: "Easy", dialect: "MySQL",
    tags: ["anti-join", "group-by"], patterns: ["anti-join"], viz: ["v-joins"],
    task: "For each customer, the number of visits with no transaction.",
    idea: "Anti-join visits ↔ transactions, then GROUP BY customer and count the unmatched visits.",
    sql: `SELECT v.customer_id, COUNT(*) AS count_no_trans
FROM Visits v
LEFT JOIN Transactions t
  ON v.visit_id = t.visit_id
WHERE t.transaction_id IS NULL
GROUP BY v.customer_id;`,
    alt: [{ label: "NOT IN", sql: `SELECT customer_id, COUNT(*) AS count_no_trans
FROM Visits
WHERE visit_id NOT IN (SELECT visit_id FROM Transactions)
GROUP BY customer_id;` }],
    gotchas: ["Filter IS NULL in WHERE (after the join), not in ON."]
  },
  {
    id: "lc577", num: 577, title: "Employee Bonus", platform: "LeetCode",
    url: LC("employee-bonus"), diff: "Easy", dialect: "MySQL",
    tags: ["left-join", "null"], patterns: ["joins", "null"], viz: ["v-null"],
    task: "Name and bonus of employees whose bonus is < 1000, including those with no bonus.",
    idea: "LEFT JOIN, and remember that missing bonus = NULL must be kept explicitly.",
    sql: `SELECT e.name, b.bonus
FROM Employee e
LEFT JOIN Bonus b
  ON e.empId = b.empId
WHERE b.bonus < 1000
   OR b.bonus IS NULL;`,
    gotchas: ["`b.bonus < 1000` alone drops NULL rows; that's the whole problem."]
  },
  {
    id: "lc1280", num: 1280, title: "Students and Examinations", platform: "LeetCode",
    url: LC("students-and-examinations"), diff: "Easy", dialect: "MySQL",
    tags: ["cross-join", "left-join", "group-by"], patterns: ["cross-join"], viz: ["v-joins"],
    task: "How many times each student attended each subject's exam (0 included), ordered by student_id, subject_name.",
    idea: "Need EVERY student × subject pair even with 0 attempts → CROSS JOIN builds the grid, LEFT JOIN fills counts.",
    sql: `SELECT s.student_id, s.student_name, sub.subject_name,
       COUNT(e.student_id) AS attended_exams
FROM Students s
CROSS JOIN Subjects sub
LEFT JOIN Examinations e
  ON e.student_id = s.student_id
 AND e.subject_name = sub.subject_name
GROUP BY s.student_id, s.student_name, sub.subject_name
ORDER BY s.student_id, sub.subject_name;`,
    gotchas: ["COUNT(e.student_id), not COUNT(*): COUNT(*) would count the NULL row as 1.", "Both join keys go in ON."]
  },
  {
    id: "lc570", num: 570, title: "Managers with at Least 5 Direct Reports", platform: "LeetCode",
    url: LC("managers-with-at-least-5-direct-reports"), diff: "Medium", dialect: "MySQL",
    tags: ["self-join", "having"], patterns: ["self-join"], viz: [],
    task: "Names of managers with at least five direct reports.",
    idea: "Self-join employee → manager, group by the manager, HAVING COUNT >= 5.",
    sql: `SELECT m.name
FROM Employee e
JOIN Employee m
  ON e.managerId = m.id
GROUP BY m.id, m.name
HAVING COUNT(*) >= 5;`,
    alt: [{ label: "Subquery", sql: `SELECT name
FROM Employee
WHERE id IN (
  SELECT managerId FROM Employee
  GROUP BY managerId
  HAVING COUNT(*) >= 5
);` }],
    gotchas: ["Group by m.id (not only name): two managers can share a name."]
  },
  {
    id: "lc1934", num: 1934, title: "Confirmation Rate", platform: "LeetCode",
    url: LC("confirmation-rate"), diff: "Medium", dialect: "MySQL",
    tags: ["left-join", "cond-agg", "rate"], patterns: ["cond-agg", "rates"], viz: [],
    task: "Each user's confirmation rate = confirmed messages / total messages (0 if none), rounded to 2 decimals.",
    idea: "AVG of a 1/0 flag = rate. LEFT JOIN keeps users with no messages; their NULL action becomes 0.",
    sql: `SELECT s.user_id,
       ROUND(AVG(IF(c.action = 'confirmed', 1, 0)), 2) AS confirmation_rate
FROM Signups s
LEFT JOIN Confirmations c
  ON s.user_id = c.user_id
GROUP BY s.user_id;`,
    alt: [{ label: "SUM / COUNT", sql: `SELECT s.user_id,
       ROUND(IFNULL(SUM(c.action = 'confirmed') / COUNT(c.action), 0), 2) AS confirmation_rate
FROM Signups s
LEFT JOIN Confirmations c ON s.user_id = c.user_id
GROUP BY s.user_id;` }],
    gotchas: ["AVG(CASE WHEN cond THEN 1 ELSE 0 END) is the go-to 'rate' idiom.", "In MySQL a boolean is 1/0, so AVG(c.action = 'confirmed') works, but NULL actions would be ignored."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 3, title: "Joins (5) + Subqueries/CTEs (5)",
  goal: "Join on conditions other than '=' (dates, ranges), relational division, 'latest value as of a date', building categories with UNION.",
  problems: [
  {
    id: "lc197", num: 197, title: "Rising Temperature", platform: "LeetCode",
    url: LC("rising-temperature"), diff: "Easy", dialect: "MySQL",
    tags: ["self-join", "date"], patterns: ["self-join", "dates", "lag-lead"], viz: ["v-laglead"],
    task: "ids of dates whose temperature is higher than the previous calendar day.",
    idea: "Self-join each day to 'yesterday' using a date condition, not id-1 (ids/dates may not be consecutive).",
    sql: `SELECT w1.id
FROM Weather w1
JOIN Weather w2
  ON DATEDIFF(w1.recordDate, w2.recordDate) = 1
WHERE w1.temperature > w2.temperature;`,
    alt: [{ label: "LAG (check the gap!)", sql: `SELECT id
FROM (
  SELECT id, recordDate, temperature,
         LAG(temperature) OVER (ORDER BY recordDate) AS prev_temp,
         LAG(recordDate)  OVER (ORDER BY recordDate) AS prev_date
  FROM Weather
) t
WHERE temperature > prev_temp
  AND DATEDIFF(recordDate, prev_date) = 1;` }],
    gotchas: ["Never assume id order = date order.", "With LAG you must also check that the previous row is exactly 1 day earlier."]
  },
  {
    id: "lc1661", num: 1661, title: "Average Time of Process per Machine", platform: "LeetCode",
    url: LC("average-time-of-process-per-machine"), diff: "Easy", dialect: "MySQL",
    tags: ["self-join", "group-by"], patterns: ["self-join", "cond-agg"], viz: [],
    task: "Average (end - start) time per machine, rounded to 3 decimals.",
    idea: "Pair each 'start' row with its 'end' row via self-join on (machine, process), then AVG per machine.",
    sql: `SELECT s.machine_id,
       ROUND(AVG(e.timestamp - s.timestamp), 3) AS processing_time
FROM Activity s
JOIN Activity e
  ON s.machine_id = e.machine_id
 AND s.process_id = e.process_id
 AND s.activity_type = 'start'
 AND e.activity_type = 'end'
GROUP BY s.machine_id;`,
    alt: [{ label: "Conditional aggregation (no join)", sql: `SELECT machine_id,
       ROUND(
         (SUM(CASE WHEN activity_type = 'end'   THEN timestamp END) -
          SUM(CASE WHEN activity_type = 'start' THEN timestamp END))
         / COUNT(DISTINCT process_id), 3) AS processing_time
FROM Activity
GROUP BY machine_id;` }],
    gotchas: []
  },
  {
    id: "lc1731", num: 1731, title: "The Number of Employees Which Report to Each Employee", platform: "LeetCode",
    url: LC("the-number-of-employees-which-report-to-each-employee"), diff: "Easy", dialect: "MySQL",
    tags: ["self-join", "group-by"], patterns: ["self-join"], viz: [],
    task: "For each manager: id, name, number of direct reports, average age of reports (rounded to integer).",
    idea: "Self-join reports → manager, group by manager.",
    sql: `SELECT m.employee_id, m.name,
       COUNT(e.employee_id) AS reports_count,
       ROUND(AVG(e.age))    AS average_age
FROM Employees m
JOIN Employees e
  ON e.reports_to = m.employee_id
GROUP BY m.employee_id, m.name
ORDER BY m.employee_id;`,
    gotchas: ["MySQL ROUND(x) rounds half away from zero (e.g. 36.5 → 37). Good here."]
  },
  {
    id: "lc1251", num: 1251, title: "Average Selling Price", platform: "LeetCode",
    url: LC("average-selling-price"), diff: "Easy", dialect: "MySQL",
    tags: ["range-join", "left-join", "weighted-avg"], patterns: ["joins", "rates"], viz: [],
    task: "Average selling price per product = Σ(price × units) / Σ(units), rounded to 2 decimals (0 if never sold).",
    idea: "Join on a range: the sale date must fall BETWEEN the price period. Weighted average, not AVG(price).",
    sql: `SELECT p.product_id,
       IFNULL(ROUND(SUM(p.price * u.units) / SUM(u.units), 2), 0) AS average_price
FROM Prices p
LEFT JOIN UnitsSold u
  ON p.product_id = u.product_id
 AND u.purchase_date BETWEEN p.start_date AND p.end_date
GROUP BY p.product_id;`,
    gotchas: ["Range condition belongs in ON when using LEFT JOIN.", "Unsold products → NULL / NULL → wrap with IFNULL(…, 0)."]
  },
  {
    id: "lc1075", num: 1075, title: "Project Employees I", platform: "LeetCode",
    url: LC("project-employees-i"), diff: "Easy", dialect: "MySQL",
    tags: ["inner-join", "group-by"], patterns: ["joins"], viz: [],
    task: "Average experience years of employees per project, rounded to 2 decimals.",
    idea: "Join to get experience, then AVG per project.",
    sql: `SELECT p.project_id,
       ROUND(AVG(e.experience_years), 2) AS average_years
FROM Project p
JOIN Employee e
  ON p.employee_id = e.employee_id
GROUP BY p.project_id;`,
    gotchas: []
  },
  {
    id: "lc1978", num: 1978, title: "Employees Whose Manager Left the Company", platform: "LeetCode",
    url: LC("employees-whose-manager-left-the-company"), diff: "Easy", dialect: "MySQL",
    tags: ["subquery", "anti-join"], patterns: ["anti-join"], viz: [],
    task: "Employees with salary < 30000 whose manager_id no longer exists in the table.",
    idea: "Has a manager_id (NOT NULL) but that id is NOT IN the list of current employees.",
    sql: `SELECT employee_id
FROM Employees
WHERE salary < 30000
  AND manager_id IS NOT NULL
  AND manager_id NOT IN (SELECT employee_id FROM Employees)
ORDER BY employee_id;`,
    gotchas: ["NOT IN is safe here because employee_id (the subquery column) is a primary key, never NULL."]
  },
  {
    id: "lc626", num: 626, title: "Exchange Seats", platform: "LeetCode",
    url: LC("exchange-seats"), diff: "Medium", dialect: "MySQL",
    tags: ["case", "subquery", "lag-lead"], patterns: ["lag-lead"], viz: ["v-laglead"],
    task: "Swap every two consecutive students; if the count is odd, the last one stays.",
    idea: "Swap the IDs instead of the names: odd → id+1, even → id-1, but the last odd id stays.",
    sql: `SELECT
  CASE
    WHEN id % 2 = 1 AND id = (SELECT MAX(id) FROM Seat) THEN id
    WHEN id % 2 = 1 THEN id + 1
    ELSE id - 1
  END AS id,
  student
FROM Seat
ORDER BY id;`,
    alt: [{ label: "LEAD / LAG", sql: `SELECT id,
  CASE
    WHEN id % 2 = 1 THEN COALESCE(LEAD(student) OVER (ORDER BY id), student)
    ELSE LAG(student) OVER (ORDER BY id)
  END AS student
FROM Seat
ORDER BY id;` }],
    gotchas: ["The odd-count last row is the edge case being tested.", "Same trick as DataLemur 'Swapped Food Delivery' (Week 6)."]
  },
  {
    id: "lc1045", num: 1045, title: "Customers Who Bought All Products", platform: "LeetCode",
    url: LC("customers-who-bought-all-products"), diff: "Medium", dialect: "MySQL",
    tags: ["division", "having", "subquery"], patterns: ["division"], viz: [],
    task: "Customers who bought every product in the Product table.",
    idea: "Relational division: a customer's count of DISTINCT products equals the total number of products.",
    sql: `SELECT customer_id
FROM Customer
GROUP BY customer_id
HAVING COUNT(DISTINCT product_key) = (SELECT COUNT(*) FROM Product);`,
    gotchas: ["DISTINCT matters: buying one product twice must not count as two products."]
  },
  {
    id: "lc1164", num: 1164, title: "Product Price at a Given Date", platform: "LeetCode",
    url: LC("product-price-at-a-given-date"), diff: "Medium", dialect: "MySQL",
    tags: ["latest-per-group", "union", "left-join"], patterns: ["latest"], viz: [],
    task: "Every product's price on 2019-08-16. Initial price is 10 before any change.",
    idea: "Latest change on/before the date per product; products with no such change default to 10.",
    sql: `WITH last_change AS (
  SELECT product_id, new_price
  FROM Products
  WHERE (product_id, change_date) IN (
    SELECT product_id, MAX(change_date)
    FROM Products
    WHERE change_date <= '2019-08-16'
    GROUP BY product_id
  )
)
SELECT p.product_id, COALESCE(l.new_price, 10) AS price
FROM (SELECT DISTINCT product_id FROM Products) p
LEFT JOIN last_change l
  ON p.product_id = l.product_id;`,
    alt: [{ label: "ROW_NUMBER", sql: `WITH ranked AS (
  SELECT product_id, new_price,
         ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY change_date DESC) AS rn
  FROM Products
  WHERE change_date <= '2019-08-16'
)
SELECT p.product_id, COALESCE(r.new_price, 10) AS price
FROM (SELECT DISTINCT product_id FROM Products) p
LEFT JOIN ranked r ON p.product_id = r.product_id AND r.rn = 1;` }],
    gotchas: ["Start from the full product list, otherwise products whose first change is after the date disappear."]
  },
  {
    id: "lc1907", num: 1907, title: "Count Salary Categories", platform: "LeetCode",
    url: LC("count-salary-categories"), diff: "Medium", dialect: "MySQL",
    tags: ["union", "cond-agg"], patterns: ["union", "cond-agg"], viz: ["v-pivot"],
    task: "Number of accounts in 'Low Salary' (<20000), 'Average Salary' (20000..50000), 'High Salary' (>50000); all 3 categories must appear (even with 0).",
    idea: "GROUP BY can't create categories that have no rows, so build each category row yourself and UNION ALL them.",
    sql: `SELECT 'Low Salary' AS category,
       COUNT(CASE WHEN income < 20000 THEN 1 END) AS accounts_count
FROM Accounts
UNION ALL
SELECT 'Average Salary',
       COUNT(CASE WHEN income BETWEEN 20000 AND 50000 THEN 1 END)
FROM Accounts
UNION ALL
SELECT 'High Salary',
       COUNT(CASE WHEN income > 50000 THEN 1 END)
FROM Accounts;`,
    gotchas: ["Use COUNT(CASE…) not SUM(cond): SUM over zero rows gives NULL, COUNT gives 0.", "UNION ALL keeps duplicates and is faster; UNION de-duplicates."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 4, title: "CTEs (5) + Window Functions (5)",
  goal: "Running totals, 'top 1' with ties, ranking functions (ROW_NUMBER / RANK / DENSE_RANK), Nth highest, top per group.",
  problems: [
  {
    id: "lc1204", num: 1204, title: "Last Person to Fit in the Bus", platform: "LeetCode",
    url: LC("last-person-to-fit-in-the-bus"), diff: "Medium", dialect: "MySQL",
    tags: ["running-total", "cte"], patterns: ["running"], viz: ["v-frame"],
    task: "People board in `turn` order; bus limit is 1000 kg. Name of the last person who fits.",
    idea: "Running total of weight ordered by turn; the answer is the last row with total <= 1000.",
    sql: `WITH boarding AS (
  SELECT person_name, turn,
         SUM(weight) OVER (ORDER BY turn) AS total_weight
  FROM Queue
)
SELECT person_name
FROM boarding
WHERE total_weight <= 1000
ORDER BY turn DESC
LIMIT 1;`,
    alt: [{ label: "Self-join (no window)", sql: `SELECT q1.person_name
FROM Queue q1
JOIN Queue q2 ON q2.turn <= q1.turn
GROUP BY q1.turn, q1.person_name
HAVING SUM(q2.weight) <= 1000
ORDER BY q1.turn DESC
LIMIT 1;` }],
    gotchas: ["SUM() OVER (ORDER BY x) = running total (default frame: start → current row)."]
  },
  {
    id: "lc1341", num: 1341, title: "Movie Rating", platform: "LeetCode",
    url: LC("movie-rating"), diff: "Medium", dialect: "MySQL",
    tags: ["union", "top-1", "group-by"], patterns: ["union"], viz: [],
    task: "(1) User who rated the most movies (ties → smallest name). (2) Movie with highest avg rating in Feb 2020 (ties → smallest title). Return both in one column.",
    idea: "Two independent 'top-1 with tie-break' queries glued with UNION ALL. Each needs parentheses to have its own ORDER BY/LIMIT.",
    sql: `(SELECT u.name AS results
 FROM MovieRating r
 JOIN Users u ON r.user_id = u.user_id
 GROUP BY u.user_id, u.name
 ORDER BY COUNT(*) DESC, u.name
 LIMIT 1)
UNION ALL
(SELECT m.title
 FROM MovieRating r
 JOIN Movies m ON r.movie_id = m.movie_id
 WHERE r.created_at >= '2020-02-01'
   AND r.created_at <  '2020-03-01'
 GROUP BY m.movie_id, m.title
 ORDER BY AVG(r.rating) DESC, m.title
 LIMIT 1);`,
    gotchas: ["UNION (not ALL) would merge a user and a movie with the same name into one row. Use UNION ALL.", "Half-open date ranges (>= start AND < next) avoid end-of-day bugs."]
  },
  {
    id: "lc602", num: 602, title: "Friend Requests II: Who Has the Most Friends", platform: "LeetCode",
    url: LC("friend-requests-ii-who-has-the-most-friends"), diff: "Medium", dialect: "MySQL",
    tags: ["union", "cte", "group-by"], patterns: ["union"], viz: [],
    task: "The person with the most friends and their friend count.",
    idea: "A friendship counts for BOTH people: stack requester and accepter into one column with UNION ALL, then count.",
    sql: `WITH people AS (
  SELECT requester_id AS id FROM RequestAccepted
  UNION ALL
  SELECT accepter_id  AS id FROM RequestAccepted
)
SELECT id, COUNT(*) AS num
FROM people
GROUP BY id
ORDER BY num DESC
LIMIT 1;`,
    gotchas: ["UNION would de-duplicate and undercount. Must be UNION ALL."]
  },
  {
    id: "lc585", num: 585, title: "Investments in 2016", platform: "LeetCode",
    url: LC("investments-in-2016"), diff: "Medium", dialect: "MySQL",
    tags: ["window-count", "subquery"], patterns: ["window-syntax"], viz: [],
    task: "Sum tiv_2016 for policies whose tiv_2015 is shared with another policy AND whose (lat, lon) is unique. Round to 2.",
    idea: "COUNT(*) OVER (PARTITION BY …) attaches 'how many rows share this value' to every row without collapsing it.",
    sql: `SELECT ROUND(SUM(tiv_2016), 2) AS tiv_2016
FROM (
  SELECT tiv_2016,
         COUNT(*) OVER (PARTITION BY tiv_2015) AS same_2015,
         COUNT(*) OVER (PARTITION BY lat, lon) AS same_loc
  FROM Insurance
) t
WHERE same_2015 > 1
  AND same_loc  = 1;`,
    alt: [{ label: "Subqueries", sql: `SELECT ROUND(SUM(tiv_2016), 2) AS tiv_2016
FROM Insurance
WHERE tiv_2015 IN (
        SELECT tiv_2015 FROM Insurance GROUP BY tiv_2015 HAVING COUNT(*) > 1)
  AND (lat, lon) IN (
        SELECT lat, lon FROM Insurance GROUP BY lat, lon HAVING COUNT(*) = 1);` }],
    gotchas: ["Window COUNT keeps every row; GROUP BY COUNT collapses rows. Choose based on whether you still need row detail."]
  },
  {
    id: "lc1789", num: 1789, title: "Primary Department for Each Employee", platform: "LeetCode",
    url: LC("primary-department-for-each-employee"), diff: "Easy", dialect: "MySQL",
    tags: ["subquery", "union", "window-count"], patterns: ["union"], viz: [],
    task: "Each employee's primary department: the 'Y'-flagged one, or their only department.",
    idea: "Two cases: flag = 'Y', OR the employee has exactly one row.",
    sql: `SELECT employee_id, department_id
FROM Employee
WHERE primary_flag = 'Y'
   OR employee_id IN (
        SELECT employee_id
        FROM Employee
        GROUP BY employee_id
        HAVING COUNT(*) = 1
      );`,
    alt: [{ label: "Window COUNT", sql: `SELECT employee_id, department_id
FROM (
  SELECT *, COUNT(*) OVER (PARTITION BY employee_id) AS n_depts
  FROM Employee
) t
WHERE primary_flag = 'Y' OR n_depts = 1;` }],
    gotchas: []
  },
  {
    id: "lc176", num: 176, title: "Second Highest Salary", platform: "LeetCode",
    url: LC("second-highest-salary"), diff: "Medium", dialect: "MySQL",
    tags: ["nth", "subquery", "null"], patterns: ["nth"], viz: ["v-rank"],
    task: "Second highest DISTINCT salary, or NULL if it doesn't exist.",
    idea: "Wrap the query in a scalar subquery: an empty result becomes NULL instead of 'no rows'.",
    sql: `SELECT (
  SELECT DISTINCT salary
  FROM Employee
  ORDER BY salary DESC
  LIMIT 1 OFFSET 1
) AS SecondHighestSalary;`,
    alt: [
      { label: "MAX below MAX", sql: `SELECT MAX(salary) AS SecondHighestSalary
FROM Employee
WHERE salary < (SELECT MAX(salary) FROM Employee);` },
      { label: "DENSE_RANK", sql: `SELECT MAX(salary) AS SecondHighestSalary
FROM (
  SELECT salary, DENSE_RANK() OVER (ORDER BY salary DESC) AS rnk
  FROM Employee
) t
WHERE rnk = 2;` }
    ],
    gotchas: ["DISTINCT: salaries [100, 100] have no second highest.", "An aggregate (MAX) over zero rows returns NULL, a plain SELECT returns no rows."]
  },
  {
    id: "lc177", num: 177, title: "Nth Highest Salary", platform: "LeetCode",
    url: LC("nth-highest-salary"), diff: "Medium", dialect: "MySQL",
    tags: ["nth", "function", "dense-rank"], patterns: ["nth", "procs"], viz: ["v-rank"],
    task: "Write a function returning the Nth highest distinct salary (NULL if it doesn't exist).",
    idea: "DENSE_RANK gives distinct salaries consecutive ranks, so filter rank = N. (LIMIT can't take an expression, so the OFFSET version needs SET N = N-1 first.)",
    sql: `CREATE FUNCTION getNthHighestSalary(N INT) RETURNS INT
BEGIN
  RETURN (
    SELECT DISTINCT salary
    FROM (
      SELECT salary, DENSE_RANK() OVER (ORDER BY salary DESC) AS rnk
      FROM Employee
    ) t
    WHERE rnk = N
  );
END`,
    alt: [{ label: "LIMIT / OFFSET", sql: `CREATE FUNCTION getNthHighestSalary(N INT) RETURNS INT
BEGIN
  SET N = N - 1;          -- LIMIT/OFFSET can't take N-1 directly
  RETURN (
    SELECT DISTINCT salary
    FROM Employee
    ORDER BY salary DESC
    LIMIT 1 OFFSET N
  );
END` }],
    gotchas: ["The OFFSET version fails for N <= 0 (negative offset); DENSE_RANK just returns NULL."]
  },
  {
    id: "lc178", num: 178, title: "Rank Scores", platform: "LeetCode",
    url: LC("rank-scores"), diff: "Medium", dialect: "MySQL",
    tags: ["dense-rank"], patterns: ["window-syntax", "top-n"], viz: ["v-rank"],
    task: "Rank scores high→low; ties share a rank; no gaps after ties.",
    idea: "'No gaps after ties' = DENSE_RANK.",
    sql: `SELECT score,
       DENSE_RANK() OVER (ORDER BY score DESC) AS \`rank\`
FROM Scores
ORDER BY score DESC;`,
    alt: [{ label: "Without window functions", sql: `SELECT s1.score,
       (SELECT COUNT(DISTINCT s2.score)
        FROM Scores s2
        WHERE s2.score >= s1.score) AS \`rank\`
FROM Scores s1
ORDER BY s1.score DESC;` }],
    gotchas: ["`rank` is a reserved word in MySQL 8: quote it with backticks."]
  },
  {
    id: "lc184", num: 184, title: "Department Highest Salary", platform: "LeetCode",
    url: LC("department-highest-salary"), diff: "Medium", dialect: "MySQL",
    tags: ["top-n", "rank", "cte"], patterns: ["top-n"], viz: ["v-rank"],
    task: "Employees with the highest salary in each department (ties included).",
    idea: "Top-1 per group with ties → RANK() (or DENSE_RANK) partitioned by department, keep rank 1.",
    sql: `WITH ranked AS (
  SELECT d.name AS Department, e.name AS Employee, e.salary AS Salary,
         RANK() OVER (PARTITION BY e.departmentId ORDER BY e.salary DESC) AS rnk
  FROM Employee e
  JOIN Department d ON e.departmentId = d.id
)
SELECT Department, Employee, Salary
FROM ranked
WHERE rnk = 1;`,
    alt: [{ label: "Tuple IN + GROUP BY", sql: `SELECT d.name AS Department, e.name AS Employee, e.salary AS Salary
FROM Employee e
JOIN Department d ON e.departmentId = d.id
WHERE (e.departmentId, e.salary) IN (
  SELECT departmentId, MAX(salary) FROM Employee GROUP BY departmentId
);` }],
    gotchas: ["ROW_NUMBER would drop tied employees."]
  },
  {
    id: "lc1070", num: 1070, title: "Product Sales Analysis III", platform: "LeetCode",
    url: LC("product-sales-analysis-iii"), diff: "Medium", dialect: "MySQL",
    tags: ["first-per-group", "subquery"], patterns: ["latest"], viz: [],
    task: "All sales that happened in each product's first year: product_id, first_year, quantity, price.",
    idea: "Find MIN(year) per product, then keep every sale matching (product_id, that year). There may be several.",
    sql: `SELECT product_id, year AS first_year, quantity, price
FROM Sales
WHERE (product_id, year) IN (
  SELECT product_id, MIN(year)
  FROM Sales
  GROUP BY product_id
);`,
    alt: [{ label: "RANK window", sql: `SELECT product_id, year AS first_year, quantity, price
FROM (
  SELECT *, RANK() OVER (PARTITION BY product_id ORDER BY year) AS rnk
  FROM Sales
) t
WHERE rnk = 1;` }],
    gotchas: ["Using ROW_NUMBER would keep only one of several first-year sales; RANK keeps them all."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 5, title: "Window Functions",
  goal: "Top-N per group, LAG/LEAD, rolling windows with frames, first-event logic, ROW_NUMBER for 'Nth event'.",
  problems: [
  {
    id: "lc185", num: 185, title: "Department Top Three Salaries", platform: "LeetCode",
    url: LC("department-top-three-salaries"), diff: "Hard", dialect: "MySQL",
    tags: ["top-n", "dense-rank"], patterns: ["top-n"], viz: ["v-rank"],
    task: "Employees who earn one of the top 3 UNIQUE salaries in their department.",
    idea: "'Top 3 unique salaries' = DENSE_RANK <= 3 per department.",
    sql: `WITH ranked AS (
  SELECT d.name AS Department, e.name AS Employee, e.salary AS Salary,
         DENSE_RANK() OVER (PARTITION BY e.departmentId ORDER BY e.salary DESC) AS rnk
  FROM Employee e
  JOIN Department d ON e.departmentId = d.id
)
SELECT Department, Employee, Salary
FROM ranked
WHERE rnk <= 3;`,
    alt: [{ label: "Correlated subquery (classic)", sql: `SELECT d.name AS Department, e.name AS Employee, e.salary AS Salary
FROM Employee e
JOIN Department d ON e.departmentId = d.id
WHERE 3 > (
  SELECT COUNT(DISTINCT e2.salary)
  FROM Employee e2
  WHERE e2.departmentId = e.departmentId
    AND e2.salary > e.salary
);` }],
    gotchas: ["RANK would skip ranks after ties and could return fewer than 3 unique salaries."]
  },
  {
    id: "lc180", num: 180, title: "Consecutive Numbers", platform: "LeetCode",
    url: LC("consecutive-numbers"), diff: "Medium", dialect: "MySQL",
    tags: ["lag-lead", "consecutive"], patterns: ["lag-lead", "islands"], viz: ["v-laglead"],
    task: "Numbers that appear at least three times consecutively.",
    idea: "Compare each row with the previous two using LAG(num, 1) and LAG(num, 2).",
    sql: `SELECT DISTINCT num AS ConsecutiveNums
FROM (
  SELECT num,
         LAG(num, 1) OVER (ORDER BY id) AS prev1,
         LAG(num, 2) OVER (ORDER BY id) AS prev2
  FROM Logs
) t
WHERE num = prev1
  AND num = prev2;`,
    alt: [{ label: "Triple self-join", sql: `SELECT DISTINCT l1.num AS ConsecutiveNums
FROM Logs l1
JOIN Logs l2 ON l2.id = l1.id + 1 AND l2.num = l1.num
JOIN Logs l3 ON l3.id = l1.id + 2 AND l3.num = l1.num;` }],
    gotchas: ["DISTINCT: a run of 5 produces several matches.", "For 'N in a row' with large N, use gaps-and-islands instead."]
  },
  {
    id: "lc1321", num: 1321, title: "Restaurant Growth", platform: "LeetCode",
    url: LC("restaurant-growth"), diff: "Medium", dialect: "MySQL",
    tags: ["rolling", "frame", "cte"], patterns: ["rolling"], viz: ["v-frame"],
    task: "7-day moving sum and average (rounded to 2) of daily amounts, starting from the 7th day.",
    idea: "First aggregate to one row per day, THEN apply a 7-row frame; skip the first 6 days.",
    sql: `WITH daily AS (
  SELECT visited_on, SUM(amount) AS amount
  FROM Customer
  GROUP BY visited_on
),
rolling AS (
  SELECT visited_on,
         SUM(amount) OVER (ORDER BY visited_on
                           ROWS BETWEEN 6 PRECEDING AND CURRENT ROW) AS amount,
         ROW_NUMBER() OVER (ORDER BY visited_on) AS day_no
  FROM daily
)
SELECT visited_on, amount, ROUND(amount / 7, 2) AS average_amount
FROM rolling
WHERE day_no >= 7
ORDER BY visited_on;`,
    alt: [{ label: "RANGE with INTERVAL (handles missing days)", sql: `WITH daily AS (
  SELECT visited_on, SUM(amount) AS amount FROM Customer GROUP BY visited_on
),
rolled AS (
  SELECT visited_on,
         SUM(amount) OVER (ORDER BY visited_on
                           RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW) AS amount
  FROM daily
)
SELECT visited_on, amount, ROUND(amount / 7, 2) AS average_amount
FROM rolled
WHERE visited_on >= (SELECT MIN(visited_on) FROM Customer) + INTERVAL 6 DAY
ORDER BY visited_on;` }],
    gotchas: ["Multiple customers per day → aggregate per day first.", "ROWS counts rows; RANGE counts values (dates). ROWS is fine here because every day has data."]
  },
  {
    id: "lc550", num: 550, title: "Game Play Analysis IV", platform: "LeetCode",
    url: LC("game-play-analysis-iv"), diff: "Medium", dialect: "MySQL",
    tags: ["retention", "first-per-group", "date"], patterns: ["retention", "dates"], viz: [],
    task: "Fraction of players who logged in again the day after their first login, rounded to 2.",
    idea: "Day-1 retention: find each player's first date, check for a login on first_date + 1, divide by total players.",
    sql: `WITH firsts AS (
  SELECT player_id, MIN(event_date) AS first_login
  FROM Activity
  GROUP BY player_id
)
SELECT ROUND(COUNT(a.player_id) / COUNT(*), 2) AS fraction
FROM firsts f
LEFT JOIN Activity a
  ON a.player_id = f.player_id
 AND a.event_date = DATE_ADD(f.first_login, INTERVAL 1 DAY);`,
    gotchas: ["'Logged in the day after the FIRST login', not any two consecutive days.", "COUNT(a.player_id) counts only matched rows; COUNT(*) counts all players."]
  },
  {
    id: "lc1174", num: 1174, title: "Immediate Food Delivery II", platform: "LeetCode",
    url: LC("immediate-food-delivery-ii"), diff: "Medium", dialect: "MySQL",
    tags: ["first-per-group", "rate"], patterns: ["latest", "rates"], viz: [],
    task: "% of customers' FIRST orders that were immediate (order date = preferred delivery date), rounded to 2.",
    idea: "Keep only first orders, then AVG(boolean) × 100.",
    sql: `SELECT ROUND(100 * AVG(order_date = customer_pref_delivery_date), 2) AS immediate_percentage
FROM Delivery
WHERE (customer_id, order_date) IN (
  SELECT customer_id, MIN(order_date)
  FROM Delivery
  GROUP BY customer_id
);`,
    alt: [{ label: "ROW_NUMBER", sql: `SELECT ROUND(100 * AVG(order_date = customer_pref_delivery_date), 2) AS immediate_percentage
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY order_date) AS rn
  FROM Delivery
) t
WHERE rn = 1;` }],
    gotchas: []
  },
  {
    id: "dl-third-transaction", title: "Uber: User's Third Transaction", platform: "DataLemur",
    url: DL("sql-third-transaction"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["row-number", "nth-event"], patterns: ["top-n"], viz: ["v-rank"],
    task: "transactions(user_id, spend, transaction_date). Return each user's 3rd transaction: user_id, spend, transaction_date.",
    idea: "Number each user's transactions in date order with ROW_NUMBER, keep row 3.",
    sql: `WITH numbered AS (
  SELECT user_id, spend, transaction_date,
         ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY transaction_date) AS rn
  FROM transactions
)
SELECT user_id, spend, transaction_date
FROM numbered
WHERE rn = 3;`,
    gotchas: ["You can't filter a window function in WHERE of the same query: wrap it in a CTE/subquery."]
  },
  {
    id: "dl-rolling-tweets", title: "Twitter: Tweets' Rolling Averages", platform: "DataLemur",
    url: DL("rolling-average-tweets"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["rolling", "frame"], patterns: ["rolling"], viz: ["v-frame"],
    task: "tweets(user_id, tweet_date, tweet_count). 3-day rolling average of tweet_count per user, rounded to 2.",
    idea: "AVG over a frame of the current row and the 2 before it, per user.",
    sql: `SELECT user_id, tweet_date,
       ROUND(AVG(tweet_count) OVER (
         PARTITION BY user_id
         ORDER BY tweet_date
         ROWS BETWEEN 2 PRECEDING AND CURRENT ROW
       ), 2) AS rolling_avg_3d
FROM tweets;`,
    gotchas: ["The first 2 rows average over 1 and 2 rows. That's expected here."]
  },
  {
    id: "dl-highest-grossing", title: "Amazon: Highest-Grossing Items", platform: "DataLemur",
    url: DL("sql-highest-grossing"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["top-n", "rank", "cte"], patterns: ["top-n"], viz: ["v-rank"],
    task: "product_spend(category, product, user_id, spend, transaction_date). Top 2 products by total spend per category in 2022: category, product, total_spend.",
    idea: "Aggregate first (total per product), then rank within category, then filter.",
    sql: `WITH totals AS (
  SELECT category, product, SUM(spend) AS total_spend
  FROM product_spend
  WHERE EXTRACT(YEAR FROM transaction_date) = 2022
  GROUP BY category, product
),
ranked AS (
  SELECT *, RANK() OVER (PARTITION BY category ORDER BY total_spend DESC) AS rnk
  FROM totals
)
SELECT category, product, total_spend
FROM ranked
WHERE rnk <= 2
ORDER BY category, rnk;`,
    gotchas: ["Aggregate → rank → filter. The three-step top-N template."]
  },
  {
    id: "dl-top-three-salaries", title: "FAANG: Top Three Salaries", platform: "DataLemur",
    url: DL("sql-top-three-salaries"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["top-n", "dense-rank"], patterns: ["top-n"], viz: ["v-rank"],
    task: "employee(employee_id, name, salary, department_id, manager_id), department(department_id, department_name). Top 3 salaries per department; order by department_name, salary DESC, name.",
    idea: "Same as LC 185: DENSE_RANK <= 3, plus a specific sort order.",
    sql: `WITH ranked AS (
  SELECT d.department_name, e.name, e.salary,
         DENSE_RANK() OVER (PARTITION BY e.department_id ORDER BY e.salary DESC) AS rnk
  FROM employee e
  JOIN department d ON e.department_id = d.department_id
)
SELECT department_name, name, salary
FROM ranked
WHERE rnk <= 3
ORDER BY department_name, salary DESC, name;`,
    gotchas: []
  },
  {
    id: "dl-odd-even", title: "Google: Odd and Even Measurements", platform: "DataLemur",
    url: DL("odd-even-measurements"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["row-number", "cond-agg", "date"], patterns: ["cond-agg", "dates"], viz: ["v-pivot"],
    task: "measurements(measurement_id, measurement_value, measurement_time). Per day, sum of odd-numbered and even-numbered measurements (numbered by time within the day).",
    idea: "ROW_NUMBER per day, then conditional SUM using rn % 2.",
    sql: `WITH numbered AS (
  SELECT CAST(measurement_time AS DATE) AS measurement_day,
         measurement_value,
         ROW_NUMBER() OVER (
           PARTITION BY CAST(measurement_time AS DATE)
           ORDER BY measurement_time
         ) AS rn
  FROM measurements
)
SELECT measurement_day,
       SUM(measurement_value) FILTER (WHERE rn % 2 = 1) AS odd_sum,
       SUM(measurement_value) FILTER (WHERE rn % 2 = 0) AS even_sum
FROM numbered
GROUP BY measurement_day
ORDER BY measurement_day;`,
    gotchas: ["FILTER (WHERE …) is PostgreSQL; in MySQL use SUM(CASE WHEN … THEN value ELSE 0 END)."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 6, title: "Window Functions (5) + Dates and Strings (5)",
  goal: "Combining history tables, 'first record per group', histograms, swap tricks; date formatting, string casing, string aggregation, regex.",
  problems: [
  {
    id: "dl-spotify", title: "Spotify: Streaming History", platform: "DataLemur",
    url: DL("spotify-streaming-history"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["union", "group-by", "date"], patterns: ["union", "dates"], viz: [],
    task: "songs_history(history_id, user_id, song_id, song_plays) + songs_weekly(user_id, song_id, listen_time). Cumulative plays per (user, song) up to 2022-08-04, sorted DESC.",
    idea: "Turn weekly events into counts (filtered to <= Aug 4), stack with history via UNION ALL, then SUM.",
    sql: `WITH weekly AS (
  SELECT user_id, song_id, COUNT(*) AS song_plays
  FROM songs_weekly
  WHERE listen_time <= '2022-08-04 23:59:59'
  GROUP BY user_id, song_id
)
SELECT user_id, song_id, SUM(song_plays) AS song_plays
FROM (
  SELECT user_id, song_id, song_plays FROM songs_history
  UNION ALL
  SELECT user_id, song_id, song_plays FROM weekly
) all_plays
GROUP BY user_id, song_id
ORDER BY song_plays DESC;`,
    gotchas: ["`<= '2022-08-04'` alone means midnight and drops the rest of Aug 4. Use `< '2022-08-05'` or 23:59:59.", "New (user, song) pairs only in the weekly table must still appear, which is why UNION ALL is used instead of a JOIN."]
  },
  {
    id: "dl-card-launch", title: "JPMorgan: Card Launch Success", platform: "DataLemur",
    url: DL("card-launch-success"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["first-per-group", "row-number"], patterns: ["latest"], viz: ["v-rank"],
    task: "monthly_cards_issued(card_name, issued_amount, issue_month, issue_year). Each card's issued_amount in its launch month, ordered by amount DESC.",
    idea: "First row per card ordered by (year, month) → ROW_NUMBER = 1.",
    sql: `WITH ordered AS (
  SELECT card_name, issued_amount,
         ROW_NUMBER() OVER (PARTITION BY card_name
                            ORDER BY issue_year, issue_month) AS rn
  FROM monthly_cards_issued
)
SELECT card_name, issued_amount
FROM ordered
WHERE rn = 1
ORDER BY issued_amount DESC;`,
    gotchas: ["Order by year THEN month; ordering by month alone mixes years."]
  },
  {
    id: "dl-histogram-purchases", title: "Walmart: Histogram of Users and Purchases", platform: "DataLemur",
    url: DL("histogram-users-purchases"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["rank", "latest-per-group", "group-by"], patterns: ["latest"], viz: ["v-rank"],
    task: "user_transactions(product_id, user_id, spend, transaction_date). For each user's most recent transaction date: date, user_id, number of products bought that day.",
    idea: "RANK by date DESC per user (ties = same latest date kept), keep rank 1, then count.",
    sql: `WITH latest AS (
  SELECT transaction_date, user_id, product_id,
         RANK() OVER (PARTITION BY user_id ORDER BY transaction_date DESC) AS rnk
  FROM user_transactions
)
SELECT transaction_date, user_id, COUNT(product_id) AS purchase_count
FROM latest
WHERE rnk = 1
GROUP BY transaction_date, user_id
ORDER BY transaction_date;`,
    gotchas: ["RANK (not ROW_NUMBER): several products bought at the latest timestamp must all count."]
  },
  {
    id: "dl-swapped-food", title: "Zomato: Swapped Food Delivery", platform: "DataLemur",
    url: DL("sql-swapped-food-delivery"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["case", "subquery"], patterns: ["lag-lead"], viz: ["v-laglead"],
    task: "orders(order_id, item). Items were swapped pairwise; return corrected_order_id, item. A last odd order stays put.",
    idea: "Identical to LC 626 Exchange Seats: remap the ids.",
    sql: `SELECT
  CASE
    WHEN order_id % 2 = 1 AND order_id = (SELECT COUNT(*) FROM orders) THEN order_id
    WHEN order_id % 2 = 1 THEN order_id + 1
    ELSE order_id - 1
  END AS corrected_order_id,
  item
FROM orders
ORDER BY corrected_order_id;`,
    gotchas: []
  },
  {
    id: "dl-compressed-mode", title: "Alibaba: Compressed Mode", platform: "DataLemur",
    url: DL("alibaba-compressed-mode"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["mode", "subquery"], patterns: ["median-mode"], viz: [],
    task: "items_per_order(item_count, order_occurrences). The mode of item_count (all ties), ascending.",
    idea: "Data is already 'compressed' (value + frequency): the mode is the item_count(s) with MAX(order_occurrences).",
    sql: `SELECT item_count AS mode
FROM items_per_order
WHERE order_occurrences = (SELECT MAX(order_occurrences) FROM items_per_order)
ORDER BY item_count;`,
    alt: [{ label: "MODE() WITHIN GROUP (single answer only)", sql: `SELECT MODE() WITHIN GROUP (ORDER BY item_count) AS mode
FROM items_per_order, generate_series(1, order_occurrences);   -- expands rows; slow, ignores ties` }],
    gotchas: ["There can be several modes, so use a WHERE = MAX filter, not LIMIT 1."]
  },
  {
    id: "lc1141", num: 1141, title: "User Activity for the Past 30 Days I", platform: "LeetCode",
    url: LC("user-activity-for-the-past-30-days-i"), diff: "Easy", dialect: "MySQL",
    tags: ["date", "group-by"], patterns: ["dates"], viz: [],
    task: "Daily active users for the 30 days ending 2019-07-27 (inclusive).",
    idea: "30 days ending on 07-27 inclusive starts on 06-28. COUNT(DISTINCT user_id) per day.",
    sql: `SELECT activity_date AS day, COUNT(DISTINCT user_id) AS active_users
FROM Activity
WHERE activity_date BETWEEN DATE_SUB('2019-07-27', INTERVAL 29 DAY) AND '2019-07-27'
GROUP BY activity_date;`,
    gotchas: ["Off-by-one: '30 days ending today' = today − 29 … today.", "Dates after the end date exist in the test data. Bound both sides."]
  },
  {
    id: "lc1193", num: 1193, title: "Monthly Transactions I", platform: "LeetCode",
    url: LC("monthly-transactions-i"), diff: "Medium", dialect: "MySQL",
    tags: ["date", "cond-agg"], patterns: ["dates", "cond-agg"], viz: [],
    task: "Per month & country: count of transactions, approved count, total amount, approved amount.",
    idea: "Group by formatted month; approved metrics via conditional aggregation.",
    sql: `SELECT DATE_FORMAT(trans_date, '%Y-%m') AS month,
       country,
       COUNT(*)                                   AS trans_count,
       SUM(state = 'approved')                    AS approved_count,
       SUM(amount)                                AS trans_total_amount,
       SUM(CASE WHEN state = 'approved' THEN amount ELSE 0 END) AS approved_total_amount
FROM Transactions
GROUP BY month, country;`,
    gotchas: ["country can be NULL; GROUP BY keeps NULL as its own group (that's expected).", "PostgreSQL: TO_CHAR(trans_date, 'YYYY-MM')."]
  },
  {
    id: "lc1667", num: 1667, title: "Fix Names in a Table", platform: "LeetCode",
    url: LC("fix-names-in-a-table"), diff: "Easy", dialect: "MySQL",
    tags: ["string"], patterns: ["strings"], viz: [],
    task: "Capitalize the first letter of each name, lowercase the rest; order by user_id.",
    idea: "UPPER(first char) + LOWER(rest).",
    sql: `SELECT user_id,
       CONCAT(UPPER(LEFT(name, 1)), LOWER(SUBSTRING(name, 2))) AS name
FROM Users
ORDER BY user_id;`,
    gotchas: ["SQL strings are 1-indexed: SUBSTRING(name, 2) = from the 2nd character.", "PostgreSQL has INITCAP(name), but it capitalizes every word."]
  },
  {
    id: "lc1484", num: 1484, title: "Group Sold Products By The Date", platform: "LeetCode",
    url: LC("group-sold-products-by-the-date"), diff: "Easy", dialect: "MySQL",
    tags: ["string-agg", "group-by"], patterns: ["strings"], viz: [],
    task: "Per sell_date: number of distinct products and a comma-separated, sorted list of them.",
    idea: "String aggregation: GROUP_CONCAT(DISTINCT … ORDER BY … SEPARATOR ',').",
    sql: `SELECT sell_date,
       COUNT(DISTINCT product) AS num_sold,
       GROUP_CONCAT(DISTINCT product ORDER BY product SEPARATOR ',') AS products
FROM Activities
GROUP BY sell_date
ORDER BY sell_date;`,
    alt: [{ label: "PostgreSQL", sql: `SELECT sell_date,
       COUNT(DISTINCT product) AS num_sold,
       STRING_AGG(DISTINCT product, ',' ORDER BY product) AS products
FROM Activities
GROUP BY sell_date
ORDER BY sell_date;` }],
    gotchas: ["The table has duplicate rows, so DISTINCT is needed in both the count and the list."]
  },
  {
    id: "lc1517", num: 1517, title: "Find Users With Valid E-Mails", platform: "LeetCode",
    url: LC("find-users-with-valid-e-mails"), diff: "Easy", dialect: "MySQL",
    tags: ["regex", "string"], patterns: ["strings"], viz: [],
    task: "Valid email: prefix starts with a letter, then letters/digits/'_'/'.'/'-', domain exactly '@leetcode.com'.",
    idea: "Anchored regex ^…$ with a character class; escape the dot; make it case-sensitive.",
    sql: `SELECT *
FROM Users
WHERE REGEXP_LIKE(mail, '^[A-Za-z][A-Za-z0-9_.-]*@leetcode[.]com$', 'c');`,
    alt: [{ label: "PostgreSQL", sql: `SELECT *
FROM users
WHERE mail ~ '^[A-Za-z][A-Za-z0-9_.-]*@leetcode\\.com$';   -- ~ is case-sensitive, ~* is not` }],
    gotchas: ["Unescaped '.' matches any character: 'leetcodeXcom' would pass.", "Without ^ and $ the pattern can match a substring.", "MySQL REGEXP is case-insensitive under default collation; the 'c' flag forces case-sensitive."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 7, title: "Analytics: CTR, Activation, Funnels and Engagement",
  goal: "Turn business definitions into ratios. Watch integer division, denominators, LEFT JOINs that keep the denominator intact.",
  problems: [
  {
    id: "dl-ctr", title: "Facebook: App Click-through Rate", platform: "DataLemur",
    url: DL("click-through-rate"), diff: "Easy", dialect: "PostgreSQL",
    tags: ["rate", "cond-agg"], patterns: ["rates", "cond-agg"], viz: [],
    task: "events(app_id, event_type, timestamp). CTR % = 100.0 × clicks / impressions per app in 2022, rounded to 2.",
    idea: "Two conditional counts in one pass; multiply by 100.0 to force decimal division.",
    sql: `SELECT app_id,
       ROUND(100.0 *
             COUNT(*) FILTER (WHERE event_type = 'click') /
             COUNT(*) FILTER (WHERE event_type = 'impression'), 2) AS ctr
FROM events
WHERE timestamp >= '2022-01-01'
  AND timestamp <  '2023-01-01'
GROUP BY app_id;`,
    alt: [{ label: "SUM(CASE…) (portable)", sql: `SELECT app_id,
       ROUND(100.0 * SUM(CASE WHEN event_type = 'click' THEN 1 ELSE 0 END)
                   / SUM(CASE WHEN event_type = 'impression' THEN 1 ELSE 0 END), 2) AS ctr
FROM events
WHERE EXTRACT(YEAR FROM timestamp) = 2022
GROUP BY app_id;` }],
    gotchas: ["Integer / integer = integer in PostgreSQL (1/2 = 0). Multiply by 100.0 first, or cast ::DECIMAL.", "Guard against zero impressions with NULLIF(denominator, 0) in real life."]
  },
  {
    id: "dl-second-day", title: "TikTok: Second Day Confirmation", platform: "DataLemur",
    url: DL("second-day-confirmation"), diff: "Easy", dialect: "PostgreSQL",
    tags: ["date", "inner-join"], patterns: ["dates"], viz: [],
    task: "emails(email_id, user_id, signup_date), texts(text_id, email_id, signup_action, action_date). Users who confirmed exactly on the day after signing up.",
    idea: "Join emails ↔ texts, compare DATES (not timestamps): action_date::date = signup_date::date + 1.",
    sql: `SELECT DISTINCT e.user_id
FROM emails e
JOIN texts t ON e.email_id = t.email_id
WHERE t.signup_action = 'Confirmed'
  AND t.action_date::date = e.signup_date::date + 1;`,
    gotchas: ["Comparing timestamps with + INTERVAL '1 day' fails if the times of day differ; cast to date first.", "date + integer = date in PostgreSQL."]
  },
  {
    id: "dl-signup-activation", title: "TikTok: Signup Activation Rate", platform: "DataLemur",
    url: DL("signup-confirmation-rate"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["rate", "left-join"], patterns: ["rates", "joins"], viz: [],
    task: "emails(email_id, user_id, signup_date), texts(text_id, email_id, signup_action). Share of emails that were confirmed, rounded to 2.",
    idea: "LEFT JOIN keeps every signup in the denominator; put the 'Confirmed' filter in ON so unconfirmed users stay.",
    sql: `SELECT ROUND(COUNT(DISTINCT t.email_id)::DECIMAL
             / COUNT(DISTINCT e.email_id), 2) AS confirm_rate
FROM emails e
LEFT JOIN texts t
  ON e.email_id = t.email_id
 AND t.signup_action = 'Confirmed';`,
    gotchas: ["Putting `signup_action = 'Confirmed'` in WHERE turns the LEFT JOIN into an INNER JOIN and the rate becomes 1.0.", "Users can receive several texts, so count DISTINCT."]
  },
  {
    id: "dl-post-hiatus", title: "Facebook: Average Post Hiatus", platform: "DataLemur",
    url: DL("sql-average-post-hiatus-1"), diff: "Easy", dialect: "PostgreSQL",
    tags: ["date", "group-by", "having"], patterns: ["dates"], viz: [],
    task: "posts(user_id, post_id, post_content, post_date). For users with 2+ posts in 2021: days between first and last post.",
    idea: "MAX(date) − MIN(date) per user; HAVING count > 1.",
    sql: `SELECT user_id,
       MAX(post_date::date) - MIN(post_date::date) AS days_between
FROM posts
WHERE DATE_PART('year', post_date) = 2021
GROUP BY user_id
HAVING COUNT(post_id) > 1;`,
    gotchas: ["date − date = integer days in PostgreSQL; timestamp − timestamp = interval. MySQL: DATEDIFF(max, min)."]
  },
  {
    id: "dl-laptop-mobile", title: "NY Times: Laptop vs Mobile Viewership", platform: "DataLemur",
    url: DL("laptop-mobile-viewership"), diff: "Easy", dialect: "PostgreSQL",
    tags: ["cond-agg"], patterns: ["cond-agg"], viz: ["v-pivot"],
    task: "viewership(user_id, device_type, view_time). laptop_views and mobile_views (tablet + phone).",
    idea: "Two conditional counts in a single row.",
    sql: `SELECT
  COUNT(*) FILTER (WHERE device_type = 'laptop')            AS laptop_views,
  COUNT(*) FILTER (WHERE device_type IN ('tablet', 'phone')) AS mobile_views
FROM viewership;`,
    alt: [{ label: "SUM(CASE…)", sql: `SELECT
  SUM(CASE WHEN device_type = 'laptop' THEN 1 ELSE 0 END)              AS laptop_views,
  SUM(CASE WHEN device_type IN ('tablet', 'phone') THEN 1 ELSE 0 END) AS mobile_views
FROM viewership;` }],
    gotchas: []
  },
  {
    id: "dl-snaps", title: "Snapchat: Sending vs Opening Snaps", platform: "DataLemur",
    url: DL("time-spent-snaps"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["rate", "cond-agg", "inner-join"], patterns: ["cond-agg", "rates"], viz: [],
    task: "activities(activity_id, user_id, activity_type, time_spent, activity_date), age_breakdown(user_id, age_bucket). Per age bucket: send % and open % of (send + open) time, rounded to 2.",
    idea: "Restrict to send/open, then each share = conditional SUM / total SUM.",
    sql: `SELECT ab.age_bucket,
       ROUND(100.0 * SUM(a.time_spent) FILTER (WHERE a.activity_type = 'send')
                   / SUM(a.time_spent), 2) AS send_perc,
       ROUND(100.0 * SUM(a.time_spent) FILTER (WHERE a.activity_type = 'open')
                   / SUM(a.time_spent), 2) AS open_perc
FROM activities a
JOIN age_breakdown ab ON a.user_id = ab.user_id
WHERE a.activity_type IN ('send', 'open')
GROUP BY ab.age_bucket;`,
    gotchas: ["Exclude 'chat' from the denominator. It's in the table but not in the definition."]
  },
  {
    id: "dl-international-calls", title: "Verizon: International Call Percentage", platform: "DataLemur",
    url: DL("international-call-percentage"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["double-join", "rate"], patterns: ["joins", "rates"], viz: [],
    task: "phone_calls(caller_id, receiver_id, call_time), phone_info(caller_id, country_id, network, phone_number). % of calls where caller and receiver are in different countries, rounded to 1.",
    idea: "Join phone_info TWICE: once as the caller, once as the receiver.",
    sql: `SELECT ROUND(100.0 *
         SUM(CASE WHEN caller.country_id <> receiver.country_id THEN 1 ELSE 0 END)
         / COUNT(*), 1) AS international_calls_pct
FROM phone_calls pc
LEFT JOIN phone_info caller   ON pc.caller_id   = caller.caller_id
LEFT JOIN phone_info receiver ON pc.receiver_id = receiver.caller_id;`,
    gotchas: ["Same lookup table, two roles → two aliases.", "LEFT JOIN keeps calls with unknown info in the denominator."]
  },
  {
    id: "dl-supercloud", title: "Microsoft: Supercloud Customer", platform: "DataLemur",
    url: DL("supercloud-customer"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["division", "having"], patterns: ["division"], viz: [],
    task: "customer_contracts(customer_id, product_id, amount), products(product_id, product_category, product_name). Customers who bought from EVERY category.",
    idea: "Relational division again: distinct categories per customer = total distinct categories.",
    sql: `SELECT cc.customer_id
FROM customer_contracts cc
JOIN products p ON cc.product_id = p.product_id
GROUP BY cc.customer_id
HAVING COUNT(DISTINCT p.product_category) =
       (SELECT COUNT(DISTINCT product_category) FROM products);`,
    gotchas: ["Same shape as LC 1045. Recognise 'every / all' → division pattern."]
  },
  {
    id: "dl-db2", title: "IBM: db2 Product Analytics", platform: "DataLemur",
    url: DL("sql-ibm-db2-product-analytics"), diff: "Easy", dialect: "PostgreSQL",
    tags: ["histogram", "left-join", "group-by"], patterns: ["joins"], viz: [],
    task: "queries(employee_id, query_id, query_starttime, execution_time), employees(employee_id, full_name, gender). Histogram of unique queries per employee in Q3 2023 (incl. employees with 0): unique_queries, employee_count.",
    idea: "Two-level aggregation: count per employee (LEFT JOIN keeps zeros), then count employees per bucket.",
    sql: `WITH per_employee AS (
  SELECT e.employee_id,
         COUNT(DISTINCT q.query_id) AS unique_queries
  FROM employees e
  LEFT JOIN queries q
    ON e.employee_id = q.employee_id
   AND q.query_starttime >= '2023-07-01'
   AND q.query_starttime <  '2023-10-01'
  GROUP BY e.employee_id
)
SELECT unique_queries, COUNT(*) AS employee_count
FROM per_employee
GROUP BY unique_queries
ORDER BY unique_queries;`,
    gotchas: ["Date filter goes in ON. In WHERE it would remove the zero-query employees.", "The link was renamed: it's now /sql-ibm-db2-product-analytics."]
  },
  {
    id: "lc262", num: 262, title: "Trips and Users", platform: "LeetCode",
    url: LC("trips-and-users"), diff: "Hard", dialect: "MySQL",
    tags: ["double-join", "rate", "date"], patterns: ["rates", "joins"], viz: [],
    task: "Daily cancellation rate (2013-10-01..03) for requests where BOTH client and driver are unbanned, rounded to 2.",
    idea: "Join Users twice (client role, driver role) to filter banned; rate = AVG(status <> 'completed').",
    sql: `SELECT t.request_at AS Day,
       ROUND(AVG(t.status <> 'completed'), 2) AS \`Cancellation Rate\`
FROM Trips t
JOIN Users c ON t.client_id = c.users_id AND c.banned = 'No'
JOIN Users d ON t.driver_id = d.users_id AND d.banned = 'No'
WHERE t.request_at BETWEEN '2013-10-01' AND '2013-10-03'
GROUP BY t.request_at;`,
    alt: [{ label: "NOT IN banned users", sql: `SELECT request_at AS Day,
       ROUND(SUM(status LIKE 'cancelled%') / COUNT(*), 2) AS \`Cancellation Rate\`
FROM Trips
WHERE request_at BETWEEN '2013-10-01' AND '2013-10-03'
  AND client_id NOT IN (SELECT users_id FROM Users WHERE banned = 'Yes')
  AND driver_id NOT IN (SELECT users_id FROM Users WHERE banned = 'Yes')
GROUP BY request_at;` }],
    gotchas: ["Two statuses mean 'cancelled' (by driver / by client), so test `<> 'completed'`.", "Column alias with a space needs backticks in MySQL."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 8, title: "Analytics: Retention, Streaks, Growth and Median",
  goal: "Month-over-month logic, gaps-and-islands, LAG for growth, PERCENTILE_CONT, state machines with FULL OUTER JOIN.",
  problems: [
  {
    id: "dl-user-retention", title: "Facebook: Active User Retention", platform: "DataLemur",
    url: DL("user-retention"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["retention", "exists", "date"], patterns: ["retention"], viz: [],
    task: "user_actions(user_id, event_id, event_type, event_date). Monthly active users in July 2022 = users active in July AND June. Output month (7), monthly_active_users.",
    idea: "Users active this month WHERE EXISTS an action in the previous month.",
    sql: `SELECT EXTRACT(MONTH FROM curr.event_date) AS month,
       COUNT(DISTINCT curr.user_id)       AS monthly_active_users
FROM user_actions curr
WHERE curr.event_date >= '2022-07-01'
  AND curr.event_date <  '2022-08-01'
  AND curr.event_type IN ('sign-in', 'like', 'comment')
  AND EXISTS (
        SELECT 1
        FROM user_actions prev
        WHERE prev.user_id = curr.user_id
          AND prev.event_type IN ('sign-in', 'like', 'comment')
          AND prev.event_date >= '2022-06-01'
          AND prev.event_date <  '2022-07-01')
GROUP BY EXTRACT(MONTH FROM curr.event_date);`,
    gotchas: ["Correlated EXISTS reads as 'and there is some row where…'. Perfect for 'also did X'."]
  },
  {
    id: "dl-reactivated", title: "Facebook: Reactivated Users", platform: "DataLemur",
    url: DL("reactivated-users"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["retention", "not-exists", "date"], patterns: ["retention", "anti-join"], viz: [],
    task: "user_logins(user_id, login_date), 2022 only. Per month, users who logged in this month but NOT in the previous month. Output mth, reactivated_users.",
    idea: "Mirror image of retention: NOT EXISTS a login in DATE_TRUNC('month', current) − 1 month.",
    sql: `SELECT EXTRACT(MONTH FROM curr.login_date) AS mth,
       COUNT(DISTINCT curr.user_id)       AS reactivated_users
FROM user_logins curr
WHERE NOT EXISTS (
  SELECT 1
  FROM user_logins prev
  WHERE prev.user_id = curr.user_id
    AND DATE_TRUNC('month', prev.login_date) =
        DATE_TRUNC('month', curr.login_date) - INTERVAL '1 month'
)
GROUP BY EXTRACT(MONTH FROM curr.login_date)
ORDER BY mth;`,
    gotchas: ["Compare month buckets with DATE_TRUNC, which also works across year boundaries (Jan vs Dec)."]
  },
  {
    id: "dl-yoy", title: "Wayfair: Y-on-Y Growth Rate", platform: "DataLemur",
    url: DL("yoy-growth-rate"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["lag-lead", "growth"], patterns: ["lag-lead"], viz: ["v-laglead"],
    task: "user_transactions(transaction_id, product_id, spend, transaction_date). Per product & year: curr_year_spend, prev_year_spend, yoy_rate % (rounded 2).",
    idea: "Aggregate to (year, product), then LAG(spend) over years per product; growth = (curr − prev) / prev × 100.",
    sql: `WITH yearly AS (
  SELECT EXTRACT(YEAR FROM transaction_date) AS year,
         product_id,
         SUM(spend) AS curr_year_spend
  FROM user_transactions
  GROUP BY 1, 2
),
with_prev AS (
  SELECT *,
         LAG(curr_year_spend) OVER (PARTITION BY product_id ORDER BY year) AS prev_year_spend
  FROM yearly
)
SELECT year, product_id, curr_year_spend, prev_year_spend,
       ROUND(100.0 * (curr_year_spend - prev_year_spend) / prev_year_spend, 2) AS yoy_rate
FROM with_prev
ORDER BY product_id, year;`,
    gotchas: ["LAG returns NULL for the first year; the growth becomes NULL automatically (desired).", "PARTITION BY product_id, otherwise LAG reads another product's spend."]
  },
  {
    id: "dl-median-search", title: "Google: Median Search Frequency", platform: "DataLemur",
    url: DL("median-search-freq"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["median", "generate-series"], patterns: ["median-mode"], viz: [],
    task: "search_frequency(searches, num_users) is a frequency table. Median searches per user, rounded to 1.",
    idea: "Un-compress: repeat each row num_users times with generate_series, then PERCENTILE_CONT(0.5).",
    sql: `WITH expanded AS (
  SELECT searches
  FROM search_frequency
  CROSS JOIN LATERAL generate_series(1, num_users)
)
SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY searches)::DECIMAL, 1) AS median
FROM expanded;`,
    alt: [{ label: "Cumulative frequency (no expansion, scales)", sql: `-- Each value covers positions (lo, hi] in the sorted list.
-- The median sits at positions FLOOR((n+1)/2) and CEIL((n+1)/2).
WITH cum AS (
  SELECT searches,
         SUM(num_users) OVER (ORDER BY searches)             AS hi,
         SUM(num_users) OVER (ORDER BY searches) - num_users AS lo,
         SUM(num_users) OVER ()                              AS n
  FROM search_frequency
)
SELECT ROUND(AVG(searches)::DECIMAL, 1) AS median
FROM cum
WHERE hi >= FLOOR((n + 1) / 2.0)
  AND lo <  CEIL((n + 1) / 2.0);` }],
    gotchas: ["PERCENTILE_CONT returns double precision; cast to DECIMAL before ROUND(x, 1).", "PERCENTILE_CONT interpolates (even count → average of the middle two); PERCENTILE_DISC picks an actual value."]
  },
  {
    id: "dl-filing-years", title: "Intuit: Consecutive Filing Years", platform: "DataLemur",
    url: DL("consecutive-filing-years"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["islands", "row-number"], patterns: ["islands"], viz: ["v-islands"],
    task: "filed_taxes(filing_id, user_id, filing_date, product). Users who filed with any TurboTax version for 3+ consecutive years.",
    idea: "Gaps & islands: year − ROW_NUMBER() is constant within a run of consecutive years. Group by it and count.",
    sql: `WITH turbo AS (
  SELECT DISTINCT user_id, EXTRACT(YEAR FROM filing_date) AS yr
  FROM filed_taxes
  WHERE product ILIKE 'TurboTax%'
),
islands AS (
  SELECT user_id, yr,
         yr - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY yr) AS grp
  FROM turbo
)
SELECT DISTINCT user_id
FROM islands
GROUP BY user_id, grp
HAVING COUNT(*) >= 3
ORDER BY user_id;`,
    alt: [{ label: "LAG twice", sql: `WITH turbo AS (
  SELECT user_id, EXTRACT(YEAR FROM filing_date) AS yr,
         LAG(EXTRACT(YEAR FROM filing_date), 1) OVER w AS y1,
         LAG(EXTRACT(YEAR FROM filing_date), 2) OVER w AS y2
  FROM filed_taxes
  WHERE product ILIKE 'TurboTax%'
  WINDOW w AS (PARTITION BY user_id ORDER BY filing_date)
)
SELECT DISTINCT user_id
FROM turbo
WHERE yr - y1 = 1 AND y1 - y2 = 1
ORDER BY user_id;` }],
    gotchas: ["Filter TurboTax BEFORE numbering rows, or a QuickBooks year would break/join islands incorrectly."]
  },
  {
    id: "dl-touch-streak", title: "Snowflake: Marketing Touch Streak", platform: "DataLemur",
    url: DL("marketing-touch-streak"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["islands", "date"], patterns: ["islands", "dates"], viz: ["v-islands"],
    task: "marketing_touches(event_id, contact_id, event_type, event_date), crm_contacts(contact_id, email). Emails of contacts with touches in 3+ consecutive weeks AND at least one 'trial_request'.",
    idea: "Islands on WEEKS: DATE_TRUNC to week, subtract ROW_NUMBER weeks, group & count ≥ 3; then intersect with trial requesters.",
    sql: `WITH weeks AS (
  SELECT DISTINCT contact_id, DATE_TRUNC('week', event_date) AS wk
  FROM marketing_touches
),
islands AS (
  SELECT contact_id, wk,
         wk - ROW_NUMBER() OVER (PARTITION BY contact_id ORDER BY wk) * INTERVAL '1 week' AS grp
  FROM weeks
),
streakers AS (
  SELECT contact_id
  FROM islands
  GROUP BY contact_id, grp
  HAVING COUNT(*) >= 3
)
SELECT DISTINCT c.email
FROM streakers s
JOIN crm_contacts c ON s.contact_id = c.contact_id
WHERE EXISTS (
  SELECT 1 FROM marketing_touches m
  WHERE m.contact_id = s.contact_id
    AND m.event_type = 'trial_request'
);`,
    gotchas: ["Several touches in the same week must count once → DISTINCT week first.", "The 'trial_request' touch can be in any week, not necessarily inside the streak."]
  },
  {
    id: "lc601", num: 601, title: "Human Traffic of Stadium", platform: "LeetCode",
    url: LC("human-traffic-of-stadium"), diff: "Hard", dialect: "MySQL",
    tags: ["islands", "window-count"], patterns: ["islands"], viz: ["v-islands"],
    task: "Rows that belong to a run of 3+ consecutive ids where people >= 100, ordered by visit_date.",
    idea: "Filter people >= 100, then id − ROW_NUMBER() labels each run; keep rows whose run size >= 3.",
    sql: `WITH busy AS (
  SELECT *, id - ROW_NUMBER() OVER (ORDER BY id) AS grp
  FROM Stadium
  WHERE people >= 100
),
sized AS (
  SELECT *, COUNT(*) OVER (PARTITION BY grp) AS run_len
  FROM busy
)
SELECT id, visit_date, people
FROM sized
WHERE run_len >= 3
ORDER BY visit_date;`,
    gotchas: ["Output every row of the run, not only the 3rd: that's why COUNT() OVER (not GROUP BY) is used.", "'Consecutive' here means consecutive ids, not dates."]
  },
  {
    id: "dl-advertiser-status", title: "Facebook: Advertiser Status", platform: "DataLemur",
    url: DL("updated-status"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["full-outer-join", "case", "state-machine"], patterns: ["joins"], viz: ["v-joins"],
    task: "advertiser(user_id, status), daily_pay(user_id, paid). Compute new_status per user (NEW / EXISTING / CHURN / RESURRECT) from the transition table.",
    idea: "FULL OUTER JOIN covers users only in one table; a CASE encodes the state machine: no payment → CHURN; was CHURN & paid → RESURRECT; not in advertiser → NEW; else EXISTING.",
    sql: `SELECT COALESCE(a.user_id, p.user_id) AS user_id,
       CASE
         WHEN p.paid IS NULL     THEN 'CHURN'
         WHEN a.status IS NULL   THEN 'NEW'
         WHEN a.status = 'CHURN' THEN 'RESURRECT'
         ELSE 'EXISTING'
       END AS new_status
FROM advertiser a
FULL OUTER JOIN daily_pay p ON a.user_id = p.user_id
ORDER BY user_id;`,
    gotchas: ["CASE checks run top to bottom: put the most decisive rule (didn't pay → CHURN) first.", "MySQL has no FULL OUTER JOIN: emulate with LEFT JOIN UNION RIGHT JOIN."]
  },
  {
    id: "dl-shopping-spree", title: "Amazon: User Shopping Sprees", platform: "DataLemur",
    url: DL("amazon-shopping-spree"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["islands", "lag-lead", "date"], patterns: ["islands", "lag-lead"], viz: ["v-islands"],
    task: "transactions(user_id, amount, transaction_date). Users who purchased on 3+ consecutive days.",
    idea: "Work on DISTINCT purchase days; date − ROW_NUMBER days is constant within a streak.",
    sql: `WITH days AS (
  SELECT DISTINCT user_id, transaction_date::date AS d
  FROM transactions
),
islands AS (
  SELECT user_id,
         d - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY d)::int AS grp
  FROM days
)
SELECT DISTINCT user_id
FROM islands
GROUP BY user_id, grp
HAVING COUNT(*) >= 3
ORDER BY user_id;`,
    alt: [{ label: "LAG twice", sql: `WITH days AS (
  SELECT DISTINCT user_id, transaction_date::date AS d FROM transactions
),
lagged AS (
  SELECT user_id, d,
         LAG(d, 2) OVER (PARTITION BY user_id ORDER BY d) AS d_minus_2
  FROM days
)
SELECT DISTINCT user_id
FROM lagged
WHERE d - d_minus_2 = 2      -- 3 distinct days spanning 2 days = consecutive
ORDER BY user_id;` }],
    gotchas: ["Two purchases on the same day must not count as a streak, hence DISTINCT days."]
  },
  {
    id: "dl-repeated-payments", title: "Stripe: Repeated Payments", platform: "DataLemur",
    url: DL("repeated-payments"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["lag-lead", "date"], patterns: ["lag-lead", "dates"], viz: ["v-laglead"],
    task: "transactions(transaction_id, merchant_id, credit_card_id, amount, transaction_timestamp). Count payments repeated (same merchant, card, amount) within 10 minutes of the previous one.",
    idea: "Partition by (merchant, card, amount), LAG the timestamp, count rows where the gap ≤ 10 minutes.",
    sql: `WITH gaps AS (
  SELECT transaction_timestamp,
         LAG(transaction_timestamp) OVER (
           PARTITION BY merchant_id, credit_card_id, amount
           ORDER BY transaction_timestamp
         ) AS prev_ts
  FROM transactions
)
SELECT COUNT(*) AS payment_count
FROM gaps
WHERE transaction_timestamp - prev_ts <= INTERVAL '10 minutes';`,
    alt: [{ label: "Using EXTRACT(EPOCH)", sql: `WITH gaps AS (
  SELECT transaction_timestamp,
         LAG(transaction_timestamp) OVER (
           PARTITION BY merchant_id, credit_card_id, amount
           ORDER BY transaction_timestamp
         ) AS prev_ts
  FROM transactions
)
SELECT COUNT(*) AS payment_count
FROM gaps
WHERE EXTRACT(EPOCH FROM transaction_timestamp - prev_ts) / 60 <= 10;   -- minutes` }],
    gotchas: ["The first payment of a pair isn't counted. LAG naturally gives NULL for it."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 9, title: "DDL/DML, Stored Procedures, Triggers, Recursive CTEs and Mixed",
  goal: "Write-statements (DELETE/UPDATE), procedural SQL, hierarchy traversal, pivot/unpivot, combinatorics with self-joins.",
  problems: [
  {
    id: "lc196", num: 196, title: "Delete Duplicate Emails (DELETE)", platform: "LeetCode",
    url: LC("delete-duplicate-emails"), diff: "Easy", dialect: "MySQL",
    tags: ["dml", "self-join"], patterns: ["dml"], viz: [],
    task: "DELETE duplicate emails, keeping the row with the smallest id.",
    idea: "Self-join: delete p1 when another row p2 has the same email and a smaller id.",
    sql: `DELETE p1
FROM Person p1
JOIN Person p2
  ON p1.email = p2.email
 AND p1.id > p2.id;`,
    alt: [
      { label: "Subquery (MySQL needs derived table)", sql: `DELETE FROM Person
WHERE id NOT IN (
  SELECT keep_id FROM (
    SELECT MIN(id) AS keep_id FROM Person GROUP BY email
  ) AS t          -- wrapper avoids 'can't specify target table' error
);` },
      { label: "PostgreSQL", sql: `DELETE FROM person p1
USING person p2
WHERE p1.email = p2.email
  AND p1.id > p2.id;` }
    ],
    gotchas: ["MySQL won't let you read and delete from the same table in a direct subquery; wrap it in a derived table."]
  },
  {
    id: "lc627", num: 627, title: "Swap Salary (UPDATE)", platform: "LeetCode",
    url: LC("swap-salary"), diff: "Easy", dialect: "MySQL",
    tags: ["dml", "case"], patterns: ["dml"], viz: [],
    task: "Swap all 'f' and 'm' values in a single UPDATE (no temp table, no SELECT).",
    idea: "UPDATE … SET col = CASE … END flips both values in one pass.",
    sql: `UPDATE Salary
SET sex = CASE sex
            WHEN 'm' THEN 'f'
            ELSE 'm'
          END;`,
    alt: [{ label: "IF()", sql: `UPDATE Salary SET sex = IF(sex = 'm', 'f', 'm');` }],
    gotchas: ["Two separate UPDATEs (m→f then f→m) would turn everything into 'm'."]
  },
  {
    id: "dl-senior-managers", title: "Google: Senior Managers (Joins, then Recursive CTE)", platform: "DataLemur",
    url: DL("senior-managers-reportees"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["self-join", "hierarchy", "recursive"], patterns: ["self-join", "recursive"], viz: ["v-recursive"],
    task: "employees(emp_id, manager_id, manager_name). A senior manager manages ≥1 manager, and none of their direct reports is a senior manager. Output manager_name, direct_reportees (number of managers reporting to them), most first.",
    idea: "Build the sets step by step: managers (have reports) → managers-of-managers → keep those whose reports are not managers-of-managers.",
    sql: `WITH managers AS (            -- anyone who has a direct report
  SELECT DISTINCT manager_id AS id
  FROM employees
  WHERE manager_id IS NOT NULL
),
mgr_of_mgrs AS (              -- anyone who manages a manager
  SELECT DISTINCT e.manager_id AS id
  FROM employees e
  JOIN managers m ON e.emp_id = m.id
  WHERE e.manager_id IS NOT NULL
)
SELECT e.manager_name,
       COUNT(DISTINCT e.emp_id) AS direct_reportees
FROM employees e
JOIN managers    m  ON e.emp_id     = m.id    -- the report is a manager
JOIN mgr_of_mgrs mm ON e.manager_id = mm.id
WHERE NOT EXISTS (                             -- none of their reports is itself a mgr-of-mgrs
  SELECT 1
  FROM employees r
  JOIN mgr_of_mgrs x ON r.emp_id = x.id
  WHERE r.manager_id = e.manager_id
)
GROUP BY e.manager_id, e.manager_name
ORDER BY direct_reportees DESC;`,
    alt: [{ label: "Recursive CTE: level of every employee", sql: `-- Practice version: walk the org chart top-down and label depth.
WITH RECURSIVE org AS (
  -- anchor: people whose manager is not an employee row (top of the tree)
  SELECT DISTINCT e.manager_id AS emp_id, NULL::int AS manager_id, 1 AS lvl
  FROM employees e
  WHERE e.manager_id NOT IN (SELECT emp_id FROM employees)
  UNION
  -- recursive step: direct reports of the previous level
  SELECT e.emp_id, e.manager_id, o.lvl + 1
  FROM employees e
  JOIN org o ON e.manager_id = o.emp_id
)
SELECT lvl, COUNT(*) AS people
FROM org
GROUP BY lvl
ORDER BY lvl;` }],
    gotchas: ["An employee can report to two managers, so use COUNT(DISTINCT emp_id).", "Link was renamed to /senior-managers-reportees.", "Recursive CTE = anchor UNION [ALL] recursive part referencing itself. Add a depth limit if cycles are possible."]
  },
  {
    id: "custom-proc", title: "Stored Procedure Exercise (Custom)", platform: "Custom",
    url: "https://www.db-fiddle.com/", diff: "Medium", dialect: "MySQL 8",
    tags: ["procedure", "ddl"], patterns: ["procs"], viz: [],
    task: "In db-fiddle (MySQL 8): create employees, then a procedure give_raise(dept, pct) that raises salaries in a department, returns how many rows changed via an OUT param, and rejects bad input.",
    idea: "Procedures = parameterised, reusable scripts. Know IN/OUT params, DECLARE, IF, SIGNAL, ROW_COUNT(), and how to CALL them.",
    sql: `-- Schema SQL (left panel in db-fiddle)
CREATE TABLE employees (
  id      INT PRIMARY KEY,
  name    VARCHAR(50),
  dept    VARCHAR(20),
  salary  DECIMAL(10,2)
);
INSERT INTO employees VALUES
 (1,'Asha','Eng',100000),(2,'Ben','Eng',90000),
 (3,'Cara','Sales',60000),(4,'Dev','Sales',65000);

CREATE PROCEDURE give_raise(
  IN  p_dept VARCHAR(20),
  IN  p_pct  DECIMAL(5,2),
  OUT p_rows INT
)
BEGIN
  IF p_pct <= 0 OR p_pct > 50 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pct must be in (0, 50]';
  END IF;

  UPDATE employees
  SET salary = ROUND(salary * (1 + p_pct / 100), 2)
  WHERE dept = p_dept;

  SET p_rows = ROW_COUNT();
END;

-- Query SQL (right panel)
CALL give_raise('Eng', 10, @n);
SELECT @n AS rows_updated;
SELECT * FROM employees ORDER BY id;
-- CALL give_raise('Eng', 80, @n);   -- should fail: pct out of range`,
    alt: [{ label: "PostgreSQL version", sql: `CREATE TABLE employees (id INT PRIMARY KEY, name TEXT, dept TEXT, salary NUMERIC(10,2));
INSERT INTO employees VALUES (1,'Asha','Eng',100000),(2,'Ben','Eng',90000),(3,'Cara','Sales',60000);

CREATE OR REPLACE FUNCTION give_raise(p_dept TEXT, p_pct NUMERIC)
RETURNS INT
LANGUAGE plpgsql AS $$
DECLARE
  v_rows INT;
BEGIN
  IF p_pct <= 0 OR p_pct > 50 THEN
    RAISE EXCEPTION 'pct must be in (0, 50], got %', p_pct;
  END IF;

  UPDATE employees
  SET salary = ROUND(salary * (1 + p_pct / 100), 2)
  WHERE dept = p_dept;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

SELECT give_raise('Eng', 10);
SELECT * FROM employees ORDER BY id;
-- SELECT give_raise('Eng', 80);   -- should fail: pct out of range` }],
    gotchas: ["If your tool splits statements on `;` (mysql CLI, Workbench) and errors inside the body, wrap it: `DELIMITER $$` … `END $$` `DELIMITER ;`.", "Function vs procedure: a function RETURNS a value and is used in SELECT; a procedure is CALLed and can have OUT params and transactions."]
  },
  {
    id: "custom-trigger", title: "Trigger Exercise (Custom)", platform: "Custom",
    url: "https://www.db-fiddle.com/", diff: "Medium", dialect: "MySQL 8",
    tags: ["trigger", "ddl"], patterns: ["triggers"], viz: [],
    task: "Create an audit table and (1) an AFTER UPDATE trigger that logs salary changes, (2) a BEFORE INSERT trigger that blocks negative salaries.",
    idea: "Triggers fire automatically per row. OLD = row before, NEW = row after. BEFORE triggers can validate/modify NEW; AFTER triggers react (audit logs).",
    sql: `-- Schema SQL
CREATE TABLE employees (
  id INT PRIMARY KEY, name VARCHAR(50), salary DECIMAL(10,2)
);
CREATE TABLE salary_audit (
  audit_id   INT AUTO_INCREMENT PRIMARY KEY,
  emp_id     INT,
  old_salary DECIMAL(10,2),
  new_salary DECIMAL(10,2),
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trg_salary_audit
AFTER UPDATE ON employees
FOR EACH ROW
BEGIN
  IF NOT (OLD.salary <=> NEW.salary) THEN        -- only log real changes
    INSERT INTO salary_audit (emp_id, old_salary, new_salary)
    VALUES (OLD.id, OLD.salary, NEW.salary);
  END IF;
END;

CREATE TRIGGER trg_salary_check
BEFORE INSERT ON employees
FOR EACH ROW
BEGIN
  IF NEW.salary < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'salary cannot be negative';
  END IF;
END;

INSERT INTO employees VALUES (1,'Asha',100000),(2,'Ben',90000);

-- Query SQL
UPDATE employees SET salary = salary * 1.1 WHERE id = 1;
SELECT * FROM salary_audit;
-- INSERT INTO employees VALUES (3,'Bad',-5);   -- should fail`,
    alt: [{ label: "PostgreSQL version", sql: `CREATE TABLE employees (id INT PRIMARY KEY, name TEXT, salary NUMERIC(10,2));
CREATE TABLE salary_audit (
  audit_id SERIAL PRIMARY KEY, emp_id INT,
  old_salary NUMERIC(10,2), new_salary NUMERIC(10,2),
  changed_at TIMESTAMP DEFAULT now()
);

-- 1) trigger FUNCTION
CREATE OR REPLACE FUNCTION log_salary_change()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.salary IS DISTINCT FROM OLD.salary THEN
    INSERT INTO salary_audit (emp_id, old_salary, new_salary)
    VALUES (OLD.id, OLD.salary, NEW.salary);
  END IF;
  RETURN NEW;
END;
$$;

-- 2) TRIGGER that calls it
CREATE TRIGGER trg_salary_audit
AFTER UPDATE ON employees
FOR EACH ROW EXECUTE FUNCTION log_salary_change();

INSERT INTO employees VALUES (1,'Asha',100000);
UPDATE employees SET salary = salary * 1.1 WHERE id = 1;
SELECT * FROM salary_audit;` }],
    gotchas: ["PostgreSQL needs two objects: a trigger function (RETURNS TRIGGER) + CREATE TRIGGER.", "MySQL trigger bodies with BEGIN … END may need `DELIMITER $$` in the CLI/Workbench, same as procedures.", "In MySQL, use BEFORE to change NEW values (SET NEW.col = …); AFTER triggers can't modify the row.", "Triggers are invisible side effects. Use them sparingly (audit, integrity)."]
  },
  {
    id: "lc1179", num: 1179, title: "Reformat Department Table (Pivot)", platform: "LeetCode",
    url: LC("reformat-department-table"), diff: "Easy", dialect: "MySQL",
    tags: ["pivot", "cond-agg"], patterns: ["pivot"], viz: ["v-pivot"],
    task: "Rows (id, revenue, month) → one row per id with Jan_Revenue … Dec_Revenue columns.",
    idea: "Pivot = GROUP BY the row key + one conditional aggregate per new column.",
    sql: `SELECT id,
  SUM(CASE WHEN month = 'Jan' THEN revenue END) AS Jan_Revenue,
  SUM(CASE WHEN month = 'Feb' THEN revenue END) AS Feb_Revenue,
  SUM(CASE WHEN month = 'Mar' THEN revenue END) AS Mar_Revenue,
  SUM(CASE WHEN month = 'Apr' THEN revenue END) AS Apr_Revenue,
  SUM(CASE WHEN month = 'May' THEN revenue END) AS May_Revenue,
  SUM(CASE WHEN month = 'Jun' THEN revenue END) AS Jun_Revenue,
  SUM(CASE WHEN month = 'Jul' THEN revenue END) AS Jul_Revenue,
  SUM(CASE WHEN month = 'Aug' THEN revenue END) AS Aug_Revenue,
  SUM(CASE WHEN month = 'Sep' THEN revenue END) AS Sep_Revenue,
  SUM(CASE WHEN month = 'Oct' THEN revenue END) AS Oct_Revenue,
  SUM(CASE WHEN month = 'Nov' THEN revenue END) AS Nov_Revenue,
  SUM(CASE WHEN month = 'Dec' THEN revenue END) AS Dec_Revenue
FROM Department
GROUP BY id;`,
    gotchas: ["No ELSE 0: the expected output is NULL for months without revenue."]
  },
  {
    id: "lc1795", num: 1795, title: "Rearrange Products Table (Unpivot)", platform: "LeetCode",
    url: LC("rearrange-products-table"), diff: "Easy", dialect: "MySQL",
    tags: ["unpivot", "union"], patterns: ["pivot", "union"], viz: ["v-pivot"],
    task: "Wide (product_id, store1, store2, store3) → long (product_id, store, price), skipping NULL prices.",
    idea: "Unpivot = one SELECT per column, glued with UNION ALL.",
    sql: `SELECT product_id, 'store1' AS store, store1 AS price FROM Products WHERE store1 IS NOT NULL
UNION ALL
SELECT product_id, 'store2', store2 FROM Products WHERE store2 IS NOT NULL
UNION ALL
SELECT product_id, 'store3', store3 FROM Products WHERE store3 IS NOT NULL;`,
    alt: [{ label: "PostgreSQL (LATERAL VALUES)", sql: `SELECT p.product_id, v.store, v.price
FROM products p
CROSS JOIN LATERAL (VALUES ('store1', p.store1),
                           ('store2', p.store2),
                           ('store3', p.store3)) AS v(store, price)
WHERE v.price IS NOT NULL;` }],
    gotchas: []
  },
  {
    id: "dl-pizzas", title: "McKinsey: 3-Topping Pizzas", platform: "DataLemur",
    url: DL("pizzas-topping-cost"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["self-join", "combinations"], patterns: ["self-join"], viz: [],
    task: "pizza_toppings(topping_name, ingredient_cost). All 3-topping combos (no repeats, alphabetical inside the name), total cost; order by cost DESC, then pizza.",
    idea: "Triple self-join with t1 < t2 < t3 generates each combination exactly once, already alphabetical.",
    sql: `SELECT CONCAT(t1.topping_name, ',', t2.topping_name, ',', t3.topping_name) AS pizza,
       t1.ingredient_cost + t2.ingredient_cost + t3.ingredient_cost AS total_cost
FROM pizza_toppings t1
JOIN pizza_toppings t2 ON t1.topping_name < t2.topping_name
JOIN pizza_toppings t3 ON t2.topping_name < t3.topping_name
ORDER BY total_cost DESC, pizza;`,
    gotchas: ["`<>` would produce permutations (6× duplicates); `<` produces combinations."]
  },
  {
    id: "dl-prime-inventory", title: "Amazon: Maximize Prime Item Inventory", platform: "DataLemur",
    url: DL("prime-warehouse-storage"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["cte", "math", "union"], patterns: ["union"], viz: [],
    task: "inventory(item_id, item_type, item_category, square_footage). Fill 500,000 sq ft with as many whole prime batches as possible, then non-prime batches. Output item_type, item_count (prime first).",
    idea: "One batch = all items of that type. Batches = FLOOR(space / batch_sqft); item_count = batches × items per batch. Non-prime gets the leftover space.",
    sql: `WITH batch AS (
  SELECT item_type,
         SUM(square_footage) AS batch_sqft,
         COUNT(*)            AS batch_items
  FROM inventory
  GROUP BY item_type
),
prime AS (
  SELECT item_type, batch_sqft, batch_items,
         FLOOR(500000 / batch_sqft) AS batches
  FROM batch
  WHERE item_type = 'prime_eligible'
)
SELECT item_type, batches * batch_items AS item_count
FROM prime
UNION ALL
SELECT b.item_type,
       FLOOR((500000 - p.batches * p.batch_sqft) / b.batch_sqft) * b.batch_items
FROM batch b
CROSS JOIN prime p
WHERE b.item_type = 'not_prime';`,
    gotchas: ["Space used by prime = batches × batch_sqft, not 500000.", "UNION ALL preserves the prime-first order here; add ORDER BY item_type DESC to be explicit."]
  },
  {
    id: "dl-server-utilization", title: "Amazon: Server Utilization Time", platform: "DataLemur",
    url: DL("total-utilization-time"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["lag-lead", "date"], patterns: ["lag-lead", "dates"], viz: ["v-laglead"],
    task: "server_utilization(server_id, status_time, session_status 'start'/'stop'). Total uptime of the fleet in FULL days.",
    idea: "Pair each 'start' with the next event (its 'stop') via LEAD, sum durations, convert to whole days.",
    sql: `WITH sessions AS (
  SELECT server_id, session_status,
         status_time AS start_time,
         LEAD(status_time) OVER (PARTITION BY server_id ORDER BY status_time) AS stop_time
  FROM server_utilization
)
SELECT FLOOR(EXTRACT(EPOCH FROM SUM(stop_time - start_time)) / 86400) AS total_uptime_days
FROM sessions
WHERE session_status = 'start'
  AND stop_time IS NOT NULL;`,
    alt: [{ label: "JUSTIFY_HOURS + DATE_PART (official style)", sql: `WITH sessions AS (
  SELECT server_id, session_status,
         status_time AS start_time,
         LEAD(status_time) OVER (PARTITION BY server_id ORDER BY status_time) AS stop_time
  FROM server_utilization
)
SELECT DATE_PART('days', JUSTIFY_HOURS(SUM(stop_time - start_time))) AS total_uptime_days
FROM sessions
WHERE session_status = 'start'
  AND stop_time IS NOT NULL;
-- JUSTIFY_HOURS turns '2 days 30 hours' into '3 days 6 hours' before taking the days part` }],
    gotchas: ["EXTRACT(EPOCH FROM interval) → seconds; / 86400 → days.", "A start with no stop yet has LEAD = NULL. Exclude it."]
  }
  ]
},
/* ------------------------------------------------------------------ */
{
  n: 10, title: "Mixed Questions, Timed (15 Minutes Each)",
  goal: "Interview simulation. Start the 15-minute timer, write the query from scratch, then compare with the solution.",
  timed: true,
  problems: [
  {
    id: "dl-patient-4", title: "UnitedHealth: Patient Support Part 4", platform: "DataLemur",
    url: DL("long-calls-growth"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["lag-lead", "growth", "date"], patterns: ["lag-lead"], viz: ["v-laglead"],
    task: "callers(policy_holder_id, case_id, call_category, call_date, call_duration_secs). Month-over-month growth % of long calls (> 300 s): yr, mth, long_calls_growth_pct (rounded 1).",
    idea: "Count long calls per (year, month), then growth = (curr − LAG) / LAG × 100.",
    sql: `WITH monthly AS (
  SELECT EXTRACT(YEAR  FROM call_date) AS yr,
         EXTRACT(MONTH FROM call_date) AS mth,
         COUNT(case_id) AS long_calls
  FROM callers
  WHERE call_duration_secs > 300
  GROUP BY 1, 2
)
SELECT yr, mth,
       ROUND(100.0 * (long_calls - LAG(long_calls) OVER (ORDER BY yr, mth))
                   / LAG(long_calls) OVER (ORDER BY yr, mth), 1) AS long_calls_growth_pct
FROM monthly
ORDER BY yr, mth;`,
    gotchas: ["Order the window by (yr, mth), never mth alone.", "Link was renamed to /long-calls-growth."]
  },
  {
    id: "dl-patient-3", title: "UnitedHealth: Patient Support Part 3", platform: "DataLemur",
    url: DL("patient-call-history"), diff: "Hard", dialect: "PostgreSQL",
    tags: ["lag-lead", "date"], patterns: ["lag-lead", "dates"], viz: ["v-laglead"],
    task: "callers(…). Number of unique policy holders who made a call within 7 days of their previous call.",
    idea: "LAG(call_date) per holder; keep gaps ≤ 7 days; COUNT(DISTINCT holder).",
    sql: `WITH calls AS (
  SELECT policy_holder_id, call_date,
         LAG(call_date) OVER (PARTITION BY policy_holder_id ORDER BY call_date) AS prev_call
  FROM callers
)
SELECT COUNT(DISTINCT policy_holder_id) AS policy_holder_count
FROM calls
WHERE call_date - prev_call <= INTERVAL '7 days';`,
    gotchas: ["COUNT(DISTINCT …): a holder with several quick re-calls counts once.", "Link was renamed to /patient-call-history."]
  },
  {
    id: "dl-patient-2", title: "UnitedHealth: Patient Support Part 2", platform: "DataLemur",
    url: DL("uncategorized-calls-percentage"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["rate", "null", "cond-agg"], patterns: ["rates", "null"], viz: ["v-null"],
    task: "callers(…). % of calls that are uncategorised (call_category NULL or 'n/a'), rounded to 1.",
    idea: "Conditional count / total count × 100.0, and remember NULL needs IS NULL.",
    sql: `SELECT ROUND(100.0 *
         COUNT(*) FILTER (WHERE call_category IS NULL OR call_category = 'n/a')
         / COUNT(*), 1) AS uncategorised_call_pct
FROM callers;`,
    gotchas: ["`call_category = 'n/a'` alone misses the NULLs.", "Link was renamed to /uncategorized-calls-percentage."]
  },
  {
    id: "dl-faang-stock", title: "Bloomberg: FAANG Stock Min-Max", platform: "DataLemur",
    url: DL("sql-bloomberg-stock-min-max-1"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["row-number", "cond-agg", "date"], patterns: ["top-n", "dates", "cond-agg"], viz: ["v-rank"],
    task: "stock_prices(date, ticker, open, high, low, close). Per ticker: month ('Mon-YYYY') and value of highest open and lowest open.",
    idea: "Two ROW_NUMBERs (open DESC and open ASC), then collapse each ticker to one row with conditional aggregation.",
    sql: `WITH ranked AS (
  SELECT ticker, open,
         TO_CHAR(date, 'Mon-YYYY') AS mth,
         ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY open DESC) AS hi,
         ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY open ASC)  AS lo
  FROM stock_prices
)
SELECT ticker,
       MAX(mth)  FILTER (WHERE hi = 1) AS highest_mth,
       MAX(open) FILTER (WHERE hi = 1) AS highest_open,
       MAX(mth)  FILTER (WHERE lo = 1) AS lowest_mth,
       MAX(open) FILTER (WHERE lo = 1) AS lowest_open
FROM ranked
GROUP BY ticker
ORDER BY ticker;`,
    alt: [{ label: "Two CTEs + JOIN", sql: `WITH hi AS (
  SELECT DISTINCT ON (ticker) ticker, TO_CHAR(date,'Mon-YYYY') AS highest_mth, open AS highest_open
  FROM stock_prices ORDER BY ticker, open DESC
), lo AS (
  SELECT DISTINCT ON (ticker) ticker, TO_CHAR(date,'Mon-YYYY') AS lowest_mth, open AS lowest_open
  FROM stock_prices ORDER BY ticker, open ASC
)
SELECT hi.ticker, highest_mth, highest_open, lowest_mth, lowest_open
FROM hi JOIN lo USING (ticker)
ORDER BY hi.ticker;` }],
    gotchas: ["DISTINCT ON (col) … ORDER BY col, x is PostgreSQL's quick 'first row per group'."]
  },
  {
    id: "dl-best-selling", title: "Amazon: Best-Selling Product", platform: "DataLemur",
    url: DL("best-selling-products"), diff: "Medium", dialect: "PostgreSQL",
    tags: ["top-n", "row-number", "tie-break"], patterns: ["top-n"], viz: ["v-rank"],
    task: "products(product_id, product_name, category_name), product_sales(product_id, sales_quantity, rating). Best-selling product per category (ties → higher rating), ordered by category.",
    idea: "ROW_NUMBER partitioned by category, ordered by quantity DESC then rating DESC (the tie-breaker), keep 1.",
    sql: `WITH ranked AS (
  SELECT p.category_name, p.product_name,
         ROW_NUMBER() OVER (
           PARTITION BY p.category_name
           ORDER BY s.sales_quantity DESC, s.rating DESC
         ) AS rn
  FROM products p
  JOIN product_sales s ON p.product_id = s.product_id
)
SELECT category_name, product_name
FROM ranked
WHERE rn = 1
ORDER BY category_name;`,
    gotchas: ["Tie-breakers go inside the window's ORDER BY.", "Your link 404s; the problem now lives at /best-selling-products."]
  },
  {
    id: "lc1158", num: 1158, title: "Market Analysis I", platform: "LeetCode",
    url: LC("market-analysis-i"), diff: "Medium", dialect: "MySQL",
    tags: ["left-join", "date"], patterns: ["joins"], viz: ["v-joins"],
    task: "For every user: buyer_id, join_date, number of orders they made as buyer in 2019 (0 included).",
    idea: "LEFT JOIN with the 2019 filter in ON, so users with no 2019 orders still appear with 0.",
    sql: `SELECT u.user_id AS buyer_id,
       u.join_date,
       COUNT(o.order_id) AS orders_in_2019
FROM Users u
LEFT JOIN Orders o
  ON u.user_id = o.buyer_id
 AND YEAR(o.order_date) = 2019
GROUP BY u.user_id, u.join_date;`,
    gotchas: ["Filter in WHERE = users without 2019 orders vanish. Classic ON vs WHERE question."]
  },
  {
    id: "lc1084", num: 1084, title: "Sales Analysis III", platform: "LeetCode",
    url: LC("sales-analysis-iii"), diff: "Easy", dialect: "MySQL",
    tags: ["having", "date"], patterns: ["division"], viz: [],
    task: "Products sold ONLY in Q1 2019 (2019-01-01 to 2019-03-31).",
    idea: "'Only within a range' → every sale date in range ⇔ MIN >= start AND MAX <= end.",
    sql: `SELECT p.product_id, p.product_name
FROM Product p
JOIN Sales s ON p.product_id = s.product_id
GROUP BY p.product_id, p.product_name
HAVING MIN(s.sale_date) >= '2019-01-01'
   AND MAX(s.sale_date) <= '2019-03-31';`,
    gotchas: ["WHERE sale_date BETWEEN … finds products sold in Q1, but not ONLY in Q1."]
  },
  {
    id: "lc1965", num: 1965, title: "Employees With Missing Information", platform: "LeetCode",
    url: LC("employees-with-missing-information"), diff: "Easy", dialect: "MySQL",
    tags: ["full-outer-join", "union", "anti-join"], patterns: ["anti-join", "union"], viz: ["v-joins"],
    task: "ids that are missing a name (not in Employees) or a salary (not in Salaries), sorted.",
    idea: "Symmetric difference of two id sets. MySQL has no FULL OUTER JOIN, so UNION two anti-joins.",
    sql: `SELECT employee_id FROM Employees
WHERE employee_id NOT IN (SELECT employee_id FROM Salaries)
UNION
SELECT employee_id FROM Salaries
WHERE employee_id NOT IN (SELECT employee_id FROM Employees)
ORDER BY employee_id;`,
    alt: [{ label: "PostgreSQL FULL OUTER JOIN", sql: `SELECT COALESCE(e.employee_id, s.employee_id) AS employee_id
FROM employees e
FULL OUTER JOIN salaries s ON e.employee_id = s.employee_id
WHERE e.name IS NULL OR s.salary IS NULL
ORDER BY 1;` }],
    gotchas: []
  },
  {
    id: "lc1327", num: 1327, title: "List the Products Ordered in a Period", platform: "LeetCode",
    url: LC("list-the-products-ordered-in-a-period"), diff: "Easy", dialect: "MySQL",
    tags: ["having", "date"], patterns: ["dates"], viz: [],
    task: "Products with at least 100 units ordered in February 2020 and their unit total.",
    idea: "Filter dates in WHERE (rows), filter the total in HAVING (groups).",
    sql: `SELECT p.product_name, SUM(o.unit) AS unit
FROM Products p
JOIN Orders o ON p.product_id = o.product_id
WHERE o.order_date >= '2020-02-01'
  AND o.order_date <  '2020-03-01'
GROUP BY p.product_id, p.product_name
HAVING SUM(o.unit) >= 100;`,
    gotchas: ["Half-open range avoids figuring out how many days February has."]
  },
  {
    id: "lc610", num: 610, title: "Triangle Judgement", platform: "LeetCode",
    url: LC("triangle-judgement"), diff: "Easy", dialect: "MySQL",
    tags: ["case"], patterns: ["skeleton"], viz: [],
    task: "For each (x, y, z), 'Yes' if the three segments can form a triangle, else 'No'.",
    idea: "Triangle inequality: every pair of sides sums to more than the third.",
    sql: `SELECT x, y, z,
       CASE WHEN x + y > z AND x + z > y AND y + z > x
            THEN 'Yes' ELSE 'No' END AS triangle
FROM Triangle;`,
    gotchas: []
  }
  ]
}
];
