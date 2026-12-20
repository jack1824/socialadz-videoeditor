# StyleForge

Edit your own videos and photos in the style of a reference (a Reel, Short or TikTok link, a file, or a
set of photos), using Claude Code as the editor and a local web UI as the control panel.

```
 Browser UI (127.0.0.1:4777, local only)
   │  upload clips/photos/music + reference link/file + brief      ▲ live log, stills, approve / change, output
   ▼                                                               │
 orchestrator/ (Node)  ── job folders in workspace/jobs/<id>/ ─────┘
   │ 1. prepare    → runs tools/*.py itself (no tokens): download ref, measure cuts/beats/colour, index footage
   │ 2. preflight  → tools/preflight.py: resolution, length vs target, HDR, audio, music  (no tokens)
   │ 3. analyze    → Claude Agent SDK → style-analyst → style_profile.json          (only with a reference)
   │ 4. brief      → creative-director → 3 hooks, outline, CTA, honest length, gaps, shots to film
   │                                                         ── gate 1: pick a hook / edit / add footage / skip
   │ 5. plan       → edit-planner → edit_plan.json, checked by tools/validate_plan.py
   │ 6. rough cut  → orchestrator: assemble, motion / sound passes if asked, stills + labelled animatic
   │                                                         ── waits for your approval
   │ 7. finish     → orchestrator renders final.mp4 itself (no tokens); a failed step gets one Claude repair
   │ 8. QC         → tools/qc.py (hard checks), then the qc-reviewer critic: rubric + notes you accept or dismiss
   │ Studio        → timeline editing + "Ask Claude" → edit-planner / motion-designer / sound-designer
   │ Templates     → prepare → render_template (local, no Claude) → Studio
   ▼
 tools/ (Python + FFmpeg): analyze_reference · index_footage · preflight · beats · make_lut · make_look · validate_plan ·
   render_edl · make_captions · make_title · sfx_library · peaks · photo_style · qc · platforms · export_otio · render_template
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

## Draft voice-over (optional)

The draft voice runs in its own Python environment so the main `.venv` stays small (wheels only, nothing compiles):
```bash
<the same python3.12 as .venv>/bin/python3.12 -m venv .venv-tts      # see .venv/pyvenv.cfg for the interpreter
.venv-tts/bin/python -m pip install --only-binary=:all: -r requirements-tts.txt
.venv-tts/bin/python tools/draft_vo.py --setup                        # downloads the model once (~92 + 28 MB)
```
StyleForge never downloads the model itself: until `--setup` has run, the brief gate tells you to run it, and
**Check setup** lists the draft voice as optional. Licences: Kokoro-82M weights Apache-2.0; phonemizer and eSpeak NG
are GPL-3.0 (installed locally, not redistributed); the output is a draft for timing, never a final voice.

## Using it

1. **New edit** → Video or Photos → add your clips/photos (and music for video).
2. Reference: paste a link, upload the reference file(s), or pick a saved style.
3. Write what the edit should do (length, what to open/close on, keep voice-over…), pick format/length, captions.
   **Platform**: Reels (default), Shorts, TikTok or Any, and tick **This is a paid ad** for ads. That picks the
   profile in `data/platforms.json`: the safe zone for text, file and bitrate caps, length notes, and for ads the
   stricter text zone and the music / draft-voice rights checks.
   **Creative brief first** is on by default (switch it off on the form, or "Skip the brief for new edits" later).
4. **Footage check**: the clips are measured against your brief (resolution, length, HDR, sound). Problems show on
   the job page before any Claude usage; without the brief the job waits there (Continue / Add more footage).
5. **Gate 1, the brief**: three hook options to pick from, the outline, one call to action, what your footage can't
   show and a list of shots to film, and an honest length (shorter than asked when the footage is short). Approve
   (edit the text first if you like), add footage, write what to change, or skip it. When the brief has a
   voice-over script you can tick **Make a draft voice-over** and pick a voice: after you approve, it is spoken on
   this computer (Kokoro, no Claude usage) into `work/vo_draft.wav`, the planner cuts to it, and it is mixed in
   marked DRAFT. It is for timing only: replace it with your own recording before publishing (an ad cannot be
   exported with it). See "Draft voice-over" below to set it up.
6. When the strip reaches **Your OK** you see the plan table, stills and an animatic of the rough cut (a small
   video with each shot's number and note burned in; plus the draft voice-over if you made one).
   Approve, or type changes ("start on the pour shot, fewer zooms") and Claude re-plans.
7. The output appears with a player and download link, the QC checks and the critic's rubric. The critic's fixes
   are **notes**: accept or dismiss each, add your own at a time, then **Re-plan with accepted notes**.
8. **Save style** stores the analysed style (profile + LUT) in `styles/` so the next edit can reuse it without a link.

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
- Built-in assets: `tools/make_title.py` (animated transparent titles), `library/sfx/` (89 CC0 sound effects;
  `tools/sfx_library.py --list/--copy`, licences in `library/sfx/LICENSES.md`) and `library/music/` (your own tracks
  only, each with a `<track>.licence.json` sidecar; safe sources and their limits in `library/music/README.md`).
  StyleForge never downloads music. Add-ons like HyperFrames render richer graphics onto the GRAPHICS track.

## Templates

**Pick a start** on Home (or **Use a template** in New edit) offers ready-made intros and outros to put around your
own footage. The form shows each field's limit and a fit estimate, plus the platform picker; for the brand templates
(end card, lower third) an empty field shows your brand kit's value in grey and uses it at render time.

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
randomness only), the platform safe zone (each template declares `safe_zone` in template.json and is checked against the job's profile in `data/platforms.json`) with reflow for 16:9 and 1:1, text fitted to at most two lines, original design and
music only. Each template commits small **gallery assets**: `preview.mp4` (6 s, 540 px wide, muted loop),
`poster.jpg` and `strip.jpg` (4 frames). Full renders live in `workspace/` and are never committed.

## Using it straight from Claude Code (no UI)

Everything the UI does is plain Claude Code configuration, so you can drive it by hand:
```bash
cd styleforge && claude
> Create workspace/jobs/test1 with input/ and reference/ (I've copied my clips into input/).
> Use the analyze-reference skill on https://www.instagram.com/reel/XXXX for workspace/jobs/test1,
  then have the style-analyst subagent write the style profile.
> Have the creative-director write a brief, then the edit-planner plan a 20 s 9:16 edit (it checks the plan with
  tools/validate_plan.py), render it with tools/render_edl.py --stage all, run tools/qc.py and have the qc-reviewer check it.
```
`/agents` lists the eight subagents; skills load automatically when a task matches them.

## What each Claude Code file does

| File | Role |
|---|---|
| `CLAUDE.md` | project memory: job flow, folder layout, who does what, rules (write only in the job folder, look at frames before judging, validate plans, never reuse reference media) |
| `AGENTS.md` | the same rules for other agents (Codex, Cursor) |
| `.claude/agents/style-analyst.md` | reverse-engineers the reference into `style_profile.json` |
| `.claude/agents/creative-director.md` | the brief before planning: hooks, outline, CTA, honest length, coverage gaps, shot list |
| `.claude/agents/edit-planner.md` | follows the approved brief: shots/in-outs/beat-synced cuts/effects → `edit_plan.json` (never renders) |
| `.claude/agents/video-editor.md` | repair only: fixes the plan when a render, validation or QC hard check fails |
| `.claude/agents/photo-editor.md` | photo look matching and batch processing |
| `.claude/agents/qc-reviewer.md` | rubric critic: PASS / FIX / UNKNOWN per dimension with evidence; fixes become notes |
| `.claude/agents/motion-designer.md` | titles, lower thirds, kinetic type, inserts on the GRAPHICS track |
| `.claude/agents/sound-designer.md` | SFX placement, music start/drop alignment, levels |
| `.claude/skills/analyze-reference` | metric meanings + the style profile schema |
| `.claude/skills/creative-brief` | the brief schema, coverage method, honest length, hook patterns |
| `.claude/skills/plan-edit` | the edit plan schema + how to map pacing/beats onto your footage |
| `.claude/skills/color-match` | reference → `.cube` LUT, preview, tuning |
| `.claude/skills/render-edit` | render stages, stills preview, error fixes |
| `.claude/skills/social-captions` | word-highlight captions matched to the reference |
| `.claude/skills/photo-style` | photo plan schema + batch commands |
| `.claude/skills/qc-check` | QC v2 report fields, the critic rubric, time-coded notes |
| `.claude/skills/brand-kit` | `brand/brand.json`: fields, how tools and agents apply it |
| `.claude/skills/platform-profiles` | Reels / Shorts / TikTok (organic, ad) safe zones, caps and limits from `data/platforms.json` |
| `.claude/skills/style-library` | saving/reusing styles |
| `.claude/skills/video-templates` | adding a ready-made template: format, fonts and licences, determinism, safe zones, gallery assets |
| `.claude/skills/timeline-edit` | how studio lanes map to the plan; editing without undoing the user's changes |
| `.claude/skills/motion-graphics` | built-in title renderer + hand-off to HyperFrames/motion skills |
| `.claude/skills/sound-design` | SFX library, music rules (own licensed tracks only), placement and levels |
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
| `SF_MAX_FIX_ROUNDS` | 1 | automatic repair rounds after technical QC failures (taste notes never trigger one) |
| `SF_CRITIC` | on | `off` skips the Claude critic after QC (no Claude usage after approval unless a step fails) |
| `SF_BRIEF` | on | `off` skips the creative brief and gate 1 for every job (job option `brief: false` does it per job) |
| `SF_PREFLIGHT_GATE` | on | `off` shows footage warnings without stopping (job option `preflight_gate: false`); the gate only stops jobs without the brief |
| `SF_PY` | `.venv` python | Python command |
| `SF_TTS_PY` | `.venv-tts/bin/python` | Python of the optional draft voice-over (`SF_KOKORO_DIR` points at another `models/kokoro/`) |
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
| brief (creative-director) | high | brief (1.00) | creative-brief, platform-profiles |
| plan (edit-planner) | high | plan (2.50) | plan-edit, timeline-edit, color-match, platform-profiles |
| motion / sound passes (only when the plan asks) | medium | motion / sound (1.00) | motion-graphics, hyperframes(-cli), lower-thirds, animation-principles, timeline-edit, platform-profiles / sound-design, timeline-edit |
| repair (video-editor; only when a deterministic step fails) | medium | repair (0.75) | render-edit, plan-edit, color-match, social-captions |
| review (the critic) | high | critic (1.00) | qc-check, platform-profiles |
| studio "Ask" | medium | studio (0.75) | timeline-edit, plan-edit, motion-graphics, sound-design (+ the agents' own skills) |
| photo_plan / photo_render / photo_review / photo_fix | medium | photo (1.00) | color-match, photo-style (+ qc-check for review) |

No Claude for prepare, preflight, rough cut, stills/animatic, the finish render and QC: the orchestrator runs the tools.
Each Claude stage returns a structured result checked against `orchestrator/schemas/` (summary, files, assumptions,
warnings; the critic's rubric; the creative brief), and fails if it does not.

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
Downloading a reel may be against a platform's terms; that is your call (the New edit page says so). QC checks that no
output frame or audio comes from the reference.
Music comes only from your own tracks with a licence sidecar (`library/music/README.md`); sound effects from
`library/sfx/` (CC0). Use footage you shot or licensed.

## Brand kit

**Brand kit** in the sidebar (`#/brand`; Home shows a reminder while the kit is the placeholder) edits every field
below in a form with a live preview: upload a logo (PNG/WebP/SVG) and fonts (the `.ttf`/`.otf` together with its
licence file), pick colours (a hex value or the name of another colour in the kit), and press **Save brand kit**.
Problems come back next to their field and nothing is written until the kit is valid. While the shipped
**placeholder kit** is in place, edits use only its fonts and colours as neutral defaults; saving from the page makes
the kit yours (`placeholder: false`).

One file, `brand/brand.json` (every field in `brand/README.md`; the brand-kit skill): name, tagline, colours, fonts
(with their licence files in `brand/fonts/`), logo and placement, tone do/don't, CTA lines, intro cap, end card, caption
style, loudness, per-platform overrides. `tools/brand.py` checks and resolves it (`--check`, `--summary --platform <id>`,
`--template-props <template>`) and every tool, template and prompt reads it from there. The brief, plan, motion, studio
and critic stages get a short brand note in their prompt and follow it over the reference's habits. A placeholder kit
ships with the repo; with no file (or `SF_BRAND=none`, or job option `brand: false`) nothing changes.
API: `GET /api/brand` (the resolved kit, and `raw` = the file as written), `PUT /api/brand {brand}` (saved only if
`brand.py --check` passes), `POST /api/brand/logo` / `POST /api/brand/font` (uploads into `brand/`, git-ignored),
`GET /api/brand/file?path=brand/...` (kit files for the preview). Other UI endpoints: `GET /api/platforms`
(`data/platforms.json`), `GET /api/draft-voice` (is the draft voice set up, its voices).

Two brand templates render with the kit: `templates/end-card` (CTA end card, appended as a clip with
`render_template.py --clip`) and `templates/lower-third` (name strap, placed as an overlay with `--overlay`).

## Evals

`evals/run.py --case gym-01 --yes` re-runs a frozen case through the API (it approves the gates), then grades it:
QC v2 hard checks, cost and time against the baseline, denials, skills per session. Reports go to
`evals/reports/<date>/`; see `evals/README.md`. Each run with Claude stages costs real usage (it prints an estimate
first).

## Troubleshooting

| Problem | Fix |
|---|---|
| Stage fails with an authentication error | run `claude` in a terminal and log in, or set `ANTHROPIC_API_KEY`, then press **Resume** |
| `yt-dlp could not download` | link needs login → `SF_YTDLP_COOKIES_BROWSER=chrome`, or upload the file; keep yt-dlp updated (`.venv/bin/pip install -U yt-dlp`) |
| No captions | `pip install faster-whisper` in `.venv`; captions are skipped when the footage has no speech |
| `ass` / `drawtext` filter missing | install a full FFmpeg build (gyan.dev "full" on Windows) |
| Render slow | lower resolution in the plan (`output.width/height`), or `preset: "ultrafast"` for drafts |
| Server restarted mid-job | the job shows *Interrupted* → **Resume** continues from the stage it was on |
