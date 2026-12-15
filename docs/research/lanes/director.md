# Lane director (wave 3): T13, T11, T10 integration + doc follow-ups

Branch `lane/director`, from `5239105` (lead branch with T00-T09, T12, T14, T18, T23). Port 4797. Claude job-session
budget for this lane: $3.00 (one critic run for T13, one brief run for T11; stage caps critic $1, brief $1).

## Claude job-session usage (running)

| When | What | Sessions | Cost (SDK `total_cost_usd`) |
|---|---|---|---|
| T13 | init-only: `doctor.mjs --sessions review plan repair` + a tool-list probe of the review session | 4 | $0.00 |
| T13 | the one live critic run on a gym copy (`zz-test-director-critic`), cap $1 | 1 | $0.7851 |

---

## T13: Structured stage outputs, rubric critic and time-coded notes

**What changed**
- `orchestrator/schemas/` (new): `stage_result.json` (draft-07: `summary`, `files_written`, `assumptions`, `warnings`,
  optional `notes_addressed`) for every Claude stage, `review.json` for the critic (audit 5.6: `verdict`, `dimensions`
  hook/message/pacing/framing/captions/audio/brand/cta/brief_match each `{rating PASS|FIX|UNKNOWN, evidence, where}`,
  `fixes` <= 5 `{dimension, what, where, how, t_in, t_out}`, `compared_to_previous`, `strengths`, `notes_for_user`,
  `frames_used` <= 20). No `$ref` or type unions (kept to what Claude Code's structured output takes).
- `orchestrator/schema.mjs` (new): `loadSchema`, `outputFormat(name)`, a small draft-07 validator for the subset the
  schemas use (no new dependency).
- `orchestrator/claude.mjs`: every stage session gets `outputFormat` (stage row `output`, default `stage_result`);
  success without `structured_output`, or with one that fails the schema, throws ("did not return a valid <schema>
  result ... Press Resume") with its usage kept. The stage text is `structured.summary` (critic: `notes_for_user`).
  Rows may `disallow` tools.
- `orchestrator/policy.mjs`: `StructuredOutput` (Claude Code's result tool, found in the init tool list) is always
  allowed; without it every structured stage would have been refused by the job policy. Other unknown tools stay refused.
- `orchestrator/stages.mjs`: `review` = qc-reviewer as the top-level session, effort high, $1 cap, output `review`,
  no Bash/Write/Edit/Agent (it reads; the orchestrator writes). `platform-profiles` added to plan, motion and review
  (render-qc FU6).
- `orchestrator/pipeline.mjs`:
  - `archivePreviousQc()`: before QC of a new render, the last render's `qc/critic_frames/*.jpg`, `review.json` and
    `qc_report.json` move to `qc/previous/` (A vs B).
  - `criticFrames()`: at most 20 separate frames for the critic from QC v2's `hook_frames` (0-3 s) and `critic_frames`
    (clip midpoints, long edge 1280), plus 5 of the previous render's clip frames when they exist.
  - review stage: the structured review is written to `qc/review.json` (+ `at`, `schema`); its fixes become open notes.
  - plan stage: accepted notes go into the prompt; `notes_addressed` -> those notes `resolved`.
  - every structured result is kept in `job.stage_results[stage]` (files, assumptions, warnings).
- `orchestrator/notes.mjs` (new): `qc/notes.json` = `{version, notes[{id, t_in, t_out, region, category, severity,
  text, how, source critic|user|qc, status open|accepted|dismissed|resolved, created_at, resolved_at}]}`; critic notes
  start open (a new review replaces critic notes still open), user notes start accepted.
- `orchestrator/server.mjs`: `GET /api/jobs/:id/notes`, `POST /api/jobs/:id/notes` (user note),
  `POST /api/jobs/:id/notes/:nid {status}`.
- `orchestrator/prompts.mjs`: `review` prompt (top-level critic: report first, the listed frames one Read each, no
  contact sheets, rubric, <= 5 fixes as notes, A vs B); `plan` gets `TIME-CODED NOTES TO APPLY` and must return
  `notes_addressed`; every prompt says "return the stage result (structured)" instead of "reply"; `brief()` names the
  job's platform profile and `tools/platforms.py --job` (render-qc FU6).
- `.claude/agents/qc-reviewer.md`: rubric critic (reads qc_report first and never re-judges `checks`; safe zones only
  from `safe_zone`/`platform` = render-qc FU1/FU2 part 2; frames listed by the task; UNKNOWN allowed; fixes = plan
  changes that become notes; structured result) + the photo-review branch (writes review.json itself);
  skills `qc-check, platform-profiles`.
- `.claude/skills/qc-check/SKILL.md`: rubric table (what PASS means per dimension, evidence to use), review fields,
  `qc/previous/`, `qc/notes.json` format, statuses and API; the frame rule (the task lists the frames; sheets are for
  people).
- `ui/app.js` + `ui/app.css`: Quality check panel shows the verdict, "better/same/worse than the previous version",
  the rubric table (OK / Fix / Can't tell + evidence), and Notes: Accept / Dismiss / Undo per critic note, "Add note"
  (time + text), "Re-plan with N accepted notes" (a revise whose prompt carries them).
- Tests: `orchestrator/director.test.mjs` (new, 6: schema per stage + read-only critic + StructuredOutput allowed,
  review schema, missing/invalid structured output fails, notes lifecycle, frame selection <= 20 + A/B prompt, end to
  end with a stand-in: approve -> critic prompt lists only existing separate frames -> `qc/review.json` validates ->
  notes -> accept + user note -> re-plan prompt has them -> resolved -> second render gets "Previous render" frames).
  `budget.test.mjs`, `flow.test.mjs` updated for the structured result and the top-level review.

**Acceptance tests**
- "qc/review.json validates against the schema on gym-01": PASS. Gym copy (`zz-test-director-critic`: the baseline job's
  input, analysis, plan, work/sfx) approved through `pipeline.mjs` (`SF_MAX_FIX_ROUNDS=0`): finish 65.2 s (no Claude),
  QC passed (notes: reuse, upscale, silences, no text), then one critic session: claude-opus-5-5, effort high,
  23 turns, 75 s, **$0.7851** (cap $1), 0 denials, no Agent tool, skills platform-profiles + qc-check.
  `qc/review.json` validates (0 errors). Rubric: hook **FIX** (0.5 s fade from black, dim distant rack; first clear
  subject at 1.5 s), message PASS, pacing PASS (1.04 cuts/s, median 0.77 s; repeated rack framing noted), framing PASS,
  captions PASS (none needed: brief says no text, no speech), audio **FIX** (4.41 s + 2.16 s silence in the slow-motion
  section), brand PASS (no kit), cta PASS (none asked), brief_match PASS (chalk/plates/deadlifts missing from the
  footage, no plan change can add them). Verdict FIX, 3 fixes (hook: drop the fade and open on the flex close-up; two
  SFX beds for the silences) -> 3 open notes in `qc/notes.json`; `notes_for_user` recommends filming 3-4 real lift
  clips at 1080p/60.
- "The critic session reads separate frame files and no contact sheet larger than 2576 px": PASS. Its 22 tool calls:
  17 frame Reads (720x1280, from the 20 listed: 7 hook + 13 clip midpoints), qc_report.json, plan_summary.md,
  edit_plan.json, creative_brief.json (absent: no brief yet) and StructuredOutput; no contact sheet opened.
- "A note added at 4.2 s in the studio appears in the next revision prompt and is marked resolved after the planner
  addresses it": the studio playhead button is a wave-4 follow-up; the same path through the job page / API is tested
  (`director.test.mjs` 6 with a stand-in planner: the user note at 2.2 s and the accepted critic note appear under
  `TIME-CODED NOTES TO APPLY` and both end `resolved`; `notes` unit test with the 4.2 s note).
- `node --test orchestrator/director.test.mjs`: 6/6; `scripts/check.sh`: pass.

**Deviations**
- The critic is the stage's session (no coordinator) and cannot write: the orchestrator writes `qc/review.json` from
  the structured result, which is what makes it schema-valid by construction.
- The 0-10 `score` is gone (audit: unrubric'd); old reviews with a score still show it.
- Calibration (user scores 5 renders, agreement per dimension) needs the user: not done; `evals/` is not this lane's.
- Every Claude stage now needs a structured result; only review/brief (and repair in T05) were exercised live. The lead's
  gym re-edit is the first live run of plan/motion/sound with it.

**Follow-ups (files I don't own)**
- `ui/studio.js` (wave-4 UI lane): "Note at playhead" in the studio: `POST /api/jobs/<id>/notes` with
  `{t_in: playhead, t_out, region (optional, from a drag on the preview), category, severity, text}`; list notes on the
  timeline ruler (open = amber, accepted = blue, resolved = grey) from `GET /api/jobs/<id>/notes`, Accept/Dismiss via
  `POST /api/jobs/<id>/notes/<nid> {status}`.
- `evals/` (T24 / evals lane): calibration set (5 user-scored renders on the same rubric) and per-dimension agreement;
  the harness can read `qc/review.json` `dimensions` and `qc/notes.json`.
