# Lane orch-flow (wave 2): T05, T06, T09 + wave-1 follow-ups

Branch `lane/orch-flow`, from `bbb6f92` (lead branch `feature/research-upgrades` with T00 T01 T02 T03 T12 T14 T18 T23).
Port 4794 (not needed: everything ran through the pipeline module directly). Claude job-session budget for this lane: $1.00.

## Claude job-session usage (running)

| When | What | Sessions | Cost (SDK `total_cost_usd`) |
|---|---|---|---|
| T05 | init-only: `doctor.mjs --sessions repair review studio` (+ re-run with the Agent-tool check) | 5 | $0.00 |
| T06 | init-only: `doctor.mjs --sessions plan motion sound repair studio` | 5 | $0.00 |
| T05 | the one live run: `repair` on `zz-test-orch-flow-repair` (bad clip src), cap $0.75 | 1 | $0.2849 |

---

## T05: Deterministic finish render; Claude only repairs failures

**What changed**
- `orchestrator/pipeline.mjs`
  - Video flow `post` is now `finish -> qc -> review` (was `render -> review`, both Claude).
  - `finish` (no Claude): builds the plan's LUT when `plan.grade.lut` is referenced but missing (`plan.grade.preset` ->
    `make_look.py --job <job> --look <preset> --strength <grade.strength|1> --out <lut>`; else a reference
    (`analysis/ref_frames` or `reference/`) -> `make_lut.py ... --strength <style_profile.color.lut_strength|0.8>
    --preview analysis/grade_preview.jpg`; else an info line and the render goes on without it, as render_edl does),
    then `render_edl.py --stage assemble`, `--stage captions` (only if `plan.captions.enabled`; a `"captions": "failed"`
    result counts as a failure), `--stage finish`, all through `runTool` (progress events). Assemble is skipped when
    `work/assembled.mp4` was made by the orchestrator from exactly the same clips/output/source files
    (`work/assemble_key.json`: sha1 of clips + output size/fps/preset + source size/mtime, plus the assembled file's
    mtime, so a studio re-assemble invalidates it). Records `tools_ms` / `wall_ms` on the stage's history entry and logs
    "Rendered output/final.mp4 without Claude in X s (tools Y s)".
  - `withRepair()`: a failing step (any `runTool` error: the error now carries `command`, `stderr`, `result`) emits an
    `error` event, runs ONE `repair` stage (Claude) with the failing command + error, returns to the stage (a new
    history entry with `retry: true`) and runs the steps once more. A second failure fails the job with
    "... (still failing after one repair session; see the log)". Cancels are never repaired.
  - `qc` (no Claude): `tools/qc.py --job`, then `qcVerdict(report)`: only `passed`/`issues`/`notes` are read (QC v2
    fields are ignored). Issues that are taste (`pacing off`, colour notes) never trigger a fix; other issues with
    `passed: false` are hard. `qcFixRounds()`: up to `SF_MAX_FIX_ROUNDS` rounds of repair -> finish -> qc.
    `job.qc = {passed, hard, notes}`; notes go to the log for the user.
  - `review` (the critic, Claude) runs last; its FIX verdict no longer triggers anything for video jobs: a log line tells
    the user the fixes are notes to send as changes. `SF_CRITIC=off` skips it. Photo jobs keep their critic-driven
    `photo_fix` loop.
  - `resume()`: old stage names `render`/`fix` map to `finish` (`LEGACY_STAGE`); a stopped `repair` resumes the step it
    was repairing (`job.repair_for`).
  - `setClaudeRunner(fn)`: test hook replacing `runClaudeStage` (no session, no cost).
- `orchestrator/stages.mjs`: rows `render` and `fix` removed; `repair` = video-editor, Opus 5.5, effort medium, budget
  `repair` ($0.75), `topLevel: true`, `denyScripts: ["render_edl.py"]`, `maxTurns: 20`. New row keys documented:
  `topLevel` (the agent's prompt from `.claude/agents/<name>.md` is appended to the system prompt and the Agent tool is
  off), `denyScripts`, `maxTurns`. `stageAgent()`, `agentPrompt()`. The studio stage no longer lists video-editor.
- `orchestrator/claude.mjs`: top-level stages get `# Your role in this stage: <agent>` + the agent body appended,
  `disallowedTools: ["Agent", "Task"]`, the row's `maxTurns`; the job policy gets the row's `denyScripts`; the init
  summary reports `agent_tool`.
- `orchestrator/policy.mjs`: `makePolicy(..., {denyScripts})` / `bashVerdict(..., {denyScripts})`: a stage may be refused
  specific `tools/*.py` ("render_edl.py is not run in this stage: the orchestrator renders after it; check the plan with
  tools/validate_plan.py"). Stricter only.
- `orchestrator/prompts.mjs`: `render` and `fix` prompts removed; `repair(job, rel, ctx)` ("REPAIR ONLY", failing
  command, error tail, failed checks, smallest fix, no render_edl, no output/); `review` says qc.py already ran and
  fixes are notes; studio routes colour/look to edit-planner.
- `orchestrator/config.mjs`: `SF_MAX_FIX_ROUNDS` default 1 (was 2; 0 allowed); `CRITIC_ENABLED` (`SF_CRITIC`).
- `orchestrator/doctor.mjs --sessions`: fails a top-level stage that still offers the Agent tool; prints "(no Agent tool)".
- `.claude/agents/video-editor.md`: repair only (cause -> fix table incl. the make_look.py / make_lut.py LUT rebuild
  from the assets follow-up, captions off when whisper/speech is missing, QC technical failures; no render_edl).
- `ui/app.js` (stage strip): video strip `... Your OK -> Render (local; Claude only repairs) -> QC (checks + qc-reviewer)`;
  `review`, legacy `render`/`fix` and `repair` are drawn on the right frame (`STRIP_ALIAS`, `stripStage()`); log names
  for `review` (Critic), `repair`.
- Tests: `orchestrator/flow.test.mjs` (new, 7 tests: two tiny synthetic jobs rendered with the real tools, Claude
  replaced by a stand-in), `orchestrator/budget.test.mjs` updated (no render/fix rows).

**Acceptance tests**
- "Approving the gym-01 plan renders final.mp4 with no Claude session in the render stage (no 'session' event) and cost 0":
  PASS. Copy of the baseline job (`workspace/jobs/zz-test-orch-flow-gym`: input, analysis, plan, work/sfx, job.json set
  to `awaiting_approval`), `approve()` through `pipeline.mjs` with `SF_CRITIC=off` (the critic is a separate Claude
  stage outside this test's budget): status done, `cost_usd` 0, 0 `session` events, events = stage finish, tool
  render_edl assemble, tool render_edl finish, stage qc, tool qc.py; QC passed (note: silent stretches). The output is
  **byte-identical** to the baseline Claude render (md5 ef86588e..., 340,864,247 bytes): the old render stage paid $0.65
  to run these exact commands.
- "Render stage wall time is within 10% of the raw tool time": PASS. Stage wall 51.4 s, tools 51.4 s (overhead < 1 ms);
  the same two commands run by hand: 51.5 s (same md5 again).
- "Breaking the plan on purpose (bad src path) triggers exactly one repair session that fixes or reports it":
  `flow.test.mjs` tests 5 and 6 (stand-in Claude): a missing clip src -> exactly one `repair` call whose prompt holds
  the failing `render_edl.py --stage assemble` command and "source not found", history finish, repair, finish, qc; a
  repair that cannot fix it -> job failed after one retry, no second session.
  Live run (after T06, so the repair prompt ends with validate_plan.py): `zz-test-orch-flow-repair` = gym inputs + the
  first 4 gym clips, clip 1 `src` = `input/b_final.mp4` (missing), approved through `pipeline.mjs` with `SF_CRITIC=off
  SF_MAX_FIX_ROUNDS=0`: render_edl assemble failed ("clip 1: source not found: input/b_final.mp4") -> exactly ONE
  `repair` session (claude-opus-5-5, effort medium, cap $0.75, no Agent tool): `ls input` + jsonq, one `sed -i` refused by
  the policy, Edit of the plan (`b_final.mp4` -> `b.mp4`), validate_plan.py -> 0 errors; 7 turns, 13.2 s, **$0.2849**.
  Retry: assemble + finish ok, QC passed, job done. Its summary also flagged (without changing them) the 5 s vs 30 s
  length and grain/sharpen on 2.26x footage as creative decisions. After this run: the failed attempt's history entry is
  now closed (`failed: true`), per-attempt timings, and video-editor.md says to edit with Edit/Write (saves the refused
  `sed -i` turn).
- `node --test orchestrator/flow.test.mjs`: 7/7 (3.3 s). `scripts/check.sh`: pass.
- `node doctor.mjs --sessions repair review studio` (init-only, $0): repair = 4 skills (color-match, plan-edit,
  render-edit, social-captions), no Agent tool, model claude-opus-5-5, effort medium; review/studio unchanged.

**Deviations**
- The critic stays an automatic Claude stage after QC (the spec only removes the Claude render); `SF_CRITIC=off` added
  so a job (and tests) can stop after the deterministic QC.
- Assemble reuse (`assemble_key.json`) is an addition: approving an unchanged plan does not re-render the rough cut.

**Follow-ups (files I don't own)**
- `README.md` (director lane): env table: `SF_MAX_FIX_ROUNDS` default 1 ("automatic repair rounds after technical QC
  failures"); new `SF_CRITIC=off` ("skip the Claude critic after QC"); the per-stage table loses `render`/`fix` and
  gains `repair` (video-editor, medium, $0.75, only when a deterministic step fails).
- `.claude/skills/render-edit/SKILL.md` (render lanes): job sessions no longer render approved plans; add "In jobs the
  orchestrator runs these stages itself; a repair session must not run render_edl.py (it is refused)."

---

## T06: Plan validator and deterministic rough cut after planning

**What changed**
- `tools/validate_plan.py` (new, read-only): strict JSON (NaN/Infinity refused), required fields, every clip / overlay /
  sfx / music / captions file exists (a missing clip lists what is in `input/`), in/out inside the probed source,
  clip > 0.04 s (warning < 0.2 s), speed 0.05-16, zoom 1-4 (the renderer cannot zoom out), focus 0-1, even output size,
  fps, output path inside the job, transitions (unknown type -> "renders as a cut, did you mean ..."; longer than half
  a neighbour -> the clamped length), the timeline exactly as `render_edl.py assemble` lays it out (returned as
  `timeline`), texts/overlays/sfx inside it, text and caption centres inside the safe zone (reads `data/platforms.json`
  when present, tolerant of its shape; default 9:16 y 0.12-0.80), reuse (same source moment 3+ times, or > 30% of the
  output reused), grain/sharpen on footage upscaled > 1.5x, look preset known to `make_look.py`, missing LUT (how the
  orchestrator will build it), length vs the target (`options.target_seconds`, else a length in the brief). Errors ->
  `{"ok": false, "valid": false, "error": "...", "errors": [...]}` + exit 1 (the `die()` convention); warnings never fail.
  `target_seconds()` / `output_size()` / `safe_zone()` are shared with T09.
- `orchestrator/pipeline.mjs`: video `pre` = `prepare, analyze, plan, rough_cut, motion, sound, preview`.
  - `plan`: edit-planner as the top-level session; `plan/passes.json` is deleted before each plan run.
  - `rough_cut` (no Claude): `validate_plan.py` (warnings logged, `job.plan_check`), then `render_edl.py --stage assemble`
    unless the rough cut is up to date; a validation error or failed assemble gets the same one-repair rule as `finish`
    (the repair prompt carries the validation errors). Peaks for the studio waveform.
  - `motion` / `sound`: top-level Claude passes, run only when `plan/passes.json` asks (`{"motion": "...", "sound": null}`),
    with the request in the prompt; otherwise an info line and no session.
  - `preview` (no Claude): validate again, build a missing LUT (so stills show the look), re-assemble only if a pass
    changed the clips, then ONE `render_edl.py --stage stills --times <4-6 times>` and the animatic.
    `pickStillTimes()`: hook, end, each transition type once (incl. flash), texts/overlays, filled from evenly spread
    shots; times < 0.3 s apart dropped. `buildAnimatic()`: ffmpeg on `work/assembled.mp4` -> `work/animatic.mp4`
    (360 px short side, 15 fps, CRF 30, each shot's number + note burned in for its span, running time code). Stills and
    animatic failures are logged, not fatal (the finish render has its own repair).
  - `revise()` runs `plan` and everything after it up to the gate (was: plan only).
- `orchestrator/stages.mjs`: `plan` = edit-planner top-level, skills plan-edit, timeline-edit, color-match (the T01
  spec list; was 7 because motion/sound ran inside it); `motion`, `sound` top-level; all three refuse `render_edl.py`.
- `orchestrator/prompts.mjs`: `plan` (top-level, look via make_look/make_lut, no render, validate before finishing,
  passes.json), new `motion` and `sound` prompts (rough cut + timeline.json exist; no render; validate; rights check).
  `repair` ends with validate_plan.py.
- `orchestrator/policy.mjs`: `--preview` and `--sheet` of tools count as write targets (make_look/make_lut could write
  a preview or sheet anywhere before). Stricter only.
- `orchestrator/jobs.mjs`: artifact `animatic` (`work/animatic.mp4`).
- `.claude/agents/edit-planner.md`: assets follow-up applied (named looks via make_look.py, `color-match` added to its
  skills); upscale > 1.5x -> no grain/sharpen; short footage -> honest shorter edit + shots to film; never render;
  validate_plan.py before finishing; passes.json. `motion-designer.md` step 4: check a frame of the graphic itself and
  validate_plan.py, no render_edl. `sound-designer.md`: assets follow-up applied (sfx_library.py `--list`, one `--copy`,
  `--check-rights`, density/rotation/level rules, music only with a licence sidecar) + validate_plan.py, no render_edl.
  `video-editor.md` step 3 uses validate_plan.py.
- `ui/app.js` (strip): new frame "Rough cut (local + passes)"; motion/sound/preview are drawn on it.
- Tests: `tests/test_validate_plan.py` (new, 10; the gym-01 case runs where `evals/cases/gym-01/input` exists, i.e. in
  the main checkout), `orchestrator/flow.test.mjs` +5 (top-level rows, still times, passes.json, a stand-in plan +
  sound pass through rough cut/preview, an invalid plan repaired once).

**Acceptance tests**
- "validate_plan.py rejects a plan with out > source duration and accepts the gym-01 plan": PASS. Gym copy: `valid: true`,
  0 errors, 3 warnings (a 0.10 s shot, grain/sharpen on 2.26x upscaled footage, one moment used 3 times), timeline
  29.598 s (assemble's real 29.751 s differs by per-segment frame rounding). `clips[3].out = 12` -> exit 1,
  "1 error: clips[3] (input/e.mp4): out 12.0 is past the end of the source (8.01 s)". `GymPlanTest` run against the
  main checkout's `evals/cases/gym-01/input`: ok.
- "A plan stage on gym-01 shows at most 2 render_edl invocations (assemble, stills), both by the orchestrator": honest
  equivalent (a real plan stage is ~$2.50, outside this lane's $1). (a) The plan/motion/sound sessions cannot run
  render_edl: the policy refuses it (`flow.test.mjs` 3, 8) and they have no Agent tool to hand it to a subagent
  (`doctor.mjs --sessions plan motion sound`: "(no Agent tool)", 3 / 6 / 2 skills, $0). (b) The orchestrator's part
  on the gym copy (`startJob(id, "rough_cut")`, the existing gym plan, no passes requested): events = validate_plan,
  render_edl assemble, peaks, motion skipped, sound skipped, validate_plan, render_edl stills (6 times: 0.75, 6.15,
  6.46, 9.84, 17.6, 29.45 = hook, flash, whip, whip-up, dissolve, end), ffmpeg animatic; 27.6 s, $0.
  `evals/metrics.py`: `render_edl_invocations` 2 (baseline 13). (c) `flow.test.mjs` 11: a stand-in planner + sound pass
  -> exactly `assemble`, `stills`, both `who: orchestrator`; motion skipped.
- "The approval screen shows the animatic and the stills sheet": the files exist (`work/animatic.mp4` 360x640 15 fps
  29.8 s 0.87 MB, labels checked on a frame: "8 ACCEL: flex" + time code; `work/stills/stills_sheet.jpg`) and the job
  API lists both artifacts. The approval panel's `<video>` is a follow-up (the approval panel is outside my part of
  ui/app.js).
- `node --test orchestrator/flow.test.mjs`: 12/12. `python -m unittest tests.test_validate_plan`: 9 ok + 1 skipped here
  (ok against the main checkout). `scripts/check.sh`: pass.

**Deviations**
- Motion and sound are separate top-level stages after the rough cut (they need `work/timeline.json`), asked for by the
  planner through `plan/passes.json`, instead of subagents inside the plan stage. The planner reads the brief and the
  style profile, so "only if the brief or style profile asks" is its call; no regex on the brief.
- The grain/sharpen-on-upscale rule is a warning, not an error, so the gym-01 plan (grain 8, sharpen 0.4) is accepted as
  the spec's acceptance test requires; the planner is told to fix it (and T09 passes the upscale to it).
- A plan that fails validation after the plan stage gets the repair session (video-editor), not a second planner run.

**Follow-ups (files I don't own)**
- `ui/app.js` approval panel (director/UI lane), in `renderJob()` after the stills `img(...)` of the video approval panel:
  ```js
  ${job.type !== "photo" && job.artifacts.animatic ? `<figure><video class="out" controls muted preload="metadata" src="${fileUrl(job.id, job.artifacts.animatic.path)}&v=${job.artifacts.animatic.mtime}"></video><figcaption>Animatic: the rough cut with shot labels</figcaption></figure>` : ""}
  ```
- `.claude/skills/plan-edit/SKILL.md` (render lanes): replace the last line ("After writing, sanity-check sums ...") with
  "After writing, run `<python> tools/validate_plan.py --job <job>` and fix every error (it also returns the output
  `timeline`). Job plan stages never run render_edl.py; the orchestrator renders the rough cut, stills and animatic.
  Ask for a motion or sound pass in `plan/passes.json` (`{"motion": "...", "sound": "..."}`)."
- `.claude/skills/render-edit/SKILL.md`: "In jobs, render_edl.py is run by the orchestrator (rough cut after planning,
  finish after approval); plan, motion, sound and repair sessions are refused it."
- `CLAUDE.md` (director lane): the job flow line: prepare -> analyze -> plan (edit-planner, validates) -> rough cut +
  passes + stills/animatic (orchestrator) -> approval -> finish (orchestrator; repair on failure) -> QC -> critic.
