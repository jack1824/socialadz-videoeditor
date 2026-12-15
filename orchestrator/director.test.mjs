// node --test orchestrator/director.test.mjs
// T13 structured stage outputs, the rubric critic and time-coded notes. Tiny synthetic renders with the real tools;
// Claude is replaced by a stand-in (no session, no cost). The critic stays ON in this file.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

delete process.env.SF_CRITIC;
// T10: an empty brand folder for this file (the repo's brand/ is never touched by tests)
const BRAND_TEST_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "workspace", "zz-test-director-brand");
fs.rmSync(BRAND_TEST_DIR, { recursive: true, force: true });
fs.mkdirSync(BRAND_TEST_DIR, { recursive: true });
process.env.SF_BRAND_DIR = BRAND_TEST_DIR;
after(() => fs.rmSync(BRAND_TEST_DIR, { recursive: true, force: true }));
const { JOBS_DIR } = await import("./config.mjs");
const pipeline = await import("./pipeline.mjs");
const { approve, revise, setClaudeRunner, criticFrames, archivePreviousQc } = pipeline;
const { STAGES, stageAgent } = await import("./stages.mjs");
const { stageQueryOptions, runClaudeStage } = await import("./claude.mjs");
const { loadSchema, validate, outputFormat } = await import("./schema.mjs");
const { toolVerdict } = await import("./policy.mjs");
const notes = await import("./notes.mjs");
const { readJob, writeJob } = await import("./jobs.mjs");
const { prompts } = await import("./prompts.mjs");

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const DIMS = ["hook", "message", "pacing", "framing", "captions", "audio", "brand", "cta", "brief_match"];
const goodReview = (over = {}) => ({
  verdict: "FIX",
  dimensions: Object.fromEntries(DIMS.map((d) => [d, { rating: d === "hook" ? "FIX" : d === "audio" ? "UNKNOWN" : "PASS", evidence: `qc/critic_frames/x.jpg for ${d}`, where: d === "hook" ? "0.0-1.5 s" : "" }])),
  fixes: [{ dimension: "hook", what: "opens on a dark, static shot", where: "0.0-1.5 s", how: "clips[0]: start on input/a.mp4 in 2.0 (the brightest move)", t_in: 0, t_out: 1.5 }],
  compared_to_previous: "n/a",
  strengths: ["clean cuts"],
  notes_for_user: "Solid, but the first second is weak.",
  frames_used: ["qc/critic_frames/hook_000.jpg"],
  ...over,
});

test("every Claude stage has a structured-output schema; the critic and director are read-only top-level sessions", () => {
  for (const [stage, s] of Object.entries(STAGES)) {
    const q = stageQueryOptions({ jobDir: path.join(JOBS_DIR, "zz-test-dir-opts"), stage });
    assert.equal(q.outputFormat.type, "json_schema", stage);
    assert.equal(q.outputFormat.schema.$id, `styleforge/${s.output || "stage_result"}.json`, stage);
  }
  assert.equal(stageAgent("review"), "qc-reviewer");
  const r = stageQueryOptions({ jobDir: path.join(JOBS_DIR, "zz-test-dir-opts"), stage: "review" });
  for (const t of ["Agent", "Bash", "Write", "Edit"]) assert.ok(r.disallowedTools.includes(t), t);
  assert.deepEqual(outputFormat("review").schema.properties.dimensions.required, DIMS);
  // the job policy lets the result tool through (Claude Code names it StructuredOutput); other unknown tools stay refused
  assert.equal(toolVerdict("StructuredOutput", { verdict: "PASS" }, { jobDir: path.join(JOBS_DIR, "zz-test-dir-opts") }), null);
  assert.match(toolVerdict("WebFetch", { url: "https://x" }, { jobDir: path.join(JOBS_DIR, "zz-test-dir-opts") }), /not available/);
});

test("review schema: the rubric with evidence; at most 5 fixes; bad shapes are named", () => {
  const s = loadSchema("review");
  assert.deepEqual(validate(s, goodReview()), []);
  assert.match(validate(s, goodReview({ verdict: "MAYBE" })).join(), /verdict: must be one of/);
  const six = Array.from({ length: 6 }, () => goodReview().fixes[0]);
  assert.match(validate(s, goodReview({ fixes: six })).join(), /fixes: more than 5 items/);
  const noEvidence = goodReview();
  delete noEvidence.dimensions.cta.evidence;
  assert.match(validate(s, noEvidence).join(), /dimensions\.cta: missing "evidence"/);
  assert.match(validate(s, { ...goodReview(), score: 7 }).join(), /unexpected "score"/);
  const sr = loadSchema("stage_result");
  assert.deepEqual(validate(sr, { summary: "ok", files_written: ["plan/edit_plan.json"], assumptions: [], warnings: [], notes_addressed: ["n1"] }), []);
  assert.match(validate(sr, { summary: "ok" }).join(), /missing "files_written"/);
});

test("a stage that succeeds without its structured result fails (and keeps its usage)", async () => {
  const init = { type: "system", subtype: "init", model: "claude-opus-5-5", skills: [], session_id: "s" };
  const res = (extra) => ({ type: "result", subtype: "success", result: "done", total_cost_usd: 0.3, num_turns: 3, duration_ms: 5, modelUsage: {}, session_id: "s", ...extra });
  const fake = (msgs) => () => (async function* () { for (const m of msgs) yield m; })();
  const base = { jobDir: path.join(JOBS_DIR, "zz-test-dir-opts"), stage: "review", prompt: "x", emit: () => {}, abort: new AbortController() };
  await assert.rejects(runClaudeStage({ ...base, queryFn: fake([init, res({})]) }), (e) => /did not return a valid review result \(no structured output\)/.test(e.message) && e.usage.total_cost_usd === 0.3);
  await assert.rejects(runClaudeStage({ ...base, queryFn: fake([init, res({ structured_output: { verdict: "PASS" } })]) }), /missing "dimensions"/);
  const ok = await runClaudeStage({ ...base, queryFn: fake([init, res({ structured_output: goodReview() })]) });
  assert.equal(ok.structured.verdict, "FIX");
  assert.equal(ok.text, "Solid, but the first second is weak.");
});

test("notes: user notes start accepted, critic notes open; a new review replaces untouched critic notes; resolve by id", () => {
  const dir = path.join(JOBS_DIR, "zz-test-dir-notes");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    const u = notes.addNote(dir, { t_in: 4.2, t_out: 5, text: "hold this shot longer", category: "pacing" });
    assert.equal(u.note.status, "accepted");
    assert.equal(u.note.id, "n1");
    assert.equal(notes.addNote(dir, { text: "  " }).error, "the note has no text");
    notes.notesFromReview(dir, goodReview());
    let all = notes.readNotes(dir);
    assert.deepEqual(all.map((n) => [n.id, n.source, n.status]), [["n1", "user", "accepted"], ["n2", "critic", "open"]]);
    notes.notesFromReview(dir, goodReview({ fixes: [{ ...goodReview().fixes[0], what: "still dark" }] }));
    all = notes.readNotes(dir);
    assert.equal(all.filter((n) => n.source === "critic").length, 1, "the untouched critic note of the older render is replaced");
    assert.match(all.find((n) => n.source === "critic").text, /still dark/);
    assert.equal(notes.setNoteStatus(dir, "n9", "accepted").error, "no such note");
    assert.match(notes.setNoteStatus(dir, "n1", "maybe").error, /status must be/);
    assert.deepEqual(notes.resolveNotes(dir, ["n1", "n77"]), ["n1"]);
    assert.equal(notes.readNotes(dir)[0].status, "resolved");
    assert.match(notes.noteLine(u.note), /^- \[n1\] 4\.2-5\.0 s \(pacing, should, from user\): hold this shot longer/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("critic frames: at most 20 separate files; the previous render's frames join for A vs B", () => {
  const dir = path.join(JOBS_DIR, "zz-test-dir-frames");
  fs.rmSync(dir, { recursive: true, force: true });
  const cf = path.join(dir, "qc", "critic_frames");
  fs.mkdirSync(cf, { recursive: true });
  try {
    const mk = (name) => { fs.writeFileSync(path.join(cf, name), "jpg"); return path.join(cf, name); };
    const report = { critic_frames: Array.from({ length: 16 }, (_, i) => mk(`clip_${String(i).padStart(3, "0")}.jpg`)), hook_frames: Array.from({ length: 7 }, (_, i) => mk(`hook_${i}.jpg`)) };
    let f = criticFrames(dir, report);
    assert.equal(f.hook.length + f.clips.length, 20);
    assert.equal(f.previous.length, 0);
    assert.ok(f.clips.every((p) => p.startsWith("qc/critic_frames/clip_")));
    fs.writeFileSync(path.join(dir, "qc", "review.json"), "{}");
    assert.equal(archivePreviousQc(dir), true);
    assert.equal(fs.readdirSync(cf).length, 0);
    assert.ok(fs.existsSync(path.join(dir, "qc", "previous", "review.json")));
    for (let i = 0; i < 16; i++) mk(`clip_${String(i).padStart(3, "0")}.jpg`);
    for (let i = 0; i < 7; i++) mk(`hook_${i}.jpg`);
    f = criticFrames(dir, report);
    assert.equal(f.previous.length, 5);
    assert.equal(f.hook.length + f.clips.length + f.previous.length, 20);
    const p = prompts.review({ brief: "x", options: {} }, "workspace/jobs/zz-test-dir-frames", { frames: f, output: "output/final.mp4" });
    assert.match(p, /Previous render/);
    assert.match(p, /do not open contact sheets/);
    assert.equal((p.match(/qc\/(previous\/)?critic_frames\/[\w.]+\.jpg/g) || []).length, 20);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- end to end with a stand-in Claude ----------
function makeJob(id) {
  const dir = path.join(JOBS_DIR, id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"]) fs.mkdirSync(path.join(dir, s), { recursive: true });
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=4", "-f", "lavfi", "-i", "sine=f=440:d=4",
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "input", "a.mp4")]);
  assert.equal(r.status, 0, String(r.stderr));
  const plan = { output: { width: 180, height: 320, fps: 30, preset: "ultrafast", path: "output/final.mp4" }, clips: [{ src: "input/a.mp4", in: 0, out: 1.6 }, { src: "input/a.mp4", in: 1.6, out: 3.2 }],
    audio: { keep_clip_audio: true, target_lufs: -14 }, captions: { enabled: false } };
  fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify(plan, null, 2));
  writeJob({ id, type: "video", title: id, brief: "", options: { no_reference: true, preflight_gate: false }, status: "awaiting_approval", stage: "approval", createdAt: new Date().toISOString(), history: [], feedback: [], cost_usd: 0 });
  return dir;
}
async function waitFor(id, states, ms = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const j = readJob(id);
    if (states.includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`job ${id} did not settle`);
}

test("after QC the critic gets separate frames; its structured review is qc/review.json; fixes become notes; accepted notes reach the re-plan and get resolved", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-dir-critic";
  const dir = makeJob(id);
  const calls = [];
  setClaudeRunner(async ({ stage, prompt }) => {
    calls.push({ stage, prompt });
    if (stage === "review") return { text: "x", cost: 0, usage: null, structured: goodReview({ frames_used: [...prompt.matchAll(/qc\/critic_frames\/[\w.]+\.jpg/g)].map((m) => m[0]).slice(0, 20) }) };
    if (stage === "plan") {
      const n = [...prompt.matchAll(/\[(n\d+)\]/g)].map((m) => m[1]);
      return { text: "re-planned", cost: 0, usage: null, structured: { summary: "re-planned", files_written: ["plan/edit_plan.json"], assumptions: [], warnings: [], notes_addressed: n } };
    }
    return { text: `${stage} ok`, cost: 0, usage: null, structured: { summary: `${stage} ok`, files_written: [], assumptions: [], warnings: [] } };
  });
  try {
    approve(id);
    let j = await waitFor(id, ["done", "failed"]);
    assert.equal(j.status, "done", j.error);
    assert.deepEqual(calls.map((c) => c.stage), ["review"]);
    const p = calls[0].prompt;
    assert.match(p, /You are the critic/);
    assert.match(p, /There is no previous render/);
    const frames = [...p.matchAll(/qc\/critic_frames\/[\w.]+\.jpg/g)].map((m) => m[0]);
    assert.ok(frames.length > 0 && frames.length <= 20, String(frames.length));
    for (const f of frames) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const review = JSON.parse(fs.readFileSync(path.join(dir, "qc", "review.json"), "utf8"));
    const { at, schema, ...body } = review;
    assert.deepEqual(validate(loadSchema("review"), body), []);
    let ns = notes.readNotes(dir);
    assert.deepEqual(ns.map((n) => [n.source, n.status, n.category, n.t_in]), [["critic", "open", "hook", 0]]);

    // the user accepts the critic's note and adds one at 2.2 s, then re-plans
    notes.setNoteStatus(dir, ns[0].id, "accepted");
    notes.addNote(dir, { t_in: 2.2, text: "end on the circle" });
    revise(id, "Apply the accepted time-coded notes (qc/notes.json).");
    j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.status, "awaiting_approval", j.error);
    const plan = calls.find((c) => c.stage === "plan");
    assert.match(plan.prompt, /TIME-CODED NOTES TO APPLY/);
    assert.match(plan.prompt, /\[n2\] 2\.2 s \(other, should, from you|\[n2\] 2\.2 s \(other, should, from user\): end on the circle/);
    ns = notes.readNotes(dir);
    assert.ok(ns.every((n) => n.status === "resolved"), JSON.stringify(ns.map((n) => n.status)));

    // second render: the first one's frames are kept for A vs B
    approve(id);
    j = await waitFor(id, ["done", "failed"]);
    assert.equal(j.status, "done", j.error);
    const second = calls.filter((c) => c.stage === "review")[1].prompt;
    assert.match(second, /Previous render/);
    assert.ok(fs.existsSync(path.join(dir, "qc", "previous", "review.json")));
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- T11: creative brief + gate 1 ----------
const { startJob, applyBriefChoices, shotListMd, briefEnabled, preflightGate } = pipeline;
const BRIEF = (over = {}) => ({
  summary: "A 22 s mood cut; open on the flex.",
  goal: "Show the gym's atmosphere", audience: "local lifters", single_message: "Train in the dark iron room", platform: "reels",
  length: { requested_seconds: 30, recommended_seconds: 22, reason: "21.5 s of clips; 30 s would reuse most shots 2-3 times" },
  hooks: [
    { id: "h1", line: "", visual: "flex close-up", why: "a body in the first frame", footage_refs: ["b.mp4 @ 0.0-1.25"] },
    { id: "h2", line: "5 AM. Nobody here.", visual: "dark rack", why: "mood", footage_refs: ["e.mp4 @ 0.2-1.7"] },
    { id: "h3", line: "", visual: "barbell drop", why: "sound hit", footage_refs: ["e.mp4 @ 7.0-7.9"] },
  ],
  chosen_hook: "h1",
  beats: [
    { id: "b1", purpose: "hook", seconds: 2, footage_refs: ["b.mp4 @ 0.0-1.25"], gap: false, gap_note: "" },
    { id: "b2", purpose: "chalk on palms", seconds: 2, footage_refs: [], gap: true, gap_note: "no chalk shot" },
  ],
  on_screen_text: [], vo_script: "",
  cta: { line: "Follow for the 5 AM crew", at_seconds: 20, how: "on-screen text, last 2 s" },
  music_need: "your own licensed track; none uploaded",
  coverage: { covered: ["dark gym", "flex"], gaps: [{ beat: "b2", missing: "chalk on palms" }, { beat: "b3", missing: "deadlift" }] },
  shot_list: [{ shot: "chalk on palms, close", why: "b2", how_to_film: "phone vertical, side light, 3 s", seconds: 3 }],
  risks: [],
  ...over,
});

test("creative brief schema: exactly 3 hooks, one CTA, honest length; shot list markdown; user choices applied", () => {
  const s = loadSchema("creative_brief");
  assert.deepEqual(validate(s, BRIEF()), []);
  assert.match(validate(s, BRIEF({ hooks: BRIEF().hooks.slice(0, 2) })).join(), /hooks: fewer than 3 items/);
  const noCta = BRIEF();
  delete noCta.cta;
  assert.match(validate(s, noCta).join(), /missing "cta"/);
  assert.match(validate(s, BRIEF({ chosen_hook: "h4" })).join(), /chosen_hook: must be one of/);
  const md = shotListMd(BRIEF());
  assert.match(md, /Recommended length now: 22 s \(asked: 30 s\)/);
  assert.match(md, /\| 1 \| chalk on palms, close \| 3 s \| b2 \|/);
  const b = applyBriefChoices(BRIEF(), { chosen_hook: "h2", hooks: { h2: "  5 AM.   Still nobody. " }, cta_line: "Join us", recommended_seconds: 20, extra: 1 });
  assert.equal(b.chosen_hook, "h2");
  assert.equal(b.hooks[1].line, "5 AM. Still nobody.");
  assert.equal(b.cta.line, "Join us");
  assert.equal(b.length.recommended_seconds, 20);
  assert.equal(applyBriefChoices(BRIEF(), { chosen_hook: "zz", recommended_seconds: 9999 }).chosen_hook, "h1");
  assert.equal(stageAgent("brief"), "creative-director");
  const q = stageQueryOptions({ jobDir: path.join(JOBS_DIR, "zz-test-dir-opts"), stage: "brief" });
  assert.equal(q.effort, "high");
  for (const t of ["Bash", "Write", "Edit", "Agent"]) assert.ok(q.disallowedTools.includes(t), t);
});

function freshJob(id, options = {}) {
  const dir = path.join(JOBS_DIR, id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"]) fs.mkdirSync(path.join(dir, s), { recursive: true });
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=4", "-f", "lavfi", "-i", "sine=f=440:d=4",
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "input", "a.mp4")]);
  assert.equal(r.status, 0, String(r.stderr));
  writeJob({ id, type: "video", title: id, brief: "a 30-second gym reel", options: { aspect: "9:16", no_reference: true, ...options },
    status: "created", createdAt: new Date().toISOString(), history: [], feedback: [], cost_usd: 0 });
  return dir;
}
const standIn = (dir, calls) => async ({ stage, prompt }) => {
  calls.push({ stage, prompt });
  if (stage === "brief") return { text: "brief", cost: 0, usage: null, structured: BRIEF() };
  if (stage === "plan") {
    fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify({ output: { width: 180, height: 320, fps: 30, preset: "ultrafast" },
      clips: [{ src: "input/a.mp4", in: 0, out: 3.5, note: "hook" }], captions: { enabled: false } }));
  }
  return { text: `${stage} ok`, cost: 0, usage: null, structured: { summary: `${stage} ok`, files_written: [], assumptions: [], warnings: [] } };
};

test("gate 1: the brief runs after preflight (no separate footage gate), the job waits; approving with a hook pick plans the brief's honest length", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-dir-brief";
  const dir = freshJob(id);
  const calls = [];
  setClaudeRunner(standIn(dir, calls));
  try {
    startJob(id);
    let j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "brief", j.error);
    assert.ok(briefEnabled(j) && !preflightGate(j), "the footage warnings wait on gate 1 instead");
    assert.deepEqual(calls.map((c) => c.stage), ["brief"]);
    assert.match(calls[0].prompt, /Footage check before planning/);
    assert.match(calls[0].prompt, /Exactly 3 hooks/);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "plan", "creative_brief.json"), "utf8"));
    assert.equal(saved.approved, false);
    assert.ok(fs.readFileSync(path.join(dir, "plan", "shot_list.md"), "utf8").includes("chalk on palms"));

    approve(id, { brief: { chosen_hook: "h2", hooks: { h2: "5 AM. Still nobody." }, recommended_seconds: 21 } });
    await new Promise((r) => setTimeout(r, 300));
    j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "approval", j.error);
    const plan = calls.find((c) => c.stage === "plan").prompt;
    assert.match(plan, /APPROVED CREATIVE BRIEF/);
    assert.match(plan, /Hook \(h2\): "5 AM\. Still nobody\." - dark rack/);
    assert.match(plan, /Length: 21 s \(the user asked for 30 s; 21\.5 s of clips[^)]*\)\. Plan 21 s, not 30 s/);
    const ev = fs.readFileSync(path.join(dir, "logs", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(ev.some((e) => e.type === "tool" && e.name === "validate_plan.py" && /--target-seconds 21/.test(e.detail)), "validated against the brief's length");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "plan", "creative_brief.json"), "utf8")).approved, true);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("gate 1: Skip plans from the text; a note rewrites the brief; brief: false keeps the old flow with the footage gate", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-dir-brief2";
  const dir = freshJob(id);
  const calls = [];
  setClaudeRunner(standIn(dir, calls));
  try {
    startJob(id);
    let j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "brief");
    revise(id, "make it 15 s");
    await new Promise((r) => setTimeout(r, 300));
    j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "brief");
    assert.deepEqual(calls.map((c) => c.stage), ["brief", "brief"]);
    assert.match(calls[1].prompt, /USER FEEDBACK TO APPLY[\s\S]*make it 15 s/);
    approve(id, { skip_brief: true });
    await new Promise((r) => setTimeout(r, 300));
    j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "approval", j.error);
    assert.ok(!/APPROVED CREATIVE BRIEF/.test(calls.find((c) => c.stage === "plan").prompt));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "plan", "creative_brief.json"), "utf8")).skipped, true);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const id2 = "zz-test-dir-nobrief";
  const dir2 = freshJob(id2, { brief: false });
  const calls2 = [];
  setClaudeRunner(standIn(dir2, calls2));
  try {
    startJob(id2);
    const j = await waitFor(id2, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "preflight", "without the brief, footage warnings stop at the footage gate as before");
    assert.deepEqual(calls2, []);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

// ---------- T10: brand kit summary in the prompts ----------
const brand = await import("./brand.mjs");

test("brand kit: no brand.json = prompts exactly as before; a kit adds a short summary to brief/plan/motion/studio/review; bad kits are refused", () => {
  const job = { type: "video", brief: "x", options: { aspect: "9:16" } };
  const rel = "workspace/jobs/zz-test-dir-brand";
  assert.equal(brand.readBrand(), null);
  const before = { plan: prompts.plan(job, rel), motion: prompts.motion(job, rel), studio: prompts.studio(job, rel, "hi"), brief: prompts.brief(job, rel) };
  for (const p of Object.values(before)) assert.ok(!/BRAND KIT/.test(p));
  const kit = { name: "Iron Room", tone: { do: ["short, direct lines"], dont: ["emoji"] }, cta: { default: "Book a free session", lines: ["Train with us"] },
    colours: { primary: "#111111", accent: "#e9a23b" }, fonts: { heading: { family: "Oswald", file: "fonts/Oswald.ttf", licence_file: "fonts/OFL.txt" } },
    logo: { file: "logo.png", placement: "top-right", opacity: 0.9 }, intro_max_seconds: 1.5, extra_field: { kept: true } };
  assert.deepEqual(brand.checkBrand(kit), []);
  brand.writeBrand(kit);
  try {
    const sum = brand.brandSummary();
    assert.ok(sum.split("\n").filter(Boolean).length <= 10);
    assert.match(sum, /Brand: Iron Room/);
    assert.match(sum, /CTA lines: Book a free session \| Train with us/);
    assert.match(sum, /Fonts: heading Oswald/);
    assert.match(sum, /Logo: brand\/logo\.png, top-right, opacity 0\.9/);
    for (const [k, p] of Object.entries({ plan: prompts.plan(job, rel), motion: prompts.motion(job, rel), studio: prompts.studio(job, rel, "hi"), brief: prompts.brief(job, rel),
      review: prompts.review(job, rel, { frames: { hook: [], clips: [], previous: [] } }) })) assert.match(p, /BRAND KIT \(brand\/brand\.json/, k);
    assert.equal(brand.readBrand().extra_field.kept, true, "unknown fields are kept");
  } finally {
    fs.rmSync(path.join(BRAND_TEST_DIR, "brand.json"), { force: true });
  }
  assert.match(brand.checkBrand({ colours: { primary: "red" } }).join(), /colour primary must look like #1a2b3c/);
  assert.match(brand.checkBrand({ logo: { file: "../../etc/passwd" } }).join(), /logo\.file must be a file inside brand\//);
  assert.match(brand.checkBrand({ tone: { do: "be nice" } }).join(), /tone\.do must be a list/);
  assert.match(brand.checkBrand([]).join(), /must be a JSON object/);
  assert.match(brand.checkBrand({ logo: { opacity: 3 } }).join(), /opacity must be 0-1/);
  assert.equal(prompts.plan(job, rel), before.plan, "back to no kit: identical prompt");
});
