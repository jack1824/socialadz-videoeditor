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
| MUSIC | `audio.music`, `audio.music_start` (offset into the song), gains, `audio.ducking` / `duck_db` | output seconds |
| VOICE-OVER | `audio.voiceover` `{src,start,gain_db,draft}`; a hatched DRAFT VOICE block while `draft: true` (the generated Kokoro voice) | output seconds |
| CLIP AUDIO | clips' own sound (`mute`, `gain_db`, `audio.keep_clip_audio`); J/L cuts: `clips[i].audio_lead` (sound starts early, over the previous picture), `clips[i].audio_tail` (sound runs on over the next picture) | seconds |

Output time of clip *i* = sum of previous clip durations minus transition overlaps; `work/timeline.json` (written by
`render_edl.py --stage assemble`) lists each clip's `start` and `dur` - use it for placing text/overlays/SFX.

J/L cuts and speed ramps on the timeline: an `audio_lead` shows as the clip's sound block starting before its picture
block (the previous clip's sound ends there); an `audio_tail` as its sound running past its picture. Neither changes the
sequence length. A `speed_ramp` changes the clip's length (`work/timeline.json` has the real `dur` after assemble).

What the studio's own controls write (all deterministic tools, no Claude; keep these values when you edit)
- Look picker: `grade {lut: "analysis/grade.cube", preset, strength}` + the look's `plan_look` merged into `look`
  (`tools/make_look.py --job`). A reference match LUT is kept as `analysis/grade_reference.cube` while a look is chosen.
- Clip inspector: `stabilise`, `speed_ramp` (two points: start speed, end speed, ramp length), `ramp_blur`,
  `interpolate`, `audio_lead` / `audio_tail`, `focus_x/focus_y` (dragging the framing box on the preview removes
  `focus_path`), "Find subject" (`tools/find_subject.py --clip`, sets `focus_from: "find_subject"`).
- TEXT/GRAPHICS: `behind_subject` (5 s or shorter only), `role: "cta"`; new texts have no `y`, so they sit at the
  platform profile's text height. Captions: word fixes go through `make_captions.py --edit` on `work/transcript.json`.
- Clean-up proposals (`analysis/cleanup.json`, dashed on the VIDEO lane): Accept splits the clip around the proposed
  source range (whole words) and moves texts/graphics/SFX/voice-over after it up by the removed time; Ignore only hides.
- SFX from the sound library: `work/sfx/<name>.wav` + `rights.json` (`tools/sfx_library.py --copy`). "Add lower third":
  `work/graphics/lower_third_N.webm` on GRAPHICS (`render_template.py --template lower-third --overlay`).
- Export dialog: `versions[]`, `cover.t`, variants in `plan/variants/`, `output/publish_checklist.*`, hand-off in
  `output/handoff/`. Render final is refused (409) for an ad with unlicensed music or a draft voice-over.

Rules for edits requested from the studio
1. The user edits this file by hand in the studio. Change only what the request needs; keep every other value
   (including their trims, order and text) exactly as it is.
2. If you change clip lengths or order, everything on output-time lanes (texts, overlays, sfx) after that point
   shifts - move those items by the same delta so they stay attached to their moment.
3. Keep JSON strict and keep `src` paths relative to the job folder (`input/…`, `work/graphics/…`, `work/sfx/…`).
4. Finish with `render_edl.py --stage assemble` (rough cut for the preview). The user presses Render final.

Overlay files: PNG, transparent WebM (VP8/VP9 alpha) and MOV (ProRes 4444) keep transparency; MP4 is opaque.
