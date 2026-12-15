# StyleForge workflow audit

Date: 2026-12-15. Auditor: research panel (content researcher, brand strategist, video editor, director, VFX/motion artist,
SFX/sound designer, AI workflow engineer). Read-only audit: no code, config or media was changed. The implementer is Opus 5.5;
`backlog.json` and `opus-handoff.md` in this folder are written for it.

How to read this report
- **FACT** = seen in this repo (cited as `path:line`) or stated by a cited source (`[S#]`, listed in section 7 with its date).
- **OPINION** = the panel's judgement. Every recommendation is opinion unless marked otherwise.
- **UNVERIFIED** = a claim we could only see in a search snippet or a third-party page. Don't build rules on these.
- Scores: Impact 1-5 (5 = highest), Effort S (under a day) / M (1-3 days) / L (more), Mac = works on this MacBook Air
  (Apple silicon, macOS 14.0, no compiling), Cost, Licence risk.
- Much of the evidence comes from one real job in the workspace, `workspace/jobs/20261214-230417-1b37` ("gym": 3 clips + 2 photos,
  no reference, 30 s brief). It is the only Claude-driven job on disk, so treat its numbers as one data point, not an average.

---

## 1. Executive summary: the 10 highest-impact changes

1. **Stop loading 87 skills and 9 developer plugins into every job session.** Give each stage an explicit skill list and keep
   dev plugins out of pipeline runs. Today every stage session starts with 87 skills and 13 agents, and no stage used the Skill tool.
2. **Fix the permission policy's command parser.** It splits on `;` and `|` inside quotes, so valid FFmpeg and Python commands are
   denied: 17 denials in one job, each a wasted turn.
3. **Make rendering deterministic.** The `render` stage pays Claude ($0.65, 107 s on the gym job) to run three fixed commands.
   Let the orchestrator run them and call Claude only when a tool fails. Same for the rough cut and stills after planning.
4. **Add export profiles with a bitrate cap.** The gym job's 29.8 s final is 340 MB (about 92 Mbps). YouTube recommends 8 Mbps for
   1080p30, and Instagram's API rejects files over 300 MB.
5. **Rebuild QC on facts the pipeline already has.** QC re-detected 3 shots in a 32-clip edit and passed it. Use `timeline.json`,
   add platform checks (bitrate, safe zones, caption speed, true peak), and make the reviewer score a fixed rubric.
6. **Add a footage preflight and a creative-brief gate before planning.** The gym brief asked for shots that were never filmed
   (chalk, deadlifts, plates), and the footage was 21.5 s of 478x850 WhatsApp video for a 30 s 1080x1920 edit. Nothing warned the user.
7. **Add a brand kit and platform profiles that every agent reads.** There is no logo, colour, font, CTA or platform field anywhere,
   and the safe-zone numbers differ between four files. The default caption position (y 0.72) sits inside Meta's bottom 35% no-text zone.
8. **Give sound a real library and a voice chain.** With no music and a 9-sound synthetic kit, the sound-designer spent 5.7 minutes
   and 29 shell calls improvising effects. Use the CC0 kits already in the repo, a licence manifest per track, and FFmpeg's built-in
   voice filters.
9. **Make captions editable and checked.** There is no way to correct a wrong word, no filler/silence removal for talking heads,
   and no reading-speed check.
10. **Pin the model and measure every change.** Stages run on whatever Claude Code's default is (`model: inherit` everywhere). Pin
    Opus 5.5 with an explicit effort per stage, add a budget cap, and build a small eval set (starting with the gym job) so each
    backlog item is judged on quality, cost and time.

---

## 2. Current workflow map

### 2.1 Stage map (FACT, from the code)

Flows are defined in `orchestrator/pipeline.mjs:14-21`. One job runs at a time (single-worker queue, `pipeline.mjs:31-60`).

| # | Stage | Runs | Who / what | Produces | Claude? | Human decides? |
|---|---|---|---|---|---|---|
| 0 | New edit (UI) | `ui/app.js` -> `POST /api/jobs` | user | `job.json`, `input/`, `reference/` | no | picks media, reference, brief, format, length, captions |
| 1 | `prepare` | `pipeline.mjs` -> tools | `fetch_reference.py` (yt-dlp), `analyze_reference.py`, `index_footage.py` | `analysis/metrics.json`, contact sheets, `footage_index.json` | no | no |
| 2 | `analyze` (only with a reference) | `prompts.mjs:40-46` | main session -> `style-analyst` subagent | `analysis/style_profile.json`, `.md` | yes | no |
| 3 | `plan` | `prompts.mjs:48-58` | main session -> `edit-planner`, then `motion-designer` and `sound-designer` if needed; main session also runs `render_edl.py` assemble + stills | `plan/edit_plan.json`, `plan_summary.md`, `work/assembled.mp4`, `work/stills/stills_sheet.jpg` | yes | no |
| 4 | approval gate | job page | user | approve, or text feedback (`revise` re-runs `plan`) | no | **yes, the only gate** |
| 5 | `render` | `prompts.mjs:60-65` | main session -> `video-editor` (LUT, assemble, captions, stills, finish) | `output/final.mp4` | yes | no |
| 6 | `review` | `prompts.mjs:67-71` | main session -> `qc-reviewer` (runs `tools/qc.py`, looks at sheets) | `qc/qc_report.json`, `qc/review.json` | yes | no |
| 7 | `fix` loop | `pipeline.mjs:333-338` | `video-editor` then `qc-reviewer`, up to `SF_MAX_FIX_ROUNDS` = 2 (`config.mjs:19`) | updated output | yes | no |
| S | Studio | `ui/studio.js`, `orchestrator/studio.mjs` | user edits `edit_plan.json` on a timeline; "Update preview" and "Render final" run `render_edl.py` locally | plan edits, renders | no | yes, continuously |
| S+ | Studio "Ask" | `prompts.mjs:23-38` | main session -> one or more of the four specialists | plan changes + assemble | yes | sees the result in the studio |
| T | Template job | `pipeline.mjs:17` | `prepare` -> `tools/render_template.py` -> studio | `work/scenes/main.mp4`, plan, `output/final.mp4` | no | fills in text; polishes in studio |
| O | "Open studio now" | `pipeline.mjs:20` | `prepare` -> `tools/starter_plan.py` -> studio | starter plan + rough cut | no | edits in studio |
| P | Photo job | `pipeline.mjs:16` | `photo-editor` and `qc-reviewer` | styled photos | yes | approves the preview |

### 2.2 How Claude is called (FACT)

- One Agent SDK `query()` per stage (`orchestrator/claude.mjs:51-64`): `settingSources: ["project"]`, `permissionMode: "default"`,
  a `canUseTool` policy, `maxTurns` 90, the `claude_code` system prompt preset with a short appended note.
- **Model:** only set when the `SF_MODEL` env var is set (`claude.mjs:59`, `config.mjs:17`). Otherwise Claude Code's default is used.
  All seven subagents say `model: inherit` (`.claude/agents/*.md:6`). On the gym job every session reported `claude-opus-5-5`
  (job `logs/events.jsonl`, `session` events). The README suggests `SF_MODEL=sonnet` to save money (`README.md:214`).
- **Effort:** never set. Opus 5.5 defaults to `medium` effort [S133].
- **Structure:** each stage prompt asks the *main* session to delegate to a subagent, then verify files and summarise
  (`prompts.mjs:18-20`). So every stage pays for a coordinator plus one or more subagents.
- **No** structured output, budget cap, hooks, session resume or per-stage skill list is used (`claude.mjs:53-63`).
- Each stage is a fresh session; context is handed over through files in the job folder.

### 2.3 What the one real job shows (FACT, `workspace/jobs/20261214-230417-1b37/logs/events.jsonl`)

| Measure | Value |
|---|---|
| Stages run | prepare (11 s), plan (749 s), render (107 s), review (cancelled by the user after 44 s) |
| Claude cost | plan $2.93 (9 main turns), render $0.65 (4 turns); total $3.58 before review |
| Session load | 87 skills, 13 agents in every session; `Skill` tool calls: 0 |
| Plan stage time split | `edit-planner` about 5.2 min, `sound-designer` about 5.7 min, main session about 1 min |
| Tool calls | `sound-designer` 29 Bash, `edit-planner` 18 Bash + 11 Read; `render_edl.py` invoked about 12 times across the job |
| Policy denials | 17 (15 in plan, 1 render, 1 review) |
| Output | 32 clips, 29.8 s, 1080x1920, **340,864,247 bytes** (about 92 Mbps), -14.0 LUFS |
| QC | `qc_report.json`: 3 shots detected, `passed: true`, no issues |
| Source footage | three H.264 clips, 478x850 at 60 fps, 7.3 + 6.1 + 8.0 s = 21.5 s, plus two photos |

### 2.4 Mismatches between the docs and the code (FACT)

| Docs say | Code does |
|---|---|
| `addon-router` and `motion-graphics` skills route work to ghost-editor, claude-shorts and ffmpeg-skill in `~/.claude/skills` | Job sessions load project settings only (`claude.mjs:55`) and may only read inside the repo (`policy.mjs:63`), so those three are unreachable from the pipeline |
| `addon-router` lists MotionClone and OpenChatCut | Neither is installed (`vendor/` has no such folders) |
| `motion-graphics` skill offers Remotion | Remotion needs macOS 15 or later [S72]; this Mac is on 14.0 |
| `edit-planner.md:26`: "the video-editor builds [the LUT]" | `prompts.mjs:55` tells the plan stage to build the LUT first; on the gym job the planner tried to hand-build one |
| Safe zone: y 0.12-0.80 (`motion-designer.md:22`, `video-templates/SKILL.md:81`) | `qc-reviewer.md:18` says keep out of the bottom ~18% and top ~10%; `social-captions/SKILL.md:23` says 0.15-0.80 |
| `README.md:214`: use `SF_MODEL=sonnet` once you trust the flow | You asked for Opus 5.5 on every creative stage; the default is unpinned |
| `.claude/settings.json:8-13` allows `Bash(python3 tools/*)` and `Edit(/workspace/**)` | The pipeline runs `.venv/bin/python`, and allow rules are checked before `canUseTool` [S129], so edits anywhere under `workspace/` skip the per-job write check in `policy.mjs:64-66` |
| QC "compares pacing with the reference" (`qc-check/SKILL.md`) | With no reference there is no pacing check at all, and shot detection failed on dark footage (3 of 32) |

---

## 3. Findings by lens

Each row: type (Missing / Extra / Weak), evidence, recommendation, scores as Impact / Effort / Mac / Cost / Licence risk,
and the backlog task that covers it.

### 3.1 Content researcher

Research summary (FACT unless marked):
- TikTok tells advertisers to "introduce your content proposition in the first 3 seconds" and "prioritize your hook in the first
  6 seconds", show 5-10 words per second of on-screen text, end with a clear CTA, and run 3-5 different creatives per ad group [S8].
- Google's ABCDs for Shorts: attention (tight framing, fast start, supporting audio and text), branding, connection, direction
  (clear CTA, reinforced by voice-over) [S10]. The Shorts ad CTA button only appears at 3 s or 10 s [S11].
- Meta says over 75% of Reels views are sound-on (2024, older) [S12]. An Instagram creators post (reported Aug 2026) says the opening
  seconds decide everything and on-screen text matters for sound-off viewing (secondary source, in the agent report).
- A Buffer study of 2.7 million Reels (Jan-Aug 2026) found reach was highest at 90-179 s (+7.4% against each account's baseline) and
  slightly below baseline under 30 s; these are associations, not causes [S13].
- Specs: Shorts up to 3 minutes, 1080p max [S1]; YouTube recommends H.264 at 8 Mbps for 1080p at 24-30 fps and 12 Mbps at 48-60 fps,
  AAC 48 kHz [S2]. Instagram's publishing API: H.264/HEVC, max 25 Mbps, max 300 MB, 3 s to 15 min [S4]. TikTok in-feed ads: max 500 MB [S7].
- Safe zones: Meta publishes numbers for Reels ads: keep about 14% at the top, 35% at the bottom and 6% each side free of text and
  logos [S5][S6]. On 1080x1920 that is about 269 px top, 672 px bottom, 65 px each side (computed). TikTok and Google publish overlay
  files, not numbers [S7]. Community pixel figures for TikTok conflict and are UNVERIFIED.
- Loudness: no platform publishes a LUFS target for Shorts, Reels or TikTok; YouTube only documents "Stable volume" [S14].
  -14 LUFS with a -1 dBTP ceiling is a practitioner convention (OPINION), not a platform rule.
- Popular statistics such as "71% decide within 3 seconds" could not be traced to a primary study. Don't encode them.
- Voice-over pace for planning: about 150 words per minute, so roughly 65-80 words for 30 s (planning convention, snippet-level) [S30].

| Type | Finding | Evidence | Recommendation | I / E / Mac / Cost / Lic | Task |
|---|---|---|---|---|---|
| Missing | No script or hook stage before the edit. The plan prompt only says "strong hook" | `prompts.mjs:50`; no script file in the job layout (`CLAUDE.md:54-65`) | Add a creative brief stage: goal, audience, one message, 3 hook options, beat outline, on-screen text, CTA, optional voice-over script sized by words per second [S8][S10][S30] | 5 / L / yes / Claude usage / none | T11 |
| Missing | No platform target. One output, one set of assumptions | no `platform` field in `ui/app.js`, `server.mjs` or `plan-edit` schema | Add platform profiles (Reels, Shorts, TikTok, each organic or ad) holding safe zone, max bitrate, max size, length guidance, CTA timing [S2][S4][S5][S7][S11] | 4 / M / yes / free / none | T08 |
| Weak | Safe zones are inconsistent and too loose for Reels ads. Default caption y 0.72 is inside Meta's bottom 35% zone | `make_captions.py:187`; `social-captions/SKILL.md:23`; `motion-designer.md:22`; `qc-reviewer.md:18`; [S5] | One data file for safe zones, read by tools, agents and QC. Default captions to the strictest zone of the chosen platform (for Meta ads, keep text between y 0.14 and 0.65) | 4 / S / yes / free / none | T08 |
| Weak | Output bitrate is uncapped | final.mp4 is 340 MB for 29.8 s; `render_edl.py:393` (CRF only), `:53` (`veryfast`) | Add `-maxrate`/`-bufsize` per platform profile (start at 12 Mbps for 1080p30, an OPINION above YouTube's 8 Mbps recommendation [S2]) and a file-size check against the profile [S4][S7] | 5 / S / yes / free / none | T04 |
| Missing | No cover frame or thumbnail export | no cover output in `render_edl.py` | Export a cover JPG (9:16, key content centred; Instagram's grid crops taller-than-square, ratio reports conflict) and let the user pick the frame in the studio | 2 / S / yes / free / none | T22 |
| Missing | No trend or competitor research step | reference is a single link (`fetch_reference.py`) | Keep it manual: link the official libraries (TikTok Creative Center, Meta Ad Library, Google Ads Transparency Center) from the brief screen [S15][S16]. Don't automate scraping | 2 / S / yes / free / low | T11 |
| Weak | Length guidance is a free number | `ui/app.js:335` | Show platform guidance next to the length chips (for example Shorts ads: first 60 s play in feed, 10-30 s for action goals [S11]). Guidance only, never a block | 2 / S / yes / free / none | T08 |
| Extra | `analyze_reference_speech` option transcribes the reference "to match caption pacing" | `ui/index.html` Advanced; `prepare` in `pipeline.mjs` | Keep, but hide unless a reference is set. Low use, small cost | 1 / S / yes / free / none | none |

### 3.2 Brand strategist

Research summary (FACT unless marked):
- Design-tool brand kits hold logos, colours, fonts and tone of voice, and apply them automatically (Canva, Adobe Express; snippet-level)
  [S-agent]. Video tools extend this with caption style, intro/outro and templates (snippet-level).
- Platforms disagree on when to show the brand: Google says "brand early, often, and richly" [S10]; TikTok says early branding should
  be subtle and not hurt the hook [S9, older].
- Business accounts cannot use the general music libraries: TikTok says "Businesses cannot use the general music library for
  commercial usage" and offers the Commercial Music Library [S17]; Instagram's licensed library "is intended for personal,
  non-commercial use" and Meta's Sound Collection is the commercial-safe set [S18]; Meta's music guidelines prohibit commercial
  use without licences [S19]. Platform libraries are platform-bound (Meta's terms limit Sound Collection to Meta products [S96]).
- A/B testing: Meta Ads A/B tests (one variable, at least 7 days) [S25]; Instagram Trial Reels show a reel to non-followers first [S26];
  TikTok split tests need statistical significance [S27]; YouTube's title/thumbnail test excludes Shorts [S28]. No native organic A/B
  tool exists for Shorts or TikTok posts.
- Policy: YouTube requires disclosure only for realistic altered or synthetic content; colour, captions, upscaling and AI-written
  scripts need no label [S21]. YouTube's monetisation policy allows the "same intro and outro" when the bulk differs, and disallows
  mass-produced templated content [S22]. Instagram demotes accounts that repost others' content without significant edits [S23].
  Instagram announced (press, 2 Dec 2026) that unlabelled realistic AI content loses recommendation eligibility [S24].
  TikTok requires the commercial-content disclosure for brand promotion [S29].

| Type | Finding | Evidence | Recommendation | I / E / Mac / Cost / Lic | Task |
|---|---|---|---|---|---|
| Missing | No brand kit or brand memory. Every job starts from zero | grep for brand, logo, CTA in `orchestrator/`, `ui/app.js`, `tools/`, agents: no hits; `styles/` is empty | `brand/brand.json` + assets: logo files and placement, colours, fonts (with licence files), caption style, tone do/don't, CTA lines, end card, intro length cap, loudness target. Inject a compact summary into every stage prompt | 5 / M / yes / free / low (font licences) | T10 |
| Missing | No CTA or end card concept | plan schema in `plan-edit/SKILL.md` has no CTA field | Add `cta` to the brief and plan; render the end card from the brand kit (a small template). One CTA per video [S8][S10] | 4 / M / yes / free / none | T10, T11 |
| Missing | No variants for A/B tests | one `output.path` per plan | "Make variant" in the studio: copy the plan, change exactly one thing (hook line, first shot, CTA, cover) and record which. Export a small manifest so test results can be matched to variants [S8][S25][S26] | 3 / M / yes / free / none | T22 |
| Missing | No rights record for music, footage or fonts | `README.md:224` "Rights" is prose only | `rights.json` per job: source and licence of each music/SFX/font/stock item, plus "who is in this footage and did they agree". Block "ad" exports when music has no licence entry [S17][S18][S19] | 4 / S / yes / free / none | T14 |
| Weak | Reference flow invites reuse risk | `fetch_reference.py` downloads other people's reels; outputs must never reuse them (`CLAUDE.md` rule 4) | Keep the rule and add a QC check that no output frame or audio comes from `reference/`. Tell the user that downloading a reel may breach a platform's terms; that is their call | 2 / S / yes / free / low | T07 |
| Weak | Template-only channels risk YouTube's "mass-produced" policy | one template; [S22] | Position templates as intros and outros around original footage, and say so in the template gallery | 2 / S / yes / free / none | T12 |
| Missing | No disclosure reminders | none in UI | On export, a short checklist: paid partnership label, commercial content toggle, AI label only if realistic generated people/voices/scenes were used [S21][S24][S29] | 2 / S / yes / free / none | T22 |
| Missing | No series format | none | Save a job as a "series format" (plan skeleton + brand + template refs) so episode 2 starts from episode 1's structure | 3 / M / yes / free / none | T10 |

### 3.3 Video editor

Grade of `tools/render_edl.py` against a working editor's feature list (FACT from the code):

| Capability | Status | Evidence |
|---|---|---|
| Cuts, constant speed, still images | Present | `render_edl.py:98`, `:115-117` |
| Reframe to any aspect with a fixed focus point | Present, static only | `:100-101` |
| Linear punch-in / pull-out | Present | `:104-106` |
| xfade transitions, white flash | Present | `:108`, `:162` |
| LUT grade + look (contrast, saturation, grain, vignette, sharpen) | Present | `look_chain` |
| Text, overlays with alpha, burned captions | Present | `:229-250`, `video_graph` |
| Music, sidechain ducking, SFX, measured loudness | Present; ducking is one fixed setting | `:354`, `:300-327` |
| J-cuts and L-cuts (audio leading or trailing picture) | **Missing**: audio is locked to picture | `:157-163` |
| Speed ramps (changing speed inside a clip) | **Missing** | one `speed` per clip, `:98` |
| Subject-tracking reframe | **Missing** | fixed `focus_x/y` only |
| HDR or log footage handling | **Missing**: no colour-transfer check anywhere | no `zscale`/`tonemap` use; the build has both (local check) |
| Stabilisation, frame interpolation | **Missing** | build has `deshake`, `minterpolate`; no `vidstab` |
| Silence, filler and retake removal | **Missing** | none in `tools/` |
| Caption text correction | **Missing** | `make_captions.py:56-57` transcribes and writes; studio exposes style only (`ui/studio.js:533-535`) |
| Versions per aspect ratio | **Missing** | one output per plan |
| Export to an NLE (OTIO / FCPXML / EDL) | **Missing** | none |
| Encode efficiency | **Weak**: three x264 generations (segments CRF 16, assembled CRF 16, final CRF 18), no bitrate cap | `:131`, `:169`, `:393` |
| Multicam sync | Missing (low priority for this use) | none |

Research summary (FACT unless marked):
- This Mac sits exactly on the minimum OS for current ML wheels: torch 2.15.0, onnxruntime 1.32.0 and mlx 0.32.5 ship
  `macosx_14_0_arm64` wheels for Python 3.12 [S-B]. opencv-contrib-python 5.1 ships macOS 15 wheels only [S84]. Pin versions.
- Silence removal: faster-whisper already integrates Silero VAD (MIT) and word timestamps [S34][S35]. auto-editor exists but must not be
  installed with Homebrew here (no Sonoma bottle, it would compile) [S33]; its PyPI status conflicts between sources [S32].
- Filler and retake removal is hard: on RoughCut-Bench the best of 8 frontier models scored F1 0.67 on filler removal and 0.54 on
  retake removal [S36]. Whisper tends to omit fillers; the model that keeps them (CrisperWhisper) has non-commercial weights [S37].
- Reframing: MediaPipe 1.4.0 has an arm64 wheel and a face detector [S38][S39]; Apple Vision (saliency since macOS 10.15, person
  segmentation since 12.0, foreground masks since 14.0) is reachable through PyObjC wheels [S41][S42][S43]. Ultralytics YOLO is AGPL [S40];
  pyautoflip depends on InsightFace models that are non-commercial [S44][S45]. No source publishes speed on a MacBook Air.
- HDR to SDR needs `zscale` + `tonemap` in linear light [S46][S47]; `libplacebo` is not in the static build and needs Vulkan [S48][S49].
  Washed-out colour comes from treating PQ/HLG as SDR; detect with `color_transfer` (secondary source).
- Speed ramps: no built-in eased filter; use stepped `setpts` segments with matching `atempo` (older mailing-list guidance), `tmix` for
  blur [S51], `minterpolate` only for short slow motion [S50].
- Interchange: OpenTimelineIO 0.18.1 has a Python 3.12 arm64 wheel [S54]; adapters live in `OpenTimelineIO-Plugins` since 0.17 [S55][S56].
  The EDL adapter carries one track with linear speed, no effects [S57]; the FCP 7 XML adapter carries tracks but no transitions or
  speed [S58]. Premiere imports and exports OTIO (cuts, tracks, linear speed, markers) [S60]. No adapter carries zooms, LUTs or ramps.
- Captions: Netflix's guide allows 42 characters per line, two lines, up to 20 characters per second for adults [S61]; TikTok suggests
  5-10 words per second of on-screen text [S8]. Re-aligning corrected text is possible with stable-ts `align()` [S63]; WhisperX is a
  heavier stack [S62].

| Type | Finding | Evidence | Recommendation | I / E / Mac / Cost / Lic | Task |
|---|---|---|---|---|---|
| Weak | Triple encode and no bitrate cap | `render_edl.py:131,169,393`; 340 MB final | Cap the final (T04). Later, cut one generation: keep segments, build the finish graph from segments + concat instead of re-encoding `assembled.mp4` for the final | 5 / S then M / yes / free / none | T04 |
| Missing | No source-quality or colour check. A 478x850 source was upscaled 2.26x with grain and sharpen on top | `footage_index.json` holds width/height but nothing flags it; `index_footage.py:24-48` | Preflight flags: upscale factor, HDR/log transfer, fps mismatch, very short total footage vs target, no speech when captions are on | 5 / M / yes / free / none | T09 |
| Missing | HDR/log footage would be graded as SDR | no transfer handling; iPhones record HDR [S-B] | Branch on `color_transfer`: PQ/HLG through `zscale`+`tonemap` before the LUT; SDR untouched. Test on real iPhone HDR clips [S46][S47] | 4 / M / yes (zscale is in the build) / free / none | T19 |
| Missing | Subject is cut off when reframing landscape to vertical unless the agent guesses `focus_x` from a contact sheet | `edit-planner.md:24` | Per-shot face/saliency detection writes `focus_x/focus_y` (and later a smoothed path) into the plan. Apple Vision via PyObjC first, MediaPipe second; avoid YOLO and InsightFace for licence reasons [S38][S40][S41][S42][S45] | 4 / L / yes (speed unmeasured) / free / none | T20 |
| Missing | Talking-head cleanup (silence, fillers, retakes) | none | Three deterministic passes that only *propose* cuts for the user to accept in the studio: VAD silences, filler words from word timestamps, repeated-sentence grouping. Don't auto-delete: published model accuracy is 0.5-0.67 [S34][S35][S36] | 4 / M / yes / free / none | T17 |
| Missing | Captions cannot be corrected | `ui/studio.js:533-535` | Transcript editor in the studio; re-align corrected text instead of re-transcribing [S63]; check characters per second and line length [S61]; write an `.srt` sidecar | 4 / M-L / yes / free / none | T16 |
| Missing | J/L cuts and speed ramps | `render_edl.py:98,157-163` | Add `audio_lead`/`audio_tail` per clip and a `speed_ramp` list (stepped segments). The gym brief asked for speed ramps; the planner faked them with constant 2x clips (`plan_summary.md` rows 11, 19) | 3 / L / yes / free / none | T21 |
| Missing | No look without a reference. The planner tried to build a LUT by hand and was blocked | events at 104-138 s; `make_lut.py` needs reference frames | `tools/make_look.py`: named preset looks (teal-warm, clean, moody, warm film, B&W) that write a `.cube` plus `look` values | 3 / S-M / yes / free / none | T18 |
| Missing | Versions per aspect ratio | single output | Derived versions: one master plan plus per-ratio overrides (crop focus, caption box, safe zone, overlay anchors); captions re-wrapped per width | 3 / M / yes / free / none | T22 |
| Missing | Hand-off to an NLE | none | Export `.otio` (cuts, tracks, linear speed, markers) plus baked captions/overlays as separate clips; EDL as fallback [S54][S56][S57][S60] | 2 / M / yes / free / none | T23 |
| Weak | Shaky handheld footage has no fix | build lacks `vidstab` (local `ffmpeg -filters`) | Offer `deshake` as an opt-in per clip (translation only) [S88]. Gyroflow CLI is an optional prebuilt GPLv3 tool for later [S89] | 2 / S / yes / free / none | T25 |
| Extra | The plan stage asks the main session to render the rough cut, and subagents re-render repeatedly | about 12 `render_edl.py` runs in one job | Orchestrator renders once after the plan validates | 4 / M / yes / free / none | T06 |

### 3.4 Director

Research summary (FACT unless marked):
- Practitioner guidance (not experiments) says shot lists and storyboards made before filming prevent missed shots and reshoots;
  for talking heads and demos a shot list is enough [S65]. No controlled study for short-form was found.
- Professional review runs in gates: assembly, rough cut (story and structure), fine cut (polish), picture lock [S66, older].
  Review tools attach comments to a timecode or range and a screen position [S67].
- Automated critics: a GPT-4o judge shown keyframe grids agreed with the human majority 80.6% of the time in pairwise comparisons
  (humans agreed with each other 78.7%), yet still preferred professional edits 75% of the time [S68]. On real post-production tasks
  the best agent stack "barely crosses 30%" [S69]. A VLM evaluator's correlation with professionals rose from 0.53 to 0.98 only after
  calibration rounds, on a tiny sample [S36]. Sparse frame sampling hurts judgement of cut rhythm [S36].

| Type | Finding | Evidence | Recommendation | I / E / Mac / Cost / Lic | Task |
|---|---|---|---|---|---|
| Missing | No check that the footage can deliver the brief. The gym brief described chalk, plates, deadlifts and slow-motion sweat; the footage was three mirror-selfie clips. The edit reused the same shots 32 times | `job.json` brief; `plan_summary.md` rows; `qc/output_contact_sheet.jpg` shows near-identical frames | Creative brief stage writes a "coverage" table: each beat of the brief -> matching footage or **gap**. Gaps become a shot list ("film these 4 shots") shown before planning. The user can add footage or accept the compromise | 5 / L / yes / Claude usage / none | T11 |
| Missing | Only one gate, placed after the expensive plan ($2.93, 12 min) | `pipeline.mjs` flow | Three light gates: (1) brief and hook, cheap and early; (2) rough cut for structure; (3) final for polish. Gate 1 is one screen and skippable | 4 / L / yes / free / none | T11 |
| Weak | Feedback is one free-text box, applied by re-planning everything | `revise` in `pipeline.mjs`; `ui/app.js` approve row | Time-coded notes: `{t_in, t_out, region?, category, severity, text, resolved}` stored in `qc/notes.json`, created from the studio playhead, and passed to the planner as a list [S67] | 4 / M / yes / free / none | T13 |
| Weak | The QC reviewer gives one 0-10 score from a contact sheet, with no rubric and no calibration | `qc-reviewer.md:17-23` | Rubric with separate dimensions (hook, clarity of message, pacing, framing, captions, audio, brand, CTA, brief match), each PASS / FIX / UNKNOWN with evidence. Calibrate against a few human-scored jobs. Prefer A-vs-B comparison with the previous render [S36][S68][S131] | 4 / M / yes / Claude usage / none | T13 |
| Missing | No storyboard or animatic step | none | The rough cut with burned-in beat labels *is* the animatic; show it at gate 2. No separate storyboard tool is needed | 2 / S / yes / free / none | T06 |
| Extra | Up to 2 automatic fix rounds, each a render plus a review with Claude | `config.mjs:19`, `pipeline.mjs:333-338` | Default to 1 automatic round, and only for deterministic failures. Taste issues go to the user as notes | 3 / S / yes / saves usage / none | T05 |

### 3.5 VFX and motion

Research summary (FACT unless marked):
- HyperFrames: Apache-2.0, no render fees, Node 22.19+, renders by seeking each frame in headless Chrome; latest v0.10.44
  (2026-12-14) while this repo pins 0.8.159 [S70][S71]. Its determinism rules ban wall-clock time and unseeded randomness [S71].
- Remotion: docs say "macOS 15 (Sequoia) or later is required" [S72]; free only for individuals and companies of up to 3 people,
  otherwise paid (from $25 per seat per month) [S73][S74].
- Segmentation on this Mac: SAM 2 is Apache-2.0 but upstream documents no Mac support and has an open MPS bug [S75][S76]; the only
  published Apple-silicon numbers are third-party, on an M2 Max (about 0.2-0.33 s per 720p frame for the small model) [S77]; the MLX
  port needs Python 3.14 [S78]. SAM 3 needs CUDA [S79]. MatAnyone is non-commercial [S80]. RobustVideoMatting is GPL-3.0 and human-only [S81].
  BiRefNet is MIT [S82]. **rembg's default model is now BRIA RMBG-2.0, which needs a paid agreement for commercial use** [S83].
  Apple Vision person segmentation (macOS 12+) and foreground instance masks (macOS 14+) need no model download [S43].
- Tracking: CoTracker is CC-BY-NC [S85]; TAPIR/TAPNext are Apache-2.0 [S86]; OpenCV trackers need `opencv-contrib-python`, whose
  latest wheels need macOS 15, so pin 4.12.0.88 [S84].
- Stabilisation: `vidstab` needs a build flag this FFmpeg lacks; `deshake` is built in but translation-only [S87][S88].
- Upscaling/interpolation without compiling: Real-ESRGAN and RIFE ncnn-vulkan macOS binaries date from 2022 and their arm64 status
  is UNVERIFIED [S90][S91]; Apple's frame processor needs macOS 15.4+ [S92]. No Mac timings are published for any of these.

| Type | Finding | Evidence | Recommendation | I / E / Mac / Cost / Lic | Task |
|---|---|---|---|---|---|
| Extra | Remotion plugin (14 skills) and the `remotion-video` skill are loaded in every session but Remotion is unsupported on this Mac | `.claude/settings.json:33`; `session` event skill list; [S72] | Remove the Remotion plugin from project settings and the `remotion-video` skill from the pipeline's skill lists; drop `remotion` from `policy.mjs:39` and the `motion-graphics` table | 3 / S / n/a / free / removes a paid-licence trap [S73] | T12 |
| Extra | 13 three.js skills (about 300 KB) in every session; never used | `wc -c` of `.claude/skills/threejs-*`; 0 Skill calls | Keep on disk for interactive 3D work; exclude from pipeline sessions | 3 / S / yes / free / none | T01 |
| Weak | Motion graphics default is `make_title.py` (5 text animations) or "go use an add-on" | `motion-graphics/SKILL.md` | Make HyperFrames the one engine for anything beyond a simple title, through small *templates* (lower third, hook title, end card, callout) rendered by `render_template.py`-style tools rather than free-form agent coding | 4 / M / yes / free / none | T10 |
| Missing | No background removal or text-behind-subject | `photo_style.py:156-158` only, via `rembg` | Apple Vision masks through PyObjC first. If rembg is used, set the model explicitly (`birefnet-general-lite`, `isnet-general-use` or `u2net`), never the default [S43][S82][S83] | 3 / L / yes (speed unmeasured) / free / **high if rembg default is left** | T27 |
| Weak | `photo_style.py` calls `rembg.remove()` with the default model | `tools/photo_style.py:156-158`; [S83] | Pass an explicit session with a permissive model and note it in `requirements.txt` | 3 / S / yes / free / high today | T12 |
| Missing | Text or graphics that follow an object | none | Later: OpenCV CSRT box-follow (pin contrib 4.12.0.88) or TAPIR for points; write keyframes into `overlays[]`. Avoid CoTracker [S84][S85][S86] | 2 / L / partly / free / none | not in backlog (later) |
| Weak | Low-resolution sources get grain and sharpen added, which inflates bitrate and exaggerates artefacts | gym plan `look`: grain 8, sharpen; 478x850 sources | Preflight warning plus a rule: no grain or sharpen when the upscale factor is above 1.5. Treat AI upscaling as an optional experiment only (2022 binaries, arm64 unverified) [S90] | 3 / S / yes / free / none | T09 |
| Weak | HyperFrames is pinned two minor versions behind | `templates/magic-school/template.json` engine 0.8.159; [S70] | Stay pinned (renders are byte-reproducible today). Upgrade only with a frame-hash comparison of the template | 1 / S / yes / free / none | none |
| Extra | `object-separation` skill (SAM 2) in pipeline sessions | skill list; [S75][S76][S77] | Exclude from pipeline sessions; it needs installs the job policy forbids, and Mac support is shaky | 2 / S / partly / free / none | T01 |

### 3.6 SFX and sound

Research summary (FACT unless marked):
- Music for business use: YouTube Audio Library tracks won't get Content ID claims on YouTube, but the page says nothing about use
  elsewhere [S20]. Pixabay's licence is free without attribution, but some artists register with Content ID (UNVERIFIED), so keep the
  licence certificate [S94]. On Free Music Archive only CC0 and CC BY are safe for ads [S95]. Meta's Sound Collection is limited to Meta
  products [S96]; TikTok's library to TikTok [S17]. Epidemic Sound's Creator plan does not cover ads; Pro or Enterprise does (prices
  UNVERIFIED, third-party: about $17 per month) [S97].
- SFX: Kenney assets are CC0 [S99]; Freesound has a CC0 filter [S98]; the Sonniss GDC bundle may not be redistributed as sounds
  (licence of 27 Aug 2026) [S100]; Mixkit allows ads but not redistribution [S101].
- The repo already contains two CC0 kits: `.claude/skills/sound-effects/sfx/` (with `LICENSES.md`) and 27 `cc0-*.wav` files in
  `vendor/ghost-editor/library/sfx/`.
- Stem separation: the original Demucs repo is archived; the maintained fork installs from PyPI and uses MPS [S102][S103]. No Mac
  timings are published.
- Dialogue cleanup: DeepFilterNet has no Python 3.12 wheel, but a prebuilt arm64 binary exists [S105]. FFmpeg's `arnndn` needs a model
  file whose repo has no licence [S106][S107]. Built in and present in this build: `highpass`, `afftdn`, `deesser`, `acompressor`,
  `speechnorm`, `dynaudnorm`, `alimiter`, `agate` (local `ffmpeg -filters`; defaults per [S108]).
- Loudness: `loudnorm` two-pass with `linear=true` is the documented precise mode [S109]. `render_edl.py` already measures first and
  applies a fixed gain (`:300-327`).
- Local TTS: Kokoro-82M is Apache-2.0 and installs as wheels via `kokoro-onnx` [S110][S111]; Piper is GPL-3.0 [S112]; F5-TTS and XTTS
  weights are non-commercial [S113][S114]; macOS system voices are licensed for personal, non-commercial use (older SLA text) [S115].
- Sound-on vs sound-off: the only data found is old (2019 survey: 69% watch muted in public [S116]) or platform-commissioned. Design
  for both: captions on, and the edit must read without audio (OPINION).

| Type | Finding | Evidence | Recommendation | I / E / Mac / Cost / Lic | Task |
|---|---|---|---|---|---|
| Weak | The sound-designer improvised: 29 shell calls and 5.7 min building its own effects with FFmpeg after the 9-sound kit fell short; many attempts were denied | events 346-690 s; `plan.sfx` has 16 items incl. `impact_low.wav` | A real SFX library with categories and several variants each, built from the two CC0 kits already in the repo, exposed by a `tools/sfx_library.py --list/--copy`. The agent picks from a list; it never synthesises during a job | 4 / M / yes / free / none (CC0, keep LICENSES.md) | T14 |
| Missing | No music source when the user uploads none. The gym brief asked for percussion and bass; the edit has neither | `plan.audio` has no `music` | (a) Music slot states the need early (brief stage). (b) Optional local library folder `library/music/` with a licence manifest per track. (c) Never auto-download music. Recommend CC0/CC BY sources and the platform's own commercial library for single-platform posts [S17][S18][S20][S94][S95] | 4 / M / yes / free; paid libraries optional | T14 |
| Missing | No licence record for audio | none | `rights.json` (see brand lens); the sound-designer must write the entry when it places a track | 4 / S / yes / free / none | T14 |
| Weak | Voice gets no cleanup: no high-pass, denoise, de-ess or compression | `render_edl.py:346-357` only gain + mix | Voice chain on clip audio when speech is present: `highpass=80` -> `afftdn` (or the DeepFilterNet binary as an opt-in pre-step) -> `deesser` -> gentle `acompressor` -> mix -> measured loudness. Order matters: denoise before compression [S105][S108] | 4 / M / yes / free / none | T15 |
| Weak | Ducking is one fixed sidechain setting | `render_edl.py:354` (threshold 0.03, ratio 8, attack 15 ms, release 350 ms) | Duck from speech timestamps the pipeline already has: start 100-200 ms early, hold through short pauses, release slowly. Keep the sidechain as fallback. This is OPINION; no source measures one against the other | 3 / M / yes / free / none | T15 |
| Weak | SFX density rule is "one per 2-3 cuts"; the gym plan has 16 SFX on 32 clips | `sound-design/SKILL.md`; plan | Rule by motivation: at most one SFX per *motivated* event (transition with motion, text entrance, reveal), never per plain cut; rotate variants; keep SFX 6-12 dB under speech (OPINION; no platform guideline exists) | 3 / S / yes / free / none | T14 |
| Missing | Draft voice-over | none | Optional: Kokoro via `kokoro-onnx` for *draft* timing tracks, clearly labelled as draft. Never ship macOS `say`, F5-TTS or XTTS audio [S110][S111][S113][S114][S115] | 2 / M / yes / free / none (Kokoro) | T26 |
| Missing | Stem separation (remove music under a clip's voice) | none | Optional later: Demucs fork on MPS. Unmeasured speed on this Mac [S103] | 1 / M / yes / free / low | not in backlog (later) |
| Extra | Two sound skills (`sound-design`, add-on `sound-effects`) with different loudness targets (-14 vs -16 LUFS) | skill descriptions | Keep `sound-design` as the only pipeline skill; mine `sound-effects` for its CC0 files only | 2 / S / yes / free / none | T01, T14 |

### 3.7 AI workflow engineer

Research summary (FACT, official docs; pages show no dates unless noted):
- Every skill's name and description sits in context on each turn; full content loads on use. The SDK `skills` option takes a list of
  names; omitting it enables every discovered skill. Subagents can preload skills by name [S121][S128].
- Subagent `model` accepts `opus`, `sonnet`, `haiku`, `inherit` or a full ID; aliases map to Opus 5.5, Sonnet 5.5, Haiku 5.5 [S117][S119].
  The docs advise subagents for context isolation, parallel work and tool restriction, and the main conversation when phases share context [S117].
- Prices per million tokens: Opus 5.5 $4 in / $20 out, Sonnet 5.5 $2 / $10, Haiku 5.5 $0.10 / $0.50; cache reads $0.20 on Opus 5.5 [S120].
  Opus 5.5's default effort is `medium` [S133].
- SDK options: `model`, `fallbackModel`, `effort`, `maxTurns`, `maxBudgetUsd`, `outputFormat: {type: 'json_schema', schema}` returning
  `structured_output` (a `success` without it is a failure), `hooks`, `agents` [S124][S127]. Result messages carry `total_cost_usd`
  (an estimate), `modelUsage` (per model, includes subagents) and `permission_denials` [S126][S127].
- Permission order: hooks, deny rules, ask rules, permission mode, allow rules, then `canUseTool`. Calls approved by an allow rule
  never reach `canUseTool` [S129].
- Hooks: `PreToolUse` can deny or rewrite a call; `Stop`/`SubagentStop` can block completion with a reason (documented for the CLI;
  the SDK callback's return shape for Stop was not confirmed) [S122][S123].
- Sessions: resuming replays the whole transcript; the docs recommend passing results as application state into fresh sessions [S125].
- Prompt caching is automatic with a 5-minute default lifetime; a 1-hour option exists [S126].
- Vision: an image costs about (width/28) x (height/28) tokens; on current models the long edge is capped at 2,576 px, so a
  1080x1920 frame costs about 2,691 tokens and larger contact sheets are downscaled. More than 20 images in a request forces each
  under 3000 px [S132].
- Evals: start with 20-50 tasks from real failures, prefer deterministic graders, grade each dimension separately, give LLM judges an
  "unknown" option, calibrate against humans, and read transcripts [S131, published 2026-01-09].

| Type | Finding | Evidence | Recommendation | I / E / Mac / Cost / Lic | Task |
|---|---|---|---|---|---|
| Extra | 87 skills, 13 agents and 9 dev plugins in every job session; the Skill tool was never called | `session` events; `.claude/settings.json:24-34`; `claude.mjs:55` | Pass `skills: [...]` per stage (3-6 names). Keep dev plugins out of pipeline runs (see open question Q1). Log the counts from the `init` event and fail a test if they grow | 5 / S / yes / saves tokens every turn / none | T01 |
| Weak | Policy parser denies valid commands: it splits on `;`, `\|` and newlines inside quoted strings | `policy.mjs:31`; denials such as "command '5,noise=alls=8:allf=t[bg]' is not allowed" | Quote-aware tokenising; allow `grep`, `rg`, `find` (read-only), `sed -n`; give a one-line hint in the denial. Add unit tests from the 17 real denials | 5 / S / yes / free / none | T02 |
| Weak | `python -c` is allowed without limits, and `Edit(/workspace/**)` bypasses the per-job write check | `policy.mjs:43`; `.claude/settings.json:12`; [S129] | Move the policy into a `PreToolUse` hook (runs first, also inside subagents); remove the broad allow rules for pipeline runs; restrict `python -c` to read-only JSON/inspection or replace it with small tools (`tools/jsonq.py`) | 4 / M / yes / free / none | T02 |
| Extra | The `render` stage uses Claude to run fixed commands | `prompts.mjs:60-65`; $0.65 and 107 s on the gym job | Orchestrator runs LUT build, assemble, captions, finish. A `repair` stage with Claude runs only if a tool fails | 5 / M / yes / saves about one stage per job / none | T05 |
| Extra | Coordinator-plus-subagent on every stage; the main session mostly relays | `prompts.mjs:18-20`; 9 main turns in plan | Run each specialist as the top-level session for its stage (agent prompt appended to the system prompt, skills listed). Keep subagents only where a stage truly fans out (studio "Ask") [S117] | 4 / M / yes / saves usage / none | T05, T06 |
| Weak | Model unpinned, effort unset, no budget cap, 90-turn limit | `claude.mjs:58-59`; `config.mjs:17-18`; `README.md:214` | `model: "claude-opus-5-5"` for every creative or file-editing stage, explicit `effort` per stage, `maxBudgetUsd` per stage, `maxTurns` 40. Record `modelUsage` per stage in `job.json` [S119][S127][S133] | 4 / S / yes / free / none | T03 |
| Weak | Stage results are free text; the orchestrator checks nothing but exit status | `claude.mjs:95-97` | `outputFormat` JSON schema per stage (files written, assumptions, warnings), and treat missing `structured_output` as failure [S124] | 3 / M / yes / free / none | T13 |
| Missing | No evals. Changes are judged by eye | none | `evals/` with frozen input jobs, deterministic graders (QC v2), a rubric judge, and cost/time/denial counters. Case 1 is the gym job [S131] | 5 / M-L / yes / Claude usage per run / none | T24 |
| Weak | Vision input is contact sheets that get downscaled | `qc.py:83-84` builds one sheet; [S132] | Critic reads separate frames (long edge 1280-1920) for captions and safe zones, at most 20 per request; sheets only for pacing overview | 3 / S / yes / small token cost / none | T13 |
| Weak | Long tool runs inside a session can outlive the 5-minute prompt cache | renders of minutes between turns; [S126] | Measure `cache_read` tokens in `modelUsage` first. Deterministic renders (T05, T06) remove most of the gaps | 2 / S / yes / free / none | T03 |
| Extra | Add-on skills that overlap or cannot run in jobs | see table below | Exclude from pipeline sessions; keep on disk for interactive use | 3 / S / yes / free / none | T01, T12 |

Installed add-ons: keep, exclude from pipeline sessions, or remove (OPINION, based on the facts cited)

| Add-on | Verdict | Reason |
|---|---|---|
| `hyperframes`, `hyperframes-cli`, `hyperframes-registry` | Keep (motion stage only) | The template engine; Apache-2.0 [S70] |
| `lower-thirds`, `motion-art-direction`, `animation-principles` | Keep (motion stage only) | Direct use for titles and overlays |
| `ffmpeg-usage` | Keep for studio "Ask" only | Overlaps the global `ffmpeg-skill`, which jobs can't reach |
| `sound-effects` | Exclude; reuse its CC0 files | Overlaps `sound-design`; different loudness target |
| `motion-broll` and `talking-head-b-roll` | Exclude one; keep `talking-head-b-roll` for interactive use | Same job (speech-timed B-roll) |
| `explainer-default`, `explainer-engaging`, `explainer-high-energy`, `explainer-video`, `repo-launch-video`, `chart-animation`, `animated-infographic`, `javascript-animation` | Exclude from pipeline | Product-explainer generators; not part of "edit my footage" |
| `threejs-*` (13) | Exclude from pipeline | About 300 KB; never used |
| `object-separation` | Exclude from pipeline | SAM 2; installs forbidden in jobs; Mac support shaky [S75][S76] |
| `reverse-any-video`, `style-sampling` | Exclude from pipeline | Copy-a-video workflows; raise originality risk [S22][S23] |
| `media-use` | Exclude from pipeline | Its description offers HeyGen generation, which conflicts with the no-generation rule |
| `remotion-video` skill, Remotion plugin | Remove | Unsupported on macOS 14 [S72] |
| ghost-editor, claude-shorts, ffmpeg-skill (global) | Leave global; remove from `addon-router` text for jobs | Unreachable from job sessions |
| Dev plugins (frontend-design, playwright, context7, code-review, commit-commands, skill-creator, pyright-lsp, typescript-lsp) | Keep for development, not for jobs | See open question Q1 |

---

## 4. Proposed workflow

```
                         one-time                per job
                    +----------------+
                    |  Brand kit     |  human
                    |  brand/*.json  |
                    +-------+--------+
                            |
  New edit (UI) ------------+--> [1] PREPARE + PREFLIGHT        no model
   media, reference,             index footage, quality flags, platform profile
   brief, platform               -> analysis/preflight.json  (warnings shown in UI)
                                        |
                                 [2] ANALYZE reference          Opus 5.5 (effort medium)   only with a reference
                                        |
                                 [3] CREATIVE BRIEF             Opus 5.5 (effort high)
                                     hooks, beats, script, CTA, coverage gaps, shot list
                                        |
                              ( GATE 1: brief + hook )          human, one screen, skippable
                                        |
                                 [4] EDIT PLAN                  Opus 5.5 (effort high)
                                     edit_plan.json  -> validate_plan.py (no model)
                                     motion / sound passes only if the brief calls for them   Opus 5.5 (effort medium)
                                        |
                                 [5] ROUGH CUT + STILLS         no model (orchestrator runs render_edl)
                                        |
                              ( GATE 2: rough cut )             human: approve, time-coded notes, or open studio
                                        |
                                 [6] FINISH RENDER              no model (orchestrator)
                                     on tool failure -> REPAIR  Opus 5.5 (effort medium)
                                        |
                                 [7] QC                         no model: qc.py v2 (hard checks)
                                     then CRITIC                Opus 5.5 (effort high): rubric, separate frames, A vs B
                                        |
                              ( GATE 3: final )                 human: notes -> [4] revise, or lock
                                        |
                                 [8] EXPORT                     no model
                                     platform versions, cover, .srt, .otio, rights + disclosure checklist

  Studio (any time after [5]): manual edits, local renders, "Ask" -> Opus 5.5 specialists
  Template jobs and "Open studio now": unchanged, no model; they join at the studio and use [7] QC and [8] export
```

Role of every agent

| Agent | New / changed | Owns | Model | Reads | Writes |
|---|---|---|---|---|---|
| `style-analyst` | changed (runs as the stage's top-level session; reads platform profile) | stage 2 | `claude-opus-5-5`, effort medium | metrics, reference frames | `analysis/style_profile.json`, `.md` |
| `creative-director` | **new** | stage 3 | `claude-opus-5-5`, effort high | brief, brand kit, preflight, footage sheets, style profile | `plan/creative_brief.json`, `plan/shot_list.md` |
| `edit-planner` | changed (follows the approved brief; never renders; uses look presets and time-coded notes) | stage 4, revisions | `claude-opus-5-5`, effort high | creative brief, footage index, brand kit, notes | `plan/edit_plan.json`, `plan_summary.md` |
| `motion-designer` | changed (template-first; brand kit; platform safe zones) | stage 4 pass, studio "Ask" | `claude-opus-5-5`, effort medium | plan, brand kit | `work/graphics/*`, `plan.overlays` |
| `sound-designer` | changed (picks from the SFX library; writes rights entries; no synthesis in jobs) | stage 4 pass, studio "Ask" | `claude-opus-5-5`, effort medium | plan, timeline, library index | `plan.sfx`, `plan.audio`, `rights.json` |
| `video-editor` | changed: becomes **repair only** | stage 6 on failure | `claude-opus-5-5`, effort medium | tool error, plan | minimal plan fix |
| `qc-reviewer` | changed (rubric critic; structured output; separate frames; A vs B) | stage 7 critic | `claude-opus-5-5`, effort high | `qc_report.json`, frames, brief, brand kit | `qc/review.json` |
| `photo-editor` | unchanged apart from model pin | photo jobs | `claude-opus-5-5`, effort medium | as today | as today |

Deterministic steps (prepare, preflight, validate, rough cut, finish, QC metrics, export) use no model. No cheaper model is needed
anywhere in this design; if a mechanical text step appears later (for example titling a job), Haiku 5.5 is the right choice.

---

## 5. Specs for new or changed agents and skills

### 5.1 `creative-director` (new agent)
- **Purpose:** turn the user's brief, brand kit, footage and (optional) style profile into an approved creative brief before any
  cut is planned.
- **Inputs:** `job.json`, `brand/brand.json`, `analysis/preflight.json`, footage contact sheets and transcripts,
  `analysis/style_profile.json`, `data/platforms.json`.
- **Outputs:** `plan/creative_brief.json` = `{goal, audience, single_message, platform, hooks[3] {line, visual, why},
  chosen_hook, beats[] {purpose, seconds, footage_refs[] | gap}, on_screen_text[], vo_script?, cta {line, at}, music_need,
  coverage {covered, gaps[]}, shot_list[] {shot, why, how_to_film}, risks[]}` and `plan/shot_list.md`.
- **Tools:** Read, Write, Glob, Grep. No Bash.
- **Model:** `claude-opus-5-5`, effort high. Structured output with the schema above.
- **Key rules:** look at every contact sheet before claiming coverage; never invent footage; mark each beat covered or gap; proposition
  in the first 3 s and hook within 6 s [S8]; one message and one CTA [S8][S10]; voice-over length from words per second [S30];
  brand kit rules win over style-profile habits; no third-party IP in any line.

### 5.2 `edit-planner` (changed)
- Follows `creative_brief.json` (chosen hook, beats, CTA); explains any departure in `plan_summary.md`.
- Never runs `render_edl.py`; finishes by running `tools/validate_plan.py` and fixing what it reports.
- No reference: picks a look from `tools/make_look.py --list` instead of building a LUT.
- Revision mode: receives `qc/notes.json` and changes only what the notes ask.
- Respects preflight flags (no grain/sharpen on upscaled sources; no shot reused more than twice unless the brief accepts it).

### 5.3 `motion-designer` (changed)
- Engine order: `make_title.py` for one-line titles; HyperFrames templates for the rest. Remotion removed.
- Reads the brand kit (fonts, colours, logo placement) and the platform safe zone from `data/platforms.json`.

### 5.4 `sound-designer` (changed)
- Chooses effects with `tools/sfx_library.py --list` and copies them into `work/sfx/`; does not synthesise audio during a job.
- Placement rule: one SFX per motivated event; rotate variants; nothing within 0.15 s of another; SFX 6-12 dB under speech.
- Writes a `rights.json` entry for every music or SFX file it places. If the brief needs music and none exists, it says so in the
  summary instead of inventing a bed.

### 5.5 `video-editor` -> `repair` (changed)
- Runs only when the orchestrator's deterministic render fails. Input: the failing command, stderr tail, the plan.
- May edit `plan/edit_plan.json` minimally and re-run the failed stage once. Reports what it changed.

### 5.6 `qc-reviewer` (changed)
- **Inputs:** `qc/qc_report.json` (hard checks already done), 8-16 separate frames at key times, `creative_brief.json`, brand kit,
  the previous render's frames when one exists.
- **Output (structured):** `qc/review.json` = `{verdict, dimensions: {hook, message, pacing, framing, captions, audio, brand, cta,
  brief_match} each {rating: PASS|FIX|UNKNOWN, evidence, where}, fixes[<=5] {what, where, how}, compared_to_previous?: better|same|worse,
  notes_for_user}`.
- **Rules:** never re-measure what `qc.py` measured; UNKNOWN is allowed; taste issues are notes for the user, not FIX; a FIX must be
  doable with the plan schema.

### 5.7 New skills and data
- `creative-brief` skill: the brief schema, hook formats (labelled as practitioner patterns), script sizing, coverage method.
- `platform-profiles` skill + `data/platforms.json`: per platform and organic/ad: safe zone, max bitrate, max file size, length
  guidance, CTA timing, music rule, disclosure reminders, each with its source and date.
- `brand-kit` skill + `brand/brand.json`: schema and how each agent applies it.
- Updated: `plan-edit` (new fields), `sound-design` (library, rights), `qc-check` (QC v2 fields), `social-captions`
  (transcript edit, reading speed), `motion-graphics` (templates first, no Remotion), `addon-router` (only what jobs can reach).

### 5.8 Orchestrator changes (summary; details in `backlog.json`)
- `claude.mjs`: per-stage `model`, `effort`, `skills`, `maxBudgetUsd`, `outputFormat`; record `modelUsage` and denial counts.
- `policy.mjs`: quote-aware parser, hook-based enforcement, wider read-only allowlist.
- `pipeline.mjs`: new stages (`preflight`, `brief`, `validate`, deterministic `rough_cut` and `finish`, `repair`, `qc`, `critic`,
  `export`), three gates, one automatic fix round.

---

## 6. Risks and open questions for you

Decisions only you can make

- **Q1. Dev plugins in the repo settings.** On 14 Dec you asked for the 9 plugins to be recorded in `.claude/settings.json` on `main`.
  That file is also what job sessions load, so those plugins (and two MCP servers) start in every job stage. Options: (a) move them to
  user scope only, where they are already installed; (b) keep them in the repo and have the pipeline exclude them. Option (b) needs the
  implementer to confirm how the Agent SDK disables plugins per run; we could not confirm it from the docs.
- **Q2. Budget per job.** The one real job cost $3.58 before review. What ceiling do you want per job and per stage?
- **Q3. Platforms and ads.** Which platforms first (Reels, Shorts, TikTok), and are paid ads in scope? Ads change the safe zone
  (Meta's 35% bottom zone), music rules and disclosure reminders.
- **Q4. Brand rules.** Logo files, colours, fonts (and their licences), tone do/don't, standard CTA lines, intro length cap.
- **Q5. Music.** Will you supply licensed tracks, use platform libraries per platform, or pay for a library that covers ads
  (for example Epidemic Sound Pro; price unverified, about $17 per month)?
- **Q6. Gates.** Is an extra brief/hook approval before planning acceptable, or should it be skippable by default?
- **Q7. Reference downloads.** Downloading other people's reels for analysis may breach a platform's terms. Keep, restrict to
  uploads, or add a warning?
- **Q8. People in footage.** Do you need a consent note for identifiable people in client footage (small-business ads)?
- **Q9. Remove or keep unused add-ons on disk.** The backlog only excludes them from job sessions. Deleting them is your choice.

Risks

- **One data point.** Cost and time numbers come from a single job. Build the eval set (T24) before trusting any saving.
- **This Mac sits on the minimum OS** for torch, onnxruntime and mlx wheels. A future minimum-OS bump would lock it out; pin versions.
- **No published Mac speeds** exist for face detection, segmentation, VAD at scale or TTS on a MacBook Air. Every ML-based task
  needs a timing test before it becomes a default.
- **Automated critics are weak judges of taste.** Published agreement with humans is about 80% on pairwise choices and far lower
  on absolute scores. Keep the human gates.
- **Licence traps found:** rembg's default model (paid for commercial use), InsightFace and CoTracker weights (non-commercial),
  Ultralytics (AGPL), Remotion (paid above 3 people), macOS system voices (personal use), Sonniss sounds (no redistribution).
- **Unverified items** are marked in section 3 and listed per source below. Recheck before relying on them: TikTok organic limits
  and safe-zone pixels, Instagram's maximum Reel length, third-party prices, auto-editor's PyPI status.

Disclosures about this audit

- Beyond the commands you listed, I ran read-only `python3 -c` one-liners, `ffprobe`, `sed -n`, `wc`, `head` and `claude plugin list`
  to read job logs and media properties. Nothing was written, installed, rendered or downloaded by me in the repo.
- The web research ran in four sub-sessions. Their page-fetch tool auto-saved a few PDFs it could not parse into this Claude
  session's own `tool-results` folder (outside the repo). One sub-session read Meta help articles through a Meta help-lookup
  connector with generic queries.
- The only files created are the three in `docs/research/`.

---

## 7. Sources

Dates are publication or last-updated dates as shown on the page; "n/s" = not shown. All were accessed 2026-12-14/15.
"(snippet)" = seen only as a search excerpt. "(older)" = predates 2025.

Platforms, content and brand
- [S1] YouTube Help, Shorts length and resolution. https://support.google.com/youtube/answer/10059070 (n/s)
- [S2] YouTube Help, recommended upload encoding settings. https://support.google.com/youtube/answer/1722171 (n/s)
- [S3] YouTube Help, music in Shorts and claims. https://support.google.com/youtube/answer/13486873 (n/s)
- [S4] Meta for Developers, Instagram media publishing reference (reel specs). https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media (n/s)
- [S5] Meta Ads Guide, Instagram Reels video ads (safe zone percentages). https://www.facebook.com/business/ads-guide/update/video/instagram-reels (n/s)
- [S6] Meta Marketing API, Reels ads. https://developers.facebook.com/docs/marketing-api/creative/reels-ads (n/s)
- [S7] TikTok Ads Help, auction in-feed ads specs. https://ads.tiktok.com/help/article/tiktok-auction-in-feed-ads (June 2026)
- [S8] TikTok Ads Help, creative best practices. https://ads.tiktok.com/help/article/creative-best-practices (June 2025)
- [S9] TikTok, Creative Codes (PDF). https://ads.tiktok.com/business/library/Creative_Codes_ENG.pdf (May 2023, older)
- [S10] Google Ads Help, ABCDs of effective creative. https://support.google.com/google-ads/answer/14783551 (n/s; data from 2021)
- [S11] Google Ads Help, Shorts ads. https://support.google.com/google-ads/answer/16041697 (n/s)
- [S12] Meta for Developers blog, Reels ads. https://developers.facebook.com/blog/post/2024/11/07/unlock-the-power-of-reel-ads/ (2024-11-07, older)
- [S13] Buffer, Instagram Reels length study. https://buffer.com/resources/instagram-reels-length (2026-11-12)
- [S14] YouTube Help, Stable volume. https://support.google.com/youtube/answer/14106294 (n/s)
- [S15] TikTok Ads Help, Creative Center. https://ads.tiktok.com/help/article/creative-center (July 2026)
- [S16] Meta Transparency, Ad Library tools. https://transparency.meta.com/researchtools/ad-library-tools (2023-08-24, older)
- [S17] TikTok Ads Help, Commercial Music Library. https://ads.tiktok.com/help/article/commercial-music-library (July 2025)
- [S18] Instagram Help, music library access. https://help.instagram.com/402084904469945 (n/s; read through Meta help lookup)
- [S19] Meta, Music Guidelines. https://www.facebook.com/legal/music_guidelines (n/s)
- [S20] YouTube Help, Audio Library. https://support.google.com/youtube/answer/3376882 (n/s)
- [S21] YouTube Help, disclosing altered or synthetic content. https://support.google.com/youtube/answer/14328491 (n/s)
- [S22] YouTube Help, channel monetisation policies (reused and inauthentic content). https://support.google.com/youtube/answer/1311392 (policy renamed 2025-07-15)
- [S23] Instagram, original content guidelines. https://creators.instagram.com/original-content-guidelines/ (n/s, footer 2026)
- [S24] TechCrunch, Instagram and unlabelled AI content (press). https://techcrunch.com/2026/12/02/instagram-cracks-down-on-undisclosed-realistic-ai-generated-content/ (2026-12-02)
- [S25] Meta Business Help, A/B testing. https://www.facebook.com/business/help/1738164643098669 (n/s; read through Meta help lookup)
- [S26] Meta Newsroom, Trial Reels. https://about.fb.com/news/2024/12/trial-reels-try-content-non-followers-first/ (2024-12-10, updated 2025-06-26)
- [S27] TikTok Ads Help, split testing. https://ads.tiktok.com/help/article/split-testing (January 2026)
- [S28] YouTube Help, test and compare titles and thumbnails. https://support.google.com/youtube/answer/16391400 (n/s)
- [S29] TikTok Ads Help, commercial content disclosure. https://ads.tiktok.com/help/article/about-the-commercial-content-disclosure-setting-for-advertisers (September 2025)
- [S30] Voices.com workload calculator (words per minute; snippet). https://www.voices.com/tools/workload_calculator (n/s)

Editing and directing
- [S31] auto-editor repository. https://github.com/WyattBlue/auto-editor (n/s)
- [S32] auto-editor on PyPI vs install page (conflicting). https://pypi.org/project/auto-editor/ (2026-12-07); https://auto-editor.com/installing (n/s)
- [S33] Homebrew formula auto-editor (no Sonoma bottle). https://formulae.brew.sh/formula/auto-editor (n/s)
- [S34] Silero VAD. https://github.com/snakers4/silero-vad (n/s)
- [S35] faster-whisper on PyPI. https://pypi.org/project/faster-whisper/ (2025-10-31)
- [S36] RoughCut-Bench. https://arxiv.org/html/2611.24098v2 (2026-11-20)
- [S37] CrisperWhisper. https://github.com/nyrahealth/CrisperWhisper (n/s)
- [S38] mediapipe on PyPI. https://pypi.org/project/mediapipe/ (2026-12-11)
- [S39] MediaPipe Face Detector guide. https://developers.google.com/edge/mediapipe/solutions/vision/face_detector/python (n/s)
- [S40] Ultralytics licence. https://github.com/ultralytics/ultralytics (n/s)
- [S41] pyobjc-framework-Vision on PyPI. https://pypi.org/project/pyobjc-framework-Vision/ (2026-11-24)
- [S42] Apple, VNGenerateAttentionBasedSaliencyImageRequest. https://developer.apple.com/documentation/vision/vngenerateattentionbasedsaliencyimagerequest (2026)
- [S43] Apple, VNGeneratePersonSegmentationRequest and VNGenerateForegroundInstanceMaskRequest. https://developer.apple.com/documentation/vision/vngeneratepersonsegmentationrequest ; https://developer.apple.com/documentation/vision/vngenerateforegroundinstancemaskrequest (2026)
- [S44] pyautoflip on PyPI. https://pypi.org/project/pyautoflip/ (2026-03-27)
- [S45] InsightFace (model licence). https://github.com/deepinsight/insightface (update 2025-11-24)
- [S46] FFmpeg filter docs, tonemap (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Video/tonemap.html
- [S47] FFmpeg filter docs, zscale (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Video/zscale.html
- [S48] FFmpeg filter docs, libplacebo (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Video/libplacebo.html
- [S49] Martin Riedl FFmpeg builds (library list). https://ffmpeg.martin-riedl.de/ (build 2026-11-20)
- [S50] FFmpeg filter docs, minterpolate (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Video/minterpolate.html
- [S51] FFmpeg filter docs, tmix (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Video/tmix.html
- [S52] audalign on PyPI. https://pypi.org/project/audalign/ (2026-11-11)
- [S53] syncstart. https://github.com/rpuntaie/syncstart (n/s)
- [S54] OpenTimelineIO on PyPI. https://pypi.org/project/OpenTimelineIO/ (2025-11-09)
- [S55] OpenTimelineIO releases (adapters removed in 0.17). https://github.com/AcademySoftwareFoundation/OpenTimelineIO/releases (2024-06-24)
- [S56] OpenTimelineIO-Plugins. https://pypi.org/project/OpenTimelineIO-Plugins/ (2025-11-09)
- [S57] OTIO CMX3600 adapter. https://github.com/OpenTimelineIO/otio-cmx3600-adapter (n/s)
- [S58] OTIO FCP 7 XML adapter. https://github.com/OpenTimelineIO/otio-fcp-adapter (n/s)
- [S59] Apple, FCPXML versions. https://support.apple.com/102825 (2026-11-18)
- [S60] Adobe community, OTIO import and export. https://community.adobe.com/announcements-732/now-released-otio-import-and-export-311699 (2024-10-23, older)
- [S61] Netflix, English timed text style guide. https://partnerhelp.netflixstudios.com/hc/en-us/articles/217350977-English-Timed-Text-Style-Guide (change log 2025-12-19)
- [S62] WhisperX. https://pypi.org/project/whisperx/ (2026-05-25)
- [S63] stable-ts on PyPI. https://pypi.org/project/stable-ts/ (date not captured)
- [S64] mlx-whisper on PyPI. https://pypi.org/project/mlx-whisper/ (2025-08-29)
- [S65] StudioBinder, shot list vs storyboard. https://www.studiobinder.com/blog/shot-list-vs-storyboard/ (2024-12-15, older)
- [S66] Frame.io workflow guide, editing stages. https://workflow.frame.io/guide/editing-stages (2021, older)
- [S67] Frame.io Help, commenting. https://help.frame.io/en/articles/9105251-commenting-on-your-media (2026-09-09)
- [S68] EditDuet. https://arxiv.org/html/2509.10761 (2025-09-13)
- [S69] AgenticVBench (abstract). https://arxiv.org/abs/2605.27705 (2026-05-26)

VFX, motion and sound
- [S70] HyperFrames repository and npm. https://github.com/heygen-com/hyperframes ; https://registry.npmjs.org/hyperframes/latest (v0.10.44, 2026-12-14)
- [S71] HyperFrames, determinism. https://hyperframes.heygen.com/concepts/determinism (n/s)
- [S72] Remotion docs, system requirements. https://www.remotion.dev/docs/ (n/s)
- [S73] Remotion licence. https://raw.githubusercontent.com/remotion-dev/remotion/main/LICENSE.md (2026)
- [S74] Remotion pricing. https://www.remotion.dev/docs/license/pricing (n/s)
- [S75] SAM 2 README and INSTALL. https://github.com/facebookresearch/sam2 (updates 2024-09-30, 2024-12-11)
- [S76] SAM 2 issue 687, MPS error. https://github.com/facebookresearch/sam2/issues/687 (2025-07-28)
- [S77] SAM 2.1 MLX model card with M2 Max timings (third-party). https://huggingface.co/avbiswas/sam2.1-hiera-tiny-mlx (n/s)
- [S78] mlx-sam on PyPI. https://pypi.org/project/mlx-sam/ (2026-05-19)
- [S79] SAM 3 README. https://github.com/facebookresearch/sam3 (2026-03-27)
- [S80] MatAnyone licence. https://github.com/pq-yang/MatAnyone (2025-02)
- [S81] RobustVideoMatting. https://github.com/PeterL1n/RobustVideoMatting (2021-11-03, older)
- [S82] BiRefNet. https://github.com/ZhengPeng7/BiRefNet (2025-09-23)
- [S83] rembg README and PyPI. https://github.com/danielgatis/rembg ; https://pypi.org/project/rembg/ (n/s)
- [S84] opencv-contrib-python on PyPI (5.1.0.95: macOS 15 wheels; 4.12.0.88: macOS 13). https://pypi.org/project/opencv-contrib-python/ (2026-11-17; 2025-07-07)
- [S85] CoTracker. https://github.com/facebookresearch/co-tracker (2024-10-15, older)
- [S86] TAPNet (TAPIR, TAPNext). https://github.com/google-deepmind/tapnet (2022-2026)
- [S87] FFmpeg filter docs, vidstabdetect (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Video/vidstabdetect.html
- [S88] FFmpeg filter docs, deshake (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Video/deshake.html
- [S89] Gyroflow release and CLI docs. https://github.com/gyroflow/gyroflow/releases ; https://docs.gyroflow.xyz/app/advanced-usage/command-line-cli (v1.7.1, 2026-11-20)
- [S90] Real-ESRGAN ncnn-vulkan releases. https://github.com/xinntao/Real-ESRGAN-ncnn-vulkan/releases (2022-04-24, older)
- [S91] rife-ncnn-vulkan releases. https://github.com/nihui/rife-ncnn-vulkan/releases (2022-10-29, older)
- [S92] Apple, VTFrameProcessor availability. https://developer.apple.com/documentation/videotoolbox/vtframeprocessor (2026)
- [S93] LottieFiles, Lottie Simple License. https://lottiefiles.com/page/license (2021-09-13, older)
- [S94] Pixabay, content licence summary. https://pixabay.com/service/license-summary/ (n/s)
- [S95] Free Music Archive, licence guide. https://freemusicarchive.org/License_Guide (n/s, 2026)
- [S96] Meta, Sound Collection terms. https://www.facebook.com/sound/collection/terms (2022-03-16, older)
- [S97] Epidemic Sound plans. https://www.epidemicsound.com/pricing/ (n/s; prices from a third party, UNVERIFIED)
- [S98] Freesound FAQ. https://freesound.org/help/faq/ (n/s)
- [S99] Kenney, licence. https://kenney.nl/support (n/s)
- [S100] Sonniss GDC bundle licence. https://sonniss.com/gdc-bundle-license/ (2026-08-27)
- [S101] Mixkit licence information. https://mixkit.co/llm-info/ (December 2025)
- [S102] Demucs (archived). https://github.com/facebookresearch/demucs (2024-04-24, older)
- [S103] Demucs maintained fork and PyPI. https://github.com/adefossez/demucs ; https://pypi.org/project/demucs/ (2026-10-26; 2026-07-11)
- [S104] audio-separator on PyPI. https://pypi.org/project/audio-separator/ (n/s)
- [S105] DeepFilterNet: PyPI wheels and release binary. https://pypi.org/project/deepfilterlib/ ; https://github.com/Rikorose/DeepFilterNet/releases (2023-08-31, older)
- [S106] FFmpeg filter docs, arnndn (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Audio/arnndn.html
- [S107] arnndn model files (archived, no licence). https://github.com/richardpl/arnndn-models (2020-12-04, older)
- [S108] FFmpeg filter docs, afftdn, deesser, speechnorm, sidechaincompress (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Audio/afftdn.html
- [S109] FFmpeg filter docs, loudnorm (8.0 mirror). https://ayosec.github.io/ffmpeg-filters-docs/8.0/Filters/Audio/loudnorm.html
- [S110] Kokoro-82M model card. https://huggingface.co/hexgrad/Kokoro-82M (2025-01-27)
- [S111] kokoro-onnx on PyPI. https://pypi.org/project/kokoro-onnx/ (2026-08-19)
- [S112] Piper (moved to piper1-gpl) and piper-tts on PyPI. https://github.com/rhasspy/piper ; https://pypi.org/project/piper-tts/ (2026-12-11)
- [S113] F5-TTS (model licence). https://github.com/SWivid/F5-TTS (n/s)
- [S114] XTTS-v2 model licence. https://huggingface.co/coqui/XTTS-v2 (n/s)
- [S115] Apple macOS software licence, system voices (older SLA text). https://www.apple.com/legal/sla/docs/macOS1012.pdf (older)
- [S116] Verizon Media / Publicis Media caption survey, via Streaming Media. https://www.streamingmedia.com/Articles/News/Online-Video-News/80-of-Video-Caption-Users-Arent-Hearing-Impaired-Finds-Verizon-131860.aspx (2019, older)

Claude Code and the Agent SDK (official docs; the docs map shows "last updated 2026-12-14")
- [S117] Subagents. https://code.claude.com/docs/en/sub-agents (n/s)
- [S118] Agent SDK, subagents. https://code.claude.com/docs/en/agent-sdk/subagents (n/s)
- [S119] Model configuration. https://code.claude.com/docs/en/model-config (n/s)
- [S120] Pricing. https://platform.claude.com/docs/en/about-claude/pricing (n/s)
- [S121] Skills. https://code.claude.com/docs/en/skills (n/s)
- [S122] Hooks reference. https://code.claude.com/docs/en/hooks (n/s)
- [S123] Agent SDK, hooks. https://code.claude.com/docs/en/agent-sdk/hooks (n/s)
- [S124] Agent SDK, structured outputs. https://code.claude.com/docs/en/agent-sdk/structured-outputs (n/s)
- [S125] Agent SDK, sessions. https://code.claude.com/docs/en/agent-sdk/sessions (n/s)
- [S126] Agent SDK, cost tracking. https://code.claude.com/docs/en/agent-sdk/cost-tracking (n/s)
- [S127] Agent SDK, TypeScript reference. https://code.claude.com/docs/en/agent-sdk/typescript (n/s)
- [S128] Agent SDK, Claude Code features (settingSources, skills). https://code.claude.com/docs/en/agent-sdk/claude-code-features (n/s)
- [S129] Agent SDK, permissions. https://code.claude.com/docs/en/agent-sdk/permissions (n/s)
- [S130] Headless mode. https://code.claude.com/docs/en/headless (n/s)
- [S131] Anthropic engineering, Demystifying evals for AI agents. https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents (2026-01-09)
- [S132] Vision. https://platform.claude.com/docs/en/build-with-claude/vision (n/s)
- [S133] Effort. https://platform.claude.com/docs/en/build-with-claude/effort (n/s)
- [S134] Agent SDK, modifying system prompts. https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts (n/s)
- [S135] Models overview. https://platform.claude.com/docs/en/about-claude/models/overview (n/s)

Notes on source tags used in the tables
- `[S-agent]` = brand-kit descriptions from Canva and Adobe help pages that returned errors on fetch; snippet-level only.
- `[S-B]` = wheel-tag facts read from PyPI file listings for torch 2.15.0 (2026-10-28), onnxruntime 1.32.0 (2026-11-13) and
  mlx 0.32.5 (2026-11-25): https://pypi.org/project/torch/#files , https://pypi.org/project/onnxruntime/#files ,
  https://pypi.org/project/mlx/#files . Apple's note that iPhones record Dolby Vision HDR: https://support.apple.com/en-by/102241 (2025-03-20).
