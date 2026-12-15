// node --test orchestrator/flow.test.mjs
// Deterministic finish render, QC verdicts and the one-repair rule (T05). Renders two tiny synthetic jobs with the
// real tools (a few seconds); Claude is replaced by a stand-in, so no session is started and nothing is spent.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

process.env.SF_CRITIC = "off"; // no critic after QC in these tests (config.mjs reads it at import)
const { ROOT, JOBS_DIR, MAX_FIX_ROUNDS } = await import("./config.mjs");
const pipeline = await import("./pipeline.mjs");
const { FLOW, qcVerdict, assembleKey, assembledUpToDate, approve, setClaudeRunner } = pipeline;
const { STAGES, stageAgent } = await import("./stages.mjs");
const { stageQueryOptions } = await import("./claude.mjs");
const { makePolicy, bashVerdict } = await import("./policy.mjs");
const { readJob, writeJob } = await import("./jobs.mjs");

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("video flow: deterministic finish + QC after approval, the critic last; no Claude render stage", () => {
  assert.deepEqual(FLOW.video.post, ["finish", "qc", "review"]);
  assert.ok(!STAGES.render && !STAGES.fix);
  assert.equal(stageAgent("repair"), "video-editor");
  assert.equal(MAX_FIX_ROUNDS, process.env.SF_MAX_FIX_ROUNDS ? Number(process.env.SF_MAX_FIX_ROUNDS) : 1);
});

test("QC verdict: technical failures are hard, pacing/colour findings are notes, extra v2 fields are ignored", () => {
  assert.deepEqual(qcVerdict(null), { passed: true, hard: [], notes: [] });
  assert.deepEqual(qcVerdict({ passed: true, issues: [], notes: ["silent stretches (s): [1.5]"] }).hard, []);
  const v = qcVerdict({ passed: false, issues: ["size 720x1280 != plan 1080x1920", "pacing off: mean shot 2.1s vs reference 0.8s"], notes: ["average colour is far from reference"], checks: [{ id: "x" }] });
  assert.deepEqual(v.hard, ["size 720x1280 != plan 1080x1920"]);
  assert.equal(v.notes.length, 2);
  assert.deepEqual(qcVerdict({ passed: false, issues: ["pacing off: mean shot 2.1s vs reference 0.8s"] }).hard, [], "taste only: no fix round");
});

test("repair runs as the video-editor itself: agent prompt appended, no Agent tool, 20 turns, render_edl refused", () => {
  const job = path.join(JOBS_DIR, "zz-test-flow-opts");
  const q = stageQueryOptions({ jobDir: job, stage: "repair" });
  assert.match(q.systemPrompt.append, /Your role in this stage: video-editor/);
  assert.match(q.systemPrompt.append, /Repair only|on call for repairs/i);
  assert.deepEqual(q.disallowedTools, ["Agent", "Task"]);
  assert.equal(q.maxTurns, 20);
  const review = stageQueryOptions({ jobDir: job, stage: "review" });
  assert.equal(review.disallowedTools, undefined, "subagent stages keep the Agent tool");
  const rel = path.relative(ROOT, job);
  const cmd = `.venv/bin/python tools/render_edl.py --job ${rel} --stage assemble`;
  assert.match(bashVerdict(cmd, job, { denyScripts: ["render_edl.py"] }), /not run in this stage.*validate_plan/);
  assert.equal(bashVerdict(cmd, job), null, "other stages may still run it");
  assert.equal(bashVerdict(`.venv/bin/python tools/jsonq.py ${rel}/plan/edit_plan.json --keys`, job, { denyScripts: ["render_edl.py"] }), null);
  assert.equal(typeof makePolicy(job, undefined, { denyScripts: ["render_edl.py"] }).hooks.PreToolUse[0].hooks[0], "function");
});

// ---------- tiny synthetic jobs ----------
function makeJob(id, clips, extra = {}) {
  const dir = path.join(JOBS_DIR, id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"]) fs.mkdirSync(path.join(dir, s), { recursive: true });
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=2", "-f", "lavfi", "-i", "sine=f=440:d=2",
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "input", "a.mp4")]);
  assert.equal(r.status, 0, String(r.stderr));
  const plan = { output: { width: 180, height: 320, fps: 15, preset: "ultrafast", path: "output/final.mp4" }, clips, audio: { keep_clip_audio: true, target_lufs: -14 }, captions: { enabled: false }, ...extra };
  fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify(plan, null, 2));
  writeJob({ id, type: "video", title: id, brief: "", options: { no_reference: true }, status: "awaiting_approval", stage: "approval", createdAt: new Date().toISOString(), history: [], feedback: [], cost_usd: 0 });
  return dir;
}
async function waitSettled(id, ms = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const j = readJob(id);
    if (["done", "failed", "cancelled"].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`job ${id} did not finish`);
}
const events = (dir) => fs.readFileSync(path.join(dir, "logs", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("approve renders final.mp4 with the tools only (missing look LUT built first): no Claude session, cost 0", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-finish";
  const dir = makeJob(id, [{ src: "input/a.mp4", in: 0, out: 1 }, { src: "input/a.mp4", in: 1, out: 2 }],
    { grade: { lut: "analysis/grade.cube", preset: "cool-steel", strength: 0.8 } });
  const calls = [];
  setClaudeRunner(async (o) => { calls.push(o.stage); throw new Error("no Claude in this test"); });
  try {
    approve(id);
    const j = await waitSettled(id);
    assert.equal(j.status, "done", j.error);
    assert.deepEqual(calls, []);
    assert.equal(j.cost_usd, 0);
    assert.ok(fs.existsSync(path.join(dir, "output", "final.mp4")));
    assert.ok(fs.existsSync(path.join(dir, "analysis", "grade.cube")), "the look LUT was built by the orchestrator");
    const ev = events(dir);
    assert.ok(ev.some((e) => e.type === "tool" && e.name === "make_look.py" && /--look cool-steel --strength 0\.8/.test(e.detail)), "make_look.py ran");
    assert.ok(!ev.some((e) => e.type === "session"), "no Claude session event");
    assert.deepEqual(ev.filter((e) => e.type === "stage").map((e) => e.stage), ["finish", "qc"]);
    const fin = j.history.find((h) => h.stage === "finish");
    assert.ok(fin.tools_ms > 0 && fin.wall_ms >= fin.tools_ms, JSON.stringify(fin));
    assert.ok(assembledUpToDate(dir, JSON.parse(fs.readFileSync(path.join(dir, "plan", "edit_plan.json"), "utf8"))));
    assert.equal(j.qc.passed, true, JSON.stringify(j.qc));
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing render gets exactly one repair session, then one retry", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-repair";
  const dir = makeJob(id, [{ src: "input/a.mp4", in: 0, out: 1 }, { src: "input/a_missing.mp4", in: 1, out: 2 }]);
  const calls = [];
  setClaudeRunner(async ({ stage, prompt }) => {
    calls.push({ stage, prompt });
    const p = path.join(dir, "plan", "edit_plan.json");
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("input/a_missing.mp4", "input/a.mp4")); // the "repair"
    return { text: "fixed the clip path", cost: 0, usage: { stage, total_cost_usd: 0 } };
  });
  try {
    approve(id);
    const j = await waitSettled(id);
    assert.equal(j.status, "done", j.error);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].stage, "repair");
    assert.match(calls[0].prompt, /REPAIR ONLY/);
    assert.match(calls[0].prompt, /source not found: input\/a_missing\.mp4/);
    assert.match(calls[0].prompt, /tools\/render_edl\.py --job workspace\/jobs\/zz-test-flow-repair --stage assemble/);
    assert.deepEqual(j.history.map((h) => h.stage), ["finish", "repair", "finish", "qc"]);
    assert.equal(j.summaries.repair, "fixed the clip path");
    assert.ok(fs.existsSync(path.join(dir, "output", "final.mp4")));
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a repair that does not fix it stops the job after one retry (no second session)", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-repair2";
  const dir = makeJob(id, [{ src: "input/nothing_here.mp4", in: 0, out: 1 }]);
  const calls = [];
  setClaudeRunner(async ({ stage }) => { calls.push(stage); return { text: "cannot fix: the file was never uploaded", cost: 0, usage: null }; });
  try {
    approve(id);
    const j = await waitSettled(id);
    assert.equal(j.status, "failed");
    assert.deepEqual(calls, ["repair"]);
    assert.match(j.error, /source not found.*still failing after one repair session/s);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("assemble key: clips and sources matter, sound/text edits do not", () => {
  const dir = path.join(JOBS_DIR, "zz-test-flow-key");
  const a = { output: { width: 1080, height: 1920, fps: 30 }, clips: [{ src: "input/x.mp4", in: 0, out: 1 }], sfx: [] };
  const b = { ...a, sfx: [{ src: "work/sfx/pop.wav", start: 0.5 }], texts: [{ text: "hi" }] };
  const c = { ...a, clips: [{ src: "input/x.mp4", in: 0, out: 1.2 }] };
  assert.equal(assembleKey(a, dir), assembleKey(b, dir));
  assert.notEqual(assembleKey(a, dir), assembleKey(c, dir));
  assert.equal(assembledUpToDate(dir, a), false);
});
