// node --test orchestrator/director.test.mjs
// T13 structured stage outputs, the rubric critic and time-coded notes. Tiny synthetic renders with the real tools;
// Claude is replaced by a stand-in (no session, no cost). The critic stays ON in this file.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

delete process.env.SF_CRITIC;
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
