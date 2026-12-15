// Job pipeline: deterministic prep in Python, creative stages via Claude subagents,
// a human approval gate before the expensive render, then QC with bounded fix rounds.
// Template jobs are fully local: prepare + tools/render_template.py, then straight to the studio.
// "Open studio now" (a video job with options.studio_only) is local too: index the footage, build a starter
// timeline with tools/starter_plan.py, then straight to the studio. No reference, no Claude.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT, TOOLS, PY, PY_ABS, STYLES_DIR, MAX_FIX_ROUNDS } from "./config.mjs";
import { jobDir, readJob, updateJob, emit, readTemplate } from "./jobs.mjs";
import { runClaudeStage } from "./claude.mjs";
import { prompts } from "./prompts.mjs";

const FLOW = {
  video: { pre: ["prepare", "analyze", "plan"], post: ["render", "review"] },
  photo: { pre: ["prepare", "photo_plan"], post: ["photo_render", "photo_review"] },
  template: { pre: ["prepare", "render_template"], post: [] }, // no Claude call anywhere
  // video job with options.studio_only: no Claude call anywhere either. approve() renders the final video
  // locally (the studio's Render final), so post stays empty and the Claude render/review never run.
  studio: { pre: ["prepare", "starter_plan"], post: [] },
};
// "Open studio now" jobs keep type "video" (the studio and job page treat them as video edits); only the flow differs.
export const isStarterJob = (job) => job?.type === "video" && job.options?.studio_only === true;
const flowKey = (job) => (isStarterJob(job) ? "studio" : job.type);
const STARTER_ASPECTS = ["9:16", "16:9", "1:1", "4:5"];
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
// Tools print their result JSON last (often pretty-printed over several lines). Long-running tools may
// print compact progress lines before it, one per line:
//   {"event":"progress","step":"render","pct":40,"text":"Rendering frames"}
// Those lines are turned into progress events and left out of the result. Lines end at \n, \r\n or a bare \r
// (progress bars of child processes), and a progress object glued after plain text on the same line still counts.
const PROGRESS_AT = /\{\s*"event"\s*:\s*"progress"/;
const PROGRESS_EVERY_MS = 500; // at most one progress event per step this often (plus step changes and 100%)

export function progressEvent(line) {
  try {
    const p = JSON.parse(line);
    const pct = Number(p.pct);
    return {
      type: "progress",
      step: String(p.step ?? ""),
      pct: Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : null,
      text: String(p.text ?? "").slice(0, 300),
    };
  } catch {
    return null;
  }
}

// Line reader for a tool's stdout: push() chunks, end() returns everything that was not a progress line.
export function toolOutputReader(onProgress) {
  let buf = "";
  let out = "";
  const line = (l) => {
    const at = l.search(PROGRESS_AT);
    // not progress, or a `{"event":"progress"` nested inside some other JSON on this line
    if (at < 0 || l.slice(0, at).includes("{")) return void (out += l + "\n");
    if (l.slice(0, at).trim()) out += l.slice(0, at) + "\n"; // plain text glued in front
    const ev = progressEvent(l.slice(at)); // a garbled progress line is dropped, never parsed as the result
    if (ev) onProgress(ev);
  };
  return {
    push(chunk) {
      buf += chunk;
      const cut = buf.endsWith("\r") ? buf.length - 1 : buf.length; // a \r at the end may be half of \r\n
      const parts = buf.slice(0, cut).split(/\r\n|\r|\n/);
      buf = parts.pop() + buf.slice(cut);
      parts.forEach(line);
    },
    end() {
      buf.split(/\r\n|\r|\n/).filter(Boolean).forEach(line);
      buf = "";
      return out;
    },
  };
}

// The result JSON runs to the end of stdout. Try it from the first "{", then from every line that starts
// with "{" (chatter or a sub-step's JSON printed before the result).
export function parseToolResult(out) {
  const first = out.indexOf("{");
  if (first < 0) return null;
  const starts = [first];
  for (let i = out.indexOf("\n{"); i >= 0; i = out.indexOf("\n{", i + 1)) if (i + 1 > first) starts.push(i + 1);
  for (const s of starts) {
    try { return JSON.parse(out.slice(s)); } catch {}
  }
  return null;
}

// Whole stdout at once (tests, logs): { progress: [events], result }.
export function splitToolOutput(text) {
  const progress = [];
  const r = toolOutputReader((ev) => progress.push(ev));
  r.push(String(text));
  return { progress, result: parseToolResult(r.end()) };
}

function runTool(id, ctl, script, args) {
  return new Promise((resolve, reject) => {
    const file = path.isAbsolute(script) ? script : path.join(TOOLS, script);
    const name = path.basename(script);
    if (!fs.existsSync(file)) return reject(new Error(`${name} is missing (${path.relative(ROOT, file) || file}) - this step's tool is not installed.`));
    args = args.map(String);
    emit(id, { type: "tool", who: "orchestrator", name, detail: args.map((a) => (a.startsWith(ROOT) ? path.relative(ROOT, a) : a)).join(" ") });
    const child = spawn(PY_ABS, [file, ...args], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    ctl.child = child;
    // Progress: exact repeats dropped; within one step at most one event per PROGRESS_EVERY_MS (a per-frame
    // reporter would otherwise flood events.jsonl). The newest held-back line goes out when the wait is over.
    let lastSig = "", lastStep = null, lastAt = 0, held = null, timer = null;
    const send = (ev) => {
      clearTimeout(timer);
      timer = null;
      held = null;
      lastSig = `${ev.step}|${ev.pct}|${ev.text}`;
      lastStep = ev.step;
      lastAt = Date.now();
      emit(id, ev);
    };
    const reader = toolOutputReader((ev) => {
      if (`${ev.step}|${ev.pct}|${ev.text}` === lastSig) return;
      const wait = PROGRESS_EVERY_MS - (Date.now() - lastAt);
      if (ev.step !== lastStep || ev.pct === 100 || wait <= 0) return send(ev);
      held = ev;
      if (!timer) timer = setTimeout(() => held && send(held), wait);
    });
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => reader.push(d));
    child.stderr.on("data", (d) => {
      err += d;
      const line = String(d).trim();
      if (line && !/Warning|warn\(/i.test(line)) emit(id, { type: "tool_log", text: line.slice(-300) });
    });
    child.on("error", (e) => reject(new Error(`could not start ${PY}: ${e.message}`)));
    child.on("close", (code) => {
      ctl.child = null;
      const out = reader.end();
      clearTimeout(timer);
      if (held) send(held);
      const parsed = parseToolResult(out);
      if (code !== 0 || (parsed && parsed.ok === false)) {
        return reject(new Error(`${name} failed: ${(parsed && parsed.error) || err.slice(-800) || out.slice(-800)}`));
      }
      resolve(parsed || {});
    });
  });
}

const firstMedia = (dir) =>
  fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith(".")).map((f) => path.join(dir, f)) : [];
const VISUAL = /\.(mp4|mov|mkv|webm|m4v|avi|jpe?g|png|webp|bmp|tiff?|heic)$/i;

// ---------- stages ----------
async function prepare(id, ctl) {
  const job = readJob(id);
  const dir = jobDir(id);
  if (job.type === "template") return prepareTemplate(id, ctl, dir);
  if (isStarterJob(job)) return prepareStarter(id, ctl, dir);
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

// Template jobs need no reference; footage is indexed only when the user added videos or photos.
async function prepareTemplate(id, ctl, dir) {
  const input = path.join(dir, "input");
  if (!firstMedia(input).some((f) => VISUAL.test(f))) {
    emit(id, { type: "info", text: "Template job - no footage to index, nothing to analyse." });
    return;
  }
  await runTool(id, ctl, "index_footage.py", ["--input", input, "--out", path.join(dir, "analysis", "footage")]);
}

// "Open studio now": index the footage only. A reference, link or saved style sent with the job is ignored here
// (never fetched or analysed), and nothing is transcribed, so the studio opens fast; captions can be added there.
async function prepareStarter(id, ctl, dir) {
  emit(id, { type: "info", text: "Open studio now - indexing your footage only, no reference and no Claude." });
  await runTool(id, ctl, "index_footage.py", ["--input", path.join(dir, "input"), "--out", path.join(dir, "analysis", "footage")]);
}

// Starter timeline (no Claude): every upload in upload order with plain cuts, plus the rough cut for the studio.
async function starterPlan(id, ctl) {
  const job = readJob(id);
  const args = ["--job", jobDir(id)];
  if (STARTER_ASPECTS.includes(job.options?.aspect)) args.push("--aspect", job.options.aspect);
  await runTool(id, ctl, "starter_plan.py", args);
  await afterRender(id, ctl, ["assemble"]);
}

// Local render of a template job (no Claude). keepEdits keeps the studio edits of an existing plan
// and refreshes only clips + output size. Props come from job.json; the renderer reads the frame size from
// props.aspect, which is always job.options.aspect (the one source of truth, also read by starter_plan.py).
async function renderTemplate(id, ctl, { keepEdits = false } = {}) {
  const job = readJob(id);
  const dir = jobDir(id);
  const tpl = readTemplate(job.template);
  if (!tpl) throw new Error(`Template "${job.template}" is not installed (templates/${job.template}/template.json is missing or unreadable).`);
  const aspect = [job.options?.aspect, job.props?.aspect].find((a) => tpl.aspects.includes(a)) || tpl.default_aspect;
  const propsFile = path.join(dir, "work", "tpl_props.json");
  fs.mkdirSync(path.dirname(propsFile), { recursive: true });
  fs.writeFileSync(propsFile, JSON.stringify({ ...(job.props || {}), aspect }, null, 2));
  const args = ["--template", job.template, "--job", dir, "--props", propsFile];
  if (keepEdits && fs.existsSync(path.join(dir, "plan", "edit_plan.json"))) args.push("--keep-edits");
  await runTool(id, ctl, "render_template.py", args);
  await afterRender(id, ctl, ["assemble"]);
}

// Every Claude run of a job goes through here: the stage gets min(stage cap, job budget left) and its usage
// (model, effort, cost, modelUsage, turns, duration, denials) is added to job.json - also when it fails or stops.
export function recordUsage(id, usage) {
  if (!usage) return;
  updateJob(id, (j) => {
    j.cost_usd = Math.round(((j.cost_usd || 0) + (usage.total_cost_usd || 0)) * 10000) / 10000;
    j.usage = [...(j.usage || []), usage];
  });
}

async function claudeRun(id, { jobDir: dir, stage, prompt, abort }) {
  const spentUsd = readJob(id).cost_usd || 0;
  try {
    const res = await runClaudeStage({ jobDir: dir, stage, prompt, emit: (ev) => emit(id, ev), abort, spentUsd });
    recordUsage(id, res.usage);
    return res;
  } catch (e) {
    recordUsage(id, e.usage);
    throw e;
  }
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
  const res = await claudeRun(id, { jobDir: dir, stage, prompt, abort: ctl.abort });
  updateJob(id, (j) => {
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
  else if (stage === "render_template") await renderTemplate(id, ctl);
  else if (stage === "starter_plan") await starterPlan(id, ctl);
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
  const job = readJob(id);
  const type = job.type;
  const post = FLOW[flowKey(job)].post;
  const start = Math.max(0, post.indexOf(fromStage));
  for (const s of post.slice(start)) await runStage(id, ctl, s);
  let rounds = 0;
  while (FIX_STAGE[type] && reviewVerdict(id) === "FIX" && rounds < MAX_FIX_ROUNDS) {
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
    const key = flowKey(readJob(id));
    const pre = FLOW[key].pre;
    const start = fromStage ? Math.max(0, pre.indexOf(fromStage)) : 0;
    for (const s of pre.slice(start)) await runStage(id, ctl, s);
    updateJob(id, (j) => { j.status = "awaiting_approval"; j.stage = "approval"; j.error = null; }); // a resumed job drops its old error
    emit(id, key === "template"
      ? { type: "approval", text: "Template rendered - polish it in the studio." }
      : key === "studio"
        ? { type: "approval", text: "Starter timeline ready - opening the studio." }
        : { type: "approval", text: "Plan ready - review it and approve, or send changes." });
  });
}

export function approve(id) {
  const job = readJob(id);
  const type = job.type;
  // Starter timelines ("Open studio now") finish the way the studio does: approve runs the studio's Render final
  // (render_edl.py assemble + captions + finish, local, no Claude), and the job is done once output/final.mp4
  // exists. The Claude render/review stages never run for them.
  if (isStarterJob(job)) return studioRender(id, "all");
  if (!FLOW[type].post.length) {
    // nothing left to run (template jobs): the user's OK finishes the job
    updateJob(id, (j) => { j.status = "done"; j.stage = "done"; j.error = null; });
    emit(id, { type: "done" });
    return;
  }
  enqueue(id, (ctl) => runPost(id, ctl, FLOW[type].post[0]));
}

export function revise(id, text) {
  const job = readJob(id);
  if (isStarterJob(job)) throw new Error("Starter timelines are edited in the studio.");
  if (!PLAN_STAGE[job.type]) throw new Error("Template jobs are edited in the studio.");
  updateJob(id, (j) => { j.feedback = [...(j.feedback || []), { text, at: new Date().toISOString(), applied: false }]; });
  enqueue(id, async (ctl) => {
    await runStage(id, ctl, PLAN_STAGE[readJob(id).type]);
    updateJob(id, (j) => { j.status = "awaiting_approval"; j.stage = "approval"; });
    emit(id, { type: "approval", text: "Revised plan ready." });
  });
}

// Labels withStudioStatus() puts on job.stage while a studio action runs.
const STUDIO_STAGES = ["render_preview", "render_stills", "render_finish", "render_final", "studio_ask", "template_render"];
const hasPlan = (job) => fs.existsSync(path.join(jobDir(job.id), "plan", job.type === "photo" ? "photo_plan.json" : "edit_plan.json"));

// Redo the step that stopped without throwing away the plan or the user's studio edits: a pipeline stage
// reruns from where it stopped; a studio action (or a queued approve / revise that was cancelled) hands the
// plan back to the user instead of re-planning from scratch with Claude.
export function resume(id) {
  const job = readJob(id);
  if (job.type === "template" || isStarterJob(job)) return resumeLocal(job);
  const flow = FLOW[job.type];
  const last = job.stage;
  if (flow.post.includes(last) || ["fix", "photo_fix"].includes(last)) {
    enqueue(id, (ctl) => runPost(id, ctl, flow.post.includes(last) ? last : flow.post[0]));
  } else if (flow.pre.includes(last) || !hasPlan(job)) {
    startJob(id, flow.pre.includes(last) ? last : undefined);
  } else {
    backToStudio(job);
  }
}

// Template and starter-timeline jobs (no Claude): a stopped pipeline step runs again from where it stopped; a
// stopped (or still queued) template re-render runs again with the saved props; anything else goes back to the studio.
function resumeLocal(job) {
  const last = job.stage;
  if (FLOW[flowKey(job)].pre.includes(last)) return startJob(job.id, last);
  if (job.type === "template" && last === "template_render") return templateRender(job.id);
  if (!hasPlan(job)) return startJob(job.id);
  backToStudio(job);
}

function backToStudio(job) {
  const done = job.stage === "done" || (STUDIO_STAGES.includes(job.stage) && job.prevStatus === "done");
  updateJob(job.id, (j) => {
    j.status = done ? "done" : "awaiting_approval";
    j.stage = done ? "done" : "approval";
    j.error = null;
  });
  if (done) emit(job.id, { type: "info", text: "Back to the finished edit - run your last step again when ready." });
  else if (job.type === "photo") emit(job.id, { type: "approval", text: "Back to the plan - approve it or send changes again." });
  else emit(job.id, { type: "approval", text: "Back in the studio - run your last step again when ready." });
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

// Studio "Re-render template": local, keeps timeline edits (props + aspect are saved on the job first).
// The stage is set before the render is queued, so a cancel or a server restart while it waits still leaves a
// job that resume() renders again - job.json already holds the new text, the video does not yet.
export function templateRender(id) {
  updateJob(id, (j) => { j.stage = "template_render"; });
  withStudioStatus(id, "template_render", (ctl) => renderTemplate(id, ctl, { keepEdits: true }));
}

export function studioAsk(id, message) {
  withStudioStatus(id, "studio_ask", async (ctl) => {
    updateJob(id, (j) => { j.studioChat = [...(j.studioChat || []), { role: "user", text: message, at: new Date().toISOString() }]; });
    const job = readJob(id);
    const dir = jobDir(id);
    const rel = path.relative(ROOT, dir).split(path.sep).join("/");
    const prompt = prompts.studio(job, rel, message).replaceAll("<python>", PY);
    const res = await claudeRun(id, { jobDir: dir, stage: "studio", prompt, abort: ctl.abort });
    updateJob(id, (j) => {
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
