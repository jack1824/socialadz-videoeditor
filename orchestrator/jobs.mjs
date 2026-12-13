// Job store: one folder per job, state in job.json, live events over an EventEmitter.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { JOBS_DIR } from "./config.mjs";

const bus = new EventEmitter();
bus.setMaxListeners(100);

export const SUBDIRS = ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"];

export function newJobId() {
  const d = new Date();
  const stamp = d.toISOString().slice(0, 10).replace(/-/g, "") + "-" + d.toTimeString().slice(0, 8).replace(/:/g, "");
  return `${stamp}-${crypto.randomBytes(2).toString("hex")}`;
}

export function jobDir(id) {
  if (!/^[\w-]+$/.test(id)) throw new Error("bad job id");
  return path.join(JOBS_DIR, id);
}

export function createJobFolders(id) {
  const dir = jobDir(id);
  for (const s of SUBDIRS) fs.mkdirSync(path.join(dir, s), { recursive: true });
  return dir;
}

export function readJob(id) {
  const p = path.join(jobDir(id), "job.json");
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function writeJob(job) {
  job.updatedAt = new Date().toISOString();
  const p = path.join(jobDir(job.id), "job.json");
  fs.writeFileSync(p + ".tmp", JSON.stringify(job, null, 2));
  fs.renameSync(p + ".tmp", p);
  emit(job.id, { type: "job", job: publicJob(job) });
  return job;
}

export function updateJob(id, fn) {
  const job = readJob(id);
  fn(job);
  return writeJob(job);
}

export function listJobs() {
  if (!fs.existsSync(JOBS_DIR)) return [];
  return fs
    .readdirSync(JOBS_DIR)
    .map((id) => {
      try { return readJob(id); } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .map(publicJob);
}

const ARTIFACTS = [
  ["reference_sheet", "analysis/ref_contact_sheet.jpg"],
  ["hook_sheet", "analysis/ref_hook_sheet.jpg"],
  ["style_profile_md", "analysis/style_profile.md"],
  ["style_profile", "analysis/style_profile.json"],
  ["grade_preview", "analysis/grade_preview.jpg"],
  ["plan_summary", "plan/plan_summary.md"],
  ["edit_plan", "plan/edit_plan.json"],
  ["photo_plan", "plan/photo_plan.json"],
  ["photo_preview", "work/preview/before_after.jpg"],
  ["stills", "work/stills/stills_sheet.jpg"],
  ["qc_review", "qc/review.json"],
  ["qc_sheet", "qc/output_contact_sheet.jpg"],
  ["before_after", "output/before_after.jpg"],
];

export function publicJob(job) {
  const dir = jobDir(job.id);
  const artifacts = {};
  for (const [k, rel] of ARTIFACTS) {
    const p = path.join(dir, rel);
    if (fs.existsSync(p)) artifacts[k] = { path: rel, mtime: fs.statSync(p).mtimeMs };
  }
  const outDir = path.join(dir, "output");
  const outputs = fs.existsSync(outDir)
    ? fs.readdirSync(outDir).filter((f) => !f.startsWith(".") && f !== "before_after.jpg").map((f) => `output/${f}`)
    : [];
  const footage = path.join(dir, "analysis/footage");
  const sheets = fs.existsSync(footage) ? fs.readdirSync(footage).filter((f) => f.endsWith("_sheet.jpg")).map((f) => `analysis/footage/${f}`) : [];
  return { ...job, artifacts, outputs, footage_sheets: sheets };
}

// ---------- events ----------
export function emit(id, ev) {
  ev.t = Date.now();
  bus.emit(id, ev);
  if (ev.type !== "job") {
    try {
      fs.appendFileSync(path.join(jobDir(id), "logs", "events.jsonl"), JSON.stringify(ev) + "\n");
    } catch {}
  }
}
export function subscribe(id, fn) {
  bus.on(id, fn);
  return () => bus.off(id, fn);
}
export function recentEvents(id, n = 400) {
  const p = path.join(jobDir(id), "logs", "events.jsonl");
  if (!fs.existsSync(p)) return [];
  const lines = fs.readFileSync(p, "utf8").trim().split("\n");
  return lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
