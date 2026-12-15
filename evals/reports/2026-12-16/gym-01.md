# Eval gym-01 - FAIL

2026-12-16T02:01:56+05:30 | commit f4b3e6d (feature/research-upgrades) | job 20261215-020156-f65c (done) | wall 203 s | Claude $1.155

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
| qc.shots_vs_plan | pass | 21 | 21 | 3 |
| length | pass | 21.33 | [15,32] | - |
| frame | pass | [1080,1920] | [1080,1920] | - |
| platform | pass | reels | reels | - |
| cost | pass | 1.155 | <= 6 | 3.581 |
| cost_stage.plan | pass | 0.8121 | <= baseline | 2.933 |
| cost_stage.sound | pass | 0.3429 | - | - |
| duration | pass | 203 | <= 1.5x baseline | 830.6 |
| denials | fail | 3 | <= 2 | 17 |
| skills_per_session | pass | 3 | <= 8 | 87 |
| plugin_skills | pass | 0 | 0 | - |
| output_bytes | pass | 16199793 | <= 60000000 | 340864247 |
| video_bitrate | pass | 5.88 | <= 12 | 91.56 |
| render_cost | pass | 0 | 0 | 0.6485 |

| task | measure | baseline | now | change |
|---|---|---|---|---|
| T01 | most skills loaded by one Claude session | 87 | 3 | -96.6% |
| T02 | policy denials in the whole job | 17 | 3 | -82.4% |
| T04 | final.mp4 bytes | 340864247 | 16199793 | -95.2% |
| T05 | Claude cost of rendering (baseline: render stage; now: finish) | 0.6485 | 0 | -100.0% |
| T05 | rendering + repair Claude cost | 0.6485 | 0 | -100.0% |
| all | Claude cost of the whole job | 3.581 | 1.155 | -67.7% |
| T07 | QC shot count (baseline: detected by QC v1; now: from the timeline) | 3 | 21 | +600.0% |

Gates approved: preflight (200), approval (200)
