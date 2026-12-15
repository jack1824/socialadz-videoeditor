// Per-stage setup of Claude job sessions: which project agents a stage hands work to and which skills the
// session may load. Everything else is switched off for job sessions only, through the Agent SDK's flag-settings
// layer (the highest user-controlled settings source):
//   - every plugin that .claude/settings.json enables (dev plugins for interactive work) -> enabledPlugins: false
//   - every project skill not used by the stage (or preloaded by one of its agents) -> skillOverrides: "off"
//   - Claude Code's bundled skills -> disableBundledSkills (+ EXTRA_SKILLS_OFF); claude.ai connectors -> disableClaudeAiConnectors
// Interactive `claude` sessions in the repo are unchanged: they still load the plugins and every add-on skill.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";

// agents: the project subagents (.claude/agents/<name>.md) the stage prompt delegates to.
// skills: what the stage's main session lists and may invoke (the SDK `skills` option); keep it <= 8.
// Skills an agent preloads (its frontmatter `skills:`) stay switched on for that agent.
const VIDEO_EDITOR_SKILLS = ["render-edit", "plan-edit", "color-match", "social-captions"];
const PHOTO_SKILLS = ["color-match", "photo-style"];

export const STAGES = {
  analyze: { agents: ["style-analyst"], skills: ["analyze-reference"] },
  // T11 (creative brief) is not wired yet; the row exists so its budget and effort live in one place.
  brief: { agents: [], skills: [] },
  // The plan stage runs edit-planner, then motion-designer / sound-designer when the style calls for them.
  plan: {
    agents: ["edit-planner", "motion-designer", "sound-designer"],
    skills: ["plan-edit", "timeline-edit", "color-match", "motion-graphics", "sound-design", "hyperframes", "lower-thirds"],
  },
  motion: {
    agents: ["motion-designer"],
    skills: ["motion-graphics", "timeline-edit", "hyperframes", "hyperframes-cli", "lower-thirds", "animation-principles"],
  },
  sound: { agents: ["sound-designer"], skills: ["sound-design", "timeline-edit"] },
  render: { agents: ["video-editor"], skills: VIDEO_EDITOR_SKILLS },
  fix: { agents: ["video-editor"], skills: VIDEO_EDITOR_SKILLS },
  repair: { agents: ["video-editor"], skills: ["render-edit", "plan-edit"] },
  review: { agents: ["qc-reviewer"], skills: ["qc-check"] },
  studio: {
    agents: ["edit-planner", "motion-designer", "sound-designer", "video-editor"],
    skills: ["timeline-edit", "plan-edit", "motion-graphics", "sound-design"],
  },
  photo_plan: { agents: ["photo-editor"], skills: PHOTO_SKILLS },
  photo_render: { agents: ["photo-editor"], skills: PHOTO_SKILLS },
  photo_review: { agents: ["qc-reviewer"], skills: ["qc-check", "photo-style"] },
  photo_fix: { agents: ["photo-editor"], skills: PHOTO_SKILLS },
};

// Skills Claude Code itself adds on this machine (from its built-in plugins) that disableBundledSkills leaves on.
// Found with `node doctor.mjs --sessions`; add a name here if a new one shows up in a job's session event.
export const EXTRA_SKILLS_OFF = ["design", "doctor", "plugin-authoring"];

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
