# StyleForge: start here (handoff for a fresh Opus 5.5 session)

This file is self-contained. You have not seen the conversation that produced it. Read it fully, then `backlog.json` for the task
you are on. Deeper evidence is in `workflow-audit.md`; sources in `sources.md`.

Date written: 2026-12-15. Repo: `~/Desktop/videoedit/styleforge` (GitHub `jack1824/socialadz-videoeditor`).

---

## 1. Goal

**What StyleForge is.** A local video and photo editor for short-form social video (Reels, Shorts, TikTok; mostly 9:16, 15-60 s)
for the user's brand page and small-business ads, plus launch-style intros made from templates. A Node orchestrator with a web UI
(`http://127.0.0.1:4777`) creates jobs and drives Claude Code through the Agent SDK. Claude plans the edit; deterministic Python and
FFmpeg tools measure, render and check it. The user approves the plan, then polishes it on a timeline studio.

**What the audit set out to find.** What is missing, extra or weak in the workflow, through seven lenses (content researcher,
brand strategist, video editor, director, VFX/motion, SFX/sound, AI workflow engineer), backed by current web research and by the
one real job on disk.

**What you must do next.**
1. Get the user's answers to the open questions (section 8) and their approval of the backlog. Implementation has not started.
2. Implement the approved backlog in the order in section 6: one task per commit, each task's acceptance tests passing before the next.
3. Then re-edit the user's videos with the improved pipeline on Opus 5.5, starting with the baseline job "gym", and compare with
   the previous render (how: `opus-handoff.md`, "How to verify").

---

## 2. Hard rules and constraints

Machine
- MacBook Air, Apple silicon, **macOS 14.0 that cannot be updated**. No macOS, Xcode or Command Line Tools updates.
- **No sudo.** Nothing that must compile: Homebrew treats this Mac as Tier 3 and cannot build bottles (python@3.12 and ffmpeg-full failed).
- No NVIDIA GPU: CPU or Apple Metal (MPS) only. Skip NVIDIA-only or CUDA-only tools.
- FFmpeg 9.1 static build in `styleforge/bin/` (has drawtext, ass, xfade, lut3d, zscale, tonemap, libvpx, deshake, minterpolate,
  afftdn, deesser, loudnorm; **no** vid.stab, **no** libplacebo). Put it first: `export PATH="$PWD/bin:$PATH"`.
- Python 3.12.11 venv in `.venv` (made from uv's interpreter, not brew). Node 22.23. HyperFrames pinned: `npx -y hyperframes@0.8.159`.
- This Mac sits exactly on the minimum OS of current ML wheels (torch 2.15.0, onnxruntime 1.32.0, mlx 0.32.5 are macOS 14.0 wheels).
  Pin versions. `opencv-contrib-python` 5.1+ needs macOS 15; Remotion needs macOS 15; `mlx-sam` needs Python 3.14.
- No GitHub SSH key: use HTTPS.

Working rules
- **Local-first.** No paid or generation APIs (Higgsfield, ElevenLabs, Gemini, any image/voice/video generation) without the user's approval.
- **Ask before any single download over 500 MB.**
- **Don't zip or package anything.**
- If a command needs interactive input you can't give, stop and give the user the exact command.
- Never commit `workspace/`, `bin/`, `.venv`, `node_modules`, `.env` or rendered videos. Small template gallery previews are allowed.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Update `HANDOFF.md` (repo root) whenever work stops: it is the running memory file the user asked for.

Product invariants (keep these)
- **The human approval gate** before the final render stays.
- **`plan/edit_plan.json` is the single source of truth** for an edit; the studio, agents and renderer all read and write it.
- **No reference footage or audio in any output.** The reference is analysed for style only.
- **The permission policy in `orchestrator/policy.mjs`** stays in force for job sessions. The backlog fixes and strengthens it (T02);
  it never loosens what jobs may write or delete.
- Template jobs and "Open studio now" jobs run with no Claude call.

Licence traps found (don't use for published work)
- rembg's **default** model (BRIA RMBG-2.0: paid for commercial use); InsightFace and CoTracker weights (non-commercial);
  Ultralytics YOLO (AGPL); Remotion above 3 people (paid); F5-TTS and XTTS weights (non-commercial); macOS `say` voices
  (personal use); CrisperWhisper weights (non-commercial); Sonniss, Mixkit and platform-library sounds must not be committed.

---

## 3. Current workflow (today)

Flows: `orchestrator/pipeline.mjs:14-21`. One job at a time.

| Stage | Owner | Output | Claude? | Model today |
|---|---|---|---|---|
| New edit (UI) | user | `job.json`, `input/`, `reference/` | no | none |
| `prepare` | orchestrator: `fetch_reference.py`, `analyze_reference.py`, `index_footage.py` | metrics, contact sheets, `footage_index.json` | no | none |
| `analyze` (only with a reference) | main session -> `style-analyst` | `analysis/style_profile.json`, `.md` | yes | unpinned |
| `plan` | main session -> `edit-planner`, then `motion-designer` / `sound-designer`; main session runs assemble + stills | `plan/edit_plan.json`, `plan_summary.md`, rough cut, stills | yes | unpinned |
| approval gate | user | approve or text feedback (`revise` re-runs plan) | no | none |
| `render` | main session -> `video-editor` (LUT, assemble, captions, finish) | `output/final.mp4` | yes | unpinned |
| `review` | main session -> `qc-reviewer` (`tools/qc.py` + looking at sheets) | `qc/review.json` | yes | unpinned |
| `fix` (up to 2 rounds) | `video-editor` + `qc-reviewer` | updated output | yes | unpinned |
| Studio | user; local renders; "Ask" -> the four specialists | plan edits | Ask only | unpinned |
| Template job | `render_template.py` (HyperFrames) | scene + plan + final | no | none |
| "Open studio now" | `starter_plan.py` | starter plan + rough cut | no | none |
| Photo job | `photo-editor`, `qc-reviewer` | styled photos | yes | unpinned |

**Model today:** set only if `SF_MODEL` is set (`orchestrator/config.mjs:17`, `claude.mjs:59`); all seven agents use
`model: inherit`; effort is never set (Opus 5.5 defaults to `medium`). On the gym job every session ran `claude-opus-5-5`
(the Claude Code default at the time). The README suggests `SF_MODEL=sonnet`.

**Agents** (`.claude/agents/`): style-analyst, edit-planner, motion-designer, sound-designer, video-editor, qc-reviewer, photo-editor.
**Own skills** (13): analyze-reference, plan-edit, color-match, render-edit, social-captions, photo-style, qc-check, style-library,
timeline-edit, motion-graphics, sound-design, video-templates, addon-router. **Add-on skills** (36 in `.claude/skills`) plus 9 dev
plugins enabled in `.claude/settings.json`. **Tools** (`tools/`): analyze_reference, index_footage, fetch_reference, beats, make_lut,
make_title, make_sfx, make_captions, render_edl, qc, photo_style, peaks, render_template, make_magic_music, starter_plan, common.

**Baseline job "gym"** (`workspace/jobs/20261214-230417-1b37`; 3 WhatsApp clips at 478x850 totalling 21.5 s + 2 photos; no reference;
30 s brief): plan $2.93 / 749 s, render $0.65 / 107 s, cancelled at review; 87 skills and 13 agents loaded per session, 0 Skill calls;
17 permission denials; `render_edl.py` run about 12 times; final 29.8 s = 340 MB (about 92 Mbps); QC found 3 of 32 shots and passed.

---

## 4. Findings

### Top 10, ranked
1. Load only the skills each stage needs; keep dev plugins out of job sessions (87 skills per session, 0 used). **T01**
2. Fix the policy parser: it splits on `;` and `|` inside quotes and denied valid commands 17 times in one job. **T02**
3. Render deterministically; Claude only repairs failures (render stage = $0.65 for fixed commands). **T05, T06**
4. Cap the export bitrate (340 MB for 30 s; YouTube recommends 8 Mbps at 1080p30; Instagram API max 300 MB). **T04**
5. Rebuild QC on `timeline.json` and platform checks; give the reviewer a rubric. **T07, T13**
6. Footage preflight and a creative-brief gate before planning (brief asked for shots that were never filmed). **T09, T11**
7. Brand kit and platform profiles; one safe-zone source (default caption y 0.72 is inside Meta's bottom 35% zone for Reels ads). **T10, T08**
8. A real SFX library from the CC0 kits already in the repo, music rights record, voice chain. **T14, T15**
9. Editable captions with reading-speed checks; talking-head cleanup proposals. **T16, T17**
10. Pin Opus 5.5 with explicit effort and budget per stage, and build evals to measure every change. **T03, T24**

### Missing / Extra / Weak per lens
**Content researcher**
- Missing: script/hook stage before the edit (T11); platform target and profiles (T08); cover frame export (T22).
- Weak: inconsistent safe zones (T08); uncapped bitrate (T04); length guidance (T08).
- Extra: none worth removing.

**Brand strategist**
- Missing: brand kit and brand memory (T10); CTA and end card (T10, T11); A/B variants (T22); rights record (T14); disclosure reminders (T22); series format (T10).
- Weak: reference-reuse risk needs a QC leak check (T07); template channels vs YouTube's "mass-produced" policy (T12).

**Video editor**
- Missing: source-quality and HDR checks (T09, T19); subject-aware reframing (T20); talking-head cleanup (T17); caption correction (T16);
  J/L cuts and speed ramps (T21); look presets without a reference (T18); aspect versions (T22); NLE hand-off (T23); stabilisation (T25).
- Weak: triple encode and no bitrate cap (T04).
- Extra: repeated rough-cut renders inside the plan stage (T06).

**Director**
- Missing: footage-vs-brief coverage check and shot list (T11); multiple light gates (T11).
- Weak: single free-text feedback box (T13); unrubric'd 0-10 reviewer score (T13).
- Extra: 2 automatic fix rounds with Claude (T05: default 1, deterministic failures only).

**VFX / motion**
- Extra: Remotion plugin and skill (unsupported on macOS 14) (T12); three.js and object-separation skills in job sessions (T01).
- Weak: motion graphics default is a 5-animation title tool or free-form add-ons (T10: HyperFrames templates);
  `photo_style.py` uses rembg's default model (T12); grain/sharpen on upscaled sources (T09).
- Missing: subject masks / text behind subject (T27). Later, not in backlog: object tracking.

**SFX / sound**
- Weak: sound-designer improvises effects (T14); no voice cleanup (T15); fixed sidechain ducking (T15); SFX density rule (T14).
- Missing: music source rules and licence record (T14); optional draft voice-over (T26).
- Extra: overlapping `sound-effects` add-on skill with a different loudness target (T01, T14).

**AI workflow**
- Extra: 87 skills / 9 plugins per session (T01); render stage via Claude (T05); coordinator-plus-subagent on every stage (T05, T06).
- Weak: policy parser and allow-rule bypass (T02); unpinned model, no effort, no budget (T03); free-text stage results (T13);
  downscaled contact sheets for vision (T13).
- Missing: evals (T24, baseline T00).

---

## 5. Proposed workflow

```
Brand kit (one-time, human)
New edit -> [1] PREPARE + PREFLIGHT ............ no model
            [2] ANALYZE reference (if any) ..... Opus 5.5, effort medium   (style-analyst)
            [3] CREATIVE BRIEF ................. Opus 5.5, effort high     (creative-director, new)
            ( GATE 1: brief + hook ) ........... human, one screen, skippable
            [4] EDIT PLAN + validate ........... Opus 5.5, effort high     (edit-planner); validate_plan.py, no model
                motion / sound passes .......... Opus 5.5, effort medium   (motion-designer, sound-designer), only if needed
            [5] ROUGH CUT + STILLS + animatic .. no model (orchestrator)
            ( GATE 2: rough cut ) .............. human: approve, time-coded notes, or open studio
            [6] FINISH RENDER .................. no model; on failure REPAIR = Opus 5.5, effort medium (video-editor)
            [7] QC v2 (hard checks) ............ no model
                CRITIC (rubric, A vs B) ........ Opus 5.5, effort high     (qc-reviewer)
            ( GATE 3: final ) .................. human: notes -> [4], or lock
            [8] EXPORT ......................... no model: versions, cover, .srt, .otio, rights + disclosure checklist
Studio at any time after [5]: manual edits, local renders, "Ask" -> Opus 5.5 specialists.
Template jobs and "Open studio now": unchanged, no model; they use [7] QC and [8] export.
```

Every stage that makes a creative or editing decision or edits files runs on `claude-opus-5-5` with an explicit effort. Deterministic
steps use no model. Each Claude stage runs the specialist as the top-level session (no relaying coordinator), with its own short skill
list, a budget cap, structured JSON output, and per-stage usage recorded in `job.json`.

---

## 6. Implementation order

`QW` = quick win (effort S, measurable against the baseline right away). Dependencies in brackets.

| # | ID | Task | Effort | Depends on |
|---|---|---|---|---|
| 1 | T00 | Freeze the gym baseline into `evals/cases/gym-01` | S, QW | none |
| 2 | T01 | Per-stage skill lists; dev plugins out of job sessions | S, QW | T00 |
| 3 | T02 | Policy: quote-aware parser, read-only helpers, PreToolUse hook | S, QW | T00 |
| 4 | T03 | Pin Opus 5.5, effort and budget per stage, record usage | S, QW | T01 |
| 5 | T04 | Bitrate cap and file-size check | S, QW | T00 |
| 6 | T12 | Remove Remotion, fix rembg model, pin wheels, fix doc mismatches | S, QW | T01 |
| 7 | T08 | Platform profiles and one safe-zone source | M | T04 |
| 8 | T07 | QC v2 on timeline and profile | M | T08 |
| 9 | T05 | Deterministic finish; Claude repair only; 1 fix round | M | T00 |
| 10 | T06 | `validate_plan.py`; orchestrator rough cut and animatic | M | T02 |
| 11 | T24 | Eval harness with cost/time/QC regression | M | T00, T07 |
| 12 | T09 | Footage preflight and warnings | M | T00 |
| 13 | T18 | Look presets without a reference | S, QW | none |
| 14 | T13 | Structured outputs, rubric critic, time-coded notes | M | T03, T07 |
| 15 | T10 | Brand kit + end card and lower-third templates | M | T08 |
| 16 | T11 | Creative brief stage and gate 1 | L | T09, T10, T13 |
| 17 | T14 | SFX library from CC0 kits, music rules, rights record | M | T02 |
| 18 | T15 | Voice chain and speech-aware ducking | M | none |
| 19 | T16 | Editable captions, re-align, reading speed, .srt | M | none |
| 20 | T17 | Talking-head cleanup proposals | M | T16 |
| 21 | T19 | HDR/log detection and SDR conversion | M | T09 |
| 22 | T22 | Export: versions, cover, variants, checklist | M | T08, T10 |
| 23 | T25 | Opt-in stabilisation (deshake) | S | none |
| 24 | T23 | OpenTimelineIO hand-off export | M | none |
| 25 | T20 | Subject-aware reframing (Apple Vision / MediaPipe) | L | none |
| 26 | T21 | J/L cuts and speed ramps | L | none |
| 27 | T26 | Optional draft voice-over (Kokoro) | M | T11 |
| 28 | T27 | Subject masks, text behind subject | L | T20 |

---

## 7. Repo facts for the implementer

Key files and functions
- `orchestrator/claude.mjs`: `runClaudeStage({jobDir, stage, prompt, emit, abort})` calls the SDK `query()` with
  `settingSources: ["project"]`, `permissionMode: "default"`, `canUseTool: makePolicy(...)`, `maxTurns`, `systemPrompt` preset
  `claude_code` + append. Returns `{text, cost, sessionId}`. Add model, effort, skills, budget and output schema here (T01, T03, T13).
- `orchestrator/policy.mjs`: `makePolicy(jobDir, onDecision)`, `bashVerdict(cmd, jobDir)`. Line 31 is the naive split (T02).
  `BIN_OK` is the command allowlist; the npx allowlist includes remotion (remove in T12).
- `orchestrator/prompts.mjs`: one prompt builder per stage (`analyze`, `plan`, `render`, `review`, `fix`, `studio`, photo stages);
  `brief(job)` builds the shared header; `finish(what)` adds the "verify then summarise" tail.
- `orchestrator/pipeline.mjs`: `FLOW` (line 14), `enqueue`/`pump` single-worker queue, `runTool(id, ctl, script, args)` (streams
  JSON progress lines from tools), `prepare`, `prepareTemplate`, `prepareStarter`, `starterPlan`, `renderTemplate`, `claudeStage`,
  `runStage`, `reviewVerdict`, `runPost` (fix loop), `startJob`, `approve`, `revise`, `resume`, `withStudioStatus`, `studioRender`,
  `templateRender`, `studioAsk`. `isStarterJob(job)` = video job with `options.studio_only`.
- `orchestrator/config.mjs`: `MODEL` (`SF_MODEL`), `MAX_TURNS` 90, `MAX_FIX_ROUNDS` 2, `PY` (prefers `.venv/bin/python`), `TEMPLATES_DIR`.
- `orchestrator/jobs.mjs`: job store (`readJob`, `writeJob`, `updateJob`, `emit`, `publicJob`), template helpers
  (`readTemplate`, `listTemplates`, `checkTemplateRequest`). `orchestrator/server.mjs`: HTTP API; `orchestrator/studio.mjs`: plan,
  library, thumbs, peaks, beats, render, ask endpoints.
- `tools/render_edl.py`: `load_plan`, `render_segment` (per clip: speed, focus crop, zoom, flash), `assemble` (concat/xfade, writes
  `work/timeline.json`), `captions`, `look_chain`, `text_chain`, `video_graph` (overlays), `loudness_filter` (measures then fixed gain,
  falls back to loudnorm), `finish` (mix, ducking at line ~354, encode at ~393), `stills`. Stages: assemble, captions, finish, all, stills.
- `tools/qc.py`: `main()` re-detects cuts with `detect_cuts` from `analyze_reference.py` (line 76) instead of using the timeline (T07).
- `tools/make_captions.py`: `transcribe` (faster-whisper `small`, VAD on), `chunk`, `fit_chunk` (wraps/shrinks to 90% width);
  default caption y 0.72 (line 187).
- `tools/common.py`: `run`, `ffprobe`, `media_info`, `extract_frames`, `contact_sheet`, `loudness_lufs`, `ok`/`die` (JSON result
  conventions every tool follows), Lab colour helpers.
- `tools/starter_plan.py`, `tools/render_template.py`, `tools/make_magic_music.py`: local, deterministic, no Claude.
- `templates/magic-school/`: HyperFrames template; output is byte-reproducible for the same props.
- UI: `ui/app.js` (home, New edit, job page, template picker), `ui/studio.js` (timeline; project inspector captions at lines 533-535).

Gotchas found
- Allow rules in `.claude/settings.json` (`Edit(/workspace/**)`, `Bash(python3 tools/*)`) are evaluated **before** `canUseTool`, so they
  bypass the per-job write check. The pipeline actually runs `.venv/bin/python`.
- Job sessions load project settings only and may only read inside the repo: the global add-ons (ghost-editor, claude-shorts,
  ffmpeg-skill in `~/.claude/skills`) are unreachable from jobs, though `addon-router` still mentions them.
- `.claude/settings.json` on `main` enables 9 dev plugins (recorded on 14 Dec at the user's request); job sessions load them too.
- `edit-planner.md:26` says the video-editor builds the LUT; `prompts.mjs:55` tells the plan stage to build it.
- Safe-zone numbers differ: y 0.12-0.80 (motion-designer, video-templates), 0.15-0.80 (social-captions), bottom 18% / top 10% (qc-reviewer).
- `requirements.txt` pins `av<19` (PyAV 19 broke faster-whisper 1.2.1). `make_captions.py` now wraps/shrinks long captions.
- zsh: a variable holding a command line does not word-split. Use HTTPS for git; for tools that clone via SSH, use
  `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=git@github.com:`.
- Test servers: use ports 4790-4799, never 4777; test jobs use the id prefix `zz-test-` and must be deleted. Never symlink repo files into
  test mirrors (a write through a link once clobbered a real tool).
- Start the app: `cd ~/Desktop/videoedit/styleforge && source .venv/bin/activate && ./scripts/start.sh`. Health: `cd orchestrator && node doctor.mjs`.

---

## 8. Open questions only the user can answer

- **Q1.** The 9 dev plugins in the repo's `.claude/settings.json` load in every job session. Move them to user scope only, or keep them
  and exclude them per run? (Blocks part of T01.)
- **Q2.** Budget ceiling per job and per stage? (The one real job cost $3.58 before review.) (T03)
- **Q3.** Which platforms first (Reels, Shorts, TikTok), and are paid ads in scope? (T08)
- **Q4.** Brand rules: logo files, colours, fonts and their licences, tone do/don't, CTA lines, intro length cap. (T10)
- **Q5.** Music: user-supplied licensed tracks, platform libraries per platform, or a paid library that covers ads (e.g. Epidemic Sound
  Pro, price unverified)? (T14)
- **Q6.** Is an extra brief/hook approval before planning acceptable, or skippable by default? (T11)
- **Q7.** Keep downloading reference reels by link, restrict to uploads, or add a terms warning?
- **Q8.** Is a consent note needed for identifiable people in client footage?
- **Q9.** Delete unused add-on skills from disk, or only exclude them from job sessions (the backlog does the latter)?

---

## 9. Index of research files (`docs/research/`)

| File | Contains |
|---|---|
| `summaries.md` | This file: the self-contained starting point |
| `workflow-audit.md` | Full audit: executive summary, current workflow map with evidence, findings tables per lens with scores (impact, effort, Mac-feasible, cost, licence risk), proposed workflow, agent and skill specs, risks and open questions, and the full source list |
| `backlog.json` | 28 ordered tasks for the implementer: id, title, lens, why (with source ids), files to change, new files, steps, acceptance tests, effort, dependencies, Mac notes, cost, licence |
| `sources.md` | Every cited source `[S1]`-`[S135]` with URL and the date shown on the page |
| `STATE.md` | Research status, repo state at the end of the audit, limits of the research, how it was done |
| `opus-handoff.md` | One-page brief: what to do first, what not to do, and how to verify the whole thing (re-edit the gym job and compare) |
