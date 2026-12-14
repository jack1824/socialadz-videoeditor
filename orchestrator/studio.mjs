// Timeline studio API: read/write the edit plan, library media, thumbnails, waveforms, beats,
// local renders (no tokens), template re-renders (no tokens) and "ask Claude" edits.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import multer from "multer";
import { PY_ABS, TOOLS, ROOT } from "./config.mjs";
import { jobDir, readJob, emit, updateJob, readTemplate, checkTemplateRequest } from "./jobs.mjs";
import { studioRender, studioAsk, templateRender } from "./pipeline.mjs";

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
    const key = crypto.createHash("md5").update(`${src}:${fs.statSync(src).mtimeMs}:${t.toFixed(2)}`).digest("hex").slice(0, 16);
    const out = path.join(dir, "work", "thumbs", `${key}.jpg`);
    if (fs.existsSync(out)) return res.sendFile(out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const args = IMAGE.test(src) ? ["-i", src] : ["-ss", t.toFixed(3), "-i", src];
    const c = spawn("ffmpeg", ["-y", "-v", "error", ...args, "-frames:v", "1", "-vf", "scale=-2:120", "-q:v", "5", out]);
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

  app.post("/api/jobs/:id/render", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (["running", "queued"].includes(j.status)) return res.status(409).json({ error: "This edit is busy - wait for the current step to finish." });
    const kind = ["preview", "stills", "finish", "all"].includes(req.body?.kind) ? req.body.kind : "preview";
    if (!fs.existsSync(path.join(jobDir(j.id), "plan", "edit_plan.json"))) return res.status(409).json({ error: "No timeline yet." });
    studioRender(j.id, kind, req.body?.times);
    res.json({ ok: true });
  });

  // Template jobs: new text/colour/size, rendered locally with --keep-edits so timeline edits survive.
  app.post("/api/jobs/:id/template-render", (req, res) => {
    const j = job(req, res);
    if (!j) return;
    if (j.type !== "template") return res.status(409).json({ error: "This is not a template job." });
    if (["running", "queued"].includes(j.status)) return res.status(409).json({ error: "This edit is busy - wait for the current step to finish." });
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
    if (["running", "queued"].includes(j.status)) return res.status(409).json({ error: "This edit is busy - wait for the current step to finish." });
    studioAsk(j.id, msg);
    emit(j.id, { type: "info", text: `You: ${msg}` });
    res.json({ ok: true });
  });
}

export { readJob };
