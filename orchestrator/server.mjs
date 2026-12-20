// StyleForge local server: serves the UI, stores uploads into job folders and drives the pipeline.
import express from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { HOST, PORT, UI_DIR, STYLES_DIR, ROOT, PY } from "./config.mjs";
import { newJobId, createJobFolders, jobDir, readJob, writeJob, listJobs, publicJob, subscribe, recentEvents } from "./jobs.mjs";
import { listTemplates, readTemplate, templateDir, templateDefaults, checkTemplateRequest, parseObject } from "./jobs.mjs";
import { startJob, approve, revise, cancel, resume, markInterrupted, isStarterJob } from "./pipeline.mjs";
import { runDoctor } from "./doctor.mjs";
import { mountStudio } from "./studio.mjs";
import { readNotes, addNote, setNoteStatus } from "./notes.mjs";
import { brandTool, saveBrand, BRAND_FILE } from "./brand.mjs";
import { draftVoiceStatus } from "./voice.mjs";

// Platform profiles (data/platforms.json, platform-profiles skill): the New edit choice is one of the organic ids;
// `ad: true` picks its *_ad twin. Unknown ids fall back to the file's default (render-qc follow-up 5).
function platformCatalogue() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "platforms.json"), "utf8")); } catch { return { default: "reels", profiles: {} }; }
}
function cleanPlatformOptions(options) {
  const cat = platformCatalogue();
  const base = Object.keys(cat.profiles || {}).filter((k) => !k.endsWith("_ad"));
  if (!base.includes(options.platform)) options.platform = base.includes(cat.default) ? cat.default : base[0] || "reels";
  options.ad = [true, "true"].includes(options.ad);
  if (!options.ad) delete options.ad;
  return options;
}

const app = express();
app.use(express.json({ limit: "5mb" }));

// Only accept requests addressed to this machine (blocks DNS-rebinding from web pages).
app.use((req, res, next) => {
  const host = (req.headers.host || "").split(":")[0];
  if (!["127.0.0.1", "localhost"].includes(host)) return res.status(403).send("local only");
  next();
});

const safeName = (n) => {
  const ext = path.extname(n).toLowerCase().replace(/[^.\w]/g, "");
  const base = path.basename(n, path.extname(n)).replace(/[^\w.-]+/g, "_").slice(0, 60) || "file";
  return base + ext;
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const sub = file.fieldname === "reference" ? "reference" : "input";
      cb(null, path.join(jobDir(req.jobId), sub));
    },
    filename: (req, file, cb) => {
      const dir = path.join(jobDir(req.jobId), file.fieldname === "reference" ? "reference" : "input");
      let name = safeName(file.originalname);
      let i = 1;
      while (fs.existsSync(path.join(dir, name))) name = name.replace(/(\.\w+)?$/, `_${i++}$1`);
      if (file.fieldname === "music") req.musicFile = `input/${name}`;
      cb(null, name);
    },
  }),
  limits: { fileSize: 8 * 1024 ** 3, files: 200 },
});

// ---------- API ----------
app.get("/api/jobs", (req, res) => res.json(listJobs()));

app.post(
  "/api/jobs",
  (req, res, next) => {
    req.jobId = newJobId();
    createJobFolders(req.jobId);
    next();
  },
  upload.fields([{ name: "media", maxCount: 150 }, { name: "music", maxCount: 1 }, { name: "reference", maxCount: 40 }]),
  (req, res) => {
    const b = req.body || {};
    const parsedOptions = parseObject(b.options, "options"); // multipart sends a JSON string, JSON bodies an object
    const options = parsedOptions.value || {}; // video/photo jobs stay lenient: bad options mean defaults
    if (req.musicFile) options.music = req.musicFile;
    cleanPlatformOptions(options);
    if (options.brief !== undefined) options.brief = ![false, "false"].includes(options.brief); // T11 switch
    if (b.type === "template") return createTemplateJob(req, res, b, options, parsedOptions.error);
    // "Open studio now": a video job with options.studio_only = true builds a starter timeline without Claude and
    // needs no reference (prepare never asks for one). Photo jobs ignore the flag, so their flow is unchanged.
    if (b.type !== "photo" && [true, "true"].includes(options.studio_only)) options.studio_only = true;
    else delete options.studio_only;
    const media = req.files?.media || [];
    if (!media.length) {
      fs.rmSync(jobDir(req.jobId), { recursive: true, force: true });
      return res.status(400).json({ error: "Add at least one video or photo of your own." });
    }
    const job = writeJob({
      id: req.jobId,
      type: b.type === "photo" ? "photo" : "video",
      title: (b.title || "").slice(0, 80) || media[0].originalname,
      brief: (b.brief || "").slice(0, 4000),
      referenceUrl: (b.referenceUrl || "").trim() || null,
      options,
      status: "created",
      createdAt: new Date().toISOString(),
      history: [],
      feedback: [],
      cost_usd: 0,
    });
    startJob(job.id);
    res.json(publicJob(job));
  }
);

// Template job: no media needed (uploads are optional), no reference, no Claude.
function createTemplateJob(req, res, b, options, optionsError) {
  const fail = (msg) => {
    fs.rmSync(jobDir(req.jobId), { recursive: true, force: true });
    res.status(400).json({ error: msg });
  };
  if (optionsError) return fail(optionsError);
  if (Array.isArray(b.template)) return fail("Send one template id in template, not a list.");
  if (typeof b.template !== "string" || !b.template.trim()) return fail("Pick a template: send its id in template.");
  const tpl = readTemplate(b.template.trim());
  if (!tpl) return fail(`Unknown template "${b.template.slice(0, 60)}".`);
  // one aspect for the job: options.aspect, else props.aspect, else the template default (props.aspect = options.aspect)
  const checked = checkTemplateRequest(tpl, { props: b.props, aspect: options.aspect });
  if (checked.error) return fail(checked.error);
  const aspect = { aspect: checked.aspect };
  const job = writeJob({
    id: req.jobId,
    type: "template",
    template: tpl.id,
    title: String(b.title || "").trim().slice(0, 80) || String(checked.props.title || "").slice(0, 80) || tpl.name,
    brief: String(b.brief || "").slice(0, 4000),
    referenceUrl: null,
    props: checked.props,
    options: { ...options, no_reference: true, aspect: aspect.aspect },
    status: "created",
    createdAt: new Date().toISOString(),
    history: [],
    feedback: [],
    cost_usd: 0,
  });
  startJob(job.id);
  res.json(publicJob(job));
}

const getJobOr404 = (req, res) => {
  try {
    const j = readJob(req.params.id);
    if (!j) res.status(404).json({ error: "no such job" });
    return j;
  } catch {
    res.status(400).json({ error: "bad id" });
    return null;
  }
};

app.get("/api/jobs/:id", (req, res) => {
  const j = getJobOr404(req, res);
  if (j) res.json(publicJob(j));
});

app.post("/api/jobs/:id/approve", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  if (j.status !== "awaiting_approval") return res.status(409).json({ error: `job is ${j.status}` });
  // at gate 1 the body carries the user's brief choices: {brief: {chosen_hook, hooks: {h1..h3}, cta_line, recommended_seconds}, skip_brief}
  const b = req.body && typeof req.body === "object" ? req.body : {};
  // draft_vo: {voice} = "Make a draft voice-over" was ticked (T26; runs locally after the brief is approved)
  const draftVo = b.draft_vo && typeof b.draft_vo === "object" && !Array.isArray(b.draft_vo) ? { voice: String(b.draft_vo.voice || "").slice(0, 40) } : undefined;
  approve(j.id, { brief: b.brief && typeof b.brief === "object" ? b.brief : undefined, skip_brief: b.skip_brief === true, draft_vo: draftVo });
  res.json({ ok: true });
});

app.post("/api/jobs/:id/revise", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  const text = String(req.body?.feedback || "").trim();
  if (!text) return res.status(400).json({ error: "feedback is empty" });
  if (j.type === "template") return res.status(409).json({ error: "Template jobs are edited in the studio." });
  if (isStarterJob(j)) return res.status(409).json({ error: "Starter timelines are edited in the studio." });
  if (!["awaiting_approval", "done", "failed", "interrupted"].includes(j.status)) return res.status(409).json({ error: `job is ${j.status}` });
  revise(j.id, text.slice(0, 4000));
  res.json({ ok: true });
});

// ---------- time-coded notes (T13): qc/notes.json ----------
app.get("/api/jobs/:id/notes", (req, res) => {
  const j = getJobOr404(req, res);
  if (j) res.json({ notes: readNotes(jobDir(j.id)) });
});

app.post("/api/jobs/:id/notes", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  if (j.type === "photo") return res.status(409).json({ error: "Notes are for video edits." });
  const r = addNote(jobDir(j.id), req.body || {}, { source: "user" });
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true, note: r.note, notes: readNotes(jobDir(j.id)) });
});

app.post("/api/jobs/:id/notes/:nid", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  if (!/^n\d{1,6}$/.test(req.params.nid)) return res.status(400).json({ error: "bad note id" });
  const r = setNoteStatus(jobDir(j.id), req.params.nid, String(req.body?.status || ""));
  if (r.error) return res.status(r.error === "no such note" ? 404 : 400).json({ error: r.error });
  res.json({ ok: true, note: r.note, notes: readNotes(jobDir(j.id)) });
});

app.post("/api/jobs/:id/cancel", (req, res) => {
  const j = getJobOr404(req, res);
  if (j) res.json({ ok: cancel(j.id) });
});

app.post("/api/jobs/:id/resume", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  if (!["failed", "interrupted", "cancelled"].includes(j.status)) return res.status(409).json({ error: `job is ${j.status}` });
  resume(j.id);
  res.json({ ok: true });
});

app.post("/api/jobs/:id/save-style", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  const name = String(req.body?.name || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "");
  if (!name) return res.status(400).json({ error: "name required" });
  const src = path.join(jobDir(j.id), "analysis");
  const dst = path.join(STYLES_DIR, name);
  fs.mkdirSync(dst, { recursive: true });
  const files = ["style_profile.json", "style_profile.md", "metrics.json", "grade.cube", "ref_contact_sheet.jpg", "ref_hook_sheet.jpg"];
  const copied = files.filter((f) => fs.existsSync(path.join(src, f)));
  copied.forEach((f) => fs.copyFileSync(path.join(src, f), path.join(dst, f)));
  if (!copied.includes("style_profile.json")) return res.status(400).json({ error: "this job has no style profile yet" });
  res.json({ ok: true, name, files: copied });
});

app.get("/api/styles", (req, res) => {
  const out = fs.existsSync(STYLES_DIR)
    ? fs.readdirSync(STYLES_DIR).filter((d) => fs.existsSync(path.join(STYLES_DIR, d, "style_profile.json"))).map((d) => {
        let summary = "";
        try { summary = JSON.parse(fs.readFileSync(path.join(STYLES_DIR, d, "style_profile.json"), "utf8")).summary || ""; } catch {}
        return { name: d, summary: summary.slice(0, 200), sheet: fs.existsSync(path.join(STYLES_DIR, d, "ref_contact_sheet.jpg")) };
      })
    : [];
  res.json(out);
});

app.get("/api/styles/:name/sheet", (req, res) => {
  const name = req.params.name.replace(/[^a-z0-9-]/g, "");
  const p = path.join(STYLES_DIR, name, "ref_contact_sheet.jpg");
  if (!fs.existsSync(p)) return res.sendStatus(404);
  res.sendFile(p);
});

// ---------- templates ----------
app.get("/api/templates", (req, res) => res.json(listTemplates()));

app.get("/api/templates/:id", (req, res) => {
  const t = readTemplate(req.params.id);
  if (!t) return res.status(404).json({ error: "no such template" });
  // brand-aware templates ("brand": true): what each empty field becomes from the brand kit, for the form's placeholders
  let brandProps = null;
  if (t.brand === true) {
    const r = brandTool(["--template-props", t.id]);
    if (r.status === 0 && r.json?.props) brandProps = Object.fromEntries(Object.entries(r.json.props).filter(([k]) => !k.startsWith("_")));
  }
  res.json({ ...t, defaults: templateDefaults(t.id), brand_props: brandProps });
});

// Any file inside one template folder (previews, posters, fonts for text measuring). Range works via sendFile.
app.get("/api/templates/:id/file/*", (req, res) => {
  const base = readTemplate(req.params.id) && templateDir(req.params.id);
  if (!base) return res.sendStatus(404);
  const p = path.resolve(base, String(req.params[0] || ""));
  if (!p.startsWith(base + path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.sendStatus(404);
  // symlinks must not lead out of the folder either
  const real = fs.realpathSync(p);
  const realBase = fs.realpathSync(base);
  if (!real.startsWith(realBase + path.sep)) return res.sendStatus(404);
  res.sendFile(path.relative(base, p), { root: base, headers: { "Cache-Control": "no-cache" } });
});

// Files inside a job folder only (supports Range for video scrubbing).
app.get("/api/jobs/:id/file", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  const base = jobDir(j.id);
  const p = path.resolve(base, String(req.query.path || ""));
  if (!p.startsWith(base + path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.sendStatus(404);
  if (req.query.download) res.attachment(path.basename(p));
  res.sendFile(p, { headers: { "Cache-Control": "no-store" } });
});

// Server-sent events: live log for one job.
app.get("/api/jobs/:id/events", (req, res) => {
  const j = getJobOr404(req, res);
  if (!j) return;
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  for (const ev of recentEvents(j.id)) send(ev);
  send({ type: "job", job: publicJob(readJob(j.id)) });
  const off = subscribe(j.id, send);
  const ping = setInterval(() => res.write(": ping\n\n"), 20000);
  req.on("close", () => { off(); clearInterval(ping); });
});

app.get("/api/doctor", async (req, res) => res.json(await runDoctor()));

// Draft voice-over (T26): is the local Kokoro voice set up, and which voices does it have. Never downloads: when the
// model is missing, `message` tells the user the one command to run in a terminal.
app.get("/api/draft-voice", async (req, res) => res.json(await draftVoiceStatus({ fresh: req.query.fresh === "1" })));

// Platform profiles for the New edit picker and the studio's safe-zone guide (data/platforms.json as it is).
app.get("/api/platforms", (req, res) => res.json(platformCatalogue()));

// Brand kit (T10): brand/brand.json through tools/brand.py (the brand-kit skill documents every field).
// GET -> the resolved brand ({brand: null} without one); PUT {brand} -> brand.py --check on a temp copy, saved only when
// valid (400 with its errors otherwise); POST /api/brand/logo|font -> uploads into brand/logo or brand/fonts/uploads
// (git-ignored); the page then sets logo.file / fonts.<role>.file + licence and PUTs the brand.
// `raw` is brand/brand.json as written (the Brand page edits it; `brand` is the resolved kit with absolute paths and
// *_hex values), also when the file has problems (400 with brand.py's errors), so the page can show and fix them.
app.get("/api/brand", (req, res) => {
  const r = brandTool([]);
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(BRAND_FILE, "utf8")); } catch {}
  res.status(r.status === 0 ? 200 : 400).json({ ...r.json, raw });
});
// Files of the kit (logo, fonts) for the Brand page's preview: inside brand/ only.
app.get("/api/brand/file", (req, res) => {
  const base = path.join(ROOT, "brand");
  const p = path.resolve(ROOT, String(req.query.path || ""));
  if (!p.startsWith(base + path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.sendStatus(404);
  if (!fs.realpathSync(p).startsWith(fs.realpathSync(base) + path.sep)) return res.sendStatus(404);
  res.sendFile(p, { headers: { "Cache-Control": "no-cache" } });
});
app.put("/api/brand", (req, res) => {
  const r = saveBrand(req.body?.brand);
  res.status(r.status).json(r.json);
});
const brandUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const d = path.join(ROOT, "brand", req.params.kind === "logo" ? "logo" : path.join("fonts", "uploads"));
      fs.mkdirSync(d, { recursive: true });
      cb(null, d);
    },
    filename: (req, file, cb) => cb(null, safeName(file.originalname)),
  }),
  limits: { fileSize: 20 * 1024 ** 2, files: 4 },
});
app.post("/api/brand/:kind(logo|font)", brandUpload.array("files", 4), (req, res) => {
  const allowed = req.params.kind === "logo" ? /\.(png|svg|webp)$/i : /\.(ttf|otf|txt|md)$/i;
  const files = (req.files || []).map((f) => path.relative(ROOT, f.path).split(path.sep).join("/"));
  const bad = files.filter((f) => !allowed.test(f));
  bad.forEach((f) => fs.rmSync(path.join(ROOT, f), { force: true }));
  if (bad.length) return res.status(400).json({ error: `not allowed: ${bad.join(", ")}` });
  res.json({ ok: true, files });
});

mountStudio(app, getJobOr404);

// no-cache: the browser revalidates (ETag) so an updated UI is never run from a stale cached copy
app.use(express.static(UI_DIR, { setHeaders: (res) => res.setHeader("Cache-Control", "no-cache") }));

// Mark jobs that were running when the server last stopped.
listJobs().forEach(markInterrupted());

app.listen(PORT, HOST, () => {
  console.log(`\n  StyleForge running at http://${HOST}:${PORT}  (local only)`);
  console.log(`  repo: ${ROOT}`);
  console.log(`  python: ${PY}\n`);
});
