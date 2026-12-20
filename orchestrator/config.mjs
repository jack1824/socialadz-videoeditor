import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, "..");
export const TOOLS = path.join(ROOT, "tools");
export const JOBS_DIR = path.join(ROOT, "workspace", "jobs");
export const STYLES_DIR = path.join(ROOT, "styles");
// Ready-made templates (templates/<id>/template.json). SF_TEMPLATES_DIR points tests at a fake catalogue.
export const TEMPLATES_DIR = process.env.SF_TEMPLATES_DIR ? path.resolve(process.env.SF_TEMPLATES_DIR) : path.join(ROOT, "templates");
export const UI_DIR = path.join(ROOT, "ui");
export const HOST = "127.0.0.1"; // local only - never bind to 0.0.0.0
export const PORT = Number(process.env.SF_PORT || 4777);
// Model for every Claude stage (and the agents' frontmatter pins the same model). SF_MODEL overrides the stages.
export const MODEL = process.env.SF_MODEL || "claude-opus-5-5";
export const MAX_TURNS = Number(process.env.SF_MAX_TURNS || 40);

// Budgets in USD (user decision Q2). Per job: all Claude stages of one job together, including revisions and studio
// asks. Per stage: the cap of one stage run; a stage gets min(stage cap, what is left of the job budget).
// Override with env: SF_BUDGET_JOB=8, SF_BUDGET_PLAN=3, SF_BUDGET_REPAIR=1, ... (keys below, upper-case).
const usd = (v, d) => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 0 ? n : d;
};
export const JOB_BUDGET_USD = usd(process.env.SF_BUDGET_JOB, 6);
export const STAGE_BUDGET_DEFAULTS = { plan: 2.5, brief: 1, critic: 1, analyze: 1, motion: 1, sound: 1, repair: 0.75, studio: 0.75, photo: 1 };
export const STAGE_BUDGETS_USD = Object.fromEntries(
  Object.entries(STAGE_BUDGET_DEFAULTS).map(([k, d]) => [k, usd(process.env[`SF_BUDGET_${k.toUpperCase()}`], d)]),
);
// A stage is not started with less than this left in the job budget.
export const MIN_STAGE_BUDGET_USD = 0.05;
// Automatic fix rounds after the deterministic QC (tools/qc.py) finds technical failures: one Claude repair + re-render
// each. Taste notes from QC and the critic never trigger a round; they go to the user.
export const MAX_FIX_ROUNDS = (() => {
  const n = Number(process.env.SF_MAX_FIX_ROUNDS);
  return process.env.SF_MAX_FIX_ROUNDS != null && process.env.SF_MAX_FIX_ROUNDS !== "" && Number.isInteger(n) && n >= 0 ? n : 1;
})();
// Footage preflight gate: when tools/preflight.py has warnings (not just notes), the job waits for the user's
// "Continue" / "Add more footage" before the first Claude stage. SF_PREFLIGHT_GATE=off (or job option
// preflight_gate: false) shows the warnings without stopping.
export const PREFLIGHT_GATE = !/^(0|off|false|no)$/i.test(String(process.env.SF_PREFLIGHT_GATE ?? "").trim());
// Creative brief stage + gate 1 before planning (T11, user decision Q6: on, with "Skip brief"). SF_BRIEF=off or job
// option brief: false plans straight from the user's text, as before.
export const BRIEF_ENABLED = !/^(0|off|false|no)$/i.test(String(process.env.SF_BRIEF ?? "").trim());
// The critic (qc-reviewer, a Claude stage) after the deterministic QC. SF_CRITIC=off skips it (no Claude after approval).
export const CRITIC_ENABLED = !/^(0|off|false|no)$/i.test(String(process.env.SF_CRITIC ?? "").trim());

fs.mkdirSync(JOBS_DIR, { recursive: true });
fs.mkdirSync(STYLES_DIR, { recursive: true });

function pyWorks(cmd) {
  const r = spawnSync(cmd, ["-c", "import sys;print(sys.version_info[:2]>=(3,10))"], { encoding: "utf8", shell: false });
  return r.status === 0 && r.stdout.trim() === "True";
}

export const PY = (() => {
  if (process.env.SF_PY) return process.env.SF_PY;
  // Prefer the project virtualenv made by scripts/setup (relative path: Claude and tools run with cwd = repo root)
  for (const rel of [".venv/bin/python", ".venv/Scripts/python.exe"]) {
    if (fs.existsSync(path.join(ROOT, rel)) && pyWorks(path.join(ROOT, rel))) return rel;
  }
  for (const c of ["python3", "python", "py"]) if (pyWorks(c)) return c;
  return "python3";
})();

// Absolute form for spawning processes from any working directory.
export const PY_ABS = PY.includes("/") || PY.includes("\\") ? path.resolve(ROOT, PY) : PY;

// Draft voice-over (T26, optional): tools/draft_vo.py runs in its own venv (.venv-tts, requirements-tts.txt) with the
// Kokoro model in models/kokoro/. SF_TTS_PY points at another interpreter (tests, a shared checkout). null = not set
// up. The server never downloads the model: the user runs TTS_SETUP_COMMAND once in a terminal.
export const PY_TTS = (() => {
  if (process.env.SF_TTS_PY) return path.resolve(ROOT, process.env.SF_TTS_PY);
  const p = path.join(ROOT, ".venv-tts", "bin", "python");
  return fs.existsSync(p) ? p : null;
})();
export const TTS_SETUP_COMMAND = ".venv-tts/bin/python tools/draft_vo.py --setup";
