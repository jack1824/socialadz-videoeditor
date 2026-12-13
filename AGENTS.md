# AGENTS.md

Instructions for coding agents other than Claude Code (Codex, Cursor, etc.).
The canonical project instructions are in `CLAUDE.md`; subagent roles are in `.claude/agents/*.md` and
tool usage/schemas in `.claude/skills/*/SKILL.md`. Read those files — they apply to any agent.

Quick rules:
- Run from the repo root; write only inside the job folder you're given (`workspace/jobs/<id>`).
- Use `tools/*.py` for analysis, grading, rendering, captions and QC; don't hand-roll ffmpeg pipelines.
- Look at contact sheets / stills before deciding anything visual.
- Never reuse the reference's footage or audio in outputs.
