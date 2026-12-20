---
name: render-edit
description: Render plan/edit_plan.json to a finished video with tools/render_edl.py - stages, still previews, and fixing render errors. Use when rendering or re-rendering an edit.
---

# Render an edit plan

In jobs, render_edl.py is run by the orchestrator (rough cut after planning, finish after approval); plan, motion,
sound and repair sessions are refused it. A repair session fixes the plan or inputs; the orchestrator re-runs the render.

Run from the repo root. `<job>` = the job folder path given in the task (e.g. `workspace/jobs/20261213-ab12`):

| Command | Result |
|---|---|
| `<python> tools/render_edl.py --job <job> --stage assemble` | `work/seg_*.mp4`, `work/assembled.mp4`, `work/timeline.json` (start time of each clip in the output); reports `hdr_clips` (tone-mapped to SDR), `log_clips` + `warnings` (log needs `clips[].input_lut`), `stabilised_clips` |
| `... --stage captions [--retranscribe]` | `work/captions.ass` + `work/captions.srt` from `work/transcript.json` (transcribed with faster-whisper only when missing or made for another cut; word fixes are kept; social-captions skill). Skipped if captions are disabled |
| `... --stage stills --times 0.4,2.1,5.0 [--guides]` | `work/stills/stills_sheet.jpg` — the finished look (grade, look, texts, captions) at those output times, no full encode; `--guides` draws the platform safe zone in red |
| `... --stage finish` | `output/...mp4` — grade, look, overlay graphics, texts, captions, music mix + ducking, SFX, loudness normalisation |
| `... --stage all` | assemble → captions → finish |

The finished file is H.264 High, yuv420p, a closed 2 s GOP, AAC 48 kHz, `+faststart`, at CRF `output.crf` with the video
bitrate capped at `output.max_bitrate_mbps` (default: the platform profile's cap, 12 Mbps up to 30 fps, 16 above).
`finish` returns `file` (`bytes`, `mb`, `avg_mbps`, `video_mbps`, `max_bitrate_mbps`, `encode_s`, codecs), `platform`
(profile id, `issues` against its limits, `notes`), `safe_zone_warnings` (texts/captions/overlays estimated outside the
profile's safe zone), `brand` (name, logo drawn, loudness target and where it came from; null without a brand), `audio` (voice chain used and its noise sample / compressor threshold, `ducking` mode,
`speech_source` transcript|vad (+voiceover), `speech_segments`, `voiceover` {src, draft, lines, ducks_music}, `voice_to_music_db` = voice minus music during speech (aim for
about 10-20 dB under talk), `music_drop_in_speech_db` = the bed's measured drop) and `warnings` (all of the above plus
file over 100 MB, video bitrate over the cap). Report the size
and bitrate to the user; never re-encode the output by hand to shrink it. Profiles: platform-profiles skill.

`--plan <file>` renders another plan of the same job and `--workdir work/versions/<name>` keeps its working files apart
(`tools/export_versions.py` uses both for platform versions and variants; the master's `work/` is never touched).

Workflow: assemble once → stills → adjust `look`/`texts`/`captions.style`/`focus_x` → stills again → finish once.
Changing only look/texts/audio needs `finish` only; caption style or words need `captions` + `finish` (no new
transcription). Changing clips needs `assemble` again (and a new transcript, unless the old one has word fixes).

Errors and fixes
- `source not found` → fix `src` path (relative to the job folder).
- `non-positive duration` → `out` must be > `in`; check against `footage_index.json` durations.
- Output shorter than expected → transitions overlap neighbours by `dur`; add time to the clips.
- `finish failed ... lut3d` → the `.cube` path is wrong or missing; build it (color-match skill) or remove `grade.lut`.
- `ass`/`subtitles` errors → run `--stage captions` first or disable captions.
- A caption word is wrong → fix it in `work/transcript.json` with `make_captions.py --edit` (social-captions skill), then
  `--stage captions` + `--stage finish`; never re-transcribe to fix one word. `finish` writes `output/captions.srt`.
- Text missing → check `start`/`end` against output time (see `<job>/work/timeline.json`), not source time.
- `warnings` says the file is over 100 MB or over the cap → check `output.max_bitrate_mbps` in the plan (0 or a big
  number disables the cap). Grain and sharpen on low-resolution footage use up bitrate without adding detail.
- Music too loud under speech (`voice_to_music_db` under about 8) → raise `duck_db` (12-15) or lower `music_gain_db`;
  keep `ducking: auto`. Music pumping → use `ducking: timeline` (needs speech regions), not `sidechain`.
- Hiss or room noise in a talking head → `voice_chain: light` (or `strong`); finish reports where it learned the noise.
- `ffmpeg ran longer than its ... s limit` → every FFmpeg call is guarded (tools/common.py run_ff): killed after
  `SF_FFMPEG_TIMEOUT` (default 1800 s, or 20 x the output length; ffprobe `SF_FFPROBE_TIMEOUT` 120 s), and each output is
  capped at the planned length + 5 s or `SF_FFMPEG_MAX_SECONDS` (3600) and `SF_FFMPEG_MAX_BYTES` (8 GB). A slow machine
  or very long edit: raise the env var; never bypass the guard with a hand-typed ffmpeg.
