// Brand kit (T10 integration): brand/brand.json, read by the prompts and served/edited by GET/PUT /api/brand.
// The kit's assets (logo, fonts, licence files) live in brand/ next to it. With no brand.json everything behaves as
// before: no summary, nothing enforced. The file's full schema and the tools that read it belong to the brand-kit
// skill (evals-brand lane); this module only checks the fields the orchestrator and agents rely on and keeps the rest.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";

export const BRAND_DIR = process.env.SF_BRAND_DIR ? path.resolve(process.env.SF_BRAND_DIR) : path.join(ROOT, "brand");
export const brandFile = (dir = BRAND_DIR) => path.join(dir, "brand.json");
const MAX_BYTES = 64 * 1024;
const HEX = /^#[0-9a-f]{6}$/i;

export function readBrand(dir = BRAND_DIR) {
  try {
    const b = JSON.parse(fs.readFileSync(brandFile(dir), "utf8"));
    return b && typeof b === "object" && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}

const str = (v, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const list = (v, n = 10, len = 160) => (Array.isArray(v) ? v.map((x) => str(x, len)).filter(Boolean).slice(0, n) : []);
const colours = (b) => b.colours || b.colors || {};

/** Problems with a brand kit the user wants to save ([] = fine). Unknown keys are kept as they are. */
export function checkBrand(b, dir = BRAND_DIR) {
  const errs = [];
  if (!b || typeof b !== "object" || Array.isArray(b)) return ["the brand kit must be a JSON object"];
  if (Buffer.byteLength(JSON.stringify(b)) > MAX_BYTES) errs.push("the brand kit is larger than 64 KB");
  if (b.name != null && typeof b.name !== "string") errs.push("name must be text");
  for (const [k, v] of Object.entries(colours(b))) if (v != null && v !== "" && !HEX.test(String(v))) errs.push(`colour ${k} must look like #1a2b3c`);
  const inside = (p, what) => {
    if (p == null || p === "") return;
    const abs = path.resolve(dir, String(p));
    if (!(abs === dir || abs.startsWith(dir + path.sep))) errs.push(`${what} must be a file inside brand/ (got ${p})`);
  };
  inside(b.logo?.file, "logo.file");
  for (const [k, f] of Object.entries(b.fonts || {})) {
    if (f && typeof f === "object") {
      inside(f.file, `fonts.${k}.file`);
      inside(f.licence_file ?? f.license_file, `fonts.${k}.licence_file`);
    }
  }
  for (const k of ["do", "dont"]) if (b.tone?.[k] != null && !Array.isArray(b.tone[k])) errs.push(`tone.${k} must be a list`);
  if (b.cta?.lines != null && !Array.isArray(b.cta.lines)) errs.push("cta.lines must be a list");
  for (const k of ["intro_max_seconds", "target_lufs"]) if (b[k] != null && !Number.isFinite(Number(b[k]))) errs.push(`${k} must be a number`);
  if (b.logo?.opacity != null && !(Number(b.logo.opacity) >= 0 && Number(b.logo.opacity) <= 1)) errs.push("logo.opacity must be 0-1");
  return errs;
}

export function writeBrand(b, dir = BRAND_DIR) {
  fs.mkdirSync(dir, { recursive: true });
  const p = brandFile(dir);
  fs.writeFileSync(p + ".tmp", JSON.stringify(b, null, 2) + "\n");
  fs.renameSync(p + ".tmp", p);
}

/** At most 10 lines for stage prompts, or "" with no brand kit. */
export function brandSummary(b = readBrand()) {
  if (!b) return "";
  const c = colours(b);
  const fonts = Object.entries(b.fonts || {}).map(([k, f]) => `${k} ${str(f?.family || f?.name || (f?.file ? path.basename(String(f.file)) : ""), 60)}`).filter((x) => x.split(" ")[1]);
  const lines = [
    `BRAND KIT (brand/brand.json; brand-kit skill) - its rules win over style-profile habits:`,
    str(b.name) ? `- Brand: ${str(b.name)}${str(b.tagline) ? ` - ${str(b.tagline)}` : ""}` : "",
    list(b.tone?.do).length ? `- Tone, do: ${list(b.tone.do).join("; ")}` : "",
    list(b.tone?.dont).length ? `- Tone, don't: ${list(b.tone.dont).join("; ")}` : "",
    list(b.cta?.lines).length || str(b.cta?.default) ? `- CTA lines: ${[str(b.cta?.default), ...list(b.cta?.lines)].filter((x, i, a) => x && a.indexOf(x) === i).join(" | ")}` : "",
    Object.keys(c).length ? `- Colours: ${Object.entries(c).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(", ")}` : "",
    fonts.length ? `- Fonts: ${fonts.join(", ")} (files and licences in brand/)` : "",
    b.logo?.file ? `- Logo: brand/${str(b.logo.file, 120)}${str(b.logo.placement) ? `, ${str(b.logo.placement)}` : ""}${b.logo.opacity != null ? `, opacity ${b.logo.opacity}` : ""} (inside the platform safe zone)` : "",
    b.intro_max_seconds != null || b.end_card ? `- Intro at most ${b.intro_max_seconds ?? "?"} s${b.end_card?.template ? `; end card: ${str(b.end_card.template, 60)}${b.end_card.seconds ? ` ${b.end_card.seconds} s` : ""}` : ""}` : "",
    b.target_lufs != null ? `- Loudness target ${b.target_lufs} LUFS` : "",
  ].filter(Boolean);
  return lines.length > 1 ? lines.slice(0, 10).join("\n") + "\n" : "";
}
