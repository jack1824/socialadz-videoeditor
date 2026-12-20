// Timeline studio API: read/write the edit plan, library media, thumbnails, waveforms, beats,
// local renders (no tokens), template re-renders (no tokens) and "ask Claude" edits.
// Wave-4 wiring (all deterministic tools, never Claude): looks, the SFX library + rights gate, captions list/fix,
// platform profile, clean-up proposals, find subject, lower third, export (versions, cover, variants, checklist)
// and the OpenTimelineIO hand-off.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import multer from "multer";
import { PY_ABS, TOOLS, ROOT } from "./config.mjs";
import { jobDir, readJob, emit, updateJob, readTemplate, checkTemplateRequest } from "./jobs.mjs";
import { studioRender, studioAsk, templateRender, runTool, parseToolResult } from "./pipeline.mjs";

const VIDEO = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;
const IMAGE = /\.(jpe?g|png|webp|bmp|tiff?|heic)$/i;
const AUDIO = /\.(mp3|wav|m4a|aac|flac|ogg)$/i;

const infoCache = new Map();
function probe(file) {
  const st = fs.statSync(file);
  const key = `${file}:${st.mtimeMs}`;
  if (infoCache.has(key)) return infoCache.get(key);
  const r = spawnSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { encoding: "utf8" });
  let info = {};
  try {
    const d = JSON.parse(r.stdout);
    const v = d.streams?.find((s) => s.codec_type === "video");
    const a = d.streams?.find((s) => s.codec_type === "audio");
    info = { duration: Number(d.format?.duration || 0), width: v?.width, height: v?.height, has_audio: !!a };
  } catch {}
  infoCache.set(key, info);
  return info;
}

function inside(base, p) {
  const rel = path.relative(base, p);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function runPy(script, args) {
  return new Promise((resolve, reject) => {
    const c = spawn(PY_ABS, [path.join(TOOLS, script), ...args], { cwd: ROOT });
    let err = "";
    c.stderr.on("data", (d) => (err += d));
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-400)))));
  });
}

// A tool whose JSON result the endpoint returns as it is (quick reads: lists, checks, profiles). Never throws:
// a failure comes back as {ok: false, error}.
export function runPyJson(script, args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const c = spawn(PY_ABS, [path.join(TOOLS, script), ...args.map(String)], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    let out = "", err = "";
    const timer = setTimeout(() => c.kill("SIGTERM"), timeoutMs);
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    c.on("close", (code) => {
      clearTimeout(timer);
      const r = parseToolResult(out);
      if (r && typeof r === "object") return resolve(code === 0 || r.ok === false ? r : { ok: false, ...r });
      resolve({ ok: false, error: (err || out).trim().slice(-400) || `${script} exited with ${code}` });
    });
  });
}

// Long studio actions (export, lower third, clean-up transcription, hand-off) run outside the render queue: one at a
// time per job, and never while a render or a Claude edit runs. Their tool lines stream into the job log.
const tasks = new Map(); // job id -> label
const BUSY = "This edit is busy - wait for the current step to finish.";
export const studioTaskRunning = (id) => tasks.get(id) || null;
async function studioTask(id, label, fn) {
  tasks.set(id, label);
  emit(id, { type: "stage", stage: label });
  try {
    return await fn({ child: null });
  } finally {
    tasks.delete(id);
    emit(id, { type: "studio_done", stage: label });
  }
}
const isBusy = (j) => ["running", "queued"].includes(j.status) || tasks.has(j.id);
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const readJsonFile = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const relJob = (dir, p) => path.relative(dir, String(p)).split(path.sep).join("/");
const sfxIndex = () => readJsonFile(path.join(ROOT, "library", "sfx", "index.json")) || { sounds: [], categories: {} };

// The job's platform profile (tools/platforms.py --job): safe zone, caption/text defaults. Cached per plan + job mtime.
const profileCache = new Map();
export async function jobProfile(dir) {
  const st = (f) => { try { return fs.statSync(path.join(dir, f)).mtimeMs; } catch { return 0; } };
  const key = `${dir}:${st("plan/edit_plan.json")}:${st("job.json")}`;
  if (profileCache.has(key)) return profileCache.get(key);
  const r = await runPyJson("platforms.py", ["--job", dir]);
  if (r.ok !== false && r.profile) profileCache.set(key, r.profile);
  return r.profile || null;
}

export function mountStudio(app, getJobOr404) {
  const job = (req, res) => getJobOr404(req, res);

  app.get("/api/jobs/:id/plan", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const dir = jobDir(j.id);
    const read = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(dir, rel), "utf8")); } catch { return null; } };
    const p = path.join(dir, "plan", "edit_plan.json");
    res.json({
      plan: read("plan/edit_plan.json"),
      mtime: fs.existsSync(p) ? fs.statSync(p).mtimeMs : 0,
      timeline: read("work/timeline.json"),
      style: read("analysis/style_profile.json"),
      assembled: fs.existsSync(path.join(dir, "work/assembled.mp4")) ? fs.statSync(path.join(dir, "work/assembled.mp4")).mtimeMs : 0,
      chat: j.studioChat || [],
      // the last final render's report (render_edl finish result: audio.voice_to_music_db, safe_zone_warnings...),
      // when the render step saved it (work/finish_report.json)
      finish: read("work/finish_report.json"),
      task: tasks.get(j.id) || null,
    });
  });

  app.put("/api/jobs/:id/plan", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const plan = req.body?.plan;
    if (!plan || typeof plan !== "object" || !Array.isArray(plan.clips)) return res.status(400).json({ error: "plan must be an object with a clips array" });
    for (const [i, c] of plan.clips.entries()) {
      if (typeof c.src !== "string") return res.status(400).json({ error: `clip ${i + 1} has no source` });
      if (c.duration == null && !(Number(c.out) > Number(c.in))) return res.status(400).json({ error: `clip ${i + 1}: out must be after in` });
    }
    const dir = jobDir(j.id);
    const p = path.join(dir, "plan", "edit_plan.json");
    if (fs.existsSync(p)) {
      const hist = path.join(dir, "plan", "history");
      fs.mkdirSync(hist, { recursive: true });
      fs.copyFileSync(p, path.join(hist, `edit_plan_${Date.now()}.json`));
      const old = fs.readdirSync(hist).sort();
      old.slice(0, Math.max(0, old.length - 50)).forEach((f) => fs.rmSync(path.join(hist, f)));
    }
    fs.writeFileSync(p, JSON.stringify(plan, null, 2));
    updateJob(j.id, (x) => { x.planEditedByUser = true; });
    res.json({ ok: true, mtime: fs.statSync(p).mtimeMs });
  });

  app.get("/api/jobs/:id/library", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const dir = path.join(jobDir(j.id), "input");
    const items = fs.readdirSync(dir).filter((f) => !f.startsWith(".")).sort().map((f) => {
      const kind = VIDEO.test(f) ? "video" : IMAGE.test(f) ? "image" : AUDIO.test(f) ? "audio" : "other";
      return { path: `input/${f}`, name: f, kind, ...(kind === "other" ? {} : probe(path.join(dir, f))) };
    });
    const gdir = path.join(jobDir(j.id), "work", "graphics");
    if (fs.existsSync(gdir)) {
      for (const f of fs.readdirSync(gdir).sort()) {
        if (!VIDEO.test(f) && !IMAGE.test(f)) continue;
        items.push({ path: `work/graphics/${f}`, name: f, kind: VIDEO.test(f) ? "video" : "image", graphic: true, ...probe(path.join(gdir, f)) });
      }
    }
    const sdir = path.join(jobDir(j.id), "work", "sfx");
    if (fs.existsSync(sdir)) {
      for (const f of fs.readdirSync(sdir).sort()) if (AUDIO.test(f)) items.push({ path: `work/sfx/${f}`, name: f, kind: "audio", sfx: true, ...probe(path.join(sdir, f)) });
    }
    // the plan's voice-over (work/vo_draft.wav from tools/draft_vo.py, or a recording elsewhere in the job)
    const vo = readJsonFile(path.join(jobDir(j.id), "plan", "edit_plan.json"))?.audio?.voiceover;
    const vsrc = vo?.src && path.resolve(jobDir(j.id), String(vo.src));
    if (vsrc && inside(jobDir(j.id), vsrc) && fs.existsSync(vsrc) && !items.some((x) => x.path === vo.src)) {
      items.push({ path: vo.src, name: path.basename(vsrc), kind: "audio", voiceover: true, draft: !!vo.draft, ...probe(vsrc) });
    }
    res.json(items);
  });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => cb(null, path.join(jobDir(req.params.id), "input")),
      filename: (req, file, cb) => {
        const dir = path.join(jobDir(req.params.id), "input");
        const ext = path.extname(file.originalname).toLowerCase().replace(/[^.\w]/g, "");
        let base = path.basename(file.originalname, path.extname(file.originalname)).replace(/[^\w.-]+/g, "_").slice(0, 60) || "file";
        let name = base + ext, i = 1;
        while (fs.existsSync(path.join(dir, name))) name = `${base}_${i++}${ext}`;
        cb(null, name);
      },
    }),
    limits: { fileSize: 8 * 1024 ** 3 },
  });
  app.post("/api/jobs/:id/library", (req, res, next) => (job(req, res) ? next() : null), upload.array("files", 50), (req, res) => {
    res.json({ ok: true, added: (req.files || []).map((f) => `input/${f.filename}`) });
  });

  // Small JPEG of a source frame, cached.
  app.get("/api/jobs/:id/thumb", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const dir = jobDir(j.id);
    const src = path.resolve(dir, String(req.query.src || ""));
    if (!inside(dir, src) || !fs.existsSync(src)) return res.sendStatus(404);
    const t = Math.max(0, Number(req.query.t || 0));
    const h = [120, 360, 720].includes(Number(req.query.h)) ? Number(req.query.h) : 120; // 360/720: the framing view
    const key = crypto.createHash("md5").update(`${src}:${fs.statSync(src).mtimeMs}:${t.toFixed(2)}${h === 120 ? "" : `:${h}`}`).digest("hex").slice(0, 16);
    const out = path.join(dir, "work", "thumbs", `${key}.jpg`);
    if (fs.existsSync(out)) return res.sendFile(out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const args = IMAGE.test(src) ? ["-i", src] : ["-ss", t.toFixed(3), "-i", src];
    const c = spawn("ffmpeg", ["-y", "-v", "error", ...args, "-frames:v", "1", "-vf", `scale=-2:${h}`, "-q:v", "5", out]);
    c.on("close", () => (fs.existsSync(out) ? res.sendFile(out) : res.sendStatus(404)));
  });

  // Waveform peaks for any audio/video inside the job, cached.
  app.get("/api/jobs/:id/peaks", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const dir = jobDir(j.id);
    const src = path.resolve(dir, String(req.query.path || ""));
    if (!inside(dir, src) || !fs.existsSync(src)) return res.status(404).json({ peaks: [] });
    const key = crypto.createHash("md5").update(`${src}:${fs.statSync(src).mtimeMs}`).digest("hex").slice(0, 16);
    const out = path.join(dir, "work", "peaks", `${key}.json`);
    try {
      if (!fs.existsSync(out)) await runPy("peaks.py", ["--media", src, "--out", out]);
      res.sendFile(out);
    } catch (e) {
      res.status(500).json({ error: e.message, peaks: [] });
    }
  });

  // Beat grid for the plan's music (respects music_start), cached.
  app.get("/api/jobs/:id/beats", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const dir = jobDir(j.id);
    const src = path.resolve(dir, String(req.query.path || ""));
    const start = Math.max(0, Number(req.query.start || 0));
    if (!inside(dir, src) || !fs.existsSync(src)) return res.json({ beats: [] });
    const key = crypto.createHash("md5").update(`${src}:${fs.statSync(src).mtimeMs}:${start}`).digest("hex").slice(0, 16);
    const out = path.join(dir, "work", "beats", `${key}.json`);
    try {
      if (!fs.existsSync(out)) await runPy("beats.py", ["--audio", src, "--out", out, "--start", String(start)]);
      res.sendFile(out);
    } catch (e) {
      res.json({ beats: [], error: e.message });
    }
  });

  app.post("/api/jobs/:id/render", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const kind = ["preview", "stills", "finish", "all"].includes(req.body?.kind) ? req.body.kind : "preview";
    if (!fs.existsSync(path.join(jobDir(j.id), "plan", "edit_plan.json"))) return res.status(409).json({ error: "No timeline yet." });
    // Rights gate before a deliverable: an ad with unlicensed music or a draft voice-over is not rendered.
    let rights = null;
    if (kind === "finish" || kind === "all") {
      rights = await runPyJson("sfx_library.py", ["--check-rights", "--job", jobDir(j.id)]);
      if (rights.blocked) {
        return res.status(409).json({ error: rights.message, blocked: true, rights,
          fix: "Music: put a <track>.licence.json next to the track (library/music/README.md) or use another track. Draft voice: pick the real recording for the VOICE-OVER lane, or allow the draft voice for this ad." });
      }
    }
    studioRender(j.id, kind, req.body?.times);
    res.json({ ok: true, warnings: rights?.warnings || [] });
  });

  // Template jobs: new text/colour/size, rendered locally with --keep-edits so timeline edits survive.
  app.post("/api/jobs/:id/template-render", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (j.type !== "template") return res.status(409).json({ error: "This is not a template job." });
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const tpl = readTemplate(j.template);
    if (!tpl) return res.status(409).json({ error: `Template "${j.template}" is not installed.` });
    // aspect: the request's aspect, else props.aspect, else the job's; job.props.aspect always equals options.aspect
    const checked = checkTemplateRequest(tpl, { base: j.props, props: req.body?.props, aspect: req.body?.aspect, fallback: j.options?.aspect });
    if (checked.error) return res.status(400).json({ error: checked.error });
    updateJob(j.id, (x) => {
      x.props = checked.props;
      x.options = { ...(x.options || {}), no_reference: true, aspect: checked.aspect };
    });
    templateRender(j.id);
    res.json({ ok: true, props: checked.props, aspect: checked.aspect });
  });

  app.post("/api/jobs/:id/ask", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const msg = String(req.body?.message || "").trim().slice(0, 4000);
    if (!msg) return res.status(400).json({ error: "Type what you want changed." });
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    studioAsk(j.id, msg);
    emit(j.id, { type: "info", text: `You: ${msg}` });
    res.json({ ok: true });
  });

  // ---------- wave 4: deterministic tools behind the studio's new controls (no Claude anywhere below) ----------
  const planOf = (dir) => readJsonFile(path.join(dir, "plan", "edit_plan.json"));
  const fail = (res, r, code = 500) => res.status(code).json({ error: String(r?.error || r?.message || "the tool failed").slice(-600), result: r });

  // Look picker (T18): data/looks.json and tools/make_look.py --job (analysis/grade.cube + look_preview.jpg).
  app.get("/api/looks", (_req, res) => res.json(readJsonFile(path.join(ROOT, "data", "looks.json")) || { looks: {} }));
  app.post("/api/jobs/:id/look", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const look = String(req.body?.look || "");
    const looks = readJsonFile(path.join(ROOT, "data", "looks.json"))?.looks || {};
    const dir = jobDir(j.id);
    const cube = path.join(dir, "analysis", "grade.cube"), keep = path.join(dir, "analysis", "grade_reference.cube");
    if (!look) { // "no look": the reference colour match comes back if a look replaced it
      if (!fs.existsSync(keep)) return res.json({ ok: true, grade: null });
      fs.copyFileSync(keep, cube);
      return res.json({ ok: true, grade: { lut: "analysis/grade.cube" }, restored: true });
    }
    if (!/^[a-z0-9-]{1,40}$/.test(look) || !looks[look]) return res.status(400).json({ error: "unknown look" });
    // make_look writes analysis/grade.cube: keep a reference match (a LUT the plan uses without a preset) aside first
    const g = planOf(dir)?.grade;
    if (fs.existsSync(cube) && g?.lut && !g.preset && !fs.existsSync(keep)) fs.copyFileSync(cube, keep);
    const strength = Math.min(1, Math.max(0, num(req.body?.strength, 1)));
    const r = await runPyJson("make_look.py", ["--job", jobDir(j.id), "--look", look, "--strength", String(strength)]);
    if (r.ok === false) return fail(res, r);
    const preview = fs.existsSync(path.join(jobDir(j.id), "analysis", "look_preview.jpg")) ? "analysis/look_preview.jpg" : null;
    res.json({ ok: true, grade: { lut: "analysis/grade.cube", preset: look, strength }, look: looks[look].plan_look || {}, preview });
  });

  // SFX library (T14): library/sfx (89 CC0 sounds) -> sfx_library.py --copy into work/sfx + rights.json.
  app.get("/api/sfx-library", (_req, res) => {
    const idx = sfxIndex();
    res.json({ categories: idx.categories || {}, defaults: idx.defaults || {}, licence_note: idx.licence_note,
      sounds: (idx.sounds || []).map((x) => ({ name: x.name, category: x.category, duration: x.duration, what: x.what, licence: x.licence })) });
  });
  app.get("/api/sfx-library/:name/audio", (req, res) => {
    const x = (sfxIndex().sounds || []).find((s) => s.name === req.params.name);
    const base = path.join(ROOT, "library", "sfx");
    const p = x && path.resolve(base, x.file);
    if (!p || !inside(base, p) || !fs.existsSync(p)) return res.sendStatus(404);
    res.sendFile(p);
  });
  app.post("/api/jobs/:id/sfx", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const known = new Set((sfxIndex().sounds || []).map((s) => s.name));
    const names = (Array.isArray(req.body?.names) ? req.body.names : []).map(String).filter((n) => known.has(n)).slice(0, 20);
    if (!names.length) return res.status(400).json({ error: "pick a sound from the library" });
    const r = await runPyJson("sfx_library.py", ["--copy", names.join(","), "--job", jobDir(j.id)]);
    if (r.ok === false) return fail(res, r);
    res.json({ ok: true, copied: r.copied || [], bed_lufs: r.bed_lufs });
  });

  // Rights (T14/T26): the same check the Render final gate runs; `allow-draft-voice` is the user's confirmation that an
  // ad may go out with the generated draft voice (job.options.allow_draft_voice).
  app.get("/api/jobs/:id/rights", async (req, res) => {
    const j = job(req, res);
    if (j) res.json(await runPyJson("sfx_library.py", ["--check-rights", "--job", jobDir(j.id)]));
  });
  app.post("/api/jobs/:id/allow-draft-voice", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const allow = req.body?.allow === true;
    updateJob(j.id, (x) => {
      x.options = { ...(x.options || {}) };
      if (allow) x.options.allow_draft_voice = true;
      else delete x.options.allow_draft_voice;
    });
    res.json({ ok: true, allow_draft_voice: allow });
  });

  // Platform profile (T08): safe zone + default caption/text heights for the studio.
  app.get("/api/jobs/:id/platform", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const p = await jobProfile(jobDir(j.id));
    if (!p) return res.status(500).json({ error: "could not read the platform profile (tools/platforms.py)" });
    res.json({ profile: p });
  });

  // Captions (T16): chunks of work/transcript.json as burned, and word fixes that keep the other words' timing.
  const captionArgs = async (dir, plan) => {
    const o = plan?.output || {};
    const prof = await jobProfile(dir);
    return ["--width", String(o.width || 1080), "--height", String(o.height || 1920), "--style", JSON.stringify(plan?.captions?.style || {}),
      ...(prof?.id ? ["--platform", prof.id] : []), ...(plan?.brand === false ? ["--no-brand"] : [])];
  };
  app.get("/api/jobs/:id/captions", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const dir = jobDir(j.id);
    const tr = path.join(dir, "work", "transcript.json");
    if (!fs.existsSync(tr)) return res.status(404).json({ error: "No transcript yet: turn on Burn captions and Render final once to make it." });
    const r = await runPyJson("make_captions.py", ["--transcript", tr, "--list", ...(await captionArgs(dir, planOf(dir)))]);
    if (r.ok === false) return fail(res, r);
    const srt = fs.existsSync(path.join(dir, "output", "captions.srt")) ? "output/captions.srt" : null;
    res.json({ ...r, srt, transcript: "work/transcript.json" });
  });
  app.post("/api/jobs/:id/captions/edit", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const from = Number(req.body?.from), to = Number(req.body?.to);
    const text = String(req.body?.text ?? "");
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) return res.status(400).json({ error: "from/to must be word indexes (from <= to)" });
    if (text.length > 500) return res.status(400).json({ error: "the caption text is too long (500 characters at most)" });
    const dir = jobDir(j.id);
    const tr = path.join(dir, "work", "transcript.json");
    if (!fs.existsSync(tr)) return res.status(404).json({ error: "No transcript yet." });
    const r = await runPyJson("make_captions.py", ["--transcript", tr, "--edit", JSON.stringify({ from, to, text }), "--list", ...(await captionArgs(dir, planOf(dir)))]);
    if (r.ok === false) return fail(res, r, 400);
    res.json({ ok: true, ...r });
  });

  // Clean-up proposals (T17): analysis/cleanup.json (source-time silences, fillers, retakes); proposals only.
  app.get("/api/jobs/:id/cleanup", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    const d = readJsonFile(path.join(jobDir(j.id), "analysis", "cleanup.json"));
    if (!d) return res.status(404).json({ error: "No clean-up proposals yet.", task: tasks.get(j.id) || null });
    res.json(d);
  });
  app.post("/api/jobs/:id/cleanup/run", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    try {
      const r = await studioTask(j.id, "cleanup", (ctl) => runTool(j.id, ctl, "cleanup_speech.py", ["--job", jobDir(j.id), "--transcribe"]));
      res.json({ ok: true, result: r, cleanup: readJsonFile(path.join(jobDir(j.id), "analysis", "cleanup.json")) });
    } catch (e) { res.status(500).json({ error: String(e.message).slice(-600) }); }
  });

  // Find subject (T20, Apple Vision): one clip -> focus_x/focus_y (still subject) or focus_path (moving subject).
  app.post("/api/jobs/:id/subject", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const dir = jobDir(j.id);
    const plan = planOf(dir);
    const c = plan?.clips?.[Number(req.body?.clip)];
    if (!c) return res.status(400).json({ error: "no such clip" });
    const src = path.resolve(dir, String(c.src || ""));
    if (!inside(dir, src) || !fs.existsSync(src) || !VIDEO.test(src)) return res.status(400).json({ error: "Find subject works on video clips." });
    const o = plan.output || {};
    const args = ["--clip", src, "--width", String(o.width || 1080), "--height", String(o.height || 1920)];
    if (c.in != null) args.push("--in", String(c.in));
    if (c.out != null) args.push("--out", String(c.out));
    const r = await runPyJson("find_subject.py", args, { timeoutMs: 300000 });
    if (r.ok === false) return fail(res, r, 422);
    res.json({ ok: true, ...r, src: c.src });
  });

  // "Add lower third" (T10): the brand lower-third template as a transparent overlay (render_template.py --overlay).
  app.post("/api/jobs/:id/lower-third", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const tpl = readTemplate("lower-third");
    if (!tpl) return res.status(409).json({ error: 'The "lower-third" template is not installed.' });
    const p = req.body?.props && typeof req.body.props === "object" ? req.body.props : {};
    const props = {};
    for (const f of tpl.fields || []) {
      const v = p[f.key];
      if (v == null || v === "") continue;
      if (f.type === "color") { if (/^#[0-9a-f]{6}$/i.test(String(v))) props[f.key] = String(v); continue; }
      const t = String(v).trim();
      if (f.max && [...t].length > Number(f.max)) return res.status(400).json({ error: `${f.label || f.key}: ${f.max} characters at most` });
      if (t) props[f.key] = t;
    }
    const secs = num(req.body?.seconds, NaN);
    if (Number.isFinite(secs) && tpl.duration_prop) props[tpl.duration_prop] = Math.min(tpl.duration_range?.[1] ?? 6, Math.max(tpl.duration_range?.[0] ?? 2, secs));
    const dir = jobDir(j.id);
    const aspect = (() => { const o = planOf(dir)?.output || {}; const r = (o.width || 1080) / (o.height || 1920); return r > 1.2 ? "16:9" : r > 0.85 ? "1:1" : "9:16"; })();
    const gdir = path.join(dir, "work", "graphics");
    fs.mkdirSync(gdir, { recursive: true });
    let n = 1;
    while (fs.existsSync(path.join(gdir, `lower_third_${n}.webm`))) n++;
    const out = path.join(gdir, `lower_third_${n}.webm`);
    try {
      const r = await studioTask(j.id, "lower_third", (ctl) => runTool(j.id, ctl, "render_template.py",
        ["--template", "lower-third", "--job", dir, "--props", JSON.stringify(props), "--aspect", aspect, "--overlay", out]));
      res.json({ ok: true, overlay: r.plan_overlay || { src: relJob(dir, out), start: 0, end: r.duration || 4, x: 0.5, y: 0.5, width: 1 }, duration: r.duration, brand: r.brand });
    } catch (e) { res.status(500).json({ error: String(e.message).slice(-600) }); }
  });

  // Export (T22): versions + covers + checklist, one cover frame, A/B variants; and the OTIO hand-off (T23).
  const exportState = (dir) => {
    const ls = (rel, re) => { try { return fs.readdirSync(path.join(dir, rel)).filter((f) => re.test(f)).sort().map((f) => `${rel}/${f}`); } catch { return []; } };
    const plan = planOf(dir) || {};
    const out = plan.output?.path || "output/final.mp4";
    return {
      final: fs.existsSync(path.join(dir, out)) ? out : null,
      versions: ls("output/versions", /\.(mp4|jpg)$/i),
      variants: readJsonFile(path.join(dir, "plan", "variants.json"))?.variants || [],
      variant_files: ls("output/variants", /\.mp4$/i),
      cover: fs.existsSync(path.join(dir, "output", "cover.jpg")) ? { file: "output/cover.jpg", t: plan.cover?.t ?? null } : null,
      checklist: readJsonFile(path.join(dir, "output", "publish_checklist.json")),
      handoff: fs.existsSync(path.join(dir, "output", "handoff", "README.txt")) ? "output/handoff/README.txt" : null,
    };
  };
  app.get("/api/jobs/:id/export", (req, res) => {
    const j = job(req, res);
    if (j) res.json(exportState(jobDir(j.id)));
  });
  app.post("/api/jobs/:id/export", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const dir = jobDir(j.id);
    const plan = planOf(dir);
    if (!plan) return res.status(409).json({ error: "No timeline yet." });
    const b = req.body || {};
    const args = ["--job", dir];
    if (b.versions) {
      if (!(plan.versions || []).length) return res.status(400).json({ error: "Add a version row first (name, platform, format)." });
      args.push("--versions", "all");
    }
    if (b.cover != null && b.cover !== false) {
      if (!exportState(dir).final) return res.status(409).json({ error: "Render final first: the cover is taken from the final video." });
      args.push(...(b.cover === "auto" || b.cover === true ? ["--cover"] : ["--cover", String(Math.max(0, num(b.cover, 0)))]));
    }
    if (b.checklist) args.push("--checklist");
    if (args.length === 2) return res.status(400).json({ error: "nothing to export" });
    try {
      const r = await studioTask(j.id, "export", (ctl) => runTool(j.id, ctl, "export_versions.py", args));
      res.json({ ok: true, result: r, state: exportState(dir), plan_mtime: fs.statSync(path.join(dir, "plan", "edit_plan.json")).mtimeMs });
    } catch (e) { res.status(500).json({ error: String(e.message).slice(-600), result: e.result }); }
  });
  app.post("/api/jobs/:id/variant", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const b = req.body || {};
    const name = String(b.name || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    if (!name) return res.status(400).json({ error: "give the variant a name" });
    if (!["hook_text", "first_clip", "cta", "cover"].includes(b.change)) return res.status(400).json({ error: "change one of: hook text, CTA, first clip, cover" });
    const value = typeof b.value === "string" ? b.value : JSON.stringify(b.value ?? "");
    if (!value || value.length > 2000) return res.status(400).json({ error: "give the new value" });
    const args = ["--job", jobDir(j.id), "--variant", name, "--change", b.change, "--value", value, ...(b.render ? ["--render"] : [])];
    try {
      const r = await studioTask(j.id, "variant", (ctl) => runTool(j.id, ctl, "export_versions.py", args));
      res.json({ ok: true, variant: r.variant, state: exportState(jobDir(j.id)) });
    } catch (e) { res.status(400).json({ error: String(e.message).slice(-600) }); }
  });
  app.post("/api/jobs/:id/handoff", async (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (isBusy(j)) return res.status(409).json({ error: BUSY });
    const dir = jobDir(j.id);
    if (!planOf(dir)) return res.status(409).json({ error: "No timeline yet." });
    try {
      const r = await studioTask(j.id, "handoff", (ctl) => runTool(j.id, ctl, "export_otio.py", ["--job", dir]));
      const rel = (v) => (typeof v === "string" && v.startsWith(dir) ? relJob(dir, v) : v);
      const files = Array.isArray(r.files) ? r.files.map(rel) : r.files && typeof r.files === "object" ? Object.fromEntries(Object.entries(r.files).map(([k, v]) => [k, rel(v)])) : r.files;
      res.json({ ok: true, handoff: rel(r.handoff) || "output/handoff", files, readback: r.readback, not_transferred: r.not_transferred || [], missing_media: r.missing_media || [], xml_error: r.xml_error || null });
    } catch (e) { res.status(500).json({ error: String(e.message).slice(-600) }); }
  });
}

export { readJob };
