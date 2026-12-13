// Permission policy for headless Claude runs (the SDK's canUseTool callback).
// Claude may read the repo, write only inside the current job (and styles/), and run
// only media tooling. Everything else is denied with a message so the agent can adapt.
import path from "node:path";
import { ROOT, STYLES_DIR } from "./config.mjs";

const ALWAYS_ALLOW = new Set(["Agent", "Task", "Skill", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "ToolSearch"]);
const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const BIN_OK = new Set([
  "python3", "python", "py", "ffmpeg", "ffprobe", "yt-dlp", "npx",
  "ls", "dir", "mkdir", "cp", "mv", "cat", "head", "tail", "wc", "echo", "printf", "cd", "pwd", "test", "true", "stat", "file", "du", "sort", "jq",
]);

const inside = (p, base) => {
  const rel = path.relative(base, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

function resolveIn(p) {
  if (!p) return null;
  return path.isAbsolute(p) ? path.resolve(p) : path.resolve(ROOT, p);
}

function bashVerdict(cmd, jobDir) {
  if (/\bsudo\b|\bcurl\b|\bwget\b|\bssh\b|\bscp\b|\bnc\b|\bchmod\b|\bchown\b|>\s*\/dev\/(sd|disk)|\bmkfs\b|\bdd\b/.test(cmd))
    return "network, privilege and disk commands are not allowed in StyleForge jobs";
  if (/\brm\b|\brmdir\b|\bdel\b|Remove-Item/.test(cmd))
    return "deleting files is not allowed; write new files instead (e.g. *_v2) or overwrite with the tool";
  const segments = cmd.split(/&&|\|\||;|\||\n/).map((s) => s.trim()).filter(Boolean);
  for (let seg of segments) {
    seg = seg.replace(/^(\w+=("[^"]*"|'[^']*'|\S+)\s+)+/, ""); // strip VAR=value prefixes
    seg = seg.replace(/^\(+/, "");
    const bin = path.basename(seg.split(/\s+/)[0] || "").replace(/\.exe$/i, "");
    if (!BIN_OK.has(bin)) return `command '${bin}' is not allowed. Allowed: ${[...BIN_OK].join(", ")}`;
    if (bin === "npx") {
      const pkg = (seg.split(/\s+/).slice(1).find((t) => !t.startsWith("-")) || "").replace(/@[^/]*$/, "");
      if (!["hyperframes", "remotion", "@remotion/cli", "iart-motion"].includes(pkg))
        return "npx may only run hyperframes, remotion or iart-motion render CLIs";
    }
    if (["python3", "python", "py"].includes(bin)) {
      const ok = /\btools[\\/][\w-]+\.py\b/.test(seg) || /\.claude[\\/]skills[\\/]/.test(seg) || /\s-c\s/.test(seg) || /\s-m\s+(json\.tool|yt_dlp)\b/.test(seg);
      if (!ok) return "python may only run tools/*.py, `-c` one-liners, or -m json.tool / yt_dlp";
    }
  }
  // output redirection must target the job folder
  const redirs = [...cmd.matchAll(/(?<![<2&])>>?\s*("?)([^\s"&|;]+)\1/g)].map((m) => m[2]).filter((t) => t !== "/dev/null" && !t.startsWith("&"));
  for (const t of redirs) {
    const abs = resolveIn(t);
    if (!inside(abs, jobDir)) return `redirect target ${t} is outside the job folder`;
  }
  return null;
}

export function makePolicy(jobDir, onDecision = () => {}) {
  return async (toolName, input) => {
    let deny = null;
    if (ALWAYS_ALLOW.has(toolName)) {
      // ok
    } else if (READ_TOOLS.has(toolName)) {
      const p = resolveIn(input.file_path || input.path || ROOT);
      if (!inside(p, ROOT)) deny = "reads are limited to the StyleForge folder";
    } else if (WRITE_TOOLS.has(toolName)) {
      const p = resolveIn(input.file_path || input.notebook_path);
      if (!p || !(inside(p, jobDir) || inside(p, STYLES_DIR))) deny = `writes are limited to the job folder (${path.relative(ROOT, jobDir)})`;
    } else if (toolName === "Bash") {
      deny = bashVerdict(String(input.command || ""), jobDir);
    } else if (toolName.startsWith("mcp__")) {
      // MCP tools the user configured in .mcp.json (e.g. ComfyUI) are allowed
    } else {
      deny = `${toolName} is not available in StyleForge jobs`;
    }
    onDecision({ tool: toolName, allowed: !deny, reason: deny || undefined });
    return deny ? { behavior: "deny", message: deny } : { behavior: "allow", updatedInput: input };
  };
}

export { bashVerdict };
