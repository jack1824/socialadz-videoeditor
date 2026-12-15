# Lane render-media (wave 2): T25, T15, T16, T17 (tool)

Branch `lane/render-media`, from `origin/feature/research-upgrades` @ 083a486. Claude job-session budget $0: no
sessions started. Fixtures are generated at test time in temp folders or under `workspace/zz-test-render-media-*`
(git-ignored, deleted at the end); macOS `say` audio is used only for local acceptance runs and never committed.
Two other lanes shared the Mac (high load), so the fixtures and renders are kept short.

## T25: Opt-in stabilisation per clip

What changed
- `tools/render_edl.py`: the per-clip picture chain moved into `segment_filters()` (same filters, same order).
  `clips[].stabilise` (alias `stabilize`): `true` or `{"shift": 4-64, "crop": 0-0.2}` puts
  `deshake=rx=32:ry=32:edge=mirror` and a centred 3% crop-in at the start of the chain (video clips only; sources
  with a long side over 1920 px are scaled down first so deshake stays fast). `assemble` reports `stabilised_clips`.
  vid.stab is not in the bundled FFmpeg and was not attempted.
- `.claude/skills/plan-edit/SKILL.md`: the field, when to use it, and the trade-offs (translation only, no rotation or
  rolling shutter, ~3% crop and a little sharpness, mirrored edges on big jolts, slower render, Gyroflow as a manual
  option, not bundled).
- `tests/test_stabilise.py` (new): the no-flag chain equals the pre-T25 chain string for string; flag order, clamping,
  US spelling, big-source pre-scale, stills ignored; a real shaky render measured with phase correlation.

Acceptance
- Shaky test clip (mandelbrot still, hand-held-like jitter of two sines per axis, 3 s, 480x854 -> 270x480): mean
  frame-to-frame translation (OpenCV phase correlation) **10.30 px -> 2.04 px (80% less)**; target >= 40%.
- Clips without the flag render exactly as before: a 2-clip plan (zoom, reframe, flash, dissolve) assembled with the
  pre-T25 `render_edl.py` (git HEAD) and with the new one gives the same `framemd5` of `assembled.mp4` (video and audio):
  `830b39cffb7a78fae1d282fe35ff9cac` both times. The unit test pins the chain.

Follow-ups
1. `ui/studio.js` (ui lane): a "Stabilise" checkbox in the clip inspector that writes `clips[i].stabilise: true`
   (and removes the key when unticked), with the hint "translation only; crops 3%".
2. `.claude/agents/edit-planner.md` (director/orch lanes): "Set `stabilise: true` only on clips that look shaky on the
   contact sheet; never on stills, screen recordings or tripod shots."

## T15: Voice chain and speech-aware ducking

What changed
- `tools/render_edl.py` (finish):
  - `audio.voice_chain`: `off` (default) | `light` | `strong`, FFmpeg filters only: `highpass` (80/90 Hz) ->
    `afftdn` (nr 18 / 30) that learns the noise from the longest pause between speech regions (the pause is copied in
    front of the voice, sampled with `sample_noise`, then trimmed off, so the whole clip gets the learned profile;
    without a pause it falls back to `tn=1` tracking) -> `deesser` (0.4 / 0.6) -> `acompressor` (3:1 / 4:1, threshold
    2 dB / 0 dB above the measured speech RMS). Skipped (and reported) when speech detection finds no speech.
  - `audio.ducking`: `auto` (default) | `timeline` | `sidechain` | `off` (`duck_music_under_speech: false` = off).
    Timeline ducking renders the music bed once with a gain envelope in numpy (down `duck_db`, default 10 dB; 150 ms
    attack before the first word, gaps under 0.4 s held, 600 ms release; ramps linear in dB) and feeds it as raw float
    audio, so there is no sidechain pumping. Speech regions come from `work/transcript.json` when it belongs to the
    current cut (`timeline_sig`), else Silero VAD (bundled with faster-whisper) on `work/assembled.mp4`. `auto` falls
    back to the old sidechain only when neither is available, and does not duck at all when there is no speech.
  - Finish result `audio`: voice chain (noise sample window, speech level, compressor threshold), ducking mode,
    speech source and segments, `voice_to_music_db` (voice minus music during speech) and `music_drop_in_speech_db`
    (measured from the two stems in one audio-only pass). Loudness normalisation stays last, on the whole mix.
  - Fix: `clip_audio_gain_db` is now applied when there is no music too (it was ignored, so clip sound vs SFX balance
    was off; the gym plan's -10 dB was dropped).
- Skills: `plan-edit` (fields, when to use each mode), `render-edit` (result fields, fixes).
- `tests/test_voice.py` (new, 8): envelope shape (attack/hold/release), segment merge, noise window, graph text, and a
  synthetic render (voice-like bursts over pink noise + music + transcript): timeline ducking from the transcript,
  >= 7.5 dB measured drop, noise floor drop >= 6 dB, -14 +/- 1 LUFS and <= -1 dBTP, sidechain mode, no-speech case.

Acceptance (local fixture, not committed: `workspace/zz-test-render-media-voice`, macOS `say` speech with 0.9/1.6/1.3 s
pauses + pink noise at about -48 dBFS, a synthetic music bed at -8 dB; speech regions from Silero VAD)

| | raw | light | strong |
|---|---|---|---|
| noise floor below speech (pauses vs speech RMS) | 33.8 dB | 41.1 dB (**+7.2 dB**) | 40.7 dB (**+6.9 dB**) |
| speech loudness range (EBU LRA) | 4.5 LU | 4.4 LU | 4.5 LU |
| final loudness / true peak | | -14.0 LUFS / -1.5 dBTP | -14.0 LUFS / -1.5 dBTP |
| voice-to-music during speech | | 21.2 dB | 19.7 dB |

- Ducking (timeline, from VAD): the gain applied to the music in 100 ms windows is 0.0 dB until 0.15 s before the
  first word, -4.2 dB in the window just before it, and exactly -10.00 dB in every window inside the three speech
  regions (no pumping between words), released over about 0.6 s. Measured bed drop during speech from the stems:
  8.7 dB (ramps included).
- First denoiser settings (tracking only, compressor at a fixed -21 dBFS) made the floor 4.4 dB *worse* relative to
  speech; learning the profile from a pause and pinning the compressor to the speech level fixed that. Learning the
  profile mid-clip only cleaned the audio after the sample (sampling at 3.0 s: +4.9 dB, at 0.2 s: +7.6 dB); the
  pre-roll copy gives +9.0 dB from any pause (denoiser alone).
- `scripts/check.sh`: passes.

Deviations
- DeepFilterNet (optional binary step) not added: the coordinator said FFmpeg filters only.
- "Apply only when preflight found speech": done with the renderer's own speech detection (VAD/transcript) instead of
  T09's preflight, which another lane is writing; a no-speech clip skips the chain.
- The voice-to-music ratio is RMS during speech (dB), not LUFS: the speech regions are short and gated LUFS on them is
  unstable.

Follow-ups
1. `ui/studio.js` (ui lane), Audio inspector: a "Voice clean-up" select (Off / Light / Strong -> `audio.voice_chain`),
   a "Ducking" select (Auto / Speech timeline / Sidechain / Off -> `audio.ducking`) and a "Duck depth" number
   (`audio.duck_db`, 4-20 dB); after a render show `finish.audio.voice_to_music_db`.
2. `.claude/skills/sound-design/SKILL.md` (assets lane owner): replace the fixed-ducking advice with "set
   `audio.ducking: auto` (timeline ducking keyed by speech, `duck_db` 8-12) and `audio.voice_chain: light` for talking
   heads; read `voice_to_music_db` in the finish result (10-20 dB under talk)".
3. `tools/preflight.py` / T09 (orch-flow): when preflight finds speech in the footage, suggest `voice_chain: light`
   in the plan; `.claude/agents/edit-planner.md`: same rule.

## T16: Editable captions: fix words, re-align, check reading speed, export .srt

What changed
- `tools/make_captions.py` (rebuilt around a transcript):
  - `work/transcript.json` (format in the social-captions skill): words with `s`, `e`, `conf` (Whisper probability),
    `timeline_sig`, model, language, `edited`, `edits[]`. Made once from `--media` (faster-whisper; word starts/ends
    that Whisper stretched into pauses are snapped to Silero VAD speech, `snapped_to_vad`), then reused.
  - `--edit '{"from","to","text"}'` (or a list): unchanged words keep their times, changed/inserted words are spread
    over the span they replace; more than a third changed -> the span is re-timed proportionally; empty text deletes.
  - `--list`: chunks as on screen (word range, times, text, lines, cps, lag, flags) for the studio.
  - Layout: one line, else two balanced lines; a chunk that would need a smaller font is split; at most 20 cps and at
    least 0.4 s (0.25 s in word mode); fast speech merges chunks (<= 2 lines, <= 42 chars) and may run up to 1.5 s
    behind the voice; still-too-fast chunks are flagged; numbers/symbols and low-confidence words are flagged.
    Karaoke highlights follow the words shifted by the chunk's lag.
  - `--srt`: the same chunks, times, line breaks and case as the burned captions.
- `tools/render_edl.py`: captions stage reuses `work/transcript.json` unless it is missing or for another cut (an
  edited transcript is kept with a `note`), `--retranscribe` forces a new one; returns `transcribed` and the `check`.
  `finish` copies `work/captions.srt` (or a plan-supplied `.srt`) to `output/captions.srt` (`captions_srt`).
- Skills: `social-captions` (transcript format, edit/list commands, reading rules), `render-edit`.
- `tests/test_captions.py` (new, 10): layout rules incl. the 14-words-in-2-s case, auto-split, flags; edit re-timing
  (one word, big change, insert, delete, bad range); a real render: fix one word, Render final again, no
  transcription, the burned frame and the .srt change; .srt text equals the burned chunks; an edited transcript
  survives a new cut with a note.

Acceptance
- Changing one word without re-transcribing: test `test_fix_one_word_then_render_final` (edit via the command the
  studio will call, then `--stage all`: `transcribed: false`, `DEAR` in the .ass, the burned frame at 1.3 s changes,
  the .srt follows). With real Whisper on the local `say` fixture: first Render final 6.7 s (transcribed, 26 words,
  3 words snapped to VAD), second 2.1 s (`transcribed: false`), after editing chunk 1 ("back to the" -> "back to
  EDITED") 2.3 s, `EDITED` burned and in `output/captions.srt`; QC v2: caption check passes (cps_max 20.0,
  p90 19.5, 2 lines max), safe zone passes.
- A 14-word sentence spoken in 2 s (`test_fast_sentence_is_split_under_20_cps`): 3 chunks ("So today I want to
  show" / "you exactly how" / "we built this whole thing."), 20.0 cps each, max lag 0.61 s, every word once, in order.
- captions.srt loads in a player: FFmpeg/ffprobe reads it as `subrip`; its text equals the burned chunks
  (`test_burned_text_matches_srt`). Not opened in a GUI player here.
- `scripts/check.sh`: passes.

Deviations
- stable-ts not added: version 2.19.1 is MIT but ships only as an sdist and requires torch, torchaudio and
  openai-whisper (heavy, and not a wheel); edits use the proportional fallback the spec allows.
- "Auto-split chunks that fail": splitting cannot lower characters per second (a split chunk keeps the same rate),
  so the 2-line rule splits, and the reading-speed rule merges and lets captions lag up to 1.5 s.
- Added VAD snapping of Whisper word times (Whisper stretched "today" over a 1.6 s pause in the fixture).

Follow-ups (exact)
1. `orchestrator/studio.mjs` (ui lane): `GET /api/jobs/:id/captions` -> run
   `tools/make_captions.py --transcript <job>/work/transcript.json --list --width W --height H --style <plan.captions.style JSON> --platform <profile>`
   and return its JSON (404 with "Render once to make the transcript" when the file is missing);
   `POST /api/jobs/:id/captions/edit` body `{from, to, text}` (validate integers, text <= 500 chars) -> run
   `make_captions.py --transcript ... --edit '<json>'`, return its JSON. Both through `runTool`, no Claude.
2. `ui/studio.js` (ui lane): a Captions panel next to the caption style fields (around lines 533-535): list the chunks
   (time, text, a cps badge red above 20, icons for `review_numbers_symbols` / `low_confidence`); click a chunk to
   seek; edit the text inline, Save -> POST edit -> refresh the list; a "Download .srt" link to `output/captions.srt`
   after Render final. Note under the panel: "Fixes keep the timing of words you did not change."
3. `.claude/agents/video-editor.md` (orch lanes): "To fix a caption word, use `make_captions.py --edit` on
   `work/transcript.json` (social-captions skill); never re-transcribe."

## T17 (tool only): Talking-head cleanup proposals: silences, fillers, retakes

What changed
- `tools/cleanup_speech.py` (new): `--job JOB [--transcribe] [--lang] [--min-silence 0.6] [--pad 0.12] [--no-vad]`
  or `--media F --transcript W --out O`. Per input video it reads the word transcript (index_footage's
  `analysis/footage/clipNN_transcript.json` matched through `footage_index.json`, else its own
  `analysis/cleanup/<name>.transcript.json`; `--transcribe` makes one with faster-whisper, word times snapped to VAD)
  and writes `analysis/cleanup.json` with proposals in source time, each with an id for Accept / Ignore:
  - `silences`: pauses >= 0.6 s between Silero VAD speech regions (or word gaps with `--no-vad`), 120 ms kept on
    each side of speech, split around any word inside;
  - `fillers`: per-language lists (en, hi; sure fillers `high`, "like / you know / I mean..." `low`), the cut takes
    the filler plus its pauses but keeps up to 120 ms next to the neighbouring words and never enters them;
  - `retakes`: a sentence whose content words come again within 30 s (token similarity >= 0.8, fillers ignored, not
    relying on Whisper's punctuation); the last take is kept; `repeat` or `false start`;
  - `if_all_accepted`: the kept ranges as plan clips `{src, in, out}`, seconds saved, and `check.words_cut_midway`.
  - `note`: proposals only; Whisper often leaves filler words out of the transcript.
  Nothing is cut or rewritten; it only writes the JSON.
- `tests/test_cleanup.py` (new, 6): the four proposals on a scripted transcript, padding, no word touched, low
  confidence + Hindi list, false start, accept-all keeps whole words only, job mode with footage_index mapping.

Acceptance
- Test clip with two 2 s pauses, an "um" and one repeated sentence (local fixture `zz-test-render-media-cleanup`:
  macOS `say` "So here is the plan for today. <2 s> Um, we start with the intro. So here is the plan for today.
  <2 s> Then we cut to the product.", 11.84 s; `--transcribe`, Whisper small + VAD): cleanup.json lists
  **2 silences** (2.12 s each), **1 filler** ("Um,", high) and **1 retake** ("So here is the plan for today.",
  repeat, similarity 1.0, later take kept): all four. Whisper kept the "Um" here; it often does not (stated in the note).
  Whisper also punctuated the second take as part of the previous sentence ("intro, so here is..."), which the first
  version (sentence-to-sentence matching) missed; matching on word windows fixed it. The committed test covers the
  same case on a scripted transcript.
- Accepting all proposals: 11.84 s -> 5.47 s; kept ranges [4.50-8.21], [10.09-11.84]; `words_cut_midway: []`
  (every boundary lies in a pause; tested against word timestamps in `test_accepting_all_shortens_and_cuts_no_word_midway`).
- `scripts/check.sh`: passes.

Deviations
- Silences come from Silero VAD through faster-whisper's bundled `get_speech_timestamps` (the spec's "VAD from
  faster-whisper's built-in Silero VAD"), not from a separate VAD install.
- Filler lists exist for English and Hindi/Hinglish only; other languages fall back to English. "so" is not listed
  (too often a real word).

Follow-ups (exact; files not owned)
1. `tools/index_footage.py` (orch-flow): after `--transcribe`, when a clip has more than ~20 words, run
   `cleanup_speech.py --job <job>` once and add `"cleanup": "analysis/cleanup.json"` to footage_index.json.
2. `tools/starter_plan.py` (evals-brand): optional `--use-cleanup`: when `analysis/cleanup.json` exists, use
   `clips[].if_all_accepted.clips` for that source instead of the whole clip (only when the user ticked "Remove
   pauses and retakes" in New edit; default off).
3. `orchestrator/studio.mjs` (ui lane): `GET /api/jobs/:id/cleanup` returns `analysis/cleanup.json` (404 if missing);
   `POST /api/jobs/:id/cleanup/run` runs `cleanup_speech.py --job <job> --transcribe` through `runTool`, no Claude.
4. `ui/studio.js` (ui lane): draw each proposal as a dashed region on the source/clip it belongs to (silence grey,
   filler yellow, retake red) with Accept / Ignore; Accept splits the plan clip whose `[in, out]` covers the region
   into the parts outside it (never auto-applied); "Accept all" uses `if_all_accepted.clips`. Show the note: "Whisper
   often leaves out filler words, so some 'um's are not listed; the pauses around them usually are."
5. `.claude/agents/edit-planner.md` (orch/director lanes): "For talking heads, read `analysis/cleanup.json` if present:
   plan around the kept takes (`retakes[].kept_take`) and drop listed silences and high-confidence fillers; mention
   in plan_summary.md which proposals you used. Never invent cuts inside words."

## Claude usage

T25, T15, T16, T17 (tool): $0 job-session usage (no orchestrator or Agent SDK sessions; all checks deterministic).
