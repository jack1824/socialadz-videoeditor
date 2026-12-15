---
name: analyze-reference
description: Download and measure a reference video or reference photos (cuts, shot lengths, BPM, beat alignment, motion, flashes, loudness, colour) and write the style_profile.json schema. Use when analysing a reference edit style.
---

# Analyze a reference

Run from the repo root; `<job>` = the job folder path given in the task.

## 1. Get the reference (skip if `<job>/reference/` already has a file)
Job sessions cannot run `tools/fetch_reference.py` or `yt-dlp` (no network: the orchestrator fetches the reference in
`prepare`, and the analyze stage starts with it in `<job>/reference/`). The fetch below is for interactive sessions.
```bash
<python> tools/fetch_reference.py --url "<link>" --out <job>/reference
```
yt-dlp handles YouTube/Shorts, Instagram Reels, TikTok, X and direct media URLs. Logged-in-only links need
`SF_YTDLP_COOKIES_BROWSER=chrome` (or the user uploads the file in the UI).

## 2. Measure
```bash
<python> tools/analyze_reference.py --input <job>/reference/<file> --out <job>/analysis [--transcribe]
```
Works on a video, one image, or a folder of images. Writes `analysis/metrics.json`, `ref_contact_sheet.jpg`
(one frame per shot, labelled `#shot start d=duration`), `ref_hook_sheet.jpg` (every 0.5 s of the first 3 s) and
`ref_frames/`.

Key fields in metrics.json:
- `shot_length_stats`: mean/median/p25/p75/min/max, `cuts_per_second`, `first_3s_cuts`, histogram.
- `audio.bpm`, `audio.beat_times`, `audio.biggest_energy_rise_at` (the drop), `audio.energy_curve_0_5s`.
- `cut_beat_alignment.fraction_cuts_on_beat` — ≥0.6 means the editor cuts to the beat.
- `shots[].motion` (mean frame difference; >15 ≈ lots of motion), `shots[].brightness`.
- `flash_frames_at` — white flash transitions.
- `loudness_lufs` — most social edits sit around -14 to -9.
- `color` — Lab mean/std, saturation, warmth (b*), tint (a*), contrast (L std), black/white points.

## 3. Write `<job>/analysis/style_profile.json` (exact schema)
```json
{
  "summary": "one paragraph in plain words",
  "format": {"aspect": "9:16", "width": 1080, "height": 1920, "fps": 30, "reference_duration_s": 23.4},
  "pacing": {
    "mean_shot_s": 0.82, "median_shot_s": 0.7, "p25_s": 0.5, "p75_s": 1.1,
    "hook": "first 3 s: 5 cuts of ~0.4 s, then settles to ~0.9 s",
    "cuts_on_beat": true, "beat_division": "every beat | every 2 beats | free",
    "speed_ramps": false, "structure": ["hook", "build", "drop at 8.5 s", "outro"]
  },
  "transitions": {"default": "cut", "others": [{"type": "flash", "when": "on the drop and section changes", "share": 0.1}]},
  "camera_motion": {"punch_in": {"from": 1.0, "to": 1.12, "share_of_shots": 0.5}, "shake": false, "notes": ""},
  "framing": {"subject": "talking head centred, b-roll full frame", "talking_head_share": 0.4},
  "color": {"description": "warm highlights, teal shadows, high contrast, slight matte", "lut_strength": 0.8,
            "look": {"contrast": 1.08, "saturation": 1.1, "brightness": 0.0, "gamma": 1.0, "vignette": false, "grain": 0, "sharpen": 0}},
  "captions": {"present": true, "style": {"font": "Montserrat ExtraBold", "size": 0.055, "uppercase": true, "primary": "#FFFFFF",
               "highlight": "#FFE14D", "outline": 6, "y": 0.70, "max_words": 3, "mode": "highlight", "animation": "pop"}},
  "text_overlays": [{"role": "hook title", "y": 0.18, "size_fraction": 0.05, "style": "white, black stroke", "duration_s": 1.5}],
  "audio": {"music": "upbeat electronic ~120 BPM", "voice": "voice-over throughout", "sfx": "whoosh on transitions", "target_lufs": -14},
  "do": ["cut on beats", "punch-in on emphasis words"],
  "dont": ["no crossfades", "no long static shots > 2 s"],
  "unknown": ["font name is a best guess"]
}
```
Use `null` for anything you could not determine. For photo references, fill `format` (aspect), `color` and
`summary`/`do`/`dont`; leave pacing/transitions/audio `null`.
