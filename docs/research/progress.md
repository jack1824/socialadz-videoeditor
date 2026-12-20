# Research upgrades: progress log

Branch `feature/research-upgrades` (from `feature/templates-dark-ui` @ 3986d09 = main + research docs). Never merged into main
(Q15). Specs: `docs/research/backlog.json` (wins on details). Rules: `docs/research/summaries.md` section 2.

## Decisions (user, 2026-12-16)

| Q | Decision |
|---|---|
| Q1 | Keep the 9 dev plugins in `.claude/settings.json`; exclude them per job run with the SDK `settings` override |
| Q2 | $6 per job. Per stage: plan $2.50, brief $1, critic $1, analyze $1, motion $1, sound $1, repair $0.75, studio ask $0.75 |
| Q3 | Reels, Shorts, TikTok profiles; Reels default; ads in scope (Meta ad safe zone when `options.ad`) |
| Q4 | Placeholder brand kit, fillable from one file `brand/brand.json` plus the UI; every field documented |
| Q5 | Only the user's own music tracks, each with a licence sidecar |
| Q6 | Brief gate on, with "Skip brief" |
| Q7 | Keep link downloads + a short terms warning |
| Q8 | Consent item on the export checklist (not a blocker) |
| Q9 | Don't delete add-ons; only exclude them from job sessions |
| Q10 | $25 total Claude usage cap for job sessions in this run (evals, acceptance tests, re-edits). Usage estimates from the SDK `total_cost_usd`. Implementation agents' own tokens are reported separately |
| Q11 | Lead may click Approve at gates for eval runs and the gym re-edit |
| Q12 | Test fixtures OK under `workspace/zz-test-*` (never committed) |
| Q13 | Kokoro in a separate `.venv-tts` with the int8 model (~88 MB) |
| Q14 | Honest ~22 s gym cut + a list of shots to film to reach 30 s |
| Q15 | Leave the branch pushed, unmerged |
| Risks | FFmpeg-only voice chain (T15); deshake not vid.stab (T25); Apple Vision only, opt-in (T20/T27); Remotion out of repo settings (T12) |

## Lane plan

Almost every task touches `tools/render_edl.py`, `ui/studio.js`, `orchestrator/pipeline.mjs` or a shared SKILL.md, so a strict
"shared file = same lane" split would make one lane. Instead each file has exactly **one owning lane per wave**; a task that
needs a change in a file it does not own records a *follow-up* (exact change) in its lane log, and the lead applies it at
merge time or hands it to the owning lane in a later wave. UI wiring for backend tasks is batched into the UI lane (wave 4).
At most 3 lanes run at once. Each lane is a general-purpose Opus 5.5 subagent in its own git worktree on `lane/<name>`.

| Wave | Lane | Tasks (in order) | Owns (may edit) |
|---|---|---|---|
| 0 | lead | T00 | `evals/`, `tests/`, `scripts/check.sh`, `.gitignore` |
| 1 | `orch-core` | T01, T02, T03, T12 | `orchestrator/{claude,policy,pipeline,prompts,config,stages}.mjs`, `orchestrator/*.test.mjs`, `orchestrator/doctor.mjs`, `tools/jsonq.py`, `tools/photo_style.py`, `.claude/settings.json`, `.claude/agents/*.md`, `.claude/skills/{addon-router,motion-graphics}/SKILL.md`, `requirements.txt`, `README.md`, `ADDONS.md`, `ui/app.js` (template gallery copy only), `tests/test_orch_*.py` |
| 1 | `render-qc` | T04, T08, T07 | `tools/{render_edl,make_captions,render_template,qc,platforms}.py`, `data/platforms.json`, `.claude/skills/{plan-edit,render-edit,social-captions,video-templates,qc-check,platform-profiles}/`, `tests/test_render_*.py`, `tests/test_qc*.py`, `tests/test_platforms.py` |
| 1 | `assets` | T18, T14, T23 | `tools/{make_look,sfx_library,make_sfx,export_otio}.py`, `data/looks.json`, `library/**`, `.claude/skills/{color-match,sound-design}/SKILL.md`, `tests/test_{look,sfx,otio}*.py` |
| 2 | `orch-flow` | T05, T06, T09 | orchestrator `*.mjs` (not `studio.mjs`/`server.mjs`), `.claude/agents/*.md`, `tools/{validate_plan,preflight,index_footage}.py`, `ui/app.js` (stage strip + preflight warnings) |
| 2 | `render-media` | T25, T15, T16, T17 (tool) | `tools/{render_edl,make_captions,common,make_lut}.py`, `.claude/skills/{plan-edit,render-edit,social-captions}/` |
| 2 | `evals-brand` | T24, T10 (assets: brand/, templates, brand-kit skill, make_title), T17 (tool) | `evals/**`, `brand/**`, `templates/{end-card,lower-third}/**`, `.claude/skills/brand-kit/`, `tools/{make_title,cleanup_speech,starter_plan}.py` |
| 3 | `director` | T13, T11, T10 (integration) | orchestrator `*.mjs` incl. `server.mjs`, `studio.mjs`, `orchestrator/schemas/`, `.claude/agents/*.md`, `.claude/skills/{creative-brief,qc-check}/`, `ui/app.js`, `ui/index.html`, `CLAUDE.md`, `README.md` |
| 3 | `render-adv` | T19, T20, T27, T21, T22 | `tools/{render_edl,index_footage,find_subject,subject_mask,export_versions}.py`, `.claude/skills/{plan-edit,timeline-edit,motion-graphics}/` |
| 4 | `ui` | UI wiring for T08-T27 (studio + app) | `ui/**`, `orchestrator/{studio,server}.mjs` |
| 4 | `vo` | T26 | `tools/draft_vo.py`, `.venv-tts` (not committed), `.claude/skills/creative-brief/SKILL.md` |

Claude usage budget for job sessions (Q10 $25): wave 1 `orch-core` <= $0.50 (init-only sessions + one tiny budget test);
wave 2 `orch-flow` <= $1 (one repair test); `evals-brand` <= $6 (one gym-01 harness run); wave 3 `director` <= $3 (brief +
critic tests); final eval + gym re-edit <= $12. Lead stops if the running total would pass $25.

## Task log

| Task | Status | Commit | Tests | Notes |
|---|---|---|---|---|
| T00 | done | 2d4c329 | `tests/test_metrics.py` 2/2; baseline matches audit 2.3 (plan $2.93, render $0.65, 17 denials, 87 skills, 340,864,247 bytes, QC 3 vs 32); no media staged | `evals/metrics.py` is reusable by T24. `render_edl.py` runs counted precisely = 13 (audit said "about 12") |
| T18 | done | 13ea25e, b56cbb7 (lane/assets, merged 181e888) | 7 looks render on a gym frame and differ; cool-steel .cube through assemble/stills/finish OK; tests 14 | "planner picks a preset" deferred to the eval run (needs edit-planner follow-up) |
| T14 | done | d1ba67c | 89 CC0 WAVs, 18.7 MB, 9 categories, all source pages re-checked CC0 on 2026-12-16; ad job with unlicensed music blocked, sidecar unblocks; tests 17 | Claude sound-pass test deferred to the eval run; `make_sfx.py` kept as dev/fallback (template renders use it) |
| T23 | done | af485e1 | gym timeline -> .otio reads back 32 clips / 29.767 s (timeline.json 29.751 s); EDL 32 events; FCP XML 32 clips; tests 9 | manual check in an NLE is for the user; plugin EDL speed bug worked around |
| T01 | done | ae9817a (lane/orch-core, merged 1589d27) | init-only sessions for all 13 stages: plan/studio 7 skills, others 1-6; 0 plugin skills, 0 MCP servers (baseline 87 / 16 / 2) | plan has 7 not 3 skills (motion+sound subagents run inside plan). Needed `skillOverrides: "off"` besides `skills`. Fixed a leak: parent Claude Code env vars (MCP servers, effort) no longer reach job sessions |
| T02 | done | 3b0b39a | node tests 8; replay of all 192 gym tool calls: 6 denied vs 17 (2 real `rm`, 4 `exec` workarounds) | policy runs as PreToolUse hook (before allow rules) + canUseTool; stricter: yt-dlp/fetch_reference/MCP from outside .mcp.json denied in jobs; tools/jsonq.py added |
| T03 | done | 3dc4ec2 | live budget test ($0.24): hook denied /tmp write and cross-job Write; stopped with error_max_budget_usd; usage saved; budget tests 10 | agents `model: claude-opus-5-5` (docs + SDK accept full ids; live init confirmed); effort high for brief/plan/review, medium else; max turns 40; budgets per Q2, env-configurable |
| T12 | done | 46f0990, 32283a2 | `grep -ri remotion orchestrator .claude/agents .claude/skills/motion-graphics` empty; rembg explicit isnet-general-use (tested with stand-in; rembg not installed); pip dry-run resolves only <= macOS 14 wheels | |
| T04 | done | 9ba4064 (lane/render-qc, merged b9507ff) | gym re-render 340,864,247 -> 43,424,507 bytes; video 91.5 -> 11.5 Mbps (cap 12); -14.0 LUFS kept; H.264 High, faststart, GOP <= 2 s | triple encode left as is (not in spec) |
| T08 | done | 9b2a724, fix-up a153029 | data/platforms.json (reels default, reels_ad, shorts(_ad), tiktok(_ad), generic) + tools/platforms.py; captions measured inside the reels_ad zone | lead fix-up: organic profiles use a looser 'house' zone (y 0.10-0.78, x 0.10-0.90); ads keep Meta 14/35/6 % (Q3) |
| T07 | done | 7606e63 | QC on the old gym render: 32 shots (was 3), fails size/bitrate; reference-leak check flags a graded copy (1.0 / 0.975) and passes an unrelated clip; QC 57 s -> 19.5 s | reuse and upscale are notes, not failures; caption speed fails when >10% of chunks exceed 20 cps |
| T05 | done | d4c1b09, f6227b0 (lane/orch-flow, merged 544ea8a) | gym copy approved -> final.mp4 with no Claude session, $0 (was $0.65), stage wall = tool time; live repair test: 1 session, 7 turns, $0.28, retry rendered + QC passed | SF_MAX_FIX_ROUNDS=1; critic still runs after QC (fixes become notes); `SF_CRITIC=off` skips it |
| T06 | done | bf48150 | validate_plan.py: gym plan 0 errors / 3 warnings; rejects out past source end; orchestrator rough cut = 2 render_edl runs (baseline 13) + animatic + 6 stills | plan/motion/sound/repair run the specialist as the session (no Agent relay); render_edl refused in them; real plan-stage run deferred to the eval |
| T09 | done | 5438088 | gym preflight: upscale 2.26x, 21.46 s vs 30 s, no music; footage gate before any Claude stage ($0); HLG/PQ/VFR/rotation fixtures flagged | new footage gate (Continue / Add more footage); `SF_PREFLIGHT_GATE=off` |
| T05/T07 integration | fix | b4031d5 | flow tests 16/16 | lead: flow-test fixtures made platform-compliant (QC v2 min 3 s, 24-60 fps) |
| T25 | done | 2120528 (lane/render-media, merged b59bd1b) | shaky fixture: mean frame movement 10.30 -> 2.04 px (-80%); clips without the flag render frame-identical | deshake + 3% crop; no vid.stab |
| T15 | done | 4f28a16 | `say`+noise fixture: pause noise -7.2 dB (light) / -6.9 dB (strong) vs speech; music exactly -10 dB under speech, no pumping; -14.0 LUFS / -1.5 dBTP | ducking `auto` (speech-timed; none without speech); fix: clip_audio_gain_db now applies without music (gym mix changes) |
| T16 | done | 143ec4c | word fix -> re-render 2.3 s without re-transcribing; burned text + .srt change; 14 words in 2 s -> 3 chunks at 20.0 cps | stable-ts skipped (source-only, needs torch/openai-whisper); proportional re-timing |
| T17 | tool done | 4cfe67a | fixture: 2 pauses + "um" + retake found; accept-all 11.84 -> 5.47 s, no word cut | integration (index_footage, starter_plan, studio, planner) = follow-ups (render-adv / ui / director) |
| T24 | done | 84d64ed, 17801e0, 03feadd (lane/evals-brand, merged 7ab1ef4) | $0 cases through the server, run twice: template-magic-school, studio-only, template-end-card all PASS (23 grades, 0 failed); gym-01 case needs Claude (run by lead) | approves every gate incl. preflight; refuses to approve when the remaining stages would pass the $6 cap; `shots_detected` = detected cuts + 1 for baseline comparability |
| T10 | assets done | 4c3dc60 | brand/brand.json (placeholder: StyleForge / Where every edit casts a spell / Follow for more; Cinzel + Montserrat OFL) + README for every field (test-enforced); tools/brand.py; end-card + lower-third HyperFrames templates inside the profile safe zone (9:16, 16:9, 1:1; organic + ad) | integration (server API, prompts, captions font, UI) in `director` / `render-adv` / `ui` |
| magic-school | fix | 49838e1 | declares organic zone; 16:9 end line moved inside; 9:16 render byte-identical to before | still outside the strict ads zone (warning on ad jobs) |
| T13 | done | aaef1a7 (lane/director, merged 4d713dd) | live critic on a gym copy: $0.79, 23 turns, 0 denials, review.json valid, 17 separate frames read (no sheets); rubric 9 dimensions (verdict FIX: hook, audio) -> 3 open notes | all Claude stages return schema-checked structured output (`orchestrator/schemas/`); notes accept/dismiss + "Re-plan with accepted notes" on the job page; studio note-at-playhead = UI follow-up |
| T11 | done | 2732a55 | live brief on a gym copy: $0.57, 13 turns; 3 visual hooks, CTA, gaps (chalk, plates, sweat, deadlift/row/dips, whip-pans, final rep, racking, +8.5 s), 8-shot "film these" list; recommends 21.5 s instead of 30 s (Q14) | gate 1 page with Approve / Edit text / Add footage / Skip; footage-gate warnings move onto gate 1 when the brief is on; Q7 terms note added |
| T10 | done | 22732db, f5d321a, fix-up ceeebf4 | brief/plan/motion/studio/critic prompts get the brand note; GET/PUT /api/brand (invalid kit -> 400, never written), logo/font uploads, GET /api/platforms | lead fix-up: shipped kit has `placeholder: true` -> prompts get neutral colours only, no brand name/CTA/end card unless the brief asks; saving from the Brand page clears it |
| T02 follow-up | done | e59bbeb | literal `for` loops expanded per value; `sys.argv`/f-string/os.path.join paths resolved; the 2 resolvable eval denials now pass, `rm` still refused | `StructuredOutput` tool always allowed (needed for T13) |
| T26 | done | ebbbf70 (lane/vo, merged 8b4274a) | 60-word script -> 22.6 s WAV (af_heart) in 4.3 s; Whisper reads it back 60/60; tests skip cleanly without .venv-tts | `.venv-tts` (uv CPython 3.12, wheels only, 161 MB) + Kokoro int8 92.4 MB + voices 28.2 MB in git-ignored `models/kokoro/`; phonemizer/eSpeak NG are GPL-3.0 (local install only, not redistributed); pace fitted to 150 wpm |
| T19 | done | 2252080 (lane/render-adv, merged 8a7760e) | HLG/PQ copies of a gym clip convert within 1% brightness / 5% contrast of the SDR original (unconverted: 22% / 20% off); SDR segments byte-identical | zscale + Mobius at 203-nit white (Hable 34% too dark); log footage flagged, `clips[].input_lut` for the camera LUT; untested on real iPhone HDR |
| T20 | done | bed0af0 | 16:9 sliding-subject fixture -> 9:16: subject centre in the middle 40% in 59/59 frames (centre crop 13/40); static shot = one focus point; 10 s 1080p analysed in 1.28 s | Apple Vision via pyobjc 13.1 (1.3 MB wheels) only; body box used when faces hidden |
| T27 | done | 2eea97a | title pixels over the person 6,818 -> 1; 0.44 s per second of 1080p (balanced) | ranges > 5 s fall back to on top |
| T21 | done | 0c79f74 | J-cut 0.4 s: audio leads at 1.60 s, picture cuts at 2.00 s, length unchanged; 1x->3x ramp within 1.5 frames, A/V sync within 15 ms | plans without the fields render byte-identically. During testing a non-ending `amix->apad->atrim` graph filled the disk (17.5 GB, 02:21-02:25 on 12-16); fixed with `apad=whole_dur` + `-t` |
| T22 | done | 8caeba6 | 1:1 and 16:9 versions re-wrap captions inside each safe zone (30 frames each); cover = exact frame; one change per variant; checklist blocks ad with unlicensed music / draft voice, consent = reminder (Q8) | `render_edl --workdir` |
| render-adv extras | done | 64256bb, 757e8cb, 4398d5d | brand captions (libass loads the real font family name), brand loudness default, logo bug; voice-over mix + ducking; cleanup after transcription, starter --use-cleanup, preflight voice_chain flag | with no brand / no voiceover output is byte-identical |
| disk guard | done | 76a239f, a373301 (merged bac22c0) | check.sh refuses to start below 10 GB free and killed a run when a 3 GB file pushed free space under the threshold | part 2: every FFmpeg/ffprobe call in tools/tests/evals goes through common.run_ff (timeout, output -t and -fs caps; 70 call sites changed, 15 covered via run()); renders byte-identical; runaway amix/apad graph stops at the cap; lint test blocks unguarded calls; 244 tests pass. Not covered: Node-side FFmpeg calls, yt-dlp internals |

## Follow-up registry (changes a lane needed in files it did not own)

Exact text is in each lane log (`docs/research/lanes/<lane>.md`, "Follow-ups"). Assigned to:

| From | Follow-up | Goes to |
|---|---|---|
| assets | requirements.txt OTIO lines | done by lead (2ee38b0) |
| assets | edit-planner.md look presets + `color-match` skill; prompts.mjs:55 + video-editor step 1 `make_look.py`; sound-designer step 2 library | wave 2 `orch-flow` |
| assets | studio Look picker, rights check / 409 on ad export, library SFX in studio, hand-off button | wave 4 `ui` |
| assets | README tools list + music rules; render-edit skill hand-off line; doctor otio check | wave 3 `director` (README), wave 2 `render-media` (render-edit) , `orch-flow` (doctor) |
| orch-core | ui/index.html:51 + ui/app.js:436 template wording | wave 4 `ui` |
| render-qc | motion-designer.md:22 + qc-reviewer.md:17 use platforms.py; prompts brief() names the profile; platform-profiles skill in stage lists | wave 3 `director` |
| render-qc | ui/index.html + app.js platform/ad picker; server.mjs validate + GET /api/platforms; studio caption/text defaults + safe-zone guide | wave 4 `ui` (server.mjs part: wave 3 `director`) |
| render-qc | templates/magic-school declare safe_zone and fit the strict zone | wave 2 `evals-brand` |
| render-qc | evals/metrics.py: read timeline.detected_cuts, file.mb, video_mbps, checks | wave 2 `evals-brand` |
| orch-flow | ui/app.js approval panel animatic video; README (fix rounds 1, SF_CRITIC, SF_PREFLIGHT_GATE, stage table); CLAUDE.md flow line; plan-edit/render-edit skill notes (no render_edl in plan stages, passes.json) | wave 3 `director` (README, CLAUDE.md), wave 4 `ui` (app.js), skills done by lead (46b5792, 3238e14) |
| orch-flow | T19: decide HDR conversion from `color.transfer_class` / preflight.json; T24: approve at the preflight gate | wave 3 `render-adv`; sent to `evals-brand` |
| render-media | studio: stabilise toggle, voice/ducking controls, captions panel, cleanup proposals; studio.mjs captions/cleanup endpoints | wave 4 `ui` |
| render-media | edit-planner (stabilise, voice_chain, cleanup takes), video-editor (`--edit` captions), sound-design skill (ducking auto) | `director` (agents) / lead (sound-design) |
| render-media | index_footage runs cleanup_speech; starter_plan --use-cleanup; preflight suggests voice_chain | `render-adv` |
| evals-brand | server GET/PUT /api/brand + uploads; prompts brand summary; stages add brand-kit; planner/motion brand lines; README/CLAUDE.md | `director` |
| evals-brand | make_captions brand caption defaults; render_edl `fontsdir` + brand loudness + logo bug | `render-adv` |
| evals-brand | Brand page; template fields show brand placeholders; studio "Add lower third" | wave 4 `ui` |
| orch-core | CLAUDE.md (per-stage skills; reachable add-ons); photo-style, analyze-reference, lower-thirds, video-templates skill notes; jsonq in skills | wave 3 `director` (CLAUDE.md, skills it owns) / lead |

## Usage so far (job-session Claude usage, Q10)

| When | Spend | Running total |
|---|---|---|
| T00 | $0 | $0 |
| wave 1 `orch-core` (T03 live budget test; 41 init-only checks at $0) | $0.24 | $0.24 |
| wave 1 `assets`, `render-qc` | $0 | $0.24 |
| wave 2 `orch-flow` (T05 live repair test) | $0.28 | $0.52 |
| lead: mid-course gym-01 eval (critic off), job 20261215-020156-f65c | $1.16 (plan $0.81, sound $0.35) | $1.68 |
| wave 3 `director` (critic $0.79 + brief $0.57) | $1.35 | $3.03 |

## Resume here

- 2026-12-21: user said continue (steps 1-6). Old server on 4777 stopped. Integrity check after the 12-16 disk-full window:
  git fsck clean (both repos), 135 files changed in 01:50-02:50 all valid (py compiles, JSON parses, node --check, none
  empty except .gitkeep), pip check clean in .venv and .venv-tts, imports OK, 3 empty test temp dirs removed, 25 GB free.
- Merged: all 28 backlog tasks' backend work (render-adv merged 8a7760e). Pushed 76a239f.
- In flight: `ffmpeg-guard` (timeouts + output limits on every FFmpeg call, lint test), `ui-app` (app/job/brand UI, T17
  planner wiring, agent/prompt follow-ups), `ui-studio` (studio wiring incl. T17 proposals, export dialog, phone layout).
- Next: merge those three, then the full eval, gym -v2 re-edit, magic-school re-render, Playwright on 4790, final report.
- Job-session usage: $3.03 of $25.
- How to resume: read this file, `git log --oneline feature/research-upgrades`, fetch finished `lane/*` from the parent
  repo `/Users/arpitverma/Desktop/videoedit/.git`, merge, `scripts/check.sh`, push, continue.
