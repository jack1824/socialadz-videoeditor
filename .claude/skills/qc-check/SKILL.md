---
name: qc-check
description: Measure a finished render with tools/qc.py (QC v2) - shots from the timeline, the job's platform profile (size, bitrate, length), loudness and true peak, black/frozen frames, silence, caption reading speed and lines, text and caption ink in the safe zone, reference leaks, reuse and upscaling, plus frames for the critic. Use after rendering.
---

# QC a render (v2)

```bash
<python> tools/qc.py --job <job> [--output output/final.mp4] [--no-detect]
```
No model, deterministic. Writes `<job>/qc/qc_report.json`, `<job>/qc/output_contact_sheet.jpg` (clip midpoints) and
`<job>/qc/critic_frames/` (separate JPGs, long edge 1280: `clip_*` = up to 16 clip midpoints, `hook_*` = 0-3 s every
0.5 s). `--no-detect` skips the quick cut-detection cross-check (shots always come from `work/timeline.json`). Never re-measure what it measured.

## `qc_report.json` (qc_version 2)

`passed` is `true` only when `issues` is empty. Every hard check is in `checks.<name>` = `{passed, detail}`.

v1 fields (kept; agents, `evals/metrics.py` and the UI read them)
| field | meaning |
|---|---|
| `output`, `media` | file path; duration, width, height, fps, has_audio, aspect |
| `loudness_lufs` | integrated loudness of the output |
| `shots` | shot statistics from **`work/timeline.json`** (`shot_count` = planned shots, mean, median, min, max, cuts_per_second, first_3s_cuts, histogram_s) |
| `color` | Lab mean/std, percentiles, saturation, contrast of the critic frames |
| `compare_to_reference` | with a reference: `mean_shot_ratio_out_vs_ref` (1.0 = same pace, >1.2 slower), `delta_E_means` (<6 close, 6-12 noticeable, >12 different), `saturation_ratio`, `contrast_ratio` (~0.85-1.15 match), `reference_contact_sheet` |
| `black_segments` | all detected black stretches `[start, end]` (planned fades included) |
| `long_silences_s` | durations of silences over 1.2 s |
| `issues` / `notes` | hard failures / guidance, plain sentences |
| `output_contact_sheet` | path of the sheet |

v2 fields
| field | meaning |
|---|---|
| `qc_version` | `2` |
| `checks` | `frame_size`, `fps`, `duration` (vs timeline), `timeline_current` (the timeline's clips, sources and lengths still match the plan: else the render is older than the plan), `platform`, `loudness` (within 2.5 LU of target; a note past 1 LU), `true_peak` (<= -1.0 dBTP), `black_frames` (outside planned fades), `freeze_frames` (in video clips; stills and rendered graphics may hold), `not_silent`, `caption_speed` (90th percentile of chunks <= 20 characters/s), `caption_lines` (<= 2), `captions_present`, `safe_zone_text`, `reference_leak`, `pacing` (with a reference: mean shot ratio 0.6-1.6). A check that does not apply is absent |
| `platform` | the job's profile (platform-profiles skill): id, label, resolved_from, safe_zone, safe_rect_px, caption_y, text_y, bitrate_cap_mbps, max_file_mb, duration_s, length_notes, cta_notes |
| `file` | bytes, mb, duration, avg_mbps, video_mbps, audio_kbps, codecs, profile, pix_fmt, audio_rate |
| `timeline` | `source` (`work/timeline.json` or `detected`), `planned_shots`, `plan_clips`, `detected_cuts`, `matched_cuts`, `agreement`, `detector`. Low agreement is a note: detectors miss cuts between similar shots |
| `audio` | integrated_lufs, target_lufs, true_peak_dbtp, lra, silence_segments |
| `freeze_segments` | `[start, end]` of frozen picture (all, before the stills exemption) |
| `captions` | file, events, chunks (karaoke events merged), cps_max, cps_p90, cps_mean, lines_max, first_s, too_fast[], too_many_lines[] (characters = letters, digits, punctuation and the spaces between words) |
| `safe_zone` | profile, rect_px, zone; `text` = texts + captions rendered alone on grey at 10 fps: frames_checked, frames_with_ink, outside_frames, outside[{t, ink_px, ink_y, ink_x}], ink_union_px, passed; `overlays` = the same for graphics narrower than 95% of the frame (a note, not an issue) |
| `reference_leak` | checked, references, closest_frame_similarity (gradient correlation of 33x32 thumbnails, output every 0.5 s vs reference every 0.5 s; >= 0.7 = the same picture; grading and resizing barely change it, crops do), closest_frame {reference, output_t, reference_t}, max_audio_correlation (4 s windows vs the reference audio; >= 0.5 = reused audio, 0.3-0.5 a note), frame_leak, audio_leak, passed |
| `reuse` | clips_reusing_footage, share_reused (of the running time), max_uses, source_seconds_used, unique_source_seconds, reused_clips |
| `upscale` | max, max_with_zoom, clips_over_1_5, per_clip[{clip, source, factor, with_zoom}] |
| `soft` | first_cut_s, first_text_s, longest_shot_s, share_reused, upscale_max, upscale_max_with_zoom |
| `critic_frames`, `hook_frames` | JPG paths for the critic |

## Read the result

- Any `issues` → `passed: false`. Fix through the plan: a platform size/bitrate issue → re-render with the cap
  (`output.max_bitrate_mbps`, never 0 for uploads); captions too fast → more words per chunk or fewer words; text out
  of the safe zone → leave `y` out or move it inside (`tools/platforms.py --job <job>`); a reference leak → remove
  the reference material, always.
- Notes are for judgement and for the user: heavy reuse, upscaling (no grain or sharpen above 1.5x), slow first cut,
  no on-screen text, long shots, silences.
- Then look at `qc/critic_frames/` (not the sheet) for captions, safe zones and framing, and at
  `qc/output_contact_sheet.jpg` next to `analysis/ref_contact_sheet.jpg` for pacing and energy. Numbers alone never
  decide PASS.
