// Job pipeline: deterministic prep in Python, creative stages via Claude, a human approval gate, then a
// deterministic finish render (tools only, no Claude) and QC. Claude runs after approval only to repair a step
// that failed (`repair`, one session, then one retry) and as the critic (`review`).
// Template jobs are fully local: prepare + tools/render_template.py, then straight to the studio.
// "Open studio now" (a video job with options.studio_only) is local too: index the footage, build a starter
// timeline with tools/starter_plan.py, then straight to the studio. No reference, no Claude.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { ROOT, TOOLS, PY, PY_ABS, PY_TTS, STYLES_DIR, MAX_FIX_ROUNDS, CRITIC_ENABLED, PREFLIGHT_GATE, BRIEF_ENABLED } from "./config.mjs";
import { voiceProblem, cleanVoice } from "./voice.mjs";
import { jobDir, readJob, updateJob, emit, readTemplate } from "./jobs.mjs";
import { runClaudeStage } from "./claude.mjs";
import { prompts } from "./prompts.mjs";
import { acceptedNotes, resolveNotes, notesFromReview } from "./notes.mjs";

export const FLOW = {
  // post: finish = render_edl assemble/captions/finish run by the orchestrator (no Claude); qc = tools/qc.py;
  // review = the critic (Claude, qc-reviewer; SF_CRITIC=off skips it).
  // pre: plan = the edit-planner (Claude) writes and validates the plan; rough_cut = validate_plan.py + render_edl
  // assemble; motion / sound = Claude passes, only when plan/passes.json asks; preview = stills + labelled animatic.
  // preflight = tools/preflight.py (footage vs the brief); with warnings the job waits at the preflight gate.
  // brief = the creative-director's brief (T11), then gate 1 (the job waits for the user's pick / edits / skip).
  video: { pre: ["prepare", "preflight", "analyze", "brief", "plan", "rough_cut", "motion", "sound", "preview"], post: ["finish", "qc", "review"] },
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
// Photo jobs keep the critic-driven fix loop; video fixes come only from deterministic QC failures (qcFixRounds).
const FIX_STAGE = { photo: "photo_fix" };
const REVIEW_STAGE = { photo: "photo_review" };
// Stage names of jobs made before the deterministic finish (job.json `stage`), mapped onto today's flow.
export const LEGACY_STAGE = { render: "finish", fix: "finish" };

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

// The command line as a job session would type it (repo-relative paths), for logs and repair prompts.
function toolCommand(script, args) {
  const rel = (a) => (String(a).startsWith(ROOT) ? path.relative(ROOT, String(a)) : String(a));
  return [PY, path.isAbsolute(script) ? rel(script) : `tools/${script}`, ...args.map(rel)].join(" ");
}

// opts.python: another interpreter (the draft voice runs in .venv-tts)
function runTool(id, ctl, script, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const file = path.isAbsolute(script) ? script : path.join(TOOLS, script);
    const name = path.basename(script);
    if (!fs.existsSync(file)) return reject(new Error(`${name} is missing (${path.relative(ROOT, file) || file}) - this step's tool is not installed.`));
    args = args.map(String);
    emit(id, { type: "tool", who: "orchestrator", name, detail: args.map((a) => (a.startsWith(ROOT) ? path.relative(ROOT, a) : a)).join(" ") });
    const py = opts.python || PY_ABS;
    const child = spawn(py, [file, ...args], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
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
    child.on("error", (e) => reject(new Error(`could not start ${opts.python || PY}: ${e.message}`)));
    child.on("close", (code) => {
      ctl.child = null;
      const out = reader.end();
      clearTimeout(timer);
      if (held) send(held);
      const parsed = parseToolResult(out);
      if (code !== 0 || (parsed && parsed.ok === false)) {
        const e = new Error(`${name} failed: ${(parsed && parsed.error) || err.slice(-800) || out.slice(-800)}`);
        e.command = toolCommand(script, args); // for the repair prompt
        e.stderr = err.slice(-4000);
        e.result = parsed;
        return reject(e);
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
  await indexFootage(id, ctl);
}

async function indexFootage(id, ctl) {
  const job = readJob(id);
  const dir = jobDir(id);
  const fa = ["--input", path.join(dir, "input"), "--out", path.join(dir, "analysis", "footage")];
  if (job.type === "video" && job.options?.captions) fa.push("--transcribe");
  await runTool(id, ctl, "index_footage.py", fa);
}

// ---------- footage preflight (no Claude) ----------
// name:size:mtime of every file in input/: tells whether the user added footage at the preflight gate.
export function inputSignature(dir) {
  const d = path.join(dir, "input");
  if (!fs.existsSync(d)) return "";
  return fs.readdirSync(d).filter((f) => !f.startsWith(".")).sort().map((f) => {
    try { const st = fs.statSync(path.join(d, f)); return `${f}:${st.size}:${Math.round(st.mtimeMs)}`; } catch { return f; }
  }).join("|");
}

async function preflightStage(id, ctl) {
  const dir = jobDir(id);
  const job = readJob(id);
  if (job.preflight?.sig && job.preflight.sig !== inputSignature(dir)) {
    emit(id, { type: "info", text: "New footage - indexing your clips again." });
    await indexFootage(id, ctl);
  }
  const r = await runTool(id, ctl, "preflight.py", ["--job", dir]);
  const sig = inputSignature(dir);
  updateJob(id, (j) => {
    j.preflight = { warnings: r.warnings || [], flags: r.flags || {}, job: r.job || {}, target_seconds: r.target_seconds ?? null, sig, ack: j.preflight?.ack ?? null, at: new Date().toISOString() };
  });
  const warn = (r.warnings || []).filter((w) => w.severity === "warn");
  for (const w of warn) emit(id, { type: "info", text: `Footage check: ${w.text}` });
  if (!warn.length) emit(id, { type: "info", text: `Footage check: no problems${r.warnings?.length ? ` (${r.warnings.length} note(s))` : ""}.` });
}

// Stop before the first Claude stage when the footage has real problems, unless the user already continued with
// exactly this footage (or the gate is off).
export function preflightGate(job) {
  const p = job?.preflight;
  if (!PREFLIGHT_GATE || job?.options?.preflight_gate === false || !p) return false;
  if (briefEnabled(job)) return false; // gate 1 (the brief) shows the footage warnings and offers "Add footage"
  if (!(p.warnings || []).some((w) => w.severity === "warn")) return false;
  return p.ack !== p.sig;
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

// Tests swap in a stand-in for runClaudeStage (no Claude session, no cost).
let runClaude = runClaudeStage;
export function setClaudeRunner(fn) { runClaude = fn || runClaudeStage; }

async function claudeRun(id, { jobDir: dir, stage, prompt, abort }) {
  const spentUsd = readJob(id).cost_usd || 0;
  try {
    const res = await runClaude({ jobDir: dir, stage, prompt, emit: (ev) => emit(id, ev), abort, spentUsd });
    recordUsage(id, res.usage);
    return res;
  } catch (e) {
    recordUsage(id, e.usage);
    throw e;
  }
}

// ---------- creative brief (T11) ----------
export const briefEnabled = (job) => BRIEF_ENABLED && job?.type === "video" && !isStarterJob(job) && job?.options?.brief !== false;
const briefFile = (dir) => path.join(dir, "plan", "creative_brief.json");
export const readBrief = (dir) => readJson(briefFile(dir));
/** The brief the planner must follow: approved and not skipped. */
export function approvedBrief(dir) {
  const b = readBrief(dir);
  return b && b.approved && !b.skipped ? b : null;
}

export function shotListMd(b) {
  const rows = (b.shot_list || []).map((x, i) => `| ${i + 1} | ${x.shot} | ${x.seconds ?? ""} s | ${x.why} | ${x.how_to_film} |`);
  const gaps = (b.coverage?.gaps || []).map((g) => `- **${g.beat}**: ${g.missing}`);
  return [`# Shots to film`, "",
    `Recommended length now: ${b.length?.recommended_seconds ?? "?"} s (asked: ${b.length?.requested_seconds || "not set"} s). ${b.length?.reason || ""}`, "",
    gaps.length ? `## Gaps in the footage

${gaps.join("\n")}
` : "No gaps: the footage covers the brief.\n",
    rows.length ? ["## Film these", "", "| # | Shot | Length | Fills | How to film |", "|---|---|---|---|---|", ...rows].join("\n") : "",
  ].join("\n") + "\n";
}

function writeBrief(dir, brief) {
  fs.mkdirSync(path.join(dir, "plan"), { recursive: true });
  fs.writeFileSync(briefFile(dir), JSON.stringify(brief, null, 2));
  fs.writeFileSync(path.join(dir, "plan", "shot_list.md"), shotListMd(brief));
}

// The user's choices at gate 1: {chosen_hook, hooks: {h1: line, ...}, cta_line, recommended_seconds}. Returns the brief.
export function applyBriefChoices(brief, c = {}) {
  const b = JSON.parse(JSON.stringify(brief));
  const str = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (["h1", "h2", "h3"].includes(c.chosen_hook)) b.chosen_hook = c.chosen_hook;
  for (const h of b.hooks || []) if (c.hooks && typeof c.hooks[h.id] === "string") h.line = str(c.hooks[h.id]);
  if (typeof c.cta_line === "string" && str(c.cta_line)) b.cta = { ...(b.cta || {}), line: str(c.cta_line) };
  const n = Number(c.recommended_seconds);
  if (Number.isFinite(n) && n >= 1 && n <= 600) b.length = { ...(b.length || {}), recommended_seconds: Math.round(n * 10) / 10 };
  return b;
}

async function claudeStage(id, ctl, stage, ctx) {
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
  if (stage === "brief" && !briefEnabled(job)) {
    emit(id, { type: "info", text: "Creative brief switched off for this edit - planning from your text." });
    return;
  }
  if (stage === "motion" || stage === "sound") {
    const request = passRequest(dir, stage);
    if (!request) {
      emit(id, { type: "info", text: `No ${stage} pass requested by the plan - skipping.` });
      return;
    }
    ctx = { ...(ctx || {}), request };
  }
  if (stage === "plan") {
    fs.rmSync(path.join(dir, "plan", "passes.json"), { force: true }); // each plan run asks again
    ctx = { ...(ctx || {}), notes: acceptedNotes(dir), brief: approvedBrief(dir) }; // accepted notes (T13), approved brief (T11)
  }
  if (stage === "review" && job.type === "video") {
    const report = readJson(path.join(dir, "qc", "qc_report.json"));
    ctx = { ...(ctx || {}), frames: criticFrames(dir, report), output: report?.output ? path.relative(dir, report.output) : (readPlan(id)?.output?.path || "output/final.mp4") };
  }
  const prompt = prompts[stage](job, rel, ctx).replaceAll("<python>", PY);
  const res = await claudeRun(id, { jobDir: dir, stage, prompt, abort: ctl.abort });
  const out = res.structured;
  if (stage === "review" && job.type === "video" && out) {
    // the critic's structured result IS qc/review.json; its fixes become open notes for the user (never applied automatically)
    const review = { ...out, at: new Date().toISOString(), schema: "orchestrator/schemas/review.json" };
    fs.mkdirSync(path.join(dir, "qc"), { recursive: true });
    fs.writeFileSync(path.join(dir, "qc", "review.json"), JSON.stringify(review, null, 2));
    const outFile = path.join(dir, readPlan(id)?.output?.path || "output/final.mp4");
    notesFromReview(dir, out, { render: fs.existsSync(outFile) ? fs.statSync(outFile).mtime.toISOString() : null });
  }
  if (stage === "brief" && out) writeBrief(dir, { ...out, approved: false, skipped: false, at: new Date().toISOString() });
  if (stage === "plan") applyDraftVoice(id); // T26: the draft voice-over the user asked for at gate 1
  const resolved = stage === "plan" && out?.notes_addressed?.length ? resolveNotes(dir, out.notes_addressed) : [];
  if (resolved.length) emit(id, { type: "info", text: `Notes addressed by the plan: ${resolved.join(", ")}` });
  updateJob(id, (j) => {
    j.summaries = { ...(j.summaries || {}), [stage]: res.text };
    if (out && stage !== "review") {
      j.stage_results = { ...(j.stage_results || {}), [stage]: { files_written: out.files_written || [], assumptions: out.assumptions || [], warnings: out.warnings || [], at: new Date().toISOString() } };
    }
    if (stage === PLAN_STAGE[j.type]) (j.feedback || []).forEach((f) => (f.applied = true));
  });
}

async function runStage(id, ctl, stage, ctx) {
  updateJob(id, (j) => {
    j.status = "running";
    j.stage = stage;
    j.history = [...(j.history || []), { stage, startedAt: new Date().toISOString() }];
  });
  emit(id, { type: "stage", stage });
  if (stage === "prepare") await prepare(id, ctl);
  else if (stage === "render_template") await renderTemplate(id, ctl);
  else if (stage === "starter_plan") await starterPlan(id, ctl);
  else if (stage === "preflight") await preflightStage(id, ctl);
  else if (stage === "rough_cut") await roughCutStage(id, ctl);
  else if (stage === "preview") await previewStage(id, ctl);
  else if (stage === "finish") await finishStage(id, ctl);
  else if (stage === "qc") await qcStage(id, ctl);
  else await claudeStage(id, ctl, stage, ctx);
  updateJob(id, (j) => {
    const h = j.history[j.history.length - 1];
    if (h && !h.endedAt) h.endedAt = new Date().toISOString();
  });
}

// ---------- repair: the only Claude session a failed deterministic step gets ----------
// ctx: { for: stage being repaired, kind: "tool" | "validate" | "qc", command, error, issues }. With `back`, the job
// returns to ctx.for afterwards (a new history entry), so the retry shows under the stage it belongs to.
async function repair(id, ctl, ctx, { back = true } = {}) {
  updateJob(id, (j) => {
    j.repair_for = ctx.for;
    const h = j.history?.[j.history.length - 1];
    if (h && !h.endedAt) Object.assign(h, { endedAt: new Date().toISOString(), failed: true }); // the attempt that failed
  });
  emit(id, { type: "info", text: `${ctx.for} step failed - one repair session (Claude) looks at it, then the step runs once more.` });
  await runStage(id, ctl, "repair", ctx);
  if (!back) return;
  updateJob(id, (j) => {
    j.stage = ctx.for;
    j.history = [...(j.history || []), { stage: ctx.for, startedAt: new Date().toISOString(), retry: true }];
  });
  emit(id, { type: "stage", stage: ctx.for, retry: true });
}

// Runs `steps` (an async function); on a failure: one repair session, then `steps` once more. A second failure
// stops the job with both errors. Cancel and budget stops are never "repaired".
async function withRepair(id, ctl, stage, steps) {
  try {
    return await steps();
  } catch (e) {
    if (ctl.abort.signal.aborted || e.noRepair) throw e;
    emit(id, { type: "error", text: String(e.message || e).slice(0, 600) });
    try {
      await repair(id, ctl, { for: stage, kind: e.kind || "tool", command: e.command, error: e.stderr && !e.result ? e.stderr : e.message, issues: e.issues });
    } catch (r) {
      if (ctl.abort.signal.aborted) throw r;
      throw new Error(`${String(e.message || e)} - and the repair session could not fix it: ${String(r.message || r)}`);
    }
    try {
      return await steps();
    } catch (e2) {
      if (ctl.abort.signal.aborted) throw e2;
      throw new Error(`${String(e2.message || e2)} (still failing after one repair session; see the log)`);
    }
  }
}

// ---------- finish: the approved plan -> output video, no Claude ----------
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const insideDir = (p, dir) => p === dir || p.startsWith(dir + path.sep);

// What work/assembled.mp4 depends on: clips, output size/fps/preset and the source files themselves.
export function assembleKey(plan, dir) {
  const srcs = [...new Set((plan?.clips || []).map((c) => String(c?.src || "")))].sort().map((src) => {
    try { const st = fs.statSync(path.resolve(dir, src)); return [src, st.size, Math.round(st.mtimeMs)]; } catch { return [src, null]; }
  });
  const o = plan?.output || {};
  return crypto.createHash("sha1").update(JSON.stringify({ clips: plan?.clips || [], output: [o.width, o.height, o.fps, o.preset], srcs })).digest("hex");
}
const ASSEMBLE_KEY = "work/assemble_key.json";
function markAssembled(dir, plan) {
  try {
    const mtime = fs.statSync(path.join(dir, "work", "assembled.mp4")).mtimeMs;
    fs.writeFileSync(path.join(dir, ASSEMBLE_KEY), JSON.stringify({ key: assembleKey(plan, dir), mtime, at: new Date().toISOString() }));
  } catch {}
}
// true when work/assembled.mp4 (+ timeline.json) were made by the orchestrator from exactly this plan's clips
export function assembledUpToDate(dir, plan) {
  const k = readJson(path.join(dir, ASSEMBLE_KEY));
  try {
    return !!k && k.key === assembleKey(plan, dir) && k.mtime === fs.statSync(path.join(dir, "work", "assembled.mp4")).mtimeMs &&
      fs.existsSync(path.join(dir, "work", "timeline.json"));
  } catch { return false; }
}

// Build the plan's LUT when the plan references one that is missing: a named look (plan.grade.preset) with
// make_look.py, else a reference match with make_lut.py. Returns what it did (for the log).
async function ensureLut(id, ctl, plan) {
  const dir = jobDir(id);
  const g = plan?.grade || {};
  if (!g.lut) return "none";
  const abs = path.resolve(dir, String(g.lut));
  if (fs.existsSync(abs)) return "exists";
  if (!insideDir(abs, dir)) {
    emit(id, { type: "info", text: `The plan's LUT ${g.lut} is outside the job folder and missing - rendering without it.` });
    return "missing";
  }
  if (g.preset) {
    const strength = Number.isFinite(Number(g.strength)) ? Math.min(1, Math.max(0, Number(g.strength))) : 1;
    await runTool(id, ctl, "make_look.py", ["--job", dir, "--look", String(g.preset), "--strength", String(strength), "--out", abs]);
    return "make_look";
  }
  const refFrames = path.join(dir, "analysis", "ref_frames");
  const ref = fs.existsSync(refFrames) && fs.readdirSync(refFrames).length ? refFrames : firstMedia(path.join(dir, "reference")).length ? path.join(dir, "reference") : null;
  if (ref) {
    const ls = Number(readJson(path.join(dir, "analysis", "style_profile.json"))?.color?.lut_strength);
    const strength = Number.isFinite(ls) && ls > 0 && ls <= 1 ? ls : 0.8;
    await runTool(id, ctl, "make_lut.py", ["--reference", ref, "--source", path.join(dir, "input"), "--out", abs, "--strength", String(strength),
      "--preview", path.join(dir, "analysis", "grade_preview.jpg")]);
    return "make_lut";
  }
  emit(id, { type: "info", text: `The plan's LUT ${g.lut} is missing and there is no look preset or reference to build it from - rendering without it.` });
  return "missing";
}

// ---------- plan check, rough cut, stills and animatic (after planning, no Claude) ----------
// What the planner asked for in plan/passes.json ({"motion": "...", "sound": "..."}); null = no pass.
export function passRequest(dir, stage) {
  const v = readJson(path.join(dir, "plan", "passes.json"))?.[stage];
  if (!v) return null;
  if (typeof v === "string") return v.trim().slice(0, 600) || null;
  if (typeof v === "object") return v.needed === false ? null : String(v.what || v.request || JSON.stringify(v)).slice(0, 600);
  return v === true ? "(see plan_summary.md)" : null;
}

// tools/validate_plan.py; invalid -> an error the repair session gets (kind "validate", issues = the errors).
async function validatePlan(id, ctl) {
  const dir = jobDir(id);
  try {
    const target = Number(approvedBrief(dir)?.length?.recommended_seconds); // the approved brief's honest length wins (Q14)
    const r = await runTool(id, ctl, "validate_plan.py", ["--job", dir, ...(target > 0 ? ["--target-seconds", String(target)] : [])]);
    updateJob(id, (j) => { j.plan_check = { valid: true, errors: [], warnings: r.warnings || [], duration: r.timeline?.duration ?? null, at: new Date().toISOString() }; });
    if (r.warnings?.length) emit(id, { type: "info", text: `Plan check: ${r.warnings.length} warning(s): ${r.warnings.join("; ").slice(0, 700)}` });
    return r;
  } catch (e) {
    const errors = e.result?.errors;
    if (!Array.isArray(errors)) throw e;
    updateJob(id, (j) => { j.plan_check = { valid: false, errors, warnings: e.result.warnings || [], at: new Date().toISOString() }; });
    throw Object.assign(e, { kind: "validate", issues: errors });
  }
}

async function assembleIfStale(id, ctl) {
  const dir = jobDir(id);
  const plan = readPlan(id);
  if (assembledUpToDate(dir, plan)) {
    emit(id, { type: "info", text: "The rough cut is up to date - reusing it." });
    return false;
  }
  await runTool(id, ctl, "render_edl.py", ["--job", dir, "--stage", "assemble"]);
  markAssembled(dir, plan);
  return true;
}

async function roughCutStage(id, ctl) {
  await withRepair(id, ctl, "rough_cut", async () => {
    await validatePlan(id, ctl);
    await assembleIfStale(id, ctl);
  });
  await afterRender(id, ctl, ["assemble"]); // waveform for the studio
}

// 4-6 still times from the real timeline: the hook, each transition type once, texts/overlays, the end; evenly
// spread shots fill up to `min`. Times closer than 0.3 s to one already chosen are skipped.
export function pickStillTimes(timeline, plan, { min = 4, max = 6 } = {}) {
  const tl = timeline?.clips || [];
  const L = Number(timeline?.duration) || 0;
  if (!tl.length || !(L > 0)) return [0.5];
  const clamp = (t) => Math.round(Math.min(Math.max(t, 0.05), Math.max(L - 0.1, 0.05)) * 100) / 100;
  const first = [Math.min((Number(tl[0].dur) || 1) / 2, 1.0), L - 0.3]; // hook, end
  const rest = [];
  const seen = new Set();
  (plan?.clips || []).forEach((c, i) => {
    const t = c?.transition_in;
    const typ = i > 0 && t?.type && t.type !== "cut" ? t.type : i > 0 && c?.flash ? "flash" : null;
    if (!typ || seen.has(typ) || tl[i]?.start == null) return;
    seen.add(typ);
    const T = typ === "flash" ? 0.12 : Math.min(Number(t?.dur) || 0.3, (Number(tl[i].dur) || 0.6) / 2, 1) / 2;
    rest.push(Number(tl[i].start) + T);
  });
  for (const t of [...(plan?.texts || []), ...(plan?.overlays || [])]) {
    const s0 = Number(t?.start) || 0;
    const e0 = Number(t?.end ?? s0 + 2);
    rest.push((s0 + Math.min(e0, L)) / 2);
  }
  const out = [];
  const add = (t) => {
    const v = clamp(t);
    if (out.length < max && out.every((o) => Math.abs(o - v) >= 0.3)) out.push(v);
  };
  [...first, ...rest].forEach(add);
  for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) {
    if (out.length >= min) break;
    const mid = tl.map((c) => Number(c.start) + Number(c.dur) / 2).reduce((a, b) => (Math.abs(b - f * L) < Math.abs(a - f * L) ? b : a), 0);
    add(mid);
  }
  return out.sort((a, b) => a - b);
}

// Labels burned into the animatic: "<n> <the clip's note>", short.
export function animaticLabels(timeline, plan, maxChars = 26) {
  return (timeline?.clips || []).map((c, i) => {
    const note = String(plan?.clips?.[i]?.note || "").replace(/\s+/g, " ").trim();
    const text = `${i + 1} ${note || path.basename(String(c.src || ""))}`;
    return { start: Number(c.start) || 0, end: (Number(c.start) || 0) + (Number(c.dur) || 0), text: text.length > maxChars ? text.slice(0, maxChars - 1) + "…" : text };
  });
}

function runFfmpeg(id, ctl, args, { cwd, what }) {
  return new Promise((resolve, reject) => {
    emit(id, { type: "tool", who: "orchestrator", name: "ffmpeg", detail: what });
    const child = spawn("ffmpeg", args, { cwd });
    ctl.child = child;
    let err = "";
    child.stderr.on("data", (d) => { err += d; if (err.length > 20000) err = err.slice(-8000); });
    child.on("error", (e) => reject(new Error(`could not start ffmpeg: ${e.message}`)));
    child.on("close", (code) => {
      ctl.child = null;
      if (code === 0) resolve();
      else reject(Object.assign(new Error(`ffmpeg (${what}) failed: ${err.replace(/Fontconfig error[^\n]*\n/g, "").slice(-600)}`), { stderr: err.slice(-4000) }));
    });
  });
}

// A low-res copy of the rough cut with each shot's number + note and a running time code, for the approval screen.
async function buildAnimatic(id, ctl, timeline, plan) {
  const dir = jobDir(id);
  const ldir = path.join(dir, "work", "animatic");
  fs.rmSync(ldir, { recursive: true, force: true });
  fs.mkdirSync(ldir, { recursive: true });
  const W0 = Number(plan?.output?.width) || 1080, H0 = Number(plan?.output?.height) || 1920;
  const short = 360;
  const [w, h] = W0 <= H0 ? [short, Math.round((short * H0) / W0 / 2) * 2] : [Math.round((short * W0) / H0 / 2) * 2, short];
  const fs1 = Math.max(12, Math.round(short / 17));
  const draw = (extra) => `font='Sans':fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=6${extra}`;
  const vf = [`scale=${w}:${h}`, "fps=15"];
  animaticLabels(timeline, plan).forEach((l, i) => {
    const f = `work/animatic/l_${String(i).padStart(3, "0")}.txt`;
    fs.writeFileSync(path.join(dir, f), l.text);
    vf.push(`drawtext=textfile=${f}:${draw(`:fontsize=${fs1}:x=10:y=12`)}:enable='between(t,${l.start.toFixed(3)},${l.end.toFixed(3)})'`);
  });
  vf.push(`drawtext=text='%{pts\\:hms}':${draw(`:fontsize=${Math.round(fs1 * 0.85)}:x=w-tw-10:y=h-th-12`)}`);
  await runFfmpeg(id, ctl, ["-y", "-v", "error", "-i", "work/assembled.mp4", "-vf", vf.join(","), "-c:v", "libx264", "-preset", "veryfast",
    "-crf", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", "work/animatic.mp4"], { cwd: dir, what: `animatic ${w}x${h}` });
}

async function previewStage(id, ctl) {
  const dir = jobDir(id);
  // motion / sound may have changed the plan (a full-screen insert changes the clips): check and re-assemble if needed
  await withRepair(id, ctl, "preview", async () => {
    await validatePlan(id, ctl);
    await ensureLut(id, ctl, readPlan(id));
    await assembleIfStale(id, ctl);
  });
  const plan = readPlan(id);
  const timeline = readJson(path.join(dir, "work", "timeline.json"));
  const times = pickStillTimes(timeline, plan);
  try {
    await runTool(id, ctl, "render_edl.py", ["--job", dir, "--stage", "stills", "--times", times.join(",")]);
  } catch (e) {
    if (ctl.abort.signal.aborted) throw e;
    emit(id, { type: "info", text: `Stills could not be made (${String(e.message).slice(0, 300)}); the render will try the full plan.` });
  }
  try {
    await buildAnimatic(id, ctl, timeline, plan);
  } catch (e) {
    if (ctl.abort.signal.aborted) throw e;
    emit(id, { type: "info", text: `Animatic skipped: ${String(e.message).slice(0, 300)}` });
  }
}

// The finish result (file, loudness, voice_to_music_db, ...) is kept for the studio's audio readout.
function saveFinishReport(dir, r) {
  if (!r?.finish) return;
  try { fs.writeFileSync(path.join(dir, "work", "finish_report.json"), JSON.stringify({ ...r.finish, at: new Date().toISOString() }, null, 2)); } catch {}
}

async function finishStage(id, ctl) {
  const dir = jobDir(id);
  let t0 = Date.now();
  let toolMs = 0;
  const timed = async (fn) => { const s = Date.now(); try { return await fn(); } finally { toolMs += Date.now() - s; } };
  const render = (stage) => timed(() => runTool(id, ctl, "render_edl.py", ["--job", dir, "--stage", stage]));
  let out = null;
  await withRepair(id, ctl, "finish", async () => {
    t0 = Date.now(); // timings of the attempt that succeeds (a repair in between is its own stage)
    toolMs = 0;
    const plan = readPlan(id);
    if (!plan) throw Object.assign(new Error("No edit plan (plan/edit_plan.json is missing or not valid JSON)."), { command: `read ${path.relative(ROOT, dir)}/plan/edit_plan.json`, kind: "tool" });
    await timed(() => ensureLut(id, ctl, plan));
    await timed(() => assembleIfStale(id, ctl)); // the approved rough cut is reused when the clips did not change
    if (plan.captions?.enabled) {
      const r = await render("captions");
      const c = r?.captions || {};
      if (c.captions === "failed") {
        throw Object.assign(new Error(`Captions failed: ${String(c.detail || "").slice(-600)}`), { command: `${PY} tools/render_edl.py --job ${path.relative(ROOT, dir)} --stage captions`, kind: "tool" });
      }
    }
    const r = await render("finish");
    saveFinishReport(dir, r);
    out = r?.finish?.output || path.join(dir, plan.output?.path || "output/final.mp4");
    if (!fs.existsSync(out)) throw Object.assign(new Error(`The render finished but ${path.relative(dir, out)} is missing.`), { kind: "tool" });
  });
  const wall = Date.now() - t0;
  updateJob(id, (j) => {
    const h = j.history[j.history.length - 1];
    if (h) Object.assign(h, { tools_ms: toolMs, wall_ms: wall });
  });
  emit(id, { type: "info", text: `Rendered ${path.relative(dir, out)} without Claude in ${(wall / 1000).toFixed(1)} s (tools ${(toolMs / 1000).toFixed(1)} s).` });
}

// ---------- QC: deterministic checks; technical failures may get one automatic fix round ----------
// Taste-level findings (pacing vs the reference, colour notes) never trigger a fix; they go to the user.
const TASTE = /^(pacing off|average colour|colou?r )/i;
export function qcVerdict(report) {
  if (!report || typeof report !== "object") return { passed: true, hard: [], notes: [] };
  const issues = Array.isArray(report.issues) ? report.issues.map(String) : [];
  const notes = Array.isArray(report.notes) ? report.notes.map(String) : [];
  const hard = report.passed === false ? issues.filter((i) => !TASTE.test(i)) : [];
  return { passed: report.passed !== false, hard, notes: [...issues.filter((i) => TASTE.test(i)), ...notes] };
}

// Before QC of a new render: keep the last render's critic frames and review in qc/previous/ (A-vs-B for the critic).
export function archivePreviousQc(dir) {
  const src = path.join(dir, "qc", "critic_frames");
  const jpgs = fs.existsSync(src) ? fs.readdirSync(src).filter((f) => f.endsWith(".jpg")) : [];
  if (!jpgs.length) return false;
  const prev = path.join(dir, "qc", "previous");
  fs.rmSync(prev, { recursive: true, force: true });
  fs.mkdirSync(path.join(prev, "critic_frames"), { recursive: true });
  for (const f of jpgs) fs.renameSync(path.join(src, f), path.join(prev, "critic_frames", f));
  for (const f of ["review.json", "qc_report.json"]) {
    if (fs.existsSync(path.join(dir, "qc", f))) fs.copyFileSync(path.join(dir, "qc", f), path.join(prev, f));
  }
  return true;
}

// The frames the critic reads (T13): separate JPGs from QC v2, at most 20 per run: the hook frames, clip midpoints and,
// when a previous render exists, a few of its clip frames for the A-vs-B comparison.
export function criticFrames(dir, report, { max = 20 } = {}) {
  const rel = (p) => path.relative(dir, path.isAbsolute(p) ? p : path.join(dir, p)).split(path.sep).join("/");
  const exists = (p) => fs.existsSync(path.isAbsolute(p) ? p : path.join(dir, p));
  const spread = (arr, n) => (arr.length <= n ? arr : Array.from({ length: n }, (_, i) => arr[Math.round((i * (arr.length - 1)) / Math.max(1, n - 1))]));
  const hook = (report?.hook_frames || []).filter(exists).map(rel);
  const clips = (report?.critic_frames || []).filter(exists).map(rel);
  const pdir = path.join(dir, "qc", "previous", "critic_frames");
  const prevAll = fs.existsSync(pdir) ? fs.readdirSync(pdir).filter((f) => /^clip_.*\.jpg$/.test(f)).sort().map((f) => `qc/previous/critic_frames/${f}`) : [];
  const previous = spread(prevAll, prevAll.length ? 5 : 0);
  const h = spread(hook, previous.length ? 5 : 7);
  const c = spread(clips, Math.max(0, max - h.length - previous.length));
  return { hook: h, clips: c, previous };
}

async function qcStage(id, ctl) {
  const dir = jobDir(id);
  if (archivePreviousQc(dir)) emit(id, { type: "info", text: "Kept the previous render's frames for comparison (qc/previous/)." });
  const res = await runTool(id, ctl, "qc.py", ["--job", dir]);
  const v = qcVerdict(readJson(path.join(dir, "qc", "qc_report.json")) || res);
  updateJob(id, (j) => { j.qc = { passed: v.passed, hard: v.hard, notes: v.notes, at: new Date().toISOString() }; });
  if (v.hard.length) emit(id, { type: "info", text: `QC: ${v.hard.length} technical problem(s): ${v.hard.join("; ").slice(0, 600)}` });
  else emit(id, { type: "info", text: "QC: the technical checks passed." });
  if (v.notes.length) emit(id, { type: "info", text: `QC notes for you: ${v.notes.join("; ").slice(0, 600)}` });
  return v;
}

async function qcFixRounds(id, ctl) {
  const dir = jobDir(id);
  let v = qcVerdict(readJson(path.join(dir, "qc", "qc_report.json")));
  let rounds = 0;
  while (v.hard.length && rounds < MAX_FIX_ROUNDS) {
    rounds++;
    emit(id, { type: "info", text: `Automatic fix round ${rounds}/${MAX_FIX_ROUNDS} for the technical QC failures.` });
    await repair(id, ctl, { for: "qc", kind: "qc", issues: v.hard, command: `${PY} tools/qc.py --job ${path.relative(ROOT, dir)}` }, { back: false });
    await runStage(id, ctl, "finish");
    await runStage(id, ctl, "qc");
    v = qcVerdict(readJson(path.join(dir, "qc", "qc_report.json")));
  }
  if (v.hard.length) emit(id, { type: "info", text: `QC still reports technical problems${MAX_FIX_ROUNDS ? " after the automatic fix" : ""}: ${v.hard.join("; ").slice(0, 400)}` });
}

function reviewVerdict(id) {
  const p = path.join(jobDir(id), "qc", "review.json");
  try { return JSON.parse(fs.readFileSync(p, "utf8")).verdict || "PASS"; } catch { return "PASS"; }
}

async function runPost(id, ctl, fromStage) {
  const job = readJob(id);
  const type = job.type;
  const post = FLOW[flowKey(job)].post;
  const start = Math.max(0, post.indexOf(LEGACY_STAGE[fromStage] || fromStage));
  for (const s of post.slice(start)) {
    if (s === "review" && type === "video" && !CRITIC_ENABLED) {
      emit(id, { type: "info", text: "Critic switched off (SF_CRITIC=off) - no Claude review." });
      continue;
    }
    await runStage(id, ctl, s);
    if (s === "qc") await qcFixRounds(id, ctl);
  }
  // photo jobs: the critic's FIX verdict still drives the photo-editor (bounded by SF_MAX_FIX_ROUNDS)
  let rounds = 0;
  while (FIX_STAGE[type] && reviewVerdict(id) === "FIX" && rounds < MAX_FIX_ROUNDS) {
    rounds++;
    emit(id, { type: "info", text: `QC asked for fixes - round ${rounds}/${MAX_FIX_ROUNDS}` });
    await runStage(id, ctl, FIX_STAGE[type]);
    await runStage(id, ctl, REVIEW_STAGE[type]);
  }
  if (type === "video" && reviewVerdict(id) === "FIX") {
    emit(id, { type: "info", text: "The critic suggests changes (see Quality check). They are notes for you: send them as changes to re-plan." });
  }
  updateJob(id, (j) => { j.status = "done"; j.stage = "done"; j.error = null; });
  emit(id, { type: "done" });
}

// ---------- public API ----------
// The stages before a gate, from `fromStage`; stops at the preflight gate when the footage has warnings.
async function runPre(id, ctl, fromStage) {
  const key = flowKey(readJob(id));
  const pre = FLOW[key].pre;
  const start = fromStage ? Math.max(0, pre.indexOf(fromStage)) : 0;
  for (const s of pre.slice(start)) {
    await runStage(id, ctl, s);
    if (s === "preflight" && preflightGate(readJob(id))) {
      const n = readJob(id).preflight.warnings.filter((w) => w.severity === "warn").length;
      updateJob(id, (j) => { j.status = "awaiting_approval"; j.stage = "preflight"; j.error = null; });
      emit(id, { type: "approval", gate: "preflight", text: `Footage check: ${n} thing${n > 1 ? "s" : ""} to know before Claude plans - continue, or add more footage.` });
      return;
    }
    const b = s === "brief" && briefEnabled(readJob(id)) ? readBrief(jobDir(id)) : null;
    if (b && !b.approved && !b.skipped) {
      updateJob(id, (j) => { j.status = "awaiting_approval"; j.stage = "brief"; j.error = null; });
      emit(id, { type: "approval", gate: "brief", text: "Creative brief ready - pick a hook, edit the text, add footage or skip it." });
      return;
    }
  }
  updateJob(id, (j) => { j.status = "awaiting_approval"; j.stage = "approval"; j.error = null; }); // a resumed job drops its old error
  emit(id, key === "template"
    ? { type: "approval", text: "Template rendered - polish it in the studio." }
    : key === "studio"
      ? { type: "approval", text: "Starter timeline ready - opening the studio." }
      : { type: "approval", text: "Plan ready - review it and approve, or send changes." });
}

export function startJob(id, fromStage) {
  enqueue(id, (ctl) => runPre(id, ctl, fromStage));
}

const atPreflightGate = (job) => job?.status === "awaiting_approval" && job.stage === "preflight";

// "Continue" at the preflight gate: with the same footage, go on to the Claude stages; with footage added since,
// index and check it again first (the gate shows again if warnings remain).
const atBriefGate = (job) => job?.status === "awaiting_approval" && job.stage === "brief";

// Gate 1: approve (with the user's hook pick and text edits) or skip the brief, then plan. Footage added at the gate
// is indexed and checked first and the brief is written again for it (one more brief run).
function continueFromBrief(id, choices = {}) {
  const dir = jobDir(id);
  const job = readJob(id);
  if (job.preflight?.sig && job.preflight.sig !== inputSignature(dir)) {
    emit(id, { type: "info", text: "New footage - checking it and writing the brief again." });
    return enqueue(id, (ctl) => runPre(id, ctl, "preflight"));
  }
  const brief = readBrief(dir);
  if (brief) {
    const next = choices.skip ? { ...brief, skipped: true, approved: false } : { ...applyBriefChoices(brief, choices), approved: true, skipped: false };
    next.decided_at = new Date().toISOString();
    writeBrief(dir, next);
    emit(id, { type: "info", text: choices.skip ? "Brief skipped - planning from your text." : `Brief approved (hook ${next.chosen_hook}, ${next.length?.recommended_seconds ?? "?"} s) - planning.` });
  }
  updateJob(id, (j) => { if (j.preflight) j.preflight.ack = j.preflight.sig; });
  const voice = !choices.skip && choices.draft_vo && String(brief?.vo_script || "").trim() ? cleanVoice(choices.draft_vo.voice) : null;
  enqueue(id, async (ctl) => {
    if (voice) await draftVoiceStep(id, ctl, voice);
    await runPre(id, ctl, "plan");
  });
}

// ---------- draft voice-over (T26; local, no Claude) ----------
// After gate 1, when the user ticked "Make a draft voice-over": .venv-tts/bin/python tools/draft_vo.py --brief <job>
// writes work/vo_draft.wav (+ .json with the line times). Failing never stops the edit: the log says why and how to
// set it up. The planner is told about the file, and the orchestrator adds plan.audio.voiceover once if it did not.
async function draftVoiceStep(id, ctl, voice) {
  updateJob(id, (j) => {
    j.status = "running";
    j.stage = "draft_vo";
    j.history = [...(j.history || []), { stage: "draft_vo", startedAt: new Date().toISOString() }];
  });
  emit(id, { type: "stage", stage: "draft_vo" });
  const dir = jobDir(id);
  try {
    if (!PY_TTS) throw Object.assign(new Error("draft voice not set up"), { result: { error: "" } });
    const r = await runTool(id, ctl, "draft_vo.py", ["--brief", dir, "--voice", voice], { python: PY_TTS });
    const src = r.plan_patch?.audio?.voiceover?.src || "work/vo_draft.wav";
    updateJob(id, (j) => {
      j.draft_vo = { src, voice, duration: r.duration ?? null, words_per_minute: r.words_per_minute ?? null, lines: (r.lines || []).length,
        plan_patch: r.plan_patch || { audio: { voiceover: { src, draft: true, start: 0, gain_db: 0, voice, engine: "kokoro" } } }, applied: false, at: new Date().toISOString() };
    });
    emit(id, { type: "info", text: `Draft voice-over made on this computer: ${src} (${r.duration ?? "?"} s, voice ${voice}). It is for timing only - replace it with your own recording before publishing.` });
  } catch (e) {
    if (ctl.abort.signal.aborted) throw e;
    const why = voiceProblem(e.result?.error || e.message);
    updateJob(id, (j) => { j.draft_vo = { error: why, voice, at: new Date().toISOString() }; });
    emit(id, { type: "error", text: `No draft voice-over: ${why} Planning goes on without it.` });
  }
  updateJob(id, (j) => {
    const h = j.history[j.history.length - 1];
    if (h && !h.endedAt) h.endedAt = new Date().toISOString();
  });
}

// Once per draft: when the plan has no voice-over yet, add the draft's plan_patch (audio.voiceover, draft: true).
export function applyDraftVoice(id) {
  const job = readJob(id);
  const d = job.draft_vo;
  if (!d?.src || d.applied) return false;
  const file = path.join(jobDir(id), "plan", "edit_plan.json");
  const plan = readJson(file);
  if (!plan) return false;
  let added = false;
  if (!plan.audio?.voiceover?.src && fs.existsSync(path.join(jobDir(id), d.src))) {
    plan.audio = { ...(plan.audio || {}), voiceover: { ...(d.plan_patch?.audio?.voiceover || { src: d.src, draft: true, start: 0, gain_db: 0, voice: d.voice, engine: "kokoro" }) } };
    fs.writeFileSync(file, JSON.stringify(plan, null, 2));
    added = true;
    emit(id, { type: "info", text: `Added the draft voice-over (${d.src}) to the plan as audio.voiceover (draft).` });
  }
  updateJob(id, (j) => { if (j.draft_vo) j.draft_vo.applied = true; });
  return added;
}

function continueFromPreflight(id) {
  const job = readJob(id);
  const same = job.preflight?.sig === inputSignature(jobDir(id));
  if (same) updateJob(id, (j) => { j.preflight.ack = j.preflight.sig; });
  emit(id, { type: "info", text: same ? "Continuing with this footage." : "Checking the footage you added." });
  enqueue(id, (ctl) => runPre(id, ctl, same ? FLOW[flowKey(job)].pre[FLOW[flowKey(job)].pre.indexOf("preflight") + 1] : "preflight"));
}

export function approve(id, body = {}) {
  const job = readJob(id);
  const type = job.type;
  if (atPreflightGate(job)) return continueFromPreflight(id);
  if (atBriefGate(job)) return continueFromBrief(id, { ...(body?.brief || {}), skip: !!body?.skip_brief, draft_vo: body?.draft_vo || null });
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
  if (atPreflightGate(job)) return continueFromPreflight(id); // a note at the footage gate goes to the planner
  if (atBriefGate(job)) return enqueue(id, (ctl) => runPre(id, ctl, "brief")); // changes to the brief: write it again
  enqueue(id, async (ctl) => {
    const j0 = readJob(id);
    const pre = FLOW[flowKey(j0)].pre;
    // the plan stage and everything after it before the gate (rough cut, passes, stills + animatic)
    for (const s of pre.slice(pre.indexOf(PLAN_STAGE[j0.type]))) await runStage(id, ctl, s);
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
  let last = LEGACY_STAGE[job.stage] || job.stage;
  if (last === "repair") last = job.repair_for === "qc" || !job.repair_for ? "finish" : job.repair_for; // redo the repaired step
  if (flow.post.includes(last) || ["photo_fix"].includes(last)) {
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
    // a look/reference LUT the plan points at is rebuilt first, as in the pipeline's own finish stage
    if (stages.includes("finish") || stages.includes("stills")) await ensureLut(id, ctl, readPlan(id));
    for (const st of stages) {
      const args = ["--job", dir, "--stage", st];
      if (st === "stills") args.push("--times", (times || []).join(",") || "0.5");
      if (st === "captions" && !readPlan(id)?.captions?.enabled) continue;
      const r = await runTool(id, ctl, "render_edl.py", args);
      if (st === "finish") saveFinishReport(dir, r);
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
