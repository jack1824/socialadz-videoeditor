# Eval studio-only - PASS

2026-12-16T01:54:34+05:30 | commit 17801e0 (lane/evals-brand) | job 20261215-015438-e521 (done) | wall 12.1 s | Claude $0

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
| qc.shots_vs_plan | pass | 3 | 3 | - |
| length | pass | 7.367 | [6,9] | - |
| frame | pass | [1080,1920] | [1080,1920] | - |
| platform | pass | reels | reels | - |
| cost | pass | 0 | <= 0 | - |
| duration | pass | 12.1 | <= 900 | - |
| denials | pass | 0 | <= 0 | - |
| skills_per_session | skip | - | <= 8 | - |
| output_bytes | pass | 6872081 | <= 60000000 | - |
| video_bitrate | pass | 7.31 | <= 12 | - |
| claude_free | pass | {"sessions":0,"cost_usd":0.0} | {"sessions":0,"cost_usd":0} | - |

Gates approved: approval (200)
