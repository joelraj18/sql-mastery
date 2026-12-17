/* =========================================================================
   Coach AI: everything that runs a model, all on this device.
   - LLM: WebLLM (WebGPU) in a Web Worker
   - Speech-to-text: Whisper via transformers.js in a Web Worker
   - Query checks: PGlite in a Web Worker that is killed on timeout
   Nothing here touches the DOM except the microphone recorder.
   ========================================================================= */
(function () {
  "use strict";
  const BASE = (document.currentScript && document.currentScript.src) ? new URL(".", document.currentScript.src).href : "assets/js/";
  const WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm";

  /* ---------------- catalog ---------------- */
  const MODELS = [
    { id: "Qwen3-4B", label: "Balanced", name: "Qwen3 4B", gb: 2.26, vram: 3.5, note: "Good feedback, quick replies on most laptops with a GPU. Recommended." },
    { id: "Qwen3-8B", label: "Best", name: "Qwen3 8B", gb: 4.61, vram: 5.8, note: "Sharpest critique. Needs a strong GPU (6 GB+)." },
    { id: "Qwen3-1.7B", label: "Fast", name: "Qwen3 1.7B", gb: 0.97, vram: 2.1, note: "Snappy, weaker reasoning. Good for older GPUs." },
    { id: "Qwen3-0.6B", label: "Tiny", name: "Qwen3 0.6B", gb: 0.34, vram: 1.4, note: "Smallest. Basic hints only." },
  ];
  const WHISPER = [
    { id: "onnx-community/whisper-base.en", label: "Standard", name: "Whisper base (English)", mb: 77, note: "Accurate for normal speech. Recommended." },
    { id: "onnx-community/whisper-tiny.en", label: "Light", name: "Whisper tiny (English)", mb: 41, note: "Faster, more mistakes." },
    { id: "onnx-community/whisper-small.en", label: "Accurate", name: "Whisper small (English)", mb: 249, note: "Best accuracy, slower to load." },
  ];
  const LS = {
    get: (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  };

  /* ---------------- WebGPU probe ---------------- */
  let gpuInfo = null;
  async function gpu() {
    if (gpuInfo) return gpuInfo;
    if (!("gpu" in navigator)) return (gpuInfo = { ok: false, reason: "This browser has no WebGPU. Use a recent Chrome or Edge on a laptop/desktop." });
    try {
      const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!a) return (gpuInfo = { ok: false, reason: "WebGPU is present but no GPU adapter is available (blocked GPU, remote desktop, or an old driver)." });
      const info = a.info || {};
      gpuInfo = { ok: true, f16: a.features.has("shader-f16"), maxBuf: a.limits.maxBufferSize, vendor: info.vendor || "", arch: info.architecture || "", desc: info.description || "" };
    } catch (e) { gpuInfo = { ok: false, reason: "WebGPU failed to start: " + e.message }; }
    return gpuInfo;
  }
  // q4f16 needs the shader-f16 GPU feature; otherwise use the q4f32 build
  const mlcId = (m, g) => `${m.id}-${g && g.f16 === false ? "q4f32_1" : "q4f16_1"}-MLC`;

  /* ---------------- LLM ---------------- */
  let webllm = null, engine = null, worker = null, loadedId = null, loading = null;
  const lib = () => webllm || import(WEBLLM_URL).then((m) => (webllm = m));
  const llm = {
    MODELS,
    get loadedId() { return loadedId; },
    get busy() { return !!loading; },
    chosen() { const id = LS.get("sqlm.coach.model", MODELS[0].id); return MODELS.find((m) => m.id === id) || MODELS[0]; },
    choose(id) { LS.set("sqlm.coach.model", id); },
    async isCached(m) {
      try { const g = await gpu(); const L = await lib(); return await L.hasModelInCache(mlcId(m, g)); } catch (e) { return false; }
    },
    // load (download on first use) the chosen model; onProgress({progress 0..1, text})
    async load(m, onProgress) {
      const g = await gpu();
      if (!g.ok) throw new Error(g.reason);
      const id = mlcId(m, g);
      if (engine && loadedId === id) return engine;
      if (loading) return loading;
      loading = (async () => {
        const L = await lib();
        if (!worker) worker = new Worker(new URL("workers/llm-worker.js", BASE), { type: "module" });
        const cb = (r) => onProgress && onProgress({ progress: r.progress || 0, text: r.text || "" });
        if (engine) { engine.setInitProgressCallback(cb); await engine.reload(id, { context_window_size: 4096 }); }
        else engine = await L.CreateWebWorkerMLCEngine(worker, id, { initProgressCallback: cb }, { context_window_size: 4096 });
        loadedId = id;
        return engine;
      })();
      try { return await loading; }
      catch (e) { await llm.reset(); throw friendlyLLMError(e); }
      finally { loading = null; }
    },
    // stream a reply; onToken(fullTextSoFar). Returns the final text.
    async chat(messages, { onToken, maxTokens } = {}) {
      if (!engine) throw new Error("The model isn't loaded yet.");
      const thinking = /Qwen3/.test(loadedId);
      const stream = await engine.chat.completions.create({
        messages, stream: true, temperature: 0.4, top_p: 0.9, max_tokens: maxTokens || 700,
        ...(thinking ? { extra_body: { enable_thinking: false } } : {}),
      });
      let text = "";
      try {
        for await (const ch of stream) {
          const d = ch.choices && ch.choices[0] && ch.choices[0].delta && ch.choices[0].delta.content;
          if (d) { text += d; if (onToken) onToken(cleanReply(text)); }
        }
      } catch (e) {
        // a lost GPU device kills the engine: drop it so the next message offers a reload
        if (/device (was )?lost|Instance dropped|Instance reference|GPUDevice/i.test((e && e.message) || "")) await this.reset();
        throw friendlyLLMError(e);
      }
      return cleanReply(text);
    },
    async reset() {
      try { worker && worker.terminate(); } catch (e) { /* gone */ }
      worker = null; engine = null; loadedId = null;
    },
    stop() { try { engine && engine.interruptGenerate(); } catch (e) { /* not generating */ } },
    async unload() { try { engine && await engine.unload(); } catch (e) { /* gone */ } loadedId = null; },
    async remove(m) {
      const g = await gpu(); const L = await lib(); const id = mlcId(m, g);
      if (loadedId === id) await this.unload();
      await L.deleteModelAllInfoInCache(id);
    },
  };
  // drop any <think> block a model emits, and trailing special tokens
  function cleanReply(t) {
    return t.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").replace(/<\|im_end\|>|<\|endoftext\|>/g, "").replace(/^\s+/, "");
  }
  function friendlyLLMError(e) {
    const m = (e && e.message) || String(e);
    if (/out of memory|OOM|allocate|Buffer size|maxBufferSize|too large/i.test(m)) return new Error("Your GPU ran out of memory for this model. Pick a smaller one (Fast or Tiny) in the model menu.");
    if (/device (was )?lost|DXGI|GPU device|Instance dropped|Instance reference/i.test(m)) return new Error("The GPU reset (often memory pressure). Close other GPU-heavy tabs, then press the model button to reload it, or choose a smaller model.");
    if (/fetch|network|Failed to fetch|NetworkError|QuotaExceeded|quota/i.test(m)) return new Error(/quota/i.test(m) ? "Not enough browser storage for the model. Free some disk space or remove another downloaded model." : "The download was interrupted. Check your connection and press Download again: finished parts are kept.");
    return new Error(m);
  }

  /* ---------------- Whisper (speech to text) ---------------- */
  let asrWorker = null, asrLoaded = null, asrLoading = null, asrSeq = 0;
  const asrWait = new Map();
  function asrW() {
    if (asrWorker) return asrWorker;
    asrWorker = new Worker(new URL("workers/whisper-worker.js", BASE), { type: "module" });
    asrWorker.onmessage = (e) => {
      const d = e.data || {}, w = asrWait.get(d.id);
      if (!w) return;
      if (d.type === "progress") { w.onProgress && w.onProgress(d); return; }
      asrWait.delete(d.id);
      d.ok ? w.resolve(d) : w.reject(new Error(d.err));
    };
    asrWorker.onerror = (e) => { asrWait.forEach((w) => w.reject(new Error(e.message || "Speech worker crashed"))); asrWait.clear(); asrWorker = null; asrLoaded = null; };
    return asrWorker;
  }
  const asrCall = (msg, onProgress) => new Promise((resolve, reject) => {
    const id = ++asrSeq; asrWait.set(id, { resolve, reject, onProgress });
    asrW().postMessage({ ...msg, id }, msg.audio ? [msg.audio.buffer] : []);
  });
  const asr = {
    MODELS: WHISPER,
    get loadedId() { return asrLoaded; },
    chosen() { const id = LS.get("sqlm.coach.asr", WHISPER[0].id); return WHISPER.find((m) => m.id === id) || WHISPER[0]; },
    choose(id) { LS.set("sqlm.coach.asr", id); },
    async isCached(m) {
      try {
        const c = await caches.open("transformers-cache");
        return !!(await c.match(`https://huggingface.co/${m.id}/resolve/main/onnx/decoder_model_merged_quantized.onnx`));
      } catch (e) { return false; }
    },
    async load(m, onProgress) {
      if (asrLoaded === m.id) return;
      if (asrLoading) return asrLoading;
      asrLoading = asrCall({ type: "load", model: m.id }, onProgress).then(() => { asrLoaded = m.id; });
      try { await asrLoading; } finally { asrLoading = null; }
    },
    async transcribe(audio) { const r = await asrCall({ type: "run", audio }); return fixSQLWords(r.text || ""); },
    async remove(m) {
      const c = await caches.open("transformers-cache");
      const keys = await c.keys();
      await Promise.all(keys.filter((k) => k.url.includes(`/${m.id}/`)).map((k) => c.delete(k)));
      if (asrLoaded === m.id) { asrWorker && asrWorker.terminate(); asrWorker = null; asrLoaded = null; }
    },
  };

  // Whisper doesn't know SQL jargon well: fix the usual mishearings
  const FIXES = [
    [/\bsequel\b/gi, "SQL"], [/\bS\.Q\.L\.?/g, "SQL"], [/\bmy sequel\b/gi, "MySQL"], [/\bpost ?gres(?: ?Q ?L)?\b/gi, "PostgreSQL"],
    [/\b(co ?a ?lesce|coalesce|koalas|co-alesce|quality?s)\b/gi, "COALESCE"], [/\bnull ?if\b/gi, "NULLIF"], [/\bif ?null\b/gi, "IFNULL"],
    [/\bdense ?rank\b/gi, "DENSE_RANK"], [/\brow ?number\b/gi, "ROW_NUMBER"], [/\bpartition by\b/gi, "PARTITION BY"],
    [/\bgroup by\b/gi, "GROUP BY"], [/\border by\b/gi, "ORDER BY"], [/\bhaving\b/gi, "HAVING"], [/\bwhere clause\b/gi, "WHERE clause"],
    [/\bleft join\b/gi, "LEFT JOIN"], [/\binner join\b/gi, "INNER JOIN"], [/\bself[- ]join\b/gi, "self-join"], [/\banti[- ]join\b/gi, "anti-join"],
    [/\bC ?T ?E'?s\b/g, "CTEs"], [/\bC ?T ?E\b/g, "CTE"], [/\bsee tea?\b/gi, "CTE"], [/\bunion all\b/gi, "UNION ALL"],
    [/\bcount distinct\b/gi, "COUNT(DISTINCT …)"], [/\bis null\b/gi, "IS NULL"], [/\bis not null\b/gi, "IS NOT NULL"],
    [/\blag\b/gi, "LAG"], [/\blead\b(?= (function|of|by|over))/gi, "LEAD"], [/\bnot exists\b/gi, "NOT EXISTS"], [/\bnot in\b/gi, "NOT IN"],
    [/\bdistinct\b/gi, "DISTINCT"], [/\bwindow function\b/gi, "window function"],
  ];
  function fixSQLWords(t) { let s = t.trim(); FIXES.forEach(([re, to]) => { s = s.replace(re, to); }); return s; }

  /* ---------------- microphone ---------------- */
  // start() → { stop(): Promise<Float32Array 16 kHz mono>, cancel(), level(): 0..1 }
  async function record({ maxSec = 120, onAuto } = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("This browser can't record audio.");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser();
    an.fftSize = 512; src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
    rec.start(250);
    const t0 = Date.now();
    const timer = setTimeout(() => onAuto && onAuto(), maxSec * 1000);
    const cleanup = () => { clearTimeout(timer); stream.getTracks().forEach((t) => t.stop()); ctx.close().catch(() => {}); };
    return {
      started: t0,
      level() { an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); return Math.min(1, m / 64); },
      cancel() { try { rec.stop(); } catch (e) { /* stopped */ } cleanup(); },
      stop() {
        return new Promise((resolve, reject) => {
          rec.onstop = async () => {
            cleanup();
            try {
              const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
              const ab = await blob.arrayBuffer();
              const dec = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 16000);
              const audio = await dec.decodeAudioData(ab);
              resolve(await to16kMono(audio));
            } catch (e) { reject(new Error("Couldn't decode the recording: " + e.message)); }
          };
          try { rec.stop(); } catch (e) { reject(e); }
        });
      },
    };
  }
  async function to16kMono(audio) {
    const len = Math.ceil(audio.duration * 16000);
    if (!len) return new Float32Array(0);
    const off = new OfflineAudioContext(1, len, 16000);
    const s = off.createBufferSource(); s.buffer = audio; s.connect(off.destination); s.start();
    const r = await off.startRendering();
    return r.getChannelData(0).slice();
  }

  /* ---------------- query checks (killable worker) ---------------- */
  // The worker first downloads and starts PGlite (a few MB, slow on a weak
  // connection). That start-up gets a long, separate timeout, so a slow
  // download is never reported as "your query ran too long".
  let ckWorker = null, ckSeq = 0, ckReady = null;
  const ckWait = new Map();
  function ckW() {
    if (ckWorker) return ckWorker;
    ckWorker = new Worker(new URL("workers/check-worker.js", BASE));
    ckWorker.onmessage = (e) => { const d = e.data || {}, w = ckWait.get(d.id); if (!w) return; ckWait.delete(d.id); clearTimeout(w.t); d.ok ? w.resolve(d.r) : w.reject(new Error(d.err)); };
    ckWorker.onerror = (e) => { ckWait.forEach((w) => { clearTimeout(w.t); w.reject(new Error(e.message || "Checker crashed")); }); ckWait.clear(); ckWorker = null; ckReady = null; };
    return ckWorker;
  }
  function post(args, timeoutMs, onTimeout) {
    return new Promise((resolve, reject) => {
      const id = ++ckSeq;
      const t = setTimeout(() => {
        ckWait.delete(id);
        if (ckWorker) { ckWorker.terminate(); ckWorker = null; ckReady = null; }
        onTimeout(resolve, reject);
      }, timeoutMs);
      ckWait.set(id, { resolve, reject, t });
      ckW().postMessage({ id, args });
    });
  }
  // start the checker's PostgreSQL in the background (called when the chat opens)
  function warmCheck() {
    if (!ckReady) {
      ckReady = post({ op: "warm" }, 90000, (res, rej) => rej(new Error("The in-browser PostgreSQL didn't start within 90 s. Check your connection and try again.")));
      ckReady.catch(() => { ckReady = null; });
    }
    return ckReady;
  }
  async function check(args, timeoutMs = 12000) {
    await warmCheck();
    return post(args, timeoutMs, (resolve) => {
      const r = { ran: true, timeout: true, lint: [], error: `The query ran for over ${Math.round(timeoutMs / 1000)} s and was stopped.`, errorHelp: "Usually a recursive CTE with no stop condition, or a join with a missing ON (a cross join that explodes)." };
      r.facts = `Running the learner's query TIMED OUT (over ${Math.round(timeoutMs / 1000)} s). Likely a recursive CTE without a stop condition or a missing join condition.`;
      resolve(r);
    });
  }

  /* ---------------- storage helpers ---------------- */
  async function storage() {
    const out = { persisted: false, quota: 0, usage: 0 };
    try { if (navigator.storage && navigator.storage.persisted) out.persisted = await navigator.storage.persisted(); } catch (e) { /* n/a */ }
    try { if (navigator.storage && navigator.storage.estimate) Object.assign(out, await navigator.storage.estimate()); } catch (e) { /* n/a */ }
    return out;
  }
  async function persist() { try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch (e) { return false; } }

  // tests can swap in a fake engine: window.SQLM_COACH_ENGINE = { load, chat, stop, isCached }
  window.SQLM_AI = { gpu, llm, asr, record, check, warmCheck, storage, persist, fixSQLWords, cleanReply, MODELS, WHISPER, BASE };
})();
