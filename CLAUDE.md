# StyleForge — reference-style video & photo editor

This repo turns Claude Code into an editor that recreates the *editing style* of a
reference (video link/file or photos) on the user's own footage and photos.
A local web UI (`orchestrator/`) creates jobs and drives Claude through stages
with the Agent SDK. You can also run any stage by hand in an interactive
`claude` session from this folder. Template jobs skip Claude entirely: a ready-made design from `templates/` is
rendered locally with the user's text.

## How work is split

| Who | Does what |
|---|---|
| `tools/*.py` (deterministic) | measuring, LUT building, rendering, captions, QC, template renders. Always call these; never hand-write long ffmpeg pipelines when a tool covers it. |
| `style-analyst` subagent | reads measurements + looks at reference frames → `analysis/style_profile.json` |
| `edit-planner` subagent | maps the style onto the user's footage → `plan/edit_plan.json` |
| `video-editor` subagent | grade + render + self-check → `output/final.mp4` |
| `photo-editor` subagent | photo look plan + batch render → `output/*_styled.*` |
| `qc-reviewer` subagent | measures the render against plan + reference → `qc/review.json` |
| `motion-designer` subagent | animated titles, lower thirds, kinetic type, inserts → `work/graphics/` + `plan.overlays` |
| `sound-designer` subagent | whooshes, pops, impacts, risers, music start/balance → `work/sfx/` + `plan.sfx` |

The UI's **Studio** (`#/studio/<id>`) is a multi-track timeline over `plan/edit_plan.json`: VIDEO, EFFECTS, TEXT,
GRAPHICS, SFX, MUSIC, CLIP AUDIO. The user edits the plan there by hand and can ask Claude for changes; requests
arrive as a `studio` stage (see the timeline-edit skill) - change only what was asked and keep their manual edits.

## Job types

| `job.json` `type` | Flow |
|---|---|
| `video` | prepare → analyze → plan → *your OK* → render → review (Claude stages) |
| `photo` | prepare → photo_plan → *your OK* → photo_render → photo_review (Claude stages) |
| `template` | prepare → render_template → studio. Deterministic and local: `tools/render_template.py` renders a ready-made template from `templates/<id>/` with the user's `job.props`; no Claude call, no reference, cost 0 |

Template jobs have `template`, `props` (text, colours) and `options.aspect` in `job.json`; `options.aspect` is the format
and `props.aspect` is the server's copy of it for the renderer. The template's text is baked
into `work/scenes/main.mp4` (its music goes to `input/`, its SFX to `work/sfx/`). A studio request on a template job
edits the plan like any other timeline; if it asks to change the template's own text or colours, don't cover them with
TEXT overlays - say that the studio's *Template text* section and *Re-render template* do that, locally. The
`video-templates` skill covers the template format and how to add one.

## Working directory

Claude always runs from the **repo root**. The task names the job folder; skills and agents write it as `<job>`
(e.g. `workspace/jobs/20261213-ab12`). Commands look like `python3 tools/render_edl.py --job <job> ...`.
Paths *inside* plan JSON files are relative to the job folder.

Adding or changing a template under `templates/` is repo work for an interactive session (see `video-templates`),
never part of a job stage.

## Job folder layout

```
workspace/jobs/<id>/
  job.json            brief + options from the UI (read it first)
  input/              user's footage, photos, music (never modify)
  reference/          downloaded/uploaded reference (analysis only)
  analysis/           metrics.json, ref_contact_sheet.jpg, ref_hook_sheet.jpg, ref_frames/,
                      footage/footage_index.json + clipNN_sheet.jpg, style_profile.json, grade.cube
  plan/               edit_plan.json, plan_summary.md, photo_plan.json
  work/               intermediates (segments, assembled.mp4, captions.ass, stills/, scenes/ for template jobs)
  output/             deliverables
  qc/                 qc_report.json, output_contact_sheet.jpg, review.json
  logs/               orchestrator + agent logs
```

## Rules

1. Work only inside the job folder you were given. Read anything in the repo; write only in the job folder.
2. Use the Python command named in the task prompt (`python3` by default; on Windows it may be `python` or `py`).
3. Look before you judge: use the Read tool on contact sheets / stills (they are images) — don't guess a style from numbers alone, and don't guess footage content from file names.
4. The reference is for *style only*. Never put the reference's footage, audio or music into an output. Music comes only from the user's `input/` folder.
5. Check on stills before encoding: grade previews (`make_lut.py --preview`) and `render_edl.py --stage stills` are cheap; a full render is not. Do one full render once stills look right.
6. Plans are strict JSON (no comments, no trailing commas). Validate by running the tool; fix and rerun on error.
7. If something is impossible (e.g. footage too short for the requested length, no speech for captions), do the best version, and write the limitation into `plan/plan_summary.md` or `qc/review.json` rather than stopping silently.
8. Finish every stage with a 3–6 line summary: what you produced (paths) and anything the user should know.

## Skills in this repo

`analyze-reference`, `plan-edit`, `color-match`, `render-edit`, `social-captions`, `photo-style`, `qc-check`, `style-library`,
`timeline-edit`, `motion-graphics`, `sound-design`, `video-templates`, `addon-router` — each `SKILL.md` documents its tool's flags and JSON
schemas. Load the relevant one before using a tool for the first time in a session. Third-party video skills installed
with `scripts/install-addons.sh` (HyperFrames, motion skills, ghost-editor, …) are routed by `addon-router`.
