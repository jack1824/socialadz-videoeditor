// Brand kit (T10 integration): brand/brand.json through tools/brand.py, the one loader every tool, template and
// prompt uses (brand-kit skill). With no brand file (or SF_BRAND=none, or job option brand: false) the note is empty
// and prompts are exactly as before.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, PY_ABS } from "./config.mjs";

export const BRAND_FILE = path.join(ROOT, "brand", "brand.json");

/** Runs tools/brand.py; {status, json}. */
export function brandTool(args, { timeoutMs = 20000 } = {}) {
  const r = spawnSync(PY_ABS, [path.join(ROOT, "tools", "brand.py"), ...args], { cwd: ROOT, encoding: "utf8", timeout: timeoutMs });
  try {
    return { status: r.status ?? 1, json: JSON.parse(r.stdout) };
  } catch {
    return { status: 500, json: { ok: false, error: (r.stderr || r.error?.message || "brand.py gave no result").slice(-400) } };
  }
}

/** The job's platform profile id as tools/brand.py and tools/platforms.py name it (reels, reels_ad, ...). */
export const profileId = (o = {}) => (o.platform ? `${o.platform}${o.ad ? "_ad" : ""}` : null);

/** The <= 10-line brand note for stage prompts ("" without a brand, when the job opts out, or on any error). */
export function brandSummary(options = {}) {
  if (options?.brand === false) return "";
  const p = profileId(options);
  const r = brandTool(["--summary", ...(p ? ["--platform", p] : [])]);
  return r.json?.ok && typeof r.json.summary === "string" ? r.json.summary.trim() : "";
}

/** Validate a brand object the UI wants to save (tools/brand.py --check on a temp file); saves it when valid. */
export function saveBrand(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { status: 400, json: { ok: false, error: "brand must be an object" } };
  // A kit saved from the Brand page is the user's own: it is no longer the shipped placeholder (unless they say so).
  if (b.placeholder !== true) b = { ...b, placeholder: false };
  fs.mkdirSync(path.dirname(BRAND_FILE), { recursive: true });
  const tmp = `${BRAND_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(b, null, 2) + "\n");
  const r = brandTool(["--check", "--file", tmp]);
  if (r.status !== 0 || r.json?.ok === false) {
    fs.rmSync(tmp, { force: true });
    return { status: 400, json: r.json };
  }
  fs.renameSync(tmp, BRAND_FILE);
  return { status: 200, json: { ok: true, warnings: r.json?.warnings || [] } };
}
