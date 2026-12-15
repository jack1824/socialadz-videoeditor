// Permission policy for headless Claude runs. Claude may read the repo, write only inside the current job (and
// styles/ for presets), and run only media tooling plus read-only helpers. Everything else is denied with a one-line
// message that names the nearest allowed alternative, so the agent can adapt.
//
// Enforcement (T02): makePolicy() returns the SDK canUseTool callback with a PreToolUse hook attached
// (policy.hooks). Claude Code evaluates hooks -> deny rules -> ask rules -> permission mode -> allow rules ->
// canUseTool, so a project allow rule such as Edit(/workspace/**) would skip canUseTool; the hook runs first, also
// inside subagents, and denies before any allow rule is looked at. canUseTool stays as a second line and reuses the
// hook's verdict for the same tool call.
//
// Bash commands are parsed by a small shell tokenizer (quotes, $'..', heredocs, $(..), backticks, redirects, &&, ||,
// ;, |, newlines, ( ), for/while/if keywords) instead of splitting on ; and | inside quoted strings.
import fs from "node:fs";
import path from "node:path";
import { ROOT, STYLES_DIR } from "./config.mjs";

// StructuredOutput: how a stage returns its schema-checked result (outputFormat, T13); it has no side effects.
const ALWAYS_ALLOW = new Set(["Agent", "Task", "Skill", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "ToolSearch", "StructuredOutput"]);
const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
// MCP servers from the repo's .mcp.json (source "project"/"local") or passed by the orchestrator ("sdk").
// claude.ai connectors, plugin servers and servers inherited from a parent session are refused.
const MCP_SOURCES_OK = new Set(["project", "local", "sdk"]);

// ---------- messages (one line each, with the nearest allowed alternative) ----------
const MSG = {
  delete: "deleting files is not allowed in StyleForge jobs; write a new file (e.g. name_v2.json) or overwrite the old one instead",
  network: "network access is not allowed in StyleForge jobs; work with the files already in the job (the orchestrator fetched the reference into <job>/reference/)",
  privilege: "privilege, permission and disk commands are not allowed in StyleForge jobs",
  shell: "starting shells or other programs is not allowed in StyleForge jobs; run tools/*.py, ffmpeg, ffprobe or npx hyperframes directly",
  unknown: (b) =>
    `command '${b}' is not allowed in StyleForge jobs; use tools/*.py, ffmpeg, ffprobe, jq or tools/jsonq.py for JSON, npx hyperframes, ` +
    "or read-only helpers (ls, cat, head, tail, wc, grep, rg, find, sed -n, awk, sort, uniq, cut)",
  python:
    "python may run tools/*.py, skill scripts, .py files in the job folder, -c code or -m json.tool; to query JSON use tools/jsonq.py",
};

const DELETE_BINS = new Set(["rm", "rmdir", "unlink", "shred", "srm", "trash", "del", "Remove-Item", "erase", "rd"]);
const NETWORK_BINS = new Set(["curl", "wget", "ssh", "scp", "sftp", "ftp", "nc", "ncat", "netcat", "telnet", "rsync", "yt-dlp", "youtube-dl", "aria2c", "http", "https", "ping", "dig", "nslookup"]);
const PRIV_BINS = new Set(["sudo", "su", "doas", "chmod", "chown", "chgrp", "chflags", "mkfs", "dd", "diskutil", "mount", "umount", "launchctl", "kill", "killall", "pkill", "shutdown", "reboot", "defaults", "security", "xattr"]);
const SHELL_BINS = new Set(["bash", "sh", "zsh", "dash", "fish", "ksh", "csh", "tcsh", "eval", "exec", "source", ".", "xargs", "env", "nohup", "nice", "timeout", "time", "watch", "node", "deno", "bun", "npm", "pnpm", "yarn", "pip", "pip3", "uv", "brew", "git", "osascript", "open", "perl", "ruby", "php", "lua", "make", "command", "builtin", "trap", "alias", "crontab", "at", "screen", "tmux", "script", "ln", "tee", "touch", "install", "patch", "tar", "zip", "unzip", "gzip", "gunzip", "sqlite3"]);
const READ_ONLY_BINS = new Set([
  "cd", "pwd", "true", "false", "test", "[", "echo", "printf", "ls", "dir", "cat", "head", "tail", "wc", "stat", "du", "jq",
  "grep", "egrep", "fgrep", "rg", "cut", "tr", "basename", "dirname", "cmp", "diff", "comm", "realpath", "seq", "sleep", "nl",
  "file", "find", "sed", "awk", "gawk", "sort", "uniq", "mkdir", "cp", "mv", "set", "md5", "shasum", "read", "[[", ":", "exit", "date",
]);
// first positional argument is a pattern/program, not a file
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "jq", "sed", "awk", "gawk"]);
// variables that change what a command loads or runs
const PROTECTED_VARS = /^(PATH|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PYTHONUSERBASE|PYTHONINSPECT|NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|IFS|PS4|PROMPT_COMMAND|LD_\w+|DYLD_\w+|SF_PY|HOME|SHELL|ZDOTDIR)$/;
const PY_BIN = /^(python(\d+(\.\d+)?)?|py)$/;
const NPX_OK = ["hyperframes", "iart-motion"];

const inside = (p, base) => {
  if (!p || !base) return false;
  const rel = path.relative(base, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
const DEVICES = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "-"]);

// ======================================================================================================
// Shell tokenizer
// ======================================================================================================
class ParseError extends Error {}

// A word is a list of parts: {lit} literal text, {v} variable expansion, {sub} command substitution.
function newWord() {
  return { parts: [], quoted: false, glob: false, tilde: false, brace: false };
}
function addLit(w, s) {
  const last = w.parts[w.parts.length - 1];
  if (last && "lit" in last) last.lit += s;
  else w.parts.push({ lit: s });
}
const isLit = (w) => w && w.parts.every((p) => "lit" in p);
const litText = (w) => (w ? w.parts.map((p) => ("lit" in p ? p.lit : "\u0000")).join("") : "");
const plainWord = (w) => (w && isLit(w) && !w.quoted && !w.glob ? litText(w) : null);

// index of the ")" matching the "(" just before `start`, skipping quoted text and nested parens
function findClose(src, start, open = "(", close = ")") {
  let depth = 1;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") { i++; continue; }
    if (c === "'") { const j = src.indexOf("'", i + 1); if (j < 0) break; i = j; continue; }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  throw new ParseError(`unclosed ${open}`);
}

export function parseShell(src) {
  const items = [];
  let words = [];
  let redirs = [];
  let subs = [];
  let w = null;
  let pending = null; // redirect waiting for its target word
  const heredocs = [];
  let i = 0;
  const n = src.length;
  const startWord = () => (w ||= newWord());
  const endWord = () => {
    if (!w) return;
    if (pending) {
      pending.target = w;
      if (pending.op === "<<" || pending.op === "<<-") {
        pending.delim = litText(w);
        pending.quotedDelim = w.quoted;
        heredocs.push(pending);
      }
      redirs.push(pending);
      pending = null;
    } else words.push(w);
    w = null;
  };
  const endSeg = (op) => {
    endWord();
    if (pending) throw new ParseError(`redirect '${pending.op}' has no target`);
    if (words.length || redirs.length || subs.length) items.push({ type: "cmd", words, redirs, subs });
    words = [];
    redirs = [];
    subs = [];
    if (op) items.push({ type: "sep", op });
  };
  const readHeredocs = () => {
    while (heredocs.length) {
      const h = heredocs.shift();
      const lines = [];
      for (;;) {
        if (i >= n) throw new ParseError(`heredoc '${h.delim}' is not terminated`);
        let j = src.indexOf("\n", i);
        if (j < 0) j = n;
        let line = src.slice(i, j);
        i = j + 1;
        if (h.op === "<<-") line = line.replace(/^\t+/, "");
        if (line === h.delim) break;
        lines.push(line);
      }
      h.body = lines.join("\n");
    }
  };
  // $... at src[k] (k points at "$"); appends to word w; returns the next index
  const readDollar = (k) => {
    const c1 = src[k + 1];
    if (c1 === "(" && src[k + 2] === "(") {
      const end = findClose(src, k + 3);
      const inner = src.slice(k + 3, end);
      if (/\$\(|`/.test(inner)) throw new ParseError("command substitution inside $((...))");
      if (src[end + 1] !== ")") throw new ParseError("unclosed $((");
      w.parts.push({ v: "((arith))" });
      return end + 2;
    }
    if (c1 === "(") {
      const end = findClose(src, k + 2);
      subs.push(src.slice(k + 2, end));
      w.parts.push({ sub: true });
      return end + 1;
    }
    if (c1 === "{") {
      const end = findClose(src, k + 2, "{", "}");
      const inner = src.slice(k + 2, end);
      if (/\$\(|`/.test(inner)) throw new ParseError("command substitution inside ${...}");
      const m = inner.match(/^[A-Za-z_]\w*$/);
      w.parts.push({ v: m ? inner : `{${inner}}` });
      return end + 1;
    }
    const m = src.slice(k + 1).match(/^([A-Za-z_]\w*|[0-9@*#?$!-])/);
    if (m) {
      w.parts.push({ v: m[1] });
      return k + 1 + m[1].length;
    }
    addLit(w, "$");
    return k + 1;
  };

  while (i < n) {
    const c = src[i];
    if (c === "\\") {
      if (src[i + 1] === "\n") { i += 2; continue; }
      startWord();
      w.quoted = true;
      addLit(w, src[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) throw new ParseError("unclosed single quote");
      startWord();
      w.quoted = true;
      addLit(w, src.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    if (c === "$" && src[i + 1] === "'") {
      // ANSI-C quoting $'...'
      startWord();
      w.quoted = true;
      let j = i + 2;
      let s = "";
      const esc = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', a: "\x07", b: "\b", e: "\x1b", f: "\f", v: "\v", 0: "\0" };
      while (j < n && src[j] !== "'") {
        if (src[j] === "\\" && j + 1 < n) { s += esc[src[j + 1]] ?? "\\" + src[j + 1]; j += 2; }
        else s += src[j++];
      }
      if (j >= n) throw new ParseError("unclosed $'...'");
      addLit(w, s);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      startWord();
      w.quoted = true;
      let j = i + 1;
      for (;;) {
        if (j >= n) throw new ParseError("unclosed double quote");
        const d = src[j];
        if (d === '"') { j++; break; }
        if (d === "\\") {
          const e = src[j + 1];
          if (e === "\n") { j += 2; continue; }
          if (e === "$" || e === "`" || e === '"' || e === "\\") { addLit(w, e); j += 2; continue; }
          addLit(w, "\\");
          j++;
          continue;
        }
        if (d === "$") { j = readDollar(j); continue; }
        if (d === "`") {
          const end = src.indexOf("`", j + 1);
          if (end < 0) throw new ParseError("unclosed backtick");
          subs.push(src.slice(j + 1, end));
          w.parts.push({ sub: true });
          j = end + 1;
          continue;
        }
        addLit(w, d);
        j++;
      }
      i = j;
      continue;
    }
    if (c === "`") {
      const end = src.indexOf("`", i + 1);
      if (end < 0) throw new ParseError("unclosed backtick");
      startWord();
      subs.push(src.slice(i + 1, end));
      w.parts.push({ sub: true });
      i = end + 1;
      continue;
    }
    if (c === "$") { startWord(); i = readDollar(i); continue; }
    if (c === "#" && !w) {
      const j = src.indexOf("\n", i);
      i = j < 0 ? n : j;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { endWord(); i++; continue; }
    if (c === "\n") { endSeg("\n"); i++; readHeredocs(); continue; }
    if (c === ";") { endSeg(";"); i += src[i + 1] === ";" ? 2 : 1; continue; }
    if (c === "&") {
      if (src[i + 1] === "&") { endSeg("&&"); i += 2; continue; }
      if (src[i + 1] === ">") {
        endWord();
        if (pending) throw new ParseError("redirect has no target");
        const op = src[i + 2] === ">" ? "&>>" : "&>";
        pending = { op, fd: "&" };
        i += op.length;
        continue;
      }
      endSeg("&");
      i++;
      continue;
    }
    if (c === "|") {
      if (src[i + 1] === "|") { endSeg("||"); i += 2; continue; }
      const op = src[i + 1] === "&" ? "|&" : "|";
      endSeg(op);
      i += op.length;
      continue;
    }
    if (c === "(") {
      if (w) throw new ParseError("'(' inside a word (arrays and functions are not supported)");
      endSeg("(");
      i++;
      continue;
    }
    if (c === ")") { endSeg(")"); i++; continue; }
    if (c === "<" || c === ">") {
      if (src[i + 1] === "(") throw new ParseError("process substitution <(...) / >(...) is not supported");
      let fd = null;
      if (w && isLit(w) && !w.quoted && /^\d+$/.test(litText(w))) { fd = litText(w); w = null; }
      else endWord();
      if (pending) throw new ParseError("redirect has no target");
      const ops = c === ">" ? [">>", ">|", ">&", ">"] : ["<<<", "<<-", "<<", "<&", "<>", "<"];
      const op = ops.find((o) => src.startsWith(o, i));
      pending = { op, fd };
      i += op.length;
      continue;
    }
    startWord();
    if (!w.parts.length && c === "~") w.tilde = true;
    if (c === "*" || c === "?" || c === "[") w.glob = true;
    if (c === "{" && /^\{[^{}\s]*,[^{}\s]*\}/.test(src.slice(i))) w.brace = true;
    addLit(w, c);
    i++;
  }
  endSeg(null);
  if (heredocs.length) throw new ParseError(`heredoc '${heredocs[0].delim}' has no body`);
  return items;
}

// ======================================================================================================
// Bash verdict
// ======================================================================================================

// Value of a word with known variables substituted; null if it depends on anything unknown.
function expandWord(w, vars) {
  if (!w || w.tilde || w.brace) return null;
  let s = "";
  for (const p of w.parts) {
    if ("lit" in p) s += p.lit;
    else if ("v" in p && vars.has(p.v) && vars.get(p.v) != null) s += vars.get(p.v);
    else return null;
  }
  return s;
}

// first plain word of a segment after the keywords that only open a block ("do", "then", ...)
function leadWord(seg) {
  for (const w of seg.words || []) {
    const k = plainWord(w);
    if (["do", "then", "else", "elif", "{", "!"].includes(k)) continue;
    return k;
  }
  return null;
}

const LOOP_MAX = 64;
// `for NAME in w1 w2 ...` whose words are plain literals (no $, globs, braces, ~, $(..) or backticks): {name, values}
function literalLoop(seg) {
  const words = (seg.words || []).slice();
  while (words.length && ["do", "then", "else", "elif", "{", "!"].includes(plainWord(words[0]))) words.shift();
  if (plainWord(words[0]) !== "for" || plainWord(words[2]) !== "in") return null;
  const name = plainWord(words[1]);
  if (!name || !/^[A-Za-z_]\w*$/.test(name) || seg.subs?.length || seg.redirs?.length) return null;
  const list = words.slice(3);
  if (list.length > LOOP_MAX) return null;
  const values = [];
  for (const w of list) {
    if (w.glob || w.brace || w.tilde || !w.parts.every((p) => "lit" in p)) return null;
    values.push(w.parts.map((p) => p.lit).join(""));
  }
  return { name, values };
}

// index of the segment holding the `done` that closes the loop opened at items[i] (-1 if none)
function loopEnd(items, i) {
  let depth = 0;
  for (let k = i; k < items.length; k++) {
    const it = items[k];
    if (it.type === "sep") continue;
    const lead = leadWord(it);
    if (["for", "while", "until"].includes(lead)) depth++;
    if (plainWord(it.words?.[0]) === "done" || (it.words || []).some((w, n) => n > 0 && plainWord(w) === "done" && plainWord(it.words[n - 1]) === "done")) depth--;
    if (depth === 0) return k;
  }
  return -1;
}

function resolveFrom(cwd, p) {
  if (p == null) return null;
  if (path.isAbsolute(p)) return path.resolve(p);
  return cwd ? path.resolve(cwd, p) : null;
}

const isOption = (t) => t != null && t.startsWith("-") && t !== "-";

class Checker {
  constructor({ jobDir, root, stylesDir, denyScripts = [] }) {
    this.jobDir = jobDir;
    this.root = root;
    this.stylesDir = stylesDir;
    this.denyScripts = new Set(denyScripts); // tools/*.py this stage may not run (the orchestrator runs them)
    this.relJob = path.relative(root, jobDir).split(path.sep).join("/") || jobDir;
  }

  // a path the command will write: must resolve inside the job folder (or styles/ when allowStyles)
  writeTarget(w, st, what = "output", { allowStyles = false } = {}) {
    const t = typeof w === "string" ? w : expandWord(w, st.vars);
    if (t == null) return `${what} must be a plain path inside the job folder (${this.relJob}), not a variable, ~ or {a,b} pattern`;
    if (DEVICES.has(t) || t.startsWith("pipe:")) return null;
    if (/^[a-z][\w+.-]*:\/\//i.test(t)) return MSG.network;
    const abs = resolveFrom(st.cwd, t);
    if (abs && (inside(abs, this.jobDir) || (allowStyles && inside(abs, this.stylesDir)))) return null;
    return `${what} ${t} is outside the job folder; write inside ${this.relJob}/`;
  }

  // a path the command will read: anywhere in the repo; unknown values are let through (reads only)
  readPath(w, st) {
    if (w?.tilde) return "reads are limited to the StyleForge folder (no ~ paths)";
    const t = typeof w === "string" ? w : expandWord(w, st.vars);
    if (t == null || DEVICES.has(t)) return null;
    if (/^[a-z][\w+.-]*:\/\//i.test(t) && !t.startsWith("file:")) return MSG.network;
    const abs = resolveFrom(st.cwd, t.replace(/^file:/, ""));
    if (!abs || inside(abs, this.root) || /^\/dev\/fd\//.test(abs)) return null;
    return `reads are limited to the StyleForge folder (${t} is outside it)`;
  }

  bash(cmd, cwd, vars = new Map(), depth = 0) {
    if (depth > 3) return "command substitutions are nested too deeply; split the command";
    let items;
    try {
      items = parseShell(cmd);
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      return `could not check this command (${e.message}); split it into simpler commands`;
    }
    return this.items(items, { cwd, vars: new Map(vars) }, depth);
  }

  // Check parsed items in order. `for NAME in <literal words>; do ...; done` is checked once per word with NAME
  // bound to it (so `ffmpeg ... out_$t.jpg` is a known path); any other loop keeps NAME unknown, as before.
  items(items, st, depth) {
    const stack = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.type === "sep") {
        if (it.op === "(") stack.push(st.cwd);
        else if (it.op === ")") st.cwd = stack.length ? stack.pop() : st.cwd;
        continue;
      }
      const loop = literalLoop(it);
      if (loop) {
        const end = loopEnd(items, i);
        if (end > i) {
          for (const sub of it.subs) {
            const d = this.bash(sub, st.cwd, st.vars, depth + 1);
            if (d) return `in $(...): ${d}`;
          }
          for (const v of loop.values) {
            const d = this.items(items.slice(i + 1, end + 1), { cwd: st.cwd, vars: new Map(st.vars).set(loop.name, v) }, depth);
            if (d) return d;
          }
          st.vars.set(loop.name, loop.values.length ? loop.values[loop.values.length - 1] : null);
          i = end;
          continue;
        }
      }
      const deny = this.segment(it, st, depth);
      if (deny) return deny;
    }
    return null;
  }

  segment(seg, st, depth) {
    for (const s of seg.subs) {
      const d = this.bash(s, st.cwd, st.vars, depth + 1);
      if (d) return `in $(...): ${d}`;
    }
    let words = seg.words.slice();
    // compound-command keywords: check what follows them as a command
    for (;;) {
      const k = plainWord(words[0]);
      if (["if", "then", "else", "elif", "do", "while", "until", "!", "{"].includes(k)) { words.shift(); continue; }
      if (["fi", "done", "}"].includes(k)) { words.shift(); continue; }
      break;
    }
    const k0 = plainWord(words[0]);
    if (["case", "esac", "select", "function", "coproc"].includes(k0)) return `'${k0}' is not supported in job commands; use if/test or separate commands`;
    let loopWords = null;
    if (k0 === "for") {
      const name = plainWord(words[1]);
      if (!name || !/^[A-Za-z_]\w*$/.test(name)) return "could not check this for-loop; write it as: for f in <files>; do ...; done";
      st.vars.set(name, null); // loop variable: value unknown
      loopWords = words.slice(plainWord(words[2]) === "in" ? 3 : 2);
      words = [];
    }
    // leading NAME=value assignments
    const assigns = [];
    while (words.length && "lit" in (words[0].parts[0] || {}) && /^[A-Za-z_]\w*=/.test(words[0].parts[0].lit)) assigns.push(words.shift());
    for (const a of assigns) {
      const first = a.parts[0].lit;
      const name = first.slice(0, first.indexOf("="));
      if (PROTECTED_VARS.test(name)) return `changing ${name} is not allowed in StyleForge jobs`;
      if (!words.length) {
        const rest = { ...a, parts: [{ lit: first.slice(first.indexOf("=") + 1) }, ...a.parts.slice(1)] };
        st.vars.set(name, expandWord(rest, st.vars));
      }
    }
    for (const lw of loopWords || []) {
      const d = this.readPath(lw, st);
      if (d) return d;
    }
    // redirects
    for (const r of seg.redirs) {
      if ([">", ">>", ">|", "&>", "&>>", "<>"].includes(r.op)) {
        const d = this.writeTarget(r.target, st, "redirect target");
        if (d) return d;
      } else if (r.op === ">&" || r.op === "<&") {
        const t = expandWord(r.target, st.vars);
        if (!(t != null && /^(\d+|-)$/.test(t))) {
          const d = this.writeTarget(r.target, st, "redirect target");
          if (d) return d;
        }
      } else if (r.op === "<") {
        const d = this.readPath(r.target, st);
        if (d) return d;
      } else if ((r.op === "<<" || r.op === "<<-") && !r.quotedDelim && /\$\(|`/.test(r.body || "")) {
        return "heredocs with $(...) or backticks are not allowed; quote the delimiter (<<'EOF')";
      }
    }
    if (!words.length) return null;
    const cmdWord = expandWord(words[0], st.vars);
    if (cmdWord == null) return "write the command name out in full (no variables or substitutions)";
    const bin = path.basename(cmdWord).replace(/\.exe$/i, "");
    const args = words.slice(1);
    const d = this.command(bin, args, seg, st);
    if (d) return d;
    if (bin === "cd") st.cwd = resolveFrom(st.cwd, expandWord(args[args.length - 1], st.vars));
    return null;
  }

  command(bin, args, seg, st) {
    if (bin === "cd") {
      const t = args.length ? expandWord(args[args.length - 1], st.vars) : null;
      const abs = t != null && t !== "-" ? resolveFrom(st.cwd, t) : null;
      if (!abs || !inside(abs, this.root)) return "cd may only change to a folder inside the StyleForge repo, written out in full";
      return null;
    }
    if (["export", "declare", "local", "readonly", "typeset"].includes(bin)) {
      for (const a of args) {
        const first = "lit" in (a.parts[0] || {}) ? a.parts[0].lit : "";
        const name = first.match(/^([A-Za-z_]\w*)(=|$)/)?.[1];
        if (!name) return `${bin} may only set variables (NAME=value)`;
        if (PROTECTED_VARS.test(name)) return `changing ${name} is not allowed in StyleForge jobs`;
        if (first.includes("=")) st.vars.set(name, expandWord({ ...a, parts: [{ lit: first.slice(first.indexOf("=") + 1) }, ...a.parts.slice(1)] }, st.vars));
      }
      return null;
    }
    if (DELETE_BINS.has(bin)) return MSG.delete;
    if (NETWORK_BINS.has(bin)) return MSG.network;
    if (PRIV_BINS.has(bin)) return MSG.privilege;
    if (SHELL_BINS.has(bin)) return MSG.shell;
    if (PY_BIN.test(bin)) return this.python(args, seg, st);
    if (bin === "ffmpeg") return this.ffmpeg(args, st);
    if (bin === "ffprobe") return this.ffprobe(args, st);
    if (bin === "npx") return this.npx(args, st);
    if (!READ_ONLY_BINS.has(bin)) return MSG.unknown(bin);
    const vals = args.map((a) => expandWord(a, st.vars));
    const positional = [];
    for (let k = 0; k < args.length; k++) if (!isOption(vals[k])) positional.push(args[k]);
    switch (bin) {
      case "mkdir":
        for (const p of positional) {
          const d = this.writeTarget(p, st, "mkdir target", { allowStyles: true });
          if (d) return d;
        }
        return null;
      case "cp":
      case "mv": {
        if (vals.some((v) => v && /^-\w*t$|^--target-directory/.test(v))) return `use '${bin} <src> <dest>' (no -t)`;
        if (positional.length < 2) return null;
        const dest = positional[positional.length - 1];
        const d = this.writeTarget(dest, st, `${bin} destination`, { allowStyles: true });
        if (d) return d;
        for (const src of positional.slice(0, -1)) {
          const e = bin === "mv" ? this.writeTarget(src, st, "mv source (it is removed)", { allowStyles: true }) : this.readPath(src, st);
          if (e) return e;
        }
        return null;
      }
      case "find": {
        const bad = vals.find((v) => v && /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(v));
        if (bad === "-delete") return MSG.delete;
        if (bad) return `find ${bad} is not allowed; list the files with find and act on them in a separate command`;
        break;
      }
      case "sed": {
        if (vals.some((v) => v && /^(-i|--in-place|-[a-zA-Z]*i)/.test(v) && !/^-[nrEsu]+$/.test(v))) return "sed -i is not allowed; write the result to a new file inside the job folder (sed ... > <job>/work/x)";
        if (vals.some((v) => v === "-f" || v?.startsWith("--file"))) return "sed -f is not allowed; pass the script with -e";
        const scripts = [];
        for (let k = 0; k < args.length; k++) if (vals[k] === "-e" || vals[k] === "--expression") scripts.push(vals[k + 1] ?? "");
        if (!scripts.length) {
          const first = positional[0];
          if (first) scripts.push(expandWord(first, st.vars) ?? "");
        }
        for (const s of scripts) {
          if (/(^|[;{}\n]|\d|\$|\/)\s*[wWe](\s|$)|\/[gpiImM0-9]*[we](\s|;|$|\})/.test(s)) return "sed scripts may not write files or run commands (w/W/e); redirect the output into the job folder instead";
        }
        break;
      }
      case "awk":
      case "gawk": {
        if (vals.some((v) => v && /^(-f|-i|-l|-E|--file|--include|--load|--exec)/.test(v))) return `${bin} -f/-i/-l is not allowed; pass the program inline`;
        const prog = expandWord(positional[0], st.vars) ?? "";
        if (/system\s*\(|\|\s*getline|(^|[^|])\|(?!\|)|\bprintf?\b[^;{}\n]*>|\bfflush\b|\bclose\s*\(/.test(prog)) {
          return `${bin} programs may not run commands, use pipes or write files; redirect its output into the job folder instead`;
        }
        break;
      }
      case "sort": {
        for (let k = 0; k < vals.length; k++) {
          const v = vals[k];
          if (v === "-o" || v === "--output") { const d = this.writeTarget(args[k + 1], st, "sort -o target"); if (d) return d; }
          else if (v?.startsWith("--output=")) { const d = this.writeTarget(v.slice(9), st, "sort -o target"); if (d) return d; }
          else if (v && /^-[^-]*o./.test(v) && !v.startsWith("--")) return "write sort -o FILE with a space";
        }
        break;
      }
      case "uniq":
        if (positional.length >= 2) {
          const d = this.writeTarget(positional[1], st, "uniq output");
          if (d) return d;
        }
        break;
      case "rg":
        if (vals.some((v) => v && /^--pre/.test(v))) return "rg --pre runs a command; it is not allowed";
        break;
      case "file":
        if (vals.some((v) => v && /^-[a-zA-Z]*C/.test(v))) return "file -C writes a file; it is not allowed";
        break;
      case "set":
        if (!vals.every((v) => v && (/^[-+][a-zA-Z]+$/.test(v) || /^(pipefail|errexit|nounset|xtrace)$/.test(v)))) return "set may only change shell options (set -e, set -o pipefail)";
        return null;
      default:
        break;
    }
    // read checks on file operands
    const files = PATTERN_FIRST.has(bin) && !vals.some((v) => v === "-e" || v === "-f" || v === "--regexp") ? positional.slice(1) : positional;
    for (const f of files) {
      const d = this.readPath(f, st);
      if (d) return d;
    }
    return null;
  }

  python(args, seg, st) {
    const vals = args.map((a) => expandWord(a, st.vars));
    let code = null;
    let module = null;
    let script = null;
    let rest = [];
    let k = 0;
    for (; k < args.length; k++) {
      const v = vals[k];
      if (v == null) return "python options must be written out in full (no variables)";
      if (v === "-c" || /^-[A-Za-z]*c$/.test(v)) {
        code = args[k + 1] ? litText(args[k + 1]) : "";
        rest = args.slice(k + 2);
        break;
      }
      if (v === "-m" || /^-[A-Za-z]*m$/.test(v)) { module = vals[k + 1]; rest = args.slice(k + 2); break; }
      if (v === "-X" || v === "-W") { k++; continue; }
      if (v === "-") { rest = args.slice(k + 1); code = this.stdinCode(seg, st); if (code == null) return "python reading code from stdin is only allowed from a quoted heredoc (<<'EOF')"; break; }
      if (v.startsWith("-")) continue;
      script = v;
      rest = args.slice(k + 1);
      break;
    }
    if (code == null && !module && !script) {
      const body = this.stdinCode(seg, st);
      if (body != null) code = body;
      else if (vals.every((v) => /^(-V|--version|-h|--help|-VV)$/.test(v || ""))) return null;
      else return MSG.python;
    }
    if (module != null) {
      if (module !== "json.tool") return MSG.python;
      const pos = rest.filter((w) => !isOption(expandWord(w, st.vars)));
      if (pos[1]) return this.writeTarget(pos[1], st, "json.tool output");
      return pos[0] ? this.readPath(pos[0], st) : null;
    }
    if (script != null) {
      const abs = resolveFrom(st.cwd, script);
      if (!abs) return "could not tell which script runs (unknown working directory); use the repo-relative path tools/<name>.py";
      const toolsDir = path.join(this.root, "tools");
      if (inside(abs, toolsDir) || inside(abs, path.join(this.root, ".claude", "skills"))) {
        if (path.basename(abs) === "fetch_reference.py") return MSG.network;
        if (this.denyScripts.has(path.basename(abs))) {
          return `${path.basename(abs)} is not run in this stage: the orchestrator renders after it; check the plan with tools/validate_plan.py --job ${this.relJob}`;
        }
        return this.toolArgs(rest, st);
      }
      if (inside(abs, this.jobDir) && abs.endsWith(".py")) {
        let text;
        try {
          if (fs.statSync(abs).size > 256 * 1024) return "job scripts over 256 KB are not allowed";
          text = fs.readFileSync(abs, "utf8");
        } catch {
          return `script ${script} does not exist; write it first (inside the job folder)`;
        }
        const argv = [script, ...rest.map((w) => expandWord(w, st.vars))];
        return checkPythonCode(text, { cwd: st.cwd, jobDir: this.jobDir, argv, relJob: this.relJob });
      }
      return MSG.python;
    }
    const argv = ["-c", ...rest.map((w) => expandWord(w, st.vars))];
    return checkPythonCode(code, { cwd: st.cwd, jobDir: this.jobDir, argv, relJob: this.relJob });
  }

  stdinCode(seg, st) {
    const h = seg.redirs.find((r) => r.op === "<<" || r.op === "<<-");
    if (h) return h.body ?? "";
    const r = seg.redirs.find((x) => x.op === "<");
    if (r) {
      const t = expandWord(r.target, st.vars);
      const abs = resolveFrom(st.cwd, t);
      if (abs && inside(abs, this.jobDir)) {
        try { return fs.readFileSync(abs, "utf8"); } catch { return null; }
      }
    }
    return null;
  }

  // tools/*.py write where --job / --out point: keep them in this job
  toolArgs(rest, st) {
    const vals = rest.map((w) => expandWord(w, st.vars));
    for (let k = 0; k < rest.length; k++) {
      const v = vals[k];
      if (v == null) continue;
      const m = v.match(/^(--job|--out|--output|--out-dir|--outdir|-o|--preview|--sheet)(=(.*))?$/); // make_look/make_lut write --preview/--sheet
      if (!m) continue;
      const target = m[2] ? m[3] : rest[k + 1];
      const d = this.writeTarget(target, st, `${m[1]}`);
      if (d) return d;
    }
    return null;
  }

  ffmpeg(args, st) {
    const FLAGS = new Set(["-y", "-n", "-hide_banner", "-nostdin", "-nostats", "-stats", "-shortest", "-an", "-vn", "-sn", "-dn", "-re", "-benchmark", "-benchmark_all", "-copyts", "-start_at_zero", "-accurate_seek", "-noaccurate_seek", "-autorotate", "-noautorotate", "-ignore_unknown", "-copy_unknown", "-debug_ts", "-dump", "-hex", "-xerror", "-stdin", "-bitexact", "-apad", "-reinit_filter", "-noreinit_filter", "-dts_delta_threshold"]);
    const vals = args.map((a) => expandWord(a, st.vars));
    for (let k = 0; k < args.length; k++) {
      const v = vals[k];
      if (v != null && v.startsWith("-") && v !== "-") {
        if (FLAGS.has(v)) continue;
        const val = args[k + 1];
        const vv = vals[k + 1];
        if (v === "-i") {
          const d = this.readPath(val, st);
          if (d) return d;
        } else if (["-progress", "-vstats_file", "-passlogfile", "-report", "-attach", "-dump_attachment"].includes(v.split(":")[0])) {
          if (v === "-report") continue;
          const d = this.writeTarget(val, st, `ffmpeg ${v} target`);
          if (d) return d;
        } else if (vv && /^[a-z][\w+.-]*:\/\//i.test(vv)) {
          return MSG.network;
        }
        k++;
        continue;
      }
      const d = this.writeTarget(args[k], st, "ffmpeg output");
      if (d) return d;
    }
    // the last argument is the output in practice, even after an option this check does not know
    const last = vals[vals.length - 1];
    if (args.length > 1 && last != null && !last.startsWith("-") && vals[vals.length - 2] !== "-i") {
      const d = this.writeTarget(args[args.length - 1], st, "ffmpeg output");
      if (d) return d;
    }
    return null;
  }

  ffprobe(args, st) {
    const vals = args.map((a) => expandWord(a, st.vars));
    for (let k = 0; k < args.length; k++) {
      const v = vals[k];
      if (v === "-o") { const d = this.writeTarget(args[k + 1], st, "ffprobe -o target"); if (d) return d; k++; continue; }
      if (v != null && v.startsWith("-")) continue;
      const d = this.readPath(args[k], st);
      if (d) return d;
    }
    return null;
  }

  npx(args, st) {
    const vals = args.map((a) => expandWord(a, st.vars));
    if (vals.some((v) => v == null)) return "npx arguments must be written out in full (no variables)";
    if (vals.some((v) => /^(-p|--package|-c|--call)(=|$)/.test(v))) return "npx -p/-c is not allowed; run `npx hyperframes ...` directly";
    const pkgIdx = vals.findIndex((v) => !v.startsWith("-"));
    const pkg = (vals[pkgIdx] || "").replace(/(.)@[^/]*$/, "$1");
    if (!NPX_OK.includes(pkg)) return `npx may only run ${NPX_OK.join(", ")}`;
    const rest = vals.slice(pkgIdx + 1);
    for (let k = 0; k < rest.length; k++) {
      if (["-o", "--output", "--out"].includes(rest[k])) {
        const d = this.writeTarget(rest[k + 1], st, `npx ${pkg} output`);
        if (d) return d;
      }
    }
    if (rest[0] === "init" && rest[1] && !rest[1].startsWith("-")) {
      const d = this.writeTarget(rest[1], st, "npx init folder");
      if (d) return d;
    }
    return null;
  }
}

// ======================================================================================================
// python -c / job-script check (a guard against accidents, not a sandbox)
// ======================================================================================================

// Blank string literals and comments so keyword checks only see code.
// Same length as the input (positions line up with the original source).
function codeOnly(src) {
  let out = "";
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === "#") {
      let j = src.indexOf("\n", i);
      if (j < 0) j = src.length;
      out += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      const q = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < src.length && !src.startsWith(q, j)) j += src[j] === "\\" ? 2 : 1;
      j = Math.min(j, src.length);
      out += q + src.slice(i + q.length, j).replace(/[^\n]/g, " ") + (j < src.length ? q : "");
      i = j + q.length;
      continue;
    }
    out += c;
    i++;
  }
  return out.slice(0, src.length);
}

const PY_DENY = [
  [/\bos\s*\.\s*(remove|unlink|rmdir|removedirs|rename|renames|replace|truncate)\b|\bshutil\s*\.\s*(rmtree|move)\b|\.\s*(unlink|rmdir)\s*\(|\bsend2trash\b/, "python code may not delete, move or rename files; write a new file inside the job folder instead"],
  [/\bsubprocess\b|\bos\s*\.\s*(system|popen|exec\w*|spawn\w*|fork\w*|kill\w*|startfile|posix_spawn\w*)\b|\bpty\b|\bcreate_subprocess_\w+|\bmultiprocessing\b/, "python code may not start processes; run the command directly or use a tools/*.py tool"],
  [/\b(socket|urllib\d?|http\.client|http\.server|requests|httpx|aiohttp|ftplib|smtplib|poplib|imaplib|telnetlib|xmlrpc|webbrowser|paramiko|urlopen)\b/, MSG.network],
  [/\b(ctypes|cffi)\b|__import__|\bimportlib\b|__builtins__|__dict__|\b(globals|vars|getattr|setattr|delattr)\s*\(|(?<![\w.])(exec|eval|compile|breakpoint)\s*\(|\bos\s*\.\s*(symlink|link|chmod|chown|lchown|setuid|chdir|chroot)\b|\.\s*(symlink_to|hardlink_to|chmod|lchmod)\s*\(/, "python code may not use exec/eval/getattr/__import__/ctypes or change links, permissions or the working directory"],
  [/\bimport\s+(os|shutil|subprocess|pathlib|sys|io|builtins)\s+as\b|\bfrom\s+(os|shutil|subprocess|pathlib|builtins|io)\s+import\s+(\*|[^\n;]*\b(remove|unlink|rmdir|removedirs|rename|replace|rmtree|move|system|popen|exec\w*|spawn\w*|symlink|link|chmod|chown|kill|fork|open)\b)/, "import os/shutil/pathlib normally (no aliases or from-imports of file operations)"],
];

// argument list of the call whose "(" is at src[open]
function callArgs(src, open) {
  const close = findClose(src, open + 1);
  const inner = src.slice(open + 1, close);
  const args = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < inner.length && inner[j] !== c) j += inner[j] === "\\" ? 2 : 1;
      cur += inner.slice(i, j + 1);
      i = j;
      continue;
    }
    if ("([{".includes(c)) depth++;
    if (")]}".includes(c)) depth--;
    if (c === "," && depth === 0) { args.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) args.push(cur.trim());
  const pos = [];
  const kw = {};
  for (const a of args) {
    const m = a.match(/^([A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]*)$/);
    if (m) kw[m[1]] = m[2];
    else pos.push(a);
  }
  return { pos, kw, close };
}

const closeAt = (e, i) => { try { return findClose(e, i); } catch { return -1; } };

// split a python expression on a top-level operator character (outside strings and brackets)
function splitTop(e, sep) {
  const out = [];
  let depth = 0, cur = "";
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < e.length && e[j] !== c) j += e[j] === "\\" ? 2 : 1;
      cur += e.slice(i, j + 1);
      i = j;
      continue;
    }
    if ("([{".includes(c)) depth++;
    if (")]}".includes(c)) depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

// literal value of a python expression: 'str', "str", r'str', sys.argv[k], os.path.join(...), a + b + ... of those,
// f'...{expr}...' with resolvable fields, and names assigned exactly once from such an expression (`names`).
// null when any part cannot be resolved.
function pyLiteral(expr, argv, names = new Map(), depth = 0) {
  if (expr == null || depth > 8) return null;
  const e = expr.trim();
  const sub = (x) => pyLiteral(x, argv, names, depth + 1);
  let m = e.match(/^[rRbBuU]{0,2}(['"])([^'"\\]*)\1$/);
  if (m) return m[2];
  m = e.match(/^\((.*)\)$/s);
  if (m && splitTop(e, ",").length === 1 && closeAt(e, 1) === e.length - 1) return sub(m[1]);
  m = e.match(/^sys\.argv\[(\d+)\]$/);
  if (m) return argv[Number(m[1])] ?? null;
  m = e.match(/^os\.path\.join\(([\s\S]*)\)$/);
  if (m && closeAt(e, e.indexOf("(") + 1) === e.length - 1) {
    const parts = callArgs(e, e.indexOf("(")).pos.map(sub);
    return parts.length && parts.every((p) => p != null) ? path.join(...parts) : null;
  }
  m = e.match(/^[fF][rR]?(['"])([^'"\\]*)\1$/);
  if (m) {
    let out = "";
    const body = m[2];
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "{" && body[i + 1] === "{") { out += "{"; i++; continue; }
      if (body[i] === "}" && body[i + 1] === "}") { out += "}"; i++; continue; }
      if (body[i] === "{") {
        const j = body.indexOf("}", i);
        if (j < 0) return null;
        const field = body.slice(i + 1, j);
        if (/[!:=]/.test(field)) return null; // conversions / format specs: not resolved
        const v = sub(field);
        if (v == null) return null;
        out += v;
        i = j;
        continue;
      }
      out += body[i];
    }
    return out;
  }
  const plus = splitTop(e, "+");
  if (plus.length > 1) {
    const parts = plus.map(sub);
    return parts.every((p) => p != null) ? parts.join("") : null;
  }
  if (/^[A-Za-z_]\w*$/.test(e) && names.has(e)) return names.get(e) == null ? null : sub(names.get(e));
  return null;
}

// NAME = <expression> statements of a python snippet; a name bound more than once (or by for/with/augmented/tuple
// assignment, def, class, import) maps to null, so it is never resolved.
function pyNames(src) {
  const names = new Map();
  const stmts = [];
  let cur = "", depth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') {
      const q = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < src.length && !src.startsWith(q, j)) j += src[j] === "\\" ? 2 : 1;
      cur += src.slice(i, j + q.length);
      i = j + q.length - 1;
      continue;
    }
    if (c === "#") { const j = src.indexOf("\n", i); i = (j < 0 ? src.length : j) - 1; continue; }
    if ("([{".includes(c)) depth++;
    if (")]}".includes(c)) depth--;
    if ((c === "\n" || c === ";") && depth <= 0) { stmts.push(cur); cur = ""; continue; }
    cur += c;
  }
  stmts.push(cur);
  const bind = (n, v) => names.set(n, names.has(n) ? null : v);
  for (const st of stmts) {
    const t = st.trim();
    let m = t.match(/^([A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]+)$/);
    if (m) { bind(m[1], m[2]); continue; }
    for (const mm of t.matchAll(/^(?:for|async\s+for)\s+([\w\s,()]+?)\s+in\b|\bas\s+([A-Za-z_]\w*)|^([A-Za-z_]\w*)\s*(?:[-+*/%&|^@]|\/\/|\*\*|<<|>>)=|^(?:def|class)\s+([A-Za-z_]\w*)|^([\w\s,()]+?)\s*=(?!=)/g)) {
      for (const g of mm.slice(1)) if (g) for (const n of g.split(/[\s,()]+/).filter(Boolean)) names.set(n, null);
    }
  }
  return names;
}

const OPENERS = /^(open|io\.open|codecs\.open|gzip\.open|bz2\.open|lzma\.open|wave\.open|aifc\.open|tarfile\.open|zipfile\.ZipFile|Image\.open)$/;
const ARG0_WRITERS = /^(np|numpy)\.(save|savez|savez_compressed|savetxt)$|^(cv2\.imwrite|imageio\.(v2\.|v3\.)?imwrite|iio\.imwrite|imageio\.mimwrite|plt\.savefig|sf\.write|soundfile\.write|wavfile\.write|scipy\.io\.wavfile\.write|os\.makedirs|os\.mkdir|os\.mkfifo)$/;
const METHOD_WRITERS = new Set(["save", "savefig", "tofile", "to_csv", "to_json", "to_parquet", "to_excel", "imwrite", "export"]);
const RECEIVER_WRITERS = new Set(["write_text", "write_bytes", "mkdir", "touch", "open"]);
const COPIERS = /^shutil\.(copy|copy2|copyfile|copytree|copymode|copystat)$/;

export function checkPythonCode(code, { cwd, jobDir, argv = [], relJob = "the job folder" }) {
  const bare = codeOnly(String(code || ""));
  for (const [re, msg] of PY_DENY) if (re.test(bare)) return msg;
  const names = pyNames(String(code || ""));
  const target = (expr, what) => {
    const t = pyLiteral(expr, argv, names);
    if (t == null) return `python ${what} must use a literal path inside ${relJob}/ (e.g. open('${relJob}/work/x.json','w')); or use the Write tool`;
    const abs = path.isAbsolute(t) ? path.resolve(t) : cwd ? path.resolve(cwd, t) : null;
    if (abs && inside(abs, jobDir)) return null;
    if (DEVICES.has(t)) return null;
    return `python ${what} ${t} is outside the job folder; write inside ${relJob}/`;
  };
  const src = String(code || "");
  const calls = /((?:[A-Za-z_]\w*\s*\.\s*)*[A-Za-z_]\w*)\s*\(/g;
  for (const m of bare.matchAll(calls)) {
    const name = m[1].replace(/\s+/g, "");
    const last = name.split(".").pop();
    const opener = OPENERS.test(name);
    const relevant = opener || last === "open" || ARG0_WRITERS.test(name) || COPIERS.test(name) || RECEIVER_WRITERS.has(last) || METHOD_WRITERS.has(last);
    if (!relevant) continue;
    const isMethodOnExpr = bare.slice(0, m.index).trimEnd().endsWith(".") && name === last; // Path('x').write_text(
    if (name === last && !opener && !isMethodOnExpr && !ARG0_WRITERS.test(name)) continue; // a plain function, e.g. save(...)
    let a;
    try {
      a = callArgs(src, m.index + m[0].length - 1);
    } catch {
      return `could not check the python call ${name}(...); simplify it`;
    }
    let d = null;
    if (opener || last === "open") {
      const modeExpr = opener ? a.pos[1] ?? a.kw.mode : a.pos[0] ?? a.kw.mode;
      if (modeExpr == null) continue;
      const mode = pyLiteral(modeExpr, argv, names);
      if (mode == null) return "python open() needs a literal mode ('r', 'w', ...)";
      if (!/[wax+]/.test(mode)) continue;
      d = opener ? target(a.pos[0] ?? a.kw.file, "open() for writing") : receiverTarget(src, bare, m.index, argv, target, ".open() for writing", isMethodOnExpr ? null : name);
    } else if (ARG0_WRITERS.test(name)) {
      d = target(a.pos[0], `${name}()`);
    } else if (COPIERS.test(name)) {
      d = target(a.pos[1] ?? a.kw.dst, `${name}() destination`);
    } else if (RECEIVER_WRITERS.has(last)) {
      d = receiverTarget(src, bare, m.index, argv, target, `.${last}()`, isMethodOnExpr ? null : name);
    } else if (METHOD_WRITERS.has(last)) {
      const t = a.pos[0] ?? a.kw.fp ?? a.kw.path ?? a.kw.fname ?? a.kw.filename ?? a.kw.out_f;
      if (t != null) d = target(t, `.${last}()`);
    }
    if (d) return d;
  }
  return null;
}

// Path('lit').write_text(...) / Path('lit').open('w'): the receiver must be Path(<literal>)
function receiverTarget(src, bare, at, argv, target, what, dotted = null) {
  if (dotted) return `python ${what} on ${dotted.split(".").slice(0, -1).join(".")} cannot be checked; use open('<job>/...', 'w') with a literal path`;
  const before = bare.slice(0, at).trimEnd().slice(0, -1).trimEnd(); // drop the "."
  if (!before.endsWith(")")) return `python ${what} cannot be checked; use open('<job>/...', 'w') with a literal path`;
  let depth = 0;
  let k = before.length - 1;
  for (; k >= 0; k--) {
    if (before[k] === ")") depth++;
    else if (before[k] === "(" && --depth === 0) break;
  }
  const fn = before.slice(0, k).match(/((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*)$/)?.[1] || "";
  if (!/^(pathlib\.)?(Path|PurePath)$/.test(fn)) return `python ${what} cannot be checked; use open('<job>/...', 'w') with a literal path`;
  const { pos } = callArgs(src, k);
  return target(pos[0], what);
}

// ======================================================================================================
// Tool-level verdict + SDK wiring
// ======================================================================================================

/**
 * Verdict for one tool call. Returns a denial message, or null when allowed.
 * @param {{jobDir:string, cwd?:string, root?:string, stylesDir?:string, mcpServer?:{source?:string}}} ctx
 */
export function toolVerdict(toolName, input = {}, ctx) {
  const denyScripts = ctx.denyScripts || [];
  const root = ctx.root || ROOT;
  const stylesDir = ctx.stylesDir || STYLES_DIR;
  const cwd = ctx.cwd && path.isAbsolute(ctx.cwd) ? ctx.cwd : root;
  const jobDir = ctx.jobDir;
  if (ALWAYS_ALLOW.has(toolName)) return null;
  if (READ_TOOLS.has(toolName)) {
    const raw = input.file_path || input.path || input.notebook_path || "";
    const p = raw ? path.resolve(cwd, raw) : cwd;
    if (!inside(p, root)) return "reads are limited to the StyleForge folder";
    const pat = String(input.pattern || "");
    if (toolName === "Glob" && (pat.startsWith("/") || pat.startsWith("~") || pat.split("/").includes(".."))) {
      const fixed = pat.split(/[*?[{]/)[0];
      if (pat.startsWith("~") || !inside(path.resolve(p, fixed || "."), root)) return "reads are limited to the StyleForge folder";
    }
    return null;
  }
  if (WRITE_TOOLS.has(toolName)) {
    const raw = input.file_path || input.notebook_path;
    const p = raw ? path.resolve(cwd, raw) : null;
    if (!p || !(inside(p, jobDir) || inside(p, stylesDir))) return `writes are limited to the job folder (${path.relative(root, jobDir)})`;
    return null;
  }
  if (toolName === "Bash") {
    return new Checker({ jobDir, root, stylesDir, denyScripts }).bash(String(input.command || ""), cwd);
  }
  if (toolName.startsWith("mcp__")) {
    const src = ctx.mcpServer?.source;
    if (src && MCP_SOURCES_OK.has(src)) return null;
    return `MCP tool ${toolName} is not available in StyleForge jobs (only servers from the repo's .mcp.json)`;
  }
  return `${toolName} is not available in StyleForge jobs`;
}

export function bashVerdict(cmd, jobDir, { cwd = ROOT, root = ROOT, stylesDir = STYLES_DIR, denyScripts = [] } = {}) {
  return new Checker({ jobDir, root, stylesDir, denyScripts }).bash(String(cmd || ""), cwd);
}

/**
 * canUseTool callback for a job session, with a PreToolUse hook attached:
 *   const policy = makePolicy(jobDir, onDecision);  query({ options: { canUseTool: policy, hooks: policy.hooks } })
 * onDecision({tool, allowed, reason, via}) runs once per tool call. denyScripts: tools/*.py names this stage may not run.
 */
export function makePolicy(jobDir, onDecision = () => {}, { root = ROOT, stylesDir = STYLES_DIR, denyScripts = [] } = {}) {
  const verdicts = new Map(); // tool_use_id -> denial message | null (from the hook)
  const decide = (toolName, input, cwd, mcpServer) => {
    try {
      return toolVerdict(toolName, input || {}, { jobDir, cwd, root, stylesDir, mcpServer, denyScripts });
    } catch (e) {
      return `the permission check failed (${e.message}); try a simpler command`;
    }
  };
  const report = (toolName, deny, via) => onDecision({ tool: toolName, allowed: !deny, reason: deny || undefined, via });

  const preToolUse = async (hookInput, toolUseID) => {
    const id = toolUseID || hookInput.tool_use_id;
    const deny = decide(hookInput.tool_name, hookInput.tool_input, hookInput.cwd, hookInput.mcp_server);
    if (id) {
      verdicts.set(id, deny);
      if (verdicts.size > 2000) verdicts.delete(verdicts.keys().next().value);
    }
    report(hookInput.tool_name, deny, "hook");
    if (!deny) return {}; // no decision: deny rules, allow rules and canUseTool still apply
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: deny } };
  };

  const canUseTool = async (toolName, input, opts = {}) => {
    let deny;
    if (opts.toolUseID && verdicts.has(opts.toolUseID)) {
      deny = verdicts.get(opts.toolUseID); // the hook already checked (and reported) this call
    } else {
      deny = decide(toolName, input, root, opts.mcpServer); // no hook record: check from the repo root
      report(toolName, deny, "canUseTool");
    }
    return deny ? { behavior: "deny", message: deny } : { behavior: "allow", updatedInput: input };
  };
  canUseTool.preToolUse = preToolUse;
  // onFailure "block": if the hook throws, the tool call is blocked instead of allowed
  canUseTool.hooks = { PreToolUse: [{ hooks: [preToolUse], onFailure: "block", timeout: 30 }] };
  return canUseTool;
}
