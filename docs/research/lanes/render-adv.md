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
