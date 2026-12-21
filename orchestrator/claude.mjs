// Runs one Claude Code turn-loop (Agent SDK) for a pipeline stage and streams events.
import path from "node:path";
import { ROOT, MAX_TURNS, PY } from "./config.mjs";
import { makePolicy } from "./policy.mjs";
import { stageSessionOptions, stageModel, stageBudget, stopMessage, stageInfo, stageAgent, agentPrompt } from "./stages.mjs";
import { outputFormat, loadSchema, validate } from "./schema.mjs";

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
    // false for top-level stages (the specialist is the session; no subagents)
    agent_tool: Array.isArray(m.tools) ? m.tools.some((t) => t === "Agent" || t === "Task") : null,
    ...(m.effort !== undefined ? { effort_applied: m.effort } : {}),
    session_id: m.session_id,
  };
}

/**
 * query() options for a job session of `stage` working in `jobDir`. Pure (no SDK import) so tests can check it.
 */
export function stageQueryOptions({ jobDir, stage, policy, abort, maxBudgetUsd }) {
  const { model, effort } = stageModel(stage);
  const info = stageInfo(stage);
  const agent = stageAgent(stage);
  const rel = path.relative(ROOT, jobDir).split(path.sep).join("/");
  const lines = [
    "You are running headless inside the StyleForge orchestrator. There is no human to answer questions during this run:",
    "make reasonable decisions, note assumptions in your summary, and finish the stage.",
    `Job folder (<job>): ${rel}  — repo root is the working directory.`,
    `Python command: ${PY}`,
  ];
  // Top-level stages: the specialist IS the session (no coordinator relaying to a subagent).
  if (agent) lines.push("", `# Your role in this stage: ${agent} (.claude/agents/${agent}.md)`, agentPrompt(agent));
  const append = lines.join("\n");
  return {
    cwd: ROOT,
    settingSources: ["project"], // load CLAUDE.md, .claude/agents, .claude/skills, .claude/settings.json from this repo only
    ...stageSessionOptions(stage), // only this stage's skills; dev plugins, bundled skills, claude.ai connectors off
    settingsDelivery: "initialize", // flag settings over stdin; the session does not start unless Claude Code accepts them
    permissionMode: "default",
    // the per-job policy runs as a PreToolUse hook (before any allow rule in .claude/settings.json, also inside
    // subagents) and again as canUseTool
    ...(policy ? { canUseTool: policy, hooks: policy.hooks } : {}),
    maxTurns: info.maxTurns || MAX_TURNS,
    ...(agent || info.disallow ? { disallowedTools: [...(agent ? ["Agent", "Task"] : []), ...(info.disallow || [])] } : {}),
    outputFormat: outputFormat(info.output || "stage_result"), // structured result (T13); the stage fails without it
    model, // claude-opus-5-5 unless SF_MODEL is set
    effort,
    ...(maxBudgetUsd != null ? { maxBudgetUsd } : {}),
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
  const options = stageQueryOptions({ jobDir, stage, abort, policy: makePolicy(jobDir, undefined, { denyScripts: stageInfo(stage).denyScripts || [] }) });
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
  let agentModels = null;
  try {
    const q = query({ prompt: "init-only check (blocked before the model is called)", options });
    for await (const m of q) {
      if (m.type === "system" && m.subtype === "init" && !init) {
        init = m;
        try {
          agentModels = Object.fromEntries((await q.supportedAgents()).map((a) => [a.name, a.model ?? null]));
        } catch {}
      }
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
    init: init ? { ...sessionInfo(init), effort: options.effort, agent_models: agentModels } : null,
    result: result ? { subtype: result.subtype, cost_usd: result.total_cost_usd ?? 0, num_turns: result.num_turns } : null,
  };
}

/** Usage record of one stage run, as stored in job.json `usage[]`. */
export function usageRecord({ stage, model, effort, budget, result, denials, init }) {
  return {
    stage,
    model: init?.model || model,
    effort,
    max_budget_usd: budget?.maxBudgetUsd ?? null,
    budget_limited_by: budget?.limitedBy ?? null,
    subtype: result?.subtype ?? "no_result",
    total_cost_usd: result?.total_cost_usd ?? 0,
    modelUsage: result?.modelUsage ?? {},
    num_turns: result?.num_turns ?? 0,
    duration_ms: result?.duration_ms ?? 0,
    denials: denials.length,
    denied: denials.slice(0, 20),
    session_id: result?.session_id ?? init?.session_id ?? null,
    at: new Date().toISOString(),
  };
}

/**
 * Runs one Claude stage. The budget is min(stage cap, job cap - spentUsd); with too little left the stage is not
 * started (BudgetError). Returns {text, cost, sessionId, usage}. A stage that does not succeed throws an Error whose
 * `usage` holds what it spent (the caller records it) and whose message says what to do.
 * @param {object} p
 * @param {string} p.jobDir  absolute job folder
 * @param {string} p.stage   stage name (a row in stages.mjs)
 * @param {string} p.prompt  task prompt
 * @param {(ev:object)=>void} p.emit
 * @param {AbortController} p.abort
 * @param {number} [p.spentUsd]  what this job has already spent on Claude
 * @param {number} [p.maxBudgetUsd]  explicit cap (tests); still limited by the job budget
 * @param {Function} [p.queryFn]  stand-in for the SDK's query() (tests)
 */
/** Milliseconds without any SDK message before a stage counts as stalled (SF_STAGE_STALL_S, default 600). */
export function stallMs() {
  const n = Number(process.env.SF_STAGE_STALL_S);
  return (Number.isFinite(n) && n > 0 ? n : 600) * 1000;
}

export async function runClaudeStage({ jobDir, stage, prompt, emit, abort, spentUsd = 0, maxBudgetUsd: forced, queryFn }) {
  const budget = stageBudget(stage, spentUsd); // throws BudgetError before anything starts
  if (forced != null) budget.maxBudgetUsd = Math.min(forced, budget.maxBudgetUsd);
  const { model, effort } = stageModel(stage);
  const query = queryFn || (await loadSdk()).query;
  const denials = [];
  const policy = makePolicy(jobDir, (d) => {
    if (d.allowed) return;
    denials.push({ tool: d.tool, reason: d.reason });
    emit({ type: "denied", stage, tool: d.tool, reason: d.reason, via: d.via });
  }, { denyScripts: stageInfo(stage).denyScripts || [] });
  emit({ type: "budget", stage, model, effort, max_budget_usd: budget.maxBudgetUsd, job_left_usd: budget.jobLeftUsd, limited_by: budget.limitedBy });
  // Stall watchdog: a session that sends nothing for STALL_MS (default 10 min, SF_STAGE_STALL_S) is stopped. On
  // 2026-12-21 a critic session went silent for 4 hours mid-run and the job waited the whole time.
  const ac = new AbortController();
  if (abort) {
    if (abort.signal.aborted) ac.abort();
    else abort.signal.addEventListener("abort", () => ac.abort(), { once: true });
  }
  let stalled = false;
  let stallTimer = null;
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => { stalled = true; ac.abort(); }, stallMs());
    stallTimer.unref?.(); // never keeps the process alive on its own (tests, a finished server)
  };
  const q = query({ prompt, options: stageQueryOptions({ jobDir, stage, policy, abort: ac, maxBudgetUsd: budget.maxBudgetUsd }) });
  armStall();

  let result = null;
  let init = null;
  const subagentOf = new Map();
  const finish = () => usageRecord({ stage, model, effort, budget, result, denials, init });
  try {
    for await (const m of q) {
      armStall();
      if (m.type === "system" && m.subtype === "init") {
        init ||= m;
        emit({ type: "session", stage, effort, ...sessionInfo(m) });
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
          model_usage: m.modelUsage, denials: denials.length,
        });
      }
    }
  } catch (e) {
    clearTimeout(stallTimer);
    if (stalled) {
      throw Object.assign(new Error(`Claude stopped responding in the '${stage}' stage (nothing for ${Math.round(stallMs() / 60000)} min), so it was stopped. Press Resume to run it again.`), { usage: finish(), subtype: "stalled" });
    }
    // The SDK also throws after an error result ("Reached maximum budget ..."): report our own message for it.
    if (!(result && result.subtype !== "success")) {
      e.usage = finish(); // aborted or crashed: keep whatever was reported
      throw e;
    }
  }
  clearTimeout(stallTimer);
  const usage = finish();
  if (!result) throw Object.assign(new Error("Claude session ended without a result"), { usage });
  if (result.subtype !== "success") {
    const text = stopMessage(stage, result.subtype, { costUsd: result.total_cost_usd || 0, budget, maxTurns: stageInfo(stage).maxTurns || MAX_TURNS });
    throw Object.assign(new Error(text), { usage, subtype: result.subtype });
  }
  // T13: a stage's answer is its structured output; success without it (or with an invalid one) is a failure
  const structured = result.structured_output;
  const schemaName = stageInfo(stage).output || "stage_result";
  const errs = structured == null ? ["no structured output"] : validate(loadSchema(schemaName), structured);
  if (errs.length) {
    throw Object.assign(new Error(`Claude stage '${stage}' did not return a valid ${schemaName} result (${errs.slice(0, 3).join("; ")}). Press Resume to run it again.`), { usage, subtype: "invalid_structured_output" });
  }
  return { text: String(structured.summary ?? structured.notes_for_user ?? result.result ?? ""), structured, cost: result.total_cost_usd || 0, sessionId: result.session_id, usage };
}
