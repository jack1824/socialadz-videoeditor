# Lane director (wave 3): T13, T11, T10 integration + doc follow-ups

Branch `lane/director`, from `5239105` (lead branch with T00-T09, T12, T14, T18, T23). Port 4797. Claude job-session
budget for this lane: $3.00 (one critic run for T13, one brief run for T11; stage caps critic $1, brief $1).

## Claude job-session usage (running)

| When | What | Sessions | Cost (SDK `total_cost_usd`) |
|---|---|---|---|
| T13 | init-only: `doctor.mjs --sessions review plan repair` + a tool-list probe of the review session | 4 | $0.00 |
| T13 | the one live critic run on a gym copy (`zz-test-director-critic`), cap $1 | 1 | $0.7851 |
| T11 | init-only: `doctor.mjs --sessions brief review` | 2 | $0.00 |
| T11 | the one live brief run on a fresh gym copy (`zz-test-director-brief`), cap $1 | 1 | $0.5668 |
| T10 | none | 0 | $0.00 |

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

---

## T11: Creative brief stage and an early approval gate

**What changed**
- `.claude/agents/creative-director.md` (new): Opus 5.5, effort high, tools Read/Glob/Grep (no Bash, no writing),
  skills creative-brief + platform-profiles. Reads job.json, preflight.json, the footage index and every contact sheet,
  transcripts, the style profile, the platform profile and `brand/brand.json`; coverage first (never invents footage),
  exactly 3 hooks from real footage, one message, one CTA, an honest length (Q14), a shot list for the gaps.
- `.claude/skills/creative-brief/SKILL.md` (new): fields, coverage method, the honest-length rule, hook patterns
  (labelled as practitioner patterns), CTA, the three official inspiration libraries as links (never fetched).
- `orchestrator/schemas/creative_brief.json` (new): audit 5.1 fields + `summary` and `length {requested_seconds,
  recommended_seconds, reason}`; `hooks` exactly 3 (`h1`-`h3`), one `cta`, beats with `gap`/`gap_note`, coverage, shot
  list (<= 12), risks.
- `orchestrator/stages.mjs`: `brief` = creative-director top-level, effort high, $1 cap, output `creative_brief`, no
  Bash/Write/Edit/Agent. `doctor.mjs` checks the new agent's model pin too.
- `orchestrator/pipeline.mjs`: video `pre` = `prepare, preflight, analyze, brief, plan, ...`.
  - `brief` writes `plan/creative_brief.json` (`approved: false`) + `plan/shot_list.md` from the structured result,
    then **gate 1** (`stage: brief`, `awaiting_approval`, approval event `gate: "brief"`).
  - With the brief on, the footage gate does not stop the job (gate 1 shows the warnings and offers Add footage); with
    `options.brief: false` or `SF_BRIEF=off` the flow is the T09 one (footage gate, no brief).
  - `approve(id, {brief: {chosen_hook, hooks: {h1..h3}, cta_line, recommended_seconds}})` saves the user's pick and text
    edits (`applyBriefChoices`, cleaned and bounded), `approved: true`, then plans; `{skip_brief: true}` marks it
    `skipped` and plans from the text; footage added at the gate (input signature changed) -> preflight + brief again.
  - `revise()` at gate 1 = rewrite the brief with the note (another brief run).
  - plan prompt carries the approved brief (`briefBlock`: message, chosen hook, "Plan 21.5 s, not 30 s" with the
    reason, beats with footage or GAP, CTA, text, music, the shot list rule); `validate_plan.py` gets
    `--target-seconds <recommended>` so the plan check measures against the honest length.
- `orchestrator/prompts.mjs`: `brief` prompt; `briefBlock`. `orchestrator/server.mjs`: `POST /approve` passes the gate-1
  body. `orchestrator/config.mjs`: `BRIEF_ENABLED` (`SF_BRIEF`). `orchestrator/jobs.mjs`: artifacts `creative_brief`,
  `shot_list`.
- `.claude/agents/edit-planner.md`: follows the approved brief (hook, beats, CTA, recommended length) and explains
  departures in plan_summary.md; a skipped brief is ignored.
- UI: strip frame "Brief (creative-director)"; gate-1 panel "Creative brief: pick how it opens": summary, length (asked
  vs recommended + reason), 3 hook cards to pick from, outline table (footage or **Gap**), CTA, "What your footage
  doesn't show", "Film these" table, risks, links to TikTok Creative Center / Meta Ad Library / Google Ads Transparency
  Center, buttons Approve brief and plan / Edit text (unlocks hook lines, CTA, length) / Add footage / Skip brief,
  checkbox "Skip the brief for new edits" (localStorage), and "Rewrite the brief" from a note. After the gate a
  collapsible "Shots to film (from the brief)". New edit: switch "Creative brief first" (default on; sends
  `options.brief: false` when off), plus the Q7 terms note under the reference link.
- Tests (`director.test.mjs` +3): schema (3 hooks, one CTA, choices applied, read-only high-effort session); gate 1 end
  to end with stand-ins (brief after preflight, no footage gate, files written, approve with h2 + edited line + 21 s ->
  plan prompt "Hook (h2)", "Plan 21 s, not 30 s", validate with `--target-seconds 21`); Skip, rewrite-from-note, and
  `brief: false` -> footage gate. `flow.test.mjs`: T09 fixtures set `brief: false`.

**Acceptance tests**
- "On gym-01 the brief lists the chalk, plates and deadlift beats as gaps and proposes a shot list": PASS. Fresh gym job
  (`zz-test-director-brief`: the eval case's inputs + job.json) through `startJob()`: prepare, preflight, analyze
  (skipped, no reference), brief, gate 1 after 104 s. One brief session: claude-opus-5-5, effort high, 13 turns, 90 s,
  **$0.5668** (cap $1), 0 denials (it read the index, preflight.json, all 4 contact sheets, data/platforms.json and
  looked for brand/brand.json). The brief:
  - Hooks (all visual, the brief forbids text): h1 plate rack -> camera drop onto the barbell (e.mp4 @ 0.0-0.8,
    7.3-8.0); h2 start on the payoff, the shirtless photo with a punch-in; **h3 (chosen)** the bicep flex in the mirror
    under the spotlights (b.mp4 @ 2.0-3.0), punched in on a bass hit.
  - Length: asked 30 s, **recommended 21.5 s** ("21.47 s of video ... 30 s would repeat most shots 2-3 times").
  - Beats: hook 1.5 s, setting 4.5 s, build 7 s, slow-motion turn 6 s, end hold 2.5 s (each with footage refs; stand-ins
    noted).
  - CTA: "Follow for the full session." at 19 s, in the post caption (no on-screen text, per the brief).
  - Gaps: chalk on palms, plates loaded onto a barbell, sweat under the spotlights, deadlift / barbell row / dips,
    low-angle tracking and real whip-pans, final heavy rep with sweat, racking the weight, 8.5 s to reach 30 s, grain off.
  - Shot list (8): chalk close-up, plate onto sleeve + collar, low-angle deadlift, barbell row with a whip-pan, dips
    from below, low-angle walk-up, final rep in slow motion, racking then stillness; each with how to film (vertical,
    60 fps / slow-mo, light) and "send as files, not over WhatsApp".
  - Risks: soft 2.26x footage, very dark shadows, grain conflict, identifiable people (consent), posters in mirrors.
- "creative_brief.json validates against its schema and contains exactly 3 hook options and one CTA": PASS (validated by
  Claude Code's outputFormat and again by `schema.mjs`; 3 hooks, one `cta`).
- "Approving the brief starts planning; 'Skip' goes straight to planning as today": PASS with stand-ins
  (`director.test.mjs` 8, 9); not run live (a plan stage is ~$2.50; the lead's gym re-edit runs it).
- Gate 1 on the job page: test server on port 4797; screenshot
  /private/tmp/claude-501/s/336442741185/scratchpad/orchflow/director-brief-gate.png (scratch, not committed).
- `node --test orchestrator/director.test.mjs`: 9/9; `scripts/check.sh`: pass.

**Deviations**
- The director returns the brief as structured output and the orchestrator writes the files (the spec's agent had
  Write); `shot_list.md` is generated from the JSON so the two never disagree.
- One gate before planning: with the brief on, the footage gate (T09) does not stop the job; its warnings are on the
  gate-1 screen (collapsible "Footage check" opened there) and "Add footage" re-runs preflight + brief.
- "Skip brief next time" is a browser preference (localStorage) that sets `options.brief: false` on new edits; there is
  no server-side default other than `SF_BRIEF`.
- Gym hooks have no text lines because the user's brief says "no text overlays"; the CTA therefore lives in the post
  caption. That is the director following the brief, not a schema gap.

**Follow-ups (files I don't own)**
- `evals/` (T24 harness): approve at `stage == "brief"` too (`POST /approve {}` keeps the director's pick; or create
  jobs with `options.brief: false` to keep the pre-T11 flow); record the brief's `length.recommended_seconds` and gaps.
- `tools/validate_plan.py` (render lanes, optional): read `plan/creative_brief.json` (`approved` and not `skipped`)
  `length.recommended_seconds` as the target when `--target-seconds` is not given, for interactive runs.

---

## T10 integration: brand kit read by the orchestrator and the agents

The evals-brand lane builds `brand/brand.json`, `tools/brand.py`, the brand-kit skill and the templates; its branch
(`lane/evals-brand` @ 17801e0) had no brand files yet when this ran, so this side reads `brand/brand.json` optionally
and degrades to "no kit" (nothing changes) when it is missing or unreadable.

**What changed**
- `orchestrator/brand.mjs` (new): `readBrand`, `checkBrand` (object, <= 64 KB, `name` text, colours `#rrggbb`
  (`colours` or `colors`), `logo.file` and font `file`/`licence_file` inside `brand/`, `tone.do/dont` and `cta.lines`
  lists, numeric `intro_max_seconds`/`target_lufs`, `logo.opacity` 0-1; unknown fields are kept), `writeBrand`
  (atomic), `brandSummary` (<= 10 lines: name/tagline, tone do/don't, CTA lines, colours, fonts, logo + placement,
  intro cap + end card, loudness). `SF_BRAND_DIR` points tests elsewhere.
- `orchestrator/server.mjs`: `GET /api/brand` -> `{brand, summary}` (`brand: null` without a kit); `PUT /api/brand`
  `{brand}` (or the bare object) -> checks, writes `brand/brand.json`, returns the saved kit and summary; 400 with every
  problem otherwise. Also (render-qc FU5): `options.platform` is checked against `data/platforms.json`'s organic ids
  (unknown -> the file's default `reels`), `options.ad` becomes a boolean (dropped when false), and
  `GET /api/platforms` serves the profiles file; `options.brief` (T11 switch) becomes a boolean.
- `orchestrator/prompts.mjs`: the brand summary goes into the brief, plan, motion, studio and review (critic: the brand
  dimension) prompts; with no kit the prompts are byte-identical to before (tested).
- `.claude/agents/edit-planner.md`: brand kit rules win over the style profile's habits (logo/end card left to the
  motion pass); platform numbers only from `tools/platforms.py`. `motion-designer.md`: brand fonts, colours, logo
  placement and tone for every graphic; safe zone from `tools/platforms.py --job` (render-qc FU1), skill
  `platform-profiles`. The creative-director (T11) already reads `brand/brand.json`.
- Tests: `director.test.mjs` 10 (no kit -> no BRAND KIT in any prompt and identical prompts; a kit -> summary <= 10
  lines in brief/plan/motion/studio/review; unknown fields kept; bad colour, logo outside brand/, non-list tone,
  non-object, opacity out of range refused).

**Acceptance tests (T10, the parts this lane owns)**
- "With no brand.json the pipeline behaves exactly as before": PASS (prompt equality test; `GET /api/brand` ->
  `{"brand":null,"summary":""}`).
- "With a filled brand.json, a new job's captions use the brand caption font and highlight colour" and "The end card
  renders with the brand's CTA line inside the platform safe zone": tool side (make_captions/make_title/render_template,
  templates) belongs to evals-brand; the orchestrator side (the summary reaches the planner and motion pass) is tested.
- API by hand on port 4797 with `SF_BRAND_DIR` in the scratchpad: GET empty, PUT with a bad colour and `../x.png` -> 400
  listing both, PUT valid -> saved + summary, `GET /api/platforms` -> default reels + 7 profiles.
- `scripts/check.sh`: pass.

**Follow-ups (files I don't own)**
- Brand settings page and logo/font upload (wave-4 UI lane): a Brand page that GETs/PUTs `/api/brand`; uploads into
  `brand/` need a `POST /api/brand/files` (multer into `brand/`, names cleaned like job uploads) — add it together
  with the page.
- `.gitignore` (lead): `brand/*` except the example and README if the user wants the kit local by default (T10 step 2).
- evals-brand (brand-kit skill / `tools/brand.py`): keep the field names `brandSummary()` reads (`name`, `tagline`,
  `tone.do/dont`, `cta.default/lines`, `colours`, `fonts.<role>.{family,file,licence_file}`, `logo.{file,placement,
  opacity}`, `intro_max_seconds`, `end_card.{template,seconds}`, `target_lufs`), or tell this lane the new names.
