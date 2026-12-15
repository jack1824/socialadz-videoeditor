# Evals

Frozen jobs and the numbers every change is measured against (T00), and the harness that re-runs them end to end
through the HTTP API and grades them (T24).

## Layout

```
evals/
  run.py                  the harness: create the job through the API, approve every gate, collect, grade, report
  graders.py              deterministic graders (QC v2 checks, cost/time vs baseline, denials, skills, bytes, ...)
  metrics.py              extract comparable metrics from any job folder (read-only)
  baseline/<case>.json    frozen numbers for a case (from metrics.py + audit extras)
  cases/<case>/case.json  the case: job (type, brief, options, template props), inputs, expectations, estimate
  cases/<case>/           gym-01 also keeps the frozen job: job.json, plan/, qc/qc_report.json, logs/events.jsonl
  reports/<date>/         <case>.json (everything collected + grades) and <case>.md (short table); logs/ is ignored
```

`cases/<case>/input/` holds the user's footage on this machine only. It is never committed (see `.gitignore`).
Synthetic cases generate their inputs with ffmpeg test patterns under `workspace/zz-test-evals-fixtures/` (deleted
after the run).

## Running

```
export PATH="$PWD/bin:$PATH"
.venv/bin/python evals/run.py --list                                  # cases, Claude or not, estimate
.venv/bin/python evals/run.py --case template-magic-school --case studio-only   # $0 cases: no --yes needed
.venv/bin/python evals/run.py --case gym-01 --dry-run                 # estimate only, starts nothing
.venv/bin/python evals/run.py --case gym-01 --yes --job-name gym-eval-1   # costs Claude usage; keeps the job
```

- The harness starts its own server on port 4796 (`--port`; never 4777) with `SF_BUDGET_JOB` = the per-job cap, or
  uses a running one with `--base-url http://127.0.0.1:<port>` (`--jobs-dir` if that server's `workspace/jobs` is
  elsewhere).
- A case that makes Claude calls prints its estimate and runs only with `--yes`. Template and "Open studio now" cases
  (`"claude": false`) never call Claude and run without it; their `claude_free` grader fails if a session appears.
- Gates: whenever the job's status starts with `awaiting` the harness calls the approve route for that gate. Routes
  are read from `orchestrator/*.mjs` (`app.post("/api/jobs/:id/...approve...")`): a route naming the gate
  (`.../brief/approve`, `.../approve-brief`), else one with `:gate`, else `/api/jobs/:id/approve`. Unknown gate or
  stage names use the generic route. Auto-approval is allowed for eval runs only (user decision Q11). The video flow
  (T05/T06/T09) waits at the footage gate (`awaiting_approval`, stage `preflight`) when preflight has warnings (gym-01
  does) and at the plan/rough-cut gate (stage `approval`); both are approved. `--preflight-gate off` skips the
  footage gate instead (`SF_PREFLIGHT_GATE=off` for the harness's server + job option `preflight_gate: false`, which
  also works with `--base-url`). `--critic off` starts the server with `SF_CRITIC=off` (no Claude review after QC).
- Stops (reported, never silent): `cost_cap` (the job's `cost_usd` passed the cap, default $6 = Q2; the job is
  cancelled), `cost_forecast` (before approving a gate: spend + the expected cost of the stages still to come from
  `case.forecast_usd` > cap; the job is left waiting; `--no-forecast` turns this off), `timeout` (`case.timeout_s`,
  else 3600 s / 900 s; cancelled), `approve_failed`, `too_many_gates`, `inputs`, `create_failed`, `server`.
  `--max-total-usd` stops starting new cases once the run has spent that much.
- QC: when the pipeline left no `qc/qc_report.json` newer than the output (template and studio jobs never run QC),
  the harness runs `tools/qc.py` itself (deterministic, $0; `--no-qc` to skip).
- The job is deleted afterwards unless `--keep-job` or `--job-name <id>` (renames the kept job folder to that id so
  it can be opened in the studio later). `--save-baseline` writes `baseline/<case>.json` from a passing run.
- Exit code: 0 all passed, 1 a case failed or was stopped, 2 a Claude case was skipped for lack of `--yes`.

## What a report holds

`reports/<date>/<case>.json`: the case spec, git commit, server, job (id, status, error), gates approved (gate,
endpoint, HTTP code, time, spend before), stage wall times, usage per stage (job.json `usage[]`, T03), sessions
(model, effort, skills and plugin skills loaded, agents, MCP servers), denials (total, per stage, first 20),
tool counts (Skill calls, render_edl runs), outputs (bytes, MB, duration, size, fps, video Mbps), the platform
profile (file cap, bitrate cap), the QC summary (`metrics.qc_summary`: v2 checks, shots planned vs detected, file MB,
video Mbps), the grades, the verdict (pass / fail / incomplete) and `improvements`: the backlog's numbers next to the
baseline (T01 skills per session, T02 denials, T04 bytes, T05 render-stage cost, total cost, T07 QC shots).

## Graders (`graders.py`)

status, qc_passed + one `qc.<check>` per QC v2 hard check, qc.shots_vs_plan, length (`expect.length_s`), frame,
platform, captions, cost (<= `expect.max_cost_usd`, default the $6 cap; per stage vs baseline: warn), duration (warn
when 1.5x slower than the baseline; fail past `expect.max_wall_seconds`), denials (<= `expect.denials_max`),
skills_per_session (<= 8) + plugin_skills (0), output_bytes (<= the profile's file cap and `expect.output_bytes_max`),
video_bitrate (<= the profile's cap), render_cost (Claude cost of the stages render/fix/finish =
`expect.render_stage_cost_usd`, 0 after T05; a `repair` run is shown in the note and in `render_plus_repair_usd`), claude_free
(`claude: false` cases), rubric (`--rubric`: the T13 critic is not built; always UNKNOWN, never a pass).

## Cases

| Case | Claude | Inputs | What it guards |
|---|---|---|---|
| gym-01 | yes (~$3.60) | the user's gym clips (input/, local only) | T01/T02/T04/T05/T07 numbers vs the frozen run |
| template-magic-school | no ($0) | none | template jobs stay local, byte-stable, inside the caps |
| template-end-card | no ($0) | none | brand-aware template (T10): empty props pass the server, brand kit fills them |
| studio-only | no ($0) | 2 generated clips + 1 photo | "Open studio now" + Render final stay local and working |
| talking-head-01 | yes (~$4) | user-supplied speech recording | captions, reading speed, cleanup (T16, T17) |
| landscape-to-vertical-01 | yes (~$3.50) | 2 generated 16:9 clips (or real ones) | reframing to 9:16, no bars |
| photos-only-01 | yes (~$3) | 5 generated stills (or real photos) | stills-only edits, mixed photo sizes |

Add a case whenever a real job fails: copy its inputs under `cases/<case>/input/` (local only) and write `case.json`.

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
