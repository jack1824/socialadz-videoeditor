# Lane ui-app (wave 4): main web UI + orchestrator/agent follow-ups

Branch `lane/ui-app`, from `origin/feature/research-upgrades` @ 76a239f. Test server on port 4791 only. Claude
job-session budget $0: **no Claude session was started** (UI states come from stand-in job folders copied from MAIN's
`workspace/jobs/20261215-020156-f65c` and `20261214-215810-magic-intro` into this worktree's `workspace/jobs/zz-test-ui-*`,
deleted at the end; node tests replace Claude and the TTS interpreter with stand-ins). The shared Playwright browser was
being driven by the ui-studio lane at the same time, so the screenshots were taken with this lane's own headless Chrome
(puppeteer-core + chrome-headless-shell from the HyperFrames npx cache).

## What changed (one commit each)

| Commit | What |
|---|---|
| 67a4572 | New edit: Platform (Reels default / Shorts / TikTok / Any) + "This is a paid ad" -> `options.platform` / `options.ad`; hint = the profile's `length_notes` (+ `cta_notes` for ads) from `GET /api/platforms`; summary names it. Same controls in the template form (`options: {aspect, platform, ad}`). Q7 terms note under the reference link was already there (director). |
| a0a3c77 | Intro/outro wording: home "Pick a start" hint, the New edit template option + note + summary (orch-core FU). Job header: `Template: <name from the catalogue>` instead of the id; video jobs show their platform. |
| fa6e8ad | Approval panel plays `job.artifacts.animatic` under the stills (orch-flow FU); preflight warnings get a warning bar, notes a quiet one; UI served with `Cache-Control: no-cache` (an updated app.js was being run from cache). |
| 676ef46 | Draft voice-over (T26 wiring, vo FU5/6): gate 1 shows the brief's `vo_script` and, when Kokoro is set up, "Make a draft voice-over" + voice picker (`GET /api/draft-voice` = `.venv-tts/bin/python tools/draft_vo.py --list-voices`, cached 10 min; choice remembered in localStorage). `POST /approve {brief, draft_vo: {voice}}` -> after the brief is approved the orchestrator runs `PY_TTS tools/draft_vo.py --brief <job> --voice <v>` through `runTool` (new `opts.python`), stage `draft_vo`, no Claude; `job.draft_vo`; the plan prompt gets a DRAFT VOICE-OVER note; after the plan stage `applyDraftVoice()` adds `plan.audio.voiceover` (draft) once if the planner left it out. Missing venv/model: never stops the edit, never downloads; gate and log say "run `.venv-tts/bin/python tools/draft_vo.py --setup` once in a terminal". Approval panel plays `work/vo_draft.wav` marked DRAFT (artifact `draft_vo`). `config.PY_TTS` (`SF_TTS_PY` overrides) + `TTS_SETUP_COMMAND`; `orchestrator/voice.mjs`; doctor row "draft voice (Kokoro)" (optional). |
| 89bb26c | Brand page `#/brand` (evals-brand FU7, director FU): sidebar link + home strip; every brand.json field (identity, logo + upload, colours as hex or role with swatches, fonts per role + font/licence upload, tone, CTA, intro cap, loudness, caption style, titles, lower third, end card, per-platform JSON); brand.py errors mapped to their fields + a summary; "Placeholder kit" banner while `placeholder: true`; saving sends `placeholder: false` (brand.mjs keeps it); live preview (end-card sketch, caption sample, swatches) with the kit's fonts via `GET /api/brand/file` (brand/ only, realpath-checked). `GET /api/brand` also returns `raw` (the file as written, also on 400). Template forms: `GET /api/templates/:id` returns `brand_props` for `brand: true` templates (jobs.mjs readTemplate now passes `brand`); empty text fields show the kit value as placeholder + "Empty uses your brand kit"; empty colours start at the kit colour and are sent as "" unless changed. |
| b9e4e16 | T17 + agents/prompts: edit-planner (cleanup.json = proposals, apply only listed silences/high fillers, name ids, never silent; find_subject --write-plan before focus; voice_chain from preflight flags), motion-designer (behind_subject guidance), prompts (HDR converted automatically / log needs `clips[].input_lut`; `audio.voice_chain` from `flags.voice_chain`; TALKING-HEAD CLEAN-UP PROPOSALS line when analysis/cleanup.json exists), creative-brief skill (vo_script at 150 wpm, one line per beat). |
| 7532f97 | validate_plan.py: `versions/cover/logo/brand` known + shape checks; ramp-aware clip length (`render_edl.ramp_steps`) + speed_ramp limits; `input_lut` (.cube, exists); J/L limits (>= 0, long, longer than the neighbour, sound before in / after out, silent source, ramped clip, first/last clip); `audio.voiceover` (src exists, start, over-long, draft warning); the approved brief's `recommended_seconds` as target (director FU). qc.py: `loudness_target()` = plan, else brand `loudness_lufs`, else -14. requirements.txt: PyObjC 13.1 x5 `; sys_platform == "darwin"`. |
| caca8d1 | README (platform picker, draft voice + .venv-tts setup, animatic, templates = intros/outros, Brand page, endpoints, `SF_TTS_PY`), CLAUDE.md (UI pages, draft-voice rule). |
| 137cc2b | Animatic poster at 0.8 s (the rough cut opens on a fade from black). |

## Tests

- `orchestrator/voice.test.mjs` (3): voice list/labels/id cleaning, missing model message names `--setup` and "never
  downloads"; gate 1 + draft voice end to end with a stand-in TTS interpreter (`SF_TTS_PY`) and stand-in Claude:
  `draft_vo.py --brief <job> --voice bm_george` runs before `plan`, no Claude session for it, plan prompt has the
  DRAFT VOICE-OVER note, plan gets `audio.voiceover` once; missing model -> job reaches approval, `draft_vo.error`
  names the command, no voice in the plan.
- `orchestrator/followups.test.mjs` (3): planner notes (HDR vs log, voice chain, cleanup line), validate_plan new
  checks on ffmpeg fixtures (ramp length = ln 3 / 2 + 2/3 s), qc loudness target with a -16 LUFS kit / `SF_BRAND=none`.
- Real HTTP against port 4791: studio-only jobs with `platform: tiktok, ad: true` -> stored; `platform: myspace` ->
  `reels`; `GET /api/draft-voice` with the real MAIN `.venv-tts` + Kokoro: 54 voices in 0.76 s, without it: the setup
  message; the real `draft_vo.py --brief` on the stand-in brief: 8.8 s at 150 wpm, the expected plan_patch;
  `GET /api/brand/file` 200 for brand/fonts, 404 for `brand/../orchestrator/config.mjs` and `/etc/passwd`;
  Brand page in Chrome: invalid accent -> 400, error under the field, focus on it, file untouched; logo upload via
  the file chooser -> `brand/logo/testlogo.png`; save -> `placeholder: false`, banner gone, template form shows
  the new name as placeholder. (`brand/brand.json` restored and the test logo removed afterwards.)
- `scripts/check.sh`: pass (node tests incl. the two new files, 221 Python tests, compile, doctor).

## Screenshots (scratch, not committed)

`/private/tmp/claude-501/s/336442741185/scratchpad/ui-app/`: `home-1440.png`, `home-390.png`, `new-1440.png`,
`new-390.png`, `job-gate1-1440.png`, `job-gate1-390.png`, `job-gate1-novoice-1440.png`, `job-approval-1440.png`,
`job-approval-390.png`, `brand-1440.png`, `brand-390.png`, `template-form-1440.png`.

## Not done / follow-ups

1. `tools/preflight.py` (lead): `hdr_hlg` / `hdr_pq` severity `info` now that conversion is automatic (+
   `tests/test_preflight.py:73`). The planner prompt already says HDR is converted.
2. New edit "Remove pauses and retakes" -> `starter_plan.py --use-cleanup` (render-adv FU): not wired. Starter jobs
   do not transcribe (captions are off for them), so `analysis/cleanup.json` would not exist; needs `--transcribe`
   in the starter's index step when the box is ticked (pipeline `prepareStarter` + the New edit form).
3. `orchestrator/pipeline.mjs` rough cut: optionally run `find_subject.py --write-plan` when preflight's `landscape`
   note fired (render-adv FU2b). The planner is told to run it; no automatic run.
4. `tools/qc.py ink_scan` leaves its pipes open (ResourceWarning in `tests/test_export.py`): left to the guard lane /
   lead (it is an FFmpeg call).
5. Studio items (note at playhead, captions/cleanup panels, VO lane, export dialog, safe-zone guide, ...) belong to
   ui-studio.
6. MAIN housekeeping: `.git/info/exclude` (shared) got `/.venv`, `/bin`, `/orchestrator/node_modules`, `/.venv-tts` so
   worktree symlinks to MAIN do not show as untracked.

## Claude usage

$0 job-session usage (no orchestrator or Agent SDK sessions).
