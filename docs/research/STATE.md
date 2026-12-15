# Research state

Last updated: 2026-12-15.

## Status

| Item | State |
|---|---|
| Repo map (stages, agents, skills, tools, models) | Done: `workflow-audit.md` section 2 |
| Web research, 7 lenses | Done: content, brand, editor, director, VFX/motion, SFX/sound, AI workflow |
| Findings with scores | Done: `workflow-audit.md` section 3 |
| Proposed workflow and agent specs | Done: sections 4 and 5 |
| Backlog for the implementer | Done: `backlog.json`, 28 tasks, valid JSON, dependencies in order |
| Open questions for the user | Listed (Q1 to Q9); **none answered yet** |
| Backlog approval by the user | **Pending** |
| Implementation | **Not started.** No code, config or media changed by the audit |

## Repo state at the end of the audit

- Branch `feature/templates-dark-ui` at `c32831f`, identical to `main` on GitHub. The research files are committed on this branch
  on top of that ("research: final audit + summaries").
- The only Claude-driven job on disk is `workspace/jobs/20261214-230417-1b37` ("gym"), status cancelled at review. It is the baseline
  for task T00. `workspace/jobs/20261214-215810-magic-intro` is a template job (no Claude).
- `HANDOFF.md` in the repo root holds the earlier project history and environment notes.

## Limits of this research

- Cost and time evidence comes from one job. Build the eval set (T24) before trusting any saving.
- TikTok's own sites were unreachable during research: TikTok organic limits and safe-zone pixels are snippet-level only.
- Third-party prices (Epidemic Sound, Artlist, Uppbeat) are unverified.
- No source publishes speed on a MacBook Air for face detection, segmentation, VAD at scale or local TTS. Measure first.
- Agent SDK details not confirmed in the docs: the Stop-hook callback return shape in the SDK, and how to exclude plugins per run.

## How the research was done

- Repo reading: CLAUDE.md, AGENTS.md, README.md, ADDONS.md, `.claude/agents/*.md`, `.claude/skills/*/SKILL.md`,
  `.claude/settings.json`, `orchestrator/*.mjs`, `ui/*.js`, `tools/*.py`, `templates/*`, `requirements.txt`, `scripts/*.sh`,
  `git log`, `claude plugin list`, `ffmpeg -filters/-encoders`, and the gym job's `logs/events.jsonl`, plan and QC files.
- Web research: four read-only sub-sessions (content+brand, editor+director, VFX+sound, Claude Code docs). Their page-fetch tool
  saved a few unparseable PDFs into the Claude session's own `tool-results` folder (outside the repo). One sub-session read Meta help
  articles through a Meta help-lookup connector with generic queries.
