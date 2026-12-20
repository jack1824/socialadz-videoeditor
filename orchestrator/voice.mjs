// Draft voice-over (T26): whether the local Kokoro voice is usable, and the voices it has. tools/draft_vo.py runs in
// the separate .venv-tts (config PY_TTS). Nothing here downloads anything: a missing model is reported with the
// command the user runs once in a terminal (TTS_SETUP_COMMAND).
import { execFile } from "node:child_process";
import path from "node:path";
import { ROOT, PY_TTS, TTS_SETUP_COMMAND } from "./config.mjs";

export const DRAFT_VOICE_TOOL = path.join(ROOT, "tools", "draft_vo.py");
export const DEFAULT_VOICE = "af_heart";

const NOT_INSTALLED = `The draft voice is optional and not set up on this computer. To use it, create .venv-tts from requirements-tts.txt (README, "Draft voice-over"), then run this once in a terminal: ${TTS_SETUP_COMMAND}`;
const NO_MODEL = `The draft voice model is not downloaded yet. Run this once in a terminal (about 120 MB): ${TTS_SETUP_COMMAND} - StyleForge never downloads it for you.`;

/** Plain-words reason for a draft_vo.py error (model missing, venv missing, other). */
export function voiceProblem(error) {
  const e = String(error || "");
  if (!PY_TTS) return NOT_INSTALLED;
  if (/--setup|model files are missing/i.test(e)) return NO_MODEL;
  if (/kokoro-onnx is not installed|No module named/i.test(e)) return NOT_INSTALLED;
  return `The draft voice could not run: ${e.slice(-300) || "no result"}`;
}

const LANG = { a: "US English", b: "UK English", e: "Spanish", f: "French", h: "Hindi", i: "Italian", j: "Japanese", p: "Portuguese (BR)", z: "Chinese" };
/** "af_heart" -> "Heart (US English, female)". */
export function voiceLabel(v) {
  const m = String(v).match(/^([a-z])([fm])_(.+)$/);
  if (!m) return String(v);
  const name = m[3].replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return `${name} (${LANG[m[1]] || m[1]}, ${m[2] === "f" ? "female" : "male"})`;
}

let cache = null; // { at, value } of a usable voice list (an unusable one is checked again on every call)
const run = (args, timeout = 30000) => new Promise((resolve) => {
  execFile(PY_TTS, [DRAFT_VOICE_TOOL, ...args], { cwd: ROOT, timeout, env: { ...process.env, PYTHONIOENCODING: "utf-8" } }, (err, stdout, stderr) => {
    let json = null;
    const s = String(stdout || "");
    try { json = s.includes("{") ? JSON.parse(s.slice(s.indexOf("{"))) : null; } catch {}
    resolve({ ok: !err && json?.ok !== false, json, error: json?.error || (err ? String(stderr || err.message).slice(-400) : "") });
  });
});

/** {available, voices: [{id, label}], default, message}. Loads Kokoro once (about a second) and keeps the list 10 min. */
export async function draftVoiceStatus({ fresh = false } = {}) {
  if (!PY_TTS) return { available: false, voices: [], default: DEFAULT_VOICE, message: NOT_INSTALLED, setup: TTS_SETUP_COMMAND };
  if (!fresh && cache && Date.now() - cache.at < 600000) return cache.value;
  const r = await run(["--list-voices"]);
  if (!r.ok || !Array.isArray(r.json?.voices)) return { available: false, voices: [], default: DEFAULT_VOICE, message: voiceProblem(r.error), setup: TTS_SETUP_COMMAND };
  const value = { available: true, voices: r.json.voices.map((id) => ({ id, label: voiceLabel(id) })), default: r.json.default || DEFAULT_VOICE, message: "" };
  cache = { at: Date.now(), value };
  return value;
}

/** A voice id draft_vo.py accepts (letters, digits, underscore); anything else -> the default. */
export const cleanVoice = (v) => (/^[a-z]{2}_[a-z0-9_]{1,30}$/.test(String(v || "")) ? String(v) : DEFAULT_VOICE);
