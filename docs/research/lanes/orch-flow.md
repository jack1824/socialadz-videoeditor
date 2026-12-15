# Lane orch-flow (wave 2): T05, T06, T09 + wave-1 follow-ups

Branch `lane/orch-flow`, from `bbb6f92` (lead branch `feature/research-upgrades` with T00 T01 T02 T03 T12 T14 T18 T23).
Port 4794 (not needed: everything ran through the pipeline module directly). Claude job-session budget for this lane: $1.00.

## Claude job-session usage (running)

| When | What | Sessions | Cost (SDK `total_cost_usd`) |
|---|---|---|---|
| T05 | init-only: `doctor.mjs --sessions repair review studio` (+ re-run with the Agent-tool check) | 5 | $0.00 |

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
  repair that cannot fix it -> job failed after one retry, no second session. The live session run is under T06 (run
  once, on the final code of this lane).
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
