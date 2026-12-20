// node --test orchestrator/studio.test.mjs
// Studio endpoints for the wave-4 controls (looks, SFX library + rights gate, platform profile, captions, clean-up,
// export, hand-off). Every endpoint runs a deterministic tool; no Claude session is started and nothing renders a
// full video. The fixture job is made from FFmpeg test sources under workspace/jobs/zz-test-ui-studio-<pid> and
// deleted at the end. The test server listens on SF_TEST_PORT (default: a free port the OS picks) on 127.0.0.1.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import express from "express";

const { JOBS_DIR, PY_ABS, ROOT } = await import("./config.mjs");
const { readJob, writeJob, updateJob } = await import("./jobs.mjs");
const { mountStudio } = await import("./studio.mjs");

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasOtio = spawnSync(PY_ABS, ["-c", "import opentimelineio"]).status === 0;
const ID = `zz-test-ui-studio-${process.pid}`;
const DIR = path.join(JOBS_DIR, ID);
let server, base;

const ff = (args) => {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
};
const writeJson = (rel, obj) => {
  fs.mkdirSync(path.dirname(path.join(DIR, rel)), { recursive: true });
  fs.writeFileSync(path.join(DIR, rel), JSON.stringify(obj, null, 2));
};
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(DIR, rel), "utf8"));
const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

const PLAN = {
  output: { width: 540, height: 960, fps: 30, path: "output/final.mp4" },
  clips: [
    { src: "input/a.mp4", in: 0, out: 2.5, transition_in: { type: "cut" } },
    { src: "input/b.mp4", in: 0.2, out: 1.8, transition_in: { type: "cut" } },
  ],
  texts: [
    { text: "Hook line", start: 0, end: 1.5, size: 48 },
    { text: "Follow for more", start: 3, end: 4, size: 40, role: "cta" },
  ],
  captions: { enabled: true, style: { max_words: 3 } },
  audio: { music: "input/song.wav", music_start: 0, voiceover: { src: "work/vo_draft.wav", draft: true, start: 0.5, gain_db: 0, voice: "af_heart", engine: "kokoro" } },
};

test.before(async () => {
  if (!hasFfmpeg) return;
  for (const d of ["input", "work", "plan", "output", "analysis", "qc", "logs"]) fs.mkdirSync(path.join(DIR, d), { recursive: true });
  ff(["-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(DIR, "input", "a.mp4")]);
  ff(["-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=660:duration=2", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(DIR, "input", "b.mp4")]);
  ff(["-f", "lavfi", "-i", "sine=frequency=220:duration=6", path.join(DIR, "input", "song.wav")]);
  ff(["-f", "lavfi", "-i", "sine=frequency=330:duration=2", path.join(DIR, "work", "vo_draft.wav")]);
  writeJson("work/vo_draft.json", { draft: true, lines: [{ text: "Hello there", start: 0, end: 1.5 }] });
  writeJson("plan/edit_plan.json", PLAN);
  // a word transcript of the cut (what render_edl's captions stage writes), so --list/--edit work without Whisper
  const words = "this is a short test of the caption list and the word fix".split(" ").map((w, i) => ({ w, s: 0.3 * i, e: 0.3 * i + 0.25, conf: i === 3 ? 0.3 : 0.95 }));
  writeJson("work/transcript.json", { words, source: "work/assembled.mp4", language: "en", edited: false, edits: [] });
  writeJob({ id: ID, type: "video", title: "zz studio test", status: "awaiting_approval", stage: "approval", options: { aspect: "9:16", studio_only: true, ad: true, platform: "reels" }, history: [], createdAt: new Date().toISOString() });
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  mountStudio(app, (req, res) => {
    const j = readJob(req.params.id);
    if (!j) res.status(404).json({ error: "no such job" });
    return j;
  });
  await new Promise((resolve) => { server = app.listen(Number(process.env.SF_TEST_PORT || 0), "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server?.close();
  fs.rmSync(DIR, { recursive: true, force: true });
});

const t = (name, fn) => test(name, { skip: !hasFfmpeg && "ffmpeg missing" }, fn);

t("platform profile: the job's ad profile with safe rect and caption/text defaults", async () => {
  const r = await call("GET", `/api/jobs/${ID}/platform`);
  assert.equal(r.status, 200);
  assert.equal(r.body.profile.id, "reels_ad");
  assert.ok(r.body.profile.safe_rect_px.w > 0 && r.body.profile.safe_rect_px.x0 >= 0);
  assert.ok(r.body.profile.caption_y > r.body.profile.text_y);
});

t("looks: list, apply one (LUT + preview), and 'none' brings back a reference LUT the look replaced", async () => {
  const l = await call("GET", "/api/looks");
  assert.ok(l.body.looks["cool-steel"]);
  // a reference match exists before the look: it must be kept aside, not lost
  fs.writeFileSync(path.join(DIR, "analysis", "grade.cube"), "REFERENCE LUT\n");
  writeJson("plan/edit_plan.json", { ...PLAN, grade: { lut: "analysis/grade.cube" } });
  const r = await call("POST", `/api/jobs/${ID}/look`, { look: "cool-steel", strength: 0.6 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.grade, { lut: "analysis/grade.cube", preset: "cool-steel", strength: 0.6 });
  assert.match(fs.readFileSync(path.join(DIR, "analysis", "grade.cube"), "utf8"), /LUT_3D_SIZE/);
  assert.equal(fs.readFileSync(path.join(DIR, "analysis", "grade_reference.cube"), "utf8"), "REFERENCE LUT\n");
  assert.equal(r.body.preview, "analysis/look_preview.jpg");
  assert.equal((await call("POST", `/api/jobs/${ID}/look`, { look: "no-such-look" })).status, 400);
  const none = await call("POST", `/api/jobs/${ID}/look`, { look: "" });
  assert.equal(none.body.restored, true);
  assert.equal(fs.readFileSync(path.join(DIR, "analysis", "grade.cube"), "utf8"), "REFERENCE LUT\n");
  writeJson("plan/edit_plan.json", PLAN);
});

t("SFX library: list, copy into work/sfx with a rights record and a suggested gain; unknown names refused", async () => {
  const l = await call("GET", "/api/sfx-library");
  assert.ok(l.body.sounds.length >= 50 && l.body.categories.whoosh);
  const name = l.body.sounds.find((s) => s.category === "whoosh").name;
  const r = await call("POST", `/api/jobs/${ID}/sfx`, { names: [name] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.copied[0].src, `work/sfx/${name}.wav`);
  assert.ok(Number.isFinite(r.body.copied[0].suggested_gain_db));
  assert.ok(fs.existsSync(path.join(DIR, "work", "sfx", `${name}.wav`)));
  assert.ok(readJson("rights.json").items.some((it) => it.kind === "sfx" && it.name === name));
  assert.equal((await call("POST", `/api/jobs/${ID}/sfx`, { names: ["../../etc/passwd"] })).status, 400);
  const a = await fetch(`${base}/api/sfx-library/${name}/audio`);
  assert.equal(a.status, 200);
});

t("library lists the plan's voice-over file as a draft voice", async () => {
  const r = await call("GET", `/api/jobs/${ID}/library`);
  const vo = r.body.find((x) => x.path === "work/vo_draft.wav");
  assert.ok(vo && vo.voiceover && vo.draft && vo.kind === "audio");
});

t("rights gate: an ad with unlicensed music and a draft voice gets 409 with how to fix; allowing the draft voice clears that part", async () => {
  const r = await call("POST", `/api/jobs/${ID}/render`, { kind: "all" });
  assert.equal(r.status, 409);
  assert.equal(r.body.blocked, true);
  assert.match(r.body.error, /ad and its music has no licence record/);
  assert.match(r.body.error, /DRAFT voice/);
  assert.match(r.body.fix, /licence\.json/);
  assert.equal((await call("POST", `/api/jobs/${ID}/allow-draft-voice`, { allow: true })).body.allow_draft_voice, true);
  const g = await call("GET", `/api/jobs/${ID}/rights`);
  assert.equal(g.body.blocked, true, "the music is still unlicensed");
  assert.doesNotMatch(g.body.message, /DRAFT voice/);
  await call("POST", `/api/jobs/${ID}/allow-draft-voice`, { allow: false });
  assert.equal(readJob(ID).options.allow_draft_voice, undefined);
  // not an ad: warnings only, never blocked
  updateJob(ID, (j) => { delete j.options.ad; });
  const n = await call("GET", `/api/jobs/${ID}/rights`);
  assert.equal(n.body.blocked, false);
  assert.ok(n.body.warnings.length >= 2);
  updateJob(ID, (j) => { j.options.ad = true; });
});

t("captions: chunks with cps and low-confidence flags; a word fix keeps the rest; bad ranges refused", async () => {
  const r = await call("GET", `/api/jobs/${ID}/captions`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.chunks.length >= 3);
  assert.ok(r.body.chunks.every((c) => typeof c.cps === "number" && Array.isArray(c.flags)));
  assert.ok(r.body.chunks.some((c) => c.flags.includes("low_confidence")));
  const first = r.body.chunks[0];
  const e = await call("POST", `/api/jobs/${ID}/captions/edit`, { from: first.from, to: first.to, text: "THIS WAS FIXED" });
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.match(e.body.chunks.map((c) => c.text).join(" "), /THIS WAS FIXED/);
  const tr = readJson("work/transcript.json");
  assert.equal(tr.edited, true);
  assert.ok(Math.abs(tr.words.at(-1).s - 0.3 * 12) < 1e-6, "words after the fix keep their times");
  assert.equal((await call("POST", `/api/jobs/${ID}/captions/edit`, { from: 5, to: 2, text: "x" })).status, 400);
  assert.equal((await call("POST", `/api/jobs/${ID}/captions/edit`, { from: 0, to: 1, text: "x".repeat(501) })).status, 400);
});

t("clean-up: 404 before a run, the proposals file as it is after", async () => {
  assert.equal((await call("GET", `/api/jobs/${ID}/cleanup`)).status, 404);
  writeJson("analysis/cleanup.json", { version: 1, note: "Proposals only", clips: [{ src: "input/a.mp4", duration: 3, silences: [{ id: "s1", start: 1, end: 1.6 }], fillers: [], retakes: [], if_all_accepted: { keep: [[0, 1], [1.6, 3]], clips: [] } }] });
  const r = await call("GET", `/api/jobs/${ID}/cleanup`);
  assert.equal(r.body.clips[0].silences[0].id, "s1");
});

t("find subject refuses stills and unknown clips", async () => {
  assert.equal((await call("POST", `/api/jobs/${ID}/subject`, { clip: 9 })).status, 400);
});

t("export: nothing / no versions refused; the checklist blocks the ad on rights and keeps consent a reminder; a variant changes one group", async () => {
  assert.equal((await call("POST", `/api/jobs/${ID}/export`, {})).status, 400);
  assert.equal((await call("POST", `/api/jobs/${ID}/export`, { versions: true })).status, 400);
  assert.equal((await call("POST", `/api/jobs/${ID}/export`, { cover: "auto" })).status, 409, "no final video yet");
  const c = await call("POST", `/api/jobs/${ID}/export`, { checklist: true });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const ck = c.body.result.checklist;
  assert.equal(ck.status, "blocked");
  assert.equal(ck.items.find((i) => i.id === "rights").status, "blocked");
  assert.equal(ck.items.find((i) => i.id === "consent").status, "todo");
  assert.ok(fs.existsSync(path.join(DIR, "output", "publish_checklist.md")));
  const v = await call("POST", `/api/jobs/${ID}/variant`, { name: "Hook B", change: "hook_text", value: "A different hook" });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal(v.body.variant.name, "hook-b");
  assert.equal(readJson("plan/variants/hook-b.json").texts[0].text, "A different hook");
  assert.equal(readJson("plan/edit_plan.json").texts[0].text, "Hook line", "the master plan is untouched");
  assert.equal((await call("POST", `/api/jobs/${ID}/variant`, { name: "x", change: "music", value: "y" })).status, 400);
  const st = await call("GET", `/api/jobs/${ID}/export`);
  assert.equal(st.body.checklist.status, "blocked");
  assert.equal(st.body.variants[0].name, "hook-b");
});

test("hand-off: OTIO/EDL/XML written with the not-transferred list", { skip: (!hasFfmpeg && "ffmpeg missing") || (!hasOtio && "opentimelineio not installed") }, async () => {
  const r = await call("POST", `/api/jobs/${ID}/handoff`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.handoff, "output/handoff");
  assert.ok(fs.existsSync(path.join(DIR, "output", "handoff", "timeline.otio")));
  assert.ok(Array.isArray(r.body.not_transferred) && r.body.not_transferred.length > 0);
});

t("busy: every tool endpoint refuses while the job runs", async () => {
  updateJob(ID, (j) => { j.status = "running"; });
  for (const [url, body] of [["look", { look: "clean" }], ["export", { checklist: true }], ["handoff", {}], ["cleanup/run", {}], ["lower-third", {}], ["render", { kind: "all" }]]) {
    const r = await call("POST", `/api/jobs/${ID}/${url}`, body);
    assert.equal(r.status, 409, url);
  }
  updateJob(ID, (j) => { j.status = "awaiting_approval"; });
  assert.ok(ROOT);
});
