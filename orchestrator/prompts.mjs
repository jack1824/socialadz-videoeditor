// Stage prompts. Each stage hands the work to one project subagent (.claude/agents/*.md)
// so the main session stays a thin coordinator and every specialist starts with a clean context.

const brief = (job) => {
  const o = job.options || {};
  const lines = [
    `Job type: ${job.type}`,
    `Brief from the user: ${job.brief || "(none - recreate the reference style as closely as possible)"}`,
    `Options: ${JSON.stringify(o)}`,
  ];
  if (job.referenceUrl) lines.push(`Reference link: ${job.referenceUrl}`);
  if (o.style_preset) lines.push(`Using saved style preset "${o.style_preset}" (already copied into <job>/analysis).`);
  const fb = (job.feedback || []).filter((f) => !f.applied);
  if (fb.length) lines.push(`USER FEEDBACK TO APPLY (newest last):\n${fb.map((f) => `- ${f.text}`).join("\n")}`);
  return lines.join("\n");
};

const finish = (what) =>
  `\nWhen the subagent returns, verify ${what} exist(s) (use Read/Glob), fix obvious gaps by re-delegating once if needed, ` +
  `then reply with a short summary (max 8 lines) for the user.`;

export const prompts = {
  studio: (job, rel, message) => `Job folder: ${rel}
${brief(job)}

The user is working in the timeline studio and asks:
"""${message}"""

The current timeline is ${rel}/plan/edit_plan.json (the user may have edited it by hand - keep their manual changes unless the
request says otherwise). ${rel}/work/timeline.json has each clip's start time in the output.
Pick the right specialist and delegate (one or more, in order):
- cuts, order, pacing, trims, transitions, zooms, captions, text → \`edit-planner\`
- animated titles, lower thirds, kinetic type, graphics, B-roll motion inserts → \`motion-designer\`
- sound effects, music choice/offset, ducking, beat timing → \`sound-designer\`
- colour/look → \`video-editor\` (grade/look values only, no full render)
Every change must land in ${rel}/plan/edit_plan.json (valid JSON, schema in the plan-edit and timeline-edit skills).
Then run: <python> tools/render_edl.py --job ${rel} --stage assemble   (rough cut for the studio preview; do NOT run finish).
Reply in at most 5 lines: what changed, at which times.`,

  analyze: (job, rel) => `Job folder: ${rel}
${brief(job)}

Use the \`style-analyst\` subagent to analyse the reference for this job.
Deterministic measurements are already done: ${rel}/analysis/metrics.json, ref_contact_sheet.jpg, ref_hook_sheet.jpg, ref_frames/.
The subagent must write ${rel}/analysis/style_profile.json (schema in the analyze-reference skill) and style_profile.md.` +
    finish(`${rel}/analysis/style_profile.json and style_profile.md`),

  // LUT: the plan stage builds analysis/grade.cube when the plan references it and it is missing (edit-planner.md
  // says the same); the video-editor reuses it. TODO(T05/T06): build the LUT in the orchestrator before planning.
  plan: (job, rel) => `Job folder: ${rel}
${brief(job)}
${job.options?.no_reference ? "There is NO reference for this job: plan from the brief, the footage and good short-form practice (strong hook, varied shot lengths, cuts on beats if music is given). style_profile.json does not exist.\n" : ""}
Use the \`edit-planner\` subagent to write ${rel}/plan/edit_plan.json and ${rel}/plan/plan_summary.md for this job.
Inputs: ${rel}/analysis/style_profile.json, ${rel}/analysis/metrics.json, ${rel}/analysis/footage/footage_index.json and the footage contact sheets.
Do NOT render the final video in this stage. To give the user something to approve, after the plan is written run:
  <python> tools/render_edl.py --job ${rel} --stage assemble   then   --stage stills --times <4-6 key output times>
(assemble is a fast rough cut; skip captions here). If the grade LUT is referenced but missing, build it first with tools/make_lut.py (color-match skill) so stills show the look.
If the style profile shows animated text/graphics, then use the \`motion-designer\` subagent; if it shows sound effects
(or the brief asks for them), use the \`sound-designer\` subagent - both edit the same plan (GRAPHICS / SFX tracks).` +
    finish(`plan_summary.md, edit_plan.json and work/stills/stills_sheet.jpg`),

  render: (job, rel) => `Job folder: ${rel}
${brief(job)}

The user APPROVED the plan in ${rel}/plan/edit_plan.json. Use the \`video-editor\` subagent to produce the final video
(grade → assemble → captions if enabled → stills check → finish). Output path is plan.output.path (default ${rel}/output/final.mp4).` +
    finish("the output video"),

  review: (job, rel) => `Job folder: ${rel}
${brief(job)}

Use the \`qc-reviewer\` subagent to review the finished output against the plan and the reference. It must write ${rel}/qc/review.json.` +
    finish(`${rel}/qc/review.json`),

  fix: (job, rel) => `Job folder: ${rel}
${brief(job)}

QC requested fixes in ${rel}/qc/review.json. Use the \`video-editor\` subagent to apply exactly those fixes to the plan and
re-run only the render stages they affect, overwriting the output.` + finish("the updated output video"),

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
