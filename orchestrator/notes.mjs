// Time-coded notes on an edit (T13): qc/notes.json in the job folder.
// A note = {id, t_in, t_out, region, category, severity, text, how, source, status, created_at, ...}.
//   source: "critic" (from qc/review.json fixes), "user" (job page / studio), "qc" (deterministic findings)
//   status: "open" (critic note waiting for the user), "accepted" (to apply in the next plan revision),
//           "dismissed" (the user said no), "resolved" (a plan revision addressed it)
// Critic notes start open; the user accepts or dismisses them. User notes start accepted. The next plan revision
// gets every accepted note and reports the ids it dealt with (stage_result.notes_addressed) -> resolved.
import fs from "node:fs";
import path from "node:path";

export const CATEGORIES = ["hook", "message", "pacing", "framing", "captions", "audio", "brand", "cta", "brief_match", "other"];
export const SEVERITIES = ["must", "should", "nice"];
export const STATUSES = ["open", "accepted", "dismissed", "resolved"];

const file = (dir) => path.join(dir, "qc", "notes.json");

export function readNotes(dir) {
  try {
    const d = JSON.parse(fs.readFileSync(file(dir), "utf8"));
    return Array.isArray(d?.notes) ? d.notes : [];
  } catch {
    return [];
  }
}

export function writeNotes(dir, notes) {
  fs.mkdirSync(path.join(dir, "qc"), { recursive: true });
  const p = file(dir);
  fs.writeFileSync(p + ".tmp", JSON.stringify({ version: 1, notes }, null, 2));
  fs.renameSync(p + ".tmp", p);
  return notes;
}

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.round(Number(v) * 1000) / 1000));
const nextId = (notes) => `n${notes.reduce((m, n) => Math.max(m, Number(String(n.id).replace(/\D/g, "")) || 0), 0) + 1}`;

/** A note from user input, or an error string. */
export function cleanNote(input = {}) {
  const text = String(input.text ?? "").trim().slice(0, 1000);
  if (!text) return { error: "the note has no text" };
  const t_in = num(input.t_in);
  let t_out = num(input.t_out);
  if (t_in != null && t_out != null && t_out < t_in) t_out = t_in;
  let region = null;
  const r = input.region;
  if (r && typeof r === "object") {
    const f = (v) => Math.min(1, Math.max(0, Number(v) || 0));
    region = { x: f(r.x), y: f(r.y), w: f(r.w), h: f(r.h) };
  }
  return {
    note: {
      t_in, t_out, region,
      category: CATEGORIES.includes(input.category) ? input.category : "other",
      severity: SEVERITIES.includes(input.severity) ? input.severity : "should",
      text,
      ...(input.how ? { how: String(input.how).slice(0, 600) } : {}),
    },
  };
}

export function addNote(dir, input, { source = "user", status } = {}) {
  const c = cleanNote(input);
  if (c.error) return c;
  const notes = readNotes(dir);
  const note = { id: nextId(notes), ...c.note, source, status: status || (source === "user" ? "accepted" : "open"), created_at: new Date().toISOString() };
  writeNotes(dir, [...notes, note]);
  return { note };
}

export function setNoteStatus(dir, id, status) {
  if (!STATUSES.includes(status)) return { error: `status must be one of ${STATUSES.join(", ")}` };
  const notes = readNotes(dir);
  const n = notes.find((x) => x.id === id);
  if (!n) return { error: "no such note" };
  n.status = status;
  n.updated_at = new Date().toISOString();
  if (status === "resolved") n.resolved_at = n.updated_at;
  writeNotes(dir, notes);
  return { note: n };
}

/** Critic fixes -> open notes. Earlier critic notes the user never acted on are replaced (they describe an older render). */
export function notesFromReview(dir, review, { render } = {}) {
  const keep = readNotes(dir).filter((n) => !(n.source === "critic" && n.status === "open"));
  const out = [...keep];
  for (const f of review?.fixes || []) {
    const c = cleanNote({ t_in: f.t_in, t_out: f.t_out, category: f.dimension, severity: "should", text: `${f.what}${f.where ? ` (${f.where})` : ""}`, how: f.how });
    if (c.error) continue;
    out.push({ id: nextId(out), ...c.note, source: "critic", status: "open", created_at: new Date().toISOString(), ...(render ? { render } : {}) });
  }
  return writeNotes(dir, out);
}

/** Notes the next plan revision must apply. */
export const acceptedNotes = (dir) => readNotes(dir).filter((n) => n.status === "accepted");

/** Mark the notes a plan revision addressed; ids it did not know are ignored. */
export function resolveNotes(dir, ids = []) {
  const want = new Set(ids.map(String));
  if (!want.size) return [];
  const notes = readNotes(dir);
  const done = [];
  const at = new Date().toISOString();
  for (const n of notes) {
    if (want.has(n.id) && n.status !== "resolved" && n.status !== "dismissed") {
      Object.assign(n, { status: "resolved", resolved_at: at, updated_at: at });
      done.push(n.id);
    }
  }
  if (done.length) writeNotes(dir, notes);
  return done;
}

/** One line per note for a prompt. */
export function noteLine(n) {
  const t = n.t_in != null ? `${n.t_in.toFixed(1)}${n.t_out != null && n.t_out !== n.t_in ? `-${n.t_out.toFixed(1)}` : ""} s` : "whole edit";
  const where = n.region ? `, region x${n.region.x.toFixed(2)} y${n.region.y.toFixed(2)} w${n.region.w.toFixed(2)} h${n.region.h.toFixed(2)}` : "";
  return `- [${n.id}] ${t}${where} (${n.category}, ${n.severity}, from ${n.source}): ${n.text}${n.how ? ` - suggested: ${n.how}` : ""}`;
}
