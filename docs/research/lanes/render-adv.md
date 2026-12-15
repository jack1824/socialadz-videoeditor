# Lane render-adv (wave 3): T19, T20, T27, T21, T22 (+ render-media follow-ups in files now owned)

Branch `lane/render-adv`, from `origin/feature/research-upgrades` @ 36d766c (includes 3238e14). Claude job-session
budget $0: no sessions started. Fixtures are throwaway under `workspace/zz-test-render-adv-*` (git-ignored, deleted at
the end); gym clips were copied from `evals/cases/gym-01/input`, never linked. Two other lanes shared the Mac.

## T19: Detect HDR and log footage and convert to SDR before grading

What changed
- `tools/common.py`: `color_tags()` (cached ffprobe of transfer/primaries/matrix/range), `hdr_class()` (hlg | pq),
  `tonemap_filters()`: `setparams` (decoded frames without colour properties made zscale fail: "no path between
  colorspaces") -> `zscale` to linear with reference white `npl=203` -> `format=gbrpf32le` -> `zscale=p=bt709` ->
  `tonemap=mobius:desat=0` -> `zscale=t=bt709:m=bt709:r=tv` -> `yuv420p`. `extract_frames()` tone-maps HDR sources, so
  index_footage contact sheets and make_lut's frames see the converted picture.
- `tools/render_edl.py`: `color_pre()` per video clip: `clips[].input_lut` (a camera LUT, applied first) wins; HLG/PQ
  get the tone-map chain at the head of the clip chain; log (preflight's `transfer_class`) is not converted and is
  reported. Converted segments are tagged BT.709; SDR segments keep the old filters and encode args. The final export
  is always tagged BT.709 (primaries, transfer, matrix). `assemble` returns `hdr_clips`, `input_lut_clips`,
  `log_clips` + a warning asking for the maker's LUT (Apple Log: Apple's LUT).
- `tools/preflight.py`: HDR warning text now says the clips are converted (highlights rolled off; export SDR for exact
  colours); log text says it is not converted and how to add the LUT (`clips[].input_lut`).
- Skills: `plan-edit` (automatic HDR conversion, `input_lut` for log), `render-edit` (assemble result).
- `tests/test_hdr.py` (new, 6): synthetic BT.2408-style HLG and PQ (HEVC 10-bit, tagged) and a "log" clip rendered
  with an SDR one: detection, HDR segments within 15% of the SDR segment's luma mean/std, SDR chain untouched,
  output tagged BT.709, tone-mapped contact frames, `input_lut` wins.

Tuning (evidence, as the spec asked): on a BT.2408 fixture (SDR white at 203 cd/m2, how phones place SDR-level picture
in HLG/PQ) the common recipe (Hable, npl 100) came out 34% darker; Hable at npl 203 -34% / -35%; Reinhard +2% / -9%;
**Mobius at npl 203: -1% / -5%** (chosen: keeps in-range contrast, rolls off highlights). Clip was +0% / +0% only
because the fixture has no highlights above white; it would blow real ones out. Retune on the user's real iPhone HDR
clips (none were available here).

Acceptance (gym clip e.mp4 4.0-6.5 s -> SDR 478x850 source; HLG and PQ copies made from it; rendered 540x960)
| clip | luma mean vs SDR | luma std vs SDR |
|---|---|---|
| HLG, old renderer (graded as SDR) | -12.0% | -15.1% |
| PQ, old renderer | +22.4% | -19.8% |
| **HLG, tone-mapped** | **-0.6%** | **-4.8%** |
| **PQ, tone-mapped** | **-0.4%** | **-4.8%** |
- SDR sources produce byte-identical segments: a 2-clip SDR plan (zoom, speed 1.5, flash) assembled with the pre-T19
  renderer (36d766c) and the new one: seg_000/seg_001 md5 identical (b7c47399..., d41d4e43...).
- ffprobe on the output: `bt709,bt709,bt709` (matrix, transfer, primaries).
- Cost: a 2.4 s HLG segment renders in 0.80 s vs 0.42 s for SDR (CPU).
- `scripts/check.sh`: passes.

Deviations
- npl 203 + Mobius instead of the spec's Hable recipe (measured above). Tested on synthetic HDR made from SDR, not on
  real iPhone HDR footage (none available).
- HDR stays a `warn` in preflight (the gate stops once): `tests/test_preflight.py` (not mine) pins that severity.

Follow-ups
1. `orchestrator/prompts.mjs:32` (director): "are HDR or log: keep the look gentle and say in the summary that they are
   graded as SDR" -> "HDR clips are tone-mapped to SDR automatically; log clips are NOT converted: ask the user for the
   camera's LUT and set clips[].input_lut, else keep the look gentle".
2. Lead: consider `hdr_hlg`/`hdr_pq` severity `info` now that conversion is automatic (`tools/preflight.py` add() call
   + `tests/test_preflight.py:73`).
3. `tools/validate_plan.py` (orch-flow owner): accept `clips[].input_lut` (file must exist, `.cube`).

## render-media follow-ups applied (files now owned by this lane)

- `tools/index_footage.py`: after `--transcribe`, when any clip has 20+ words, runs `cleanup_speech.py --job` once and
  records `"cleanup": "analysis/cleanup.json"` in footage_index.json (and in its result). Local check with a `say`
  clip (pause, "um", repeated sentence): index_footage -> cleanup.json with 1 silence, 1 filler, 1 retake.
- `tools/cleanup_speech.py`: transcript words are snapped to Silero VAD speech before proposing (index_footage's
  transcripts are not snapped; Whisper had stretched "Um" across the pause, which hid the silence).
- `tools/starter_plan.py`: opt-in `--use-cleanup` uses `clips[].if_all_accepted.clips` from analysis/cleanup.json for
  the sources it covers (a note per clip); default unchanged.
- `tools/preflight.py`: `flags.voice_chain` = "light" when any clip has speech (`flags.speech_clips` lists them).
- `tests/test_cleanup_integration.py` (new, 2): starter_plan with and without `--use-cleanup`; preflight flag on/off.
- Follow-ups: `orchestrator/pipeline.mjs`/`prompts.mjs` (director): pass `flags.voice_chain` to the plan prompt ("set
  audio.voice_chain: light"); New edit option "Remove pauses and retakes" -> `starter_plan.py --use-cleanup` (ui).

## Brand kit in renders (evals-brand follow-ups #5 and #6; merged f4b3e6d into this branch)

What changed
- `tools/make_captions.py`: the brand's caption style (`brand.caption_defaults`) is merged UNDER the plan's style (plan
  wins; a plan `font` drops the brand font file); `--no-brand`; the result reports `brand` and `font`. The Measurer
  measures with the brand font file. **Fix to the follow-up as written:** naming the style font "Montserrat" (the
  brand's `family`) made libass fall back to Helvetica even with `fontsdir` (`fontselect: (Montserrat, 700, 0) ->
  Helvetica-Bold`): libass matches the legacy family (name table ID 1), which for Montserrat-Bold.ttf is "Montserrat
  ExtraBold". `libass_family()` reads it from the file; now `fontselect: (Montserrat ExtraBold, 700, 0) ->
  Montserrat-ExtraBold`.
- `tools/render_edl.py`: `brand_of()` (cached per plan; plan `"brand": false`, `SF_BRAND=none` or no file = None);
  the `ass` filter gets `:fontsdir=<brand caption font folder>`; `audio.target_lufs` defaults to `brand.loudness_lufs`;
  `logo_overlay()`: a logo bug from `brand.logo` (PNG/WebP only; SVG is skipped) sized `max_width` (at least `min_px`),
  placed at `placement` inside the profile's safe zone with a 2% margin, for the whole video (plan `"logo": false` /
  `{...}` overrides); captions get `--no-brand` when the plan has no brand; finish reports `brand`.
- Skills: social-captions, plan-edit, render-edit. Tests: `tests/test_captions.py` pins `SF_BRAND=none` (its expected
  text is the brand-free default); `tests/test_captions_brand.py` (new, 4): no brand = byte-identical captions and
  the old style line; brand font + highlight under the plan (plan wins, plan font drops the file); a brand render:
  Montserrat style, libass `-> Montserrat-ExtraBold` through the renderer's own filter, loudness target -16 from the
  brand, a red test logo drawn top-right inside the reels safe zone; `SF_BRAND=none`: Arial, -14, no logo.

Acceptance: a new job's captions use the brand font and highlight colour: PASS (captions.ass `Style: Cap,Montserrat
ExtraBold,...,&H005AB8E8` = #E8B85A, libass loads the brand file). With no brand everything is as before: PASS.

Follow-ups
4. `tools/qc.py` (owner: lead/director): the loudness check's target default must match the renderer's:
   `target = plan.audio.target_lufs, else brand.loudness_lufs, else -14` (today it is -14 only; a brand at -16 would
   fail QC by 2 LU... at the 2.5 LU limit it passes, but the note "more than 1 LU from target" fires).

## T20: Subject-aware reframing (Apple Vision only, opt-in)

Install: `pyobjc-core`, `pyobjc-framework-Cocoa`, `-Quartz`, `-CoreML`, `-Vision` **13.1** (universal2 cp312 wheels,
1.3 MB together, nothing compiled) into the MAIN `.venv`. No MediaPipe, Ultralytics or InsightFace.

What changed
- `tools/find_subject.py` (new): samples every 3rd frame at 480 px, runs Vision face, human-rectangle and objectness-
  saliency requests per frame, uses ONE detector per clip (faces if found in >= 30% of frames, else the one that
  found something most often) so the point does not jump between a face and a body centre. Static if the subject's
  robust spread along the axis the crop can move is under 5% of the frame -> one focus point (median); else a path
  smoothed with EMA alpha 0.15 run forward and backward with reflected padding (zero lag; a forward-only EMA trailed a
  walking subject and put it at x 0.76 of the output), simplified to <= 40 keyframes. `--clip` (one clip) or
  `--job [--write-plan] [--all]` (clips whose shape differs from the output; writes `focus_x/focus_y` or
  `focus_path`, keeps `plan/edit_plan.before_subjects.json`, writes `analysis/subjects.json`).
- `tools/render_edl.py`: `reframe_crop()`: `clips[].focus_path` [{t source s, x, y subject centre}] becomes a per-frame
  crop expression (`clip(U(t)*iw-W/2, 0, iw-W)`, linear between keyframes, source time mapped through in/speed);
  without it the crop is the old `focus_x/focus_y` one (same string as before).
- Attention saliency was replaced by objectness saliency: a disc at x 0.80 came back at 0.60 from the attention map
  (centre-biased) and 0.805 from objectness.
- `plan-edit` skill: find_subject usage and `focus_path`. Tests: `tests/test_subject.py` (new, 3; Vision part skipped
  without PyObjC): expression and crop strings, focus maths, simplify; a moving and a static disc on a 16:9 canvas ->
  path / one point, written into the plan, rendered 9:16: the disc's centre stays within the middle 40% in every
  sampled frame, the static one does not drift.

Acceptance (no landscape talking head exists: fixture = gym clip b.mp4 scaled to 608x1080 and slid from x 100 to
1200 across a dark 1920x1080 canvas over 6 s; a second copy parked off-centre at x 1150; rendered 540x960)
| | subject x in the output (Vision human box, every 3rd frame) | inside the middle 40% |
|---|---|---|
| old fixed centre crop | 0.052 - 0.940 | 13 / 40 |
| find_subject path | **0.447 - 0.562** | **59 / 59** |
| static clip, one focus point | 0.451 - 0.579 | 30 / 30, no drift |
- Faces were found in only 14 of 60 sampled frames (mirror selfie, phone over the face), so the clip used the human
  rectangles; the spec's "face centre" check was made on the person box instead.
- Timing on this MacBook Air (shared with two lanes): 10 s 1080p clip, 100 sampled frames, **1.28 s** (analysis
  under 0.15x real time), so running it on every clip whose aspect differs from the output is affordable.
- `scripts/check.sh`: passes.

Follow-ups
1. `requirements.txt` (lead): `pyobjc-core==13.1; sys_platform == "darwin"`, `pyobjc-framework-Cocoa==13.1; ...`,
   `pyobjc-framework-Quartz==13.1; ...`, `pyobjc-framework-CoreML==13.1; ...`, `pyobjc-framework-Vision==13.1; ...`
   (all `; sys_platform == "darwin"`; installed in the main .venv on 2026-12-16).
2. `.claude/agents/edit-planner.md` (director): replace "aim focus_x at the subject you saw" with "run
   `tools/find_subject.py --job <job> --write-plan` after writing the clips; adjust only clips that look wrong on the
   stills (plan-edit skill)". `orchestrator/pipeline.mjs` rough-cut step (director): optionally run find_subject before
   the rough cut when preflight's `landscape` info fired.
3. `ui/studio.js` (ui lane): show the focus point (or the path as a line over the clip) on the preview and let the
   user drag it (writes `focus_x/focus_y` and removes `focus_path`).

## T27: Subject mask for text-behind-subject (Apple Vision only, opt-in)

What changed
- `tools/subject_mask.py` (new): Apple Vision `VNGeneratePersonSegmentationRequest` (macOS 12+, no model download)
  through PyObjC; one request reused for every frame; writes a full-length grey FFV1 mask video (white = person) at
  half the media size, segmenting only frames inside `--ranges` (each <= 5 s, else refused) and writing black
  elsewhere. `--media/--ranges/--out` or `--clip/--in/--out-time/--mask-out`; `--quality fast|balanced|accurate`,
  `--segment-width` (what Vision sees, default 540 px). No rembg (its default model is paid for commercial use), no
  MatAnyone, RobustVideoMatting or SAM: nothing is downloaded.
- `tools/render_edl.py`: `texts[].behind_subject` and `overlays[].behind_subject`: `behind_subject()` makes (or reuses,
  keyed by the ranges and the cut's size/mtime) `work/masks/subject.mkv`; `video_graph()` splits the graded picture,
  draws the marked overlays and texts on one branch, alphamerges the other branch with the mask (the person) and
  overlays it back on top, then the normal overlays, texts and captions. Stills seek the mask with the picture. Ranges
  over 5 s, no Vision or no assembled cut: the elements are drawn on top and finish's `behind_subject` says why;
  otherwise it reports the mask, frames and timing. `drawtext_filter()` factored out of `text_chain()`.
- Skills: plan-edit, motion-graphics. Tests: `tests/test_mask.py` (new, 4): range rules; compositing with a known
  mask in the cache (title hidden exactly where the mask is, visible elsewhere; stills work); a 6.5 s range is drawn
  on top with a note; a Vision person-mask test that runs when `SF_TEST_PERSON_CLIP` points at a clip with a person
  (run here with the gym clip b.mp4: passes).

Acceptance (gym b.mp4, one person in a mirror; yellow title "BEHIND" across the chest, 0.3-2.8 s, 540x960)
- Title pixels over the person (Vision mask > 50%) at 1.5 s: **6,818 drawn on top -> 1 with behind_subject**; title
  pixels elsewhere 13,124 -> 12,565 (visible; the small loss is the mask's soft edge and two reflected people at the
  left, whom the mask also treats as people).
- Timing on this MacBook Air (segmentation only, 30 fps 1080x1920 source): balanced 14.5 ms/frame = **0.44 s per
  second of video** (Vision fed 540 px) / 0.48 s (fed 1080 px); accurate 45.9 ms/frame = 1.38 s per second / 1.53 s.
  A whole behind-subject render of 3 s at 540x960 took 2.8 s vs 1.2 s without.
- No model with a non-commercial or paid licence was downloaded (Vision ships with macOS).
- `scripts/check.sh`: passes.

Follow-ups
1. `ui/studio.js` (ui lane): a "Behind the person" toggle on texts and graphics (sets `behind_subject`), greyed out
   for ranges over 5 s.
2. `.claude/agents/motion-designer.md` (director): "Title behind the person: set behind_subject (motion-graphics skill);
   only with one clear person, ranges under 5 s."
3. `tools/qc.py` (lead/director): the safe-zone ink scan draws behind-subject texts under the person too (it renders
   through video_graph), so text hidden by the person counts as not drawn; fine for the safe-zone check.

## T21: J/L cuts and speed ramps in the plan and renderer

What changed
- `tools/render_edl.py`:
  - `clips[].speed_ramp` [{t: source seconds into the clip, speed}]: `ramp_steps()` makes constant-speed pieces (10 per
    changing section, 1 per held section) whose speeds keep each section's exact duration (integral of ds/v);
    `clip_duration()` and `src_to_out()` use them (focus paths too). The segment is one graph: picture `split` ->
    `trim` + `setpts` per piece (`tmix=frames=3` on pieces over 1.5x with `ramp_blur`) -> `concat` -> the usual chain;
    sound `asplit` -> `atrim` + `atempo` per piece, each piece padded/trimmed to its exact picture length -> `concat`.
    Constant-speed clips keep the old chain (the `__RAMP__` marker only appears with a ramp).
  - `clips[].audio_lead` / `audio_tail`: `jl_audio()` rebuilds the cut's sound after assembling: each clip's sound
    fills its own audio window (edits moved off the picture cuts, clamped to keep order), taken from its source at the
    clip's speed, 20 ms crossfades (half the transition at xfades), remuxed into assembled.mp4 (video stream copied).
    `timeline.json` gets `audio_edits`; assemble returns `jl_cuts` and `speed_ramps`.
  - `clips[].interpolate` (speed < 1, <= 3 s): `minterpolate` (mci) after the speed change.
- Skills: plan-edit (fields and limits), timeline-edit (how the lanes show them).
- `tests/test_jl.py` (new, 5): ramp maths (monotonic pieces, exact duration, source->output mapping), interpolate
  limits, a real J-cut and L-cut, a real 1->3x ramp checked frame by frame, old chain without the fields.

Acceptance
- J-cut 0.4 s (red clip with a 440 Hz tone, then a blue clip with 1800 Hz): the 1800 Hz tone starts at 1.60 s, the
  picture still cuts at 2.00 s (red at 1.9 s), the 440 Hz tone ends at 1.60 s; total duration unchanged.
- 1x -> 3x over 1 s of source, then 3x to 3 s: source frame shown by every output frame (grey level = frame number)
  matches the ramp's analytic mapping within 1.5 frames, never goes backwards, ends at 3.0x; clip length 1.216 s
  (ln 3 / 2 + 2/3). A click at source 2.9 s sounds at 1.1675 s, the picture shows source 2.9 s at 1.183 s: 15 ms apart
  (one frame = 33 ms); video 1.200 s vs audio 1.216 s (the frame grid).
- Plans without the new fields: segments and assembled.mp4 byte-identical to the pre-T21 renderer (2eea97a).
- `scripts/check.sh`: passes.

Incident (fixed before commit): the first `jl_audio` graph ended `amix (2 inputs) -> apad -> atrim=duration`; that
combination never ends in FFmpeg 9.1 and wrote a 17.5 GB WAV into the test's temp folder until the disk was full
("No space left on device"; freed again when the test's temp folder was removed, 16 GB free after). Other lanes may
have seen write errors around 02:21-02:25. Fix: `apad=whole_dur` instead of `apad` + `atrim`, plus a hard output `-t`
on that command and on the stem-level pass. The same pattern is not used anywhere else (single-input `apad,atrim`
chains are fine and are bounded by the output `-t` too).
Also: the first ramp sound version (atempo pieces joined as they came out) drifted 0.24 s early over a 1 s ramp
(atempo loses a few ms at the end of each short piece); forcing each piece to its exact length fixed it.

Follow-ups
1. `ui/studio.js` (ui lane): clip inspector fields `audio_lead` / `audio_tail` (0-1.5 s) and the CLIP AUDIO lane drawing
   the sound block shifted by them; a simple ramp editor (start speed, end speed, ramp length) writing
   `speed_ramp: [{t: 0, speed: a}, {t: len, speed: b}]`; `ramp_blur` and `interpolate` checkboxes.
2. `tools/validate_plan.py` (owner: orch-flow/lead): clip length with `speed_ramp` (use `render_edl.clip_duration`), and
   warn when `audio_lead` exceeds the previous clip's length or the source has no sound before `in`.

## Voice-over in renders and the draft-voice rights rule (vo lane follow-ups #2 and #3; merged a9b3734)

What changed
- `tools/render_edl.py` finish: `plan.audio.voiceover {src, draft, start, gain_db, voice, engine}` is mixed into the
  bed (delayed to `start`, padded to the cut) before SFX and the loudness pass; a missing file fails clearly. The
  sidecar `<src without .wav>.json` line spans (shifted by `start`) are added to the speech regions used for ducking,
  so `ducking: auto` lowers the music under every voice-over line, also when the clip sound is off
  (`keep_clip_audio: false`). Finish reports `audio.voiceover` {src, draft, lines, ducks_music} and
  `speech_source` "...+voiceover".
- `tools/sfx_library.py` (now this lane's) `check_rights()`: an ad (`options.ad`) with a DRAFT voice-over is blocked
  unless `options.allow_draft_voice` is true; otherwise (or for a normal job) a warning; the result gains `voiceover`.
- Skills: plan-edit (`audio.voiceover`), render-edit. Tests: `tests/test_voiceover.py` (new, 6): mixed and audible at
  its start, music exactly -10 dB under both lines and back up before them, missing file, no voice-over = no new keys;
  rights: ad blocked, allowed ad / normal job warned, recorded voice fine.

Acceptance: with no voice-over, final.mp4 is byte-identical to the renderer before this change (0c79f74) for: no
music, music with ducking off, music with ducking auto, voice chain light (md5 compared). Finding while testing:
`ducking: sidechain` (FFmpeg `sidechaincompress`) does not give byte-identical audio from run to run even with the same
code (frame alignment of the two inputs); timeline ducking (the default when speech is known) and every other path are
reproducible. Not changed; noted for anyone comparing renders.

## T22: Export step: platform versions, cover frame, variants and a pre-publish checklist

What changed
- `tools/export_versions.py` (new, local, no Claude):
  - `--versions [all|names]`: each `plan.versions[]` {name, platform, aspect, overrides} becomes a version plan (frame
    size for the aspect, its platform profile, static subject focus recomputed from `analysis/subjects.json` for
    find_subject clips, overrides for clips/texts/overlays/captions/output) rendered with
    `render_edl.py --plan plan/versions/<name>.json --workdir work/versions/<name>` to `output/versions/<name>.mp4`
    with its own cover. The master's `work/transcript.json` is copied in, so captions re-wrap for the new width and
    profile without transcribing.
  - `--cover [T]`: `output/cover.jpg` at full output size from the final video; default `plan.cover.t`, else 0.5 s into
    the hook text, else the first caption, else 0.5 s; writes `plan.cover`.
  - `--variant NAME --change hook_text|first_clip|cta|cover --value JSON [--render]`: a copy of the plan with exactly
    one field group changed (checked by `diff_groups()`, refused otherwise) in `plan/variants/NAME.json`, listed in
    `plan/variants.json` with path, from, to.
  - `--checklist`: `output/publish_checklist.json` + `.md`: rights via `sfx_library.check_rights` (an ad with unlicensed
    music or a draft voice: **blocked**), the profile's music rule, the consent of identifiable people (Q8: a reminder,
    never a block), paid-partnership / commercial label (ads: the ad tools), AI disclosure from the profile (a draft
    generated voice: flagged), captions reviewed (flags from `make_captions --list`), QC, each version's platform
    issues and safe-zone warnings. Status `blocked` or `ready`.
- `tools/render_edl.py`: `--workdir` (all working files through `wd(job)`; nested folders created).
- Skills: plan-edit (versions, cover, variants, CTA role), render-edit (`--plan`, `--workdir`).
- `tests/test_export.py` (new, 5): variants change exactly one group each and the master stays untouched, a bad
  variant is refused; versions 1:1 and 16:9 render at 1080x1080 / 1920x1080 with captions re-wrapped (no
  transcription) and their text + caption ink measured inside each profile's zone; cover = the frame at the chosen
  time; checklist blocked for an ad with unlicensed music (consent stays a reminder) and ready-with-reminders for a
  normal job (draft voice flagged under AI disclosure).

Acceptance (3 s test clip, master 9:16 with captions, a hook text and a CTA)
| version | profile | captions | text + caption ink (px) | zone (px) | outside |
|---|---|---|---|---|---|
| 9:16 1080x1920 | reels_ad | re-wrapped, not transcribed, 8 two-line events | x 197-885, y 408-1187 | x 65-1015, y 269-1248 | 0 / 30 frames |
| 1:1 1080x1080 | reels | re-wrapped, 0 two-line events | x 203-880, y 206-750 | x 108-972, y 108-842 | 0 / 30 |
| 16:9 1920x1080 | shorts | re-wrapped, 0 two-line events | x 623-1300, y 206-750 | x 192-1728, y 108-842 | 0 / 30 |
- Each version rendered in 1.2-1.7 s here. cover.jpg = the frame at 1.7 s (mean grey difference 0 to a frame grabbed
  at 1.7 s, > 3 to one at 0.3 s); `plan.cover.t` remembered. Each variant differs from its parent in exactly one
  group; `plan/variants.json` names it.
- `scripts/check.sh`: passes.

Follow-ups
1. `orchestrator/studio.mjs` + `ui/studio.js` (ui lane): an Export dialog: version rows (name, platform, aspect) that
   write `plan.versions`, "Export versions" -> `export_versions.py --job <job> --versions all --cover --checklist`
   through `runTool`; a cover picker (scrub, "Use this frame" -> `--cover <t>`); "Make variant" (group + new value ->
   `--variant ... --render`); the checklist from `output/publish_checklist.md` with BLOCKED items first and the
   consent line shown as a reminder.
2. `tools/validate_plan.py` (owner orch-flow/lead): add `versions`, `cover`, `logo`, `brand` to `KNOWN_KEYS`.
3. `tools/qc.py` (lead): `ink_scan` leaves `proc.stdout`/`proc.stderr` open (ResourceWarning in tests): close them.

## Claude usage

render-adv: $0 job-session usage (no orchestrator or Agent SDK sessions; all checks deterministic).
