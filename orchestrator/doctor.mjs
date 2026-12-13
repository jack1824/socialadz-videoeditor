// Checks that every dependency StyleForge needs is installed. `npm run doctor` or GET /api/doctor.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PY_ABS as PY } from "./config.mjs";

function check(name, cmd, args, { required = true, parse = (s) => s.split("\n")[0], hint = "" } = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  const ok = r.status === 0;
  return { name, ok, required, detail: ok ? parse((r.stdout || r.stderr || "").trim()) : (r.error?.message || r.stderr || "").trim().slice(0, 200), hint };
}

const pyMod = (mod, required, hint) =>
  check(`python: ${mod}`, PY, ["-c", `import ${mod} as m;print(getattr(m,'__version__','ok'))`], { required, hint });

export async function runDoctor() {
  const checks = [
    check("node", process.execPath, ["--version"]),
    check("ffmpeg", "ffmpeg", ["-version"], { hint: "Install FFmpeg 6+ (winget install Gyan.FFmpeg / brew install ffmpeg / apt install ffmpeg)" }),
    check("ffprobe", "ffprobe", ["-version"]),
    check("python (>=3.10)", PY, ["--version"], { hint: "Install Python 3.10+" }),
    pyMod("numpy", true, "pip install -r requirements.txt"),
    pyMod("cv2", true, "pip install opencv-python-headless"),
    pyMod("PIL", true, "pip install pillow"),
    pyMod("scenedetect", false, "pip install scenedetect (better cut detection; ffmpeg fallback otherwise)"),
    pyMod("librosa", false, "pip install librosa soundfile (beat detection / beat-synced cuts)"),
    pyMod("faster_whisper", false, "pip install faster-whisper (captions)"),
    pyMod("yt_dlp", false, "pip install yt-dlp (reference links)"),
    pyMod("rembg", false, "pip install rembg (photo background removal)"),
    check("claude CLI", "claude", ["--version"], { required: false, hint: "npm install -g @anthropic-ai/claude-code, then run `claude` once to log in" }),
  ];
  const ff = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout || "";
  for (const f of ["xfade", "lut3d", "ass", "drawtext", "sidechaincompress", "loudnorm"]) {
    checks.push({ name: `ffmpeg filter: ${f}`, ok: new RegExp(`\\s${f}\\s`).test(ff), required: f !== "ass", hint: f === "ass" || f === "drawtext" ? "Use a full FFmpeg build (with libass/freetype)" : "" });
  }
  let sdk = { name: "Claude Agent SDK", ok: false, required: true, hint: "cd orchestrator && npm install" };
  try { await import("@anthropic-ai/claude-agent-sdk"); sdk.ok = true; sdk.detail = "installed"; } catch (e) { sdk.detail = e.message.slice(0, 120); }
  checks.push(sdk);
  return { ok: checks.every((c) => c.ok || !c.required), python: PY, checks };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await runDoctor();
  for (const c of r.checks) {
    const mark = c.ok ? "✔" : c.required ? "✘" : "–";
    console.log(`${mark} ${c.name.padEnd(28)} ${c.ok ? c.detail || "" : c.hint || c.detail || ""}`);
  }
  console.log(r.ok ? "\nAll required pieces are installed." : "\nSome required pieces are missing (✘). See hints above.");
  process.exit(r.ok ? 0 : 1);
}
