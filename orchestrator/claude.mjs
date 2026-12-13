// Runs one Claude Code turn-loop (Agent SDK) for a pipeline stage and streams events.
import path from "node:path";
import { ROOT, MODEL, MAX_TURNS, PY } from "./config.mjs";
import { makePolicy } from "./policy.mjs";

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

/**
 * @param {object} p
 * @param {string} p.jobDir  absolute job folder
 * @param {string} p.stage   stage name for logs
 * @param {string} p.prompt  task prompt
 * @param {(ev:object)=>void} p.emit
 * @param {AbortController} p.abort
 */
export async function runClaudeStage({ jobDir, stage, prompt, emit, abort }) {
  const { query } = await loadSdk();
  const policy = makePolicy(jobDir, (d) => {
    if (!d.allowed) emit({ type: "denied", stage, tool: d.tool, reason: d.reason });
  });
  const rel = path.relative(ROOT, jobDir).split(path.sep).join("/");
  const append = [
    "You are running headless inside the StyleForge orchestrator. There is no human to answer questions during this run:",
    "make reasonable decisions, note assumptions in your summary, and finish the stage.",
    `Job folder (<job>): ${rel}  — repo root is the working directory.`,
    `Python command: ${PY}`,
  ].join("\n");

  const q = query({
    prompt,
    options: {
      cwd: ROOT,
      settingSources: ["project"], // load CLAUDE.md, .claude/agents, .claude/skills, .claude/settings.json from this repo only
      permissionMode: "default",
      canUseTool: policy,
      maxTurns: MAX_TURNS,
      ...(MODEL ? { model: MODEL } : {}),
      systemPrompt: { type: "preset", preset: "claude_code", append },
      abortController: abort,
      env: { ...process.env, SF_PY: PY, PYTHONIOENCODING: "utf-8" },
    },
  });

  let result = null;
  const subagentOf = new Map();
  for await (const m of q) {
    if (m.type === "system" && m.subtype === "init") {
      emit({ type: "session", stage, model: m.model, skills: m.skills, agents: m.agents, session_id: m.session_id });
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
