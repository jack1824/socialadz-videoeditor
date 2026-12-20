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
| `tools/*.py` (deterministic) | measuring, footage preflight, plan validation, LUT building, rendering, captions, QC, template renders. Always call these; never hand-write long ffmpeg pipelines when a tool covers it. |
| orchestrator (`orchestrator/pipeline.mjs`, no model) | prepare, preflight, rough cut + stills + animatic, finish render, QC: it runs the tools itself |
| `style-analyst` | reads measurements + looks at reference frames → `analysis/style_profile.json` |
| `creative-director` | brief before planning: 3 hooks, beats, one CTA, honest length, coverage gaps, shot list → `plan/creative_brief.json` (structured result) |
| `edit-planner` | follows the approved brief, maps it onto the footage → `plan/edit_plan.json`, ends with `tools/validate_plan.py`; never renders |
| `motion-designer` | animated titles, lower thirds, kinetic type, inserts → `work/graphics/` + `plan.overlays` (only when the plan asks for a motion pass) |
| `sound-designer` | SFX from the library, music start/balance → `work/sfx/` + `plan.sfx` (only when the plan asks for a sound pass) |
| `video-editor` | repair only: fixes the plan when a deterministic step (validation, render, QC hard check) fails |
| `qc-reviewer` | rubric critic after `tools/qc.py`: PASS / FIX / UNKNOWN per dimension with evidence → `qc/review.json`; its fixes become notes |
| `photo-editor` | photo look plan + batch render → `output/*_styled.*` |

Job sessions run one specialist as the session itself for plan, brief, motion, sound, repair and review (no relaying
coordinator), load only their stage's skills (`orchestrator/stages.mjs`; don't look for others) and return a
structured result (`orchestrator/schemas/`). Of the third-party add-ons, job sessions reach only HyperFrames,
lower-thirds and animation-principles (motion pass); the rest are for interactive sessions (`addon-router`).

The UI's main pages: Home, New edit (platform picker Reels / Shorts / TikTok / Any + "paid ad" ->
`options.platform` / `options.ad`), the job page (gate 1 with an optional draft voice-over, the approval panel with
stills, animatic and plan) and **Brand kit** (`#/brand`, a form over `brand/brand.json`). A draft voice-over the user
asked for is `work/vo_draft.wav` (`job.draft_vo`, made by the orchestrator with `.venv-tts` after gate 1, never by
Claude): keep it in the plan as `audio.voiceover` with `draft: true` and never present it as a final voice.

The UI's **Studio** (`#/studio/<id>`) is a multi-track timeline over `plan/edit_plan.json`: VIDEO, EFFECTS, TEXT,
GRAPHICS, SFX, MUSIC, CLIP AUDIO. The user edits the plan there by hand and can ask Claude for changes; requests
arrive as a `studio` stage (see the timeline-edit skill) - change only what was asked and keep their manual edits.

## Job types

| `job.json` `type` | Flow |
|---|---|
| `video` | prepare → preflight → analyze* (with a reference) → brief* → *gate 1: brief* → plan* → rough cut → motion* / sound* (if asked) → preview (stills + animatic) → *your OK* → finish → QC → review* (the critic). `*` = Claude. A footage gate replaces gate 1 when the brief is off (`options.brief: false`). A failed deterministic step gets one `repair*` session and one retry. "Open studio now" (`options.studio_only`) builds a starter timeline locally, no Claude |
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
  analysis/preflight.json  footage check (upscale, length vs target, HDR, audio) before any Claude stage
  plan/               creative_brief.json + shot_list.md (gate 1), edit_plan.json, plan_summary.md, passes.json, photo_plan.json
  work/               intermediates (segments, assembled.mp4, timeline.json, animatic.mp4, captions.ass, stills/, scenes/)
  output/             deliverables
  qc/                 qc_report.json (QC v2), critic_frames/, review.json (rubric), notes.json (time-coded notes), previous/
  logs/               orchestrator + agent logs
```

## Rules

1. Work only inside the job folder you were given. Read anything in the repo; write only in the job folder.
2. Use the Python command named in the task prompt (`python3` by default; on Windows it may be `python` or `py`).
3. Look before you judge: use the Read tool on contact sheets / stills (they are images) — don't guess a style from numbers alone, and don't guess footage content from file names.
4. The reference is for *style only*. Never put the reference's footage, audio or music into an output. Music comes only from the user's `input/` folder.
5. In job stages the orchestrator renders (rough cut, stills, animatic, finish); plan, motion, sound and repair sessions
   may not run `render_edl.py`. Check plans with `tools/validate_plan.py --job <job>`. In interactive sessions stills
   (`render_edl.py --stage stills`) are cheap and a full render is not.
6. Plans are strict JSON (no comments, no trailing commas). Validate with `tools/validate_plan.py`; fix and rerun on error.
7. If something is impossible (e.g. footage too short for the requested length, no speech for captions), do the best version, and write the limitation into `plan/plan_summary.md` or `qc/review.json` rather than stopping silently.
8. Finish every job stage with its structured result (`summary` = 3-8 lines for the user: what you produced and anything
   they should know). Platform numbers (safe zone, bitrate, length) come only from `tools/platforms.py` / the
   platform-profiles skill; brand rules from `brand/brand.json` through `tools/brand.py` (brand-kit skill) when it
   exists. Brand templates: `templates/end-card` (`render_template.py --clip`) and `templates/lower-third` (`--overlay`).

## Skills in this repo

`analyze-reference`, `brand-kit`, `creative-brief`, `plan-edit`, `color-match`, `render-edit`, `social-captions`, `photo-style`,
`qc-check`, `platform-profiles`, `style-library`, `timeline-edit`, `motion-graphics`, `sound-design`, `video-templates`,
`addon-router` — each `SKILL.md` documents its tool's flags and JSON schemas. Load the relevant one before using a tool
for the first time in a session. Job sessions load only their stage's skills (`orchestrator/stages.mjs`). Third-party
video skills installed with `scripts/install-addons.sh` (HyperFrames, motion skills, ghost-editor, …) are routed by
`addon-router`; job sessions only reach HyperFrames, lower-thirds and animation-principles. To read JSON in a job
session use `tools/jsonq.py <file> <path>` instead of `python -c` one-liners.
