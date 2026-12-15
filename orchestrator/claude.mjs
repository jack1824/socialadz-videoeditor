// Runs one Claude Code turn-loop (Agent SDK) for a pipeline stage and streams events.
import path from "node:path";
import { ROOT, MODEL, MAX_TURNS, PY } from "./config.mjs";
import { makePolicy } from "./policy.mjs";
import { stageSessionOptions } from "./stages.mjs";

let sdk = null;
async function loadSdk() {
  if (sdk) return sdk;
  try {
    sdk = await import("@anthropic-ai/claude-agent-sdk");
  } catch (e) {
    throw new Error("Claude Agent SDK not installed. Run `npm install` in orchestrator/ (see README). " + e.message);
  }
  return sdk;
}

function short(v, n = 160) {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + "…" : s;
}

function describeTool(name, input = {}) {
  if (name === "Bash") return short(input.command, 220);
  if (["Read", "Write", "Edit", "MultiEdit"].includes(name)) return path.relative(ROOT, input.file_path || "") || input.file_path;
  if (name === "Agent" || name === "Task") return `${input.subagent_type || "agent"}: ${short(input.description || input.prompt, 120)}`;
  if (name === "Skill") return input.skill || input.name || short(input);
  return short(input, 140);
}

// Environment for a job session: the server's environment minus the variables a parent Claude Code session sets
// when the server was started from inside one (they would hand the job that session's MCP servers, plugins and
// effort level). Credentials and provider switches (ANTHROPIC_*, CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CODE_USE_*) stay.
const PARENT_SESSION_VAR = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|CLAUDE_AGENT_SDK_VERSION|MCP_CONNECTION_NONBLOCKING|CLAUDE_CODE_(?!OAUTH_TOKEN$|USE_)\w+)$/;
export function jobEnv(base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!PARENT_SESSION_VAR.test(k)) env[k] = v;
  // every Bash command starts at the repo root, as the prompts say (the policy resolves relative paths from there)
  return { ...env, SF_PY: PY, PYTHONIOENCODING: "utf-8", CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1" };
}

// What a session's system/init message says about its context, for the job log.
export function sessionInfo(m) {
  const skills = m.skills || [];
  return {
    model: m.model,
    skills,
    skills_count: skills.length,
    plugin_skills: skills.filter((s) => s.includes(":")),
    agents: m.agents || [],
    agents_count: (m.agents || []).length,
    mcp_servers: (m.mcp_servers || []).map((s) => s.name),
    plugins: (m.plugins || []).map((p) => p.name),
    session_id: m.session_id,
  };
}

/**
 * query() options for a job session of `stage` working in `jobDir`. Pure (no SDK import) so tests can check it.
 */
export function stageQueryOptions({ jobDir, stage, policy, abort }) {
  const rel = path.relative(ROOT, jobDir).split(path.sep).join("/");
  const append = [
    "You are running headless inside the StyleForge orchestrator. There is no human to answer questions during this run:",
    "make reasonable decisions, note assumptions in your summary, and finish the stage.",
    `Job folder (<job>): ${rel}  — repo root is the working directory.`,
    `Python command: ${PY}`,
  ].join("\n");
  return {
    cwd: ROOT,
    settingSources: ["project"], // load CLAUDE.md, .claude/agents, .claude/skills, .claude/settings.json from this repo only
    ...stageSessionOptions(stage), // only this stage's skills; dev plugins, bundled skills, claude.ai connectors off
    settingsDelivery: "initialize", // flag settings over stdin; the session does not start unless Claude Code accepts them
    permissionMode: "default",
    // the per-job policy runs as a PreToolUse hook (before any allow rule in .claude/settings.json, also inside
    // subagents) and again as canUseTool
    ...(policy ? { canUseTool: policy, hooks: policy.hooks } : {}),
    maxTurns: MAX_TURNS,
    ...(MODEL ? { model: MODEL } : {}),
    systemPrompt: { type: "preset", preset: "claude_code", append },
    ...(abort ? { abortController: abort } : {}),
    env: jobEnv(),
  };
}

/**
 * Init-only check of a stage's job session: a UserPromptSubmit hook blocks the prompt, so Claude Code reports its
 * system/init (model, skills, agents, MCP servers, plugins) and ends without a model turn. Used by
 * `node doctor.mjs --sessions` and the T01 acceptance check.
 */
export async function inspectStageSession(stage, { jobDir = ROOT, timeoutMs = 90000 } = {}) {
  const { query } = await loadSdk();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  const options = stageQueryOptions({ jobDir, stage, abort, policy: makePolicy(jobDir) });
  // the job policy hook is registered as in a real run (proves Claude Code accepts it, incl. onFailure "block")
  options.hooks = {
    ...options.hooks,
    UserPromptSubmit: [{ hooks: [async () => ({ continue: false, stopReason: "StyleForge init-only check" })] }],
  };
  // belts and braces in case the hook did not block: one turn, a few cents, no tools
  options.maxTurns = 1;
  options.maxBudgetUsd = 0.05;
  options.canUseTool = async () => ({ behavior: "deny", message: "init-only check" });
  let init = null;
  let result = null;
  try {
    for await (const m of query({ prompt: "init-only check (blocked before the model is called)", options })) {
      if (m.type === "system" && m.subtype === "init" && !init) init = m;
      if (m.type === "result") result = m;
      if (m.type === "assistant") abort.abort(); // must not happen: the hook blocks the prompt
    }
  } catch (e) {
    if (!init) throw e;
  } finally {
    clearTimeout(timer);
  }
  return {
    stage,
    init: init ? sessionInfo(init) : null,
    result: result ? { subtype: result.subtype, cost_usd: result.total_cost_usd ?? 0, num_turns: result.num_turns } : null,
  };
}

/**
 * @param {object} p
 * @param {string} p.jobDir  absolute job folder
 * @param {string} p.stage   stage name for logs (a row in stages.mjs)
 * @param {string} p.prompt  task prompt
 * @param {(ev:object)=>void} p.emit
 * @param {AbortController} p.abort
 */
export async function runClaudeStage({ jobDir, stage, prompt, emit, abort }) {
  const { query } = await loadSdk();
  const policy = makePolicy(jobDir, (d) => {
    if (!d.allowed) emit({ type: "denied", stage, tool: d.tool, reason: d.reason, via: d.via });
  });
  const q = query({ prompt, options: stageQueryOptions({ jobDir, stage, policy, abort }) });

  let result = null;
  const subagentOf = new Map();
  for await (const m of q) {
    if (m.type === "system" && m.subtype === "init") {
      emit({ type: "session", stage, ...sessionInfo(m) });
    } else if (m.type === "assistant") {
      const who = m.parent_tool_use_id ? subagentOf.get(m.parent_tool_use_id) || "subagent" : "main";
      for (const b of m.message?.content || []) {
        if (b.type === "text" && b.text?.trim()) emit({ type: "text", stage, who, text: b.text });
        if (b.type === "tool_use") {
          if (b.name === "Agent" || b.name === "Task") subagentOf.set(b.id, b.input?.subagent_type || "subagent");
          emit({ type: "tool", stage, who, name: b.name, detail: describeTool(b.name, b.input) });
        }
      }
    } else if (m.type === "user") {
      for (const b of m.message?.content || []) {
        if (b.type === "tool_result" && b.is_error) {
          const txt = Array.isArray(b.content) ? b.content.map((c) => c.text || "").join(" ") : String(b.content || "");
          emit({ type: "tool_error", stage, text: short(txt, 400) });
        }
      }
    } else if (m.type === "result") {
      result = m;
      emit({
        type: "result", stage, ok: m.subtype === "success", subtype: m.subtype,
        text: m.result, cost_usd: m.total_cost_usd, turns: m.num_turns, duration_ms: m.duration_ms,
      });
    }
  }
  if (!result) throw new Error("Claude session ended without a result");
  if (result.subtype !== "success") throw new Error(`Claude stage '${stage}' ended with ${result.subtype}`);
  return { text: result.result || "", cost: result.total_cost_usd || 0, sessionId: result.session_id };
}
