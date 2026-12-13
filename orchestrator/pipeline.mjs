// Job pipeline: deterministic prep in Python, creative stages via Claude subagents,
// a human approval gate before the expensive render, then QC with bounded fix rounds.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT, TOOLS, PY, PY_ABS, STYLES_DIR, MAX_FIX_ROUNDS } from "./config.mjs";
import { jobDir, readJob, updateJob, emit } from "./jobs.mjs";
import { runClaudeStage } from "./claude.mjs";
import { prompts } from "./prompts.mjs";

const FLOW = {
  video: { pre: ["prepare", "analyze", "plan"], post: ["render", "review"] },
  photo: { pre: ["prepare", "photo_plan"], post: ["photo_render", "photo_review"] },
};
const PLAN_STAGE = { video: "plan", photo: "photo_plan" };
const FIX_STAGE = { video: "fix", photo: "photo_fix" };
const REVIEW_STAGE = { video: "review", photo: "photo_review" };

// ---------- single-worker queue (renders are CPU heavy; one job at a time) ----------
const queue = [];
let busy = false;
const running = new Map(); // id -> { abort, child }

function enqueue(id, fn) {
  updateJob(id, (j) => { j.status = "queued"; });
  queue.push({ id, fn });
  pump();
}
async function pump() {
  if (busy) return;
  const next = queue.shift();
  if (!next) return;
  busy = true;
  const ctl = { abort: new AbortController(), child: null };
  running.set(next.id, ctl);
  try {
    await next.fn(ctl);
  } catch (e) {
    const cancelled = ctl.abort.signal.aborted;
    updateJob(next.id, (j) => {
      j.status = cancelled ? "cancelled" : "failed";
      j.error = cancelled ? null : String(e.message || e);
    });
    emit(next.id, { type: cancelled ? "cancelled" : "error", text: String(e.message || e) });
  } finally {
    running.delete(next.id);
    busy = false;
    pump();
  }
}

export function cancel(id) {
  const qi = queue.findIndex((q) => q.id === id);
  if (qi >= 0) {
    queue.splice(qi, 1);
    updateJob(id, (j) => { j.status = "cancelled"; });
    return true;
  }
  const r = running.get(id);
  if (!r) return false;
  r.abort.abort();
  if (r.child) r.child.kill("SIGTERM");
  return true;
}

// ---------- python tools ----------
function runTool(id, ctl, script, args) {
  return new Promise((resolve, reject) => {
    emit(id, { type: "tool", who: "orchestrator", name: script, detail: args.map((a) => (a.startsWith(ROOT) ? path.relative(ROOT, a) : a)).join(" ") });
    const child = spawn(PY_ABS, [path.join(TOOLS, script), ...args], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    ctl.child = child;
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => {
      err += d;
      const line = String(d).trim();
      if (line && !/Warning|warn\(/i.test(line)) emit(id, { type: "tool_log", text: line.slice(-300) });
    });
    child.on("error", (e) => reject(new Error(`could not start ${PY}: ${e.message}`)));
    child.on("close", (code) => {
      ctl.child = null;
      let parsed = null;
      const start = out.indexOf("{");
      try { parsed = JSON.parse(out.slice(start)); } catch {}
      if (code !== 0 || (parsed && parsed.ok === false)) {
        return reject(new Error(`${script} failed: ${(parsed && parsed.error) || err.slice(-800) || out.slice(-800)}`));
      }
      resolve(parsed || {});
    });
  });
}

const firstMedia = (dir) =>
  fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith(".")).map((f) => path.join(dir, f)) : [];

// ---------- stages ----------
async function prepare(id, ctl) {
  const job = readJob(id);
  const dir = jobDir(id);
  const o = job.options || {};
  const analysis = path.join(dir, "analysis");
  if (o.style_preset) {
    const src = path.join(STYLES_DIR, o.style_preset);
    if (!fs.existsSync(src)) throw new Error(`style preset not found: ${o.style_preset}`);
    for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(analysis, f));
    emit(id, { type: "info", text: `Loaded style preset "${o.style_preset}"` });
  } else {
    let refs = firstMedia(path.join(dir, "reference"));
    if (!refs.length && job.referenceUrl) {
      await runTool(id, ctl, "fetch_reference.py", ["--url", job.referenceUrl, "--out", path.join(dir, "reference")]);
      refs = firstMedia(path.join(dir, "reference"));
    }
    if (!refs.length && !o.no_reference) throw new Error("No reference: add a link, upload a reference file, pick a saved style, or tick 'No reference'.");
    if (refs.length) {
      const input = refs.length === 1 ? refs[0] : path.join(dir, "reference");
      const args = ["--input", input, "--out", analysis];
      if (o.analyze_reference_speech) args.push("--transcribe");
      await runTool(id, ctl, "analyze_reference.py", args);
    } else {
      emit(id, { type: "info", text: "No reference - the plan will follow your brief only." });
    }
  }
  const fa = ["--input", path.join(dir, "input"), "--out", path.join(analysis, "footage")];
  if (job.type === "video" && o.captions) fa.push("--transcribe");
  await runTool(id, ctl, "index_footage.py", fa);
}

async function claudeStage(id, ctl, stage) {
  const job = readJob(id);
  const dir = jobDir(id);
  const rel = path.relative(ROOT, dir).split(path.sep).join("/");
  if (stage === "analyze" && job.options?.style_preset && fs.existsSync(path.join(dir, "analysis/style_profile.json"))) {
    emit(id, { type: "info", text: "Style profile comes from the preset - skipping analysis." });
    return;
  }
  if (stage === "analyze" && !fs.existsSync(path.join(dir, "analysis/metrics.json"))) {
    emit(id, { type: "info", text: "No reference to analyse - skipping." });
    return;
  }
  const prompt = prompts[stage](job, rel).replaceAll("<python>", PY);
  const res = await runClaudeStage({ jobDir: dir, stage, prompt, emit: (ev) => emit(id, ev), abort: ctl.abort });
  updateJob(id, (j) => {
    j.cost_usd = Math.round(((j.cost_usd || 0) + res.cost) * 10000) / 10000;
    j.summaries = { ...(j.summaries || {}), [stage]: res.text };
    if (stage === PLAN_STAGE[j.type]) (j.feedback || []).forEach((f) => (f.applied = true));
  });
}

async function runStage(id, ctl, stage) {
  updateJob(id, (j) => {
    j.status = "running";
    j.stage = stage;
    j.history = [...(j.history || []), { stage, startedAt: new Date().toISOString() }];
  });
  emit(id, { type: "stage", stage });
  if (stage === "prepare") await prepare(id, ctl);
  else await claudeStage(id, ctl, stage);
  updateJob(id, (j) => {
    const h = j.history[j.history.length - 1];
    if (h) h.endedAt = new Date().toISOString();
  });
}

function reviewVerdict(id) {
  const p = path.join(jobDir(id), "qc", "review.json");
  try { return JSON.parse(fs.readFileSync(p, "utf8")).verdict || "PASS"; } catch { return "PASS"; }
}

async function runPost(id, ctl, fromStage) {
  const type = readJob(id).type;
  const post = FLOW[type].post;
  const start = Math.max(0, post.indexOf(fromStage));
  for (const s of post.slice(start)) await runStage(id, ctl, s);
  let rounds = 0;
  while (reviewVerdict(id) === "FIX" && rounds < MAX_FIX_ROUNDS) {
    rounds++;
    emit(id, { type: "info", text: `QC asked for fixes - round ${rounds}/${MAX_FIX_ROUNDS}` });
    await runStage(id, ctl, FIX_STAGE[type]);
    await runStage(id, ctl, REVIEW_STAGE[type]);
  }
  updateJob(id, (j) => { j.status = "done"; j.stage = "done"; j.error = null; });
  emit(id, { type: "done" });
}

// ---------- public API ----------
export function startJob(id, fromStage) {
  enqueue(id, async (ctl) => {
    const type = readJob(id).type;
    const pre = FLOW[type].pre;
    const start = fromStage ? Math.max(0, pre.indexOf(fromStage)) : 0;
    for (const s of pre.slice(start)) await runStage(id, ctl, s);
    updateJob(id, (j) => { j.status = "awaiting_approval"; j.stage = "approval"; });
    emit(id, { type: "approval", text: "Plan ready - review it and approve, or send changes." });
  });
}

export function approve(id) {
  enqueue(id, (ctl) => runPost(id, ctl, FLOW[readJob(id).type].post[0]));
}

export function revise(id, text) {
  updateJob(id, (j) => { j.feedback = [...(j.feedback || []), { text, at: new Date().toISOString(), applied: false }]; });
  enqueue(id, async (ctl) => {
    await runStage(id, ctl, PLAN_STAGE[readJob(id).type]);
    updateJob(id, (j) => { j.status = "awaiting_approval"; j.stage = "approval"; });
    emit(id, { type: "approval", text: "Revised plan ready." });
  });
}

export function resume(id) {
  const job = readJob(id);
  const flow = FLOW[job.type];
  const last = job.stage;
  if (flow.post.includes(last) || ["fix", "photo_fix"].includes(last)) {
    enqueue(id, (ctl) => runPost(id, ctl, flow.post.includes(last) ? last : flow.post[0]));
  } else {
    startJob(id, flow.pre.includes(last) ? last : undefined);
  }
}

// ---------- studio (timeline) actions ----------
const RENDER_STAGES = { preview: ["assemble"], assemble: ["assemble"], stills: ["stills"], finish: ["finish"], all: ["assemble", "captions", "finish"] };

async function afterRender(id, ctl, stages) {
  const dir = jobDir(id);
  const asm = path.join(dir, "work", "assembled.mp4");
  if (stages.includes("assemble") && fs.existsSync(asm)) {
    await runTool(id, ctl, "peaks.py", ["--media", asm, "--out", path.join(dir, "work", "peaks", "assembled.json")]);
  }
}

function withStudioStatus(id, label, fn) {
  const prev = readJob(id).status;
  enqueue(id, async (ctl) => {
    updateJob(id, (j) => { j.status = "running"; j.stage = label; j.prevStatus = prev; });
    emit(id, { type: "stage", stage: label });
    await fn(ctl);
    const out = path.join(jobDir(id), (readPlan(id)?.output?.path) || "output/final.mp4");
    updateJob(id, (j) => {
      const settled = ["awaiting_approval", "done"].includes(prev) ? prev : "awaiting_approval";
      j.status = label === "render_final" && fs.existsSync(out) ? "done" : settled;
      j.stage = j.status === "done" ? "done" : "approval";
      j.error = null;
    });
    emit(id, { type: "studio_done", stage: label });
  });
}

export function readPlan(id) {
  try { return JSON.parse(fs.readFileSync(path.join(jobDir(id), "plan", "edit_plan.json"), "utf8")); } catch { return null; }
}

export function studioRender(id, kind, times) {
  const stages = RENDER_STAGES[kind] || ["assemble"];
  const label = kind === "all" ? "render_final" : `render_${kind}`;
  withStudioStatus(id, label, async (ctl) => {
    const dir = jobDir(id);
    for (const st of stages) {
      const args = ["--job", dir, "--stage", st];
      if (st === "stills") args.push("--times", (times || []).join(",") || "0.5");
      if (st === "captions" && !readPlan(id)?.captions?.enabled) continue;
      await runTool(id, ctl, "render_edl.py", args);
    }
    await afterRender(id, ctl, stages);
  });
}

export function studioAsk(id, message) {
  withStudioStatus(id, "studio_ask", async (ctl) => {
    updateJob(id, (j) => { j.studioChat = [...(j.studioChat || []), { role: "user", text: message, at: new Date().toISOString() }]; });
    const job = readJob(id);
    const dir = jobDir(id);
    const rel = path.relative(ROOT, dir).split(path.sep).join("/");
    const prompt = prompts.studio(job, rel, message).replaceAll("<python>", PY);
    const res = await runClaudeStage({ jobDir: dir, stage: "studio", prompt, emit: (ev) => emit(id, ev), abort: ctl.abort });
    updateJob(id, (j) => {
      j.cost_usd = Math.round(((j.cost_usd || 0) + res.cost) * 10000) / 10000;
      j.studioChat = [...(j.studioChat || []), { role: "claude", text: res.text, at: new Date().toISOString() }];
    });
    await afterRender(id, ctl, ["assemble"]);
  });
}

export { runTool };

export function markInterrupted() {
  // jobs that were mid-run when the server stopped
  return (j) => {
    if (["running", "queued"].includes(j.status)) {
      updateJob(j.id, (x) => { x.status = "interrupted"; });
    }
  };
}
