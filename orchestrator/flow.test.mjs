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
  const analyze = stageQueryOptions({ jobDir: job, stage: "analyze" });
  assert.equal(analyze.disallowedTools, undefined, "subagent stages keep the Agent tool");
  const rel = path.relative(ROOT, job);
  const cmd = `.venv/bin/python tools/render_edl.py --job ${rel} --stage assemble`;
  assert.match(bashVerdict(cmd, job, { denyScripts: ["render_edl.py"] }), /not run in this stage.*validate_plan/);
  assert.equal(bashVerdict(cmd, job), null, "other stages may still run it");
  assert.equal(bashVerdict(`.venv/bin/python tools/jsonq.py ${rel}/plan/edit_plan.json --keys`, job, { denyScripts: ["render_edl.py"] }), null);
  assert.equal(typeof makePolicy(job, undefined, { denyScripts: ["render_edl.py"] }).hooks.PreToolUse[0].hooks[0], "function");
  // look/LUT previews and sheets are writes too: inside the job only
  assert.equal(bashVerdict(`.venv/bin/python tools/make_look.py --sheet ${rel}/analysis/looks_sheet.jpg --source ${rel}/input`, job), null);
  assert.match(bashVerdict(`.venv/bin/python tools/make_look.py --sheet /tmp/looks.jpg --source ${rel}/input`, job), /inside the job folder|job folder/);
  assert.match(bashVerdict(`.venv/bin/python tools/make_lut.py --reference ${rel}/reference --source ${rel}/input --out ${rel}/analysis/g.cube --preview=../x.jpg`, job), /job folder/);
});

// ---------- tiny synthetic jobs ----------
function makeJob(id, clips, extra = {}) {
  const dir = path.join(JOBS_DIR, id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"]) fs.mkdirSync(path.join(dir, s), { recursive: true });
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=4", "-f", "lavfi", "-i", "sine=f=440:d=4",
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "input", "a.mp4")]);
  assert.equal(r.status, 0, String(r.stderr));
  // QC v2 checks the platform profile (>= 3 s, 24-60 fps): the fixture is 4 s at 30 fps and the edits are >= 3.2 s.
  const plan = { output: { width: 180, height: 320, fps: 30, preset: "ultrafast", path: "output/final.mp4" }, clips, audio: { keep_clip_audio: true, target_lufs: -14 }, captions: { enabled: false }, ...extra };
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
  const dir = makeJob(id, [{ src: "input/a.mp4", in: 0, out: 1.6 }, { src: "input/a.mp4", in: 1.6, out: 3.2 }],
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
  const dir = makeJob(id, [{ src: "input/a.mp4", in: 0, out: 1.6 }, { src: "input/a_missing.mp4", in: 1.6, out: 3.2 }]);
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
    assert.ok(j.history[0].endedAt && j.history[0].failed, "the failed attempt is closed");
    assert.ok(j.history[2].retry && j.history[2].wall_ms >= j.history[2].tools_ms);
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

// ---------- T06: plan check, rough cut, passes, stills + animatic ----------
const { pickStillTimes, animaticLabels, passRequest, startJob } = pipeline;
const { stageSkillUniverse } = await import("./stages.mjs");

test("plan, motion and sound run their specialist as the session; render_edl is refused there; sound-effects is never loaded", () => {
  const job = path.join(JOBS_DIR, "zz-test-flow-opts");
  for (const [stage, agent] of [["plan", "edit-planner"], ["motion", "motion-designer"], ["sound", "sound-designer"]]) {
    assert.equal(stageAgent(stage), agent);
    const q = stageQueryOptions({ jobDir: job, stage });
    assert.match(q.systemPrompt.append, new RegExp(`Your role in this stage: ${agent}`));
    assert.deepEqual(q.disallowedTools, ["Agent", "Task"]);
    assert.deepEqual(STAGES[stage].denyScripts, ["render_edl.py"]);
  }
  assert.deepEqual(STAGES.plan.skills, ["plan-edit", "timeline-edit", "color-match", "platform-profiles", "brand-kit"]);
  for (const stage of Object.keys(STAGES)) assert.ok(!stageSkillUniverse(stage).includes("sound-effects"), stage);
  assert.equal(FLOW.video.pre.join(","), "prepare,preflight,analyze,brief,plan,rough_cut,motion,sound,preview");
});

test("still times: hook, end, each transition type once, texts; 4-6 of them", () => {
  const plan = { clips: [{}, { flash: true }, { transition_in: { type: "smoothleft", dur: 0.15 } }, { transition_in: { type: "smoothleft", dur: 0.15 } }, { transition_in: { type: "dissolve", dur: 0.3 } }, {}],
    texts: [{ text: "x", start: 8, end: 9 }] };
  const timeline = { duration: 12, clips: [0, 2, 4, 6, 8, 10].map((s, i) => ({ i, start: s, dur: 2 })) };
  const t = pickStillTimes(timeline, plan);
  assert.deepEqual(t, [1, 2.12, 4.08, 8.15, 8.5, 11.7]);
  assert.ok(pickStillTimes({ duration: 3, clips: [{ start: 0, dur: 3 }] }, { clips: [{}] }).length >= 2);
  assert.deepEqual(pickStillTimes(null, null), [0.5]);
  const labels = animaticLabels(timeline, { clips: [{ note: "OPEN dim: steel plate rack under cold top light" }] });
  assert.equal(labels[0].text, "1 OPEN dim: steel plate r…");
  assert.equal(labels[1].text.startsWith("2 "), true);
});

test("passes.json: a string or {what} asks for a pass; null, false or no file does not", () => {
  const dir = path.join(JOBS_DIR, "zz-test-flow-passes");
  fs.mkdirSync(path.join(dir, "plan"), { recursive: true });
  try {
    assert.equal(passRequest(dir, "motion"), null);
    fs.writeFileSync(path.join(dir, "plan", "passes.json"), JSON.stringify({ motion: null, sound: "hits on the 3 flashes" }));
    assert.equal(passRequest(dir, "motion"), null);
    assert.equal(passRequest(dir, "sound"), "hits on the 3 flashes");
    fs.writeFileSync(path.join(dir, "plan", "passes.json"), JSON.stringify({ motion: { what: "hook title" }, sound: { needed: false } }));
    assert.equal(passRequest(dir, "motion"), "hook title");
    assert.equal(passRequest(dir, "sound"), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function wav(file, secs = 0.3) {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=f=900:d=${secs}`, file]);
  assert.equal(r.status, 0, String(r.stderr));
}
async function waitGate(id, ms = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const j = readJob(id);
    if (["awaiting_approval", "failed", "cancelled"].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`job ${id} did not reach a gate`);
}

test("after planning the orchestrator renders once: assemble + stills, animatic; only requested passes run", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-roughcut";
  const dir = makeJob(id, []);
  fs.rmSync(path.join(dir, "plan", "edit_plan.json"));
  updateStatus(id, "created");
  const calls = [];
  setClaudeRunner(async ({ stage, prompt }) => {
    calls.push(stage);
    if (stage === "plan") {
      assert.match(prompt, /validate_plan\.py --job workspace\/jobs\/zz-test-flow-roughcut/);
      assert.match(prompt, /Do NOT run tools\/render_edl\.py/);
      fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify({
        output: { width: 180, height: 320, fps: 15, preset: "ultrafast" },
        clips: [{ src: "input/a.mp4", in: 0, out: 0.8, note: "hook" }, { src: "input/a.mp4", in: 0.8, out: 2, note: "end", transition_in: { type: "fade", dur: 0.2 } }],
        texts: [{ text: "Hi", start: 0.2, end: 0.9, y: 0.3 }], sfx: [], captions: { enabled: false } }));
      fs.writeFileSync(path.join(dir, "plan", "passes.json"), JSON.stringify({ motion: null, sound: "a pop on the fade" }));
    }
    if (stage === "sound") {
      assert.match(prompt, /a pop on the fade/);
      wav(path.join(dir, "work", "sfx", "pop.wav"));
      const p = JSON.parse(fs.readFileSync(path.join(dir, "plan", "edit_plan.json"), "utf8"));
      p.sfx = [{ src: "work/sfx/pop.wav", start: 0.7, gain_db: -8 }];
      fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify(p));
    }
    return { text: `${stage} done`, cost: 0, usage: null };
  });
  fs.mkdirSync(path.join(dir, "work", "sfx"), { recursive: true });
  try {
    startJob(id, "plan");
    const j = await waitGate(id);
    assert.equal(j.status, "awaiting_approval", j.error);
    assert.deepEqual(calls, ["plan", "sound"], "motion was not requested");
    const ev = events(dir);
    const renders = ev.filter((e) => e.type === "tool" && e.name === "render_edl.py");
    assert.deepEqual(renders.map((e) => e.detail.split("--stage ")[1].split(" ")[0]), ["assemble", "stills"]);
    assert.ok(renders.every((e) => e.who === "orchestrator"));
    assert.ok(ev.some((e) => e.type === "info" && /No motion pass requested/.test(e.text)));
    for (const f of ["work/assembled.mp4", "work/stills/stills_sheet.jpg", "work/animatic.mp4"]) assert.ok(fs.existsSync(path.join(dir, f)), f);
    assert.equal(j.plan_check.valid, true);
    assert.ok(!fs.existsSync(path.join(dir, "plan", "passes.json")) || calls.includes("sound"));
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an invalid plan gets one repair (with the validation errors) before the rough cut", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-invalid";
  const dir = makeJob(id, [{ src: "input/a.mp4", in: 0, out: 7.5 }]); // the source is 4 s long
  updateStatus(id, "created");
  const calls = [];
  setClaudeRunner(async ({ stage, prompt }) => {
    calls.push({ stage, prompt });
    if (stage === "repair") {
      const p = path.join(dir, "plan", "edit_plan.json");
      fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/"out":\s*7\.5/, '"out": 1.9'));
    }
    return { text: "ok", cost: 0, usage: null };
  });
  try {
    startJob(id, "rough_cut");
    const j = await waitGate(id);
    assert.equal(j.status, "awaiting_approval", j.error);
    assert.deepEqual(calls.map((c) => c.stage), ["repair"]);
    assert.match(calls[0].prompt, /The edit plan failed validation/);
    assert.match(calls[0].prompt, /out 7\.5 is past the end of the source/);
    assert.deepEqual(j.history.map((h) => h.stage), ["rough_cut", "repair", "rough_cut", "motion", "sound", "preview"]);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function updateStatus(id, status) {
  const j = readJob(id);
  writeJob({ ...j, status, stage: null });
}

// ---------- T09: footage preflight before any Claude stage ----------
const { preflightGate, inputSignature, revise } = pipeline;
const { prompts, preflightNote } = await import("./prompts.mjs");

function smallClip(file, d = 2) {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc2=s=180x320:r=30:d=${d}`, "-f", "lavfi", "-i", `sine=f=440:d=${d}`,
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", file]);
  assert.equal(r.status, 0, String(r.stderr));
}
function freshJob(id, options = {}) {
  const dir = path.join(JOBS_DIR, id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"]) fs.mkdirSync(path.join(dir, s), { recursive: true });
  smallClip(path.join(dir, "input", "a.mp4"));
  // brief: false - these T09 tests check the footage gate, which only stops jobs that skip the creative brief (T11)
  writeJob({ id, type: "video", title: id, brief: "a 30-second gym reel", options: { aspect: "9:16", no_reference: true, brief: false, ...options },
    status: "created", createdAt: new Date().toISOString(), history: [], feedback: [], cost_usd: 0 });
  return dir;
}
const planStandIn = (dir, seen) => async ({ stage, prompt }) => {
  seen.push({ stage, prompt });
  if (stage === "plan") {
    fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify({ output: { width: 180, height: 320, fps: 15, preset: "ultrafast" },
      clips: [{ src: "input/a.mp4", in: 0, out: 1.5, note: "only shot" }], captions: { enabled: false } }));
  }
  return { text: `${stage} ok`, cost: 0, usage: null };
};

test("preflight gate: footage warnings stop the job before any Claude stage; Continue goes on with them in the plan prompt", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-preflight";
  const dir = freshJob(id);
  const seen = [];
  setClaudeRunner(planStandIn(dir, seen));
  try {
    startJob(id);
    let j = await waitGate(id);
    assert.equal(j.status, "awaiting_approval", j.error);
    assert.equal(j.stage, "preflight");
    assert.deepEqual(seen, [], "no Claude stage before the footage gate");
    assert.ok(fs.existsSync(path.join(dir, "analysis", "preflight.json")));
    const codes = j.preflight.warnings.map((w) => w.code);
    assert.ok(codes.includes("footage_short") && codes.includes("low_res") && codes.includes("no_music"), codes.join());
    assert.equal(j.preflight.flags.no_grain_sharpen, true);
    assert.ok(preflightGate(j));
    const ev = events(dir);
    assert.ok(ev.some((e) => e.type === "approval" && e.gate === "preflight"));
    assert.deepEqual(ev.filter((e) => e.type === "stage").map((e) => e.stage), ["prepare", "preflight"]);

    // "Add more footage", then Continue: indexed and checked again, still short -> the gate shows again
    smallClip(path.join(dir, "input", "b.mp4"), 3);
    assert.notEqual(inputSignature(dir), j.preflight.sig);
    approve(id);
    await new Promise((r) => setTimeout(r, 300));
    j = await waitGate(id);
    assert.equal(j.stage, "preflight");
    assert.equal(j.preflight.job.videos, 2);
    const ev2 = events(dir);
    const again = ev2.findIndex((e) => e.type === "info" && /New footage - indexing your clips again/.test(e.text));
    assert.ok(again > 0 && ev2.slice(again).some((e) => e.type === "tool" && e.name === "index_footage.py"), "re-indexed after footage was added");
    assert.deepEqual(seen, []);

    // Continue with the same footage: on to analyze (skipped: no reference) and the plan, which gets the warnings
    approve(id);
    await new Promise((r) => setTimeout(r, 300));
    j = await waitGate(id);
    assert.equal(j.status, "awaiting_approval", j.error);
    assert.equal(j.stage, "approval");
    assert.equal(j.preflight.ack, j.preflight.sig);
    assert.deepEqual(seen.map((c) => c.stage), ["plan"]);
    assert.match(seen[0].prompt, /Footage check before planning/);
    assert.match(seen[0].prompt, /WARNING: Your clips total 5 s but the edit is 30 s/);
    assert.match(seen[0].prompt, /no grain and no sharpen in plan\.look \(the footage is enlarged up to 6x\)/);
    assert.ok(!preflightGate(j), "continuing once with this footage is remembered");
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("preflight: job option preflight_gate=false shows the warnings without stopping; no warnings = no gate", () => {
  const base = { preflight: { warnings: [{ code: "low_res", severity: "warn", text: "x" }], sig: "a", ack: null } };
  assert.equal(preflightGate(base), true);
  assert.equal(preflightGate({ ...base, options: { preflight_gate: false } }), false);
  assert.equal(preflightGate({ preflight: { warnings: [{ code: "no_music", severity: "info", text: "x" }], sig: "a" } }), false);
  assert.equal(preflightGate({ preflight: { ...base.preflight, ack: "a" } }), false);
  assert.equal(preflightGate({}), false);
  assert.equal(preflightNote({}), "");
  assert.match(preflightNote({ preflight: { warnings: [], flags: {} } }), /no problems found/);
  assert.equal(FLOW.video.pre.slice(0, 3).join(","), "prepare,preflight,analyze");
});

test("a note sent at the footage gate is kept for the planner and the job continues", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-preflight-note";
  const dir = freshJob(id);
  const seen = [];
  setClaudeRunner(planStandIn(dir, seen));
  try {
    startJob(id);
    let j = await waitGate(id);
    assert.equal(j.stage, "preflight");
    revise(id, "Make it 10 seconds, that is all the footage I have");
    await new Promise((r) => setTimeout(r, 300));
    j = await waitGate(id);
    assert.equal(j.stage, "approval", j.error);
    assert.match(seen[0].prompt, /USER FEEDBACK TO APPLY[\s\S]*Make it 10 seconds/);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a repair session that cannot run (e.g. no budget left) fails the job with both reasons", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-flow-repair3";
  const dir = makeJob(id, [{ src: "input/gone.mp4", in: 0, out: 1 }]);
  setClaudeRunner(async () => { throw new Error("Job budget used up: $5.98 of $6.00 spent on Claude"); });
  try {
    approve(id);
    const j = await waitSettled(id);
    assert.equal(j.status, "failed");
    assert.match(j.error, /source not found: input\/gone\.mp4 - and the repair session could not fix it: Job budget used up/);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
