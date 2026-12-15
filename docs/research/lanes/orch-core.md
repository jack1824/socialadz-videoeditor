# Lane orch-core (wave 1): T01, T02, T03, T12

Branch `lane/orch-core`, from `2d4c329` (T00). Claude job-session budget for this lane: $0.50.

## Claude job-session usage (running)

| When | What | Sessions | Cost (SDK `total_cost_usd`) |
|---|---|---|---|
| T01 | init-only sessions (UserPromptSubmit hook blocks the prompt: `num_turns` 0) - SDK experiments, `doctor.mjs --sessions` for all 13 stages, baseline comparison | 23 | $0.00 |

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
