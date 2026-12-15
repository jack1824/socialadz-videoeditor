# Lane orch-core (wave 1): T01, T02, T03, T12

Branch `lane/orch-core`, from `2d4c329` (T00). Claude job-session budget for this lane: $0.50.

## Claude job-session usage (running)

| When | What | Sessions | Cost (SDK `total_cost_usd`) |
|---|---|---|---|
| T01 | init-only sessions (UserPromptSubmit hook blocks the prompt: `num_turns` 0) - SDK experiments, `doctor.mjs --sessions` for all 13 stages, baseline comparison | 23 | $0.00 |
| T02 | init-only sessions with the policy hook registered (`doctor.mjs --sessions plan studio`) | 2 | $0.00 |
| T03 | init-only: `doctor.mjs --sessions` (13 stages) + 1 agent-model check | 14 | $0.00 |
| T03 | the one live run: plan stage, `SF_BUDGET_PLAN=0.02` (stopped with `error_max_budget_usd`) | 1 | $0.2423 |
| T12 | init-only: `doctor.mjs --sessions plan photo_plan` after the settings change | 2 | $0.00 |
| **Total** | 41 init-only sessions ($0, 0 model turns) + 1 live run | 42 | **$0.2423** of $0.50 |

---

## T01: Give each stage an explicit skill list and keep dev plugins out of job sessions

**What changed**
- `orchestrator/stages.mjs` (new): one row per Claude stage (`analyze, brief, plan, motion, sound, render, fix, repair, review,
  studio, photo_*`) with the project agents it delegates to and its skill list (spec lists; plan also keeps the skills its
  motion/sound subagents use: 7 skills). `jobSessionSettings(stage)` builds the SDK flag settings for a job session:
  - `enabledPlugins: {<id>: false}` for every plugin the repo's `.claude/settings.json` enables (read at run time, so a plugin
    added there later is excluded from jobs automatically). Q1: the plugins stay enabled in the repo for interactive sessions.
  - `skillOverrides: {<name>: "off"}` for every project skill that is neither in the stage list nor preloaded by one of the
    stage's agents (subagents also see the narrowed set; preloads are never switched off), plus `EXTRA_SKILLS_OFF`
    (`design`, `doctor`, `plugin-authoring`: skills Claude Code's built-in plugins add on this Mac, which
    `disableBundledSkills` does not remove).
  - `disableBundledSkills: true`, `disableClaudeAiConnectors: true`.
- `orchestrator/claude.mjs`: `stageQueryOptions()` (pure, testable) passes `skills` (SDK main-session filter) and `settings`
  (flag settings, `settingsDelivery: "initialize"`: the session does not start unless Claude Code accepts them). The `session`
  event now carries `skills`, `skills_count`, `plugin_skills`, `agents`, `agents_count`, `mcp_servers`, `plugins`.
  `jobEnv()` strips a parent Claude Code session's variables from the job environment (found while testing: started from
  inside a Claude Code session, the job inherited its `claude-artifacts` MCP server, the `easel` plugin and
  `CLAUDE_EFFORT=xhigh`); credentials and provider switches (`ANTHROPIC_*`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_*`) stay.
  `inspectStageSession(stage)`: init-only session (a `UserPromptSubmit` hook returns `continue: false`, so no model turn;
  safety caps maxTurns 1, $0.05, all tools denied).
- `orchestrator/doctor.mjs`: `node doctor.mjs --sessions [stage...]` runs that check for each stage (never run by check.sh).
- `.claude/agents/motion-designer.md`: no longer points jobs at `~/.claude/skills` (unreachable from job sessions).
- `orchestrator/stages.test.mjs` (new, 8 tests).

**SDK facts verified (sdk.d.ts 0.3.346 + live init messages)**
- `Options.settings` = flag settings (highest user-controlled layer); `enabledPlugins: false` there turns off a plugin that
  project settings enable. Verified live: the 9 repo plugins and their MCP servers disappear from `system/init`.
- `Options.skills` is a context filter for the main session only ("subagents use AgentDefinition.skills"). The init message's
  `skills` field does NOT reflect it (experiment: with only the filter, init still listed all 52 skills), so the narrowing
  is done with `skillOverrides: "off"` as well (verified live), which also applies to subagents.
- Built-in plugin ids: `plugin-authoring@builtin` / `agents-md@builtin` work, `verbs` needs `cc-plugin-verbs@builtin`
  (inconsistent), so built-in plugins are left on and only their skills are switched off.

**Acceptance tests**
- `cd orchestrator && node doctor.mjs --sessions` (init-only, $0 each): every stage passes; model `claude-opus-5-5`;
  analyze 1 skill, plan 7 (color-match, hyperframes, lower-thirds, motion-graphics, plan-edit, sound-design, timeline-edit),
  motion 6, sound 2, render/fix/repair 4, review 1, studio 7, photo_* 2; no plugin skills; MCP servers: none;
  agents 13 (built-in agent types + the 7 project agents). Baseline gym plan session: 87 skills, 16 plugin skills.
- "No MCP server from a dev plugin": init `mcp_servers` is `[]` for every stage (baseline config shows
  `plugin:playwright:playwright`, `plugin:context7:context7`).
- "Interactive session still lists the add-ons": honest equivalent run init-only with the same project settings but without
  the per-run overrides: 87 skills incl. all add-ons (hyperframes, threejs-*, remotion-video, sound-effects), 16 plugin skills,
  playwright + context7 MCP, 9 repo plugins. Nothing was deleted; `.claude/settings.json` unchanged by T01.
- `node --test orchestrator/stages.test.mjs`: 8/8. `scripts/check.sh`: pass.

**Deviations**
- The plan stage list has 7 skills, not the spec's 3: today motion-designer and sound-designer run inside the plan stage, and
  their preloads (motion-graphics, sound-design, timeline-edit) must stay on. `hyperframes` + `lower-thirds` are kept for the
  motion pass. Separate motion/sound stages arrive with T05/T06.
- The `agents` list is not narrowed (13: built-in Explore/Plan/general-purpose/... + project agents); not in the spec.

**Follow-ups (files I don't own)**
- `CLAUDE.md` (director lane, wave 3): it is loaded into every job session; its "Skills in this repo" list is fine, but say that
  job sessions load only their stage's skills (orchestrator/stages.mjs) so agents don't look for others.

---

## T02: Fix the job permission policy: quote-aware parsing, read-only helpers, hook enforcement

**What changed**
- `orchestrator/policy.mjs` rewritten:
  - `parseShell()`: a small shell tokenizer (single/double quotes, `$'..'`, backslashes, heredocs incl. `<<-` and quoted
    delimiters, `$(..)`, backticks, `${..}`, `$((..))`, redirects with fd prefixes, `&& || ; | |& &`, newlines, `( )`).
    Splits only on unquoted operators. Unparseable input (unclosed quotes, `<(..)`) is denied with "split it into simpler commands".
  - Per segment: compound keywords (`for/do/done/if/then/fi/while/{ }`) are stripped and what follows is checked; `for` loop
    variables are tracked as unknown; `NAME=value` assignments are tracked so `J=<job> && cat $J/x` resolves; `cd` is tracked
    (subshell `( )` restores it) and may only go to a folder inside the repo; `$(..)`/backticks are checked recursively.
  - Writes: every redirect (`>`, `>>`, `2>`, `&>`, `>|`, ...; `/dev/null` ok), `mkdir`, `cp`/`mv` destinations (`mv` sources too),
    ffmpeg outputs (every positional + always the last argument), `ffmpeg -progress/-vstats_file/...`, `ffprobe -o`,
    `sort -o`, `uniq` output, `json.tool` output, `npx ... -o` / `init <dir>`, and tools' `--job/--out/--output/-o` must
    resolve inside the job folder (`mkdir`/`cp`/`mv` may also target `styles/`). Targets with unknown variables, `~` or
    `{a,b}` are refused.
  - Reads (Bash): file operands must resolve inside the repo (`cat /etc/passwd`, `cat ~/.ssh/x`, `cd / && cat etc/passwd`
    denied); URLs as inputs are denied as network.
  - New read-only helpers: grep/egrep/fgrep, rg (no `--pre`), find (no -delete/-exec/-execdir/-ok/-fprint*/-fls), sed (no
    `-i`/`-f`, no w/W/e commands), awk (no system(), pipes, getline from commands, print-to-file), sort, uniq, cut, tr,
    basename, dirname, cmp, diff, comm, realpath, seq, nl, date, read, `[[`, set (options only), export (NAME=value only).
  - python: `tools/*.py`, `.claude/skills/**.py`, `.py` files inside the job (their content is checked like `-c` code),
    `-c CODE`, stdin from a quoted heredoc, `-m json.tool`. `tools/fetch_reference.py` and `-m yt_dlp` are now refused
    (network; the orchestrator fetches the reference in `prepare`).
  - python code guard (`checkPythonCode`, on code with strings/comments blanked): denies delete/move/rename (os.remove,
    shutil.rmtree, Path.unlink, ...), processes (subprocess, os.system, os.popen, ...), network modules, exec/eval/compile/
    getattr/__import__/importlib/ctypes/chmod/symlink/chdir, and aliasing os/shutil/pathlib. Writes (`open(..,'w'|'a'|'x'|'+')`,
    `Path(lit).write_text/open/mkdir/touch`, np.save*, cv2.imwrite, savefig, sf.write, `.save/.to_csv/...`, shutil.copy*,
    os.makedirs) need a literal path (or `sys.argv[k]` / `os.path.join(literals)`) inside the job. It is a guard against
    accidents and obvious bypasses, not a sandbox (see Risks).
  - Denial messages are one line and name the nearest allowed alternative.
  - Removed from the allowlist: `yt-dlp` (network). Kept: everything the old list allowed, with the new target checks.
  - MCP tools: only servers whose source is `project`/`local` (the repo's .mcp.json) or `sdk`; claude.ai connectors,
    plugin servers and anything without a source are refused.
  - `makePolicy()` returns canUseTool with `.hooks = {PreToolUse: [{hooks: [preToolUse], onFailure: "block"}]}`. The hook
    runs first (before deny/allow rules, also inside subagents), uses the hook input's `cwd`, records its verdict per
    `tool_use_id`, and returns no decision for allowed calls (so deny rules and canUseTool still apply). canUseTool reuses the
    hook verdict for the same call, or checks from the repo root if the hook did not run. Each call is reported once.
- `orchestrator/claude.mjs`: passes `hooks: policy.hooks` with `canUseTool`; the init-only check registers the same hook
  (proves Claude Code accepts `onFailure: "block"`: the SDK refuses a session otherwise). Job env sets
  `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1`, so every Bash call starts at the repo root as the prompts say (the gym agents
  had `cd`'ed into the job and then used job-relative paths; the policy resolves relative paths from the hook's `cwd` and
  tracks `cd` inside a command).
- `tools/jsonq.py` (new): read-only JSON query (`clips[0].src`, `clips[*].start`, slices, `--keys`, `--len`, `--raw`,
  `--compact`); errors as `{"ok": false, "error": ...}`, exit 1.
- `orchestrator/policy.test.mjs` (new, 8 tests), `tests/test_orch_jsonq.py` (new, 3 tests).
- `.claude/settings.json`: NOT changed. Its allow rules (`Edit(/workspace/**)`, `Bash(python3 tools/*)`, ...) can no longer
  bypass the job policy because the PreToolUse hook denies first. Effect on interactive sessions: none.

**Acceptance tests**
- `node --test orchestrator/policy.test.mjs`: 8/8. The 17 real gym denials (full commands recovered from the session
  transcripts, because `events.jsonl` cuts `detail` at 220 chars; cwd per case = where the agent was) : 16 now pass, the one
  with `rm -r work/scripts` stays denied. Quoted ffmpeg graphs with `;` and `|`, multi-line `python -c`, for-loops, grep,
  jq pipelines pass; rm, curl/wget/yt-dlp, `find -delete`, `sed -i`, awk system(), `$(rm ..)`, PYTHONPATH, python
  os.remove/subprocess/exec, redirects to /tmp, `../`, another job, tools/, are denied.
- "A write to another job's folder is denied": Write/Edit to `workspace/jobs/zz-test-other/...` (test 7 and the hook test 8),
  Bash redirect/cp/mkdir/ffmpeg/`--job`/python open() into the other job (test 5).
- "Re-running the plan stage on gym-01 produces fewer than 3 denials": not run (no budget for a full plan stage in this
  lane). Closest honest equivalent: replayed all 192 tool calls of the gym plan/render/review sessions (119 Bash, 47 Read,
  14 Edit, 8 Write, 4 Agent) through the new policy: 6 denied, versus 17 before: 2 contain `rm -r work/scripts` (correct),
  4 are `python -c 'exec("...")'` workarounds the agent invented after the old false denials (correctly denied: exec hides
  code from the check; with the parser fixed the agent has no reason to write them). The lead should confirm with the real
  re-run (T24 / gym re-edit).
- `node --test orchestrator/stages.test.mjs`: 8/8; `.venv/bin/python -m unittest tests.test_orch_jsonq`: 3/3;
  `node doctor.mjs --sessions plan studio` with the hook registered: ok, $0; `scripts/check.sh`: pass.
- Skill/agent docs: 47 command examples from the stage skills and agents run through the policy (from the repo root): 4
  denied, all expected: `npx hyperframes init x` / `render -o out.mp4` with paths outside the job (they work with job paths
  or after `cd <job>/work/graphics/<name>`), `npx playwright install` (network), `tools/fetch_reference.py` (network).

**Deviations**
- `python -c` with writes is not denied outright: writes are allowed only to literal paths inside the job (the gym LUT
  commands write `analysis/grade.cube`, which the user said must pass). Keyword denies follow the spec.
- Agent-written `.py` files inside the job may run (content checked like `-c`); the old policy denied them.

**Risks / for the lead to verify**
- The PreToolUse hook's `cwd`: assumed to be the Bash tool's working directory; with `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1`
  that is always the repo root. Could not be observed without a model turn that calls a tool (see T03 budget test).
- The python guard is a heuristic. Real isolation would be Claude Code's OS sandbox (`Options.sandbox`, macOS seatbelt) with
  write access limited to the job folder: worth a separate task (needs testing with ffmpeg/numpy/HyperFrames).

**Follow-ups (files I don't own)**
- `.claude/skills/analyze-reference/SKILL.md`: say that job sessions cannot run `tools/fetch_reference.py` or `yt-dlp` (the
  orchestrator fetches the reference in `prepare`); the fetch instructions are for interactive sessions.
- `.claude/skills/lower-thirds/SKILL.md`: `npx playwright install chromium` is refused in job sessions (network).
- Skills/agents that show `python -c` one-liners for reading JSON (`plan-edit`, `render-edit`, agents' "Validate cheaply")
  can point to `python3 tools/jsonq.py <file> <path>` instead.

---

## T03: Pin Opus 5.5 with an explicit effort and budget per stage; record real usage

**What changed**
- `orchestrator/config.mjs`: `MODEL` defaults to `claude-opus-5-5` (`SF_MODEL` overrides); `MAX_TURNS` 90 -> 40;
  `JOB_BUDGET_USD` 6 (`SF_BUDGET_JOB`); `STAGE_BUDGETS_USD` plan 2.50, brief 1, critic 1, analyze 1, motion 1, sound 1,
  repair 0.75, studio 0.75, photo 1 (`SF_BUDGET_<KEY>`); `MIN_STAGE_BUDGET_USD` 0.05.
- `orchestrator/stages.mjs`: `effort` + `budget` key per stage (high: brief, plan, review/critic; medium: analyze, motion,
  sound, render, fix, repair, studio, photo_*; `SF_EFFORT_<STAGE>` overrides). `stageModel()`, `stageBudget(stage, spent)`
  (= min(stage cap, job cap - spent); throws `BudgetError` with a user message when < $0.05 is left), `stopMessage()`.
  render/fix use the repair cap ($0.75) until T05 makes render deterministic (gym render cost $0.65 at the old default effort).
- `orchestrator/claude.mjs`: `model`, `effort`, `maxBudgetUsd` on every query; a `budget` event before the run; the
  `session` event carries the effort; `result` event carries `model_usage` and the denial count; returns `usage`
  (`usageRecord()`: stage, model, effort, max_budget_usd, budget_limited_by, subtype, total_cost_usd, modelUsage,
  num_turns, duration_ms, denials, denied[<=20], session_id, at). A stopped stage throws `stopMessage(...)` with `usage`
  attached (the SDK itself throws "Claude Code returned an error result: Reached maximum budget ($0.02)" after the
  result message; that is replaced with our message).
- `orchestrator/pipeline.mjs`: `claudeRun()` passes the job's spend so far, and `recordUsage()` appends the usage entry and
  adds the cost to `job.cost_usd` for successful AND failed/stopped runs (before, a failed stage's spend was lost).
  Used by every Claude stage and studio Ask.
- `.claude/agents/*.md`: `model: claude-opus-5-5` (was `inherit`) in all 7; `effort: medium` in motion-designer and
  sound-designer (they run inside the high-effort plan stage). Why the full ID: the Claude Code sub-agents docs
  (code.claude.com/docs/en/sub-agents, fetched 2026-12-16) list "`sonnet`, `opus`, `haiku`, `fable`, a full model ID such
  as `claude-opus-5-5`, or `inherit`"; the SDK's `AgentDefinition.model` documents full IDs too; verified live:
  `supportedAgents()` in an init-only session reports `claude-opus-5-5` for all 7 project agents.
- `orchestrator/doctor.mjs --sessions`: also prints the effort and fails if a project agent is not on the session model.
- `README.md`: SF_MODEL/SF_MAX_TURNS rows updated, SF_BUDGET_* / SF_EFFORT_* rows, the per-stage table (effort, budget,
  skills), how budgets and usage records work; the `SF_MODEL=sonnet` tip removed. Safety section updated for T02.
- `orchestrator/budget.test.mjs` (new, 10 tests; a fake `query()` stands in for the SDK).

**Acceptance tests**
- "Events show model claude-opus-5-5 for every Claude stage with SF_MODEL unset": `env -u SF_MODEL node doctor.mjs --sessions`:
  all 13 stages report `model claude-opus-5-5` in `system/init` with the configured effort ($0, init-only).
- "job.json contains a usage entry per stage with modelUsage" and "A stage that exceeds its budget stops with
  error_max_budget_usd and the job shows a clear message": one live run of the plan stage settings (model, effort high,
  7 skills, policy hook) with `SF_BUDGET_PLAN=0.02` on a `zz-test-` job and a probe prompt (two tool calls: a Bash
  redirect to /tmp and a Write into another job):
  - `budget` event: max_budget_usd 0.02, limited_by stage; `session`: claude-opus-5-5, 7 skills, no MCP, no plugin skills.
  - both tool calls denied by the PreToolUse hook (`via: "hook"`), including the Write into another job that the project
    allow rule `Edit(/workspace/**)` would have let through before T02; neither file exists afterwards.
  - result `error_max_budget_usd` after 2 turns, $0.2423 (29,677 tokens of 1-hour cache writes for the first call; a
    budget is checked after a call, so the first call always completes).
  - job.json `usage[0]`: stage plan, model claude-opus-5-5, effort high, max_budget_usd 0.02, subtype error_max_budget_usd,
    total_cost_usd 0.2423, modelUsage {claude-opus-5-5: $0.2421, claude-haiku-5-5: $0.0001 (Claude Code's own helper
    call)}, num_turns 2, duration_ms 6236, denials 2. `job.cost_usd` 0.2423.
  - job.error in that run was the SDK's text ("Claude Code returned an error result: Reached maximum budget ($0.02)"):
    clear enough, but not ours. Fixed afterwards (claude.mjs ignores the SDK's throw once an error result arrived);
    the fixed path is covered by `budget.test.mjs` test 9 with that exact SDK error, giving: "The 'plan' stage stopped:
    it reached its $0.02 budget after spending $0.24. Raise SF_BUDGET_PLAN and restart the server, then press Resume
    (or simplify the request)." Not re-run live to save budget.
  - test jobs deleted.
- `node --test orchestrator/budget.test.mjs`: 10/10; `scripts/check.sh`: pass.

**Deviations**
- The spec says `model: opus` in agent files; the user asked for the full ID if the docs allow it: they do, so `claude-opus-5-5`.
- `render`/`fix` have no budget of their own in Q2; they use the repair cap ($0.75). If a Claude render runs out, raise
  `SF_BUDGET_REPAIR` (T05 removes the Claude render).
- photo_review uses medium effort (user: "medium for ... photo"), although it is a critic role.

**Risks**
- A budget only stops a session between model calls; one expensive call (or a long subagent run inside one Agent tool
  call) can overshoot the cap. The first call of any stage costs ~$0.24 on this setup (cache write of ~30k tokens).

---

## T12: Clean up dead-weight add-ons, licence traps and doc mismatches

**What changed**
- `.claude/settings.json`: removed `remotion@remotion` from `enabledPlugins` and the `extraKnownMarketplaces` block (it
  only held the remotion marketplace). The other 8 dev plugins stay (Q1). Effect on interactive sessions in the repo: the
  Remotion plugin (14 `remotion:*` skills) is no longer switched on by the project; it stays installed at user scope and can
  be enabled there (`/plugin`) if wanted. Permissions unchanged. Job sessions: no change (plugins were already off there).
- `orchestrator/policy.mjs`: npx allowlist is now `hyperframes`, `iart-motion` (`remotion`, `@remotion/cli` removed);
  test added.
- `.claude/skills/motion-graphics/SKILL.md`: Remotion row and mention removed; a note that job sessions load only
  hyperframes/hyperframes-cli/lower-thirds/animation-principles, the other rows are for interactive sessions.
- `.claude/agents/motion-designer.md`: lists the add-on skills a job session has (no Remotion).
- `.claude/skills/addon-router/SKILL.md`: rewritten: "Reachable from job sessions" (hyperframes + cli, lower-thirds,
  animation-principles, make_title, make_sfx, with the stage that loads each) and "Interactive sessions only" (other
  project add-ons, remotion-video (macOS 15), global ghost-editor / claude-shorts / ffmpeg-skill, vendor-only MotionClone /
  OpenChatCut, Motion Video Director (no licence)). The `remotion-video` skill stays on disk, in no stage list.
- `tools/photo_style.py`: `remove_bg` uses `remove_background(rgb, model)` with an explicit `rembg.new_session(model)`
  (cached) and `remove(..., session=...)`; never rembg's default. `remove_bg_model` (photo plan) must be one of `BG_MODELS`
  (isnet-general-use [default, Apache-2.0], birefnet-general-lite [MIT], u2net, u2netp, u2net_human_seg, silueta
  [Apache-2.0]); anything else (e.g. bria-rmbg) stops with a clear error. The model is printed to stderr (the orchestrator
  turns that into a `tool_log` event) and returned as `remove_bg_model` in the tool's result JSON.
- `requirements.txt`: upper bounds/pins matching the MAIN `.venv`: numpy<=2.5.5, opencv-python-headless<5.1 and
  opencv-python<5.1 (scenedetect pulls in the non-headless build), pillow<14, scenedetect<0.8, librosa<1.1,
  soundfile<0.15, faster-whisper==1.2.1, ctranslate2==4.9.3, onnxruntime==1.32.0, av>=12,<19; yt-dlp unbounded (must stay
  current). rembg and torch==2.15.0 documented as optional comments (rembg: explicit permissive model, reason given).
- LUT ownership: `edit-planner.md` no longer says "the video-editor builds it"; now consistent with `prompts.mjs` (plan
  stage builds `analysis/grade.cube` when the plan references it and it is missing; the video-editor reuses it, and
  `video-editor.md` step 1 still rebuilds only if missing). TODO notes for T05/T06 (orchestrator builds the LUT) in both.
- `ui/app.js` (template picker copy only): "Ready-made intros and outros to put around your own footage, rendered on this
  computer with your text - no Claude usage. ..."
- `README.md` / `ADDONS.md`: Remotion rows explain macOS 15 and the removal from repo settings; add-on reach in job sessions;
  pins + the dry-run command; rembg model policy.
- `tests/test_orch_photo_bg.py` (new, 3 tests; a stand-in `rembg` package on PYTHONPATH records the calls).

**Acceptance tests**
- `grep -ri remotion orchestrator .claude/agents .claude/skills/motion-graphics`: no output, exit 1 (also checked: MAIN's
  real `orchestrator/node_modules` has no "remotion" either, so the grep holds after the merge).
- "A photo job with remove_bg works and the log names the model": rembg is NOT installed in the venv (not installed here:
  it pulls scikit-image/pymatting and downloads ~180 MB weights on first use; it is optional). Tested with the stand-in
  package: a `zz-test` photo job with `remove_bg: true` runs `tools/photo_style.py` end to end, writes `a_styled.png`, stderr
  says `remove_bg: rembg model isnet-general-use (Apache-2.0, ~180 MB)`, the result JSON has `remove_bg_model`, the only
  `new_session` call is `isnet-general-use`, and `remove()` never runs without a session. `remove_bg_model: "bria-rmbg"`
  exits 1 with "not allowed". The lead may want one real run after `pip install "rembg>=2.0.60,<3"` (~180 MB model download).
- "pip install -r requirements.txt --dry-run resolves only macOS <= 14 wheels": `pip install -r requirements.txt --dry-run
  --ignore-installed --only-binary=:all: --platform macosx_14_0_arm64 --python-version 3.12 --implementation cp --target
  <scratch> --report <scratch>/report.json` resolved 50 packages, all wheels, highest macOS tag 14.0 (numpy 2.5.5,
  opencv(-headless) 5.0.0.93, onnxruntime 1.32.0, av 18.1.1, ctranslate2 4.9.3, faster-whisper 1.2.1, scipy 1.18.1: the
  versions installed in MAIN). Native `pip install -r requirements.txt --dry-run` on this Mac: everything already satisfied.
  Nothing was installed or downloaded beyond index metadata.
- `.venv/bin/python -m unittest tests.test_orch_photo_bg`: 3/3; `scripts/check.sh`: pass; `node doctor.mjs --sessions plan
  photo_plan`: ok, $0.

**Deviations**
- rembg default model is `isnet-general-use` (Apache-2.0) rather than birefnet-general-lite: smaller download, general
  objects; birefnet-general-lite (MIT) is allowed via `remove_bg_model`. `birefnet-general` is left out (MIT, but its
  weights are close to 1 GB, over the 500 MB download limit).
- The home page's template hint is in `ui/index.html` (not mine): follow-up below.

**Follow-ups (files I don't own)**
- `ui/index.html` line 51 (home "Pick a start" hint): replace "Templates render on this computer with your text, with no
  Claude usage." with "Templates are intros and outros around your own footage. They render on this computer with your
  text, with no Claude usage."
- `ui/app.js` line ~436 is the New edit page's template description ("A ready-made design rendered on this computer with
  your text, then opened in the studio."): to match, "A ready-made intro or outro for your own footage, rendered on this
  computer with your text, then opened in the studio." (outside my one-line T12 allowance).
- `.claude/skills/photo-style/SKILL.md` line 16/24: add `"remove_bg_model": "isnet-general-use"` to the example and say
  "`remove_bg: true` writes a transparent PNG with rembg (`pip install "rembg>=2.0.60,<3"`); `remove_bg_model` picks a
  model with a commercial-use licence from `BG_MODELS` in tools/photo_style.py (default isnet-general-use)".
- `CLAUDE.md` "Skills in this repo" last sentence: "Third-party video skills ... (HyperFrames, motion skills, ghost-editor, …)
  are routed by `addon-router`" -> add "job sessions only reach HyperFrames, lower-thirds and animation-principles".
- `.claude/skills/video-templates/SKILL.md` (render-qc lane): describe templates as intros/outros around original footage.
