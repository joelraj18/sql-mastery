/* =========================================================================
   Coach: a chat room per problem to practise thinking out loud.
   - Coach / Interviewer / Talk-track modes
   - local LLM (coach-ai.js) when available, a rule-based offline coach
     otherwise; both are grounded in real query checks (coach-check.js)
   - voice input with local Whisper; replies can be read aloud
   - rooms persist in IndexedDB until the browser's site data is cleared
   ========================================================================= */
(function () {
  "use strict";
  const AI = () => window.SQLM_AI;
  const APP = () => window.SQLM_APP || {};
  const DATA = window.COACH_DATA || {}, TALK = window.COACH_TALK || {}, RUBRIC = window.COACH_RUBRIC || [], GLOSS = window.COACH_GLOSSARY || [];
  const CK = () => window.SQLM_CHECK || null; // pure helpers (skeleton, techniques), loaded on the page too
  const SOL = window.SOLUTIONS || {}, SEEDS = window.SEEDS || {};
  const PATS = Object.fromEntries((window.PATTERNS || []).map((p) => [p.id, p]));
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hl = (s) => (window.SQLM_highlight ? window.SQLM_highlight(s) : esc(s));
  const $ = (s, el = document) => el.querySelector(s);
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* full or private */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  const ENGINE = () => window.SQLM_COACH_ENGINE || null; // test hook

  /* learner level: changes the tone, the depth and the quick actions */
  const LEVELS = [["beginner", "Beginner"], ["intermediate", "Intermediate"], ["expert", "Expert"]];
  let level = LS.get("sqlm.coach.level", "");
  const lvl = () => (LEVELS.some((x) => x[0] === level) ? level : "intermediate");

  /* =====================================================================
     STORAGE: IndexedDB rooms (+ a small count index for the row badges)
     ===================================================================== */
  const DBN = "sqlm-coach", STORE = "rooms";
  let dbP = null;
  function idb() {
    if (dbP) return dbP;
    dbP = new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error("no indexedDB"));
      const r = indexedDB.open(DBN, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: "id" }); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error("blocked"));
    });
    dbP.catch(() => { dbP = null; });
    return dbP;
  }
  const tx = (mode, fn) => idb().then((db) => new Promise((res, rej) => {
    const t = db.transaction(STORE, mode), s = t.objectStore(STORE);
    const r = fn(s);
    t.oncomplete = () => res(r && "result" in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
  }));
  const newRoom = (id) => ({ id, msgs: [], mode: "coach", hint: 0, iv: 0, updated: Date.now() });
  async function loadRoom(id) {
    try { const r = await tx("readonly", (s) => s.get(id)); if (r) return r; }
    catch (e) { const raw = LS.get("sqlm.coach.room." + id, null); if (raw) try { return JSON.parse(raw); } catch (x) { /* corrupt */ } }
    return newRoom(id);
  }
  async function saveRoom(room) {
    room.updated = Date.now();
    const plain = JSON.parse(JSON.stringify(room));
    try { await tx("readwrite", (s) => s.put(plain)); }
    catch (e) { LS.set("sqlm.coach.room." + room.id, JSON.stringify(plain)); }
    setCount(room.id, room.msgs.filter((m) => m.r === "user").length);
  }
  async function deleteRoom(id) {
    try { await tx("readwrite", (s) => s.delete(id)); } catch (e) { /* ignore */ }
    LS.del("sqlm.coach.room." + id);
    setCount(id, 0);
  }
  async function allRooms() { try { return (await tx("readonly", (s) => s.getAll())) || []; } catch (e) { return []; } }
  // synchronous badge counts so the problem list can render them instantly
  const counts = (() => { try { return JSON.parse(LS.get("sqlm.coach.counts", "{}")) || {}; } catch (e) { return {}; } })();
  function setCount(id, n) {
    if (n) counts[id] = n; else delete counts[id];
    LS.set("sqlm.coach.counts", JSON.stringify(counts));
    document.querySelectorAll(`[data-coach="${CSS.escape(id)}"]`).forEach((b) => {
      b.classList.toggle("has", !!n);
      const c = b.querySelector(".cc"); if (c) c.textContent = n ? String(n) : "";
    });
  }

  /* =====================================================================
     PROBLEM CONTEXT
     ===================================================================== */
  function practiceLocked(p) { const a = APP(); return a.isLocked ? a.isLocked(p) : false; }
  function dialectOf(p) { const a = APP(); return a.dialectFor ? a.dialectFor(p) : "postgres"; }
  function refSQL(p, d) { const s = SOL[p.id] && SOL[p.id][d || "postgres"]; return s && s[0] ? s[0].sql : p.sql; }
  function refsPG(p) { return ((SOL[p.id] && SOL[p.id].postgres) || []).map((x) => x.sql); }
  function schemaText(p, rows) {
    const seed = SEEDS[p.id];
    if (!seed) return "(the exercise creates its own tables)";
    return seed.tables.map((t) => {
      const head = `${t.name}(${t.cols.map((c) => `${c[0]} ${c[1]}`).join(", ")})`;
      const sample = t.rows.slice(0, rows || 3).map((r) => "  (" + r.map((v) => (v === null ? "NULL" : String(v))).join(", ") + ")").join("\n");
      return head + (sample ? "\n" + sample : "");
    }).join("\n");
  }
  const patTitles = (p) => (p.patterns || []).map((id) => PATS[id] && PATS[id].title).filter(Boolean);

  /* =====================================================================
     PROMPTS (local LLM)
     ===================================================================== */
  const MODE_RULES = {
    coach: "MODE = COACH. Critique the learner's THINKING: say what is right, then the flaws or missing cases, most important first. Prefer guiding questions over answers. End with one concrete next step or question.",
    interviewer: "MODE = INTERVIEWER. You are a friendly but rigorous interviewer at a top tech company. Stay in character. Ask ONE question at a time and wait. Start by stating the problem briefly and inviting clarifying questions. Answer clarifying questions using the TABLES and INTERVIEW NOTES. Push back on vague answers, probe edge cases, then ask a follow-up. When the learner says they are done or asks for feedback, score each rubric item 1-5 with one line of evidence each, then the top 2 things to improve.",
    talk: "MODE = TALK TRACK. Teach HOW TO SAY IT out loud while solving. Give short first-person lines the learner can actually say, following: restate → clarify → plan (name the pattern and the grain) → build step by step → test edge cases → wrap up (complexity, indexes). When the learner gives an explanation, rewrite it into a clearer spoken version and list what was missing.",
  };
  const LEVEL_RULES = {
    beginner: "LEARNER LEVEL = BEGINNER (new to SQL). Use plain everyday words. The first time you use a SQL term (JOIN, GROUP BY, NULL, CTE, window function…) explain it in a short clause. Use tiny concrete examples with the sample rows. One idea at a time, in small steps; end by asking them to try ONE small thing (e.g. run SELECT * FROM a table and look). Be warm and encouraging, but honest about mistakes. Up to 220 words.",
    intermediate: "LEARNER LEVEL = INTERMEDIATE (knows the basics, preparing for interviews). Be direct, explain the why behind each point, and connect it to the pattern. Under 170 words.",
    expert: "LEARNER LEVEL = EXPERT (interview-ready, wants to be pushed). Be terse; skip basics. Hold senior standards: every edge case, exact output, naming trade-offs between approaches (window vs self-join vs correlated subquery vs aggregation), time complexity, indexes, behaviour at scale (100M rows), and dialect differences. Challenge vague or hand-wavy claims and ask for precision. Under 130 words.",
  };
  function systemPrompt(p, room) {
    const D = DATA[p.id] || {}, locked = practiceLocked(p);
    const L = [];
    L.push(`You are an expert SQL interview coach inside a study app. The learner is practising "${p.title}" (${p.platform}, ${p.diff}). They may be speaking (voice transcript), so ignore filler words and small transcription errors.`);
    L.push(`TASK: ${p.task}`);
    L.push(`TABLES (with a few sample rows):\n${schemaText(p, 3)}`);
    if (patTitles(p).length) L.push(`PATTERN(S): ${patTitles(p).join("; ")}`);
    L.push(`KEY IDEA (do not state it outright unless the learner asks for a hint): ${p.idea}`);
    if (p.gotchas && p.gotchas.length) L.push(`TRAPS: ${p.gotchas.join(" ")}`);
    L.push(`INTERVIEW NOTES. Clarifying questions: ${(D.c || []).join(" | ")}. Edge cases: ${(D.e || []).join(" | ")}. Common flaws: ${(D.f || []).join(" | ")}. Follow-ups: ${(D.u || []).join(" | ")}.`);
    if (!locked) L.push(`REFERENCE SOLUTION (SECRET: never show it, quote it or write equivalent full SQL unless the learner explicitly asks to see the solution; use it only to judge their approach):\n${refSQL(p, "postgres")}`);
    else L.push("The learner is in Practice mode: you do not have the reference solution. Never write the full solution; give hints only.");
    L.push(`RUBRIC: ${RUBRIC.map((r) => r[0]).join(", ")}.`);
    L.push(MODE_RULES[room.mode] || MODE_RULES.coach);
    L.push(LEVEL_RULES[lvl()]);
    const hist = historyLine();
    if (hist) L.push(hist);
    const sess = sessionLine(p, room);
    if (sess) L.push(sess);
    if (room.challenge) L.push(`ACTIVE CHALLENGE: the learner is re-solving this WITHOUT ${room.challenge.name}. Hold them to it.`);
    L.push("RULES: Keep to the length above unless asked for more, use short bullets. Use only the table and column names listed. Claims about whether the learner's SQL is correct must come ONLY from a FACTS block (an automatic run of their query); if there are no FACTS, say you haven't run it and suggest pressing 'Check my query'. If FACTS say it is correct, say so plainly. Never invent results. Format SQL in ```sql blocks.");
    return L.join("\n\n");
  }
  // a compact state of this room, so the model keeps its bearings when older turns are trimmed
  function sessionLine(p, room) {
    const checks = room.msgs.filter((m) => m.r === "check" && m.check), L = [];
    if (checks.length) {
      const c = checks[checks.length - 1].check, st = stats(room);
      const bad = (c.variants || []).filter((v) => !v.ok);
      L.push(`${checks.length} query check${checks.length > 1 ? "s" : ""}${st.firstOk ? `, first correct on #${st.firstOk}` : ", not solved yet"}; the latest is ${c.error ? "an ERROR" : c.ok ? "CORRECT" : c.base && c.base.ok ? `right on the sample but wrong on edge cases (${bad.slice(0, 2).map((v) => v.label).join("; ")})` : "WRONG on the sample data"}`);
    } else L.push("no query checked yet");
    if (room.hint) L.push(`hints given: ${Math.min(room.hint, 4)} of 4`);
    if (room.msgs.some((m) => m.intent === "solution")) L.push("they have seen the solution");
    if (room.mode === "interviewer" && room.ivStart && !room.ivEnd) L.push(`interview running for ${Math.round((Date.now() - room.ivStart) / 60000)} min (target ${TARGET_MIN[p.diff] || 12})`);
    if (room.bug) L.push("a spot-the-bug puzzle is open");
    const v = room.msgs.filter((m) => m.r === "user" && m.voice).length;
    if (v) L.push(`${v} spoken answer${v > 1 ? "s" : ""}`);
    return `SESSION SO FAR: ${L.join("; ")}.`;
  }
  const INTENT_NOTE = {
    hint1: "The learner asked for a SMALL hint: name the kind of problem/pattern and ask one guiding question. No SQL.",
    hint2: "The learner asked for a BIGGER hint: explain the key idea in one or two sentences. No full SQL.",
    hint3: "The learner asked for the STRUCTURE: outline the query as numbered steps (CTE names, clauses), no full SQL.",
    hint4: "The learner asked for a fill-in-the-blanks skeleton. Show the SKELETON given below in a ```sql block exactly as given (blanks are ___), and explain in one line what goes in each blank, without filling them in.",
    explain: "Explain the PROBLEM itself in plain words (not the solution): what each table holds, what one output row means, and why the rows in EXPECTED OUTPUT qualify (walk through one row by hand). Do not give SQL. End with the first small step to try.",
    term: "Answer the learner's question about SQL terms using the DEFINITIONS given, with a tiny example on THIS problem's tables. Don't reveal the solution.",
    perf: "Give a performance review of the learner's query using the FACTS (performance notes, index ideas, EXPLAIN plan): what would be slow at 100M rows and why, the index you'd add, the time complexity of the approach, and one alternative. Then what to SAY about performance in an interview.",
    alt: "The learner solved it (or is trying to) and wants to be stretched. Present the CHALLENGE given below and, without SQL, one sentence on how the other approach works. Ask which approach they'd pick in production and why.",
    follow: "Ask one harder follow-up question for this problem (changed requirement, scale, or a tricky edge case). Ask only the question; wait for their answer.",
    tradeoffs: "List the trade-offs worth saying out loud for this problem: alternative approaches, readability vs performance, indexes, and how each handles ties/NULLs. Give them as short first-person lines.",
    edges: "List the edge cases worth testing for this problem as bullets, and for each say what the correct output should do.",
    approach: "Review the learner's approach.",
    "iv-start": "Begin the mock interview now: briefly present the problem as an interviewer would, then ask if they have clarifying questions.",
    "iv-score": "The learner is done. Give the rubric scores now (1-5 each, one line of evidence each) and the top 2 improvements.",
    "iv-follow": "Ask one realistic follow-up question an interviewer would ask next for this problem.",
    script: "Write a 6-step spoken script (first person) for solving this problem in an interview, without revealing full SQL.",
    rewrite: "Rewrite the learner's latest explanation as a clear, confident spoken version, then list what was missing.",
    opening: "Give 3 strong opening lines for the first 30 seconds of this problem.",
    stuck: "Give phrases to say when stuck on this problem that keep the interviewer engaged, plus the next concrete thing to try.",
    score: "Score the learner's explanation so far against the rubric (1-5 each, one line of evidence each).",
  };
  const est = (s) => Math.ceil(String(s).length / 3.3);
  // fit the conversation into the model's 4k window: newest turns first
  function buildMessages(p, room, intent, extra) {
    let sys = systemPrompt(p, room);
    if (intent && INTENT_NOTE[intent]) sys += `\n\nCURRENT REQUEST: ${INTENT_NOTE[intent]}`;
    if (extra) sys += "\n\n" + extra;
    const budget = 3300 - est(sys) - 700; // leave room for the reply
    const turns = [];
    let used = 0, dropped = false;
    const msgs = room.msgs.filter((m) => !m.ui && (m.r === "user" || m.r === "assistant" || m.r === "check"));
    let lastFactsKept = false;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      let role = m.r === "assistant" ? "assistant" : "user", content = m.t;
      if (m.r === "check") {
        if (lastFactsKept) continue;
        lastFactsKept = true;
        const perf = (intent === "perf" || lvl() === "expert") && m.perfFacts ? "\n" + m.perfFacts : "";
        const fx = m.fix && m.fix.rep ? `\nONE-CHANGE FIX (verified: this single edit makes the query pass the sample and every edge case. Guide the learner toward it with a question about ${m.fix.area}; do NOT state the edit unless they ask for it): line ${m.fix.line}, ${m.fix.token ? `change \`${m.fix.token.trim()}\` to` : "insert"} \`${m.fix.rep.trim()}\`. Why: ${m.fix.what.replace(/`/g, "")}.` : "";
        content = `FACTS (automatic run of the learner's query on PostgreSQL):\n${m.facts}${fx}${perf}\nThe query was:\n${m.sql}`;
      }
      const c = est(content);
      if (used + c > budget) { dropped = true; if (m.r !== "check") break; else continue; }
      used += c; turns.unshift({ role, content });
    }
    // merge consecutive same-role turns; must start with a user turn
    const out = [];
    turns.forEach((t) => { const last = out[out.length - 1]; if (last && last.role === t.role) last.content += "\n\n" + t.content; else out.push({ ...t }); });
    while (out.length && out[0].role !== "user") out.shift();
    if (dropped) sys += "\n\n(Earlier parts of this conversation were trimmed.)";
    if (!out.length || out[out.length - 1].role !== "user") out.push({ role: "user", content: intent === "iv-start" ? "Let's start the interview." : "Continue." });
    return [{ role: "system", content: sys }, ...out];
  }

  /* =====================================================================
     OFFLINE COACH (no model): rule-based, grounded in data + checks
     ===================================================================== */
  const CONCEPTS = [
    { k: "left", sql: /\bLEFT\s+(OUTER\s+)?JOIN\b/i, say: /left (outer )?join|keep (all|every|them)|even (if|when|without)|including (those|the ones)|outer join/i, q: "Which rows must survive even when there's no match on the other side?" },
    { k: "anti", sql: /\bNOT\s+EXISTS\b|\bNOT\s+IN\b|IS\s+NULL\b[\s\S]*LEFT|LEFT[\s\S]*IS\s+NULL\b/i, say: /not exists|anti.?join|not in|never|without (any|a )|is null/i, q: "How will you find the rows that have NO match?" },
    { k: "self", sql: null, say: /self.?join|join(ing)? (the table )?(to|with) itself|two copies|alias(es)? (of|for) the same/i, q: "Do you need to compare rows of the same table with each other (two copies of the table)?" },
    { k: "group", sql: /\bGROUP\s+BY\b/i, say: /group|per |each |for every|aggregat/i, q: "What is the grain of the output: one row per what?" },
    { k: "having", sql: /\bHAVING\b/i, say: /having|filter (the )?groups|after (counting|grouping|aggregat)/i, q: "Is your filter on individual rows, or on groups after counting?" },
    { k: "distinct", sql: /\bDISTINCT\b/i, say: /distinct|unique|dedup|duplicate/i, q: "Can the same thing appear more than once? What happens to duplicates?" },
    { k: "rank", sql: /\b(ROW_NUMBER|DENSE_RANK|RANK)\s*\(/i, say: /rank|row.?number|dense|top \w+|nth|first|highest|second/i, q: "How will you pick the top / Nth row per group, and what happens with ties?" },
    { k: "lag", sql: /\b(LAG|LEAD)\s*\(/i, say: /\blag\b|\blead\b|previous|next row|prior|day before|consecutive/i, q: "Do you need to compare each row with the previous or next one?" },
    { k: "frame", sql: /\bROWS\s+BETWEEN\b|\bRANGE\s+BETWEEN\b/i, say: /rolling|moving|running|window frame|preceding/i, q: "Is this a running/rolling calculation over a window of rows?" },
    { k: "running", sql: /SUM\s*\([^)]*\)\s*OVER/i, say: /running (total|sum)|cumulative|sum over/i, q: "Do you need a running total?" },
    { k: "cte", sql: /^\s*WITH\b/i, say: /\bcte\b|with clause|step by step|in steps|first i('ll| will)|then i('ll| will)/i, q: "Can you break this into named steps (CTEs) and check each one?" },
    { k: "union", sql: /\bUNION\b/i, say: /union|stack|combine (the )?two|append/i, q: "Are there two separate sets or cases you could build separately and stack?" },
    { k: "case", sql: /\bCASE\s+WHEN\b/i, say: /case when|condition(al)?|if (it|the)|flag|bucket|categor/i, q: "Do some rows need different treatment (conditional logic / CASE)?" },
    { k: "null", sql: /\bIS\s+(NOT\s+)?NULL\b|\bCOALESCE\b|\bIFNULL\b|\bNULLIF\b/i, say: /null|missing|coalesce|empty value/i, q: "Where can NULLs appear, and what does your logic do with them?" },
    { k: "date", sql: /\bINTERVAL\b|DATE_TRUNC|EXTRACT\s*\(|::date|DATE_PART|TO_CHAR/i, say: /date|day|month|year|week|interval|truncat/i, q: "How exactly will you compare or truncate the dates?" },
    { k: "ratio", sql: /\*\s*1\.0|100\.0|::\s*(numeric|decimal)|ROUND\s*\(/i, say: /rate|ratio|percent|fraction|share|round|divid/i, q: "How will you turn counts into a rate, and avoid integer division?" },
    { k: "rec", sql: /\bRECURSIVE\b/i, say: /recursi|hierarch|level by level|tree/i, q: "Is there a hierarchy to walk level by level?" },
  ];
  const C2G = { left: "left", anti: "anti", self: "self", group: "group", having: "having", distinct: "distinct", rank: "rank", lag: "lag", frame: "running", running: "running", cte: "cte", union: "union", case: "case", null: "null", date: "date", ratio: "intdiv", rec: "recursive" };
  const gloss = (k) => GLOSS.find((g) => g.k === k);
  // examples use a made-up schema, so they're shown without the "Try it / Check" buttons
  const glossLine = (g, ex) => `**${g.n}:** ${g.d}${ex && g.x ? `\n\`\`\`eg\n${g.x}\n\`\`\`` : ""}${g.t ? `\n*Tip:* ${g.t}` : ""}`;
  // "what is a CTE?", "difference between WHERE and HAVING", "explain dense rank"
  const TERM_Q = /\b(what('?s| is| are| does| do)|explain|meaning|mean\b|define|definition|difference|vs\.?|versus|how does|how do)\b/i;
  function termsIn(text) {
    const t = String(text || "");
    const hits = GLOSS.map((g) => { const m = g.re.exec(t); return m ? { g, a: m.index, b: m.index + m[0].length } : null; }).filter(Boolean);
    // "LEFT JOIN" shouldn't also count as "JOIN": drop matches inside a longer one
    return hits.filter((h) => !hits.some((o) => o !== h && o.a <= h.a && o.b >= h.b && o.b - o.a > h.b - h.a)).sort((x, y) => x.a - y.a).map((h) => h.g);
  }
  const isTermQ = (text) => TERM_Q.test(text) && !/\bmy (query|approach|solution|code|answer|sql)\b/i.test(text) && (/\?\s*$/.test(text) || text.length < 90) && termsIn(text).length > 0 && !extractSQL(text);
  function selfJoin(sql) {
    const names = [...sql.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_]\w*)/gi)].map((m) => m[1].toLowerCase());
    return names.some((n, i) => names.indexOf(n) !== i);
  }
  function refConcepts(p) {
    const sqls = refsPG(p).slice(0, 1);
    if (!sqls.length && p.sql) sqls.push(p.sql);
    const s = sqls.join("\n");
    return CONCEPTS.filter((c) => (c.k === "self" ? selfJoin(s) : c.sql && c.sql.test(s)));
  }
  const words = (s) => new Set(String(s).toLowerCase().match(/[a-z_]{4,}/g) || []);
  const overlap = (a, b) => { const A = words(a), B = words(b); let n = 0; B.forEach((w) => A.has(w) && n++); return n; };

  function offlineApproach(p, text) {
    const D = DATA[p.id] || {}, need = refConcepts(p);
    const hit = need.filter((c) => c.say.test(text)), miss = need.filter((c) => !c.say.test(text));
    const L = [];
    if (text.trim().split(/\s+/).length < 12) L.push("Say a bit more: walk through it step by step (what you start from, how you join/filter/group, what each output row means).");
    if (hit.length) L.push(`**On track:** you covered ${hit.length} of the ${need.length} building blocks this problem needs.`);
    if (miss.length) { L.push("**Think about:**"); miss.slice(0, 3).forEach((c) => L.push("- " + c.q)); }
    else if (need.length) L.push("**Your plan touches every building block the reference uses.** Now make it concrete: write the query and press **Check my query**.");
    // the traps closest to what they said (we can't be sure they fell in, so phrase it as a check)
    const flaws = (D.f || []).map((f) => [f, overlap(text, f)]).filter((x) => x[1] >= 1).sort((a, b) => b[1] - a[1]);
    const shown = (flaws.length ? flaws.map((x) => x[0]) : (D.f || [])).slice(0, 2);
    if (shown.length) { L.push("**Make sure you avoid these common traps:**"); shown.forEach((f) => L.push("- " + f)); }
    const edgeWords = /null|tie|duplicate|empty|zero|no rows|missing|same/i;
    if (!edgeWords.test(text) && D.e && D.e.length) L.push(`**Edge case to mention out loud:** ${D.e[0]}`);
    const lv = lvl();
    if (lv === "beginner") {
      const g = miss.length && gloss(C2G[miss[0].k]);
      if (g) L.push(`**A word that may help:** ${glossLine(g, false)}`);
      if (!/one row per|grain/i.test(text)) L.push("**Try saying:** \"Each row of my answer is one ___\" (one customer? one day?). Knowing that makes the rest easier.");
      L.push("Not sure where to start? Press **Explain the problem**, or ask me \"what is a JOIN?\" (any term).");
    } else {
      if (!/one row per|grain|per (user|customer|day|product|department|employee)/i.test(text)) L.push("**Interview tip:** state the grain: \"the result has one row per ___\".");
      if (lv === "expert" && !/index|complexit|O\(|scan|scale|alternativ|instead|trade.?off/i.test(text)) L.push("**Senior bar:** say the complexity, the index you'd want, and one alternative approach and why you didn't pick it.");
    }
    return L.join("\n");
  }
  // the plan as numbered steps, from the building blocks the reference uses
  function planSteps(p) {
    const ORDER = ["cte", "rec", "self", "left", "anti", "case", "group", "having", "rank", "lag", "running", "frame", "distinct", "union", "null", "date", "ratio"];
    const SAY = {
      cte: "Build it in named steps (CTEs) and check each one.", rec: "Start from the top level, then add one level at a time (recursive CTE).",
      self: "Join the table to itself with two aliases to compare rows.", left: "LEFT JOIN so rows without a match are kept.", anti: "Keep only the rows that have no match.",
      case: "Use CASE to treat some rows differently.", group: "GROUP BY the output's grain and aggregate.", having: "Filter the groups (HAVING) after counting.",
      rank: "Rank rows inside each group and keep the ones you need (mind ties).", lag: "Compare each row with the previous/next one (LAG/LEAD).",
      running: "Add up values over the ordered rows (SUM … OVER).", frame: "Limit the window to the last N rows (a frame).", distinct: "Make sure duplicates don't inflate the result.",
      union: "Build the separate cases and stack them (UNION ALL).", null: "Decide what NULLs should do and handle them explicitly.", date: "Truncate/compare the dates carefully.", ratio: "Turn counts into a rate without integer division.",
    };
    const ks = refConcepts(p).map((c) => c.k);
    return ORDER.filter((k) => ks.includes(k)).map((k) => SAY[k]);
  }
  function offlineHint(p, room) {
    room.hint = (room.hint || 0) + 1;
    const n = room.hint, lv = lvl();
    const pats = patTitles(p), c0 = refConcepts(p)[0];
    const lc = lastCheckMsg();
    if (n === 1 && lc && lc.fix && lc.check && !lc.check.ok) {
      const f = lc.fix;
      return `**Hint 1 (nudge):** your last query is **one small change** away from passing every test. Look at **${f.area}**${f.lines > 1 ? ` on line ${f.line}` : ""}: ${FIX_Q[f.id] || "what exactly does it do on the edge-case data in the check above?"}`;
    }
    if (n === 1) {
      const g = lv === "beginner" && c0 && gloss(C2G[c0.k]);
      return `**Hint 1 (nudge):** this is a ${pats.length ? `**${pats.join("** / **")}**` : "classic"} problem. ${(c0 || {}).q || "What is the grain of the output?"}${g ? `\n\n${glossLine(g, true)}` : ""}`;
    }
    if (n === 2) return `**Hint 2 (key idea):** ${p.idea}${lv === "beginner" ? "\n\nTry it on the sample data by hand first: which rows should end up in the answer?" : ""}`;
    if (n === 3) {
      const st = planSteps(p);
      return `**Hint 3 (plan):**\n${st.length ? st.map((x, i) => `${i + 1}. ${x}`).join("\n") : "1. Start from the main table.\n2. Filter/join to the rows you need.\n3. Shape the output columns."}\n\n**Traps to avoid:**\n${(p.gotchas || []).map((g) => "- " + g).join("\n") || "- " + ((DATA[p.id] || {}).f || [])[0]}`;
    }
    if (n === 4) {
      const sk = CK() && CK().skeleton(refSQL(p, dialectOf(p)));
      if (sk) return `**Hint 4 (skeleton):** the shape of a working answer. Fill in each \`___\`:\n\`\`\`sql\n${sk}\n\`\`\`\nPut it in **Try it**, fill the blanks, then **Check my query**.`;
    }
    return "That was the last hint. Press **Show solution** to see it, then close it and rewrite it from memory.";
  }
  // a guiding question per kind of one-change fix (doesn't give the edit away)
  const FIX_Q = {
    "eq-null": "what does `= NULL` return for a row where the value really is NULL?", "ne-null": "what does `<> NULL` return, even for non-NULL values?",
    "inner-left": "which rows disappear when there's no match on the other side?", "left-inner": "should rows with no match on the other side be in the answer at all?",
    rownum: "what happens when two rows tie?", rank: "what happens when two rows tie, and what should the next rank be?", dense: "what happens when two rows tie, and what should the next rank be?",
    gt: "should a value exactly equal to the limit be included?", gte: "should a value exactly equal to the limit be included?", lt: "should a value exactly equal to the limit be included?", lte: "should a value exactly equal to the limit be included?",
    "union-all": "should duplicate rows between the two parts survive?", union: "should duplicate rows between the two parts survive?",
    "count-distinct": "can the same value appear more than once, and should it count twice?", "count-plain": "should repeated values count more than once here?", "count-star": "what does COUNT(column) do with NULLs?",
    "add-distinct": "can the same row appear twice in your output?", "rm-distinct": "are there rows that legitimately repeat?",
    desc: "which end of the order do you need?", asc: "which end of the order do you need?", "add-desc": "which end of the order do you need?",
    "min-max": "is it the smallest or the largest you're after?", "max-min": "is it the smallest or the largest you're after?",
    "lag-lead": "do you need the previous row or the next one?", "lead-lag": "do you need the previous row or the next one?",
    "not-in": "is the condition the right way round?", in: "is the condition the right way round?", "not-exists": "is the condition the right way round?", exists: "is the condition the right way round?",
    "and-or": "must a row meet both conditions, or either one?", "or-and": "must a row meet both conditions, or either one?",
    "int-div": "what is 1 / 2 in integer arithmetic?", "or-null": "what happens to rows where that column is NULL?", coalesce: "what does SUM/COUNT give when there are no rows at all?",
    "sum-case": "what does COUNT count when the CASE returns 0?", partition: "should the window restart for each group, or run over the whole table?", "plus-n": "is the number in that expression off by one?", frame: "how many rows should the window frame cover?", interval: "is the date gap off by one?",
  };
  function fixNote(f, prevFix) {
    const lv = lvl(), where = f.lines > 1 ? ` on line ${f.line}` : "";
    if (lv === "expert" && !prevFix) return { t: "**You're one token away** from a query that passes every test. Find it before you check again.", acts: null };
    const lead = lv === "expert" ? "**Still one token away.**" : "**Good news: one small change makes your query pass every test.**";
    return { t: `${lead} Look at **${f.area}**${where}. Ask yourself: ${FIX_Q[f.id] || "what does it do on the edge-case data above?"}`, acts: [["fix:show", "Show me the change"]] };
  }
  // just the part of the line around the edit
  function clipPair(a, b) {
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const from = Math.max(0, i - 40), cut = (x, end) => (from > 0 ? "…" : "") + x.slice(from, Math.min(x.length, end + 40)) + (end + 40 < x.length ? "…" : "");
    return [cut(a, a.length - j), cut(b, b.length - j)];
  }
  function fixShow(f) {
    const [a, b] = clipPair(f.before, f.after);
    return `**The change${f.lines > 1 ? ` (line ${f.line})` : ""}:** ${f.what}.\n\`\`\`diff\n- ${a}\n+ ${b}\n\`\`\`\nIn an interview, say it like this: "I found it: ${f.what.replace(/`/g, "").replace(/:.*/, "")}. Let me re-run my edge cases."`;
  }
  // the next unsolved problem that practises the same pattern
  function nextProblem(p) {
    const A = APP(), all = A.ALL || [], done = (A.state && A.state.done) || {};
    const pats = new Set(p.patterns || []), tags = new Set(p.tags || []), at = all.findIndex((x) => x.id === p.id);
    let best = null, bs = 0;
    all.forEach((x, i) => {
      if (x.id === p.id || done[x.id]) return;
      const sp = (x.patterns || []).filter((k) => pats.has(k)).length, stg = (x.tags || []).filter((k) => tags.has(k)).length;
      const sc = sp * 4 + stg + (i > at ? 0.5 : 0) - Math.abs(i - at) / 1000;
      if (sp + stg && sc > bs) { bs = sc; best = x; }
    });
    return best;
  }
  function nextNote(p) {
    const A = APP(), done = A.state && A.state.done && A.state.done[p.id], x = nextProblem(p);
    const acts = [];
    if (!done && A.state) acts.push([`done:${p.id}`, "Mark this one solved ✓"]);
    if (x) acts.push([`open:${x.id}`, `Open ${x.week}.${x.idx} in the coach`]);
    if (!acts.length) return null;
    const shared = x ? (x.patterns || []).filter((k) => (p.patterns || []).includes(k)).concat((x.tags || []).filter((k) => (p.tags || []).includes(k))) : [];
    return { t: x ? `**Lock it in:** practise the same pattern next on **${x.week}.${x.idx} ${x.title}** (${x.diff}${shared.length ? `, also ${[...new Set(shared)].slice(0, 2).join(" + ")}` : ""}).` : "**Solved.** Mark it so it counts towards your progress (and your review schedule).", acts };
  }
  function offlineEdges(p) {
    const D = DATA[p.id] || {};
    return `**Edge cases to test (and say out loud):**\n${(D.e || []).map((e) => "- " + e).join("\n")}\n\nThe checker also builds its own test data (duplicates, ties, NULLs, empty tables): press **Check my query** to run them.`;
  }
  function offlineTalk(p, kind) {
    const D = DATA[p.id] || {}, pats = patTitles(p);
    if (kind === "opening") return [
      "**Opening lines (first 30 seconds):**",
      `1. "Let me restate it: ${p.task.replace(/\.$/, "")}."`,
      `2. "Before I write anything: ${(D.c || [])[0] || "can there be duplicates or NULLs?"}"`,
      `3. "This looks like a ${pats[0] || "join + aggregation"} problem, so my plan is to build it in small steps and check each one."`,
    ].join("\n");
    if (kind === "stuck") return [
      "**When you're stuck, keep talking:**",
      `- "${TALK.stuck}"`,
      "- \"Let me write the simplest query that returns the right rows, even if the columns aren't final.\"",
      "- \"Let me look at the sample data and work out the answer by hand first.\"",
      `- "Would it help to think of this as ${pats[0] ? "a " + pats[0] : "two smaller queries"}?"`,
      `\n**Next concrete thing to try:** ${(refConcepts(p)[0] || {}).q || "write the FROM/JOIN part first and look at the rows."}`,
    ].join("\n");
    return [
      "**Spoken script for this problem:**",
      `1. **Restate:** "${TALK.open} We need ${p.task.charAt(0).toLowerCase() + p.task.slice(1)}"`,
      `2. **Clarify:** "${TALK.clarify} ${(D.c || []).join(" And ")}"`,
      `3. **Plan:** "This is a ${pats[0] || "join/aggregation"} pattern. ${practiceLocked(p) ? "I'll name the grain of each step as I go." : p.idea}"`,
      `4. **Build:** "${TALK.build}" Say what each clause is for while you type it.`,
      `5. **Test:** "${TALK.test} ${(D.e || []).slice(0, 2).join(" Also, ")}"`,
      `6. **Wrap up:** "${TALK.wrap}" Be ready for: ${(D.u || [])[0] || "an alternative approach"}`,
      "",
      `**Handy phrases:** ${(TALK.phrases || []).join(" · ")}`,
    ].join("\n");
  }
  function scoreRows(p, room) {
    const mine = room.msgs.filter((m) => m.r === "user" && !m.intent).map((m) => m.t).join("\n");
    const checks = room.msgs.filter((m) => m.r === "check");
    const last = checks[checks.length - 1];
    const sc = (v) => Math.max(1, Math.min(5, v));
    const qs = (mine.match(/\?/g) || []).length;
    const rows = [
      ["Clarify", sc(1 + Math.min(qs, 2) + (/null|duplicate|tie|empty/i.test(mine) ? 2 : 0)), qs ? `${qs} question(s) asked` : "no clarifying questions yet"],
      ["Plan", sc(1 + refConcepts(p).filter((c) => c.say.test(mine)).length + (/one row per|grain/i.test(mine) ? 1 : 0)), "building blocks named in your explanation"],
      ["Correctness", last ? (last.check && last.check.ok ? 5 : last.check && last.check.base && last.check.base.ok ? 3 : 2) : 1, last ? (last.check && last.check.ok ? "passed sample + edge cases" : "check found problems") : "query not checked yet"],
      ["Communication", sc(1 + Math.round(Math.min(mine.split(/\s+/).length, 240) / 60) + (/because|so that|which means/i.test(mine) ? 1 : 0)), "length and reasoning words (because, so that…)"],
      ["Testing", sc(1 + (/edge|null|tie|duplicate|empty|zero/i.test(mine) ? 2 : 0) + (checks.length ? 2 : 0)), checks.length ? "ran the checker" : "no tests mentioned"],
      ["Optimisation", sc(1 + (/index|complexity|performance|scan|large table|faster/i.test(mine) ? 3 : 0)), "mentions of indexes / performance"],
    ];
    const vs = room.msgs.filter((m) => m.r === "user" && m.voice && m.voice.wpm);
    if (vs.length) {
      const sec = vs.reduce((a, m) => a + m.voice.sec, 0), w = vs.reduce((a, m) => a + m.voice.words, 0), wpm = Math.round(w / (sec / 60));
      const nf = vs.reduce((a, m) => a + Object.values(m.voice.fillers || {}).reduce((x, y) => x + y, 0), 0), per = nf / Math.max(1, w / 100);
      rows.push(["Delivery", sc(5 - (wpm > 175 || wpm < 100 ? 1 : 0) - (per > 6 ? 2 : per > 3 ? 1 : 0)), `${wpm} words/min over ${vs.length} spoken answer(s), ${nf} filler word(s)`]);
    }
    return rows;
  }
  // keep every score, so the profile can show progress over time
  function recordScore(p, room) {
    const rows = scoreRows(p, room);
    room.scores = (room.scores || []).concat({ at: Date.now(), rows: rows.map((r) => [r[0], r[1]]) }).slice(-20);
    return rows;
  }
  function offlineScore(p, room) {
    const rows = scoreRows(p, room);
    const low = rows.slice().sort((a, b) => a[1] - b[1]).slice(0, 2);
    return `**Self-check score (offline estimate):**\n${rows.map((r) => `- **${r[0]}:** ${"★".repeat(r[1])}${"☆".repeat(5 - r[1])} ${r[2]}`).join("\n")}\n\n${statsLine(p, room)}\n\n**Work on next:** ${low.map((r) => (RUBRIC.find((x) => x[0] === r[0]) || [0, "Delivery: aim for 120–160 words a minute and swap filler words for a short pause."])[1]).join(" ")}`;
  }
  const TARGET_MIN = { Easy: 5, Medium: 12, Hard: 20 };
  function stats(room) {
    const checks = room.msgs.filter((m) => m.r === "check");
    const firstOk = checks.findIndex((m) => m.check && m.check.ok);
    const hints = room.msgs.filter((m) => m.r === "user" && /^hint/.test(m.intent || "")).length;
    const okAt = firstOk < 0 ? Infinity : checks[firstOk].at;
    const sol = room.msgs.some((m) => m.intent === "solution" && m.at < okAt);
    let mins = null;
    if (room.ivStart) { const ok = checks.find((m) => m.at >= room.ivStart && m.check && m.check.ok); if (ok) mins = (ok.at - room.ivStart) / 60000; }
    return { attempts: checks.length, firstOk: firstOk < 0 ? null : firstOk + 1, hints, sol, mins };
  }
  function statsLine(p, room) {
    const st = stats(room), L = [];
    L.push(`Attempts: ${st.attempts}${st.firstOk ? ` (correct on #${st.firstOk})` : ""}`);
    L.push(`hints: ${st.hints}`);
    if (st.sol) L.push("solution viewed before solving");
    if (st.mins != null) { const t = TARGET_MIN[p.diff] || 12; L.push(`time to a correct query: ${st.mins.toFixed(1)} min (interview target ≤ ${t} min for ${p.diff})`); }
    const bar = lvl() === "expert" ? (st.firstOk === 1 && !st.hints && !st.sol ? "\n**Expert bar met:** correct on the first try with no hints." : "\n**Expert bar:** correct on the first check, no hints, explained out loud.") : "";
    return `**Your stats:** ${L.join(" · ")}${bar}`;
  }
  function offlineInterview(p, room, text, intent) {
    const D = DATA[p.id] || {};
    if (intent === "iv-start" || !room.iv) {
      room.iv = 1; room.ivStart = Date.now(); room.ivEnd = null;
      return `**Interviewer:** Here's the problem: ${p.task} The tables are ${SEEDS[p.id] ? SEEDS[p.id].tables.map((t) => "`" + t.name + "`").join(", ") : "described in the task"}. Take a moment. What questions do you have before you start?`;
    }
    if (intent === "iv-score") { room.iv = 0; return offlineScore(p, room); }
    if (intent === "iv-follow") return `**Interviewer:** ${(D.u || ["How would you make this faster on a large table?"])[Math.floor(Math.random() * (D.u || [1]).length)]}`;
    const step = room.iv;
    if (step === 1) {
      room.iv = 2;
      const asked = (D.c || []).filter((c) => overlap(text, c) >= 1);
      return `**Interviewer:** Good${asked.length ? ", that's worth asking" : ""}. To answer: ${(D.c || []).map((c) => c.replace(/\?$/, "")).map((c) => `*${c}?* ${answerFor(p, c)}`).join(" ")}\n\nNow walk me through your approach before you write any code.`;
    }
    if (step === 2) { room.iv = 3; return `${offlineApproach(p, text)}\n\n**Interviewer:** OK, go ahead and write it, here or in the **Try it** tab, then press **Check my query**.`; }
    if (step === 3) { room.iv = 4; return `**Interviewer:** How would you test this? Name two edge cases and what your query does with them.`; }
    if (step === 4) {
      room.iv = 5;
      const covered = (D.e || []).filter((e) => overlap(text, e) >= 1).length;
      return `${covered ? "Good, you covered some of what I'd check." : "Here's what I'd want covered:"}\n${(D.e || []).map((e) => "- " + e).join("\n")}\n\n**Interviewer:** Follow-up: ${(D.u || ["How would you index this?"])[0]}`;
    }
    room.iv = 0;
    return `Thanks, that's the end of the mock interview.\n\n${offlineScore(p, room)}`;
  }
  // a plain answer to a clarifying question, from the sample data
  function answerFor(p, q) {
    const seed = SEEDS[p.id];
    if (/null/i.test(q) && seed) { const nc = seed.tables.flatMap((t) => t.cols.filter((c, i) => t.rows.some((r) => r[i] === null)).map((c) => `${t.name}.${c[0]}`)); return nc.length ? `Yes, e.g. ${nc.slice(0, 2).join(", ")} can be NULL.` : "Assume they can be, and handle it."; }
    if (/duplicate|twice|several|more than once/i.test(q)) return "Assume yes, unless the task says the column is unique.";
    if (/order|sort/i.test(q)) return /order/i.test(p.task) ? "Yes, as stated in the task." : "Any order is fine.";
    if (/tie/i.test(q)) return "Good catch: assume ties can happen and handle them as the task says.";
    return "Yes, that's the right assumption.";
  }
  /* ---- beginner: explain the problem, explain terms ---- */
  function linkNote(seed, t, c) {
    const n = c.toLowerCase();
    if (c === t.cols[0][0] || !/(_id|id)$/i.test(c) || n === "id") return "";
    const base = n.replace(/_?id$/, "");
    const other = seed.tables.find((o) => { const on = o.name.toLowerCase().replace(/s$/, ""); return o !== t && (on === base || base.endsWith(on) || on.endsWith(base)); });
    if (other) return `\`${c}\` links to \`${other.name}.${other.cols[0][0]}\``;
    if (/manager|parent|boss|report|referee|referrer/.test(base) && t.cols[0][0].toLowerCase() === "id") return `\`${c}\` points to another row's \`id\` in this same table`;
    return "";
  }
  function offlineExplain(p, exp) {
    const seed = SEEDS[p.id], L = [`**The task in plain words:** ${p.task}`];
    if (seed) {
      L.push("**The tables you get:**");
      seed.tables.forEach((t) => {
        const links = t.cols.map((c) => linkNote(seed, t, c[0])).filter(Boolean);
        L.push(`- \`${t.name}\` (${t.rows.length} sample rows): ${t.cols.map((c) => c[0]).join(", ")}.${links.length ? " " + links.join("; ") + "." : ""}`);
      });
    }
    const r = exp && exp.result;
    if (r) L.push(`**What the answer looks like** on the sample data: ${r.rows.length + (r.more || 0)} row(s) with the column(s) ${r.cols.map((c) => "`" + c + "`").join(", ")} (table below).`);
    L.push("**How to start:**");
    if (seed) L.push(`1. In **Try it**, run \`SELECT * FROM ${seed.tables[0].name};\` and read the rows.`);
    L.push(`${seed ? 2 : 1}. Find, by hand, which sample rows end up in the answer${r ? " below" : ""}, and say why each one qualifies.`);
    L.push(`${seed ? 3 : 2}. Say in one sentence what one row of the answer is ("one row per ___"). Then write the query.`);
    return L.join("\n");
  }
  function offlineTerm(p, text) {
    const hits = termsIn(text).slice(0, 2);
    if (hits.length) return hits.map((g) => glossLine(g, true)).join("\n\n") + (hits.length === 2 && /differ|vs|versus/i.test(text) ? `\n\n**In short:** they solve different problems. Use the one whose description matches what you need to do to the rows.` : "");
    return "Which term? Tap one, or type your own question (e.g. \"what's the difference between WHERE and HAVING?\").";
  }
  const TERM_ACTS = ["join", "left", "group", "having", "null", "distinct", "case", "subquery", "cte", "window", "rank", "union"];

  /* ---- expert: performance, another way, follow-ups, trade-offs ---- */
  const COMPLEXITY = {
    window: "a window function sorts each partition once: about O(n log n), one pass over the data",
    selfjoin: "a self-join can compare every pair inside a group: up to O(n²) without a good index",
    subquery: "a correlated subquery runs once per outer row: O(n·m) unless the planner rewrites it",
    groupby: "GROUP BY is one hash or sort pass: about O(n) to O(n log n)",
    leftjoin: "a hash join is about O(n + m) with enough memory",
    exists: "EXISTS / NOT EXISTS becomes a semi/anti-join: about O(n + m) with a hash",
    limit: "ORDER BY … LIMIT needs a sort (O(n log n)) or a top-N heap; an index on the sort key makes it instant",
    union: "UNION must de-duplicate (sort or hash); UNION ALL just appends",
  };
  function offlinePerf(p, c) {
    if (!c || !c.ran || c.error) return "Check a working query first (write it in **Try it**, then press **Performance review** again).";
    const L = [];
    if ((c.perf || []).length) { L.push("**What would hurt on a big table:**"); c.perf.forEach((x) => L.push("- " + x.msg)); }
    else L.push("**No red flags** in this query's shape or plan.");
    if ((c.indexes || []).length) { L.push("**Indexes I'd add (say why out loud):**"); c.indexes.forEach((x) => L.push(`- \`${x.sql}\`: ${x.why}.`)); }
    const cx = (c.tech || []).map((t) => COMPLEXITY[t]).filter(Boolean);
    if (cx.length) { L.push("**Cost of your approach:**"); cx.slice(0, 3).forEach((x) => L.push("- " + x.charAt(0).toUpperCase() + x.slice(1) + ".")); }
    if (c.plan) L.push("The EXPLAIN plan is in the check card above (**Query plan**).");
    L.push("**Say it in the interview:** \"On a large table I'd want an index on ___ so the join/filter doesn't scan everything. My approach is about ___; the alternative ___ would ___.\"");
    return L.join("\n");
  }
  // every known solution (reference, alternatives) with the techniques it uses
  function knownSolutions(p) {
    const out = [];
    ((SOL[p.id] && SOL[p.id].postgres) || []).forEach((x) => out.push({ label: x.label, sql: x.sql }));
    if (p.sql) out.push({ label: "Solution", sql: p.sql });
    (p.alt || []).forEach((x) => out.push({ label: x.label, sql: x.sql }));
    return CK() ? out.map((x) => ({ ...x, tech: CK().techniques(x.sql) })) : [];
  }
  const BAN_ORDER = ["window", "subquery", "selfjoin", "cte", "leftjoin", "exists", "limit", "groupby", "union", "distinct", "case"];
  function pickChallenge(p, room, sql) {
    if (!CK()) return null;
    const used = CK().techniques(sql), known = knownSolutions(p), done = room.doneCh || [];
    for (const k of BAN_ORDER) {
      if (!used.has(k) || done.includes(k)) continue;
      const other = known.find((x) => !x.tech.has(k) && x.label !== "practice");
      if (other) return { ban: k, name: CK().techName(k), via: other.label && !/^solution$/i.test(other.label) ? other.label : "" };
    }
    return null;
  }
  function offlineAlt(p, room) {
    const lc = lastCheckMsg();
    const sql = lc && lc.check && lc.check.ok ? lc.sql : "";
    const lv = lvl();
    if (!sql) {
      const names = [...new Set(knownSolutions(p).map((x) => x.label).filter((l) => l && !/^solution$/i.test(l)))];
      return `Solve it first (press **Check my query** until it's ✓), then I'll set you a challenge to solve it a different way.${names.length ? `\n\nKnown approaches for this one: ${names.map((n) => "**" + n + "**").join(", ")}.` : ""}`;
    }
    const ch = pickChallenge(p, room, sql);
    if (!ch) return `Your solution already uses the leanest known approach for this problem. Stretch further:\n- ${((DATA[p.id] || {}).u || ["How would you handle ties differently?"]).slice(0, 2).join("\n- ")}`;
    room.challenge = ch;
    return `**Challenge:** solve it again **without ${ch.name}**.${ch.via && lv !== "expert" ? ` (One way: *${ch.via}*.)` : ""}\nWrite it in **Try it** and press **Check my query**: I'll confirm it's correct AND that it avoids ${ch.name}.\n\nThen compare the two out loud: which is easier to read, which scales better, and which would you ship?`;
  }
  function offlineFollow(p, room) {
    const D = DATA[p.id] || {}, u = D.u || ["How would you make this faster on a table with 100M rows?"];
    room.fu = ((room.fu || 0) % u.length) + 1;
    const q = u[room.fu - 1];
    return `**Follow-up:** ${q}\n\nAnswer out loud first (requirement → change to the query → edge cases). If it changes the SQL, write the new version and **Check** that it still passes the original problem where it should.`;
  }
  function offlineTradeoffs(p) {
    const known = knownSolutions(p), lines = ["**Trade-offs worth saying out loud:**"];
    const labels = [...new Set(known.map((x) => x.label).filter((l) => l && !/^solution$/i.test(l) && l !== "practice"))];
    if (labels.length) lines.push(`- "There's more than one way: ${labels.join(", ")}. I picked ___ because ___."`);
    const tech = new Set(); known.forEach((x) => x.tech.forEach((t) => tech.add(t)));
    [...tech].filter((t) => COMPLEXITY[t]).slice(0, 3).forEach((t) => lines.push(`- "${COMPLEXITY[t].charAt(0).toUpperCase() + COMPLEXITY[t].slice(1)}."`));
    const ALSO = { selfjoin: "a correlated subquery reads more simply but runs once per row", window: "a self-join or correlated subquery avoids window functions but repeats work", subquery: "a JOIN or a CTE usually scales better than a per-row subquery", groupby: "a window function keeps the detail rows if you need them next to the totals", leftjoin: "NOT EXISTS says \"no match\" more directly and is NULL-safe" };
    const alt = [...tech].find((t) => ALSO[t]);
    if (alt) lines.push(`- "Another option: ${ALSO[alt]}."`);
    lines.push("- \"For readability I'd keep the steps as CTEs; the planner usually inlines them, so it costs nothing.\"");
    lines.push(`- "On ties and NULLs: ${((DATA[p.id] || {}).e || ["I'd confirm the expected behaviour with you"])[0]}"`);
    return lines.join("\n");
  }
  // after a check during a challenge
  function challengeNote(room, c, sql) {
    const ch = room.challenge;
    if (!ch || !c || !c.ok || !CK()) return "";
    if (CK().techniques(sql).has(ch.ban)) return `Correct, but it still uses **${ch.name}**: the challenge is to solve it without it.`;
    room.doneCh = (room.doneCh || []).concat(ch.ban);
    room.challenge = null;
    return `🎯 **Challenge complete:** correct on every test, without ${ch.name}. Now say which version you'd ship and why.`;
  }

  /* ---- beginner quiz: which term matches this description? ---- */
  const shuffle = (a) => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
  const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  function quizQuestion(p, room) {
    const asked = room.quizAsked || [];
    const near = refConcepts(p).map((c) => gloss(C2G[c.k])).filter(Boolean);
    const pool = [...new Set(near.concat(shuffle(GLOSS)))].filter((g) => !asked.includes(g.k));
    const g = pool[0] || shuffle(GLOSS)[0];
    room.quizAsked = asked.concat(g.k).slice(-20);
    // hide the term's own name(s) in its description
    const STOP = /^(join|with|from|over|that|then|else|case|when|than|function|clause|table|null|into|order)$/i;
    const names = g.n.split(/\s*[/()]\s*|\s+…\s+/).map((x) => x.trim()).filter((x) => x.length > 1)
      .concat(g.n.split(/[\s/()…,]+/).filter((w) => w.length > 3 && !STOP.test(w)));
    let d = g.d;
    names.sort((a, b) => b.length - a.length).forEach((n) => { d = d.replace(new RegExp(`(?<!\\w)${reEsc(n)}(?:e?s)?(?!\\w)`, "gi"), "___"); });
    const words = (x) => x.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
    const others = shuffle(GLOSS.filter((o) => o.k !== g.k && !words(o.n).some((w) => words(g.n).includes(w)))).slice(0, 3);
    const opts = shuffle([g].concat(others));
    return { t: `**Quick quiz:** which term is this?\n“${d}”`, acts: opts.map((o) => [`quiz:${g.k}:${o.k}`, o.n]), quiz: g.k };
  }
  function quizAnswer(room, right, pick) {
    const g = gloss(right), o = gloss(pick), ok = right === pick;
    const q = room.quizScore || { r: 0, t: 0 };
    q.t++; if (ok) q.r++;
    room.quizScore = q;
    return `${ok ? `✓ **Right: ${g.n}.**` : `✗ Not quite: **${o.n}** is something else (${((/^(.*?(?<!\be\.g|\bi\.e|\bvs)\.)(?:\s|$)/.exec(o.d) || [0, o.d])[1]).replace(/\.$/, "")}). The answer is **${g.n}**.`}\n${glossLine(g, true)}\n\nScore so far: ${q.r}/${q.t}. Press **Quiz me** for another.`;
  }

  /* ---- spot the bug: a verified one-change bug in the reference ---- */
  const BUG_AREA = { "is-null": "NULL handling", "or-null": "NULL handling", coalesce: "NULL handling", left: "the JOIN", dense: "the ranking function", rank: "the ranking function", "dense-rank": "the ranking function",
    gte: "the comparisons", lte: "the comparisons", gt: "the comparisons", lt: "the comparisons", "having-gt": "the HAVING condition", union: "how the parts are combined", "count-distinct": "what gets counted",
    distinct: "duplicates", "not-exists": "the subquery condition", "not-in": "the subquery condition", intdiv: "the division", partition: "the window (OVER …)", frame: "the window frame",
    desc: "the sort order", "max-min": "the aggregate", "lag-lead": "LAG / LEAD", "lead-lag": "LAG / LEAD", "sum-case": "how the conditions are counted", interval: "the date arithmetic", "plus-one": "the arithmetic", "and-or": "the WHERE conditions" };
  function bugReveal(room, b, how) {
    room.bug = null;
    room.bugsDone = (room.bugsDone || []).concat(b.id);
    room.bugScore = room.bugScore || { r: 0, t: 0 };
    room.bugScore.t++; if (how !== "reveal") room.bugScore.r++;
    const head = how === "fixed" ? "✓ **Fixed it.** Your query passes everything the buggy one failed." : how === "found" ? "✓ **Yes, that's it.**" : "**Here's the bug:**";
    const L = [head, `**What changed:** ${b.what.charAt(0).toUpperCase() + b.what.slice(1)}.`, `**Data that exposes it:** ${b.breaks}${b.example ? ` (below: ${b.example.data ? "the test data, " : ""}what the buggy query returns, and the right answer)` : ""}.`];
    const why = b.what.replace(/^`[^`]*` became `[^`]*`, /, "");
    L.push(`**Say it like this in an interview:** "${b.subtle ? `This passes the sample, but it breaks on this data: ${b.breaks}` : "This already gives the wrong answer on the sample data"}. The cause: ${why}. I'd fix it and add a test with exactly that data."`);
    L.push(`Bugs found: ${room.bugScore.r}/${room.bugScore.t}. Press **Spot the bug** for another.`);
    const ex = b.example, tables = [];
    if (ex) {
      if (ex.data) tables.push({ title: `Test data: ${ex.data.name}`, ...ex.data });
      if (ex.mine) tables.push({ title: "The buggy query returns", ...ex.mine });
      if (ex.expect) tables.push({ title: "The right answer", ...ex.expect });
    }
    return { t: L.join("\n"), tables };
  }
  function bugJudge(room, text) {
    const b = room.bug;
    const k = CK() && CK().mutationKey(b.id);
    if (k && k.test(text)) return bugReveal(room, b, "found");
    b.tries = (b.tries || 0) + 1;
    if (b.tries === 1) return { t: `Not quite. Look closely at **${BUG_AREA[b.id] || "each clause"}**, and think about which data would expose it. Try again, or paste the fixed query and I'll check it.`, acts: [["bug:reveal", "Show me the bug"]] };
    return bugReveal(room, b, "reveal");
  }

  /* ---- delivery (spoken answers): pace and filler words ---- */
  const FILLERS = /\b(um+|uh+|erm|you know|basically|actually|sort of|kind of|i mean)\b|\blike,/gi;
  function voiceStats(text, sec) {
    const n = (String(text).match(/\S+/g) || []).length;
    const f = {};
    (String(text).match(FILLERS) || []).forEach((x) => { const k = x.toLowerCase().replace(/,$/, ""); f[k] = (f[k] || 0) + 1; });
    return { sec: Math.round(sec), words: n, wpm: sec > 2 ? Math.round(n / (sec / 60)) : 0, fillers: f };
  }
  function deliveryNote(v, always) {
    if (!v || !v.wpm) return "";
    const fl = Object.entries(v.fillers || {}), nf = fl.reduce((a, x) => a + x[1], 0);
    const pace = v.wpm > 175 ? "fast: slow down and pause between steps (aim for 120–160)" : v.wpm < 100 ? "slow: it's fine to think, but keep narrating (aim for 120–160)" : "a good pace";
    if (!always && v.wpm >= 100 && v.wpm <= 175 && nf < 2) return "";
    return `**Delivery:** ${v.sec} s, ${v.wpm} words/min (${pace})${nf ? ` · filler words: ${fl.map(([k, n]) => `"${k}" ×${n}`).join(", ")}` : ""}.`;
  }

  /* ---- weak spots across every room (cached in localStorage) ---- */
  const WEAK = {
    null: ["NULLs", "Before you run it, ask \"what if this column is NULL?\" for every column you filter, join or compare on."],
    dup: ["duplicate rows", "Ask \"can the same row appear twice?\" and decide on DISTINCT or COUNT(DISTINCT …) on purpose."],
    tie: ["ties", "Ask \"what if two rows share the top value?\" and pick RANK / DENSE_RANK / ROW_NUMBER on purpose."],
    empty: ["empty tables", "Check what your query returns when a table has no rows (NULL vs no row vs 0)."],
    single: ["a single row", "Try the one-row case in your head: do LAG/LEAD, self-joins and averages still work?"],
    cols: ["output columns", "Match the expected column names and order exactly: alias every computed column."],
    logic: ["the core logic", "Before writing SQL, state the grain (\"one row per ___\") and the condition each row must meet."],
    "eq-null": ["`= NULL`", "Use IS NULL / IS NOT NULL: `= NULL` is never true."],
    "not-in-null": ["NOT IN with NULLs", "Prefer NOT EXISTS: one NULL in the subquery makes NOT IN return nothing."],
    "int-div": ["integer division", "Multiply by 1.0 (or cast) before dividing integers."],
    "limit-ties": ["LIMIT with ties", "LIMIT 1 drops ties: use a ranking function when ties are possible."],
    "left-where": ["LEFT JOIN + WHERE", "A WHERE on the right table turns a LEFT JOIN into an inner one: move that condition into ON."],
    "agg-where": ["aggregates in WHERE", "Filter groups with HAVING; WHERE runs before grouping."],
    "win-where": ["window functions in WHERE", "Compute the window in a CTE/subquery, then filter outside it."],
    "count-distinct": ["counting duplicates", "Decide whether you count rows or distinct values."],
    "between-ts": ["BETWEEN on timestamps", "Use >= start AND < next day for timestamp ranges."],
    union: ["UNION vs UNION ALL", "UNION removes duplicates; use UNION ALL unless you want that."],
    "join-type": ["inner vs LEFT JOIN", "Ask \"must rows with no match survive?\" before you pick the join."],
    boundary: ["`>` vs `>=` boundaries", "Say the boundary out loud: is a value exactly equal to the limit in or out?"],
    sort: ["sort direction", "Say which end you need (highest first? oldest first?) before writing ORDER BY."],
    negation: ["inverted conditions (IN / EXISTS)", "Read the condition back in plain words: \"keep rows that have NO …\"."],
    "logic-ops": ["AND vs OR", "Write the conditions as a sentence first: both, or either?"],
    "off-by-one": ["off-by-one numbers", "Test the smallest case by hand: day 1 to day 2 is a gap of 1."],
    "cond-count": ["counting with CASE", "COUNT counts every non-NULL value, zeros included: use SUM(CASE … 1 ELSE 0 END)."],
    neighbour: ["LAG vs LEAD", "Say which row you compare with: the previous one (LAG) or the next one (LEAD)."],
    "agg-fn": ["MIN vs MAX", "Name the extreme you need before writing the aggregate."],
    rounding: ["rounding", "Round once, at the very end, to exactly the number of decimals asked for."],
    scale: ["percent vs fraction", "Read the task's example output: 33.3 (percent) or 0.333 (fraction)?"],
    fanout: ["JOIN fan-out (double counting)", "Before you COUNT or SUM across a JOIN, ask \"can one row match several?\" If so, aggregate first, then join."],
    partition: ["PARTITION BY in windows", "Ask \"per what?\": if the ranking or total restarts for each group, the window needs PARTITION BY."],
  };
  // problems that practise each weak spot (tags and patterns from data.js)
  const WEAK_TAGS = { null: ["null", "left-join", "anti-join"], "eq-null": ["null"], "not-in-null": ["anti-join", "not-exists"], dup: ["distinct", "group-by"],
    tie: ["dense-rank", "rank", "nth", "tie-break", "top-n"], empty: ["left-join", "null"], single: ["lag-lead", "self-join"], logic: ["filter", "group-by", "joins"],
    "int-div": ["division", "rate", "rates"], "limit-ties": ["top-n", "nth", "dense-rank"], "left-where": ["left-join"], "agg-where": ["having"], "win-where": ["row-number", "top-n"],
    "count-distinct": ["distinct", "cond-agg"], "between-ts": ["date", "dates"], union: ["union"], "join-type": ["left-join", "anti-join", "inner-join"],
    boundary: ["date", "having", "filter"], sort: ["top-n", "nth", "latest-per-group"], negation: ["anti-join", "exists", "not-exists"], "logic-ops": ["filter", "cond-agg"],
    "off-by-one": ["consecutive", "rolling", "frame", "islands", "date"], "cond-count": ["cond-agg", "rate"], neighbour: ["lag-lead"], "agg-fn": ["top-1", "latest-per-group"],
    partition: ["row-number", "dense-rank", "window-count", "first-per-group"], rounding: ["rate", "rates", "weighted-avg"], scale: ["rate", "rates"], fanout: ["double-join", "weighted-avg", "joins", "group-by"], cols: [] };
  function drillFor(k, skip) {
    const A = APP(), all = A.ALL || [], done = (A.state && A.state.done) || {}, want = WEAK_TAGS[k] || [];
    if (!want.length) return null;
    let best = null, bs = 0;
    all.forEach((x, i) => {
      if (done[x.id] || (skip || []).includes(x.id)) return;
      const sc = (x.tags || []).concat(x.patterns || []).filter((t) => want.includes(t)).length * 10 - i / 1000;
      if (sc > bs) { bs = sc; best = x; }
    });
    return best;
  }
  // which weak spot a verified one-change fix points at
  const FIX_WEAK = { "eq-null": "eq-null", "ne-null": "eq-null", "inner-left": "join-type", "left-inner": "join-type", rownum: "tie", rank: "tie", dense: "tie",
    gt: "boundary", gte: "boundary", lt: "boundary", lte: "boundary", "union-all": "union", union: "union", "count-distinct": "count-distinct", "count-plain": "count-distinct",
    "count-star": "null", "add-distinct": "dup", "rm-distinct": "dup", desc: "sort", asc: "sort", "add-desc": "sort", "min-max": "agg-fn", "max-min": "agg-fn",
    "lag-lead": "neighbour", "lead-lag": "neighbour", "not-in": "negation", in: "negation", "not-exists": "negation", exists: "negation", "and-or": "logic-ops", "or-and": "logic-ops",
    "int-div": "int-div", "or-null": "null", coalesce: "null", "sum-case": "cond-count", partition: "partition", "plus-n": "off-by-one", frame: "off-by-one", interval: "off-by-one" };
  function buildProfile(rooms) {
    const P = { at: Date.now(), tried: 0, solved: 0, firstTry: 0, hints: 0, solEarly: 0, bugs: { r: 0, t: 0 }, quiz: { r: 0, t: 0 }, weak: {}, revisit: [], due: [], scores: [] };
    rooms.forEach((r) => {
      const msgs = r.msgs || [], checks = msgs.filter((m) => m.r === "check" && m.check);
      if (r.bugScore) { P.bugs.r += r.bugScore.r; P.bugs.t += r.bugScore.t; }
      if (r.quizScore) { P.quiz.r += r.quizScore.r; P.quiz.t += r.quizScore.t; }
      (r.scores || []).forEach((x) => P.scores.push({ id: r.id, at: x.at, rows: x.rows }));
      if (!checks.length) return;
      const d = dueInfo(r);
      if (d && d.due) P.due.push({ id: r.id, ...d });
      P.tried++;
      const st = stats(r), seen = new Set();
      if (st.firstOk) P.solved++;
      if (st.firstOk === 1) P.firstTry++;
      P.hints += st.hints; if (st.sol) P.solEarly++;
      checks.forEach((m) => {
        const c = m.check;
        (c.lint || []).forEach((l) => WEAK[l.id] && seen.add(l.id));
        if (c.colsNote) seen.add("cols");
        if (c.ran && !c.error && c.base && !c.base.ok && !c.colsNote) seen.add("logic");
        if (c.base && c.base.ok) (c.variants || []).forEach((v) => !v.ok && WEAK[v.kind] && seen.add(v.kind));
        if (m.fix && FIX_WEAK[m.fix.id]) seen.add(FIX_WEAK[m.fix.id]);
        if (c.extraTrace && c.extraTrace.type === "fanout") seen.add("fanout");
        const VDW = { "last-digit": "rounding", off: "off-by-one", intdiv: "int-div", times: "fanout", round: "rounding", "round-early": "rounding", pct: "scale", frac: "scale", "null-zero": "null" };
        if (c.valueDiff && VDW[c.valueDiff.kind]) seen.add(VDW[c.valueDiff.kind]);
      });
      seen.forEach((k) => { (P.weak[k] = P.weak[k] || []).push(r.id); });
      if (!st.firstOk || st.sol || st.hints >= 3 || st.attempts >= 4) P.revisit.push({ id: r.id, why: !st.firstOk ? "not solved yet" : st.sol ? "solved after viewing the solution" : st.hints >= 3 ? `${st.hints} hints` : `${st.attempts} attempts` });
    });
    P.top = Object.entries(P.weak).map(([k, ids]) => ({ k, n: ids.length, ids })).sort((a, b) => b.n - a.n);
    P.due.sort((a, b) => b.over - a.over);
    P.scores.sort((a, b) => a.at - b.at);
    P.rubric = rubricSummary(P.scores);
    return P;
  }
  /* spaced review: 1, 3, 7, 14 then 30 days after each day you solved it */
  const DAY = 864e5, GAPS = [1, 3, 7, 14, 30];
  function dueInfo(r) {
    const ok = (r.msgs || []).filter((m) => m.r === "check" && m.check && m.check.ok);
    if (!ok.length) return null;
    const days = new Set(ok.map((m) => new Date(m.at).toDateString())), last = Math.max(...ok.map((m) => m.at));
    const gap = GAPS[Math.min(days.size, GAPS.length) - 1], ago = Math.floor((Date.now() - last) / DAY);
    return { reps: days.size, ago, gap, due: ago >= gap, over: ago - gap };
  }
  // per-rubric averages: latest score per problem, plus first vs recent trend
  function rubricSummary(scores) {
    if (!scores.length) return null;
    const avg = (list) => { const t = {}, n = {}; list.forEach((x) => x.rows.forEach(([k, v]) => { t[k] = (t[k] || 0) + v; n[k] = (n[k] || 0) + 1; })); const o = {}; Object.keys(t).forEach((k) => { o[k] = +(t[k] / n[k]).toFixed(1); }); return o; };
    const latest = {}; scores.forEach((x) => { latest[x.id] = x; });
    const now = avg(Object.values(latest));
    const trend = scores.length >= 4 ? { from: avg(scores.slice(0, 3)), to: avg(scores.slice(-3)) } : null;
    const weakest = Object.entries(now).sort((a, b) => a[1] - b[1])[0];
    return { now, trend, weakest: weakest ? { k: weakest[0], v: weakest[1] } : null, n: scores.length };
  }
  const profile = () => { try { return JSON.parse(LS.get("sqlm.coach.profile", "null")); } catch (e) { return null; } };
  async function refreshProfile() {
    const rooms = (await allRooms()).filter((r) => !room || r.id !== room.id);
    if (room) rooms.push(room);
    const P = buildProfile(rooms);
    LS.set("sqlm.coach.profile", JSON.stringify({ ...P, weak: undefined, scores: undefined, top: P.top.slice(0, 8), revisit: P.revisit.slice(0, 20), due: P.due.slice(0, 20) }));
    return P;
  }
  // "you've tripped on X in N other problems": only patterns seen in 2+ rooms
  function repeatNote(kinds, pid) {
    const P = profile(); if (!P || !P.top) return "";
    const hit = P.top.find((w) => kinds.includes(w.k) && w.ids.filter((x) => x !== pid).length >= 2);
    if (!hit) return "";
    const n = hit.ids.filter((x) => x !== pid).length;
    return `**A pattern in your history:** ${WEAK[hit.k][0]} tripped you up in ${n} other problem${n > 1 ? "s" : ""} too. ${WEAK[hit.k][1]}`;
  }
  function historyLine() {
    const P = profile(); if (!P) return "";
    const me = cur && cur.id;
    const top = (P.top || []).map((w) => ({ ...w, n: w.ids.filter((x) => x !== me).length })).filter((w) => w.n >= 2 && WEAK[w.k]).sort((a, b) => b.n - a.n).slice(0, 3);
    const L = [];
    if (top.length) L.push(`their queries most often broke on ${top.map((w) => `${WEAK[w.k][0].replace(/`/g, "")} (${w.n} problems)`).join(", ")}. First-try correct: ${P.firstTry}/${P.tried}`);
    const R = P.rubric;
    if (R && R.weakest && R.n >= 2) L.push(`their weakest interview skill so far is ${R.weakest.k} (${R.weakest.v}/5 over ${R.n} scored sessions)`);
    return L.length ? `LEARNER HISTORY (from their other problems): ${L.join("; ")}. When relevant, nudge them on these.` : "";
  }

  function offlineReply(p, room, text, intent, check, ctx) {
    const r = offlineReplyCore(p, room, text, intent, check, ctx);
    const v = ctx && ctx.voice ? deliveryNote(ctx.voice, room.mode === "talk") : "";
    return v ? `${r}\n\n${v}` : r;
  }
  function offlineReplyCore(p, room, text, intent, check, ctx) {
    if (intent === "explain") return offlineExplain(p, ctx && ctx.exp);
    if (intent === "term" || (room.mode !== "interviewer" && !intent && isTermQ(text))) return offlineTerm(p, text);
    if (intent === "perf") return offlinePerf(p, check || lastCheck());
    if (intent === "alt") return offlineAlt(p, room);
    if (intent === "follow") return offlineFollow(p, room);
    if (intent === "tradeoffs") return offlineTradeoffs(p);
    if (intent && /^hint/.test(intent)) return (room.mode === "interviewer" ? "**Interviewer:** Sure, here's a nudge. Talk me through how it changes your plan.\n\n" : "") + offlineHint(p, room);
    if (room.mode === "interviewer" || /^iv-/.test(intent || "")) {
      const r = offlineInterview(p, room, text, intent);
      return check ? `${nextAfterCheck(p, check)}\n\n${r}` : r;
    }
    if (intent === "edges") return offlineEdges(p);
    if (intent === "score") return offlineScore(p, room);
    if (check && !intent) return nextAfterCheck(p, check);
    if (room.mode === "talk" || ["script", "opening", "stuck", "rewrite"].includes(intent)) {
      if (intent === "rewrite" || (room.mode === "talk" && text && !intent)) return `${offlineApproach(p, text)}\n\n${offlineTalk(p, "script")}`;
      return offlineTalk(p, intent === "opening" ? "opening" : intent === "stuck" ? "stuck" : "script");
    }
    if (check) return nextAfterCheck(p, check);
    if (/\bhint|stuck|help\b/i.test(text)) return offlineHint(p, room);
    if (/edge|test case/i.test(text)) return offlineEdges(p);
    return offlineApproach(p, text);
  }
  // the next debugging step after a check (the card above already shows the verdict)
  // why a step drops a row, in plain words
  function dropWhy(j) {
    const d = j.drop;
    if (d.kind === "join") return /\bLEFT\b/i.test(d.cond || "") ? "The JOIN's ON condition doesn't match it." : "An inner JOIN keeps only rows that have a match on the other side; this one has none. A LEFT JOIN keeps it.";
    if (d.kind === "where") return `This condition isn't TRUE for that row: \`${d.cond}\`. Remember: anything compared with NULL is not TRUE, so NULL rows are dropped too.`;
    return `It survives every JOIN and WHERE, so it's lost in a later step: ${d.title}.`;
  }
  function journeyLine(j) {
    const d = j.drop;
    return `**Where did \`${j.needle}\` go?** It's in your input data, but ${d.kind === "later" ? `it's lost after the joins and filters (${d.title})` : `**${d.title}${d.sec && d.sec !== "Input" && d.sec !== "Main" ? ` (in ${d.sec})` : ""}** drops it`}. ${dropWhy(j)}`;
  }
  // "Read my query": the learner's own SQL in plain English, in the order the database runs it.
  // Pure parsing (steps.js plan), no model, so it's exact and instant; in Talk mode it's first person.
  function narrate(sql, p, me, trace) {
    const ST = window.SQLM_STEPS, seed = SEEDS[p.id];
    if (!ST) return "";
    let stages;
    try { stages = ST.plan(sql, seed || null); } catch (e) { return ""; }
    if (!stages || !stages.length) return "";
    const flat = (x) => String(x || "").replace(/`/g, "").replace(/\s+/g, " ").trim();
    const c = (x, n = 80) => { const f = flat(x); return "`" + (f.length > n ? f.slice(0, n - 1) + "…" : f) + "`"; };
    const say = (t) => (me ? "I " + t.charAt(0).toLowerCase() + t.slice(1) : t);
    // row counts from the last check of this same query (trace[i] is stages[i])
    const cnt = (st) => { const i = stages.indexOf(st), t = trace && trace[i]; return t && t.kind === st.kind && t.note && !/^error/i.test(t.note) ? ` *(${flat(t.note)})*` : ""; };
    if (!seed || seed.check || stages.some((st) => st.kind === "dmlpick" || st.kind === "ddl")) {
      const L = [];
      let dml = false;
      stages.forEach((st) => {
        if (st.kind === "ddl") (st.names || []).forEach((n) => L.push(say(`Create the ${n.kind} ${c(n.name, 40)}.`)));
        else if (st.kind === "dmlpick" && st.op === "DELETE") {
          dml = true;
          L.push(say(`Go through each row of ${c(st.table, 30)}${st.alias && st.alias !== st.table ? ` (as \`${st.alias}\`)` : ""}${st.using ? `, paired with ${c(st.using, 40)}` : ""}.`));
          L.push(st.where ? say(`Delete the rows where ${c(st.where)}.`) + cnt(st) : "**No WHERE: every row is deleted.**");
          if (st.using && /\b(\w+)\.\w+\s*=\s*(\w+)\.\w+/.test(st.where || "")) L.push("With a self-join, a row is deleted if **any** partner row makes the WHERE true. Make sure the condition keeps exactly one row per group (e.g. `a.id > b.id` keeps the smallest id).");
        } else if (st.kind === "dmlpick" && st.op === "UPDATE") {
          dml = true;
          L.push(say(`Go through each row of ${c(st.table, 30)}${st.where ? ` where ${c(st.where)}` : " (no WHERE, so every row)"}${st.fromX ? `, looking up ${c(st.fromX, 40)}` : ""}.`) + cnt(st));
          (st.sets || []).slice(0, 4).forEach((x) => L.push(say(`Set ${c(x.col, 30)} to ${c(x.expr, 60)}${x.kase ? ": the first WHEN that's true wins, and with no match it's the ELSE (or NULL!)" : ""}.`)));
          if ((st.sets || []).length > 1) L.push("Every SET reads the row's **old** values, so the order of the assignments doesn't matter (that's how a swap works in one UPDATE).");
        } else if (st.kind === "exec") {
          const t = flat(st.stmt);
          const md = /^DELETE\s+(\w+)\s+FROM\s+(.+?)(?:\s+WHERE\s+(.+))?;?$/i.exec(t); // MySQL: DELETE a FROM t a JOIN t b ON …
          if (md) {
            dml = true;
            L.push(say(`Build ${c(md[2], 70)}${md[3] ? ` and keep the pairs where ${c(md[3], 50)}` : ""}.`));
            L.push(say(`Delete every \`${md[1]}\` row that appears in at least one of those pairs.`) + cnt(st));
            if (/\bJOIN\b/i.test(md[2])) L.push("With a self-join, a row is deleted if **any** partner row matches. Make sure the condition keeps exactly one row per group (e.g. `a.id > b.id` keeps the smallest id).");
          } else if (st.check || /^CALL\b/i.test(t)) L.push(say(`Then call it: ${c(t, 70)}.`) + cnt(st));
        } else if (st.kind === "fail") L.push(say(`Show that bad input is rejected: ${c(st.stmt, 60)} must fail.`));
      });
      if (!L.length) return "";
      return [me ? "**Say it like this:**" : "**Your statement in plain English:**", L.map((x, i) => `${i + 1}. ${x}`).join("\n"), me ? "Then say how you'd check it: run a SELECT before and after." : dml ? "Tip: run the same WHERE as a SELECT first, to see exactly which rows will change." : "Tip: test the happy path and one input that must be rejected."].join("\n\n");
    }
    const secs = [], by = {};
    stages.filter((st) => st.kind !== "input").forEach((st) => { const k = st.sec || ""; if (!by[k]) { by[k] = []; secs.push(k); } by[k].push(st); });
    const head = (k) => /^WITH /.test(k) ? `**First, build ${c(k.slice(5))}** (a named step you can use later):` : /^Subquery|· Subquery/.test(k) ? `**${k} runs first:**` : /Part \d/.test(k) ? `**${k}:**` : secs.length > 1 ? "**Then the main query:**" : "";
    const out = [];
    let topGroup = null;
    secs.forEach((k) => {
      const L = [], list = by[k];
      let started = false;
      const lefts = [];
      list.forEach((st) => {
        const n0 = L.length;
        let from = st.from;
        if (!from && st.kind === "final" && st.final) { // a final-only scope: read its FROM from the text, ignoring nested subqueries
          let t = flat(st.final).replace(/^WITH\b.*?\)\s*(?=SELECT\b)/i, "");
          for (let i = 0; i < 6 && /\([^()]*\)/.test(t); i++) t = t.replace(/\([^()]*\)/g, "(…)");
          const m = /\bFROM\s+(.+?)(?=\s+(?:WHERE|GROUP|HAVING|ORDER|LIMIT|OFFSET|FETCH|WINDOW)\b|$)/i.exec(t);
          from = m ? m[1] : "";
          if (!m && (st.role === "top" || !st.role)) st.noFrom = true;
        }
        if (!started && from && st.kind !== "join") { L.push(say(`Start with ${c(from)}.`)); started = true; }
        if (st.kind === "join") {
          started = true;
          st.items.forEach((it, i) => {
            const nm = c(it.table || it.text, 40) + (it.alias && it.table && it.alias.toLowerCase() !== it.table.toLowerCase() ? ` (as \`${it.alias}\`)` : "");
            if (!i) return L.push(say(`Start with ${nm}.`));
            const who = "`" + (it.alias || it.table || "its") + "`";
            if (/LEFT/i.test(it.type)) { lefts.push(it.alias || it.table); return L.push(say(`Bring in ${nm} with a **LEFT JOIN** on ${c(it.on, 60)}: every row on the left stays; where nothing matches, ${who}'s columns are NULL.`)); }
            if (/RIGHT/i.test(it.type)) return L.push(say(`Bring in ${nm} with a **RIGHT JOIN** on ${c(it.on, 60)}: every ${who} row stays, even with no match on the left.`));
            if (/FULL/i.test(it.type)) return L.push(say(`Bring in ${nm} with a **FULL JOIN** on ${c(it.on, 60)}: rows from both sides stay, matched where possible.`));
            if (/CROSS/i.test(it.type) || it.comma || !it.on) return L.push(say(`Pair every row with every ${who} row (all combinations${it.comma ? "; the WHERE below decides which pairs count" : ""}).`));
            L.push(say(`Join ${nm} on ${c(it.on, 60)}: each row pairs with every ${who} row that matches (several matches → several rows), and rows with **no match are dropped** (inner JOIN).`));
          });
        } else if (st.kind === "where") {
          const cs = st.conds || [];
          L.push(say(cs.length > 1 ? `Keep only the rows where **${st.op === "OR" ? "any" : "all"}** of these hold: ${cs.map((x) => c(x, 50)).join(st.op === "OR" ? " or " : " and ")}.` : `Keep only the rows where ${c(cs[0] || st.where)}.`));
          if (cs.some((x) => /<>|!=|\bNOT\s+IN\b/i.test(x)) && !/IS\s+(NOT\s+)?NULL|COALESCE|IFNULL|IS\s+DISTINCT/i.test(st.where || cs.join(" "))) L.push("Careful: a row whose column is NULL fails `<>` / `NOT IN` too (NULL compared with anything is not TRUE), so it's dropped.");
          const hit = lefts.find((a) => cs.some((x) => new RegExp("\\b" + a + "\\.\\w+", "i").test(x) && !/IS\s+NULL/i.test(x)));
          if (hit) L.push(`Careful: this WHERE tests \`${hit}\`'s columns, which are NULL for unmatched rows, so it throws away what the LEFT JOIN kept: it now acts like an inner JOIN. Put the condition in the ON clause if you meant to keep them.`);
        } else if (st.kind === "group") {
          const ag = (st.sumItems || []).filter((x) => !x.having).map((x) => "**" + flat(x.label) + "**");
          if (st.implicit) L.push(say(`Squash all those rows into **one row**${ag.length ? ` and compute ${ag.join(", ")}` : ""}.`));
          else L.push(say(`Make one group per ${(st.keyLabels || []).map((x) => c(x, 30)).join(" + ")}${ag.length ? ` and compute ${ag.join(", ")} for each group` : ""}.`));
          if (st.having) L.push(say(`Keep only the groups where ${c(st.having)} (HAVING filters groups, after they're built).`));
          if (st.role === "top" || !st.sec || st.sec === "Main") topGroup = st;
        } else if (st.kind === "window") {
          (st.wins || []).slice(0, 3).forEach((x) => {
            const w = x.w, part = w.partition.length ? `within each ${w.partition.map((y) => c(y, 30)).join(" + ")}` : "over all rows";
            L.push(say(`Compute **${flat(x.label)}** = \`${w.fn}\` for each row, ${part}${w.orderText ? `, in order of ${c(w.orderText, 40)}` : ""}. A window function keeps every row (unlike GROUP BY).`));
          });
        } else if (st.kind === "compute") {
          (st.comps || []).slice(0, 4).forEach((x) => L.push(say(`Compute **${flat(x.label)}** = ${c(x.expr, 60)}${x.kase ? ": the CASE tries each WHEN in order, the first true one wins, and with no match it gives the ELSE (or NULL)" : ""}.`)));
        } else if (st.kind === "union") {
          L.push(say(`Stack the rows of ${(st.partLabels || []).join(" and ")}: ${/ALL/i.test((st.ops || [])[0] || "") ? "UNION ALL keeps duplicates" : /UNION/i.test((st.ops || [])[0] || "") ? "UNION removes duplicate rows" : (st.ops || [])[0]}.`));
        } else if (st.kind === "final") {
          if (st.distinct) L.push(say("Remove duplicate rows (DISTINCT)."));
          if (st.order) L.push(say(`Sort by ${c(st.order, 50)}.`));
          if (st.offset != null) L.push(say(`Skip the first ${st.offset} row${st.offset === 1 ? "" : "s"}.`));
          if (st.limit != null) L.push(say(`Keep only the first ${st.limit} row${st.limit === 1 ? "" : "s"}${st.order ? "" : " (with no ORDER BY, which ones is not guaranteed)"}.`));
          if (st.role === "top" || !st.role) {
            if (st.noFrom) { L.push(say("Return **one row** made of the SELECT values (there's no FROM).")); if (secs.some((x) => /Subquery/.test(x))) L.push("A subquery used as a value gives **NULL** when it finds no row, so you still get one row back, not an empty result."); }
            else L.push(say("Return the SELECT columns."));
          } else if (st.role === "sub") L.push(`Its result is used in ${c(st.usedIn, 60)}.`);
          else if (st.role === "cte" || st.role === "derived") L.push(`That gives the rows of \`${st.name}\`.`);
        }
        const k = cnt(st);
        if (k && L.length > n0) { const j = st.kind === "join" || st.kind === "final" ? L.length - 1 : n0; L[j] = L[j].replace(/\.?$/, "") + k + "."; }
      });
      if (!L.length) return;
      const h = head(k);
      out.push((h ? h + "\n" : "") + L.map((x, i) => `${i + 1}. ${x}`).join("\n"));
    });
    if (!out.length) return "";
    const grain = topGroup && !topGroup.implicit ? `**Each output row is one** ${(topGroup.keyLabels || []).map((x) => c(x, 30)).join(" + ")}.` : topGroup ? "**The output is a single row.**" : "";
    const intro = me ? "**Say it like this** (in the order the database runs it, not the order you type it):" : "**Your query in plain English**, in the order the database runs it (FROM → JOIN → WHERE → GROUP BY → HAVING → SELECT → ORDER BY → LIMIT):";
    const end = me ? "Then say what one output row means and name one edge case (NULLs, ties, no match)." : "Does every step match what the task asks for? If one doesn't, that's where to look.";
    return [intro, ...out, grain, end].filter(Boolean).join("\n\n");
  }
  const VD_WHY = {
    intdiv: () => "looks like **integer division**: dividing two integers drops the fraction (7 / 2 = 3). Multiply by `1.0` (or CAST to numeric) *before* dividing.",
    pct: () => "yours is exactly **×100**: the task wants a fraction (0.33), not a percentage (33).",
    frac: () => "the expected value is a **percentage**: multiply by 100 (use `100.0` so it isn't integer division).",
    times: (v) => `every value is exactly **×${v.x}**: some rows are counted ${v.x} times. Look for a JOIN that matches one row with several, or a missing DISTINCT.`,
    round: (v) => `only the **rounding** differs: round to ${v.d} decimal${v.d === 1 ? "" : "s"} with \`ROUND(…, ${v.d})\`.`,
    "round-early": (v) => `you round to fewer decimals than expected (${v.d}), or round too early (before dividing). Round once, at the end, to ${v.d} decimals.`,
    off: (v) => v.x > 0
      ? `each value is **${v.x} too high**: an extra row gets counted. \`COUNT(*)\` also counts the all-NULL row a LEFT JOIN makes when nothing matches (use \`COUNT(col)\`), or a boundary (\`>=\` vs \`>\`, BETWEEN includes both ends) lets one more row in.`
      : `each value is **${-v.x} too low**: a row is missed. \`COUNT(col)\` skips NULLs (\`COUNT(*)\` doesn't), a boundary (\`>\` vs \`>=\`) leaves one out, or an inner JOIN drops a row with no match.`,
    "last-digit": (v) => `only the **last decimal** is off by one: usually the value was **cut off instead of rounded** (\`TRUNCATE\`/\`TRUNC\`, \`FLOOR\`, a cast to an integer type) or rounded before the final step. Use \`ROUND(…, ${v.d})\` once, at the end.`,
    "null-zero": () => "you return **NULL where 0 is expected**: an aggregate over no rows is NULL. Wrap it in `COALESCE(…, 0)`.",
  };
  function valueLine(v) {
    const ex = v.ex.map((e) => `${e.key ? `\`${e.key}\`: ` : ""}yours ${e.mine === null ? "NULL" : e.mine} vs ${e.exp === null ? "NULL" : e.exp}`).join("; ");
    if (v.kind === "other") return `**The numbers in \`${v.col}\` differ** (${ex}). Recompute one of them by hand from the sample data: which rows should go into it?`;
    return `**Check the numbers in \`${v.col}\`** (${ex}): ${VD_WHY[v.kind](v)}`;
  }
  function extraLine(x) {
    if (x.type === "fanout") return `**Why the wrong numbers for \`${x.key}\`?** After **${x.fan.title}** it appears in **${x.fan.n} rows**, but no single table has more than ${x.fan.maxIn}. The JOIN matches one row with several (a *fan-out*), so COUNT/SUM count some rows twice. Tighten the ON condition, or aggregate each table first (CTE or subquery) and then join.`;
    return `**Why is \`${x.key}\` in your answer?** It shouldn't be, but ${x.where ? `it passes your WHERE \`${x.where}\`` : "nothing in your query removes it (there's no WHERE)"}. Which condition from the task does it break?`;
  }
  function nextAfterCheck(p, c) {
    const D = DATA[p.id] || {}, L = [];
    if (c.timeout || c.error) {
      L.push("**Next:** read the explanation in the check above, fix that one thing, and check again.");
      L.push("In an interview, say what the error means and what you're changing: calm debugging scores points.");
    } else if (!c.ran) {
      L.push(c.note || "");
    } else if (c.ok) {
      L.push("**Nice.** Now say it out loud in three sentences: the pattern, the grain of the result, and one edge case you handled.");
      if (c.orderNote) L.push("**One detail:** your rows come back in a different order from the model answer. Check whether the task asks for an order; if it does, add the ORDER BY (see the check above).");
      if (lvl() === "expert") L.push("**Push further:** **Performance review** (indexes, plan, complexity), **Solve it another way**, or a **Harder follow-up**.");
      else L.push(`Be ready for the follow-up: *${(D.u || [])[0] || "How would you make this faster on a big table?"}*`);
      if (lvl() === "beginner") L.push("Then close the solution tabs and write it once more from memory tomorrow: that's what makes it stick.");
    } else if (c.base && c.base.ok) {
      const bad = (c.variants || []).filter((v) => !v.ok);
      L.push(`**Next:** imagine the data where ${bad[0] ? bad[0].label : "the edge case happens"}${c.example ? " (shown in the check above, with the expected and your output)" : ""}. Walk your query through it clause by clause: where does it go wrong?`);
      if (bad[0] && bad[0].kind === "union") L.push("**Two halves, same row:** `UNION` removes duplicate rows across *and* within both halves, so when the two parts happen to return the same value one of them disappears. If every half's rows should be kept, use `UNION ALL` (it's also faster: no de-duplication step).");
      else if (bad[0] && bad[0].kind === "boundary") L.push("**A value exactly on the limit:** should it be in or out? Match the task's words to the operator: *more than / after* → `>`, *at least / on or after* → `>=`, *less than / before* → `<`, *at most / up to* → `<=`, and `BETWEEN a AND b` includes **both** ends. For a date range, `>= start AND < next_day` is the safe form.");
      else { const q = refConcepts(p).find((x) => /NULL|ties|duplicates|NO match/.test(x.q)); if (q) L.push(q.q); }
    } else {
      if (c.valueDiff && c.valueDiff.kind !== "other") L.push(valueLine(c.valueDiff));
      if (c.journey && !c.colsNote) L.push(journeyLine(c.journey));
      if (lvl() === "beginner") L.push("**Compare the two tables** in the check above (your result vs expected). Then open **How your query ran** and find the step where the row count stops matching what you expect. **▶ Step through it** shows each step visually.");
      if (c.colsNote) L.push("**First** make the columns match exactly (names and order). That's the cheapest fix.");
      const valueOnly = c.valueDiff && c.valueDiff.kind !== "other" && c.valueDiff.n * 2 >= c.valueDiff.total;
      if (!valueOnly && !c.journey && !(c.extraTrace && c.extraTrace.type === "fanout") && c.base && c.base.missingN) L.push(`**Trace a missing row**, e.g. \`(${c.base.missing[0]})\`: which clause (JOIN, WHERE, HAVING) drops it?`);
      if (c.extraTrace && !(valueOnly && c.extraTrace.type === "kept")) L.push(extraLine(c.extraTrace));
      else if (!valueOnly && !c.extraTrace && c.base && c.base.extraN) L.push(`**For an extra/wrong row**, e.g. \`(${c.base.extra[0]})\`: which condition should have removed or changed it?`);
      const q = refConcepts(p)[0];
      if (q) L.push(`Then ask yourself: ${q.q}`);
    }
    if (c.ran && !c.ok && !c.error) {
      const kinds = (c.lint || []).map((l) => l.id).concat(c.colsNote ? ["cols"] : [], c.base && c.base.ok ? (c.variants || []).filter((v) => !v.ok).map((v) => v.kind) : c.colsNote ? [] : ["logic"]);
      L.push(repeatNote(kinds, p.id));
    }
    return L.filter(Boolean).join("\n\n");
  }

  /* =====================================================================
     SAFE MARKDOWN (subset)
     ===================================================================== */
  function mdToHTML(src) {
    const blocks = [];
    const keep = (code, lang) => { blocks.push({ code: code.replace(/\n+$/, ""), eg: lang === "eg", spoiler: lang === "spoiler", diff: lang === "diff" }); return `\u0000${blocks.length - 1}\u0000`; };
    let s = String(src || "")
      // fenced blocks need a newline after the opening fence (an unclosed one runs to the end while streaming)
      .replace(/```[ \t]*(\w+)?[ \t]*\n([\s\S]*?)(?:\n?[ \t]*```|$)/g, (m, lang, code) => "\n" + keep(code, lang) + "\n")
      // one-line fences: ```sql SELECT … ```
      .replace(/```(?:sql)?[ \t]+([^`\n]+?)[ \t]*```/gi, (m, code) => keep(code));
    s = esc(s)
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>")
      .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>");
    const lines = s.split("\n"), out = [];
    let list = null;
    const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const ln of lines) {
      let m;
      if ((m = /^\s*[-•*]\s+(.*)/.exec(ln))) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${m[1]}</li>`); }
      else if ((m = /^\s*\d+[.)]\s+(.*)/.exec(ln))) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${m[1]}</li>`); }
      else if ((m = /^#{1,4}\s+(.*)/.exec(ln))) { close(); out.push(`<p><b>${m[1]}</b></p>`); }
      else if (!ln.trim()) close();
      else { close(); out.push(`<p>${ln}</p>`); }
    }
    close();
    return out.join("").replace(/<p>\u0000(\d+)\u0000<\/p>|\u0000(\d+)\u0000/g, (m, a, b) => {
      const { code, eg, spoiler, diff } = blocks[a != null ? a : b];
      if (diff) return `<div class="cm-code eg cfix"><pre class="sql">${code.split("\n").map((l) => `<span class="dl${l[0] === "-" ? " d-del" : l[0] === "+" ? " d-ins" : ""}">${hl(l)}</span>`).join("")}</pre></div>`;
      if (eg) return `<div class="cm-code eg"><pre class="sql">${hl(code)}</pre></div>`;
      const box = `<div class="cm-code"><pre class="sql">${hl(code)}</pre><div class="cm-code-act">`;
      if (spoiler) return `<details class="cm-spoiler"><summary>This looks like the full solution. Show it anyway?</summary>${box}<button type="button" class="btn small ghost" data-cm="copy">Copy</button><button type="button" class="btn small ghost" data-cm="try">Put in Try it</button><button type="button" class="btn small ghost" data-cm="check">Check this</button></div></div></details>`;
      return `${box}<button type="button" class="btn small ghost" data-cm="copy">Copy</button><button type="button" class="btn small ghost" data-cm="try">Put in Try it</button><button type="button" class="btn small ghost" data-cm="check">Check this</button></div></div>`;
    });
  }
  const plain = (s) => String(s || "").replace(/```[\s\S]*?(```|$)/g, " (code on screen) ").replace(/[*`#_>]/g, "").replace(/\s+/g, " ").trim();
  function extractSQL(t) {
    const f = /```(?:sql)?\s*\n?([\s\S]*?)```/i.exec(t);
    if (f) return f[1].trim();
    const s = t.trim();
    if (/^(SELECT|WITH|UPDATE|DELETE|INSERT|CREATE)\b/i.test(s) && /\b(FROM|SET|INTO|AS|TABLE|FUNCTION|SELECT)\b/i.test(s.slice(6))) return s;
    const m = /\b(WITH\s+\w+\s+AS\s*\(|SELECT\b[\s\S]+?\bFROM\b)[\s\S]*$/i.exec(s);
    return m && /;|\n/.test(m[0]) ? m[0].trim() : "";
  }

  /* =====================================================================
     UI
     ===================================================================== */
  let root = null, cur = null, room = null, busy = false, rec = null, recTimer = null, speakOn = LS.get("sqlm.coach.speak", "0") === "1", autoSend = LS.get("sqlm.coach.autosend", "0") === "1";
  let offlineChosen = false, askedDownload = false;

  const ICON = {
    mic: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    send: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg>',
    stop: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  };
  const MODES = [["coach", "Coach"], ["interviewer", "Interviewer"], ["talk", "Talk track"]];
  const CHIPS = {
    coach: {
      beginner: [["explain", "Explain the problem"], ["approach", "Here's my approach…"], ["hint", "Give me a hint"], ["check", "Check my query"], ["read", "Read my query"], ["term", "Explain a term"], ["quiz", "Quiz me"], ["solution", "Show solution"]],
      intermediate: [["approach", "Here's my approach…"], ["check", "Check my query"], ["hint", "Give me a hint"], ["edges", "Edge cases to test"], ["bug", "Spot the bug"], ["alt", "Solve it another way"], ["solution", "Show solution"]],
      expert: [["approach", "Here's my approach…"], ["check", "Check my query"], ["perf", "Performance review"], ["bug", "Spot the bug"], ["alt", "Solve it another way"], ["follow", "Harder follow-up"], ["solution", "Show solution"]],
    },
    interviewer: {
      beginner: [["iv-start", "Start the interview"], ["check", "Check my query"], ["hint", "I'm stuck: hint"], ["iv-score", "I'm done: score me"]],
      intermediate: [["iv-start", "Start the interview"], ["check", "Check my query"], ["iv-follow", "Ask me a follow-up"], ["iv-score", "I'm done: score me"]],
      expert: [["iv-start", "Start the interview"], ["check", "Check my query"], ["iv-follow", "Ask me a follow-up"], ["perf", "Discuss performance"], ["iv-score", "I'm done: score me"]],
    },
    talk: {
      beginner: [["script", "Script for this problem"], ["read", "Narrate my query"], ["opening", "Opening lines"], ["stuck", "What to say when stuck"], ["rewrite", "Rewrite my explanation"], ["term", "Explain a term"]],
      intermediate: [["script", "Script for this problem"], ["read", "Narrate my query"], ["rewrite", "Rewrite my explanation"], ["opening", "Opening lines"], ["stuck", "What to say when stuck"], ["score", "Score my explanation"]],
      expert: [["rewrite", "Rewrite my explanation"], ["read", "Narrate my query"], ["tradeoffs", "Trade-offs to mention"], ["script", "Script for this problem"], ["score", "Score my explanation"]],
    },
  };
  const chipsFor = (mode) => (CHIPS[mode] || CHIPS.coach)[lvl()];
  const CHIP_TEXT = {
    read: "Read my query back to me in plain English.",
    hint: "Can I get a hint?", edges: "What edge cases should I test?", "iv-start": "Let's start the mock interview.", "iv-follow": "Ask me a follow-up question.",
    "iv-score": "I'm done. How did I do?", script: "Give me a script for how to talk through this problem.", opening: "How should I open when I get this problem?",
    stuck: "What should I say if I get stuck on this one?", score: "Score my explanation so far.", rewrite: "Rewrite my last explanation so it sounds clear and confident.",
    explain: "Explain this problem in simple words.", term: "Can you explain a SQL term?", perf: "Review my query's performance.", alt: "Challenge me to solve it another way.",
    follow: "Give me a harder follow-up.", tradeoffs: "What trade-offs should I mention?", quiz: "Quiz me on a SQL term.", bug: "Give me a query with a bug to find.",
  };

  function ensureRoot() {
    if (root) return root;
    root = document.createElement("div");
    root.id = "coach"; root.className = "coach"; root.hidden = true;
    root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "false"); root.setAttribute("aria-labelledby", "coach-title");
    root.innerHTML = `
      <div class="coach-head">
        <div class="coach-titles"><div class="coach-kicker">Coach chat</div><h2 id="coach-title" class="coach-title"></h2></div>
        <button type="button" class="coach-status" data-c="models" title="AI model and downloads"></button>
        <button type="button" class="icon-btn" data-c="menu" aria-label="More options" aria-haspopup="true" aria-expanded="false">⋯</button>
        <button type="button" class="icon-btn" data-c="close" aria-label="Close coach chat">✕</button>
        <div class="coach-menu" role="menu" hidden>
          <button type="button" role="menuitem" data-c="models">AI model & downloads</button>
          <button type="button" role="menuitem" data-c="voice">Voice model & downloads</button>
          <button type="button" role="menuitem" data-c="profile">My progress & weak spots</button>
          <button type="button" role="menuitem" data-c="rooms">All chat rooms</button>
          <button type="button" role="menuitem" data-c="export">Export this chat (.md)</button>
          <button type="button" role="menuitem" data-c="clear" class="danger">Clear this chat</button>
        </div>
      </div>
      <div class="coach-bar">
        <div class="coach-modes seg small" role="radiogroup" aria-label="Coach mode">${MODES.map(([k, t]) => `<button type="button" role="radio" data-mode="${k}">${t}</button>`).join("")}</div>
        <span class="coach-timer" role="timer" aria-label="Interview time" hidden></span>
        <label class="coach-level" title="How much explanation you get"><span>Level</span><select data-c="level">${LEVELS.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></label>
      </div>
      <div class="coach-log" aria-live="polite" aria-relevant="additions"></div>
      <div class="coach-chips"></div>
      <form class="coach-form" autocomplete="off">
        <div class="coach-rec" hidden><span class="dot"></span><span class="rec-t">0:00</span><span class="rec-meter"><i></i></span><span class="rec-msg">Listening… click the mic or press Ctrl/⌘+M to stop · Esc cancels</span></div>
        <div class="coach-row">
          <label class="sr-only" for="coach-input">Message</label>
          <textarea id="coach-input" rows="2" placeholder="Type or press the mic and talk through your approach…"></textarea>
          <button type="button" class="coach-mic" data-c="mic" aria-label="Speak (Ctrl/⌘+M)" title="Speak (Ctrl/⌘+M), hold to talk">${ICON.mic}</button>
          <button type="submit" class="coach-send btn primary" aria-label="Send">${ICON.send}</button>
        </div>
        <div class="coach-opts">
          <label><input type="checkbox" data-c="autosend" ${autoSend ? "checked" : ""}> Send voice automatically</label>
          <label><input type="checkbox" data-c="speak" ${speakOn ? "checked" : ""}> Read replies aloud</label>
          <span class="coach-kbd">Enter sends · Shift+Enter new line</span>
        </div>
      </form>`;
    document.body.appendChild(root);
    wire();
    clockT = setInterval(tickClock, 1000);
    // typing anywhere (the Try it box too) counts as activity
    document.addEventListener("input", () => { lastAct = Date.now(); }, true);
    return root;
  }

  async function open(p, opts = {}) {
    ensureRoot();
    if (rec) cancelRec();
    cur = p;
    room = await loadRoom(p.id);
    if (opts.mode) room.mode = opts.mode;
    $(".coach-title", root).textContent = `${p.week}.${p.idx} ${p.title}`;
    root.hidden = false;
    document.body.classList.add("coach-open");
    renderModes(); renderChips(); renderLog(); updateStatus();
    const ta = $("#coach-input", root);
    if (!opts.noFocus) setTimeout(() => ta.focus(), 30);
    if (!room.msgs.length) welcome();
    else reviewPrompt();
    lastAct = Date.now(); nudged = 0; tickClock();
    prewarm();
    if (AI().warmCheck) AI().warmCheck().catch(() => { /* reported on the first check */ });
  }
  function close() {
    if (!root) return;
    if (rec) cancelRec();
    try { window.speechSynthesis && speechSynthesis.cancel(); } catch (e) { /* none */ }
    root.hidden = true;
    document.body.classList.remove("coach-open");
    const b = cur && document.querySelector(`[data-coach="${CSS.escape(cur.id)}"]`);
    if (b) b.focus();
  }
  // this problem is due for a spaced review: offer to re-solve it from memory (once a day)
  function reviewPrompt() {
    const d = dueInfo(room), today = new Date().toDateString();
    if (!d || !d.due || room.reviewAsked === today) return;
    room.reviewAsked = today;
    addMsg({ r: "assistant", local: true, ui: true, acts: [["recall:start", "Start from memory"]], t: `**Review time.** You solved this ${d.ago} day${d.ago === 1 ? "" : "s"} ago. Re-solving it from memory now (review ${d.reps + 1}) is what makes the pattern stick. Close the Solution tab, start the clock, and talk it through.` });
  }
  const LEVEL_ACTS = [["level:beginner", "I'm new to SQL"], ["level:intermediate", "I know the basics"], ["level:expert", "I'm interview-ready: push me"]];
  function welcome() {
    const ai = aiState();
    const lines = [
      `Hi! This is your room for **${cur.title}**. It stays in this browser until you clear its site data.`,
      "- **Coach:** explain your approach (type or press the mic) and I'll point out flaws and missing cases.",
      "- **Interviewer:** a mock interview: clarifying questions, pushback, follow-ups and a score.",
      "- **Talk track:** how to say each step out loud.",
      "",
      "Write your query in **Try it** (or paste it here) and press **Check my query**: I run it on real PostgreSQL against the reference solution and generated edge cases, and show you step by step how your query ran.",
      ai === "none" ? "\n_Your browser can't run the AI model (no WebGPU), so I'm the built-in offline coach. Voice still works._" : "",
    ];
    const P = profile(), w = P && P.top && P.top.find((x) => x.n >= 2 && !x.ids.includes(cur.id) && WEAK[x.k]);
    if (w) lines.push(`\n**Heads-up from your other problems:** ${WEAK[w.k][0]} tripped you up in ${w.n} of them. ${WEAK[w.k][1]}`);
    const today = new Date().toDateString(), due = P && P.due ? P.due.filter((d) => d.id !== cur.id) : [];
    let acts = level ? null : LEVEL_ACTS;
    if (due.length && LS.get("sqlm.coach.dueSeen", "") !== today) {
      LS.set("sqlm.coach.dueSeen", today);
      lines.push(`\n**${due.length} problem${due.length > 1 ? "s are" : " is"} due for review** (solved a while ago: re-solve from memory so it sticks).`);
      if (level) acts = [["open:profile", "See what's due"]];
    }
    if (!level) lines.push("\n**How much SQL do you know?** I'll adjust how I explain things (change it any time with **Level** at the top).");
    addMsg({ r: "assistant", t: lines.join("\n"), local: true, ui: true, acts }, false);
  }
  const LEVEL_INTRO = {
    beginner: "**Beginner level.** I'll use plain words, explain every SQL term, show you what the answer should look like and how your query runs step by step. Start with **Explain the problem**.",
    intermediate: "**Intermediate level.** Direct feedback on your approach, edge cases and interview habits.",
    expert: "**Expert level.** I'll hold you to a senior bar: edge cases, performance and indexes, alternative approaches, follow-ups and time. Try **Solve it another way** once you're correct.",
  };
  function setLevel(k) {
    if (!LEVELS.some((x) => x[0] === k)) return;
    const changed = k !== level;
    level = k; LS.set("sqlm.coach.level", k);
    if (!root) return;
    $("[data-c=level]", root).value = k;
    renderChips();
    root.querySelectorAll('[data-act^="level:"]').forEach((b) => { b.disabled = true; b.classList.toggle("on", b.dataset.act === "level:" + k); });
    renderLog(); // cards show more or less detail per level
    if (changed || !room.msgs.some((m) => m.lvl)) addMsg({ r: "assistant", t: LEVEL_INTRO[k], local: true, ui: true, lvl: k }, false);
  }
  function renderModes() {
    root.querySelectorAll("[data-mode]").forEach((b) => { const on = b.dataset.mode === room.mode; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); b.tabIndex = on ? 0 : -1; });
  }
  function renderChips() {
    $(".coach-chips", root).innerHTML = chipsFor(room.mode).map(([k, t]) => `<button type="button" class="cchip${k === "check" ? " main" : ""}" data-chip="${k}">${t}</button>`).join("");
    const sel = $("[data-c=level]", root); if (sel) sel.value = lvl();
  }
  function msgHTML(m, i) {
    if (m.r === "check") return `<div class="cm cm-check ${m.check && m.check.ok ? "ok" : "bad"}" data-i="${i}">${checkCardHTML(m, i)}</div>`;
    const who = m.r === "user" ? "You" : m.offline ? "Offline coach" : m.r === "assistant" ? "Coach" : "";
    const tbls = (m.tables || []).map((t) => tblHTML(t, { title: esc(t.title || "") })).join("");
    const acts = m.acts ? `<div class="cm-acts">${m.acts.map(([k, t]) => {
      const on = k === "level:" + level, q = /^quiz:/.test(k) && m.answered ? k.split(":") : null;
      if (/^done:/.test(k) && ((APP().state || {}).done || {})[k.slice(5)]) return `<button type="button" class="btn small" disabled>✓ Solved</button>`;
      const cls = on ? " on" : q ? (q[2] === q[1] ? " right" : q[2] === m.answered ? " wrong" : "") : "";
      return `<button type="button" class="btn small${cls}" data-act="${esc(k)}"${(/^level:/.test(k) && level) || q ? " disabled" : ""}>${esc(t)}</button>`;
    }).join("")}</div>` : "";
    return `<div class="cm cm-${m.r}${m.offline ? " off" : ""}" data-i="${i}"><div class="cm-who">${who}${m.via === "voice" ? ` <span class="cm-via" title="Spoken${m.voice ? `: ${m.voice.words} words in ${m.voice.sec} s` : ""}">🎙${m.voice ? ` ${Math.floor(m.voice.sec / 60)}:${String(m.voice.sec % 60).padStart(2, "0")} · ${m.voice.wpm} wpm` : ""}</span>` : ""}</div><div class="cm-body">${mdToHTML(m.t)}</div>${tbls}${acts}</div>`;
  }
  const rkey = (row) => row.map((v) => (window.SQLM_LAB && SQLM_LAB.norm ? SQLM_LAB.norm(v) : String(v))).join(" | ");
  // a small result table; rows whose key is in opt.marks get opt.markCls (multiset aware)
  function tblHTML(t, opt = {}) {
    if (!t || !t.cols) return "";
    const left = new Map();
    (opt.marks || []).forEach((k) => left.set(k, (left.get(k) || 0) + 1));
    const body = t.rows.length ? t.rows.map((r) => {
      const k = rkey(r); let c = "";
      if (left.get(k)) { left.set(k, left.get(k) - 1); c = ` class="${opt.markCls}"`; }
      return `<tr${c}>${r.map((v) => `<td>${v === null ? '<span class="nul">NULL</span>' : esc(v)}</td>`).join("")}</tr>`;
    }).join("") : `<tr><td colspan="${t.cols.length || 1}" class="muted">(no rows)</td></tr>`;
    return `<figure class="cm-tbl">${opt.title ? `<figcaption>${opt.title}</figcaption>` : ""}<div class="tw" tabindex="0"><table><thead><tr>${t.cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>${t.more ? `<div class="muted">+ ${t.more} more row(s)</div>` : ""}</figure>`;
  }
  const inlineMD = (x) => mdToHTML(x).replace(/^<p>|<\/p>$/g, "");
  function checkCardHTML(m, i) {
    const c = m.check || {}, lv = lvl(), deep = lv === "expert" || m.showPerf;
    const bad = (c.variants || []).filter((v) => !v.ok);
    const head = c.error ? `✗ Query error` : !c.ran ? "Not run" : c.ok ? `✓ Correct · ${c.variants.length}/${c.variants.length} edge cases` : c.base && c.base.ok ? `◐ Sample OK · ${c.variants.length - bad.length}/${c.variants.length} edge cases` : "✗ Wrong result on the sample data";
    const rows = [];
    if (c.error) rows.push(esc(c.error) + (c.errorHelp ? `<div class="muted">${esc(c.errorHelp)}</div>` : ""));
    if (c.colsNote) rows.push(esc(c.colsNote));
    if (c.orderNote) rows.push(`<div class="cc-dialect">↕ ${esc(c.orderNote)}</div>`);
    if (c.base && c.base.missingN) rows.push(`Missing rows: ${c.base.missing.map((x) => `<code>(${esc(x)})</code>`).join(" ")}${c.base.missingN > c.base.missing.length ? " …" : ""}`);
    if (c.base && c.base.extraN) rows.push(`Extra/wrong rows: ${c.base.extra.map((x) => `<code>(${esc(x)})</code>`).join(" ")}${c.base.extraN > c.base.extra.length ? " …" : ""}`);
    if (c.variants && c.variants.length) rows.push(`<details><summary>Edge-case data (${c.variants.length - bad.length} of ${c.variants.length} match)</summary><ul class="cvar">${c.variants.map((v) => `<li class="${v.ok ? "ok" : "bad"}">${v.ok ? "✓" : "✗"} ${esc(v.label)}${v.ok ? "" : v.err ? " (error)" : ` (${v.mineRows} vs ${v.expRows} rows)`}</li>`).join("")}</ul>${c.confidence !== "high" ? '<div class="muted">Generated data may include cases the problem\'s constraints rule out.</div>' : ""}</details>`);
    (c.lint || []).forEach((l) => rows.push(`⚠ ${inlineMD(l.msg)}`));
    // your result vs the expected one, with the differing rows highlighted
    if (c.base && c.base.mine && c.base.expect) {
      const bad = !c.base.ok;
      rows.push(`<details class="cc-res"${bad ? " open" : ""}><summary>${bad ? "Your result vs expected (sample data)" : "Your result (matches the expected one)"}</summary><div class="cc-tbls">${tblHTML(c.base.mine, { title: "Yours", marks: c.base.extra, markCls: "x" })}${bad ? tblHTML(c.base.expect, { title: "Expected", marks: c.base.missing, markCls: "m" }) : ""}</div>${bad && (c.base.extraN || c.base.missingN) ? '<div class="cc-legend muted"><span class="lg x">extra or wrong in yours</span><span class="lg m">missing from yours</span></div>' : ""}</details>`);
    }
    // the first edge case that breaks it: the data, the expected and the actual output
    if (c.example) {
      const ex = c.example;
      rows.push(`<details class="cc-ex"${c.base && c.base.ok ? " open" : ""}><summary>Edge case that breaks it: ${esc(ex.label)}</summary>${ex.data ? tblHTML(ex.data, { title: `Test data: ${esc(ex.data.name)}` }) : ""}<div class="cc-tbls">${ex.mine ? tblHTML(ex.mine, { title: "Yours" }) : `<div class="cc-err">Your query errors here: ${esc(ex.err || "")}</div>`}${tblHTML(ex.expect, { title: "Expected" })}</div></details>`);
    }
    // what each step did on the sample data
    if (c.journey) {
      const j = c.journey, steps = j.steps.filter((x) => x.kind !== "input" || x.has);
      rows.push(`<details class="cc-journey"${lv !== "expert" ? " open" : ""}><summary>Where did <code>${esc(j.needle)}</code> go?</summary><ol>${steps.map((x) => `<li class="${x.has ? "ok" : "bad"}">${x.has ? "✓" : "✗"} ${esc((x.sec && !/^(Input|Main)$/.test(x.sec) ? x.sec + " › " : "") + x.title)}${x.kind === "input" ? ": it's here" : x.has ? `: still there (${x.n} rows)` : ": dropped here"}</li>`).join("")}${j.drop.kind === "later" ? `<li class="bad">✗ ${esc(j.drop.title)}: lost here</li>` : ""}</ol><div class="muted">${inlineMD(dropWhy(j))}</div></details>`);
    }
    if (c.valueDiff) rows.push(`<div class="cc-vdiff">${c.valueDiff.kind === "other" ? "≠" : "🔢"} ${inlineMD(valueLine(c.valueDiff))}</div>`);
    if (c.extraTrace) {
      const x = c.extraTrace, steps = x.steps.filter((st) => st.kind !== "input" || st.n);
      rows.push(`<details class="cc-journey"${lv !== "expert" ? " open" : ""}><summary>${x.type === "fanout" ? `Why the numbers for <code>${esc(x.key)}</code> are off` : `Why <code>${esc(x.key)}</code> is in your answer`}</summary><ol>${steps.map((st) => `<li class="${x.type === "fanout" && x.fan.title === st.title && st.kind === "join" ? "bad" : ""}">${esc((st.sec && !/^(Input|Main)$/.test(st.sec) ? st.sec + " › " : "") + st.title)}: ${st.n} row${st.n === 1 ? "" : "s"}</li>`).join("")}</ol><div class="muted">${inlineMD(extraLine(x).replace(/^\*\*[^*]+\*\*\s*/, ""))}</div></details>`);
    }
    if (c.trace && c.trace.length) {
      rows.push(`<details class="cc-trace"${lv === "beginner" && c.base && !c.ok ? " open" : ""}><summary>How your query ran, step by step</summary><ol>${c.trace.map((t) => `<li><b>${esc((t.sec && t.sec !== "Input" ? t.sec + " › " : "") + t.title)}</b>${t.note ? ": " + esc(t.note) : ""}${lv === "beginner" && t.explain ? `<div class="muted">${esc(t.explain)}</div>` : ""}</li>`).join("")}</ol>${window.SQLM_STEPS && SEEDS[m.pid || (cur && cur.id)] ? `<button type="button" class="btn small" data-steps="${i}">▶ Step through it visually</button>` : ""}</details>`);
    }
    if (deep && c.perf && c.perf.length) c.perf.forEach((x) => rows.push(`⚡ ${inlineMD(x.msg)}`));
    if (deep && (c.plan || (c.indexes && c.indexes.length))) rows.push(`<details class="cc-plan"${m.showPerf ? " open" : ""}><summary>Query plan & index ideas</summary>${c.indexes && c.indexes.length ? `<ul>${c.indexes.map((x) => `<li><code>${esc(x.sql)}</code> <span class="muted">${esc(x.why)}</span></li>`).join("")}</ul>` : ""}${c.plan ? `<pre class="cc-planpre" tabindex="0">${esc(c.plan)}</pre><div class="muted">From EXPLAIN on the tiny sample data: read it for the shape (joins, sorts, SubPlans), not the choices, which change on big tables.</div>` : ""}</details>`);
    if (c.divDiffers) rows.push(`<div class="cc-dialect">💡 <b>Portability:</b> your <code>/</code> relies on MySQL's decimal division. In PostgreSQL and SQL Server, integer / integer drops the fraction (7 / 2 = 3), and this query would give different numbers there. Multiply by <code>1.0</code> first to make it work everywhere: interviewers like hearing that.</div>`);
    if (c.shim && c.shim.length) {
      const dn = { mysql: "MySQL", sqlserver: "SQL Server" }[c.dialect];
      rows.push(dn ? `<span class="muted">Your ${dn} ran on PostgreSQL (in your browser) after translating: ${esc(c.shim.join(", "))}.</span>`
        : `<div class="cc-dialect">⚠ <b>This wouldn't run on PostgreSQL as written</b> (it's MySQL / SQL Server syntax: ${esc(c.shim.join(", "))}). I translated it to check the logic; in a PostgreSQL interview use the PostgreSQL form, or switch the dialect at the top of the page.</div>`);
    }
    return `<div class="cm-who">Query check${m.n ? ` <span class="muted">· attempt ${m.n}</span>` : ""}${c.ms ? ` <span class="muted">· ${c.ms} ms</span>` : ""}</div><div class="cc-head">${head}</div>${rows.map((r) => `<div class="cc-row">${r}</div>`).join("")}<details class="cc-sql"><summary>Query checked</summary><pre class="sql" tabindex="0">${hl(m.sql || "")}</pre></details>`;
  }
  function renderLog() {
    const log = $(".coach-log", root);
    log.innerHTML = room.msgs.map(msgHTML).join("");
    log.scrollTop = log.scrollHeight;
  }
  function addMsg(m, persist = true) {
    m.at = m.at || Date.now();
    room.msgs.push(m);
    const log = $(".coach-log", root);
    log.insertAdjacentHTML("beforeend", msgHTML(m, room.msgs.length - 1));
    log.scrollTop = log.scrollHeight;
    if (persist) { saveRoom(room); AI().persist(); }
    return log.lastElementChild;
  }
  function updateMsgEl(el, m) {
    const b = el.querySelector(".cm-body"); if (b) b.innerHTML = mdToHTML(m.t) || '<span class="typing"><i></i><i></i><i></i></span>';
    const log = $(".coach-log", root);
    if (log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTop = log.scrollHeight;
  }

  /* ---------------- AI state ---------------- */
  let gpuOK = null;
  function aiState() {
    if (ENGINE()) return "ready";
    if (gpuOK === false) return "none";
    const L = AI().llm;
    if (L.loadedId) return "ready";
    if (L.busy) return "loading";
    return "off";
  }
  async function updateStatus(text) {
    if (!root) return;
    if (gpuOK === null && !ENGINE()) { const g = await AI().gpu(); gpuOK = g.ok; }
    const st = aiState(), b = $(".coach-status", root), m = AI().llm.chosen();
    b.className = "coach-status " + st;
    b.innerHTML = text ? esc(text) : st === "ready" ? `<i></i>${esc(ENGINE() ? "Test model" : m.name)}` : st === "loading" ? `<i></i>Loading ${esc(m.name)}…` : st === "none" ? "<i></i>Offline coach" : offlineChosen ? "<i></i>Offline coach · set up AI" : "<i></i>Set up AI coach";
  }
  // load the model in the background if it's already downloaded
  async function prewarm() {
    if (ENGINE() || offlineChosen) return;
    const g = await AI().gpu(); gpuOK = g.ok;
    if (!g.ok) { updateStatus(); return; }
    const m = AI().llm.chosen();
    if (AI().llm.loadedId || AI().llm.busy) return updateStatus();
    if (await AI().llm.isCached(m)) loadLLM(m).catch(() => {});
    else updateStatus();
  }
  let loadPromise = null;
  function loadLLM(m, onProgress) {
    if (loadPromise) return loadPromise;
    updateStatus();
    loadPromise = AI().llm.load(m, (p) => { updateStatus(`${Math.round(p.progress * 100)}% ${m.name}`); onProgress && onProgress(p); })
      .then((x) => { loadPromise = null; updateStatus(); return x; }, (e) => { loadPromise = null; updateStatus(); throw e; });
    return loadPromise;
  }

  /* ---------------- sending ---------------- */
  async function send(text, opts = {}) {
    if (!cur) return false;
    if (busy || streaming) { toast("One moment: I'm still answering."); return false; }
    let intent = opts.intent || null;
    text = (text || "").trim();
    if (intent === "solution") return showSolution();
    lastAct = Date.now(); nudged = 0;
    if (intent === "quiz") {
      addMsg({ r: "user", t: CHIP_TEXT.quiz, intent });
      const q = quizQuestion(cur, room);
      addMsg({ r: "assistant", t: q.t, local: true, acts: q.acts });
      return;
    }
    if (intent === "bug") return bugStart();
    let sql = opts.sql || (text ? extractSQL(text) : "");
    if (!intent && room.mode !== "interviewer" && /\b(read|explain|narrate|walk\s+(me\s+)?through|translate)\b[^.?!]{0,30}\b(my|this|the)\s+(query|sql|code|statement)\b|\bwhat\s+does\s+(my|this)\s+(query|sql|code)\s+do\b/i.test(text)) intent = "read";
    if ((intent === "check" || intent === "perf" || intent === "read") && !sql) {
      sql = (LS.get("sqlm.try." + cur.id, "") || "").trim();
      if (!sql && intent === "perf") { const lc = lastCheckMsg(); if (lc) sql = lc.sql; }
      if (!sql) { addMsg({ r: "assistant", t: `There's no query to ${intent === "perf" ? "review" : intent === "read" ? "read" : "check"} yet. Write it in the **Try it** tab (or paste the SQL here), then press **${intent === "perf" ? "Performance review" : intent === "read" ? (room.mode === "talk" ? "Narrate my query" : "Read my query") : "Check my query"}** again.`, local: true, ui: true }, false); return; }
    }
    sql = window.SQLM_LAB.tidy(sql);     // curly quotes from a phone or a document
    if (intent === "read") {
      addMsg({ r: "user", t: text || CHIP_TEXT.read, intent });
      const lc = lastCheckMsg(), same = lc && lc.sql && lc.sql.trim().replace(/;\s*$/, "") === sql.trim().replace(/;\s*$/, "") && lc.check;
      const t = narrate(sql, cur, room.mode === "talk", same ? same.trace : null);
      addMsg({ r: "assistant", t: t || "I can only read SELECT queries step by step (not DDL/DML scripts). Press **Check my query** to run it instead.", local: true });
      return;
    }
    if (!text && !intent) return;
    // a question about a term ("what's a CTE?") outside the interview
    if (!intent && room.mode !== "interviewer" && !sql && isTermQ(text)) intent = "term";
    const voice = opts.via === "voice" && opts.voice && opts.voice.wpm ? opts.voice : undefined;
    addMsg({ r: "user", t: text || CHIP_TEXT[intent] || "Check my query.", via: opts.via || "text", intent, voice });
    // an answer to an open "spot the bug" puzzle is judged here, deterministically
    const bk = room.bug && CK() && CK().mutationKey(room.bug.id);
    if (room.bug && !intent && !sql && text && !isTermQ(text) && (!/\?\s*$/.test(text) || (bk && bk.test(text)))) {
      const r = bugJudge(room, text);
      addMsg({ r: "assistant", t: r.t, local: true, tables: r.tables, acts: r.acts });
      if (!room.bug) refreshProfile();
      return;
    }
    // "explain a term" with nothing specific: offer the common ones as buttons (no model needed)
    if (intent === "term" && !termsIn(text).length) {
      addMsg({ r: "assistant", t: offlineTerm(cur, ""), local: true, acts: TERM_ACTS.map((k) => ["term:" + k, gloss(k).n]) });
      return;
    }
    busy = true; setBusy(true);
    try {
      let check = null;
      const ctx = { voice };
      if (voice) {
        const f = Object.entries(voice.fillers || {}).map(([k, n]) => `"${k}" x${n}`).join(", ");
        ctx.extra = `VOICE STATS (the learner SPOKE this message): ${voice.sec} s, ${voice.wpm} words/min, filler words: ${f || "none"}. ${room.mode === "talk" ? "End with one line of delivery feedback (aim for 120-160 words/min, fewer fillers)." : "Mention delivery in one line only if the pace is outside 100-175 words/min or there are 3+ filler words."}`;
      }
      if (intent === "explain") {
        try { ctx.exp = await AI().check({ op: "expected", seed: SEEDS[cur.id], refs: refsPG(cur) }); } catch (e) { ctx.exp = null; }
        const r = ctx.exp && ctx.exp.result;
        if (r) {
          ctx.tables = [{ title: "Expected output on the sample data", ...r }];
          ctx.extra = `EXPECTED OUTPUT on the sample data (${r.cols.join(", ")}):\n${r.rows.map((x) => "(" + x.join(", ") + ")").join("\n")}${r.more ? `\n(+${r.more} more)` : ""}\nTABLES IN FULL:\n${schemaText(cur, 8)}`;
        }
      }
      if (intent === "term") {
        const g = termsIn(text).slice(0, 3);
        if (g.length) ctx.extra = "DEFINITIONS (ground your answer in these):\n" + g.map((x) => `${x.n}: ${x.d} Example: ${x.x} Tip: ${x.t}`).join("\n");
      }
      if (sql) {
        const seed = SEEDS[cur.id];
        const el = addMsg({ r: "assistant", t: "Running your query on PostgreSQL with the sample data and edge cases…", local: true }, false);
        try {
          check = await AI().check({ id: cur.id, sql, refs: refsPG(cur), seed, task: cur.task, dialect: dialectOf(cur) });
        } catch (e) { check = { ran: false, error: "The checker couldn't start: " + e.message, lint: [], facts: "" }; }
        el.remove(); room.msgs.pop();
        const n = room.msgs.filter((x) => x.r === "check").length + 1;
        const prevFix = (lastCheckMsg() || {}).fix;
        const cmsg = { r: "check", sql, check: slimCheck(check), facts: check.facts || "", perfFacts: check.perfFacts || "", n, pid: cur.id, showPerf: intent === "perf" || undefined };
        addMsg(cmsg);
        // search single-token edits of their query that pass every test
        if (check.ran && !check.ok && !check.error && !check.timeout && seed) {
          let fx = null;
          try { fx = await AI().check({ op: "fix", id: cur.id, sql, refs: refsPG(cur), seed, dialect: dialectOf(cur) }, 15000); } catch (e) { fx = null; }
          if (fx && fx.fix) {
            cmsg.fix = fx.fix;
            const fnote = fixNote(fx.fix, prevFix);
            addMsg({ r: "assistant", t: fnote.t, local: true, acts: fnote.acts && fnote.acts.map(([k, t]) => [`${k}:${room.msgs.indexOf(cmsg)}`, t]) });
          }
        }
        if (room.bug && check.ok && similarity(sql, room.bug.sql || "") >= 0.7) {
          const r = bugReveal(room, room.bug, "fixed");
          addMsg({ r: "assistant", t: r.t, local: true, tables: r.tables });
          refreshProfile();
          return;
        }
        const cn = challengeNote(room, check, sql);
        if (cn) addMsg({ r: "assistant", t: cn, local: true });
        if (check.ok && room.msgs.filter((m) => m.r === "check" && m.check && m.check.ok).length === 1) {
          const nx = nextNote(cur);
          if (nx) addMsg({ r: "assistant", t: nx.t, local: true, ui: true, acts: nx.acts });
        }
      }
      if (check) await refreshProfile().catch(() => null);
      await reply(text, intent, check, ctx);
    } finally { busy = false; setBusy(false); }
  }
  // "Spot the bug": the reference with one verified bug in it
  const bugCache = {};
  async function bugStart() {
    if (practiceLocked(cur) && !room.msgs.some((m) => m.r === "check" && m.check && m.check.ok)
      && !(await confirmDialog("Practice mode is on", "The puzzle is the solution with one small bug in it, so it gives most of the answer away. Solve the problem first, or show it anyway?", "Show the puzzle", "Not yet"))) return;
    addMsg({ r: "user", t: CHIP_TEXT.bug, intent: "bug" });
    busy = true; setBusy(true);
    const el = addMsg({ r: "assistant", t: "Planting a bug and testing it on the edge-case data…", local: true }, false);
    try {
      if (!bugCache[cur.id]) {
        const r = await AI().check({ op: "bugs", id: cur.id, refs: refsPG(cur), seed: SEEDS[cur.id], task: cur.task }, 45000);
        if (r && r.timeout) throw new Error("testing the puzzles took too long. Try again in a moment");
        bugCache[cur.id] = r;
      }
    } catch (e) { bugCache[cur.id] = null; el.remove(); room.msgs.pop(); addMsg({ r: "assistant", t: "I couldn't build a puzzle: " + e.message, local: true, ui: true }); busy = false; setBusy(false); return; }
    el.remove(); room.msgs.pop();
    busy = false; setBusy(false);
    const all = (bugCache[cur.id] && bugCache[cur.id].list) || [];
    if (!all.length) { addMsg({ r: "assistant", t: "This problem's solution doesn't have a spot where one small change breaks it on the test data, so there's no puzzle here. Try **Edge cases to test** or **Solve it another way** instead.", local: true }); return; }
    let left = all.filter((b) => !(room.bugsDone || []).includes(b.id));
    let again = false;
    if (!left.length) { room.bugsDone = []; left = all; again = true; }
    // experts get the subtle ones (the sample data still passes) first
    const b = lvl() === "expert" ? left[0] : left.find((x) => !x.subtle) || left[0];
    room.bug = { id: b.id, what: b.what, breaks: b.breaks, example: b.example, subtle: b.subtle, sql: b.sql, tries: 0 };
    addMsg({ r: "assistant", local: true, acts: [["bug:reveal", "Show me the bug"]], t: `**Spot the bug.** This query${dialectOf(cur) !== "postgres" ? " (in PostgreSQL)" : ""} is *almost* right: one small change breaks it${b.subtle ? ", and it still gives the right answer on the sample data" : ""}.\n\`\`\`sql\n${b.sql}\n\`\`\`\n**What's wrong, and what data would expose it?** Answer in a sentence, or paste the fixed query and I'll check it. ${again ? `(You've seen every puzzle for this problem${all.length > 1 ? "; starting over" : ": this is the same one again, so try explaining it out loud"}.)` : `(${left.length} puzzle${left.length > 1 ? "s" : ""} left for this problem.)`}` });
  }
  const slimCheck = (c) => ({
    ran: c.ran, ok: c.ok, error: c.error, errorHelp: c.errorHelp, timeout: c.timeout, colsNote: c.colsNote, orderNote: c.orderNote,
    base: c.base ? { ok: c.base.ok, mineRows: c.base.mineRows, expRows: c.base.expRows, missing: c.base.missing, missingN: c.base.missingN, extra: c.base.extra, extraN: c.base.extraN, mine: c.base.mine, expect: c.base.expect } : null,
    variants: c.variants, lint: c.lint, shim: c.shim, dialect: c.dialect, divDiffers: c.divDiffers, confidence: c.confidence, ms: c.ms, note: c.note,
    example: c.example, journey: c.journey, extraTrace: c.extraTrace, valueDiff: c.valueDiff, trace: c.trace, plan: c.plan, perf: c.perf, indexes: c.indexes, tech: c.tech, ranSql: c.ranSql,
  });

  async function reply(text, intent, check, ctx = {}) {
    // hints escalate one level per request
    let aiIntent = intent;
    if (intent === "iv-start") { room.ivStart = Date.now(); room.ivEnd = null; }
    if (intent === "iv-score" && room.ivStart && !room.ivEnd) room.ivEnd = Date.now();
    // the clock also starts on the first message of an interview the learner just begins talking in
    if (room.mode === "interviewer" && !room.ivStart && intent !== "iv-score") { room.ivStart = Date.now(); room.ivEnd = null; tickClock(); }
    if (intent === "iv-score" || intent === "score") { recordScore(cur, room); refreshProfile(); }
    tickClock();
    if (!intent && room.mode === "coach" && text) aiIntent = "approach";
    // deterministic tools: the coach decides, the model (if any) only presents it
    if (intent === "alt") {
      const t = offlineAlt(cur, room);
      if (aiState() !== "ready") { addMsg({ r: "assistant", t, local: true }); return speak(t); }
      ctx.extra = (ctx.extra ? ctx.extra + "\n" : "") + "CHALLENGE (present this; don't change it):\n" + t;
    }
    const st = aiState();
    if (st !== "ready" && st !== "loading" && st !== "none" && !offlineChosen && !askedDownload) {
      askedDownload = true;
      await modelDialog({ fromSend: true }); // "loaded" falls through to the AI reply below
    }
    if (aiState() === "loading") {
      const el = addMsg({ r: "assistant", t: "Loading the AI model…", local: true }, false);
      try { await loadPromise; } catch (e) { /* falls back below */ }
      el.remove(); room.msgs.pop();
    }
    if (aiState() === "ready") {
      if (intent === "hint") {
        room.hint = (room.hint || 0) + 1;
        aiIntent = "hint" + Math.min(room.hint, 4);
        if (room.hint >= 4) {
          const sk = CK() && CK().skeleton(refSQL(cur, dialectOf(cur)));
          if (sk) ctx.extra = (ctx.extra ? ctx.extra + "\n" : "") + "SKELETON:\n" + sk; else aiIntent = "hint3";
        }
      }
      return aiReply(aiIntent, ctx);
    }
    // offline
    const t = offlineReply(cur, room, text, intent, check, ctx);
    addMsg({ r: "assistant", t, offline: true, tables: ctx.tables });
    speak(t);
  }
  let streaming = false;
  async function aiReply(intent, ctx = {}) {
    const msgs = buildMessages(cur, room, intent, ctx.extra); // before the empty reply bubble exists
    const m = { r: "assistant", t: "", tables: ctx.tables };
    const el = addMsg(m, false);
    updateMsgEl(el, m);
    streaming = true; setBusy(true);
    const eng = ENGINE() || AI().llm;
    let raf = 0;
    try {
      const asked = lastUserText();
      const final = await eng.chat(msgs, { onToken: (t) => { m.t = guardSpoilers(cur, t, intent, asked); if (!raf) raf = requestAnimationFrame(() => { raf = 0; updateMsgEl(el, m); }); } });
      m.t = guardSpoilers(cur, final || m.t || "(no reply)", intent, asked);
    } catch (e) {
      if (/^hint/.test(intent || "")) room.hint = Math.max(0, (room.hint || 1) - 1); // offlineHint counts it again
      m.t = (m.t ? m.t + "\n\n" : "") + `_The model stopped: ${e.message}. Switching to the offline coach for this reply._\n\n` + offlineReply(cur, room, lastUserText(), intent && intent.replace(/\d$/, ""), lastCheck(), ctx);
      m.offline = true;
      updateStatus();
    } finally {
      streaming = false;
      cancelAnimationFrame(raf);
      updateMsgEl(el, m);
      saveRoom(room);
      speak(m.t);
    }
  }
  // Hints first: if the model writes (nearly) the whole reference solution
  // without being asked, fold that code block behind a "show it anyway?".
  const sqlWords = (q) => new Set((String(q).toLowerCase().replace(/--[^\n]*/g, " ").match(/[a-z_][a-z0-9_]*|\d+|'[^']*'|[<>=!]+/g) || []));
  function similarity(a, b) {
    const A = sqlWords(a), B = sqlWords(b);
    if (!A.size || !B.size) return 0;
    let n = 0; A.forEach((w) => B.has(w) && n++);
    return n / Math.max(A.size, B.size);
  }
  function guardSpoilers(p, t, intent, asked) {
    if (intent === "solution" || /\b(solution|answer|full (query|sql)|show me the (query|sql))\b/i.test(asked || "")) return t;
    const refs = [];
    Object.values(SOL[p.id] || {}).forEach((list) => (list || []).forEach((x) => refs.push(x.sql)));
    if (p.sql) refs.push(p.sql);
    // the learner's own queries aren't spoilers, even when they're right
    const mine = room.msgs.filter((x) => x.r === "check").map((x) => x.sql);
    return t.replace(/```[ \t]*(\w+)?[ \t]*\n([\s\S]*?)\n?[ \t]*```/g, (m, lang, code) =>
      lang !== "eg" && refs.some((r) => similarity(code, r) >= 0.8) && !mine.some((q) => similarity(code, q) >= 0.8) ? "```spoiler\n" + code + "\n```" : m);
  }
  const lastUserText = () => { for (let i = room.msgs.length - 1; i >= 0; i--) if (room.msgs[i].r === "user") return room.msgs[i].t; return ""; };
  const lastCheckMsg = () => { for (let i = room.msgs.length - 1; i >= 0; i--) if (room.msgs[i].r === "check") return room.msgs[i]; return null; };
  const lastCheck = () => { const m = lastCheckMsg(); return m ? m.check : null; };

  async function showSolution() {
    if (practiceLocked(cur) && !(await confirmDialog("Practice mode is on", "This shows the full solution. Try a hint first, or show it anyway?", "Show solution", "Give me a hint"))) return send("", { intent: "hint" });
    const d = dialectOf(cur), sols = (SOL[cur.id] && SOL[cur.id][d]) || [{ label: "Solution", sql: cur.sql }];
    addMsg({ r: "user", t: "Show me the solution.", intent: "solution" });
    const t = `**Solution (${d === "mysql" ? "MySQL" : d === "sqlserver" ? "SQL Server" : "PostgreSQL"}):**\n\`\`\`sql\n${sols[0].sql}\n\`\`\`\n**Why it works:** ${cur.idea}\n\nNow close this, wait a minute, and rewrite it from memory while explaining each clause out loud.`;
    addMsg({ r: "assistant", t, local: true, offline: false });
  }

  function setBusy(on) {
    const s = $(".coach-send", root);
    if (streaming) { s.innerHTML = ICON.stop; s.setAttribute("aria-label", "Stop generating"); s.classList.add("stop"); s.type = "button"; s.dataset.c = "stop"; }
    else { s.innerHTML = ICON.send; s.setAttribute("aria-label", "Send"); s.classList.remove("stop"); s.type = "submit"; delete s.dataset.c; }
    s.disabled = on && !streaming;
    root.querySelectorAll(".cchip").forEach((b) => { b.disabled = on; });
  }

  /* ---------------- speech output ---------------- */
  function speak(t) {
    if (!speakOn || !window.speechSynthesis) return;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(plain(t).slice(0, 1500)); u.rate = 1.05; speechSynthesis.speak(u); } catch (e) { /* no voices */ }
  }

  /* ---------------- voice input ---------------- */
  async function micToggle() {
    if (rec) return stopRec();
    if (!(window.MediaRecorder && navigator.mediaDevices)) return toast("This browser can't record audio.");
    const A = AI().asr, m = A.chosen();
    if (A.loadedId !== m.id) {
      if (!(await A.isCached(m))) { const ok = await voiceDialog(); if (!ok) return; }
      else {
        micState("loading");
        try { await A.load(m); } catch (e) { micState(""); return toast("Couldn't load the speech model: " + e.message); }
      }
    }
    try {
      rec = await AI().record({ onAuto: () => stopRec() });
    } catch (e) {
      micState("");
      return toast(/denied|NotAllowed|Permission/i.test(e.name + e.message) ? "Microphone blocked. Allow it from the address bar's site settings." : "Couldn't start the microphone: " + e.message);
    }
    micState("rec"); lastAct = Date.now();
    const meter = $(".rec-meter i", root), t = $(".rec-t", root);
    recTimer = setInterval(() => {
      if (!rec) return;
      meter.style.transform = `scaleX(${rec.level().toFixed(2)})`;
      const s = Math.floor((Date.now() - rec.started) / 1000);
      t.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    }, 80);
  }
  async function stopRec() {
    if (!rec) return;
    const r = rec; rec = null; clearInterval(recTimer);
    micState("busy");
    try {
      const audio = await r.stop();
      const text = await AI().asr.transcribe(audio);
      micState("");
      lastAct = Date.now(); nudged = 0;
      if (!text.trim()) return toast("Didn't catch that. Try again a bit closer to the mic.");
      const ta = $("#coach-input", root);
      const wasVoice = ta.dataset.via === "voice";
      ta.value = (ta.value.trim() ? ta.value.trim() + " " : "") + text.trim();
      ta.dataset.via = "voice";
      // speaking time and the spoken words, for pace and filler-word feedback
      ta.dataset.vsec = String((wasVoice ? +ta.dataset.vsec || 0 : 0) + (audio && audio.length ? audio.length / 16000 : 0));
      ta.dataset.vtext = (wasVoice ? (ta.dataset.vtext || "") + " " : "") + text.trim();
      if (autoSend && !busy && !streaming) { const v = ta.value, vo = voiceStats(ta.dataset.vtext, +ta.dataset.vsec); ta.value = ""; clearVia(ta); send(v, { via: "voice", voice: vo }); } else { ta.focus(); autosize(ta); }
    } catch (e) { micState(""); toast("Transcription failed: " + e.message); }
  }
  const clearVia = (ta) => { delete ta.dataset.via; delete ta.dataset.vsec; delete ta.dataset.vtext; };
  function cancelRec() { if (!rec) return; rec.cancel(); rec = null; clearInterval(recTimer); micState(""); }
  function micState(s) {
    const b = $(".coach-mic", root), bar = $(".coach-rec", root);
    b.classList.toggle("rec", s === "rec"); b.classList.toggle("busy", s === "busy" || s === "loading");
    b.setAttribute("aria-pressed", String(s === "rec"));
    bar.hidden = !s;
    bar.classList.toggle("busy", s !== "rec");
    $(".rec-msg", bar).textContent = s === "rec" ? "Listening… click the mic or press Ctrl/⌘+M to stop · Esc cancels" : s === "loading" ? "Loading the speech model…" : "Transcribing on your device…";
    if (s !== "rec") { $(".rec-t", bar).textContent = ""; }
  }

  /* ---------------- dialogs (download pop-ups) ---------------- */
  function dialog(html, { label, wide }) {
    const prev = document.activeElement;
    const wrap = document.createElement("div");
    wrap.className = "cdlg-wrap";
    wrap.innerHTML = `<div class="cdlg${wide ? " wide" : ""}" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</div>`;
    document.body.appendChild(wrap);
    const d = wrap.firstElementChild;
    const focusables = () => [...d.querySelectorAll("button:not([disabled]), input:not([disabled]), a[href]")];
    d.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); d.dispatchEvent(new CustomEvent("cancel")); }
      if (e.key === "Tab") {
        const f = focusables(); if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
    setTimeout(() => { const f = d.querySelector("[data-primary]") || focusables()[0]; f && f.focus(); }, 20);
    return { el: d, close() { wrap.remove(); if (prev && prev.focus) prev.focus(); } };
  }
  function confirmDialog(title, text, yes, no) {
    return new Promise((res) => {
      const D = dialog(`<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="cdlg-act"><button type="button" class="btn primary" data-primary data-a="y">${esc(yes)}</button><button type="button" class="btn" data-a="n">${esc(no)}</button></div>`, { label: title });
      D.el.addEventListener("click", (e) => { const a = e.target.closest("[data-a]"); if (a) { D.close(); res(a.dataset.a === "y"); } });
      D.el.addEventListener("cancel", () => { D.close(); res(false); });
    });
  }
  const fmtGB = (b) => (b / 1e9 >= 1 ? (b / 1e9).toFixed(1) + " GB" : Math.round(b / 1e6) + " MB");

  async function modelDialog({ fromSend } = {}) {
    const A = AI(), g = await A.gpu(), st = await A.storage();
    const models = A.llm.MODELS, chosen = A.llm.chosen();
    const cached = await Promise.all(models.map((m) => (g.ok ? A.llm.isCached(m) : false)));
    const free = st.quota ? st.quota - st.usage : 0;
    return new Promise((resolve) => {
      const D = dialog(`
        <h3>AI coach on your device</h3>
        <p class="cdlg-sub">The model runs entirely in this browser on your GPU. It's downloaded once and kept in the browser's storage; nothing you say or type leaves your device.</p>
        <div class="cdlg-gpu ${g.ok ? "ok" : "bad"}">${g.ok ? `✓ WebGPU ready${g.vendor ? ` · ${esc(g.vendor)} ${esc(g.arch)}` : ""}${g.f16 === false ? " · using f32 weights" : ""}` : "✗ " + esc(g.reason)}</div>
        ${g.ok ? `<fieldset class="cdlg-models"><legend class="sr-only">Model</legend>${models.map((m, i) => `
          <label class="cdlg-model"><input type="radio" name="cm" value="${m.id}" ${m.id === chosen.id ? "checked" : ""}>
            <span class="cdm-main"><b>${esc(m.label)}</b> · ${esc(m.name)} <span class="cdm-size">${cached[i] ? "✓ downloaded" : m.gb.toFixed(1) + " GB"}</span><span class="cdm-note">${esc(m.note)} Needs ~${m.vram} GB GPU memory.</span></span>
            ${cached[i] ? `<button type="button" class="btn small ghost" data-rm="${m.id}">Remove</button>` : ""}
          </label>`).join("")}</fieldset>
          <div class="cdlg-meta">${free ? `Free browser storage: about ${fmtGB(free)}.` : ""} ${st.persisted ? "Storage is marked persistent." : ""}</div>` : `<p>You can still use the <b>offline coach</b>: it checks your query on real PostgreSQL with generated edge cases, gives hints, runs mock interviews and talk-track scripts. Voice input works too.</p>`}
        <div class="cdlg-prog" hidden><div class="bar"><i></i></div><div class="txt"></div></div>
        <div class="cdlg-err" role="alert" hidden></div>
        <div class="cdlg-act">
          ${g.ok ? `<button type="button" class="btn primary" data-primary data-a="go"></button>` : ""}
          <button type="button" class="btn" data-a="offline">${g.ok ? "Use offline coach for now" : "OK"}</button>
        </div>`, { label: "AI coach setup" });
      const d = D.el;
      const sel = () => models.find((m) => m.id === (d.querySelector('input[name="cm"]:checked') || {}).value) || chosen;
      const go = d.querySelector('[data-a="go"]');
      const label = () => { if (!go) return; const m = sel(), i = models.indexOf(m); go.textContent = cached[i] ? `Start ${m.name}` : `Download & start (${m.gb.toFixed(1)} GB)`; };
      label();
      d.addEventListener("change", label);
      let done = false;
      const finish = (v) => { if (done) return; done = true; D.close(); resolve(v); };
      d.addEventListener("cancel", () => { if (!d.classList.contains("loading")) finish("cancel"); });
      d.addEventListener("click", async (e) => {
        const rm = e.target.closest("[data-rm]");
        if (rm) {
          e.preventDefault();
          const m = models.find((x) => x.id === rm.dataset.rm);
          rm.disabled = true; rm.textContent = "Removing…";
          try { await A.llm.remove(m); cached[models.indexOf(m)] = false; rm.closest(".cdlg-model").querySelector(".cdm-size").textContent = m.gb.toFixed(1) + " GB"; rm.remove(); label(); updateStatus(); }
          catch (x) { rm.textContent = "Failed"; }
          return;
        }
        const a = e.target.closest("[data-a]"); if (!a) return;
        if (a.dataset.a === "offline") { offlineChosen = true; updateStatus(); return finish("offline"); }
        if (a.dataset.a === "go") {
          const m = sel(); A.llm.choose(m.id);
          d.classList.add("loading"); go.disabled = true;
          d.querySelectorAll("input").forEach((x) => { x.disabled = true; });
          const pr = d.querySelector(".cdlg-prog"), bar = pr.querySelector("i"), txt = pr.querySelector(".txt"), err = d.querySelector(".cdlg-err");
          pr.hidden = false; err.hidden = true;
          await A.persist();
          try {
            if (A.llm.loadedId && !A.llm.loadedId.startsWith(m.id + "-")) await A.llm.unload();
            await loadLLM(m, (p) => { bar.style.width = (p.progress * 100).toFixed(1) + "%"; txt.textContent = p.text.replace(/\[.*?\]\s*/, ""); });
            offlineChosen = false;
            finish("loaded");
            toast(`${m.name} is ready`);
          } catch (x) {
            d.classList.remove("loading"); go.disabled = false;
            d.querySelectorAll("input").forEach((y) => { y.disabled = false; });
            err.hidden = false; err.textContent = x.message;
          }
        }
      });
      if (fromSend) d.querySelector(".cdlg-sub").insertAdjacentHTML("afterbegin", "<b>Want AI feedback on this?</b> ");
    });
  }
  async function voiceDialog() {
    const A = AI().asr, models = A.MODELS, chosen = A.chosen();
    const cached = await Promise.all(models.map((m) => A.isCached(m)));
    return new Promise((resolve) => {
      const D = dialog(`
        <h3>Talk instead of typing</h3>
        <p class="cdlg-sub">Speech is turned into text by Whisper running in this browser. The model downloads once; your voice never leaves your device. You'll be asked for microphone access.</p>
        <fieldset class="cdlg-models"><legend class="sr-only">Speech model</legend>${models.map((m, i) => `
          <label class="cdlg-model"><input type="radio" name="vm" value="${m.id}" ${m.id === chosen.id ? "checked" : ""}>
            <span class="cdm-main"><b>${esc(m.label)}</b> · ${esc(m.name)} <span class="cdm-size">${cached[i] ? "✓ downloaded" : m.mb + " MB"}</span><span class="cdm-note">${esc(m.note)}</span></span>
            ${cached[i] ? `<button type="button" class="btn small ghost" data-rm="${m.id}">Remove</button>` : ""}
          </label>`).join("")}</fieldset>
        <div class="cdlg-prog" hidden><div class="bar"><i></i></div><div class="txt"></div></div>
        <div class="cdlg-err" role="alert" hidden></div>
        <div class="cdlg-act"><button type="button" class="btn primary" data-primary data-a="go"></button><button type="button" class="btn" data-a="cancel">Not now</button></div>`, { label: "Voice input setup" });
      const d = D.el, go = d.querySelector('[data-a="go"]');
      const sel = () => models.find((m) => m.id === (d.querySelector('input[name="vm"]:checked') || {}).value) || chosen;
      const label = () => { const m = sel(), i = models.indexOf(m); go.textContent = cached[i] ? "Start talking" : `Download (${m.mb} MB) & start`; };
      label(); d.addEventListener("change", label);
      let done = false;
      const finish = (v) => { if (done) return; done = true; D.close(); resolve(v); };
      d.addEventListener("cancel", () => { if (!d.classList.contains("loading")) finish(false); });
      d.addEventListener("click", async (e) => {
        const rm = e.target.closest("[data-rm]");
        if (rm) { e.preventDefault(); const m = models.find((x) => x.id === rm.dataset.rm); rm.disabled = true; try { await A.remove(m); cached[models.indexOf(m)] = false; rm.closest(".cdlg-model").querySelector(".cdm-size").textContent = m.mb + " MB"; rm.remove(); label(); } catch (x) { rm.textContent = "Failed"; } return; }
        const a = e.target.closest("[data-a]"); if (!a) return;
        if (a.dataset.a === "cancel") return finish(false);
        const m = sel(); A.choose(m.id);
        d.classList.add("loading"); go.disabled = true;
        const pr = d.querySelector(".cdlg-prog"), bar = pr.querySelector("i"), txt = pr.querySelector(".txt"), err = d.querySelector(".cdlg-err");
        pr.hidden = false; err.hidden = true; txt.textContent = "Starting…";
        await AI().persist();
        try {
          await A.load(m, (p) => { bar.style.width = (p.progress * 100).toFixed(1) + "%"; txt.textContent = p.text; });
          finish(true);
        } catch (x) { d.classList.remove("loading"); go.disabled = false; err.hidden = false; err.textContent = "Download failed: " + x.message; }
      });
    });
  }
  // the step-through visualizer, on the learner's own query
  function stepsDialog(sql) {
    const D = dialog(`<h3>Your query, step by step</h3><p class="cdlg-sub">Run on the sample data, in the order PostgreSQL runs it. Use the chips or ◀ ▶ to move between steps.</p><div class="cdlg-steps"></div><div class="cdlg-act"><button type="button" class="btn" data-primary data-a="x">Close</button></div>`, { label: "Your query step by step", wide: true });
    const host = D.el.querySelector(".cdlg-steps");
    try { window.SQLM_STEPS.mount(host, cur, sql, SEEDS[cur.id]); } catch (e) { host.innerHTML = `<div class="lab-err">${esc(e.message || e)}</div>`; }
    D.el.addEventListener("cancel", () => D.close());
    D.el.addEventListener("click", (e) => { if (e.target.closest('[data-a="x"]')) D.close(); });
  }
  async function roomsDialog() {
    const rooms = (await allRooms()).filter((r) => r.msgs && r.msgs.some((m) => m.r === "user")).sort((a, b) => b.updated - a.updated);
    const BY = (APP().BY_ID) || {};
    const D = dialog(`<h3>Chat rooms</h3>
      ${rooms.length ? `<ul class="cdlg-rooms">${rooms.map((r) => { const p = BY[r.id]; return p ? `<li><button type="button" class="linklike" data-open="${esc(r.id)}">${esc(p.week + "." + p.idx + " " + p.title)}</button> <span class="muted">${r.msgs.filter((m) => m.r === "user").length} messages · ${new Date(r.updated).toLocaleDateString()}</span></li>` : ""; }).join("")}</ul>` : "<p>No conversations yet.</p>"}
      <p class="cdlg-sub">Rooms are stored in this browser (IndexedDB) and stay until you clear this site's data.</p>
      <div class="cdlg-act"><button type="button" class="btn" data-primary data-a="x">Close</button></div>`, { label: "Chat rooms" });
    D.el.addEventListener("cancel", () => D.close());
    D.el.addEventListener("click", (e) => {
      const o = e.target.closest("[data-open]");
      if (o) { D.close(); const p = BY[o.dataset.open]; if (p) open(p); return; }
      if (e.target.closest("[data-a]")) D.close();
    });
  }

  async function profileDialog() {
    const P = await refreshProfile(), BY = (APP().BY_ID) || {};
    const name = (id) => { const p = BY[id]; return p ? `${p.week}.${p.idx} ${p.title}` : id; };
    const link = (id) => BY[id] ? `<button type="button" class="linklike" data-open="${esc(id)}">${esc(name(id))}</button>` : "";
    const pct = (a, b) => (b ? Math.round((100 * a) / b) + "%" : "–");
    const D = dialog(`<h3>My progress & weak spots</h3>
      <p class="cdlg-sub">From every chat room in this browser: your query checks, hints, quizzes and bug hunts.</p>
      <div class="cprof-stats">
        <div><b>${P.tried}</b><span>problems checked</span></div>
        <div><b>${P.solved}</b><span>solved</span></div>
        <div><b>${pct(P.firstTry, P.tried)}</b><span>right on the first check</span></div>
        <div><b>${P.hints}</b><span>hints used</span></div>
        ${P.bugs.t ? `<div><b>${P.bugs.r}/${P.bugs.t}</b><span>bugs spotted</span></div>` : ""}
        ${P.quiz.t ? `<div><b>${P.quiz.r}/${P.quiz.t}</b><span>quiz answers right</span></div>` : ""}
      </div>
      ${P.top.length ? `<h4>What trips you up most</h4><ul class="cprof-weak">${P.top.slice(0, 6).map((w) => `<li><b>${inlineMD(WEAK[w.k][0])}</b> <span class="muted">in ${w.n} problem${w.n > 1 ? "s" : ""}</span><div>${inlineMD(WEAK[w.k][1])}</div><div class="cprof-links">${w.ids.slice(0, 6).map(link).join(" · ")}</div>${(() => { const d = drillFor(w.k, w.ids); return d ? `<div class="cprof-drill">Practise it: <button type="button" class="btn small" data-open="${esc(d.id)}">${esc(`${d.week}.${d.idx} ${d.title}`)}</button></div>` : ""; })()}</li>`).join("")}</ul>` : `<p>${P.tried ? "No repeated weak spots yet: nice." : "Check a few queries with the coach and your weak spots will show up here."}</p>`}
      ${P.due.length ? `<h4>Due for review</h4><p class="cdlg-sub">Solved before: re-solve these from memory today. Spacing reviews out (1, 3, 7, 14, 30 days) is what makes a pattern stick.</p><ul class="cdlg-rooms">${P.due.slice(0, 10).map((d) => `<li>${link(d.id)} <span class="muted">solved ${d.ago} day${d.ago === 1 ? "" : "s"} ago · review ${d.reps}</span></li>`).join("")}</ul>` : ""}
      ${P.rubric ? `<h4>Interview scores</h4><ul class="cprof-rub">${Object.entries(P.rubric.now).map(([k, v]) => { const t = P.rubric.trend; const f = t && t.from[k], to = t && t.to[k]; return `<li><span class="rk">${esc(k)}</span><span class="rbar" role="img" aria-label="${v} out of 5"><i style="width:${(v / 5) * 100}%"></i></span><b>${v}</b>${f != null && to != null && f !== to ? `<span class="muted">${f} → ${to}</span>` : ""}</li>`; }).join("")}</ul>${P.rubric.weakest ? `<p><b>Work on:</b> ${esc((RUBRIC.find((x) => x[0] === P.rubric.weakest.k) || [0, "Delivery: aim for 120–160 words a minute and swap filler words for a short pause."])[1])}</p>` : ""}<p class="cdlg-sub">Bars: your latest score on each problem (out of 5). Arrows: your first 3 scored sessions → your last 3. From ${P.rubric.n} session${P.rubric.n > 1 ? "s" : ""} of Score me / Score my explanation, estimated from what you said and checked.</p>` : ""}
      ${P.revisit.length ? `<h4>Worth another go</h4><ul class="cdlg-rooms">${P.revisit.slice(0, 10).map((r) => `<li>${link(r.id)} <span class="muted">${esc(r.why)}</span></li>`).join("")}</ul>` : ""}
      <div class="cdlg-act"><button type="button" class="btn" data-primary data-a="x">Close</button></div>`, { label: "My progress and weak spots", wide: true });
    D.el.addEventListener("cancel", () => D.close());
    D.el.addEventListener("click", (e) => {
      const o = e.target.closest("[data-open]");
      if (o) { D.close(); const p = BY[o.dataset.open]; if (p) open(p); return; }
      if (e.target.closest("[data-a]")) D.close();
    });
  }

  /* ---------------- interview clock + silence nudge ---------------- */
  let lastAct = Date.now(), nudged = 0, clockT = 0;
  const fmtT = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const NUDGES = [
    "**Interviewer:** You've gone quiet. Talk me through what you're thinking right now, even if it isn't finished.",
    "**Interviewer:** Where are you at? Tell me which part you're working on and what's blocking you.",
    "**Interviewer:** Let's keep moving. If you're stuck, tell me the simplest version you could write first.",
  ];
  function tickClock() {
    if (!root || root.hidden || !room) return;
    const el = $(".coach-timer", root);
    const on = room.mode === "interviewer" && room.ivStart;
    el.hidden = !on;
    if (!on) return;
    const ok = room.msgs.find((m) => m.r === "check" && m.at >= room.ivStart && m.check && m.check.ok);
    const end = (ok && ok.at) || room.ivEnd, t = (TARGET_MIN[cur.diff] || 12) * 60000, ms = (end || Date.now()) - room.ivStart;
    el.textContent = `${ok ? "✓ " : "⏱ "}${fmtT(ms)} / ${fmtT(t)}`;
    el.classList.toggle("warn", ms >= 0.75 * t && ms < t);
    el.classList.toggle("over", ms >= t);
    el.classList.toggle("done", !!end);
    el.title = end ? (ok ? "Time to a correct query" : "Interview ended") : `Target for a ${cur.diff} problem: ${TARGET_MIN[cur.diff] || 12} min`;
    // nudge after a silence, as an interviewer would (at most 3 per interview)
    const quiet = window.SQLM_COACH_NUDGE_MS || (lvl() === "expert" ? 75000 : 120000);
    if (!end && !busy && !streaming && !rec && document.visibilityState === "visible" && nudged < 3 && Date.now() - lastAct > quiet * (nudged + 1)) {
      addMsg({ r: "assistant", local: true, ui: true, t: NUDGES[nudged] + (nudged === 0 ? "\n\n_Coach tip: silence is what interviewers flag most. Say what you're trying, even \"I'm deciding between a JOIN and a subquery\"._" : "") }, false);
      nudged++;
    }
  }

  /* ---------------- misc actions ---------------- */
  function toast(m) { if (APP().toast) APP().toast(m); }
  const mdTable = (t) => !t || !t.cols ? "" : [`| ${t.cols.join(" | ")} |`, `| ${t.cols.map(() => "---").join(" | ")} |`, ...t.rows.map((r) => `| ${r.map((v) => (v === null ? "NULL" : String(v).replace(/\|/g, "\\|"))).join(" | ")} |`)].join("\n") + (t.more ? `\n\n(+${t.more} more rows)` : "");
  function exportRoom() {
    const lines = [`# Coach chat: ${cur.title}`, `_${cur.platform} · ${cur.diff} · level: ${lvl()} · exported ${new Date().toLocaleString()}_`, "", statsLine(cur, room).replace(/\n/g, " "), ""];
    room.msgs.forEach((m) => {
      if (m.ui) return;
      if (m.r === "check") {
        lines.push(`**Query check #${m.n || "?"}:** ${m.check && m.check.ok ? "correct" : "issues found"}\n\n\`\`\`sql\n${m.sql}\n\`\`\`\n${(m.facts || "").split("\n").map((x) => "> " + x).join("\n")}`);
        const b = m.check && m.check.base;
        if (b && b.mine && !b.ok) lines.push(`\nYours:\n\n${mdTable(b.mine)}\n\nExpected:\n\n${mdTable(b.expect)}`);
      } else {
        lines.push(`**${m.r === "user" ? "You" : "Coach"}:** ${m.t}`);
        (m.tables || []).forEach((t) => lines.push(`\n${t.title ? t.title + ":\n\n" : ""}${mdTable(t)}`));
      }
      lines.push("");
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/markdown" }));
    a.download = `coach-${cur.id}.md`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function clearRoom() {
    if (!(await confirmDialog("Clear this chat?", `Delete every message in the ${cur.title} room. This can't be undone.`, "Clear chat", "Keep it"))) return;
    await deleteRoom(cur.id);
    room = newRoom(cur.id);
    renderModes(); renderChips(); renderLog(); welcome();
  }
  function putInTry(sql) {
    LS.set("sqlm.try." + cur.id, sql);
    const ta = document.querySelector(`.ptab-panel[data-panel="try"][data-pid="${CSS.escape(cur.id)}"] textarea`);
    if (ta) { ta.value = sql; ta.dispatchEvent(new Event("input")); }
    if (APP().openTab) APP().openTab(cur.id, "try");
    toast("Copied into the Try it tab");
  }
  const autosize = (ta) => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 200) + "px"; };

  function wire() {
    const form = $(".coach-form", root), ta = $("#coach-input", root);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = ta.value, via = ta.dataset.via || "text";
      if (!v.trim()) return;
      if (busy || streaming) { toast("One moment: I'm still answering. Your message is kept."); return; }
      const voice = via === "voice" ? voiceStats(ta.dataset.vtext || v, +ta.dataset.vsec || 0) : undefined;
      ta.value = ""; clearVia(ta); autosize(ta);
      send(v, { via, voice });
    });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    });
    ta.addEventListener("input", () => { autosize(ta); if (!ta.value.trim()) clearVia(ta); });
    root.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "m" || e.key === "M")) { e.preventDefault(); micToggle(); return; }
      if (e.key === "Escape") {
        if (rec) { cancelRec(); return; }
        const menu = $(".coach-menu", root); if (!menu.hidden) { menu.hidden = true; return; }
        close();
      }
      // arrow keys move between mode radios
      const mb = e.target.closest && e.target.closest("[data-mode]");
      if (mb && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        const all = [...root.querySelectorAll("[data-mode]")], i = all.indexOf(mb), j = (i + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length;
        e.preventDefault(); setMode(all[j].dataset.mode); all[j].focus();
      }
    });
    // hold-to-talk: press and hold the mic for > 350 ms, release to stop
    const mic = $(".coach-mic", root);
    let holdT = 0, holding = null, suppressClick = false;
    mic.addEventListener("pointerdown", (e) => {
      if (rec || e.button) return;
      try { mic.setPointerCapture(e.pointerId); } catch (x) { /* old browser */ }
      holdT = setTimeout(() => { holdT = 0; holding = micToggle(); }, 350);
    });
    const release = async () => {
      if (holdT) { clearTimeout(holdT); holdT = 0; return; }
      if (!holding) return;
      const h = holding; holding = null; suppressClick = true;
      await h; setTimeout(() => stopRec(), 120); // keep the last syllable
    };
    mic.addEventListener("pointerup", release);
    mic.addEventListener("pointercancel", release);
    mic.addEventListener("click", () => { if (suppressClick) { suppressClick = false; return; } micToggle(); });

    root.addEventListener("click", async (e) => {
      const c = e.target.closest("[data-c]"), menu = $(".coach-menu", root);
      if (!e.target.closest('[data-c="menu"]') && !e.target.closest(".coach-menu")) menu.hidden = true;
      const mode = e.target.closest("[data-mode]");
      if (mode) return setMode(mode.dataset.mode);
      const chip = e.target.closest("[data-chip]");
      if (chip) {
        const k = chip.dataset.chip;
        if (k === "approach") { ta.value = "My approach: "; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return; }
        if (k === "rewrite" && !lastUserText()) { ta.value = "Here's how I'd explain it: "; ta.focus(); return; }
        return send("", { intent: k });
      }
      const act = e.target.closest("[data-act]");
      if (act) {
        const k = act.dataset.act;
        if (k.startsWith("level:")) return setLevel(k.slice(6));
        if (k.startsWith("term:")) { const g = gloss(k.slice(5)); if (g) send(`What is ${g.n}?`); return; }
        if (k.startsWith("quiz:")) {
          if (busy || streaming) return;
          const [, right, pick] = k.split(":"), mi = +act.closest(".cm").dataset.i, qm = room.msgs[mi];
          if (!qm || qm.answered) return;
          qm.answered = pick;
          act.closest(".cm-acts").querySelectorAll("button").forEach((b) => { b.disabled = true; const bk = b.dataset.act.split(":")[2]; b.classList.toggle("right", bk === right); b.classList.toggle("wrong", bk === pick && pick !== right); });
          addMsg({ r: "user", t: gloss(pick).n, intent: "quiz-answer" });
          addMsg({ r: "assistant", t: quizAnswer(room, right, pick), local: true });
          refreshProfile();
          return;
        }
        if (k.startsWith("fix:")) {
          const [, what, ci] = k.split(":"), cm = room.msgs[+ci];
          if (!cm || !cm.fix || busy || streaming) return;
          if (what === "try") return putInTry(cm.fix.sql);
          act.disabled = true;
          addMsg({ r: "user", t: "Show me the change.", intent: "fix-show" });
          cm.fixShown = true;
          addMsg({ r: "assistant", t: fixShow(cm.fix), local: true, acts: [[`fix:try:${ci}`, "Put the fixed query in Try it"]] });
          return;
        }
        if (k === "recall:start") {
          addMsg({ r: "assistant", t: "**From memory.** Close the Solution tab and don't peek. Talk through it out loud as you go; the clock is running.", local: true, ui: true }, false);
          setMode("interviewer");
          return send("", { intent: "iv-start" });
        }
        if (k === "open:profile") return profileDialog();
        if (k.startsWith("open:")) { const p = (APP().BY_ID || {})[k.slice(5)]; if (p) open(p); return; }
        if (k.startsWith("done:")) {
          const A = APP(), id = k.slice(5);
          if (A.state && !A.state.done[id]) { A.state.done[id] = Date.now(); if (A.save) A.save(); if (A.refresh) A.refresh(); toast("Marked as solved ✓"); }
          act.disabled = true; act.textContent = "✓ Solved";
          return;
        }
        if (k === "bug:reveal") {
          if (!room.bug || busy || streaming) return toast(room.bug ? "One moment." : "That puzzle is already finished. Press Spot the bug for a new one.");
          addMsg({ r: "user", t: "Show me the bug.", intent: "bug-reveal" });
          const r = bugReveal(room, room.bug, "reveal");
          addMsg({ r: "assistant", t: r.t, local: true, tables: r.tables });
          refreshProfile();
          return;
        }
        return;
      }
      const stp = e.target.closest("[data-steps]");
      if (stp) { const m = room.msgs[+stp.dataset.steps]; if (m) stepsDialog((m.check && m.check.ranSql) || m.sql); return; }
      const cm = e.target.closest("[data-cm]");
      if (cm) {
        const code = cm.closest(".cm-code").querySelector("pre").textContent;
        if (cm.dataset.cm === "copy") navigator.clipboard.writeText(code).then(() => toast("Copied"), () => toast("Copy failed"));
        if (cm.dataset.cm === "try") putInTry(code);
        if (cm.dataset.cm === "check") send("Check this query:\n```sql\n" + code + "\n```", { sql: code });
        return;
      }
      if (!c || c.matches("input, select")) return;
      const k = c.dataset.c;
      if (k === "close") return close();
      if (k === "mic") return; // handled by its own pointer/click listeners
      if (k === "menu") { menu.hidden = !menu.hidden; c.setAttribute("aria-expanded", String(!menu.hidden)); if (!menu.hidden) menu.querySelector("button").focus(); return; }
      menu.hidden = true;
      if (k === "models") { askedDownload = true; await modelDialog(); updateStatus(); return; }
      if (k === "voice") { await voiceDialog(); return; }
      if (k === "rooms") return roomsDialog();
      if (k === "profile") return profileDialog();
      if (k === "export") return exportRoom();
      if (k === "clear") return clearRoom();
      if (k === "stop") { (ENGINE() || AI().llm).stop(); return; }
    });
    root.addEventListener("change", (e) => {
      const k = e.target.dataset.c;
      if (k === "speak") { speakOn = e.target.checked; LS.set("sqlm.coach.speak", speakOn ? "1" : "0"); if (!speakOn) try { speechSynthesis.cancel(); } catch (x) { /* none */ } }
      if (k === "autosend") { autoSend = e.target.checked; LS.set("sqlm.coach.autosend", autoSend ? "1" : "0"); }
      if (k === "level") setLevel(e.target.value);
    });
  }
  function setMode(k) {
    if (room.mode === k) return;
    if (room.mode === "interviewer" && room.ivStart && !room.ivEnd) room.ivEnd = Date.now();
    // coming back to the interview starts a new clock on the first message
    if (k === "interviewer" && room.ivEnd) { room.ivStart = null; room.ivEnd = null; }
    room.mode = k; room.iv = 0;
    renderModes(); renderChips(); saveRoom(room); tickClock();
    const intro = { coach: "**Coach mode.** Tell me how you'd solve it, or press **Check my query**.", interviewer: "**Interviewer mode.** Press **Start the interview** when you're ready. Answer out loud with the mic for real practice.", talk: "**Talk track.** Ask for a script, or explain your approach and I'll rewrite it the way you'd say it in an interview." }[k];
    addMsg({ r: "assistant", t: intro, local: true, ui: true }, false);
  }

  /* =====================================================================
     public API
     ===================================================================== */
  window.SQLM_COACH = {
    open, close, count: (id) => counts[id] || 0,
    // for tests
    _: { guardSpoilers, similarity, extractSQL, mdToHTML, buildMessages, offlineReply, offlineApproach, offlineHint, offlineExplain, offlineTerm, offlinePerf, offlineAlt, termsIn, isTermQ, quizQuestion, quizAnswer, bugJudge, voiceStats, deliveryNote, buildProfile, refreshProfile, historyLine, tickClock, fixNote, fixShow, clipPair, nextProblem, journeyLine, extraLine, drillFor, valueLine, sessionLine, narrate, dueInfo, rubricSummary, scoreRows, pickChallenge, refConcepts, loadRoom, saveRoom, deleteRoom, systemPrompt, setLevel, level: () => lvl(), room: () => room },
  };
})();
