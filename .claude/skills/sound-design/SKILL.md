---
name: sound-design
description: Sound effects and music timing for short-form edits - built-in royalty-free SFX kit (tools/make_sfx.py), placement rules for whooshes, pops, impacts and risers, music start/drop alignment, and level balancing. Use when adding SFX or adjusting audio.
---

# Sound design

Kit: `<python> tools/make_sfx.py --out <job>/work/sfx` →
`whoosh` (0.55 s), `whoosh_short` (0.3 s), `pop`, `click`, `impact`, `riser` (2 s), `swell_down`, `ding`, `glitch`.
Generated from maths - no licence issues. User-supplied SFX in `<job>/input/` take priority.

## Placement (`plan.sfx[] = {src, start, gain_db}`; output seconds from `work/timeline.json`)
| Moment | Sound | Start | Gain |
|---|---|---|---|
| Whip/slide/zoom transition | `whoosh_short` (≤0.3 s xfade) or `whoosh` | transition start − 0.10 | −8 to −4 |
| Text or graphic appears | `pop` or `click` | its `start` | −12 to −8 |
| Drop / flash / big reveal | `impact` | exact moment | −6 to −2 |
| Build into the drop | `riser` | moment − 2.0 | −10 to −6 |
| Number, checkmark, success | `ding` | moment | −12 |
| Glitch/pixelize transition | `glitch` | transition start | −10 |

Rules: match the reference's density (`style_profile.audio.sfx`); if none is described, one SFX per 2–3 cuts at most.
Never two effects within 0.15 s. No SFX under important spoken words unless it's a pop on a caption keyword.

## Music
- `beats.py --start <music_start>` gives `drop_at` (relative to the edit). To land the drop on output time T:
  `music_start_new = music_start + drop_at − T` (≥ 0).
- Talking-head: `music_gain_db` −10 to −6 with `duck_music_under_speech: true`. Music-led montage: −3 to 0, `keep_clip_audio: false` unless clip sound matters.
- `fade_out` 0.5–1.5 s; final loudness is normalised to `target_lufs` (−14 default) in the finish stage.
