# StyleForge

Edit your own videos and photos in the style of a reference (a Reel, Short or TikTok link, a file, or a
set of photos), using Claude Code as the editor and a local web UI as the control panel.

```
 Browser UI (127.0.0.1:4777, local only)
   │  upload clips/photos/music + reference link/file + brief      ▲ live log, stills, approve / change, output
   ▼                                                               │
 orchestrator/ (Node)  ── job folders in workspace/jobs/<id>/ ─────┘
   │ 1. prepare   → runs tools/*.py itself (no tokens): download ref, measure cuts/beats/colour, index footage
   │ 2. analyze   → Claude Agent SDK → subagent  style-analyst  → style_profile.json
   │ 3. plan      → subagent  edit-planner   → edit_plan.json + rough-cut stills       ── waits for your approval
   │ 4. render    → subagent  video-editor   → LUT grade, captions, music, final.mp4
   │ 5. review    → subagent  qc-reviewer    → review.json (PASS, or fixes → video-editor, max 2 rounds)
   │ Studio       → timeline editing + "Ask Claude" → edit-planner / motion-designer / sound-designer
   │ Templates    → prepare → render_template (local, no Claude) → Studio
   ▼
 tools/ (Python + FFmpeg): analyze_reference · index_footage · beats · make_lut · render_edl · make_captions · make_title · make_sfx · peaks · photo_style · qc · render_template
```

Photos follow the same path with the `photo-editor` subagent (look match → one-photo preview → approve → batch).

## What you need to install

| Software | Why | Install |
|---|---|---|
| **Claude Code** (signed in) | the editor brain; the orchestrator drives it through the Agent SDK | `npm install -g @anthropic-ai/claude-code`, then run `claude` once and log in |
| **Node.js 18+** | runs the orchestrator + UI | nodejs.org, `brew install node`, `winget install OpenJS.NodeJS.LTS` |
| **Python 3.10+** | measuring, grading, rendering tools | python.org, `brew install python@3.12`, `winget install Python.Python.3.12` |
| **FFmpeg 6+** (full build: libass, freetype) | every encode, grade (lut3d), captions, transitions (xfade) | `brew install ffmpeg`, `sudo apt install ffmpeg`, `winget install Gyan.FFmpeg` |
| Python packages (`requirements.txt`) | PySceneDetect (cuts), librosa (beats), faster-whisper (captions), yt-dlp (links), OpenCV, NumPy, Pillow | installed by the setup script into `.venv` |
| Node packages (`orchestrator/package.json`) | `@anthropic-ai/claude-agent-sdk`, express, multer | installed by the setup script |

A GPU is not required. faster-whisper downloads its speech model (~500 MB for `small`) the first time captions run.

## Setup

macOS / Linux / WSL / Git Bash:
```bash
./scripts/setup.sh
./scripts/start.sh          # opens http://127.0.0.1:4777
```
Windows PowerShell:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
powershell -File scripts\start.ps1
```
`Check setup` in the UI (or `cd orchestrator && npm run doctor`) shows anything missing.

## Using it

1. **New edit** → Video or Photos → add your clips/photos (and music for video).
2. Reference: paste a link, upload the reference file(s), or pick a saved style.
3. Write what the edit should do (length, what to open/close on, keep voice-over…), pick format/length, captions.
4. Watch the log. When the strip reaches **Your OK** you see the plan table and stills from a rough cut.
   Approve, or type changes ("start on the pour shot, fewer zooms") and Claude re-plans.
5. The output appears with a player and download link, plus Claude's QC verdict.
6. **Save style** stores the analysed style (profile + LUT) in `styles/` so the next edit can reuse it without a link.

Links that need a login (often Instagram): set `SF_YTDLP_COOKIES_BROWSER=chrome` before starting, or download the
reel yourself and upload the file.

## The Studio (timeline editor)

**Open in studio** on any video or template edit (or tick *No reference* on a new edit to go straight there).

```
┌ Library ┐┌──────── Preview (rough cut / final) ─────────┐┌ Inspector ┐
│ clips,  ││  text + graphics previewed live on top        ││ clip/text │
│ photos, │├───────────────────────────────────────────────┤│ graphic / │
│ music,  ││ Claude log  ·  "Ask Claude: add a whoosh on…" ││ sfx/music │
│ sfx     │└───────────────────────────────────────────────┘│ project   │
└─────────┘ VIDEO · EFFECTS · TEXT · GRAPHICS · SFX · MUSIC (beats) · CLIP AUDIO (waveform)
```
- Drag clips to reorder, drag edges to trim, drag text/graphics/SFX to retime; everything snaps to music beats,
  cuts and the playhead. `S` split, `Del` delete, `Space` play, `Ctrl+Z` undo, `←/→` frame step, `+/-` zoom.
- **Update preview** re-assembles the rough cut locally (no Claude usage). **Render final** adds grade, captions,
  graphics, music ducking, SFX and loudness.
- **Ask Claude** routes the request to `edit-planner`, `motion-designer` or `sound-designer`; they edit the same timeline
  and keep your manual changes. Undo restores your version if you don't like theirs.
- Built-in assets: `tools/make_title.py` (animated transparent titles) and `tools/make_sfx.py` (royalty-free whoosh,
  pop, impact, riser… made from maths). Add-ons like HyperFrames render richer graphics onto the GRAPHICS track.

## Templates

A template is an original, ready-made motion design in `templates/<id>/` (a HyperFrames composition) with a few
editable fields: title, tagline, end line, accent colour, plus a choice of 9:16, 16:9 or 1:1. You type your text and get
a finished video with music and sound effects. Template jobs render **locally** with `tools/render_template.py`: no
reference, no Claude call, no token cost.

- The job page shows **Prepare → Render template → Studio → Done** and opens the studio when the render is ready.
- In the studio, select nothing and the inspector shows **Template text**: the fields (with characters left), the
  accent colour and the format. **Re-render template** renders again with the new text and keeps your music, SFX,
  text, graphics and look edits. Then **Render final** as usual.
- Media uploads are optional for a template job; anything you add shows up in the studio library.
- For now a template job is created through the API (below). The new-edit form has no template picker yet.
- The format lives in `options.aspect` (`9:16`, `16:9` or `1:1`). The server copies it into `props.aspect`, which is
  what the renderer reads, so the two always match.

API:
```bash
curl -s 127.0.0.1:4777/api/templates                      # catalogue, with preview_url / poster_url / strip_url
curl -s -X POST 127.0.0.1:4777/api/jobs -H 'Content-Type: application/json' \
  -d '{"type":"template","template":"magic-school","title":"Launch intro",
       "props":{"title":"Night Market","tagline":"Fridays from 7 pm"},"options":{"aspect":"9:16"}}'
```
| Endpoint | Does |
|---|---|
| `GET /api/templates`, `GET /api/templates/<id>` | catalogue read from `templates/*/template.json` (fields, aspects, duration, gallery URLs) |
| `GET /api/templates/<id>/file/<path>` | any file inside the template folder (previews, fonts); supports Range |
| `POST /api/jobs` with `type: "template"` | JSON or multipart; `props` are merged over `props.default.json` and checked against the field limits (unknown keys are refused); `options.aspect` sets the format |
| `POST /api/jobs/<id>/template-render` | `{props, aspect}` → local re-render with `--keep-edits` (the studio button) |

**Adding a template**: follow `.claude/skills/video-templates/SKILL.md` - folder layout, `template.json` +
`props.schema.json` + `props.default.json`, OFL/Apache fonts with their licence files, deterministic rendering (seeded
randomness only), 9:16 safe zones with reflow for 16:9 and 1:1, text fitted to at most two lines, original design and
music only. Each template commits small **gallery assets**: `preview.mp4` (6 s, 540 px wide, muted loop),
`poster.jpg` and `strip.jpg` (4 frames). Full renders live in `workspace/` and are never committed.

## Using it straight from Claude Code (no UI)

Everything the UI does is plain Claude Code configuration, so you can drive it by hand:
```bash
cd styleforge && claude
> Create workspace/jobs/test1 with input/ and reference/ (I've copied my clips into input/).
> Use the analyze-reference skill on https://www.instagram.com/reel/XXXX for workspace/jobs/test1,
  then have the style-analyst subagent write the style profile.
> Have the edit-planner subagent plan a 20 s 9:16 edit, then the video-editor render it and the qc-reviewer check it.
```
`/agents` lists the five subagents; skills load automatically when a task matches them.

## What each Claude Code file does

| File | Role |
|---|---|
| `CLAUDE.md` | project memory: job folder layout, who does what, rules (write only in the job folder, look at frames before judging, check stills before encoding, never reuse reference media) |
| `AGENTS.md` | the same rules for other agents (Codex, Cursor) |
| `.claude/agents/style-analyst.md` | reverse-engineers the reference into `style_profile.json` |
| `.claude/agents/edit-planner.md` | chooses shots/in-outs/beat-synced cuts/effects → `edit_plan.json` |
| `.claude/agents/video-editor.md` | builds the grade, renders, fixes errors |
| `.claude/agents/photo-editor.md` | photo look matching and batch processing |
| `.claude/agents/qc-reviewer.md` | independent check → PASS or a short fix list |
| `.claude/agents/motion-designer.md` | titles, lower thirds, kinetic type, inserts on the GRAPHICS track |
| `.claude/agents/sound-designer.md` | SFX placement, music start/drop alignment, levels |
| `.claude/skills/analyze-reference` | metric meanings + the style profile schema |
| `.claude/skills/plan-edit` | the edit plan schema + how to map pacing/beats onto your footage |
| `.claude/skills/color-match` | reference → `.cube` LUT, preview, tuning |
| `.claude/skills/render-edit` | render stages, stills preview, error fixes |
| `.claude/skills/social-captions` | word-highlight captions matched to the reference |
| `.claude/skills/photo-style` | photo plan schema + batch commands |
| `.claude/skills/qc-check` | QC numbers and thresholds |
| `.claude/skills/style-library` | saving/reusing styles |
| `.claude/skills/video-templates` | adding a ready-made template: format, fonts and licences, determinism, safe zones, gallery assets |
| `.claude/skills/timeline-edit` | how studio lanes map to the plan; editing without undoing the user's changes |
| `.claude/skills/motion-graphics` | built-in title renderer + hand-off to HyperFrames/motion skills |
| `.claude/skills/sound-design` | SFX kit + placement and level rules |
| `.claude/skills/addon-router` | which installed third-party skill to use for what |
| `.claude/settings.json` | permissions for interactive use (tools allowed, edits to tools/ and orchestrator/ denied) |
| `.mcp.json.example` | optional MCP servers (copy to `.mcp.json`) |

## Add-ons: the "15 GitHub repos" and more

One command installs them into this project (skills land in `.claude/skills/`, apps/research code in `vendor/`).
Three install globally into `~/.claude/skills/` instead: ffmpeg-skill, claude-shorts and ghost-editor. ghost-editor must
live in `~/.claude/skills/ghost-editor` because its scripts hardcode that path:
```bash
./scripts/install-addons.sh recommended      # core + hyperframes + motion + threejs
./scripts/install-addons.sh all              # everything below
./scripts/install-addons.sh ghost-editor claude-shorts   # pick groups
# Windows: powershell -ExecutionPolicy Bypass -File scripts\install-addons.ps1 recommended
```
The `addon-router` skill says which add-on fits which request. Job sessions reach only HyperFrames, lower-thirds and
animation-principles (each stage loads its own short skill list); the rest are for interactive `claude` sessions.
Outputs come back onto the studio timeline.

| # (post) | Repo (corrected where the post had a typo) | Group | What it really is |
|---|---|---|---|
| 01 | `yt-dlp/yt-dlp` | core | downloader - already used for reference links |
| 02 | `openai/whisper` | whisper | speech-to-text; StyleForge uses faster-whisper (same models, faster on CPU) |
| 03 | `kajisho5/ffmpeg-skill` | core | 41 self-verifying FFmpeg tools + MCP server (`npx ffmpeg-skill`, global) |
| 04 | `ychoi-kr/claude-ffmpeg-skill` (post: *ychol-kr*) | core | one SKILL.md of FFmpeg recipes |
| 05 | `kurbaitaev/ghost-editor` (post: *kurbaltaev*) | ghost-editor | talking-head → finished reel, 19 styles, style cloning; Mac-first; **global** (`~/.claude/skills/ghost-editor`) |
| 06 | `AgriciDaniel/claude-shorts` (post: *agncidaniel*) | claude-shorts | long video → shorts with animated captions; bash/WSL, GPU recommended |
| 07 | `cloudai-x/threejs-skills` | threejs | 13 three.js skills (3D scenes for graphics) |
| 08 | `impertio-studio/threejs-claude-skill-package` | – | could not be verified (page unreachable); not installed |
| 09 | `iart-ai/motion-skills` | motion | explainer, lower thirds, chart animation, talking-head B-roll, Remotion |
| 10 | `Barty-Bart/motion-graphics` | motion | speech-timed motion B-roll, object separation, hype promos, SFX |
| 11 | `mattypark/Motion-graphics-skill` → now `Miftahul-Islam-Efaz/Motion-graphics-skill` | motion | Motion Video Director skill; **no open-source licence** ("All rights reserved") |
| 12/13 | `LPengYang/MotionClone` = `Bujiazi/MotionClone` | motionclone | ICLR 2025 research code that transfers camera/object motion into *generated* video (SD1.5 + AnimateDiff). Needs an NVIDIA GPU + conda; it does not edit your footage |
| 14 | `heygen-com/hyperframes` | hyperframes | HTML/CSS/JS → MP4 motion graphics with agent skills; Node 22.19+ |
| 15 | `zhuyansen/awesome-claude-video-skills` | awesome | a catalogue (~300 repos), cloned to `vendor/` for browsing |
| – | `0xsline/OpenChatCut` | openchatcut | separate local NLE with multi-track timeline + agent chat (AGPL-3.0, Node 24) |
| – | `remotion-dev/skills`, `Comfy-Org/comfy-local-mcp` | manual | Remotion needs macOS 15, so it is not used here (this Mac runs macOS 14.0): the Remotion plugin is no longer enabled in `.claude/settings.json` (it stays installed at user scope) and job sessions cannot run `npx remotion`. ComfyUI MCP via `.mcp.json.example` |

Third-party skills run code on your machine - read their SKILL.md/scripts before first use.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `SF_PORT` | 4777 | UI port (always bound to 127.0.0.1) |
| `SF_MODEL` | `claude-opus-5-5` | model of every Claude stage (the project agents pin the same model in their frontmatter) |
| `SF_MAX_TURNS` | 40 | turn limit per stage |
| `SF_BUDGET_JOB` | 6 | USD cap for all Claude stages of one job together (revisions and studio asks included) |
| `SF_BUDGET_<KEY>` | see below | USD cap of one stage run, e.g. `SF_BUDGET_PLAN=3` |
| `SF_EFFORT_<STAGE>` | see below | reasoning effort of one stage: `low`, `medium`, `high`, `xhigh`, `max` |
| `SF_MAX_FIX_ROUNDS` | 2 | QC → fix loops |
| `SF_PY` | `.venv` python | Python command |
| `SF_WHISPER_MODEL` | small | `base` (fast) … `large-v3` (accurate, best for Hindi/Hinglish) |
| `SF_YTDLP_COOKIES_BROWSER` | – | e.g. `chrome`, for links that need a login |
| `SF_TEMPLATES_DIR` | `templates/` | folder of ready-made templates (point it elsewhere for tests) |

## Usage and cost

Each Claude stage is a headless Claude Code run on Claude Opus 5.5 (`claude-opus-5-5`). Signed in with your Claude plan,
Agent SDK runs draw on your plan's usage limits; with `ANTHROPIC_API_KEY` set they bill to the API. The UI shows the
estimated cost per job. The measuring/rendering steps run locally and use no tokens, and so do template jobs and
"Open studio now" from start to finish.

Every stage has an explicit effort, a budget cap and its own short list of skills (`orchestrator/stages.mjs`):

| Stage | Effort | Budget key (default USD) | Skills the session loads |
|---|---|---|---|
| analyze | medium | analyze (1.00) | analyze-reference |
| plan (+ motion/sound passes) | high | plan (2.50) | plan-edit, timeline-edit, color-match, motion-graphics, sound-design, hyperframes, lower-thirds |
| render, fix | medium | repair (0.75) | render-edit, plan-edit, color-match, social-captions |
| review | high | critic (1.00) | qc-check |
| studio "Ask" | medium | studio (0.75) | timeline-edit, plan-edit, motion-graphics, sound-design (+ the agents' own skills) |
| photo_plan / photo_render / photo_review / photo_fix | medium | photo (1.00) | color-match, photo-style (+ qc-check for review) |
| brief (not wired yet), motion, sound, repair | high / medium | brief, motion, sound (1.00), repair (0.75) | see `stages.mjs` |

A stage gets min(its cap, what is left of the job budget). A stage that reaches its cap stops with a message that names
the variable to raise; with less than $0.05 of the job budget left, the next stage is not started. Every run (finished
or stopped) adds a `usage` entry to `job.json`: model, effort, cap, cost, `modelUsage` (subagents included), turns,
duration and blocked tool calls. Job sessions leave out the dev plugins that `.claude/settings.json` enables for
interactive work, Claude Code's bundled skills and claude.ai connectors. Check what a stage loads, without a model turn
and at no cost: `cd orchestrator && node doctor.mjs --sessions [stage ...]`.

## Safety

- The server listens on 127.0.0.1 only and rejects requests for other host names.
- Headless runs go through `orchestrator/policy.mjs`, as a PreToolUse hook (it runs before the allow rules in
  `.claude/settings.json` and inside subagents) and again as the permission callback: Claude can read the repo, write
  only inside the current job (and `styles/`), and run only `tools/*.py`, ffmpeg/ffprobe, `npx hyperframes`, jq /
  `tools/jsonq.py` and read-only helpers (ls, cat, grep, find, sed -n, awk, sort, ...). Commands are parsed with quotes,
  heredocs and `$(...)` understood; every write target (redirects, cp/mv/mkdir, ffmpeg outputs, a tool's `--job`/`--out`)
  must be inside the job. No deleting, no network, no shells. Blocked calls show up in the log with a one-line reason.
- `python -c` code and `.py` files inside the job may read anything in the repo; they are refused if they delete, move,
  start processes, use the network or exec/eval, and may write only to literal paths inside the job. This is a guard
  against mistakes, not a sandbox.

## Rights

The reference is downloaded only to measure its style; its footage and music are never put in your output.
Use music you have the rights to, and footage you shot or licensed.

## Troubleshooting

| Problem | Fix |
|---|---|
| Stage fails with an authentication error | run `claude` in a terminal and log in, or set `ANTHROPIC_API_KEY`, then press **Resume** |
| `yt-dlp could not download` | link needs login → `SF_YTDLP_COOKIES_BROWSER=chrome`, or upload the file; keep yt-dlp updated (`.venv/bin/pip install -U yt-dlp`) |
| No captions | `pip install faster-whisper` in `.venv`; captions are skipped when the footage has no speech |
| `ass` / `drawtext` filter missing | install a full FFmpeg build (gyan.dev "full" on Windows) |
| Render slow | lower resolution in the plan (`output.width/height`), or `preset: "ultrafast"` for drafts |
| Server restarted mid-job | the job shows *Interrupted* → **Resume** continues from the stage it was on |
