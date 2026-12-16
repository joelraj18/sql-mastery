/* Whisper speech-to-text (transformers.js, 8-bit weights on WebAssembly).
   Weights are cached by the browser after the first download. */
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js";
env.allowLocalModels = false;
env.useBrowserCache = true;

let asr = null, current = null;
self.onmessage = async (e) => {
  const { id, type, model, audio } = e.data || {};
  try {
    if (type === "load") {
      if (current !== model) {
        asr = null; current = null;
        const files = new Map();
        asr = await pipeline("automatic-speech-recognition", model, {
          dtype: "q8", device: "wasm",
          progress_callback: (p) => {
            if (p.status !== "progress" && p.status !== "done") return;
            const f = files.get(p.file) || { loaded: 0, total: 0 };
            if (p.total) f.total = p.total;
            f.loaded = p.status === "done" ? f.total || f.loaded : p.loaded || 0;
            files.set(p.file, f);
            let L = 0, T = 0;
            files.forEach((v) => { L += v.loaded; T += v.total; });
            if (T > 1e6) self.postMessage({ id, type: "progress", progress: Math.min(1, L / T), text: `${(L / 1e6).toFixed(0)} / ${(T / 1e6).toFixed(0)} MB` });
          },
        });
        current = model;
      }
      self.postMessage({ id, ok: true });
    } else if (type === "run") {
      if (!asr) throw new Error("Speech model not loaded");
      if (!audio || audio.length < 1600) { self.postMessage({ id, ok: true, text: "" }); return; }
      const out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5 });
      self.postMessage({ id, ok: true, text: (out && out.text) || "" });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, err: String((err && err.message) || err) });
  }
};
