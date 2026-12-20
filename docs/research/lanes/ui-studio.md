# Lane `ui-studio` (wave 4): the new backend features in the timeline studio

Branch `lane/ui-studio`, from `origin/feature/research-upgrades` @ 76a239f. Port 4792. Claude job-session budget $0:
no session was started and the studio "Ask" button was not used. Every new control calls a deterministic tool.

## What changed

`orchestrator/studio.mjs` (new endpoints; `runPyJson` for quick reads, the pipeline's `runTool` for long actions so
their lines stream into the job log; long actions run one at a time per job and never while a render or a Claude edit
runs: 409 "busy"):

| Endpoint | Tool | Notes |
|---|---|---|
| `GET /api/looks`, `POST /api/jobs/:id/look {look, strength}` | `make_look.py --job` | `look: ""` = no look. A reference match LUT is copied to `analysis/grade_reference.cube` before a look overwrites `analysis/grade.cube`, and "no look" puts it back |
| `GET /api/sfx-library`, `GET /api/sfx-library/:name/audio`, `POST /api/jobs/:id/sfx {names}` | `sfx_library.py --copy` | returns `copied[].src` + `suggested_gain_db`; only names from `library/sfx/index.json` |
| `GET /api/jobs/:id/rights`, `POST /api/jobs/:id/allow-draft-voice {allow}` | `sfx_library.py --check-rights` | the second sets/clears `job.options.allow_draft_voice` |
| `POST /api/jobs/:id/render` (changed) | rights check first for `finish`/`all` | blocked -> **409** `{error, blocked, rights, fix}`; warnings come back with the 200 |
| `GET /api/jobs/:id/platform` | `platforms.py --job` | cached per plan/job mtime |
| `GET /api/jobs/:id/captions`, `POST .../captions/edit {from, to, text}` | `make_captions.py --list` / `--edit` | 404 before the first transcript; width/height/style/platform from the plan |
| `GET /api/jobs/:id/cleanup`, `POST .../cleanup/run` | `cleanup_speech.py --job --transcribe` | proposals only |
| `POST /api/jobs/:id/subject {clip}` | `find_subject.py --clip` | 422 when Apple Vision is missing |
| `POST /api/jobs/:id/lower-third {props, seconds}` | `render_template.py --template lower-third --overlay work/graphics/lower_third_N.webm` | props checked against the template's fields |
| `GET/POST /api/jobs/:id/export {versions, cover, checklist}`, `POST .../variant`, `POST .../handoff` | `export_versions.py`, `export_otio.py` | cover needs the final video (409 otherwise) |
| `GET /api/jobs/:id/plan` (changed) | | also returns `finish` (= `work/finish_report.json`, see follow-up 1) and `task` |
| `GET /api/jobs/:id/library` (changed) | | lists the plan's voice-over file (`voiceover`, `draft`) |
| `GET /api/jobs/:id/thumb` (changed) | | optional `h=360/720` for the framing view |

`ui/studio.js` + `ui/studio.css`:
1. **Look picker** in the project inspector: named looks, strength, the original/graded preview from make_look.
2. **Sound library** (CC0) in the library panel: category, listen, "+ at playhead" (copies with a rights record, uses
   the suggested gain). **Rights gate**: Render final on a blocked ad opens "Render final is blocked" with what is wrong
   and how to fix it (licence sidecar; pick the real recording or allow the draft voice). Other warnings go to the log.
3. **Captions panel**: chunks with time (click to seek), cps badge (red above 20), "unsure"/"check" badges, inline
   fix + Save (keeps other words' timing), Download .srt. Caption height default = `profile.caption_y`, new texts get no
   `y` (the renderer and the preview use `profile.text_y`). **Safe zone** toggle on the preview draws
   `profile.safe_rect_px` and the caption line.
4. **Clean-up**: proposals drawn dashed on the VIDEO lane (pause grey, filler yellow, retake red); click -> Accept /
   Ignore / Accept all; the project inspector has "Find pauses and retakes" / "Accept all" and the Whisper note. Accept
   splits each clip that uses the source range (merged ranges, whole words, the rest of the clip keeps its fields; the
   first piece keeps the transition), and shifts texts/graphics/SFX/voice-over after the cut. Accept all = the visible
   proposals plus the gaps between the tool's `if_all_accepted.keep` ranges; `words_cut_midway` is logged. Ignore hides
   (localStorage, per cleanup.json `created`).
5. **Clip inspector**: Stabilise (with the trade-off hint), Speed ramp (from, to, over; `ramp_blur`), Real slow-mo
   frames (`interpolate`, speed < 1 and <= 3 s), J/L fields (0-1.5 s; not on ramped clips) and J/L marks on CLIP
   AUDIO, ramp/stab marks on EFFECTS; timeline lengths follow the ramp maths of render_edl. **Frame on preview**: the
   source frame with the crop window (drag = `focus_x/focus_y`, drops `focus_path`), a `focus_path` drawn as a line;
   **Find subject**. Texts and graphics: **Behind the person** (greyed above 5 s) and Role = Call to action.
6. **Audio**: Voice clean-up (off/light/strong), Ducking (auto/timeline/sidechain/off; replaces the old switch),
   Duck depth, and "Last final: voice X dB above the music" from the finish report. **VOICE-OVER lane**: hatched DRAFT
   VOICE block (draggable start), inspector with track/start/gain, "Allow in this ad" for an ad, Remove; picking a real
   recording (or "Use as voice-over" in the library) sets `draft: false`.
7. **+ Lower third** (dialog: name, role, seconds -> rendered locally -> GRAPHICS at the playhead) and **+ Note**
   (POST /api/jobs/:id/notes at the playhead; notes show as diamonds on the ruler).
8. **Export…** dialog: pre-publish checklist (BLOCKED first, consent shown as "reminder"), platform version rows
   (`plan.versions`) + Export versions, cover picker (scrub the final, Use this frame / Pick for me), A/B variant
   (hook text, CTA, first clip, cover; optional render), Export for editor (folder, files, read-back, "Does not
   transfer" verbatim, missing media).
9. **Phone (390x844)**: one column that scrolls down: top bar in two rows, preview, transport, timeline (scrolls
   sideways in its own box, lane labels stay), then Inspector and Library as fold-open panels (selecting a block opens
   the inspector). No page-level sideways scrolling (`scrollWidth` 390).

Fixes found on the way: `.studio [hidden]` now hides panels that set `display` (the framing layer covered the preview,
and the old `.s-empty` was never hidden); the timeline grid is as wide as its lanes, so the sticky lane labels no longer
scroll away on long timelines; lane labels sit above blocks; default timeline height 368 px for the 8th lane; dialogs
close only on Close.

## Tests
- `orchestrator/studio.test.mjs` (new, 11, ~10 s): fixture job from FFmpeg test sources in
  `workspace/jobs/zz-test-ui-studio-<pid>` (deleted after); the test server listens on `SF_TEST_PORT` or a free port.
  Covers profile, looks + reference LUT restore, SFX copy + rights, voice-over in the library, the 409 rights gate (music
  + draft voice; allow-draft-voice; non-ad = warnings only), captions list/edit/validation, clean-up 404/200, subject
  validation, export checklist (ad blocked, consent a reminder), variant (master untouched), hand-off (skipped without
  OTIO), busy 409 on every tool endpoint. Run once with `SF_TEST_PORT=4792`.
- Manual run in the browser (server on 4792, fixture `zz-test-ui-studio-ui`: a 1280x720 test pattern with macOS `say`
  speech, a portrait b-roll, a photo, a tone as music, a tone as the draft voice; ad job): real `cleanup/run` (Whisper:
  1 filler found; a silence and a retake were added by hand to show all three kinds), real captions transcript, a real
  finish render saved as `work/finish_report.json` (voice 26.8 dB over music), Accept one / Accept all / Undo, Find
  subject (Vision found the main subject), speed ramp (clip 2.50 s -> 1.01 s, = ln 3 x 0.4 + 1.7 / 3), safe zone,
  blocked render dialog, export checklist, 2 versions rendered, cover at 6.5 s (plan.cover written), variant hook-b,
  hand-off, lower third rendered in ~10 s, note, SFX from the library, look warm-film. Fixture deleted.
- `scripts/check.sh`: passes (node tests incl. studio, 221 python tests, compile, doctor).

Screenshots (1440x900 and 390x844): `/private/tmp/claude-501/s/336442741185/scratchpad/ui-studio/` (not committed).

## Follow-ups (files this lane does not own)
1. `orchestrator/pipeline.mjs` (ui-app/lead): save the finish result so the studio can show voice-to-music and the
   safe-zone warnings: in `studioRender`, `const r = await runTool(...)`; when `st === "finish"` write
   `fs.writeFileSync(path.join(dir, "work", "finish_report.json"), JSON.stringify(r.finish ?? r, null, 2))`; same in
   `finishStage` after `render("finish")`. Until then the readout says "measured by Render final".
2. `orchestrator/pipeline.mjs` `studioRender` for `all`/`finish`: call `ensureLut` first (a look whose `.cube` was
   deleted is rebuilt by the pipeline's finish stage but not by the studio's Render final).
3. `tools/validate_plan.py` (lead): add `versions`, `cover`, `logo`, `brand` to `KNOWN_KEYS` (render-adv FU2) and
   `focus_from` / `role` / `behind_subject` if they warn.
4. Overlay preview: WebM graphics show as a dashed box with the file name on the rough-cut preview (no live playback
   of the overlay); fine for placing, a `<video>` layer would be nicer.
5. Draft voice generation from the studio (`draft_vo.py`, `.venv-tts`) is not wired (out of scope: needs the TTS venv
   and a user's OK to download the model).

## Claude usage
$0 (no job sessions).
