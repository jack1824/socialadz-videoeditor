---
name: addon-router
description: Which installed third-party video skill to use for which job (HyperFrames, ghost-editor, claude-shorts, ffmpeg skills, motion skills, three.js skills, MotionClone, OpenChatCut) and how to bring their output back into a StyleForge job. Use when a request goes beyond StyleForge's own tools or names one of these add-ons.
---

# Add-on router

Check what's installed first: `ls .claude/skills ~/.claude/skills` and `ls vendor/`. Only use an add-on that exists.
Every add-on's output must come back as a file in `<job>/work/graphics/`, `<job>/work/sfx/` or `<job>/input/` and be
referenced from `plan/edit_plan.json`, so the studio timeline and the final render stay the single source of truth.

| Request | Use | How it fits |
|---|---|---|
| Rich animated titles, kinetic type, HTML/GSAP motion, data viz | **hyperframes** | render inserts/overlays → `work/graphics/` (motion-graphics skill) |
| Explainer scenes, lower thirds, chart animation | **motion-skills** (iart-ai) | same |
| Speech-timed motion B-roll, object cut-outs, hype promo, beat SFX | **motion-graphics** (Barty-Bart) | same; SFX → `work/sfx/` |
| Motion Video Director workflow (planning + headless Chrome render) | **motion-video-director** (Miftahul-Islam-Efaz/Motion-graphics-skill) | same; note: no open-source licence stated |
| 3D product shots / scenes | **threejs-*** skills | render frames → webm with alpha |
| Talking-head take → finished reel in one of 19 named styles | **ghost-editor** (global: `~/.claude/skills/ghost-editor`) | standalone pipeline (Mac-first). Installed globally because its scripts hardcode that path; run its commands with `python3` from the StyleForge venv (`PATH=.venv/bin:$PATH`). Use when the user asks for a ghost-editor style; import its output into `input/` and place as a clip if further editing is wanted. `vendor/ghost-editor` is only a repo copy, so don't run it from there |
| Long video → several shorts with animated captions | **claude-shorts** (AgriciDaniel) | standalone; its exports go to `input/` for StyleForge polishing |
| Raw ffmpeg recipes (GIF, compress, platform presets) | **ffmpeg-skill** (kajisho5) / **ffmpeg-usage** (ychoi-kr) | fine for one-off conversions; StyleForge renders still go through `render_edl.py` |
| Reproduce a reference's *camera motion* in newly generated footage | **MotionClone** (`vendor/MotionClone`) | research code: needs an NVIDIA GPU, conda env and ~10 GB of models; generates new clips (AnimateDiff/SD1.5), it does not edit footage. Put results in `input/` |
| A full NLE timeline UI with its own agent | **OpenChatCut** (`vendor/OpenChatCut`) | separate app (AGPL-3.0); StyleForge's studio already covers the timeline for these jobs |

Downloading: `yt-dlp` is already wired in (`tools/fetch_reference.py`). Speech-to-text: StyleForge uses faster-whisper;
`openai-whisper` works too but is slower on CPU.
