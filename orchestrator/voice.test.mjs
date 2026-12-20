// node --test orchestrator/voice.test.mjs
// T26 wiring: "Make a draft voice-over" at gate 1 runs tools/draft_vo.py in the TTS venv after the brief is approved,
// without Claude; a missing model never stops the edit and the message names the setup command. The TTS interpreter is
// a stand-in script (SF_TTS_PY) so the test needs neither .venv-tts nor the Kokoro model; Claude is a stand-in too.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

process.env.SF_BRAND = "none";
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-fake-tts-"));
const FAKE = path.join(fakeDir, "python");
// argv: tools/draft_vo.py --brief <job> --voice <v>  |  tools/draft_vo.py --list-voices
fs.writeFileSync(FAKE, `#!/bin/sh
if [ -f "${fakeDir}/nomodel" ]; then
  echo '{"ok": false, "error": "Kokoro model files are missing in models/kokoro. Ask the user first, then run once: .venv-tts/bin/python tools/draft_vo.py --setup"}'; exit 1
fi
if [ "$2" = "--list-voices" ]; then echo '{"ok": true, "voices": ["af_heart", "bm_george"], "default": "af_heart"}'; exit 0; fi
ffmpeg -y -v error -f lavfi -i sine=f=300:d=2 -ar 48000 -ac 1 "$3/work/vo_draft.wav" || exit 1
echo "{\\"ok\\": true, \\"draft\\": true, \\"duration\\": 2.0, \\"voice\\": \\"$5\\", \\"words_per_minute\\": 150, \\"lines\\": [{\\"text\\": \\"a\\", \\"start\\": 0, \\"end\\": 1}],
 \\"plan_patch\\": {\\"audio\\": {\\"voiceover\\": {\\"src\\": \\"work/vo_draft.wav\\", \\"draft\\": true, \\"start\\": 0, \\"gain_db\\": 0, \\"voice\\": \\"$5\\", \\"engine\\": \\"kokoro\\"}}}}"
`);
fs.chmodSync(FAKE, 0o755);
process.env.SF_TTS_PY = FAKE;

const { JOBS_DIR } = await import("./config.mjs");
const { startJob, approve, setClaudeRunner, applyDraftVoice } = await import("./pipeline.mjs");
const { readJob, writeJob } = await import("./jobs.mjs");
const { draftVoiceStatus, voiceLabel, cleanVoice } = await import("./voice.mjs");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

const BRIEF = {
  summary: "s", goal: "g", audience: "a", single_message: "m", platform: "reels",
  length: { requested_seconds: 0, recommended_seconds: 3, reason: "short clip" },
  hooks: ["h1", "h2", "h3"].map((id) => ({ id, line: "", visual: `v ${id}`, why: "w", footage_refs: ["a.mp4 @ 0-1"] })),
  chosen_hook: "h1",
  beats: [{ id: "b1", purpose: "all", seconds: 3, footage_refs: ["a.mp4 @ 0-3"], gap: false, gap_note: "" }],
  on_screen_text: [], vo_script: "Line one.\nLine two.",
  cta: { line: "Follow", at_seconds: 2, how: "voice" }, music_need: "none",
  coverage: { covered: ["all"], gaps: [] }, shot_list: [], risks: [],
};

function freshJob(id) {
  const dir = path.join(JOBS_DIR, id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const s of ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"]) fs.mkdirSync(path.join(dir, s), { recursive: true });
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=4", "-f", "lavfi", "-i", "sine=f=440:d=4",
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(dir, "input", "a.mp4")]);
  assert.equal(r.status, 0, String(r.stderr));
  writeJob({ id, type: "video", title: id, brief: "a short reel", options: { aspect: "9:16", no_reference: true },
    status: "created", createdAt: new Date().toISOString(), history: [], feedback: [], cost_usd: 0 });
  return dir;
}
async function waitFor(id, states, ms = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const j = readJob(id);
    if (states.includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`job ${id} did not settle`);
}
const standIn = (dir, calls) => async ({ stage, prompt }) => {
  calls.push({ stage, prompt });
  if (stage === "brief") return { text: "brief", cost: 0, usage: null, structured: BRIEF };
  if (stage === "plan") {
    fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify({ output: { width: 180, height: 320, fps: 30, preset: "ultrafast" },
      clips: [{ src: "input/a.mp4", in: 0, out: 3 }], captions: { enabled: false } }));
  }
  return { text: `${stage} ok`, cost: 0, usage: null, structured: { summary: `${stage} ok`, files_written: [], assumptions: [], warnings: [] } };
};

test("voice list, labels and ids; a missing model names the setup command and never downloads", async () => {
  const st = await draftVoiceStatus({ fresh: true });
  assert.equal(st.available, true);
  assert.deepEqual(st.voices.map((v) => v.id), ["af_heart", "bm_george"]);
  assert.equal(voiceLabel("af_heart"), "Heart (US English, female)");
  assert.equal(voiceLabel("bm_george"), "George (UK English, male)");
  assert.equal(cleanVoice("bm_george"), "bm_george");
  assert.equal(cleanVoice("x; rm -rf /"), "af_heart");
  fs.writeFileSync(path.join(fakeDir, "nomodel"), "");
  try {
    const miss = await draftVoiceStatus({ fresh: true });
    assert.equal(miss.available, false);
    assert.match(miss.message, /\.venv-tts\/bin\/python tools\/draft_vo\.py --setup/);
    assert.match(miss.message, /never downloads/);
  } finally {
    fs.rmSync(path.join(fakeDir, "nomodel"));
  }
});

test("gate 1 with 'Make a draft voice-over': draft_vo.py runs in the TTS venv before planning; the planner hears of it; the plan gets audio.voiceover once", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-voice-gate";
  const dir = freshJob(id);
  const calls = [];
  setClaudeRunner(standIn(dir, calls));
  try {
    startJob(id);
    let j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "brief", j.error);
    approve(id, { brief: { chosen_hook: "h2" }, draft_vo: { voice: "bm_george" } });
    await new Promise((r) => setTimeout(r, 300));
    j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "approval", j.error);
    assert.equal(j.draft_vo.src, "work/vo_draft.wav");
    assert.equal(j.draft_vo.voice, "bm_george");
    assert.equal(j.draft_vo.applied, true);
    assert.deepEqual(calls.map((c) => c.stage), ["brief", "plan"], "no Claude session for the voice");
    assert.match(calls[1].prompt, /DRAFT VOICE-OVER .*work\/vo_draft\.wav, 2 s/);
    const ev = fs.readFileSync(path.join(dir, "logs", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const tool = ev.find((e) => e.type === "tool" && e.name === "draft_vo.py");
    assert.ok(tool && /--brief .*zz-test-voice-gate --voice bm_george/.test(tool.detail), "draft_vo.py --brief <job> --voice");
    assert.ok(ev.findIndex((e) => e.type === "stage" && e.stage === "draft_vo") < ev.findIndex((e) => e.type === "stage" && e.stage === "plan"));
    const plan = JSON.parse(fs.readFileSync(path.join(dir, "plan", "edit_plan.json"), "utf8"));
    assert.deepEqual(plan.audio.voiceover, { src: "work/vo_draft.wav", draft: true, start: 0, gain_db: 0, voice: "bm_george", engine: "kokoro" });
    // once per draft: a plan written later without it (e.g. the user removed it in the studio) is left alone
    fs.writeFileSync(path.join(dir, "plan", "edit_plan.json"), JSON.stringify({ clips: [] }));
    assert.equal(applyDraftVoice(id), false);
  } finally {
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing Kokoro model does not stop the edit: the log names the setup command and planning goes on", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const id = "zz-test-voice-nomodel";
  const dir = freshJob(id);
  const calls = [];
  setClaudeRunner(standIn(dir, calls));
  fs.writeFileSync(path.join(fakeDir, "nomodel"), "");
  try {
    startJob(id);
    let j = await waitFor(id, ["awaiting_approval", "failed"]);
    approve(id, { brief: {}, draft_vo: { voice: "af_heart" } });
    await new Promise((r) => setTimeout(r, 300));
    j = await waitFor(id, ["awaiting_approval", "failed"]);
    assert.equal(j.stage, "approval", j.error);
    assert.match(j.draft_vo.error, /draft_vo\.py --setup/);
    assert.doesNotMatch(calls.find((c) => c.stage === "plan").prompt, /DRAFT VOICE-OVER/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "plan", "edit_plan.json"), "utf8")).audio, undefined);
    assert.equal(fs.existsSync(path.join(dir, "work", "vo_draft.wav")), false);
  } finally {
    fs.rmSync(path.join(fakeDir, "nomodel"), { force: true });
    setClaudeRunner(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.after(() => fs.rmSync(fakeDir, { recursive: true, force: true }));
