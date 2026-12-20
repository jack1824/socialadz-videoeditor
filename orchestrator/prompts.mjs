import fs from "node:fs";
import path from "node:path";
import { noteLine } from "./notes.mjs";
import { ROOT } from "./config.mjs";
import { brandSummary } from "./brand.mjs";

// T10: the brand kit note (tools/brand.py --summary for the job's platform) for the stages that make creative choices or
// judge them; "" without a brand file, with SF_BRAND=none or job option brand: false, so prompts are as before.
export const brandNote = (job) => {
  const s = brandSummary(job?.options || {});
  return s ? `BRAND KIT (brand/brand.json, brand-kit skill; follow it unless the user's brief says otherwise):\n${s}\n` : "";
};

// Stage prompts. Top-level stages (stages.mjs `topLevel`: repair, and plan/motion/sound from T06) run the specialist as
// the session itself; the others hand the work to one project subagent (.claude/agents/*.md).

const brief = (job) => {
  const o = job.options || {};
  const lines = [
    `Job type: ${job.type}`,
    `Brief from the user: ${job.brief || "(none - recreate the reference style as closely as possible)"}`,
    `Options: ${JSON.stringify(o)}`,
  ];
  if (job.type !== "photo") {
    lines.push(`Platform profile: ${o.platform || "reels"}${o.ad ? " (ad)" : ""} - safe zone, caps and limits: <python> tools/platforms.py --job <job> (platform-profiles skill; never other numbers).`);
  }
  if (job.referenceUrl) lines.push(`Reference link: ${job.referenceUrl}`);
  if (o.style_preset) lines.push(`Using saved style preset "${o.style_preset}" (already copied into <job>/analysis).`);
  const fb = (job.feedback || []).filter((f) => !f.applied);
  if (fb.length) lines.push(`USER FEEDBACK TO APPLY (newest last):\n${fb.map((f) => `- ${f.text}`).join("\n")}`);
  return lines.join("\n");
};

// Footage preflight (T09) for the planner: the warnings the user saw and the rules that follow from them.
export const preflightNote = (job) => {
  const p = job.preflight;
  if (!p) return "";
  const f = p.flags || {};
  const lines = ["Footage check before planning (analysis/preflight.json; the user has seen these):"];
  for (const w of p.warnings || []) lines.push(`- ${w.severity === "warn" ? "WARNING: " : ""}${w.text}`);
  if (!(p.warnings || []).length) lines.push("- no problems found");
  const rules = [];
  if (f.no_grain_sharpen) rules.push(`no grain and no sharpen in plan.look (the footage is enlarged up to ${f.max_upscale}x)`);
  if (f.prefer_shorter) {
    rules.push(`the footage is shorter than the ${p.target_seconds} s target: prefer an honest edit of about ${f.suggested_seconds} s over ` +
      `repeating shots, and list in plan_summary.md the shots to film to reach ${p.target_seconds} s`);
  }
  // T19: HLG/PQ clips are tone-mapped to SDR by the renderer; log footage is not converted (it needs the camera's LUT)
  const logClips = new Set((p.warnings || []).filter((w) => w.code === "log").flatMap((w) => w.clips || []));
  const hdr = (f.hdr_clips || []).filter((c) => !logClips.has(c));
  if (hdr.length) rules.push(`${hdr.join(", ")} are HDR: the renderer converts them to SDR automatically (highlights rolled off), so grade them like the rest`);
  if (logClips.size) rules.push(`${[...logClips].join(", ")} look like log footage, which is NOT converted: set clips[].input_lut to the camera maker's conversion LUT (.cube) if the user has one in input/, else keep the look gentle and ask for the LUT in plan_summary.md`);
  if (f.voice_chain) rules.push(`speech in ${(f.speech_clips || []).join(", ") || "the footage"}: set audio.voice_chain: "${f.voice_chain}" (FFmpeg voice clean-up)`);
  if (rules.length) lines.push(`Rules from it: ${rules.join("; ")}.`);
  return lines.join("\n") + "\n";
};

// The draft voice-over made after gate 1 (T26, tools/draft_vo.py): the planner times the cut to it.
export const draftVoiceNote = (job) => {
  const d = job.draft_vo;
  if (!d?.src) return "";
  return `DRAFT VOICE-OVER (made on this computer with Kokoro from the brief's vo_script, for timing only): ${d.src}, ${d.duration ?? "?"} s, ` +
    `line start/end times in ${d.src.replace(/\.wav$/, ".json")}. Put it in the plan as audio.voiceover = ${JSON.stringify(d.plan_patch?.audio?.voiceover || { src: d.src, draft: true })} ` +
    "(keep draft: true; plan-edit skill), time the cuts and texts to its lines, and say in plan_summary.md that it must be replaced by a real recording before publishing" +
    `${job.options?.ad ? " (an ad export is blocked while the draft voice is in it)" : ""}.\n`;
};

// T17: talking-head clean-up proposals (tools/cleanup_speech.py, run by index_footage after transcription).
export const cleanupNote = (rel) =>
  rel && fs.existsSync(path.join(ROOT, rel, "analysis", "cleanup.json"))
    ? `TALKING-HEAD CLEAN-UP PROPOSALS: ${rel}/analysis/cleanup.json lists silences, fillers and retakes (proposals, not cuts). Plan the talking-head clips around the kept takes, apply only listed silences and high-confidence fillers, and name every proposal id you applied in plan_summary.md; never cut inside a word.\n`
    : "";

// Time-coded notes the user accepted (qc/notes.json, T13): the plan revision applies them and reports their ids.
export const notesBlock = (notes) =>
  notes?.length
    ? `TIME-CODED NOTES TO APPLY (qc/notes.json, accepted by the user; times are output seconds of the last render):\n${notes.map(noteLine).join("\n")}\n` +
      "Change only what the notes ask (and the feedback above); put the ids you dealt with in notes_addressed and explain any you could not apply in plan_summary.md.\n"
    : "";

// The approved creative brief (T11) for the planner: follow it, explain departures; its honest length wins (Q14).
export const briefBlock = (b, rel) => {
  if (!b) return "";
  const hook = (b.hooks || []).find((h) => h.id === b.chosen_hook) || b.hooks?.[0] || {};
  const beats = (b.beats || []).map((x) => `  - ${x.id} ${x.seconds} s ${x.purpose}${x.gap ? ` (GAP: ${x.gap_note})` : x.footage_refs?.length ? ` [${x.footage_refs.join("; ")}]` : ""}`);
  const req = b.length?.requested_seconds;
  return [
    `APPROVED CREATIVE BRIEF (${rel}/plan/creative_brief.json; the user approved it): follow it, and explain any departure in plan_summary.md.`,
    `- Message: ${b.single_message}`,
    `- Hook (${b.chosen_hook}): ${hook.line ? `"${hook.line}" - ` : ""}${hook.visual}${hook.footage_refs?.length ? ` [${hook.footage_refs.join("; ")}]` : ""}`,
    `- Length: ${b.length?.recommended_seconds} s${req && req !== b.length?.recommended_seconds ? ` (the user asked for ${req} s; ${b.length?.reason}). Plan ${b.length?.recommended_seconds} s, not ${req} s` : ""}.`,
    `- Beats:\n${beats.join("\n")}`,
    `- CTA: "${b.cta?.line}" at ${b.cta?.at_seconds} s (${b.cta?.how})`,
    b.on_screen_text?.length ? `- On-screen text: ${b.on_screen_text.join(" | ")}` : "- On-screen text: none planned",
    b.vo_script ? `- Voice-over script: ${b.vo_script}` : "",
    `- Music: ${b.music_need}`,
    b.shot_list?.length ? `- Gaps are listed in plan/shot_list.md for the user to film; do not fake them, keep the summary's "shots to film" list in step with it.` : "",
  ].filter(Boolean).join("\n") + "\n";
};

// The approved creative brief, when the job has one (T11), for stages that judge or follow it.
const fs_brief = (rel) => `, and the approved creative brief ${rel}/plan/creative_brief.json if it exists (judge hook, cta and brief_match against it; without it, against the user's brief above)`;

const finish = (what) =>
  `\nWhen the subagent returns, verify ${what} exist(s) (use Read/Glob), fix obvious gaps by re-delegating once if needed, ` +
  `then return the stage result (structured): \`summary\` for the user (max 8 lines), files_written, assumptions, warnings.`;

export const prompts = {
  studio: (job, rel, message) => `Job folder: ${rel}
${brief(job)}
${brandNote(job)}
The user is working in the timeline studio and asks:
"""${message}"""

The current timeline is ${rel}/plan/edit_plan.json (the user may have edited it by hand - keep their manual changes unless the
request says otherwise). ${rel}/work/timeline.json has each clip's start time in the output.
Pick the right specialist and delegate (one or more, in order):
- cuts, order, pacing, trims, transitions, zooms, captions, text, colour/look (grade, named looks) → \`edit-planner\`
- animated titles, lower thirds, kinetic type, graphics, B-roll motion inserts → \`motion-designer\`
- sound effects, music choice/offset, ducking, beat timing → \`sound-designer\`
Every change must land in ${rel}/plan/edit_plan.json (valid JSON, schema in the plan-edit and timeline-edit skills).
Then run: <python> tools/render_edl.py --job ${rel} --stage assemble   (rough cut for the studio preview; do NOT run finish).
Return the stage result (structured); its \`summary\` in at most 5 lines: what changed, at which times.`,

  analyze: (job, rel) => `Job folder: ${rel}
${brief(job)}

Use the \`style-analyst\` subagent to analyse the reference for this job.
Deterministic measurements are already done: ${rel}/analysis/metrics.json, ref_contact_sheet.jpg, ref_hook_sheet.jpg, ref_frames/.
The subagent must write ${rel}/analysis/style_profile.json (schema in the analyze-reference skill) and style_profile.md.` +
    finish(`${rel}/analysis/style_profile.json and style_profile.md`),

  // T11: the creative-director (top-level, read-only) returns the brief as structured output; gate 1 follows.
  brief: (job, rel) => `Job folder: ${rel}
${brief(job)}
${brandNote(job)}${preflightNote(job)}
Write the creative brief for this edit before any cut is planned (you are the creative-director; your role is above; the
creative-brief skill has the method).
Read: ${rel}/job.json, ${rel}/analysis/preflight.json, ${rel}/analysis/footage/footage_index.json, and LOOK at every
${rel}/analysis/footage/*_sheet.jpg (and transcripts there if any); ${rel}/analysis/style_profile.json if it exists; the job's
profile in data/platforms.json (length_notes, cta_notes, music_rule); brand/brand.json if it exists.
Exactly 3 hooks from footage you saw, one CTA, every beat of the user's brief covered (footage_refs = file @ source seconds) or a
gap, a shot list for the gaps, and an honest recommended length with the reason (shorter than asked when the footage is short).
You do not write files: return the brief as your structured result. The orchestrator saves it as ${rel}/plan/creative_brief.json
and ${rel}/plan/shot_list.md, and the user approves it (or picks another hook, edits text, adds footage or skips it) before planning.`,

  // Top-level edit-planner (T06): plans and validates; the orchestrator renders the rough cut, stills and animatic.
  plan: (job, rel, ctx = {}) => `Job folder: ${rel}
${brief(job)}
${brandNote(job)}${preflightNote(job)}${briefBlock(ctx.brief, rel)}${draftVoiceNote(job)}${cleanupNote(rel)}${notesBlock(ctx.notes)}${job.options?.no_reference ? "There is NO reference for this job: plan from the brief, the footage and good short-form practice (strong hook, varied shot lengths, cuts on beats if music is given). style_profile.json does not exist.\n" : ""}
Write ${rel}/plan/edit_plan.json and ${rel}/plan/plan_summary.md (you are the edit-planner; your role is above).
Inputs: ${rel}/analysis/style_profile.json and metrics.json (when there is a reference), ${rel}/analysis/footage/footage_index.json
and the footage contact sheets.
Look: with a reference, grade.lut = "analysis/grade.cube" (tools/make_lut.py, color-match skill); with no reference, pick a named
look with tools/make_look.py --job ${rel} --look <name> and copy its plan_patch into plan.grade and plan.look. If the plan
references a LUT that is missing, the orchestrator builds it before rendering (make_look.py from plan.grade.preset, else make_lut.py).
Do NOT run tools/render_edl.py (it is refused here): after this stage the orchestrator validates the plan and renders the rough
cut, stills and a labelled animatic for the user's approval.
Before you finish, run: <python> tools/validate_plan.py --job ${rel}   and fix every error; fix warnings you can, and explain the
rest in plan_summary.md.
Extra passes: if the brief or the style profile asks for animated text/graphics, or for sound effects, write
${rel}/plan/passes.json = {"motion": "<what to make, where>" or null, "sound": "<what to place, where>" or null}. The orchestrator
then runs the motion-designer and/or sound-designer after the rough cut. Leave the file out when neither is needed.
Return the stage result (structured): \`summary\` for the user (max 8 lines), files_written, assumptions, warnings.`,

  motion: (job, rel, ctx = {}) => `Job folder: ${rel}
${brief(job)}
${brandNote(job)}
Motion pass (you are the motion-designer; your role is above). The planner asked for: ${ctx.request || "(see plan_summary.md)"}
The plan is ${rel}/plan/edit_plan.json; the rough cut is rendered: ${rel}/work/assembled.mp4, clip start times in ${rel}/work/timeline.json.
Make the graphics and place them in the plan. Do NOT run tools/render_edl.py (it is refused here): the orchestrator renders stills
and the animatic with your graphics after this pass. Finish with <python> tools/validate_plan.py --job ${rel} and fix every error.
Return the stage result (structured); its \`summary\` in at most 5 lines: each graphic, its file, time range and position.`,

  sound: (job, rel, ctx = {}) => `Job folder: ${rel}
${brief(job)}

Sound pass (you are the sound-designer; your role is above). The planner asked for: ${ctx.request || "(see plan_summary.md)"}
The plan is ${rel}/plan/edit_plan.json; the rough cut is rendered: ${rel}/work/assembled.mp4, clip start times in ${rel}/work/timeline.json.
Place the sounds in the plan. Do NOT run tools/render_edl.py (it is refused here). Finish with
<python> tools/validate_plan.py --job ${rel} (fix every error) and <python> tools/sfx_library.py --check-rights --job ${rel}.
Return the stage result (structured); its \`summary\` in at most 5 lines: what you placed and where, and any rights warning.`,

  // The video render is deterministic (pipeline.mjs `finish`). This runs only when a deterministic step failed:
  // ctx = { for: stage being repaired, kind: "tool" | "validate" | "qc", command, error, issues }.
  repair: (job, rel, ctx = {}) => {
    const what = {
      tool: "A render step that the orchestrator runs without Claude failed.",
      validate: "The edit plan failed validation, so the orchestrator could not render it.",
      qc: "The finished video failed technical QC checks (tools/qc.py).",
    }[ctx.kind] || "A deterministic step failed.";
    const detail = [
      ctx.command ? `Failing command: ${ctx.command}` : "",
      ctx.error ? `Error output (end):\n"""\n${String(ctx.error).slice(-2000)}\n"""` : "",
      ctx.issues?.length ? `Failed checks:\n${ctx.issues.map((i) => `- ${i}`).join("\n")}` : "",
    ].filter(Boolean).join("\n");
    return `Job folder: ${rel}
${brief(job)}

REPAIR ONLY. ${what}
${detail}

Find the cause and fix it with the smallest change, normally in ${rel}/plan/edit_plan.json (bad times, a wrong or missing file
path, invalid JSON, an unsupported value), or by rebuilding a missing input the plan needs (the LUT; see your role). Keep every
creative decision of the plan. Then run <python> tools/validate_plan.py --job ${rel} and fix every error it reports.
Do NOT run tools/render_edl.py and do not touch output/: the orchestrator re-runs the failed step once after you finish.
If it cannot be fixed from the plan (footage the user must supply, a tool bug), change nothing and say why.
Return the stage result (structured); its \`summary\` in at most 5 lines: the cause, what you changed (or why nothing), and anything the user should know.`;
  },

  // T13: the rubric critic runs as the session (qc-reviewer); ctx.frames = criticFrames() from pipeline.mjs.
  review: (job, rel, ctx = {}) => {
    const f = ctx.frames || { hook: [], clips: [], previous: [] };
    const list = (arr) => arr.map((p) => `  ${rel}/${p}`).join("\n") || "  (none)";
    const n = f.hook.length + f.clips.length + f.previous.length;
    return `Job folder: ${rel}
${brief(job)}
${brandNote(job)}
You are the critic (qc-reviewer; your role is above). The orchestrator rendered ${rel}/${ctx.output || "output/final.mp4"} and ran
tools/qc.py: ${rel}/qc/qc_report.json holds the hard checks (passed, issues, checks, notes, platform, safe_zone, captions, reuse,
upscale, soft). Never re-measure or re-judge what it measured.
Look at these ${n} frames with Read, one file each (long edge 1280; do not open contact sheets; no other frames):
Hook, 0-3 s:
${list(f.hook)}
Shots (clip midpoints, file names carry the output time):
${list(f.clips)}
${f.previous.length ? `Previous render, the same kind of shots (A vs B: set compared_to_previous better / same / worse):\n${list(f.previous)}\n` : "There is no previous render: compared_to_previous = \"n/a\".\n"}
Read ${rel}/plan/edit_plan.json and ${rel}/plan/plan_summary.md${fs_brief(rel)}.
Score every rubric dimension of the qc-check skill (hook, message, pacing, framing, captions, audio, brand, cta, brief_match):
PASS / FIX / UNKNOWN, with evidence (a frame file or a qc_report.json field) and where (output time). UNKNOWN when the frames and
the report cannot tell. At most 5 fixes, each a concrete plan change; they become notes the user accepts or dismisses, never an
automatic re-render. Verdict FIX only when a dimension is FIX with such a fix. List the frames you read in frames_used.
Return the review as your structured result; the orchestrator writes it to ${rel}/qc/review.json.`;
  },

  photo_plan: (job, rel) => `Job folder: ${rel}
${brief(job)}

Use the \`photo-editor\` subagent for this photo job, PREVIEW ONLY: build ${rel}/analysis/grade.cube from the reference,
write ${rel}/plan/photo_plan.json, and run tools/photo_style.py --job ${rel} --preview (iterate until the preview matches).
Do NOT batch-process all photos yet. Also write ${rel}/plan/plan_summary.md (the look in plain words + settings table).` +
    finish("photo_plan.json, plan_summary.md and work/preview/before_after.jpg"),

  photo_render: (job, rel) => `Job folder: ${rel}
${brief(job)}

The user APPROVED the photo look. Use the \`photo-editor\` subagent to batch-process all photos with
tools/photo_style.py --job ${rel} (no --preview), then check ${rel}/output/before_after.jpg.` + finish("the styled photos in output/"),

  photo_review: (job, rel) => `Job folder: ${rel}
${brief(job)}

Use the \`qc-reviewer\` subagent to review the styled photos (${rel}/output/before_after.jpg vs ${rel}/analysis/ref_contact_sheet.jpg).
This is a photo job: skip tools/qc.py; judge the look visually and write ${rel}/qc/review.json.` + finish(`${rel}/qc/review.json`),

  photo_fix: (job, rel) => `Job folder: ${rel}
${brief(job)}

QC requested fixes in ${rel}/qc/review.json. Use the \`photo-editor\` subagent to adjust ${rel}/plan/photo_plan.json and re-run the batch.` +
    finish("the updated photos"),
};
