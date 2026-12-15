# Evals

Frozen jobs and the numbers every change is measured against (T00). The harness that re-runs them is T24.

## Layout

```
evals/
  metrics.py              extract comparable metrics from any job folder (read-only)
  baseline/<case>.json    frozen numbers for a case (from metrics.py + audit extras)
  cases/<case>/           job.json, plan/, qc/qc_report.json, logs/events.jsonl  (input/ and output/ are git-ignored)
```

`cases/<case>/input/` holds the user's footage on this machine only. It is never committed (see `.gitignore`).

## gym-01 (frozen 2026-12-16)

Source: `workspace/jobs/20261214-230417-1b37` (brief "gym", 30 s, no reference, captions on). Three WhatsApp clips at
478x850 / 60 fps (7.30 + 6.15 + 8.01 = 21.46 s) and two photos.

| Measure | Baseline | Where it comes from |
|---|---|---|
| Plan stage cost / turns / time | $2.93 / 9 / 723 s (749 s wall) | `result` event of stage `plan`: `cost_usd`, `turns`, `duration_ms` |
| Render stage cost / turns / time | $0.65 / 4 / 107 s | `result` event of stage `render` |
| Review stage | cancelled after 44 s | `cancelled` event |
| Skills / agents loaded per session | 87 / 13 | `session` event: length of `skills`, `agents` |
| `Skill` tool calls | 0 | `tool` events with `name == "Skill"` |
| Policy denials | 17 (plan 15, render 1, review 1) | `denied` events per stage |
| `render_edl.py` runs | 13 | `tool` events: Bash with `tools/render_edl.py --job` in `detail` |
| Output | 340,864,247 bytes, 29.78 s, 91.6 Mbps | `ffprobe` of `output/final.mp4` |
| Loudness | -14.0 LUFS | `qc/qc_report.json` `loudness_lufs` |
| QC shots detected vs plan clips | 3 vs 32, `passed: true` | `qc_report.json` `shots.shot_count`; `plan/edit_plan.json` `clips` |

Re-extract at any time:

```
export PATH="$PWD/bin:$PATH"
.venv/bin/python evals/metrics.py --job workspace/jobs/20261214-230417-1b37
```

The audit's plan-stage split (edit-planner 5.2 min, sound-designer 5.7 min) and SFX count (16) came from reading the agent
transcripts; they are recorded under `audit_extras` in the baseline file.

## Targets after the backlog

At most 8 skills per session, under 3 denials, final file under 60 MB, QC shot count equal to the plan's clip count,
render stage cost $0 (no Claude session unless a repair is needed).
