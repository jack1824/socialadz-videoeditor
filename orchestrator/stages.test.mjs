// node --test orchestrator/stages.test.mjs
// Per-stage job-session scoping (T01): skill lists, plugin exclusion, init-message summary, job environment.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";
import {
  STAGES, EXTRA_SKILLS_OFF, stageInfo, agentSkills, projectSkills, projectPlugins,
  stageSkillUniverse, jobSessionSettings, stageSessionOptions,
} from "./stages.mjs";
import { sessionInfo, jobEnv, stageQueryOptions } from "./claude.mjs";
import { prompts } from "./prompts.mjs";

const onDisk = new Set(projectSkills());

test("every stage names skills and agents that exist in the repo", () => {
  for (const [stage, s] of Object.entries(STAGES)) {
    for (const sk of s.skills) assert.ok(onDisk.has(sk), `${stage}: skill ${sk} is not in .claude/skills`);
    for (const a of s.agents) assert.ok(fs.existsSync(path.join(ROOT, ".claude", "agents", `${a}.md`)), `${stage}: agent ${a} missing`);
    for (const a of s.agents) for (const sk of agentSkills(a)) assert.ok(onDisk.has(sk), `${a} preloads missing skill ${sk}`);
  }
});

test("every Claude stage the pipeline runs has a row (prompt builders + studio)", () => {
  for (const stage of Object.keys(prompts)) assert.ok(stageInfo(stage), stage);
  assert.throws(() => stageInfo("nope"), /unknown Claude stage/);
});

test("each stage's session keeps at most 8 skills, none from plugins", () => {
  for (const stage of Object.keys(STAGES)) {
    const u = stageSkillUniverse(stage);
    assert.ok(u.length <= 8, `${stage}: ${u.length} skills`);
    assert.ok(u.every((s) => !s.includes(":")), stage);
  }
});

test("job-session flag settings switch off the repo's plugins and every unused skill", () => {
  const plugins = projectPlugins();
  assert.ok(plugins.length > 0, "the repo keeps its dev plugins for interactive sessions (Q1)");
  const s = jobSessionSettings("plan");
  for (const id of plugins) assert.equal(s.enabledPlugins[id], false, id);
  assert.equal(s.disableBundledSkills, true);
  assert.equal(s.disableClaudeAiConnectors, true);
  const keep = new Set(stageSkillUniverse("plan"));
  for (const name of projectSkills()) assert.equal(s.skillOverrides[name], keep.has(name) ? undefined : "off", name);
  for (const name of EXTRA_SKILLS_OFF) assert.equal(s.skillOverrides[name], "off", name);
  // agents' preloaded skills are never switched off (a subagent would lose its schema docs)
  for (const a of STAGES.studio.agents) for (const sk of agentSkills(a)) assert.equal(jobSessionSettings("studio").skillOverrides[sk], undefined, sk);
  // nothing here loosens permissions or replaces hooks
  assert.equal(s.permissions, undefined);
  assert.equal(s.hooks, undefined);
});

test("stage options pass the SDK skills filter and settings; query options keep project sources only", () => {
  const o = stageSessionOptions("analyze");
  assert.deepEqual(o.skills, ["analyze-reference"]);
  const q = stageQueryOptions({ jobDir: path.join(ROOT, "workspace", "jobs", "zz-test-x"), stage: "plan" });
  assert.deepEqual(q.settingSources, ["project"]);
  assert.deepEqual(q.skills, STAGES.plan.skills);
  assert.equal(q.settings.enabledPlugins["playwright@claude-plugins-official"], false);
  assert.equal(q.settingsDelivery, "initialize");
});

test("sessionInfo summarises an init message for the job log", () => {
  const i = sessionInfo({
    model: "claude-opus-5-5", session_id: "s1", skills: ["plan-edit", "frontend-design:frontend-design"], agents: ["edit-planner", "Explore"],
    mcp_servers: [{ name: "plugin:playwright:playwright", status: "connected" }], plugins: [{ name: "frontend-design", path: "/x" }],
  });
  assert.equal(i.skills_count, 2);
  assert.deepEqual(i.plugin_skills, ["frontend-design:frontend-design"]);
  assert.equal(i.agents_count, 2);
  assert.deepEqual(i.mcp_servers, ["plugin:playwright:playwright"]);
  assert.deepEqual(i.plugins, ["frontend-design"]);
});

test("jobEnv drops a parent Claude Code session's variables but keeps credentials", () => {
  const e = jobEnv({
    PATH: "/bin", ANTHROPIC_API_KEY: "k", CLAUDE_CODE_OAUTH_TOKEN: "t", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CONFIG_DIR: "/c",
    CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "x", CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/s", CLAUDE_EFFORT: "xhigh",
    CLAUDE_CODE_EFFORT_LEVEL: "low", CLAUDE_CODE_ENTRYPOINT: "claude-vscode", AI_AGENT: "a",
  });
  for (const k of ["PATH", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CONFIG_DIR", "SF_PY", "PYTHONIOENCODING"]) assert.ok(k in e, k);
  for (const k of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_EFFORT", "CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_ENTRYPOINT", "AI_AGENT"]) assert.ok(!(k in e), k);
});

test("job prompts and agents don't send jobs to add-ons a job session cannot reach", () => {
  const job = { type: "video", brief: "b", options: {} };
  const text = [
    ...Object.entries(prompts).map(([k, f]) => f(job, "workspace/jobs/zz", "msg")),
    ...fs.readdirSync(path.join(ROOT, ".claude", "agents")).map((f) => fs.readFileSync(path.join(ROOT, ".claude", "agents", f), "utf8")),
  ].join("\n");
  for (const bad of ["ghost-editor", "claude-shorts", "ffmpeg-skill", "MotionClone", "OpenChatCut", "~/.claude/skills` has"]) {
    assert.ok(!text.includes(bad), bad);
  }
});
