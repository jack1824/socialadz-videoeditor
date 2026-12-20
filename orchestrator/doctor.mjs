// Checks that every dependency StyleForge needs is installed. `npm run doctor` or GET /api/doctor.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PY_ABS as PY, PY_TTS, TTS_SETUP_COMMAND, ROOT } from "./config.mjs";
import path from "node:path";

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
    pyMod("opentimelineio", false, "pip install opentimelineio==0.18.1 OpenTimelineIO-Plugins==0.18.1 (hand-off export to other editors: tools/export_otio.py)"),
    check("claude CLI", "claude", ["--version"], { required: false, hint: "npm install -g @anthropic-ai/claude-code, then run `claude` once to log in" }),
  ];
  const ff = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout || "";
  for (const f of ["xfade", "lut3d", "ass", "drawtext", "sidechaincompress", "loudnorm"]) {
    checks.push({ name: `ffmpeg filter: ${f}`, ok: new RegExp(`\\s${f}\\s`).test(ff), required: f !== "ass", hint: f === "ass" || f === "drawtext" ? "Use a full FFmpeg build (with libass/freetype)" : "" });
  }
  // optional: the draft voice-over (T26) in its own venv; OK when .venv-tts runs draft_vo.py --list-voices (model present)
  const ttsHint = `optional (draft voice-over): make .venv-tts from requirements-tts.txt, then run ${TTS_SETUP_COMMAND} once`;
  checks.push(PY_TTS
    ? { ...check("draft voice (Kokoro)", PY_TTS, [path.join(ROOT, "tools", "draft_vo.py"), "--list-voices"], { required: false, hint: ttsHint,
        parse: (s) => { try { const j = JSON.parse(s.slice(s.indexOf("{"))); return `${j.voices.length} voices, default ${j.default}`; } catch { return "ok"; } } }) }
    : { name: "draft voice (Kokoro)", ok: false, required: false, detail: "not set up", hint: ttsHint });
  let sdk = { name: "Claude Agent SDK", ok: false, required: true, hint: "cd orchestrator && npm install" };
  try { await import("@anthropic-ai/claude-agent-sdk"); sdk.ok = true; sdk.detail = "installed"; } catch (e) { sdk.detail = e.message.slice(0, 120); }
  checks.push(sdk);
  return { ok: checks.every((c) => c.ok || !c.required), python: PY, checks };
}

// `node doctor.mjs --sessions [stage ...]`: start each stage's job session init-only (a hook blocks the prompt, so
// no model turn and no cost) and check what it loads: at most 8 skills, no plugin skills, no plugin MCP servers.
export async function checkStageSessions(stages, { maxSkills = 8 } = {}) {
  const { inspectStageSession } = await import("./claude.mjs");
  const rows = [];
  for (const stage of stages) {
    const r = await inspectStageSession(stage);
    const i = r.init || {};
    const problems = [];
    if (!r.init) problems.push("no init message");
    if ((i.skills_count ?? 0) > maxSkills) problems.push(`${i.skills_count} skills (max ${maxSkills})`);
    if (i.plugin_skills?.length) problems.push(`plugin skills: ${i.plugin_skills.join(", ")}`);
    if (i.mcp_servers?.length) problems.push(`MCP servers: ${i.mcp_servers.join(", ")}`);
    if (r.result?.num_turns) problems.push(`${r.result.num_turns} model turn(s) ran`);
    const project = Object.entries(i.agent_models || {}).filter(([n]) => /^(style-analyst|creative-director|edit-planner|motion-designer|sound-designer|video-editor|qc-reviewer|photo-editor)$/.test(n));
    const notPinned = project.filter(([, m]) => m !== i.model).map(([n, m]) => `${n}=${m}`);
    if (notPinned.length) problems.push(`agents not on ${i.model}: ${notPinned.join(", ")}`);
    const { stageAgent } = await import("./stages.mjs");
    if (stageAgent(stage) && i.agent_tool) problems.push("top-level stage still offers the Agent tool");
    rows.push({ stage, ok: !problems.length, problems, model: i.model, effort: i.effort, skills: i.skills, agents_count: i.agents_count, agent_tool: i.agent_tool, mcp_servers: i.mcp_servers, cost_usd: r.result?.cost_usd ?? null });
  }
  return rows;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--sessions")) {
  const { STAGES } = await import("./stages.mjs");
  const asked = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const rows = await checkStageSessions(asked.length ? asked : Object.keys(STAGES));
  for (const r of rows) {
    console.log(`${r.ok ? "✔" : "✘"} ${r.stage.padEnd(13)} model ${r.model} effort ${r.effort}  skills ${r.skills?.length ?? "?"}: ${(r.skills || []).join(", ")}  agents ${r.agents_count}${r.agent_tool === false ? " (no Agent tool)" : ""}  mcp [${(r.mcp_servers || []).join(", ")}]  cost $${r.cost_usd}${r.ok ? "" : "  <- " + r.problems.join("; ")}`);
  }
  process.exit(rows.every((r) => r.ok) ? 0 : 1);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await runDoctor();
  for (const c of r.checks) {
    const mark = c.ok ? "✔" : c.required ? "✘" : "–";
    console.log(`${mark} ${c.name.padEnd(28)} ${c.ok ? c.detail || "" : c.hint || c.detail || ""}`);
  }
  console.log(r.ok ? "\nAll required pieces are installed." : "\nSome required pieces are missing (✘). See hints above.");
  process.exit(r.ok ? 0 : 1);
}
