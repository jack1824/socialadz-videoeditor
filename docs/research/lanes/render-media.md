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
