/* Runs the coach's query checks off the main thread, on its own in-browser
   PostgreSQL. The page kills and restarts this worker if a check runs too
   long (e.g. a recursive CTE with no stop condition). */
importScripts("../lab.js", "../coach-check.js");
self.onmessage = async (e) => {
  const { id, args } = e.data || {};
  try {
    const r = await self.SQLM_CHECK.check(args);
    r.facts = self.SQLM_CHECK.factsText(r);
    self.postMessage({ id, ok: true, r });
  } catch (err) {
    self.postMessage({ id, ok: false, err: String((err && err.message) || err) });
  }
};
