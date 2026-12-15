# Handoff to the implementer (Opus 5.5)

You are implementing the StyleForge audit. Read `workflow-audit.md` (the why and the evidence) and `backlog.json` (28 ordered
tasks with steps and acceptance tests). Also read `HANDOFF.md` in the repo root for the Mac's limits and the user's standing rules.

## What to do first

1. **T00**: freeze the baseline. Copy the real job `workspace/jobs/20261214-230417-1b37` ("gym") into `evals/cases/gym-01/` and
   record its numbers. Don't touch the original job.
2. **Quick wins, in order: T01, T02, T03, T04.** Fewer skills per session, a working permission parser, a pinned model with
   budgets, and a bitrate cap. Each is under a day and can be measured against the baseline right away.
3. **T12, T08, T07**: clean up dead add-ons and licence traps, add platform profiles with one safe-zone source, rebuild QC.
4. **T05, T06, T24**: deterministic rendering and rough cut, then the eval harness so everything after is measured.
5. Then the creative work: T09, T18, T13, T10, T11 (preflight, looks, rubric critic, brand kit, creative brief and gate).
6. Sound and captions: T14, T15, T16, T17. Then T19, T22, and the optional or larger items (T25, T23, T20, T21, T26, T27).

Work one task per commit on a feature branch. Run that task's acceptance tests before moving on. Update `HANDOFF.md` when you stop.

## Ask the user before you start (open questions in audit section 6)

- Q1: remove the 9 dev plugins from the repo's `.claude/settings.json`, or keep them and exclude them per run? (Blocks part of T01.)
- Q2: budget ceiling per job and per stage. (Needed for T03.)
- Q3: which platforms first, and are paid ads in scope? (Shapes T08.)
- Q4 and Q5: brand assets and the music plan. (Needed for T10 and T14.)
- Q6: is the extra brief gate acceptable, or skippable by default? (T11.)

## What NOT to do

- No macOS, Xcode or Command Line Tools updates; no sudo; nothing that must compile. Homebrew cannot build here.
- No paid or generation APIs (Higgsfield, ElevenLabs, Gemini, HeyGen cloud, any image/voice/video generator). Everything renders locally.
- Ask before any single download over 500 MB.
- Don't install Remotion (needs macOS 15), `auto-editor` through Homebrew (would compile), `opencv-contrib-python` 5.1+ (macOS 15 wheels),
  or `mlx-sam` (needs Python 3.14).
- Don't use these for anything published: rembg's default model (paid for commercial use), InsightFace or CoTracker weights
  (non-commercial), Ultralytics YOLO (AGPL), F5-TTS or XTTS voices (non-commercial), macOS `say` voices (personal use), CrisperWhisper weights.
- Don't commit third-party sounds unless they are CC0 with a licence file. Never commit `workspace/`, `bin/`, `.venv`, `.env` or renders.
- Don't auto-download music or scrape other people's reels beyond the existing single-reference analysis.
- Don't delete add-on skills from disk; exclude them from job sessions instead (the user decides about deletion, Q9).
- Don't let agents render: the orchestrator runs `render_edl.py` (T05, T06). Don't let the sound-designer synthesise audio in a job (T14).
- Don't trust an automated critic's score as a gate for taste. Hard checks gate; the critic advises; the user decides.
- Don't change the plan schema without updating `plan-edit`, `timeline-edit`, the studio and `validate_plan.py` together.
- Use `claude-opus-5-5` for every stage that makes creative or editing decisions or edits files, with an explicit effort. Use no
  model for deterministic steps. Verify every Agent SDK option name against the installed SDK version before using it; the audit
  marks the ones that could not be confirmed (Stop-hook callback shape, per-run plugin exclusion).

## How to verify the whole thing at the end

1. `cd orchestrator && node doctor.mjs` says all required pieces are installed.
2. Unit tests pass: `node orchestrator/policy.test.mjs`, `python tools/validate_plan.py` on every eval case.
3. **Re-edit the real job and compare.** Run `python evals/run.py --case gym-01 --yes` (it costs about one job of Claude usage; tell
   the user first). Compare with `evals/baseline/gym-01.json`:

   | Measure | Baseline | Target after the backlog |
   |---|---|---|
   | Skills loaded per session | 87 | 8 or fewer |
   | Policy denials | 17 | under 3 |
   | Claude stages for rendering | 1 ($0.65, 107 s) | 0 on a healthy job |
   | `render_edl.py` runs before approval | about 9 | 2 |
   | Final file size (29.8 s) | 340 MB | under 60 MB |
   | QC shot count vs plan | 3 of 32, passed | 32 of 32, with reuse and upscale notes |
   | Preflight warnings | none | short footage, 2.26x upscale, no music |
   | Brief gaps listed | none | chalk, plates, deadlifts flagged with a shot list |
   | Loudness | -14.0 LUFS | -14 +/- 1 LUFS, true peak at or below -1 dBTP |

   Plan-stage cost and time should fall; record the numbers rather than assuming a figure.
4. Side-by-side check: play the old `final.mp4` and the new one together. The user scores both on the T13 rubric (hook, message,
   pacing, framing, captions, audio, brand, CTA, brief match). The new edit must be rated equal or better on every dimension;
   record the scores in `evals/reports/`.
5. Template and studio-only jobs still run with no Claude call and identical output (the magic-school render is byte-reproducible
   today: compare frame hashes).
6. Update `HANDOFF.md`, `README.md`, `CLAUDE.md` and the skills that changed. Leave the server stopped.
