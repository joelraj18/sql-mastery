/* =========================================================================
   Saved values that several open tabs can change (progress and profile).

   Every tab keeps its own copy in memory. Before a tab saves, it takes over
   what other tabs wrote since, entry by entry: only the entries that *this*
   tab changed win. So a problem ticked in one tab never wipes a note that
   was written in another one.
   ========================================================================= */
(function () {
  "use strict";
  const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const copy = (v) => JSON.parse(JSON.stringify(v));

  // live: this tab's values. base: what was stored when we last looked. theirs: what is stored now
  function merge(live, base, theirs) {
    new Set([...Object.keys(live), ...Object.keys(theirs)]).forEach((k) => {
      const b = plain(base) ? base[k] : undefined;
      if (plain(live[k]) && plain(theirs[k])) merge(live[k], b, theirs[k]);
      else if (same(live[k], b)) { if (k in theirs) live[k] = theirs[k]; else delete live[k]; }
    });
  }

  /* key       where it is stored
     defaults  the values to start with
     changed   called after another tab changed something
     returns   live: the values, always the same object
               save(): store them
               take(): look for changes of other tabs (also happens by itself) */
  window.SQLM_shared = function (key, defaults, changed) {
    // null: nothing there, or nothing we can read. This tab then keeps what it has
    const read = () => {
      try { const v = JSON.parse(localStorage.getItem(key)); return plain(v) ? Object.assign(copy(defaults), v) : null; }
      catch (e) { return null; }
    };
    const live = read() || copy(defaults);
    let base = copy(live);
    function take() {
      const theirs = read(), was = JSON.stringify(live);
      if (!theirs || same(theirs, base)) return;
      merge(live, base, copy(theirs));
      base = theirs;
      if (JSON.stringify(live) !== was) changed();
    }
    function save() {
      take();
      const text = JSON.stringify(live);
      localStorage.setItem(key, text);
      base = JSON.parse(text);
    }
    window.addEventListener("storage", (e) => { if (e.key === key) take(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) take(); });
    return { live, save, take };
  };
})();

/* =========================================================================
   Group: your unique ID, a private access code, an optional name, and a
   board with everyone's progress.

   - Your access code (SQLM-XXXX-XXXX-XXXX) is private. Your public ID is
     derived from it (first 8 hex chars of its SHA-256), so the same code
     gives the same ID on any device.
   - Without a backend, progress is shared with a link / code that holds your
     ID, name and the set of solved problems.
   - With Supabase configured (config.js or the form on the Group page),
     progress syncs automatically and the board lists everyone who joined the
     same group name.
   ========================================================================= */
(function () {
  "use strict";

  /* ---------------- SHA-256 (small, synchronous) ---------------- */
  function sha256hex(str) {
    const bytes = new TextEncoder().encode(str);
    const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const l = bytes.length, nblk = ((l + 9 + 63) >> 6);
    const m = new Uint8Array(nblk * 64); m.set(bytes); m[l] = 0x80;
    const bits = l * 8; const dv = new DataView(m.buffer);
    dv.setUint32(m.length - 4, bits >>> 0); dv.setUint32(m.length - 8, Math.floor(bits / 2 ** 32));
    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let b = 0; b < nblk; b++) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(b * 64 + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b2, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), mj = (a & b2) ^ (a & c) ^ (b2 & c);
        const t2 = (S0 + mj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b2; b2 = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b2) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map((x) => x.toString(16).padStart(8, "0")).join("");
  }

  /* ---------------- identity ---------------- */
  const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford: no I L O U
  function newCode() {
    const r = new Uint8Array(12); crypto.getRandomValues(r);
    const s = Array.from(r, (x) => B32[x & 31]).join("");
    return `SQLM-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
  }
  const normCode = (c) => String(c || "").trim().toUpperCase();
  const validCode = (c) => /^SQLM(-[0-9A-Z]{4}){3}$/.test(normCode(c));
  const idOf = (code) => sha256hex(normCode(code)).slice(0, 8).toUpperCase();
  const fmtId = (id) => id.slice(0, 4) + "-" + id.slice(4);
  const hue = (id) => parseInt(id.slice(0, 4), 16) % 360;
  const avatar = (m, size = 30) => {
    const ini = (m.name || "").trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || m.id.slice(0, 2);
    return `<span class="avatar" style="--h:${hue(m.id)};width:${size}px;height:${size}px">${esc(ini)}</span>`;
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // sent: the progress that the online copy had when we last saved or loaded it
  const { live: prof, save: saveProf } = window.SQLM_shared("sqlm.profile", { code: "", name: "", group: "", members: [], cloud: null, sent: null }, () => {
    paintChip();
    if (groupVisible() && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) render();
  });
  if (!validCode(prof.code)) prof.code = newCode();
  prof.id = idOf(prof.code);
  const cfg = window.SQLM_CONFIG || {};
  if (!prof.group && cfg.defaultGroup) prof.group = cfg.defaultGroup;
  saveProf();

  /* ---------------- progress <-> bits ---------------- */
  const app = () => window.SQLM_APP;
  const b64u = {
    enc: (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    dec: (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)),
  };
  function myBits() {
    const all = app().ALL, bytes = new Uint8Array(Math.ceil(all.length / 8));
    all.forEach((p, i) => { if (app().state.done[p.id]) bytes[i >> 3] |= 1 << (i & 7); });
    return b64u.enc(bytes);
  }
  function bitsToSet(bits) {
    const all = app().ALL, out = new Set();
    try { const bytes = b64u.dec(bits || ""); all.forEach((p, i) => { if (bytes[i >> 3] & (1 << (i & 7))) out.add(p.id); }); } catch (e) { /* bad bits */ }
    return out;
  }
  const meMember = () => { const ls = lastSolved(); return { id: prof.id, name: prof.name, bits: myBits(), t: Date.now(), me: true, seen: Date.now(), last: ls.id, lastAt: ls.at }; };

  /* share payload: base64url(JSON) */
  function payload() {
    const json = JSON.stringify({ v: 1, id: prof.id, n: prof.name, b: myBits(), t: Date.now() });
    return b64u.enc(new TextEncoder().encode(json));
  }
  function parsePayload(text) {
    let s = String(text || "").trim();
    const m = /#join\/([A-Za-z0-9_-]+)/.exec(s); if (m) s = m[1];
    s = s.replace(/^SQLMP-/, "");
    try {
      const o = JSON.parse(new TextDecoder().decode(b64u.dec(s)));
      if (o && o.v === 1 && /^[0-9A-F]{8}$/.test(o.id)) return { id: o.id, name: String(o.n || "").slice(0, 40), bits: String(o.b || ""), t: +o.t || Date.now() };
    } catch (e) { /* not a payload */ }
    return null;
  }
  const shareLink = () => `${location.origin}${location.pathname}#join/${payload()}`;

  /* ---------------- cloud (Supabase RPC over fetch) ---------------- */
  const cloudCfg = () => {
    const c = prof.cloud && prof.cloud.url ? prof.cloud : { url: cfg.supabaseUrl, key: cfg.supabaseAnonKey };
    return c.url && c.key ? { url: c.url.replace(/\/+$/, ""), key: c.key } : null;
  };
  async function rpc(fn, args) {
    const c = cloudCfg(); if (!c) throw new Error("not configured");
    const r = await fetch(`${c.url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      // legacy anon keys are JWTs (eyJ…) and also go in Authorization; new sb_publishable_… keys only in apikey
      headers: Object.assign({ apikey: c.key, "Content-Type": "application/json", Accept: "application/json" },
        /^eyJ/.test(c.key) ? { Authorization: `Bearer ${c.key}` } : {}),
      body: JSON.stringify(args),
    });
    const txt = await r.text();
    if (!r.ok) { let m = txt; try { m = JSON.parse(txt).message || txt; } catch (e) { /* keep text */ } throw new Error(m); }
    return txt ? JSON.parse(txt) : null;
  }
  const sync = { status: "", last: 0, cloudMembers: [], busy: false, legacy: false, lastPing: 0, lastGroup: 0 };
  // the database predates online status (schema.sql not re-run yet): fall back to the old calls
  const isMissingFn = (e) => /could not find the function/i.test(e && e.message);
  function lastSolved() {
    let id = "", at = 0;
    Object.entries(app().state.done).forEach(([k, v]) => { if (typeof v === "number" && v > at) { id = k; at = v; } });
    return { id, at };
  }
  async function cloudSave() {
    if (!cloudCfg()) return;
    // nothing worth storing yet (no name, nothing solved, no group of their own choosing): don't create a row,
    // so visitors who only browse don't fill the default group's board
    const autoGroup = !prof.group || prof.group.toLowerCase() === String(cfg.defaultGroup || "").toLowerCase();
    if (autoGroup && !prof.name && !prof.sent && !Object.keys(app().state.done).length) { sync.status = "ok"; sync.last = Date.now(); paintSync(); return; }
    try {
      const code = prof.code, bits = myBits(), args = { p_code: code, p_name: prof.name, p_grp: prof.group, p_bits: bits, p_solved: Object.keys(app().state.done).length };
      const ls = lastSolved();
      if (sync.legacy) await rpc("sqlm_save", args);
      else {
        try { await rpc("sqlm_save", Object.assign({ p_last: ls.id, p_last_at: ls.at ? new Date(ls.at).toISOString() : null }, args)); }
        catch (e) { if (!isMissingFn(e)) throw e; sync.legacy = true; await rpc("sqlm_save", args); }
      }
      sync.status = "ok"; sync.last = Date.now();
      if (code === prof.code && prof.sent !== bits) { prof.sent = bits; saveProf(); }
    } catch (e) { sync.status = "Sync failed: " + e.message; }
    paintSync();
  }
  async function cloudLoadMine() {
    const rows = await rpc("sqlm_load", { p_code: prof.code });
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) return false;
    if (row.name && !prof.name) prof.name = row.name;
    if (row.grp && !prof.group) prof.group = row.grp;
    // online the last time, but not here any more: it was reset or unticked on this device, so it doesn't come back
    const online = bitsToSet(row.bits), before = bitsToSet(prof.sent);
    before.forEach((id) => { if (!app().state.done[id]) online.delete(id); });
    mergeDone(online);
    prof.sent = row.bits || "";
    saveProf();
    return true;
  }
  async function cloudGroup() {
    if (!cloudCfg() || !prof.group) { sync.cloudMembers = []; return; }
    const rows = await rpc("sqlm_group", { p_grp: prof.group });
    sync.cloudMembers = (rows || []).filter((r) => r && /^[0-9A-F]{8}$/.test(r.id)).map((r) => ({ id: r.id, name: r.name || "", bits: r.bits || "", t: Date.parse(r.updated_at) || 0, cloud: true,
      seen: Date.parse(r.last_seen) || 0, page: r.page || "", last: r.last_done || "", lastAt: Date.parse(r.last_done_at) || 0 }));
    sync.lastGroup = Date.now();
  }

  /* ---------------- online status ---------------- */
  const ONLINE_MS = 150 * 1000;   // seen in the last 2.5 minutes = online (the site checks in every minute)
  const PING_MS = 60 * 1000;
  const isOnline = (m) => m.me || (m.seen && Date.now() - m.seen < ONLINE_MS);
  // where you are, as a short route like "p/lc185" (never the #join/... payload)
  function pageToken() {
    const h = decodeURIComponent(location.hash.replace(/^#/, "")) || "roadmap";
    if (/^join\b/.test(h)) return "group";
    return h.replace(/[^A-Za-z0-9/_-]/g, "").slice(0, 80);
  }
  function describePage(tok) {
    const [h, a] = String(tok || "").split("/");
    if (h === "p") { const p = app().ALL.find((x) => x.id === a); return p ? `W${p.week} · ${p.title}` : ""; }
    if (h === "patterns") { const pt = a && (window.PATTERNS || []).find((x) => "pat-" + x.id === a); return "Code to Remember" + (pt ? " · " + pt.title : ""); }
    if (h === "visuals") { const v = a && (window.VISUALS || []).find((x) => x.id === a); return "Visualizations" + (v ? " · " + v.title : ""); }
    return { roadmap: "Roadmap", review: "Review", group: "Group page" }[h] || "";
  }
  async function ping() {
    if (!cloudCfg() || sync.legacy || document.hidden) return;
    sync.lastPing = Date.now();
    try { await rpc("sqlm_ping", { p_code: prof.code, p_page: prof.sharePage === false ? "" : pageToken() }); }
    catch (e) { if (isMissingFn(e)) { sync.legacy = true; paintLive(); } }
  }
  const groupVisible = () => { const v = document.getElementById("view-group"); return !!v && !v.hidden; };
  async function tick(force) {
    if (!cloudCfg() || document.hidden) return;
    const now = Date.now();
    if (force || now - sync.lastPing >= PING_MS - 2000) ping();
    // the board refreshes every 20 s while you look at it, every minute otherwise (for the tab badge)
    const every = groupVisible() ? 20000 : PING_MS;
    if (prof.group && (force || now - sync.lastGroup >= every - 2000)) {
      try { await cloudGroup(); } catch (e) { return; }
      paintLive();
    }
  }
  function paintBadge() {
    const tab = document.querySelector('.tabs a[data-tab="group"]'); if (!tab) return;
    let b = tab.querySelector(".tab-badge");
    if (!b) { b = document.createElement("span"); b.className = "tab-badge"; tab.appendChild(b); }
    const n = cloudCfg() && prof.group ? sync.cloudMembers.filter((m) => m.id !== prof.id && isOnline(m)).length : 0;
    b.textContent = n; b.hidden = !n;
    b.title = n ? `${n} other ${n === 1 ? "person" : "people"} in ${prof.group} online now` : "";
  }
  // repaint only the live parts, so typing in the inputs isn't interrupted
  function paintLive() {
    paintBadge();
    if (!groupVisible()) return;
    const b = document.getElementById("grp-board"), f = document.getElementById("grp-feed");
    if (!b) { render(); return; }
    const members = boardMembers();
    b.innerHTML = boardHTML(members);
    if (f) f.innerHTML = feedHTML(members);
    paintSync();
  }
  let saveTimer = null;
  function onProgress() {
    paintChip();
    if (!cloudCfg()) return;
    clearTimeout(saveTimer); saveTimer = setTimeout(cloudSave, 1500);
  }
  function mergeDone(set) {
    const st = app().state; let added = 0;
    set.forEach((id) => { if (!st.done[id]) { st.done[id] = Date.now(); added++; } });
    if (added) { app().save(); app().refresh(); }
    return added;
  }

  /* ---------------- top-bar chip ---------------- */
  function paintChip() {
    const el = document.getElementById("me-chip"); if (!el) return;
    el.innerHTML = `${avatar(prof, 24)}<span class="me-name">${esc(prof.name || fmtId(prof.id))}</span>`;
    el.title = `You: ${prof.name ? prof.name + " · " : ""}ID ${fmtId(prof.id)}. Open the Group page.`;
  }

  /* ---------------- Group page ---------------- */
  let pending = null; // a payload from #join/... waiting for confirmation
  function boardMembers() {
    const map = new Map();
    const put = (m) => { const old = map.get(m.id); if (!old || (m.t || 0) > (old.t || 0)) map.set(m.id, Object.assign({}, old || {}, m)); };
    sync.cloudMembers.forEach(put);
    prof.members.forEach(put);
    const me = meMember(); map.set(me.id, me);
    const all = app().ALL;
    return [...map.values()].map((m) => {
      const set = m.me ? new Set(Object.keys(app().state.done)) : bitsToSet(m.bits);
      const weeks = app().WEEKS.map((w) => w.problems.filter((p) => set.has(p.id)).length / w.problems.length);
      return Object.assign(m, { solved: all.filter((p) => set.has(p.id)).length, weeks, set });
    }).sort((a, b) => b.solved - a.solved || (a.me ? -1 : 1));
  }
  const ago = (t) => {
    if (!t) return "";
    const s = (Date.now() - t) / 1000;
    if (s < 90) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400 * 2) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " days ago";
  };
  function paintSync() {
    const el = document.getElementById("sync-status"); if (!el) return;
    if (!cloudCfg()) { el.innerHTML = ""; return; }
    el.innerHTML = sync.status === "ok" ? `<span class="ok">● Synced ${ago(sync.last)}</span>` : sync.status ? `<span class="err">${esc(sync.status)}</span>` : `<span class="muted">● Connecting…</span>`;
  }

  function statusHTML(m) {
    if (m.me) return `<span class="muted">${fmtId(m.id)}</span>${cloudCfg() && !sync.legacy ? ` · <span class="st-on">● online</span>` : ""}`;
    if (isOnline(m)) {
      const where = describePage(m.page);
      return `<span class="st-on" title="ID ${fmtId(m.id)}">● Online${where ? ` · <span class="where">${esc(where)}</span>` : ""}</span>`;
    }
    if (m.seen) return `<span class="muted">${fmtId(m.id)} · last seen ${ago(m.seen)}</span>`;
    return `<span class="muted">${fmtId(m.id)}${m.t ? " · updated " + ago(m.t) : ""}</span>`;
  }
  function boardHTML(members) {
    const total = app().ALL.length, W = app().WEEKS, cloud = !!cloudCfg();
    const online = members.filter((m) => !m.me && isOnline(m)).length;
    return `
        <div class="board-head"><h2>Progress board</h2><span class="muted">${members.length} ${members.length === 1 ? "person" : "people"}</span>
          ${online ? `<span class="online-pill" title="Seen in the last 2–3 minutes">● ${online} online now</span>` : ""}
          ${cloud && prof.group ? `<button class="btn small ghost" data-g="refresh" title="Also refreshes by itself every 20 seconds">↻ Refresh</button>` : ""}</div>
        ${sync.legacy ? `<p class="hint warn">Online status needs the updated database setup: run the latest <code>supabase/schema.sql</code> in the Supabase SQL editor again (your data is kept).</p>` : ""}
        <div class="board-legend"><span class="muted">Weeks</span>${W.map((w) => `<span class="wk-h" title="Week ${w.n}: ${esc(w.title)}">${w.n}</span>`).join("")}</div>
        ${members.map((m, i) => `
          <div class="brow ${m.me ? "me" : ""}">
            <span class="rank">${i + 1}</span><span class="av-wrap ${isOnline(m) && (cloud || !m.me) ? "on" : ""}">${avatar(m)}</span>
            <div class="who"><b>${esc(m.name || "Anonymous")}${m.me ? " (you)" : ""}</b><span class="st">${statusHTML(m)}</span></div>
            <div class="bwrap"><div class="bbar"><i style="width:${(100 * m.solved / total).toFixed(1)}%"></i></div><span class="bnum">${m.solved}/${total}</span></div>
            <div class="wcells">${m.weeks.map((f, wi) => `<span class="wcell" style="--f:${f.toFixed(2)}" title="Week ${wi + 1}: ${Math.round(f * 100)}%"></span>`).join("")}</div>
            ${m.me || m.cloud ? `<span></span>` : `<button class="icon-btn small" data-g="remove" data-id="${m.id}" title="Remove from my board" aria-label="Remove">✕</button>`}
          </div>`).join("")}
        ${members.length < 2 ? `<p class="hint">Only you so far. ${cloud && prof.group ? `Send friends the site link: they join <b>${esc(prof.group)}</b> automatically or by typing it in.` : "Send your progress link to a friend and ask for theirs."}</p>` : ""}`;
  }
  // most recent solve of each person (last 14 days)
  function feedHTML(members) {
    const byId = Object.fromEntries(app().ALL.map((p) => [p.id, p]));
    const since = Date.now() - 14 * 86400 * 1000;
    const rows = members.filter((m) => m.last && byId[m.last] && m.lastAt > since).sort((a, b) => b.lastAt - a.lastAt).slice(0, 8);
    return `<h2>Recent activity</h2>
      ${rows.length ? rows.map((m) => `<div class="feed-row">${avatar(m, 24)}
        <span><b>${m.me ? "You" : esc(m.name || "Anonymous")}</b> solved <a href="#p/${m.last}">${esc(byId[m.last].title)}</a> <span class="muted">W${byId[m.last].week}</span></span>
        <span class="muted">${ago(m.lastAt)}</span></div>`).join("")
        : `<p class="hint">Nothing solved in the last two weeks yet. Each person's latest solve shows up here.</p>`}`;
  }

  function render() {
    const el = document.getElementById("view-group"); if (!el) return;
    const total = app().ALL.length, cloud = !!cloudCfg();
    const members = boardMembers();
    el.innerHTML = `
      <div class="view-head">
        <h1>Study group</h1>
        <p>Everyone gets a unique ID. Add your name if you want, share your progress, and see how the group is doing.
        ${cloud ? "Live sync is on: progress updates automatically." : "Share your link with friends; open theirs to add them to your board."}</p>
      </div>
      ${pending ? pendingHTML(pending) : ""}
      <div class="grp-grid">
        <section class="card me-card">
          <div class="me-top">${avatar(prof, 48)}
            <div><div class="mini-label">Your public ID</div><div class="big-id">${fmtId(prof.id)}</div></div>
          </div>
          <label class="field"><span>Name (optional, shown to your group)</span>
            <input id="me-name" maxlength="40" placeholder="e.g. Joel" value="${esc(prof.name)}"></label>
          ${cloud ? `<label class="share-toggle"><input type="checkbox" id="me-share-page" ${prof.sharePage === false ? "" : "checked"}> Show my group which problem I'm on</label>` : ""}
          <div class="field"><span>Private access code: use it to sign in on another device. Don't share it.</span>
            <div class="code-row"><code id="me-code" class="secret">${esc(prof.code)}</code>
              <button class="btn small" data-g="toggle-code">Show</button><button class="btn small" data-g="copy-code">Copy</button></div></div>
          <div class="me-actions">
            <button class="btn primary" data-g="copy-link">🔗 Copy my progress link</button>
            <button class="btn" data-g="copy-payload">Copy progress code</button>
          </div>
          <p class="hint">Solved <b>${Object.keys(app().state.done).length}/${total}</b>. Your link holds your ID, name and which problems you solved (no notes).</p>
        </section>
        <section class="card">
          <h2>Join or add people</h2>
          ${cloud ? `<label class="field"><span>Group name (everyone who uses the same name sees each other)</span>
            <div class="code-row"><input id="grp-name" maxlength="40" placeholder="e.g. sql-squad-2026" value="${esc(prof.group)}"><button class="btn primary small" data-g="join-group">Join</button></div></label>
            <div id="sync-status" class="sync"></div>` : ""}
          <label class="field"><span>Paste a friend's progress link or code</span>
            <div class="code-row"><input id="add-payload" placeholder="https://…#join/…  or  SQLMP-…"><button class="btn small" data-g="add-payload">Add</button></div></label>
          <label class="field"><span>Use your access code from another device</span>
            <div class="code-row"><input id="use-code" placeholder="SQLM-XXXX-XXXX-XXXX"><button class="btn small" data-g="use-code">Sign in</button></div></label>
          <details class="cloud-setup"><summary>${cloud ? "Live sync settings" : "Turn on live sync (optional, free)"}</summary>
            <p class="hint">Live sync needs a free <a href="https://supabase.com" target="_blank" rel="noopener">Supabase</a> project. Run <code>supabase/schema.sql</code> from this repo in its SQL editor, then paste the project URL and publishable key here, or put them in <code>assets/js/config.js</code> so every visitor gets them.</p>
            <label class="field"><span>Project URL</span><input id="cl-url" placeholder="https://xxxx.supabase.co" value="${esc((prof.cloud && prof.cloud.url) || "")}"></label>
            <label class="field"><span>Publishable key (sb_publishable_…) or legacy anon key (eyJ…)</span><input id="cl-key" placeholder="sb_publishable_…" value="${esc((prof.cloud && prof.cloud.key) || "")}"></label>
            <button class="btn small" data-g="save-cloud">Save</button> ${prof.cloud ? `<button class="btn small ghost" data-g="clear-cloud">Remove</button>` : ""}
          </details>
        </section>
      </div>
      <section class="card board" id="grp-board">${boardHTML(members)}</section>
      ${cloud && prof.group ? `<section class="card feed" id="grp-feed">${feedHTML(members)}</section>` : ""}`;
    paintSync();
  }
  function pendingHTML(m) {
    if (m.id === prof.id) return `<div class="card pending"><b>This is your own progress link</b> (${m.set.size} solved).
      <button class="btn primary small" data-g="restore">Merge into this device</button> <button class="btn small ghost" data-g="dismiss">Dismiss</button></div>`;
    return `<div class="card pending">${avatar(m)} Add <b>${esc(m.name || "Anonymous")}</b> (ID ${fmtId(m.id)}, ${m.set.size} solved) to your board?
      <button class="btn primary small" data-g="accept">Add</button> <button class="btn small ghost" data-g="dismiss">Dismiss</button></div>`;
  }

  function addMember(m) {
    if (m.id === prof.id) return false;
    const i = prof.members.findIndex((x) => x.id === m.id);
    const rec = { id: m.id, name: m.name, bits: m.bits, t: m.t };
    if (i >= 0) prof.members[i] = (prof.members[i].t || 0) > m.t ? prof.members[i] : rec; else prof.members.push(rec);
    saveProf();
    return true;
  }
  const toast = (s) => (window.SQLM_toast ? window.SQLM_toast(s) : null);
  const copy = (txt, msg) => navigator.clipboard.writeText(txt).then(() => toast(msg), () => { prompt("Copy this:", txt); });

  async function refreshCloud(loadMine) {
    if (!cloudCfg()) return;
    sync.status = ""; paintSync();
    try {
      if (loadMine) await cloudLoadMine();
      await cloudSave();
      await cloudGroup();
    } catch (e) { sync.status = "Sync failed: " + e.message; }
    if (!document.getElementById("view-group").hidden) render();
    paintBadge();
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-g]"); if (!b) return;
    const a = b.dataset.g;
    if (a === "toggle-code") { const c = document.getElementById("me-code"); c.classList.toggle("secret"); b.textContent = c.classList.contains("secret") ? "Show" : "Hide"; }
    if (a === "copy-code") copy(prof.code, "Access code copied. Keep it private.");
    if (a === "copy-link") copy(shareLink(), "Progress link copied");
    if (a === "copy-payload") copy("SQLMP-" + payload(), "Progress code copied");
    if (a === "add-payload") {
      const m = parsePayload(document.getElementById("add-payload").value);
      if (!m) { toast("That doesn't look like a progress link or code"); return; }
      if (m.id === prof.id) { m.set = bitsToSet(m.bits); pending = m; render(); return; }
      addMember(m); toast(`Added ${m.name || fmtId(m.id)}`); render();
    }
    if (a === "use-code") {
      const c = normCode(document.getElementById("use-code").value);
      if (!validCode(c)) { toast("Access codes look like SQLM-XXXX-XXXX-XXXX"); return; }
      if (c === prof.code) { toast("That's already your code"); return; }
      if (!confirm(`Switch this device to ID ${fmtId(idOf(c))}? Progress already on this device is kept and merged.`)) return;
      prof.code = c; prof.id = idOf(c); prof.sent = ""; saveProf(); paintChip();
      toast(`Signed in as ${fmtId(prof.id)}`);
      if (cloudCfg()) refreshCloud(true); else render();
    }
    if (a === "join-group") { prof.group = document.getElementById("grp-name").value.trim().toLowerCase(); saveProf(); refreshCloud(false); toast(prof.group ? `Joined group “${prof.group}”` : "Left the group"); }
    if (a === "refresh") refreshCloud(false);
    if (a === "remove") { prof.members = prof.members.filter((m) => m.id !== b.dataset.id); sync.cloudMembers = sync.cloudMembers.filter((m) => m.id !== b.dataset.id); saveProf(); render(); }
    if (a === "accept" && pending) { addMember(pending); toast(`Added ${pending.name || fmtId(pending.id)}`); pending = null; render(); }
    if (a === "restore" && pending) { const n = mergeDone(pending.set); toast(`Merged: ${n} problem(s) added`); pending = null; render(); }
    if (a === "dismiss") { pending = null; render(); }
    if (a === "save-cloud") {
      const url = document.getElementById("cl-url").value.trim(), key = document.getElementById("cl-key").value.trim();
      if (!/^https:\/\/.+/.test(url) || key.length < 20) { toast("Enter the https URL and the publishable / anon key"); return; }
      prof.cloud = { url, key }; saveProf(); render(); refreshCloud(true);
    }
    if (a === "clear-cloud") { prof.cloud = null; saveProf(); sync.cloudMembers = []; render(); }
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "me-share-page") { prof.sharePage = e.target.checked; saveProf(); ping(); }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "me-name") {
      prof.name = e.target.value.slice(0, 40); saveProf(); paintChip(); onProgress();
    }
  });

  /* #join/<payload> */
  function handleJoin(arg) {
    const m = parsePayload("#join/" + arg);
    if (!m) { toast("That progress link is broken"); return; }
    m.set = bitsToSet(m.bits);
    if (m.id !== prof.id && prof.members.some((x) => x.id === m.id)) { addMember(m); pending = null; toast(`Updated ${m.name || fmtId(m.id)}`); }
    else pending = m;
  }

  let pageTimer = null;
  function boot() {
    paintChip();
    // the first visit since `sent` exists: what is solved here was sent before
    if (prof.sent == null) { prof.sent = Object.keys(app().state.done).length ? myBits() : ""; saveProf(); }
    if (cloudCfg()) refreshCloud(true).then(() => ping());
    setInterval(() => tick(false), 10000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(true); });
    // tell the group where you went, once you've stayed on a page for a few seconds
    window.addEventListener("hashchange", () => { clearTimeout(pageTimer); pageTimer = setTimeout(ping, 4000); });
  }

  window.SQLM_GROUP = { render, onProgress, handleJoin, boot, profile: () => prof, _tick: tick, _sha256: sha256hex, _idOf: idOf, _parse: parsePayload };
})();
