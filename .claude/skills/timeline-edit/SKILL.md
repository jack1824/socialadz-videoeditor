---
name: timeline-edit
description: How the StyleForge studio timeline maps to plan/edit_plan.json (VIDEO clips, EFFECTS, TEXT, GRAPHICS overlays, SFX, MUSIC, CLIP AUDIO lanes) and how to make targeted edits without undoing the user's manual changes. Use when changing an existing timeline or answering a studio request.
---

# Timeline ↔ plan

| Studio lane | Plan field | Time base |
|---|---|---|
| VIDEO | `clips[]` (order = sequence; `in/out` source seconds or `duration` for stills) | sequence |
| EFFECTS | `clips[i].transition_in`, `zoom`, `flash`, `speed`, `speed_ramp`, `stabilise`, `focus_path` | per clip |
| TEXT | `texts[]` `{text,start,end,y,size,color,box,stroke,font}` | output seconds |
| GRAPHICS | `overlays[]` `{src,start,end,x,y,width,opacity,fade}` - drawn above the grade, below text/captions | output seconds |
| SFX | `sfx[]` `{src,start,gain_db}` | output seconds |
| MUSIC | `audio.music`, `audio.music_start` (offset into the song), gains, ducking | output seconds |
| CLIP AUDIO | clips' own sound (`mute`, `gain_db`, `audio.keep_clip_audio`); J/L cuts: `clips[i].audio_lead` (sound starts early, over the previous picture), `clips[i].audio_tail` (sound runs on over the next picture) | seconds |

Output time of clip *i* = sum of previous clip durations minus transition overlaps; `work/timeline.json` (written by
`render_edl.py --stage assemble`) lists each clip's `start` and `dur` - use it for placing text/overlays/SFX.

J/L cuts and speed ramps on the timeline: an `audio_lead` shows as the clip's sound block starting before its picture
block (the previous clip's sound ends there); an `audio_tail` as its sound running past its picture. Neither changes the
sequence length. A `speed_ramp` changes the clip's length (`work/timeline.json` has the real `dur` after assemble).

Rules for edits requested from the studio
1. The user edits this file by hand in the studio. Change only what the request needs; keep every other value
   (including their trims, order and text) exactly as it is.
2. If you change clip lengths or order, everything on output-time lanes (texts, overlays, sfx) after that point
   shifts - move those items by the same delta so they stay attached to their moment.
3. Keep JSON strict and keep `src` paths relative to the job folder (`input/…`, `work/graphics/…`, `work/sfx/…`).
4. Finish with `render_edl.py --stage assemble` (rough cut for the preview). The user presses Render final.

Overlay files: PNG, transparent WebM (VP8/VP9 alpha) and MOV (ProRes 4444) keep transparency; MP4 is opaque.
