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
