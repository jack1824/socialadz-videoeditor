// node --test orchestrator/followups.test.mjs
// Lane ui-app follow-ups outside the UI: planner prompt notes (HDR vs log, voice chain, clean-up proposals),
// tools/validate_plan.py (export/brand keys, speed ramps, input LUTs, J/L limits, voice-over) and tools/qc.py's
// loudness target (plan, else brand kit, else -14). No Claude; tiny ffmpeg fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

process.env.SF_BRAND = "none";
const { JOBS_DIR, ROOT, PY_ABS } = await import("./config.mjs");
const { preflightNote, cleanupNote, prompts } = await import("./prompts.mjs");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("planner notes: HDR is converted automatically, log needs the camera LUT, speech sets the voice chain, clean-up proposals are named", () => {
  const job = { options: {}, preflight: {
    warnings: [{ code: "hdr_hlg", severity: "warn", text: "HLG", clips: ["a.mov"] }, { code: "log", severity: "warn", text: "log", clips: ["b.mov"] }],
    flags: { hdr_clips: ["a.mov", "b.mov"], voice_chain: "light", speech_clips: ["c.mp4"] } } };
  const n = preflightNote(job);
  assert.match(n, /a\.mov are HDR: the renderer converts them to SDR automatically/);
  assert.match(n, /b\.mov look like log footage, which is NOT converted: set clips\[\]\.input_lut/);
  assert.doesNotMatch(n, /graded as SDR/);
  assert.match(n, /speech in c\.mp4: set audio\.voice_chain: "light"/);
  assert.doesNotMatch(preflightNote({ preflight: { warnings: [], flags: { voice_chain: null } } }), /voice_chain/);

  const rel = "workspace/jobs/zz-test-fu-cleanup";
  const dir = path.join(ROOT, rel);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "analysis"), { recursive: true });
  try {
    assert.equal(cleanupNote(rel), "");
    fs.writeFileSync(path.join(dir, "analysis", "cleanup.json"), "{}");
    assert.match(cleanupNote(rel), /analysis\/cleanup\.json lists silences, fillers and retakes \(proposals, not cuts\)/);
    const p = prompts.plan({ type: "video", brief: "", options: { no_reference: true } }, rel, {});
    assert.match(p, /TALKING-HEAD CLEAN-UP PROPOSALS/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function mkJob(id) {
  const dir = path.join(JOBS_DIR, id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["input", "plan", "work"]) fs.mkdirSync(path.join(dir, s), { recursive: true });
  const ff = (args) => assert.equal(spawnSync("ffmpeg", ["-y", "-v", "error", ...args]).status, 0);
  ff(["-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=4", "-f", "lavfi", "-i", "sine=f=440:d=4", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "input", "a.mp4")]);
  ff(["-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(dir, "input", "mute.mp4")]);
  ff(["-f", "lavfi", "-i", "sine=f=300:d=6", path.join(dir, "work", "vo_draft.wav")]);
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ id, type: "video", options: {} }));
  return dir;
}
const validate = (dir, plan) => {
  fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify(plan));
  const r = spawnSync(PY_ABS, [path.join(ROOT, "tools", "validate_plan.py"), "--job", dir], { encoding: "utf8" });
  return JSON.parse(r.stdout);
};
const out = { width: 180, height: 320, fps: 30 };

test("validate_plan: export/brand keys are known; speed-ramp length; input_lut; J/L limits; voice-over", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, () => {
  const dir = mkJob("zz-test-fu-validate");
  try {
    // known top-level keys (no "unknown key" warnings) and their shapes
    let r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2 }], versions: [{ name: "sq", aspect: "1:1" }], cover: { t: 0.5 }, logo: false, brand: true });
    assert.equal(r.valid, true, JSON.stringify(r.errors));
    assert.ok(!r.warnings.some((w) => /unknown key/.test(w)), r.warnings.join("; "));
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2 }], versions: [{ name: "a" }, { name: "a" }], cover: { t: -1 }, brand: "yes" });
    assert.match(r.errors.join("\n"), /names must be unique/);
    assert.match(r.errors.join("\n"), /`cover` must be an object/);
    assert.match(r.errors.join("\n"), /`brand` must be true or false/);

    // speed ramp: 1x -> 3x over the first second of a 3 s source range = ln 3 / 2 + 2/3 = 1.216 s (render_edl's maths)
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 3, speed_ramp: [{ t: 0, speed: 1 }, { t: 1, speed: 3 }] }] });
    assert.equal(r.valid, true, JSON.stringify(r.errors));
    assert.ok(Math.abs(r.timeline.duration - (Math.log(3) / 2 + 2 / 3)) < 0.01, String(r.timeline.duration));
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 3, speed_ramp: [{ t: 0, speed: 1 }, { t: 1, speed: 40 }] }] });
    assert.match(r.errors.join("\n"), /speed_ramp\[1\]\.speed must be 0\.05-16/);

    // input_lut: a .cube that exists
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2, input_lut: "input/apple_log.cube" }] });
    assert.match(r.errors.join("\n"), /input_lut not found: input\/apple_log\.cube/);
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2, input_lut: "input/a.mp4" }] });
    assert.match(r.errors.join("\n"), /input_lut must be a \.cube file/);

    // J/L: lead longer than the previous shot, lead before the source start, sound from a silent source
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 0.5 }, { src: "input/a.mp4", in: 0.2, out: 2, audio_lead: 0.8 }, { src: "input/mute.mp4", in: 1, out: 2, audio_lead: 0.3 }] });
    assert.equal(r.valid, true, JSON.stringify(r.errors));
    const w = r.warnings.join("\n");
    assert.match(w, /audio_lead 0\.80 s is longer than the previous shot \(0\.50 s\)/);
    assert.match(w, /audio_lead 0\.80 s needs source sound before in 0\.20 s/);
    assert.match(w, /clips\[2\] \(input\/mute\.mp4\): audio_lead borrows sound from a source with no sound track/);
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2, audio_tail: -1 }] });
    assert.match(r.errors.join("\n"), /audio_tail must be seconds >= 0/);

    // voice-over: missing file = error; a draft = a warning; longer than the edit = a warning
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2 }], audio: { voiceover: { src: "work/nope.wav" } } });
    assert.match(r.errors.join("\n"), /audio\.voiceover\.src not found: work\/nope\.wav/);
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2 }], audio: { voiceover: { src: "work/vo_draft.wav", draft: true } } });
    assert.equal(r.valid, true);
    assert.match(r.warnings.join("\n"), /DRAFT voice/);
    assert.match(r.warnings.join("\n"), /voice-over runs 4\.0 s past the end/);

    // the approved brief's length is the target when none is given
    fs.writeFileSync(path.join(dir, "plan", "creative_brief.json"), JSON.stringify({ approved: true, length: { recommended_seconds: 2 } }));
    r = validate(dir, { output: out, clips: [{ src: "input/a.mp4", in: 0, out: 2 }] });
    assert.equal(r.stats.target_seconds, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("qc loudness target: the plan's, else the brand kit's loudness_lufs, else -14 (what render_edl aimed at)", () => {
  const kit = path.join(JOBS_DIR, "zz-test-fu-kit.json");
  const b = JSON.parse(fs.readFileSync(path.join(ROOT, "brand", "brand.json"), "utf8"));
  fs.writeFileSync(kit, JSON.stringify({ ...b, placeholder: false, loudness_lufs: -16 }));
  const code = "import qc, json; from pathlib import Path; p = Path('.'); print(json.dumps([qc.loudness_target(p, {}), qc.loudness_target(p, {'audio': {'target_lufs': -12}})]))";
  const run = (brand) => JSON.parse(spawnSync(PY_ABS, ["-c", code], { cwd: path.join(ROOT, "tools"), encoding: "utf8", env: { ...process.env, SF_BRAND: brand } }).stdout);
  try {
    assert.deepEqual(run(kit), [-16, -12]);
    assert.deepEqual(run("none"), [-14, -12]);
  } finally {
    fs.rmSync(kit, { force: true });
  }
});
