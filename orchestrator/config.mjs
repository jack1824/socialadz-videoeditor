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
export const MODEL = process.env.SF_MODEL || undefined; // e.g. "opus" | "sonnet"; undefined = Claude Code default
export const MAX_TURNS = Number(process.env.SF_MAX_TURNS || 90);
export const MAX_FIX_ROUNDS = Number(process.env.SF_MAX_FIX_ROUNDS || 2);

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
