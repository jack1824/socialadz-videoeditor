---
name: plan-edit
description: Schema and rules for plan/edit_plan.json - the renderable edit decision list (clips, in/out, speed, zoom, reframe, transitions, grade, look, music, captions, text). Use when writing or changing an edit plan.
---

# Write `plan/edit_plan.json`

All paths inside the plan are relative to the job folder; commands run from the repo root with `<job>` = job folder. Times are seconds. Strict JSON.

```json
{
  "output": {"width": 1080, "height": 1920, "fps": 30, "path": "output/final.mp4", "crf": 18, "preset": "veryfast",
             "platform": "reels_ad"},
  "clips": [
    {"src": "input/talk.mp4", "in": 12.40, "out": 13.10, "note": "hook: strongest line",
     "speed": 1.0, "focus_x": 0.45, "focus_y": 0.5,
     "zoom": {"from": 1.0, "to": 1.12}, "flash": false, "mute": false, "gain_db": 0, "stabilise": false,
     "transition_in": {"type": "cut"}},
    {"src": "input/photo.jpg", "duration": 0.8, "zoom": {"from": 1.08, "to": 1.0},
     "transition_in": {"type": "fade", "dur": 0.2}}
  ],
  "grade": {"lut": "analysis/grade.cube"},
  "look": {"contrast": 1.06, "saturation": 1.1, "brightness": 0.0, "gamma": 1.0, "vignette": false, "grain": 0, "sharpen": 0},
  "audio": {"music": "input/song.mp3", "music_start": 31.0, "music_gain_db": -4, "keep_clip_audio": true,
            "clip_audio_gain_db": 0, "voice_chain": "light", "ducking": "auto", "duck_db": 10,
            "fade_out": 0.8, "target_lufs": -14},
  "captions": {"enabled": true, "style": {"highlight": "#FFE14D", "max_words": 3}},
  "texts": [{"text": "I tried this for 30 days", "start": 0.0, "end": 1.6, "size": 84, "color": "white", "box": false}],
  "overlays": [{"src": "work/graphics/hook.webm", "start": 0.0, "end": 1.8, "x": 0.5, "y": 0.25, "width": 0.86, "opacity": 1, "fade": 0.15}],
  "sfx": [{"src": "work/sfx/whoosh_short.wav", "start": 2.35, "gain_db": -6}]
}
```

Field notes
- `output.platform` (optional) = a profile id from `data/platforms.json` (`reels`, `reels_ad`, `shorts`, `shorts_ad`,
  `tiktok`, `tiktok_ad`, `generic`). Leave it out to use the job's choice (job.json `options.platform` + `options.ad`,
  default `reels`). The profile sets the safe zone, the default text/caption positions, the bitrate cap and the
  file-size limit QC checks (platform-profiles skill; `<python> tools/platforms.py --job <job>` prints them).
- `output.max_bitrate_mbps` caps the exported video bitrate (x264 CRF plus `-maxrate`/`-bufsize`); leave it out for the
  profile's cap (12 at up to 30 fps, 16 above). `0` = no cap (archive masters only, never for upload). `crf` still sets quality.
- Video clips need `in` + `out` (source seconds, `out` > `in`, inside the clip). Stills need `duration`.
- Output duration of a clip = (out − in) / speed. Transitions overlap neighbours by `dur`.
- `transition_in.type`: `cut` or any ffmpeg xfade name: `fade, fadeblack, fadewhite, dissolve, wipeleft/right/up/down,
  slideleft/right/up/down, smoothleft/right/up/down, zoomin, circleopen, circleclose, radial, hblur, pixelize, squeezeh, squeezev,
  coverleft/right, revealleft/right`. A "whip pan" ≈ `smoothleft` 0.15–0.2 s. A "zoom transition" ≈ `zoomin` 0.2 s.
- J/L cuts: `audio_lead: 0.4` = this clip's sound starts 0.4 s before its picture (J-cut: hear the next scene
  first); `audio_tail: 0.3` = this clip's sound runs 0.3 s over the next clip's picture (L-cut). The audio edit moves,
  the picture and the total length do not; edits get a 20 ms crossfade. Needs source sound before `in` (J) or after
  `out` (L), else silence fills the gap (assemble notes it). Not on speed-ramped clips.
- `speed_ramp: [{"t": 0, "speed": 1}, {"t": 0.8, "speed": 3}]` = speed changes smoothly through the clip (`t` =
  seconds into the clip's source range, linear between points, held after the last); replaces `speed`. Rendered as
  10 constant-speed steps per change with matching sound tempo; the clip's length is the integral of 1/speed
  (`work/timeline.json` shows it). `ramp_blur: true` blends frames on steps faster than 1.5x (motion-blur look).
  Typical: a 1 -> 3x ramp into a cut, or 3 -> 1x landing on the action.
- `interpolate: true` on a slow-motion clip (`speed` < 1, at most 3 s long) makes real in-between frames
  (`minterpolate`; slow on CPU, can warp fast motion). Without it slow motion repeats frames.
- `flash: true` = white flash into the clip (0.12 s). Use where the reference has `flash_frames_at`.
- `zoom` = smooth punch-in/out across the clip (1.0 = no zoom). Fast "punch" on an emphasis word: a short clip with from 1.0 → to 1.15.
- `focus_x/focus_y` (0..1) choose the crop window when aspect changes (0 = left/top). Aim at the subject you saw.
- `zoom.x/zoom.y` (0..1, default 0.5) anchor a zoom/punch-in: `x` 0.2 keeps the left of the frame and crops more from the
  right (use it to push an edge distraction out of a punch-in; `focus_x` does not move a zoom).
- Subject finding (Apple Vision, local, about 1.3 s per 10 s of 1080p): `<python> tools/find_subject.py --job <job>
  --write-plan` checks every clip whose shape differs from the output and writes `focus_x/focus_y` for a still subject
  or `focus_path` for a moving one (`focus_from: "find_subject"`; the old plan is kept as
  `plan/edit_plan.before_subjects.json`). Run it before setting focus by eye; adjust only what looks wrong on stills.
- `focus_path: [{"t": 12.4, "x": 0.31, "y": 0.42}, ...]` = where the subject is, per SOURCE second (x/y fractions of
  the source frame, 0,0 top-left). The crop follows it (linear between points) and keeps the subject centred as far as
  the frame allows; it replaces `focus_x/focus_y` for that clip.
- HDR clips (HLG / PQ, iPhone HDR) are converted to SDR BT.709 automatically before the clip chain and the grade
  (zscale + Mobius tone curve, reference white 203 cd/m²); nothing to set. Highlights above white are rolled off.
- `input_lut` (optional, video clips): a camera's conversion `.cube` applied first, for **log** footage (Apple Log,
  S-Log...), which is never guessed: preflight and `assemble` flag it, and the user must supply the maker's LUT
  (e.g. Apple's Apple Log to Rec.709 LUT). With `input_lut` set, HDR tone-mapping is skipped for that clip.
- `stabilise: true` (opt-in, video clips only; `stabilize` also accepted) = FFmpeg `deshake` before the reframe, then a
  3% crop-in. Use it only on visibly shaky hand-held shots. Trade-offs: it removes **translation only** (no rotation,
  no rolling-shutter wobble); the crop-in costs about 3% of the frame and a little sharpness (more upscaling on small
  sources); shifts bigger than the crop can show mirrored edges for a few frames; it slows that clip's render. Object
  form for strong shake: `{"shift": 48, "crop": 0.06}` (search range 4-64 source px, crop 0-0.2). Slow deliberate
  moves mostly survive; fast whip pans can be damped. For gimbal-grade stabilisation the user can run
  Gyroflow (free, gyro data from the phone) on the source before importing; it is not bundled.
- `mute: true` drops that clip's own audio; `keep_clip_audio:false` drops all clip audio (music only).
- `music_start` = where in the song the edit starts (start at the drop if the reference opens on high energy).
- `clip_audio_gain_db` applies to the clip sound with or without music (it sets the clip sound against SFX too).
- `voice_chain`: `off` (default) | `light` | `strong` = clean-up of the clip sound for speech, FFmpeg only: high-pass
  (80/90 Hz), FFT denoise that learns the noise from the longest pause between words, de-esser, gentle compression
  just above the measured speech level. Use `light` for talking heads and voice-overs recorded on a phone, `strong`
  for noisy rooms (more denoise, can sound processed). Skipped automatically when no speech is found. Never on music
  or ambience-only clips (it would eat the sound).
- `voiceover`: `{"src": "work/vo_draft.wav", "draft": true, "start": 0, "gain_db": 0, "voice": "af_heart", "engine":
  "kokoro"}` = a voice-over track mixed into the bed from `start` (output seconds), before SFX and loudness. Its sidecar
  (`<src without .wav>.json`, lines with start/end, written by `tools/draft_vo.py`) tells the renderer where the voice
  speaks, so `ducking: auto` lowers the music under each line. `draft: true` = the Kokoro draft voice: for timing only;
  an ad cannot be exported with it until the user confirms (rights check). A recorded voice uses the same field with
  `draft: false`.
- `ducking`: `auto` (default) | `timeline` | `sidechain` | `off`. `timeline` lowers the music by `duck_db` (default 10)
  only while someone speaks: from 150 ms before the first word, held through gaps under 0.4 s (no pumping between
  words), back up over 0.6 s. Speech comes from `work/transcript.json` (captions) or Silero VAD on the cut. `auto` =
  timeline when speech regions are known, no ducking when there is no speech, the old sidechain compressor when they
  cannot be measured. `sidechain` ducks under any clip sound. `duck_music_under_speech: false` still means `off`.
- `texts[].y` and `captions.style.y` are the vertical centre as a fraction of height. Leave them out for the profile
  defaults (texts: middle of the upper third of the safe zone; captions: middle of its lower third). Any value you set
  must keep the whole text inside the profile's safe zone; finish and stills list `safe_zone_warnings`.
- `texts[].behind_subject` / `overlays[].behind_subject`: `true` puts that element BEHIND the person (Apple Vision person
  mask of the cut; people only; each marked time range under 5 s, else it is drawn on top and finish says why).
- `overlays` = GRAPHICS track (motion-graphics skill): output-time `start/end`, centre `x/y`, `width` as a fraction of frame width.
  Text and logos inside a graphic stay inside the profile's safe zone; full-frame effects (width ≥ 0.95) are exempt.
  PNG / alpha WebM / ProRes 4444 keep transparency. Drawn above the grade, below text and captions.
- Brand kit (`brand/brand.json`, brand-kit skill; `"brand": false` at the top level ignores it for this plan):
  caption style defaults (under `captions.style`), `audio.target_lufs` default (`loudness_lufs`), and a logo bug when
  the brand has a PNG/WebP logo: drawn for the whole video at `logo.placement` inside the profile's safe zone.
  `"logo": false` turns it off; `"logo": {"placement": "top-left", "start": 0, "end": 3, "max_width": 0.1}`
  overrides it for this plan (placements: top-left, top-right, bottom-left, bottom-right, center).
- `sfx` = sound effects (sound-design skill): output-time `start`, `gain_db`; mixed before loudness normalisation.

Export (`tools/export_versions.py`, no Claude; the studio's export runs it)
- `versions: [{"name": "square", "platform": "reels", "aspect": "1:1", "overrides": {"clips": {"2": {"focus_x": 0.3}},
  "texts": {"0": {"y": 0.3}}}}]` = extra renders from this plan (aspects 9:16, 1:1, 16:9, 4:5): each gets its frame
  size, its platform profile (safe zone, caption position, bitrate cap), captions re-wrapped from the same words, focus
  from `analysis/subjects.json` when find_subject set it, then the overrides. Output `output/versions/<name>.mp4`.
- `cover: {"t": 1.7}` = the frame used for `output/cover.jpg` (default: 0.5 s into the hook text).
- Variants for A/B tests change exactly ONE of: hook text (first text), CTA (the text with `"role": "cta"`, else the
  last), first clip, cover. They live in `plan/variants/<name>.json`, listed in `plan/variants.json`.
- Give the CTA text `"role": "cta"` so variants and the checklist find it.

Mapping a style to the user's footage
1. Target length L (job option → reference duration → usable footage). Number of shots ≈ L / reference mean shot.
2. Draw shot lengths from the reference distribution: the hook (first ~3 s) uses the reference's first-3 s cadence.
3. Beat sync (reference `cut_beat_alignment.fraction_cuts_on_beat` ≥ 0.6 and music given):
   `<python> tools/beats.py --audio <job>/input/<song> --out <job>/analysis/music_beats.json --start <music_start>`; place cut
   points (cumulative output time) on `beats` or `every_2_beats` matching the reference's division; set each clip's
   length to the gap between consecutive cut points (adjust `out` = `in` + gap × speed). Put the strongest shot on `drop_at`.
4. Choose the most active segments (`segments[].motion`) for high-energy parts and calmer ones for builds; avoid
   reusing the same source moment twice unless the footage is short.
5. Talking-head/voice: keep phrases whole (use transcript word times), then cover jump cuts with punch-ins like the reference.
6. Effects at the reference's frequency (e.g. punch-in on ~50% of shots, flash only on drops). Restraint matters.

After writing, sanity-check sums (total output length ≈ target ± 0.5 s), then run
`<python> tools/validate_plan.py --job <job>` and fix every error (it also returns the output `timeline`). Job plan stages
never run render_edl.py; the orchestrator renders the rough cut, stills and animatic. Ask for a motion or sound pass in
`plan/passes.json` (`{"motion": "...", "sound": "..."}`).
