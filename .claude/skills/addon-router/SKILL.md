---
name: addon-router
description: Which third-party video add-on to use for which request - the ones a StyleForge job session can reach (HyperFrames, lower-thirds, animation-principles) and the ones for interactive sessions only (three.js, explainer and motion skills, ghost-editor, claude-shorts, ffmpeg skills) - and how to bring their output back into a job. Use when a request goes beyond StyleForge's own tools or names an add-on.
---

# Add-on router

Every add-on's output must come back as a file in `<job>/work/graphics/`, `<job>/work/sfx/` or `<job>/input/` and be
referenced from `plan/edit_plan.json`, so the studio timeline and the final render stay the single source of truth.

## Reachable from job sessions

Job sessions (the orchestrator's stages and the studio's Ask) load only their stage's skills (`orchestrator/stages.mjs`)
and may run only `tools/*.py`, ffmpeg/ffprobe, `npx hyperframes` and read-only helpers (`orchestrator/policy.mjs`).

| Request | Use | Loaded in stage |
|---|---|---|
| Rich animated titles, kinetic type, HTML/CSS/GSAP motion, data viz | **hyperframes** + **hyperframes-cli** (`npx -y hyperframes@0.8.159`) | plan (motion pass), motion, studio (via motion-designer) |
| Lower thirds, name straps, corner bugs | **lower-thirds** | plan, motion |
| Motion that feels stiff, floaty or cheap | **animation-principles** | motion |
| Quick titles without an add-on | `tools/make_title.py` (motion-graphics skill) | plan, motion, studio |
| Sound effects | `tools/make_sfx.py` (sound-design skill) | plan, sound, studio |

## Interactive sessions only

Not loaded in job sessions. Use them from an interactive `claude` session in the repo, then copy the result into the job
folder and reference it from the plan.

- Project add-ons on disk (`.claude/skills/`): `threejs-*` (3D scenes; render frames, encode webm with alpha),
  `explainer-*`, `animated-infographic`, `chart-animation`, `motion-broll`, `talking-head-b-roll`, `object-separation`
  (SAM 2), `sound-effects` (its loudness target differs from sound-design), `media-use`, `motion-art-direction`,
  `style-sampling`, `reverse-any-video`, `repo-launch-video`, `javascript-animation`, `hyperframes-registry`,
  `ffmpeg-usage` (one-off conversions; StyleForge renders still go through `render_edl.py`).
- `remotion-video`: Remotion needs macOS 15 and this Mac runs macOS 14.0, so it cannot render here. The Remotion plugin
  is no longer enabled in the repo settings (it stays installed at user scope).
- Global skills (`~/.claude/skills/`): **ghost-editor** (talking-head take -> finished reel in one of 19 styles; its scripts
  hardcode that path; run them with the venv python, `PATH=.venv/bin:$PATH`; `vendor/ghost-editor` is only a repo copy),
  **claude-shorts** (long video -> several shorts with animated captions), **ffmpeg-skill** (kajisho5, ffmpeg recipes).
- Not installed (repo copies in `vendor/` only): **MotionClone** (generates new clips; needs an NVIDIA GPU, ~10 GB of
  models), **OpenChatCut** (separate AGPL-3.0 NLE app; the studio covers the timeline).
- Motion Video Director (Miftahul-Islam-Efaz/Motion-graphics-skill): no open-source licence stated.

Downloading: the orchestrator fetches references (`tools/fetch_reference.py`, yt-dlp) in the prepare stage; job sessions
cannot download. Speech-to-text: StyleForge uses faster-whisper.
