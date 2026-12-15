# Research upgrades: progress log

Branch `feature/research-upgrades` (from `feature/templates-dark-ui` @ 3986d09 = main + research docs). Never merged into main
(Q15). Specs: `docs/research/backlog.json` (wins on details). Rules: `docs/research/summaries.md` section 2.

## Decisions (user, 2026-12-16)

| Q | Decision |
|---|---|
| Q1 | Keep the 9 dev plugins in `.claude/settings.json`; exclude them per job run with the SDK `settings` override |
| Q2 | $6 per job. Per stage: plan $2.50, brief $1, critic $1, analyze $1, motion $1, sound $1, repair $0.75, studio ask $0.75 |
| Q3 | Reels, Shorts, TikTok profiles; Reels default; ads in scope (Meta ad safe zone when `options.ad`) |
| Q4 | Placeholder brand kit, fillable from one file `brand/brand.json` plus the UI; every field documented |
| Q5 | Only the user's own music tracks, each with a licence sidecar |
| Q6 | Brief gate on, with "Skip brief" |
| Q7 | Keep link downloads + a short terms warning |
| Q8 | Consent item on the export checklist (not a blocker) |
| Q9 | Don't delete add-ons; only exclude them from job sessions |
| Q10 | $25 total Claude usage cap for job sessions in this run (evals, acceptance tests, re-edits). Usage estimates from the SDK `total_cost_usd`. Implementation agents' own tokens are reported separately |
| Q11 | Lead may click Approve at gates for eval runs and the gym re-edit |
| Q12 | Test fixtures OK under `workspace/zz-test-*` (never committed) |
| Q13 | Kokoro in a separate `.venv-tts` with the int8 model (~88 MB) |
| Q14 | Honest ~22 s gym cut + a list of shots to film to reach 30 s |
| Q15 | Leave the branch pushed, unmerged |
| Risks | FFmpeg-only voice chain (T15); deshake not vid.stab (T25); Apple Vision only, opt-in (T20/T27); Remotion out of repo settings (T12) |

## Lane plan

Almost every task touches `tools/render_edl.py`, `ui/studio.js`, `orchestrator/pipeline.mjs` or a shared SKILL.md, so a strict
"shared file = same lane" split would make one lane. Instead each file has exactly **one owning lane per wave**; a task that
needs a change in a file it does not own records a *follow-up* (exact change) in its lane log, and the lead applies it at
merge time or hands it to the owning lane in a later wave. UI wiring for backend tasks is batched into the UI lane (wave 4).
At most 3 lanes run at once. Each lane is a general-purpose Opus 5.5 subagent in its own git worktree on `lane/<name>`.

| Wave | Lane | Tasks (in order) | Owns (may edit) |
|---|---|---|---|
| 0 | lead | T00 | `evals/`, `tests/`, `scripts/check.sh`, `.gitignore` |
| 1 | `orch-core` | T01, T02, T03, T12 | `orchestrator/{claude,policy,pipeline,prompts,config,stages}.mjs`, `orchestrator/*.test.mjs`, `orchestrator/doctor.mjs`, `tools/jsonq.py`, `tools/photo_style.py`, `.claude/settings.json`, `.claude/agents/*.md`, `.claude/skills/{addon-router,motion-graphics}/SKILL.md`, `requirements.txt`, `README.md`, `ADDONS.md`, `ui/app.js` (template gallery copy only), `tests/test_orch_*.py` |
| 1 | `render-qc` | T04, T08, T07 | `tools/{render_edl,make_captions,render_template,qc,platforms}.py`, `data/platforms.json`, `.claude/skills/{plan-edit,render-edit,social-captions,video-templates,qc-check,platform-profiles}/`, `tests/test_render_*.py`, `tests/test_qc*.py`, `tests/test_platforms.py` |
| 1 | `assets` | T18, T14, T23 | `tools/{make_look,sfx_library,make_sfx,export_otio}.py`, `data/looks.json`, `library/**`, `.claude/skills/{color-match,sound-design}/SKILL.md`, `tests/test_{look,sfx,otio}*.py` |
| 2 | `orch-flow` | T05, T06, T09 | orchestrator `*.mjs` (not `studio.mjs`/`server.mjs`), `.claude/agents/*.md`, `tools/{validate_plan,preflight,index_footage}.py`, `ui/app.js` (stage strip + preflight warnings) |
| 2 | `render-media` | T19, T25, T15, T16 | `tools/{render_edl,make_captions,common,make_lut}.py`, `.claude/skills/{plan-edit,render-edit,social-captions}/` |
| 2 | `evals-brand` | T24, T10 (assets: brand/, templates, brand-kit skill, make_title), T17 (tool) | `evals/**`, `brand/**`, `templates/{end-card,lower-third}/**`, `.claude/skills/brand-kit/`, `tools/{make_title,cleanup_speech,starter_plan}.py` |
| 3 | `director` | T13, T11, T10 (integration) | orchestrator `*.mjs` incl. `server.mjs`, `studio.mjs`, `orchestrator/schemas/`, `.claude/agents/*.md`, `.claude/skills/{creative-brief,qc-check}/`, `ui/app.js`, `ui/index.html`, `CLAUDE.md`, `README.md` |
| 3 | `render-adv` | T20, T21, T27, T22 | `tools/{render_edl,index_footage,find_subject,subject_mask,export_versions}.py`, `.claude/skills/{plan-edit,timeline-edit,motion-graphics}/` |
| 4 | `ui` | UI wiring for T08-T27 (studio + app) | `ui/**`, `orchestrator/{studio,server}.mjs` |
| 4 | `vo` | T26 | `tools/draft_vo.py`, `.venv-tts` (not committed), `.claude/skills/creative-brief/SKILL.md` |

Claude usage budget for job sessions (Q10 $25): wave 1 `orch-core` <= $0.50 (init-only sessions + one tiny budget test);
wave 2 `orch-flow` <= $1 (one repair test); `evals-brand` <= $6 (one gym-01 harness run); wave 3 `director` <= $3 (brief +
critic tests); final eval + gym re-edit <= $12. Lead stops if the running total would pass $25.

## Task log

| Task | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| T00 | done | (this commit) | `tests/test_metrics.py` 2/2; baseline matches audit 2.3 (plan $2.93, render $0.65, 17 denials, 87 skills, 340,864,247 bytes, QC 3 vs 32); no media staged | `evals/metrics.py` is reusable by T24. `render_edl.py` runs counted precisely = 13 (audit said "about 12") |

## Usage so far (job-session Claude usage, Q10)

| When | Spend | Running total |
|---|---|---|
| T00 | $0 | $0 |

## Resume here

- Wave 0 done (T00, 2d4c329, pushed). Wave 1 dispatched 2026-12-16: lanes `orch-core` (T01 T02 T03 T12), `render-qc`
  (T04 T08 T07), `assets` (T18 T14 T23), each in its own worktree on `lane/<name>`; lane rules in the lead's scratchpad
  preamble (copy kept below in "Lane brief").
- In flight: the three wave-1 lanes.
- Next: review + merge each lane as it returns, run `scripts/check.sh`, push, then wave 2 (`orch-flow`, `render-media`,
  `evals-brand`).
- Open issues: none.
- How to resume: read this file, `git log --oneline feature/research-upgrades`, `git branch --list 'lane/*'`,
  `git worktree list`; merge any finished lane branch not yet merged, run `scripts/check.sh`, then continue with the next
  wave in the lane plan.
