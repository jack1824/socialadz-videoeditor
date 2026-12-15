// Per-stage setup of Claude job sessions: which project agents a stage hands work to and which skills the
// session may load. Everything else is switched off for job sessions only, through the Agent SDK's flag-settings
// layer (the highest user-controlled settings source):
//   - every plugin that .claude/settings.json enables (dev plugins for interactive work) -> enabledPlugins: false
//   - every project skill not used by the stage (or preloaded by one of its agents) -> skillOverrides: "off"
//   - Claude Code's bundled skills -> disableBundledSkills (+ EXTRA_SKILLS_OFF); claude.ai connectors -> disableClaudeAiConnectors
// Interactive `claude` sessions in the repo are unchanged: they still load the plugins and every add-on skill.
import fs from "node:fs";
import path from "node:path";
import { ROOT, MODEL, JOB_BUDGET_USD, STAGE_BUDGETS_USD, MIN_STAGE_BUDGET_USD } from "./config.mjs";

// agents: the project subagents (.claude/agents/<name>.md) the stage prompt delegates to.
// skills: what the stage's main session lists and may invoke (the SDK `skills` option); keep it <= 8.
// Skills an agent preloads (its frontmatter `skills:`) stay switched on for that agent.
// effort: reasoning effort of the stage session (high for brief/plan/critic, medium otherwise). Agents without an
//   `effort:` line inherit it; motion-designer and sound-designer pin medium in their frontmatter.
// budget: key into STAGE_BUDGETS_USD (config.mjs).
// topLevel: the stage's own agent (agents[0]) runs as the session itself: its prompt (.claude/agents/<name>.md body)
//   is appended to the system prompt and the Agent tool is off, so no coordinator relays the work (T05/T06).
// denyScripts: tools/*.py the stage's session may not run (the job policy refuses them), e.g. render_edl.py where the
//   orchestrator renders after the stage.
// maxTurns: turn cap of the stage (default SF_MAX_TURNS).
// output: the stage's structured-output schema (orchestrator/schemas/<output>.json, default stage_result); a stage that
//   ends without it counts as failed (T13).
// disallow: tools the stage's session does not get (besides the Agent tool for top-level stages).
// The video render is not a Claude stage: pipeline.mjs `finish` runs the tools; `repair` runs only when a tool fails.
const VIDEO_EDITOR_SKILLS = ["render-edit", "plan-edit", "color-match", "social-captions"];
const PHOTO_SKILLS = ["color-match", "photo-style"];
const NO_RENDER = ["render_edl.py"];
const READ_ONLY = ["Bash", "Write", "Edit", "NotebookEdit"]; // judges and directors look and decide; the orchestrator writes their result

export const STAGES = {
  analyze: { agents: ["style-analyst"], skills: ["analyze-reference"], effort: "medium", budget: "analyze" },
  // T11: the creative-director writes the creative brief (structured output -> plan/creative_brief.json) before planning.
  brief: { agents: ["creative-director"], skills: ["creative-brief", "platform-profiles", "brand-kit"], effort: "high", budget: "brief", topLevel: true, output: "creative_brief", disallow: READ_ONLY },
  // Plan, motion and sound run their specialist as the session itself (T06). The planner ends with tools/validate_plan.py;
  // the orchestrator renders the rough cut, stills and animatic after it (render_edl.py is refused in these stages).
  // motion / sound run only when the planner asks for them in plan/passes.json.
  plan: { agents: ["edit-planner"], skills: ["plan-edit", "timeline-edit", "color-match", "platform-profiles", "brand-kit"], effort: "high", budget: "plan", topLevel: true, denyScripts: NO_RENDER },
  motion: {
    agents: ["motion-designer"],
    skills: ["motion-graphics", "timeline-edit", "hyperframes", "hyperframes-cli", "lower-thirds", "animation-principles", "platform-profiles", "brand-kit"],
    effort: "medium",
    budget: "motion",
    topLevel: true,
    denyScripts: NO_RENDER,
  },
  sound: { agents: ["sound-designer"], skills: ["sound-design", "timeline-edit"], effort: "medium", budget: "sound", topLevel: true, denyScripts: NO_RENDER },
  // One Claude session when a deterministic step (validation, render, QC hard check) fails; the orchestrator retries once.
  repair: { agents: ["video-editor"], skills: VIDEO_EDITOR_SKILLS, effort: "medium", budget: "repair", topLevel: true, denyScripts: NO_RENDER, maxTurns: 20 },
  // T13: the rubric critic runs as the session; its structured output is written to qc/review.json by the orchestrator.
  review: { agents: ["qc-reviewer"], skills: ["qc-check", "platform-profiles"], effort: "high", budget: "critic", topLevel: true, output: "review", disallow: READ_ONLY },
  studio: {
    agents: ["edit-planner", "motion-designer", "sound-designer"],
    skills: ["timeline-edit", "plan-edit", "motion-graphics", "sound-design", "brand-kit"],
    effort: "medium",
    budget: "studio",
  },
  photo_plan: { agents: ["photo-editor"], skills: PHOTO_SKILLS, effort: "medium", budget: "photo" },
  photo_render: { agents: ["photo-editor"], skills: PHOTO_SKILLS, effort: "medium", budget: "photo" },
  photo_review: { agents: ["qc-reviewer"], skills: ["qc-check", "photo-style"], effort: "medium", budget: "photo" },
  photo_fix: { agents: ["photo-editor"], skills: PHOTO_SKILLS, effort: "medium", budget: "photo" },
};

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Model, effort and stage budget cap of a stage. Env: SF_MODEL, SF_EFFORT_<STAGE>, SF_BUDGET_<KEY> (config.mjs). */
export function stageModel(stage, env = process.env) {
  const s = stageInfo(stage);
  const e = env[`SF_EFFORT_${stage.toUpperCase()}`];
  return {
    model: MODEL,
    effort: EFFORTS.includes(e) ? e : s.effort,
    budgetKey: s.budget,
    stageBudgetUsd: STAGE_BUDGETS_USD[s.budget],
  };
}

export class BudgetError extends Error {}

const money = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;

/**
 * Budget for the next run of `stage` when the job has already spent `spentUsd`:
 * maxBudgetUsd = min(stage cap, job cap - spent). Throws BudgetError (a message for the user) when too little is left.
 */
export function stageBudget(stage, spentUsd = 0, { jobBudgetUsd = JOB_BUDGET_USD, minUsd = MIN_STAGE_BUDGET_USD } = {}) {
  const { stageBudgetUsd, budgetKey } = stageModel(stage);
  const spent = Math.max(0, Number(spentUsd) || 0);
  const left = Math.round((jobBudgetUsd - spent) * 10000) / 10000;
  if (left < minUsd) {
    throw new BudgetError(
      `Job budget used up: ${money(spent)} of ${money(jobBudgetUsd)} spent on Claude, so the '${stage}' stage was not started. ` +
        `Raise SF_BUDGET_JOB (now ${jobBudgetUsd}) and restart the server, then press Resume.`,
    );
  }
  const maxBudgetUsd = Math.min(stageBudgetUsd, left);
  return {
    maxBudgetUsd,
    stageBudgetUsd,
    jobBudgetUsd,
    jobLeftUsd: left,
    limitedBy: maxBudgetUsd < stageBudgetUsd ? "job" : "stage",
    envVar: maxBudgetUsd < stageBudgetUsd ? "SF_BUDGET_JOB" : `SF_BUDGET_${budgetKey.toUpperCase()}`,
  };
}

/** One-line message for a stage that stopped on its own budget / turn limit. */
export function stopMessage(stage, subtype, { costUsd = 0, budget = null, maxTurns = null } = {}) {
  if (subtype === "error_max_budget_usd" && budget) {
    const what = budget.limitedBy === "job" ? `what was left of the job budget (${money(budget.maxBudgetUsd)} of ${money(budget.jobBudgetUsd)})` : `its ${money(budget.maxBudgetUsd)} budget`;
    return `The '${stage}' stage stopped: it reached ${what} after spending ${money(costUsd)}. Raise ${budget.envVar} and restart the server, then press Resume (or simplify the request).`;
  }
  if (subtype === "error_max_turns") return `The '${stage}' stage stopped after ${maxTurns ?? "the maximum"} turns without finishing. Raise SF_MAX_TURNS or simplify the request, then press Resume.`;
  return `Claude stage '${stage}' ended with ${subtype}`;
}

// Skills Claude Code itself adds on this machine (from its built-in plugins) that disableBundledSkills leaves on.
// Found with `node doctor.mjs --sessions`; add a name here if a new one shows up in a job's session event.
export const EXTRA_SKILLS_OFF = ["design", "doctor", "plugin-authoring"];

/** The agent whose prompt the stage's session runs with (top-level stages), else null. */
export function stageAgent(stage) {
  const s = stageInfo(stage);
  return s.topLevel ? s.agents[0] || null : null;
}

/** Body of .claude/agents/<name>.md without its frontmatter ("" if missing). */
export function agentPrompt(agent, root = ROOT) {
  try {
    return fs.readFileSync(path.join(root, ".claude", "agents", `${agent}.md`), "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
  } catch {
    return "";
  }
}

export function stageInfo(stage) {
  const s = STAGES[stage];
  if (!s) throw new Error(`unknown Claude stage '${stage}' (no row in orchestrator/stages.mjs)`);
  return s;
}

// --- what is on disk -------------------------------------------------------------------------------------

function frontmatter(file) {
  try {
    const m = fs.readFileSync(file, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) return {};
    const out = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([\w-]+):\s*(.*)$/);
      if (kv) out[kv[1]] = kv[2].trim();
    }
    return out;
  } catch {
    return {};
  }
}

const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);

/** Skills an agent preloads (frontmatter `skills:`); [] if the agent file is missing. */
export function agentSkills(agent, root = ROOT) {
  return list(frontmatter(path.join(root, ".claude", "agents", `${agent}.md`)).skills);
}

/** Every project skill (.claude/skills/<dir>/SKILL.md) by its name (frontmatter `name`, else the folder). */
export function projectSkills(root = ROOT) {
  const dir = path.join(root, ".claude", "skills");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((d) => fs.existsSync(path.join(dir, d, "SKILL.md")))
    .map((d) => frontmatter(path.join(dir, d, "SKILL.md")).name || d)
    .sort();
}

/** Plugin ids that the repo's .claude/settings.json turns on (kept there for interactive sessions). */
export function projectPlugins(root = ROOT) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"));
    return Object.keys(s.enabledPlugins || {});
  } catch {
    return [];
  }
}

// --- per-stage session options ---------------------------------------------------------------------------

/** Skills the stage's session may use: its own list plus what its agents preload. */
export function stageSkillUniverse(stage, root = ROOT) {
  const s = stageInfo(stage);
  return [...new Set([...s.skills, ...s.agents.flatMap((a) => agentSkills(a, root))])];
}

/**
 * Flag settings for a job session of this stage. Only switches things off; permissions and hooks are not
 * touched here (the per-job policy is passed as a PreToolUse hook + canUseTool in claude.mjs).
 */
export function jobSessionSettings(stage, root = ROOT) {
  const keep = new Set(stageSkillUniverse(stage, root));
  const skillOverrides = {};
  for (const name of [...projectSkills(root), ...EXTRA_SKILLS_OFF]) if (!keep.has(name)) skillOverrides[name] = "off";
  const enabledPlugins = {};
  for (const id of projectPlugins(root)) enabledPlugins[id] = false;
  return { enabledPlugins, skillOverrides, disableBundledSkills: true, disableClaudeAiConnectors: true };
}

/** The SDK query() options that scope a job session to its stage. */
export function stageSessionOptions(stage, root = ROOT) {
  return { skills: [...stageInfo(stage).skills], settings: jobSessionSettings(stage, root) };
}
