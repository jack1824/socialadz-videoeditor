# Eval studio-only - PASS

2026-12-16T01:55:58+05:30 | commit 17801e0 (lane/evals-brand) | job 20261215-015603-53cf (done) | wall 12.1 s | Claude $0

| grader | status | value | expected | baseline |
|---|---|---|---|---|
| status | pass | done | done | - |
| qc_passed | pass | True | True | - |
| qc.black_frames | pass | True | True | - |
| qc.duration | pass | True | True | - |
| qc.fps | pass | True | True | - |
| qc.frame_size | pass | True | True | - |
| qc.freeze_frames | pass | True | True | - |
| qc.loudness | pass | True | True | - |
| qc.not_silent | pass | True | True | - |
| qc.platform | pass | True | True | - |
| qc.timeline_current | pass | True | True | - |
| qc.true_peak | pass | True | True | - |
| qc.shots_vs_plan | pass | 3 | 3 | 3 |
| length | pass | 7.367 | [6,9] | - |
| frame | pass | [1080,1920] | [1080,1920] | - |
| platform | pass | reels | reels | - |
| cost | pass | 0 | <= 0 | 0 |
| duration | pass | 12.1 | <= 1.5x baseline | 12.1 |
| denials | pass | 0 | <= 0 | 0 |
| skills_per_session | skip | - | <= 8 | - |
| output_bytes | pass | 6868234 | <= 60000000 | 6872081 |
| video_bitrate | pass | 7.3 | <= 12 | 7.46 |
| claude_free | pass | {"sessions":0,"cost_usd":0.0} | {"sessions":0,"cost_usd":0} | - |

| task | measure | baseline | now | change |
|---|---|---|---|---|
| T01 | most skills loaded by one Claude session | 0 | - | - |
| T02 | policy denials in the whole job | 0 | 0 | 0 |
| T04 | final.mp4 bytes | 6872081 | 6868234 | -0.1% |
| T05 | Claude cost of rendering (baseline: render stage; now: finish) | - | 0 | - |
| T05 | rendering + repair Claude cost | - | 0 | - |
| all | Claude cost of the whole job | 0 | 0 | 0 |
| T07 | QC shot count (baseline: detected by QC v1; now: from the timeline) | 3 | 3 | +0.0% |

Gates approved: approval (200)
