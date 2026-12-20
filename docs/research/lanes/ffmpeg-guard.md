# Lane ffmpeg-guard: a timeout and an output cap on every FFmpeg call

Branch `lane/ffmpeg-guard`, from `origin/feature/research-upgrades` @ 76a239f. Claude job-session budget $0: no
sessions started. Fixtures are made at test time in temp folders (`zz-test-ffguard-*`, deleted afterwards).

Why: on 2026-12-16 a test's FFmpeg graph (amix -> apad -> atrim) never ended and wrote a 17.5 GB WAV until the disk was
full. `scripts/check.sh` already aborts below 10 GB free (unchanged here). This lane makes a runaway graph stop by
itself.

## What changed

- `tools/common.py`: one guarded entry point.
  - `run_ff(cmd, *, max_seconds=None, max_bytes=None, timeout=None, **subprocess_kwargs)` (a `subprocess.run`) and
    `popen_ff(...)` (a `subprocess.Popen` with a kill timer; `check_ff_popen(proc)` after it ends). `run()` sends every
    argv whose argv[0] basename is `ffmpeg`/`ffprobe` through `run_ff`, so the many `run([...])` callers are covered
    with no change to them.
  - Timeout: `SF_FFMPEG_TIMEOUT` (default 1800 s, or 20 x the known output length when that is longer), ffprobe
    `SF_FFPROBE_TIMEOUT` (default 120 s). On expiry the process is killed and `FFmpegTimeout` (a
    `subprocess.TimeoutExpired`) is raised; `run()` turns it into `die()` JSON, and an uncaught one in a tool prints the
    same one-line JSON instead of a traceback (an excepthook installed by `common`).
  - Output caps (ffmpeg only), inserted right before every output filename by `ff_guard_args()`:
    `-t <max_seconds>` when that output sets no duration of its own (`-t`, `-to`, `-frames[:spec]`, `-vframes`,
    `-aframes`, `-dframes`; `-shortest` alone does not count; a `-t` before `-i` is an input option and does not count
    either), and `-fs <max_bytes>` when it sets no `-fs`, except `-f null` / `/dev/null` (nothing written). Defaults
    `SF_FFMPEG_MAX_SECONDS` (3600) and `SF_FFMPEG_MAX_BYTES` (8 GiB). Multiple outputs are capped one by one; pipes
    (`-`) are capped too (bounds memory in `capture_output`); image outputs get `-fs` (and `-t` when they have no
    frame limit). The parser knows ffmpeg's value-less options (`-y`, `-an`, `-vn`, `-shortest`, `-copyts`, `-nostats`,
    `-noX` forms, ...); everything else starting with `-` takes one value.
  - `media_seconds_cap(path)`: duration + 60 s of a source, for passes that decode a whole source of unknown length
    (so a source longer than an hour is not cut at the default cap).
- Callers that know the length pass it (length + 5 s): `render_edl` segments (`D`), assemble (`L`, which now also gets
  `-t L+5`), J/L audio, stem levels, the loudness probe, ducked music, finish; `qc` ink scan (`L`); `subject_mask`
  decoder (range) and mask encoder (duration); `evals/run.py` fixtures (`seconds`). Whole-source decodes use
  `media_seconds_cap`: `make_captions` VAD, `peaks`, `preflight` volumedetect, `render_edl.decode_audio`,
  `analyze_reference` scene detection (its known duration).
- Call sites: 70 direct `subprocess.run/Popen` ffmpeg/ffprobe calls changed to `run_ff`/`popen_ff` (24 in tools/, 43 in
  tests/, 3 in evals/; the lint below found exactly these on the old tree), plus 15 `common.run([...ffmpeg/ffprobe...])`
  calls in tools/ that are now guarded inside `run()` (5 of them, in render_edl, also pass `max_seconds`).
- `tools/render_edl.py`: the speed-ramp audio `concat -> apad -> atrim` now uses `apad=whole_dur=D` like the J/L mix
  (the only remaining `apad` after a multi-input filter; every other `apad` sits on a single input before a mix).
- `tests/test_ffmpeg_guard.py` (new, 23 tests): argv rewriting (plain, kept durations, input `-t`, `-shortest`,
  `-f null`, `/dev/null`, pipes, images and image sequences, multiple outputs, existing `-fs`, negative values,
  flags, env and caller limits, ffprobe/other argv untouched, no outputs), timeouts (env/caller/known-length maths;
  an endless `-re` lavfi source killed by `run_ff`, `run()` -> die JSON, `popen_ff` timer, a tool subprocess printing
  JSON not a traceback), runaways (`amix duration=longest -> apad` with an endless input stops at
  `SF_FFMPEG_MAX_SECONDS=2`: about 192 KB; an `apad` graph with `max_seconds=100000` stops at `-fs 2 MB`), a normal
  output byte-identical with and without the guard, and a LINT (AST scan of tools/, tests/, evals/ for
  `subprocess.*`/`os.system`/`Popen` calls whose argv starts with ffmpeg/ffprobe: string literal, bin path,
  `FFMPEG`-style constant, or a local list built from one, including `cmd += ...` and `base + [...]`). It fails on a
  planted file (6 bad calls found, 5 good ones passed) and passes on the repo; on the pre-lane tree it lists the 70
  call sites above. A deliberate unguarded call needs `# noqa: FFGUARD` on its line (only the reference render in the
  test itself).
- `.claude/skills/render-edit/SKILL.md`: the limits, the env vars and what the timeout error means.

## Acceptance

- Outputs unchanged: a 4-clip comparison job (video clip with an L-cut, a speed-ramped clip with a fade, a 1.5x clip,
  a still with a wipe; music with sidechain ducking, an SFX, a text) rendered `--stage all` with the old tree and the new
  one: `seg_000..003.mp4`, `assembled.mp4`, `jl_audio.wav` and `output/final.mp4` are byte-identical (md5 of final
  `afbdb4851a56077f96ef32285fa10b8c` both times). So the inserted `-t`/`-fs` and `apad=whole_dur` change no bytes.
- Python tests: 244 run, OK (4 skipped, same skips as before; 221 + 23 new). Before: 221 OK. Wall time 58 s -> 70 s
  (the new timeout tests wait about 1 s each; load from two other lanes).
- `-fs` overshoot measured on FFmpeg 9.1: it stops 150-230 KB past the cap (queued packets), so the tests allow 600 KB.
- `scripts/check.sh`: passes.

## Behaviour changes and limits

- An ffmpeg output without a duration of its own is now cut at 3600 s (env) unless the caller knows a length; no tool
  in the repo makes a longer output today. Whole-source analysis passes use the source's own duration instead.
- A very slow machine rendering a long edit could hit the 1800 s timeout only when the length is unknown; known-length
  renders get 20 x their length. Raise `SF_FFMPEG_TIMEOUT` if needed (an explicit env value wins over the scaling).
- The lint resolves argv built in the same function or module; an argv passed in as a parameter from elsewhere is not
  traced (all current helpers build it locally or call `run_ff`).
- `tools/fetch_reference.py` runs yt-dlp, which may call FFmpeg itself to merge streams; that inner call is not
  guarded (yt-dlp has its own limits; the download size is bounded by the format filter).
- Not covered (not owned by this lane): orchestrator/*.mjs and ui/ FFmpeg calls (Node). Follow-up: the same guard for
  the orchestrator's own ffmpeg/ffprobe spawns (doctor, thumbnails, previews), and `scripts/check.sh` could export
  `SF_FFMPEG_MAX_BYTES=2147483648` for test runs.
