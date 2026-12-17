/* Runs the coach's query checks off the main thread, on its own in-browser
   PostgreSQL. The page kills and restarts this worker if a check runs too
   long (e.g. a recursive CTE with no stop condition). */
importScripts("../lab.js", "../steps.js", "../coach-check.js");
self.onmessage = async (e) => {
  const { id, args } = e.data || {};
  try {
    const C = self.SQLM_CHECK;
    let r;
    if (args && args.op === "warm") r = await self.SQLM_LAB.withData(null, async () => ({ ready: true }));
    else if (args && args.op === "expected") r = await C.expected(args);
    else if (args && args.op === "bugs") r = await C.bugPuzzles(args);
    else if (args && args.op === "fix") r = await C.oneFix(args);
    else {
      r = await C.check(args);
      r.facts = C.factsText(r);
      r.perfFacts = C.perfText(r);
    }
    self.postMessage({ id, ok: true, r });
  } catch (err) {
    self.postMessage({ id, ok: false, err: String((err && err.message) || err) });
  }
};
