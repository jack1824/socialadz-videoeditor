# StyleForge handoff (read this first when resuming)

This file is the running memory for long tasks in this repo. When work is paused, it records where things stand, what was
decided and what comes next. Update it every time work stops. The newest state is always at the top of "Current state".

Last updated: 2026-12-16. **In progress: research-backlog implementation** on `feature/research-upgrades` (never merge into main).
The live log, lane plan, user decisions Q1-Q15 and the "Resume here" section are in `docs/research/progress.md`: read it first.

---

## Current state (2026-12-16, in progress)

Implementing the 28-task backlog from `docs/research/backlog.json` with parallel lane agents (max 3, each in a git worktree on
`lane/<name>`), lead merges into `feature/research-upgrades` and pushes. After the backlog: gym re-edit as a `-v2` job, magic
template re-render if motion/sound changed, Playwright UI checks on port 4790. Job-session Claude usage cap: $25 total, $6/job.
Status, lanes in flight and next steps: `docs/research/progress.md` -> "Resume here".

## Current state (2026-12-14, finished)

Branch `feature/templates-dark-ui` holds one commit per part, merged into `main` and pushed:
- Part 1 `d0d713d`: magic-school template, `tools/make_magic_music.py`, `tools/render_template.py`, measured loudness in `tools/render_edl.py`
- Part 2 `5da9d3d`: template API, pipeline flow, studio "Template text" re-render, `video-templates` skill, docs
- Part 3 `cc5beab`: dark theme (shared tokens) and the redesigned New edit page with the template picker
- Part 4 `c21f0fe`: home page, gallery and onboarding, plus the review fixes
- Part 5 `882b255`: "Open studio now" (`tools/starter_plan.py` + `options.studio_only` flow)

The final video (not committed) is `workspace/jobs/20261214-215810-magic-intro/output/final.mp4`: 15.000 s, 1080x1920, 30 fps,
-14.0 LUFS, true peak -1.6 dBTP, `qc.py` passed. Final screenshots are in `~/Desktop/videoedit/_handoff/2026-12-14/screenshots/`.
The safety branch `wip/templates-dark-ui-20261214` (local) is no longer needed and can be deleted.

### Known follow-ups (small, not done)
- Job page header shows the template id ("magic-school") instead of its name ("Magic school intro").
- The studio on a phone is still a desktop layout (usable, with sideways scrolling in the top and timeline bars).
- In 1:1, after about 8.5 s, mostly the high candles near the top edge remain.
- `tools/common.py` `run`/`ffprobe`: decode as UTF-8 (`errors='replace'`) for non-ASCII names on non-UTF-8 locales.
- Windows: cancelling `render_template.py` uses `terminate()` only (untested there).

### How to make a new video from the template (3 clicks)
1. Home, then "Use template" on Magic school intro.
2. Type your title, tagline and end line, and pick a format.
3. "Create": it renders locally (about 40 s, no Claude) and opens in the studio, where "Render final" exports again after any edits.

### Lessons from this task
- Parallel agents in one working tree: give each one a strict file list, snapshot shared files (e.g. `ui/app.js`) at part
  boundaries, and commit per part from the snapshots (`git update-index --cacheinfo` + `git hash-object -w`).
- Never symlink repo files into test mirrors; a write through the link clobbered a real tool once.

## Decisions and user preferences (durable)

- **Text for the intro:** title "StyleForge", tagline "Where every edit casts a spell", end line "Follow for more" (the user picked the defaults).
- **Pushing:** "Both". The 9 plugins are recorded in `.claude/settings.json` on `main` (done, `9239cab`), and the finished feature branch gets merged into `main` and pushed at the end. "Push the work, not the video."
- **Commits:** one branch `feature/templates-dark-ui`, a small commit after each part, push at the end. Never commit `workspace/`, `.venv`, `node_modules`, `bin/`, `.env` or full renders.
- **No generation APIs** (Higgsfield, ElevenLabs, Gemini, any image/voice/video API). Everything renders locally.
- **No sudo, no macOS/Xcode/Command Line Tools updates.** This Mac can't be updated (macOS 14.0, Homebrew Tier 3).
- **Ask before any single download over 500 MB.**
- Interactive steps the agent can't do: stop and give the user the exact command.
- Don't edit tools/, orchestrator/, ui/ or .claude/ unless a task needs it or there's a real bug; explain fixes.
- Pause protocol: when the user says stop/pause, stop all workflows and agents, kill only the processes the agents started, delete test jobs, keep a WIP safety ref, update this file.

## Environment facts

- Repo: `~/Desktop/videoedit/styleforge` (GitHub `jack1824/socialadz-videoeditor`, HTTPS push works; there's **no GitHub SSH key**). The user's shell starts in `~/Desktop/videoedit`.
- FFmpeg: `styleforge/bin/ffmpeg` + `ffprobe` (Martin Riedl static 9.1 release, has drawtext/ass/libvpx-vp9). Put it first: `export PATH="$PWD/bin:$PATH"`. `scripts/start.sh` and `~/.zshrc` already do. `bin/` is gitignored; ADDONS.md has the download steps.
- Python: `.venv/bin/python` is 3.12.11 (from uv; brew's python@3.12 can't build here). `av<19` is pinned (faster-whisper). Playwright 1.66 + headless Chromium (v1259) are in `.venv`.
- Node 22.23. HyperFrames pinned: `npx -y hyperframes@0.8.159`.
- Plugins (user scope, plus project scope on `main`): frontend-design, playwright, context7, code-review, commit-commands, skill-creator, pyright-lsp, typescript-lsp, remotion. The remotion install needs HTTPS: `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=git@github.com:`.
- ghost-editor lives globally in `~/.claude/skills/ghost-editor` (repo copy in `vendor/ghost-editor`). claude-shorts venv: `~/.shorts-skill`.
- Start the app: `cd ~/Desktop/videoedit/styleforge && source .venv/bin/activate && ./scripts/start.sh` (http://127.0.0.1:4777).
- zsh gotcha: `$var` holding a command line doesn't word-split; call tools directly.
- Test servers for agents use ports 4790-4799, never 4777. Agent test jobs use the id prefix `zz-test-` and must be deleted afterwards.

---

## Original spec for the current task (condensed, nothing dropped)

Four connected tasks (actually 5 parts), in order, on ONE branch `feature/templates-dark-ui`, a small commit after each part, push at the end.

**Part 1, magic-school intro as a reusable template** (`templates/magic-school/`): 15 s, 1080x1920, 30 fps, an original candlelit
castle-school look (midnight blue/black, candle gold #E8B85A, parchment, golden dust, slow easing). No HP names, logo, lightning
lettering, four house crests/colours, owls with letters or scars, and no shot-for-shot copying. The music must not resemble
Hedwig's Theme. Fonts: Cinzel Decorative / IM Fell English / Cinzel, bundled with OFL licences. Storyboard: 0-2.8 sky + castle +
dust push-in; 2.8-5.5 candles + wand-stroke trail; 5.5-9 sparkles gather into the title (y≈0.38); 9-12.5 parchment unrolls, the tagline
inks on, the wax seal with the title's first letter; 12.5-15 dim, end line, sparkle sweep, fade to black for the last 0.4 s. Safe zones y 0.12-0.80, side
margins ≥ 8%, long titles shrink (max 2 lines). Template files: HyperFrames project (seeded), props.schema.json (title,
tagline, end_line, aspect 9:16|16:9|1:1, accent #E8B85A), props.default.json, template.json, fonts/, README. 16:9 and 1:1 reflow.
Check 8 stills (1, 3.5, 5, 6.5, 8.5, 10.5, 12, 14 s) before the full render. `tools/make_magic_music.py` (seeded original cue).
SFX from make_sfx (riser into 5.5, whoosh at 2.8, ding at the title, impact at the seal ≈11 s). `tools/render_template.py --template
--job --props` (copy template to work/tpl, render to work/scenes/main.mp4, music + SFX, plan with the scene as one clip,
keep_clip_audio false, target_lufs -14, render_edl --stage all, JSON progress lines, no Claude). Real job in workspace/jobs + QC + open
final.mp4. Gallery: preview.mp4 (6 s, 540 px, muted loop), poster.jpg, strip.jpg (4 frames), committed.

**Part 2, template system:** GET /api/templates; POST /api/jobs type template → FLOW prepare → render_template → awaiting_approval →
UI opens the studio, progress streamed. Studio "Template text" inspector + "Re-render template" (keep edits). Skill
`.claude/skills/video-templates/SKILL.md`. CLAUDE.md + README updates.

**Part 3, dark theme + New edit redesign:** studio tokens (--bg #121418, --panel #1b1e24, --panel2 #23272f, --line #323843, --text
#e4e8ee, --muted #8e97a3, --sel #6d8bff, #f0d35a final, track colours as accents) moved to one shared :root in app.css. The sidebar, job
page, dialogs and doctor go dark. WCAG AA, focus rings, 44 px targets, sentence case, no emoji, no gradients, no ALL-CAPS eyebrows. New
edit: 2 columns ≥ 1100 px, 3 numbered steps (1 Your media, 2 Style, 3 Brief & format) + a sticky summary card (Claude usage line,
buttons). Drag-and-drop zone + thumbnail grid (video poster via canvas, images, audio icon; name, duration, size, remove) + music slot.
Step 2 segmented: Remake a reel / Use a saved style / Use a template (gallery picker) / No reference. Step 3: brief + 3 example chips,
format segmented (9:16, 4:5, 1:1, 16:9, Match reference), length chips 15/30/45/60/custom, captions toggle. Primary "Start edit",
secondary "Open studio now". Inline validation.

**Part 4, home / onboarding (#/home):** the default route when there are no jobs, plus a "Home" sidebar item. Welcome headline + one sentence;
3 steps (Pick a start → Approve the plan → Polish in the studio); template gallery cards (poster, muted preview on hover/focus,
respects prefers-reduced-motion, name, length, aspect, description, "Use template" → dialog with fields, aspect, live text-fit warning →
create job → studio when done); start cards "Remake a reel's style" (→ New edit with that option) and "Blank studio" (→ New edit with
Open studio now highlighted); setup strip from /api/doctor (green, or a list of what's missing + "Check setup"). First-visit welcome with
a "Don't show again" localStorage flag.

**Part 5, Open studio now:** `tools/starter_plan.py --job [--seconds-per-clip 3] [--aspect]` (done). options.studio_only=true →
prepare (index only) → starter_plan.py → awaiting_approval → UI redirects to #/studio/<id>. No reference, no Claude.

**Tests to show the user:** (1) the Part 1 8-still sheet, final video opened, QC numbers; long title (~30 chars) at 9:16 and 16:9 sheets.
(2) A template job via the API with new text: no Claude call, the studio opens it. (3) Playwright screenshots of Home, the gallery dialog, New edit
(empty / 3 files / validation error), a job page and the studio at 1440x900 and 390x844; read them all, fix issues, give the paths. (4) A studio-only
job with 3 clips: no Claude, plan + assembled.mp4 exist, the UI lands on the studio. (5) `node doctor.mjs` all required installed; stop the server.
**Finish with:** path to final.mp4, screenshot paths, files changed per part, how to make a new video from the template in 3 clicks.
