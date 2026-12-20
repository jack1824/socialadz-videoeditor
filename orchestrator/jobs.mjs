// Job store: one folder per job, state in job.json, live events over an EventEmitter.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { JOBS_DIR, TEMPLATES_DIR } from "./config.mjs";

const bus = new EventEmitter();
bus.setMaxListeners(100);

export const SUBDIRS = ["input", "reference", "analysis", "plan", "work", "output", "qc", "logs"];

export function newJobId() {
  const d = new Date();
  const stamp = d.toISOString().slice(0, 10).replace(/-/g, "") + "-" + d.toTimeString().slice(0, 8).replace(/:/g, "");
  return `${stamp}-${crypto.randomBytes(2).toString("hex")}`;
}

export function jobDir(id) {
  if (!/^[\w-]+$/.test(id)) throw new Error("bad job id");
  return path.join(JOBS_DIR, id);
}

export function createJobFolders(id) {
  const dir = jobDir(id);
  for (const s of SUBDIRS) fs.mkdirSync(path.join(dir, s), { recursive: true });
  return dir;
}

export function readJob(id) {
  const p = path.join(jobDir(id), "job.json");
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function writeJob(job) {
  job.updatedAt = new Date().toISOString();
  const p = path.join(jobDir(job.id), "job.json");
  fs.writeFileSync(p + ".tmp", JSON.stringify(job, null, 2));
  fs.renameSync(p + ".tmp", p);
  emit(job.id, { type: "job", job: publicJob(job) });
  return job;
}

export function updateJob(id, fn) {
  const job = readJob(id);
  fn(job);
  return writeJob(job);
}

export function listJobs() {
  if (!fs.existsSync(JOBS_DIR)) return [];
  return fs
    .readdirSync(JOBS_DIR)
    .map((id) => {
      try { return readJob(id); } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .map(publicJob);
}

const ARTIFACTS = [
  ["reference_sheet", "analysis/ref_contact_sheet.jpg"],
  ["hook_sheet", "analysis/ref_hook_sheet.jpg"],
  ["style_profile_md", "analysis/style_profile.md"],
  ["style_profile", "analysis/style_profile.json"],
  ["grade_preview", "analysis/grade_preview.jpg"],
  ["preflight", "analysis/preflight.json"], // footage check (tools/preflight.py), before any Claude stage
  ["creative_brief", "plan/creative_brief.json"], // T11: the brief (gate 1) and what to film
  ["shot_list", "plan/shot_list.md"],
  ["plan_summary", "plan/plan_summary.md"],
  ["edit_plan", "plan/edit_plan.json"],
  ["photo_plan", "plan/photo_plan.json"],
  ["photo_preview", "work/preview/before_after.jpg"],
  ["stills", "work/stills/stills_sheet.jpg"],
  ["animatic", "work/animatic.mp4"], // low-res rough cut with shot labels (orchestrator, after planning)
  ["draft_vo", "work/vo_draft.wav"], // DRAFT voice-over (tools/draft_vo.py after gate 1; for timing only)
  ["qc_review", "qc/review.json"],
  ["qc_sheet", "qc/output_contact_sheet.jpg"],
  ["before_after", "output/before_after.jpg"],
];

export function publicJob(job) {
  const dir = jobDir(job.id);
  const artifacts = {};
  for (const [k, rel] of ARTIFACTS) {
    const p = path.join(dir, rel);
    if (fs.existsSync(p)) artifacts[k] = { path: rel, mtime: fs.statSync(p).mtimeMs };
  }
  const outDir = path.join(dir, "output");
  const outputs = fs.existsSync(outDir)
    ? fs.readdirSync(outDir).filter((f) => !f.startsWith(".") && f !== "before_after.jpg").map((f) => `output/${f}`)
    : [];
  const footage = path.join(dir, "analysis/footage");
  const sheets = fs.existsSync(footage) ? fs.readdirSync(footage).filter((f) => f.endsWith("_sheet.jpg")).map((f) => `analysis/footage/${f}`) : [];
  return { ...job, artifacts, outputs, footage_sheets: sheets };
}

// ---------- events ----------
export function emit(id, ev) {
  ev.t = Date.now();
  bus.emit(id, ev);
  if (ev.type !== "job") {
    try {
      fs.appendFileSync(path.join(jobDir(id), "logs", "events.jsonl"), JSON.stringify(ev) + "\n");
    } catch {}
  }
}
export function subscribe(id, fn) {
  bus.on(id, fn);
  return () => bus.off(id, fn);
}
// Progress lines replace each other in the logs (one line per step), so the replay keeps only the newest one
// per step between these events. A chatty renderer can then not push stage, error or approval lines out of it.
const PROGRESS_RESET = new Set(["stage", "tool", "studio_done", "approval", "done", "error", "cancelled"]);
export function recentEvents(id, n = 400) {
  const p = path.join(jobDir(id), "logs", "events.jsonl");
  if (!fs.existsSync(p)) return [];
  const lines = fs.readFileSync(p, "utf8").trim().split("\n").slice(-n * 20);
  const evs = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const keep = evs.map(() => true);
  let lastOfStep = new Map();
  evs.forEach((ev, i) => {
    if (PROGRESS_RESET.has(ev.type)) lastOfStep = new Map();
    else if (ev.type === "progress") {
      const k = String(ev.step ?? "");
      if (lastOfStep.has(k)) keep[lastOfStep.get(k)] = false;
      lastOfStep.set(k, i);
    }
  });
  return evs.filter((_, i) => keep[i]).slice(-n);
}

// ---------- templates (templates/<id>/template.json) ----------
export const TEMPLATE_ASPECTS = ["9:16", "16:9", "1:1"];
const TEMPLATE_ID = /^[a-z0-9][\w-]*$/i;

export function templateDir(id) {
  return TEMPLATE_ID.test(String(id || "")) ? path.join(TEMPLATES_DIR, String(id)) : null;
}

const readJsonObject = (p) => {
  try {
    const v = JSON.parse(fs.readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

// URL of a file inside the template folder, or null when the file is missing.
function templateFileUrl(id, rel) {
  if (typeof rel !== "string" || !rel) return null;
  const base = templateDir(id);
  const p = path.resolve(base, rel);
  if (!p.startsWith(base + path.sep) || !fs.existsSync(p)) return null;
  const clean = path.relative(base, p).split(path.sep).map(encodeURIComponent).join("/");
  return `/api/templates/${encodeURIComponent(id)}/file/${clean}`;
}

// One template as the UI sees it; null if unknown or template.json is unreadable.
export function readTemplate(id) {
  if (typeof id !== "string") return null;
  const dir = templateDir(id);
  if (!dir) return null;
  const t = readJsonObject(path.join(dir, "template.json"));
  if (!t) return null;
  const aspects = Array.isArray(t.aspects) ? t.aspects.filter((a) => TEMPLATE_ASPECTS.includes(a)) : [];
  const fields = Array.isArray(t.fields) ? t.fields.filter((f) => f && typeof f === "object" && typeof f.key === "string" && f.key) : [];
  return {
    id,
    name: typeof t.name === "string" && t.name ? t.name : id,
    description: typeof t.description === "string" ? t.description : "",
    duration: Number(t.duration) || 0,
    fps: Number(t.fps) || 0,
    aspects: aspects.length ? aspects : TEMPLATE_ASPECTS.slice(),
    default_aspect: aspects.includes(t.default_aspect) ? t.default_aspect : (aspects[0] || TEMPLATE_ASPECTS[0]),
    tags: Array.isArray(t.tags) ? t.tags.filter((x) => typeof x === "string") : [],
    brand: t.brand === true, // empty fields are filled from the brand kit (brand/brand.json) at render time
    fields,
    preview_url: templateFileUrl(id, t.preview),
    poster_url: templateFileUrl(id, t.poster),
    strip_url: templateFileUrl(id, t.strip),
  };
}

export function listTemplates() {
  let names = [];
  try { names = fs.readdirSync(TEMPLATES_DIR); } catch { return []; }
  return names
    .filter((n) => !n.startsWith("."))
    .map((n) => { try { return readTemplate(n); } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function templateDefaults(id) {
  const dir = templateDir(id);
  return (dir && readJsonObject(path.join(dir, "props.default.json"))) || {};
}

// Accepts an object or a JSON string; null/"" means {}. Returns { value } or { error }.
export function parseObject(v, what = "value") {
  if (v == null || v === "") return { value: {} };
  let o = v;
  if (typeof v === "string") {
    try { o = JSON.parse(v); } catch { return { error: `${what} is not valid JSON.` }; }
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return { error: `${what} must be a JSON object.` };
  return { value: o };
}

const COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const isTextField = (f) => !f.type || ["text", "textarea", "string"].includes(f.type);

// `aspect` is a reserved prop: the renderer reads the frame size from props.aspect, and the app fills it from
// job.options.aspect (the one source of truth). It is never a free-form field.
const RESERVED_PROPS = ["aspect"];
const typeName = (v) => (typeof v === "string" ? "text" : typeof v === "number" ? "a number" : "true or false");

// Merge props over the template defaults (then over `base`, e.g. the job's saved props) and check them
// against the template.json fields. Only keys the template knows (its fields and props.default.json) are kept.
// Returns { props, requestedAspect } (props without `aspect`) or { error } with a message for the user.
export function checkTemplateProps(tpl, base, patch) {
  const parsed = parseObject(patch, "props");
  if (parsed.error) return parsed;
  const defaults = templateDefaults(tpl.id);
  const known = new Set([...tpl.fields.map((f) => f.key), ...Object.keys(defaults)]);
  RESERVED_PROPS.forEach((k) => known.delete(k));
  const unknown = Object.keys(parsed.value).filter((k) => !known.has(k) && !RESERVED_PROPS.includes(k));
  if (unknown.length) {
    const list = unknown.slice(0, 5).map((k) => `"${k.slice(0, 40)}"`).join(", ");
    return { error: `This template has no ${unknown.length > 1 ? "fields" : "field"} ${list}. Its fields are: ${[...known].join(", ")}.` };
  }
  const pick = (o) => Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {}).filter(([k]) => known.has(k)));
  const props = { ...pick(defaults), ...pick(base), ...pick(parsed.value) };
  const fieldKeys = new Set(tpl.fields.map((f) => f.key));
  // hidden props (in props.default.json, not editable fields) keep the default's type
  for (const [k, dv] of Object.entries(defaults)) {
    if (fieldKeys.has(k) || !known.has(k) || !["string", "number", "boolean"].includes(typeof dv)) continue;
    if (typeof props[k] !== typeof dv) return { error: `${k} must be ${typeName(dv)}.` };
  }
  for (const f of tpl.fields) {
    const label = f.label || f.key;
    let v = props[f.key];
    if (f.type === "color") {
      if (v == null || v === "") v = f.default;
      if (v == null || v === "") continue;
      if (typeof v !== "string" || !COLOR.test(v.trim())) return { error: `${label} must be a colour like #E8B85A.` };
      v = v.trim().toUpperCase();
      if (v.length === 4) v = "#" + [...v.slice(1)].map((c) => c + c).join("");
      props[f.key] = v;
    } else if (isTextField(f)) {
      if (v == null) v = "";
      if (typeof v === "number") v = String(v);
      if (typeof v !== "string") return { error: `${label} must be text.` };
      v = v.replace(/\r\n?/g, "\n").trim();
      if (f.required && !v) return { error: `${label} is required.` };
      const n = [...v].length;
      const max = Number(f.max) || 0;
      if (max && n > max) return { error: `${label} is too long: ${n} characters, the limit is ${max}.` };
      props[f.key] = v;
    }
  }
  return { props, requestedAspect: parsed.value.aspect };
}

// Requested aspect if the template has it; otherwise `fallback` or the template default.
// An explicit request the template cannot do is an error.
export function templateAspect(tpl, requested, fallback) {
  if (requested != null && requested !== "") {
    const a = String(requested);
    return tpl.aspects.includes(a) ? { aspect: a } : { error: `This template comes in ${tpl.aspects.join(", ")} - pick one of those.` };
  }
  return { aspect: tpl.aspects.includes(fallback) ? fallback : tpl.default_aspect };
}

// Props + aspect of a template request (new job or studio re-render), checked together so they can never differ.
// The aspect comes from `aspect` (options.aspect / the request's aspect), else props.aspect, else `fallback`.
// Returns { props, aspect } with props.aspect = aspect, or { error }.
export function checkTemplateRequest(tpl, { base, props, aspect, fallback } = {}) {
  const checked = checkTemplateProps(tpl, base, props);
  if (checked.error) return checked;
  const requested = aspect != null && aspect !== "" ? aspect : checked.requestedAspect;
  const a = templateAspect(tpl, requested, fallback);
  if (a.error) return a;
  return { props: { ...checked.props, aspect: a.aspect }, aspect: a.aspect };
}
