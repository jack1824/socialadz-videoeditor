# Eval template-magic-school - PASS

2026-12-16T01:55:04+05:30 | commit 17801e0 (lane/evals-brand) | job 20261215-015504-ca69 (done) | wall 52.2 s | Claude $0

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
| qc.shots_vs_plan | pass | 1 | 1 | 1 |
| length | pass | 15 | [14.9,15.1] | - |
| frame | pass | [1080,1920] | [1080,1920] | - |
| platform | pass | reels | reels | - |
| cost | pass | 0 | <= 0 | 0 |
| duration | pass | 52.2 | <= 1.5x baseline | 42.2 |
| denials | pass | 0 | <= 0 | 0 |
| skills_per_session | skip | - | <= 8 | - |
| output_bytes | pass | 8033773 | <= 60000000 | 8033773 |
| video_bitrate | pass | 4.08 | <= 12 | 4.28 |
| claude_free | pass | {"sessions":0,"cost_usd":0.0} | {"sessions":0,"cost_usd":0} | - |

| task | measure | baseline | now | change |
|---|---|---|---|---|
| T01 | most skills loaded by one Claude session | 0 | - | - |
| T02 | policy denials in the whole job | 0 | 0 | 0 |
| T04 | final.mp4 bytes | 8033773 | 8033773 | +0.0% |
| T05 | Claude cost of rendering (baseline: render stage; now: finish) | - | 0 | - |
| T05 | rendering + repair Claude cost | - | 0 | - |
| all | Claude cost of the whole job | 0 | 0 | 0 |
| T07 | QC shot count (baseline: detected by QC v1; now: from the timeline) | 1 | 1 | +0.0% |

Gates approved: approval (200)
