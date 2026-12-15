# Lane render-qc (wave 1): T04, T08, T07

Branch `lane/render-qc`, from `feature/research-upgrades` @ 97ba679. Claude job-session budget $0: no sessions started.
Test job: `workspace/zz-test-render-qc-gym/` (git-ignored copy of `workspace/jobs/20261214-230417-1b37`: job.json, input/,
plan/, analysis/, work/sfx; the original was only read). The MacBook was shared with two other lanes during every timing
below (load average 20-60), so wall-clock times are noisy; CPU time (user) is the fairer comparison.

## T04: Cap the export bitrate and check file size

What changed
- `tools/render_edl.py`: `output.max_bitrate_mbps` (default 12 at up to 30 fps, 16 above; `0` = no cap). The final encode
  (`final_video_args`) is CRF + `-maxrate` (0.97 x cap) + `-bufsize` (2 x maxrate) + `vbv-init` scaled with the duration so
  the *average* stays under the cap, `-profile:v high`, `-g fps*2`, `-flags +cgop`, yuv420p, AAC 192k `-ar 48000`,
  `+faststart`. `finish` now returns `file` (bytes, MB, avg/video Mbps, codecs, profile, sample rate, cap, encode seconds)
  and `warnings` (file over 100 MB, video bitrate over the cap).
- `.claude/skills/plan-edit/SKILL.md`, `.claude/skills/render-edit/SKILL.md`: the new field, the encode settings, the
  finish report and what to do with a warning.
- `tests/test_render_bitrate.py` (new): cap defaults, VBV maths (worst-case average <= cap for 6.7-600 s), encoder args,
  plan default, and a real 8 s render of incompressible noise at a 1 Mbps cap (video <= 1 Mbps, H.264 High, yuv420p,
  AAC 48 kHz, moov before mdat, keyframes <= 2 s apart).

Acceptance (gym plan, same plan, same assembled.mp4; `render_edl.py --job workspace/zz-test-render-qc-gym --stage finish`)

| | before (main @ 97ba679) | after (T04) |
|---|---|---|
| final.mp4 bytes | 340,864,247 (reproduced byte-for-byte) | 43,424,507 |
| average video bitrate | 91.45 Mbps | 11.51 Mbps (cap 12) |
| whole-file average | 91.6 Mbps | 11.66 Mbps |
| finish stage wall / user CPU | 271.8 s / 287.2 s | 254.2 s / 217.0 s |
| assemble stage (unchanged by T04) | 228.3 s wall | same |
| loudness / true peak | -14.0 LUFS / -1.4 dBTP | -14.0 LUFS / -1.4 dBTP |

- ffprobe: `h264 High`, `yuv420p`, `30/1`, `aac` 48000 Hz; top-level boxes `ftyp, moov, free, mdat` (moov first);
  keyframes at most 2 s apart (0, 0.3, 1.37, 3.33, ... 28.77).
- Under 60 MB: yes (43.4 MB). Average video bitrate at or below the cap: yes (11.51 <= 12).
- `scripts/check.sh`: passes (see the commit).

Deviations
- The triple encode (segments CRF 16 -> assembled CRF 16 -> final) is unchanged: T04's steps don't ask for it and the audit
  files it as "later". Follow-up idea for the render lane: build the finish graph from the segments + concat instead of
  re-encoding `assembled.mp4`, or write the intermediates with `-crf 0 -preset ultrafast` if disk allows.
- `vbv-init` scaling is an addition: without it a video that sits at the cap for its whole length averages up to
  `0.9 x bufsize / duration` over the cap (x264 starts with a 90% full buffer), which would break "average at or below
  the cap" for short videos.
