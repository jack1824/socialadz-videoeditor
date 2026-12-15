# Lane `assets` (wave 1): T18, T14, T23

Branch `lane/assets`, from `2d4c329` (T00). Port 4793 (not used: no server needed). Claude job-session budget $0.

## T18: Look presets for jobs without a reference

**What changed**
- `data/looks.json` (new): 7 named looks with our own parameters: `clean` (default), `warm-film`, `cool-steel`,
  `teal-warm`, `moody-low-key`, `bright-airy`, `black-white`. Each = lift/gamma/gain per channel, contrast (slope at a
  pivot: S-curve above 1 that keeps black/white, matte below 1), saturation, plus `plan_look` (vignette/grain/sharpen to
  put in `plan.look`), `description` and `good_for` hints for the planner. No third-party LUTs or names.
- `tools/make_look.py` (new, numpy only): `--list`; `--look NAME --out X.cube` (33-point LUT, `--strength` 0..1,
  `--size`); `--job JOB` shortcut (writes `analysis/grade.cube` + `analysis/look_preview.jpg` from a frame of `input/`);
  `--preview`/`--source` (original | graded JPEG, graded with ffmpeg `lut3d`, the same filter render_edl uses);
  `--sheet OUT --source X` (every look on one frame). Loose names resolve (`'cool steel'`, `'Teal & warm'`,
  `black_white`). Result JSON includes `plan_patch = {"grade": {"lut", "preset", "strength"}, "look": {...}}`.
- `.claude/skills/color-match/SKILL.md`: new section A "No reference: pick a named look" (table, how to choose,
  how to apply `plan_patch`), explicit "never write a LUT by hand"; the reference-match text is unchanged (section B).
- `tests/test_look.py` (new, 14 tests): data validity, name resolution, identity at neutral/strength 0, cube order,
  S-curve endpoints and slope, B&W is neutral, looks differ pairwise, cool/warm direction, cube round-trip, CLI on a
  synthetic frame through ffmpeg `lut3d` (all looks differ), `--sheet`, clean failure on an unknown look.

**Acceptance tests**
1. `make_look.py --look 'cool steel' writes a valid .cube that render_edl applies without error`: PASS.
   `make_look.py --look 'cool steel' --out workspace/zz-test-assets-gym/analysis/grade.cube`, then a 2-clip gym plan
   (`grade.lut = analysis/grade.cube`, 540x960) through `render_edl.py --stage assemble`, `--stage stills --times 0.5,1.5`
   and `--stage finish`: all ok; output frame mean B,G,R went from 25.4,26.6,30.5 (assembled) to 29.6,23.7,22.6
   (graded: blue now above red, as intended).
2. `Preview images for all looks render on a gym-01 frame and differ visibly`: PASS. Per-look previews on the middle
   frame of `e.mp4` and a sheet on `e.mp4` and on the crowd photo; checked by eye. Mean |diff| vs the original
   (0-255): clean 2.4, warm-film 5.9, cool-steel 5.2, teal-warm 4.1, moody-low-key 9.6, bright-airy 26.5,
   black-white 5.1; smallest pairwise difference 4.0 (clean vs black-white) on this very dark frame.
3. `The planner on a no-reference job picks a preset and makes no attempt to write a LUT by hand`: DEFERRED to the
   lead's eval run (needs a Claude plan session; lane budget $0). It also needs the edit-planner follow-up below.
- `python -m unittest tests.test_look`: 14/14 ok. `scripts/check.sh`: ok (node syntax, node tests, python tests,
  compile, doctor).

**Deviations**
- Looks keep `plan_look.contrast/saturation` at 1 because the LUT already holds contrast and saturation (avoids
  doubling them in `look_chain`).
- Added `--sheet` (all looks on one frame) and `--job` shortcut: they make the planner's choice one call and give the
  studio picker something to show.
- The Look picker in the studio is a follow-up (I don't own `ui/studio.js` / `orchestrator/studio.mjs`).

**Follow-ups (files I don't own)**
- `.claude/agents/edit-planner.md` line 26: replace
  `- Use the reference's look via \`grade.lut = "analysis/grade.cube"\` (the video-editor builds it) and \`look\` values from the profile.`
  with
  `- Look: with a reference, \`grade.lut = "analysis/grade.cube"\` (built with tools/make_lut.py, color-match skill) and \`look\` values from the profile. Without a reference, pick a named look: \`<python> tools/make_look.py --job <job> --look <name>\` (\`--list\` for names, \`--sheet <job>/analysis/looks_sheet.jpg --source <job>/input\` to compare), then copy its \`plan_patch\` into \`plan.grade\` and \`plan.look\`. Never write a LUT or colour maths by hand.`
  and add `color-match` to its `skills:` line (`skills: plan-edit, color-match`).
- `orchestrator/prompts.mjs:55`: after "build it first with tools/make_lut.py (color-match skill)" add
  "; with no reference, with tools/make_look.py --job <job> --look <plan.grade.preset or clean>".
- `.claude/agents/video-editor.md` step 1: "if the plan references `analysis/grade.cube` and it doesn't exist" ->
  add "and `plan.grade.preset` is set, rebuild it with `tools/make_look.py --job <job> --look <preset> --strength <grade.strength|1>`; otherwise build it with `tools/make_lut.py` ...".
- Studio Look picker (UI lane, wave 4):
  - `orchestrator/studio.mjs`: add
    ```js
    app.get("/api/looks", (_req, res) => {
      try { res.json(JSON.parse(fs.readFileSync(path.join(ROOT, "data", "looks.json"), "utf8"))); }
      catch { res.json({ looks: {} }); }
    });
    app.post("/api/jobs/:id/look", async (req, res) => {
      const j = job(req, res);
      if (!j) return;
      if (["running", "queued"].includes(j.status)) return res.status(409).json({ error: "This edit is busy - wait for the current step to finish." });
      const look = String(req.body?.look || "");
      if (!/^[a-z0-9-]{1,40}$/.test(look)) return res.status(400).json({ error: "bad look name" });
      const strength = Math.min(1, Math.max(0, Number(req.body?.strength ?? 1)));
      try {
        await runPy("make_look.py", ["--job", jobDir(j.id), "--look", look, "--strength", String(strength)]);
        res.json({ ok: true, grade: { lut: "analysis/grade.cube", preset: look, strength }, preview: "analysis/look_preview.jpg" });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    ```
  - `ui/studio.js` project inspector (line ~530, `<div class="insp-sec">Look</div>`): before the `grade.lut` field add a
    `<select id="sLook">` filled from `GET /api/looks` (`""` = "None / reference LUT", then each key with its `title`,
    selected = `S.plan.grade?.preset`) and a strength range (0..1, step 0.05, default `S.plan.grade?.strength ?? 1`).
    On change: `POST /api/jobs/<id>/look {look, strength}`; on success set `S.plan.grade = r.grade`, merge the look's
    `plan_look` into `S.plan.look`, `commit("look")`, and show `analysis/look_preview.jpg` (thumb endpoint) under the
    picker. Choosing "None" deletes `S.plan.grade.preset`/`strength` and leaves `grade.lut` editable as today.

**Claude usage:** $0 (no job sessions).

## T14: SFX library from CC0 kits, music slot rules and a rights record

**What changed**
- `library/sfx/` (new): 89 CC0 sounds, WAV PCM 16-bit 48 kHz, mono where the source is mono (or L = R),
  **18.7 MB** total, in 9 categories: whoosh 13, hit 18, riser 8, pop 13, click 14, ding 10, glitch 8, paper 2,
  ambience 3. Built from `.claude/skills/sound-effects/sfx` (Kenney + Freesound CC0; its default kit included) and
  `vendor/ghost-editor/library/sfx/cc0-*.wav` (Freesound CC0). Only format conversion (and metadata strip); the build
  is deterministic (same md5 on rebuild).
  - `index.json`: per sound `name, category, file, what, duration, channels, loudness {peak_dbfs, lufs_m_max,
    lufs_i}, licence "CC0", licence_url, author, source (page URL), title, origin (repo path), licence_checked`;
    plus `categories`, `defaults` (one per category), `total_bytes`.
  - `LICENSES.md`: CC0 statement, origins, changes, what was left out and why, table of every file with author and
    source link (the attribution from both kits' LICENSES/manifest entries is kept).
  - `licence_check.json`: licence re-verification on 2026-12-16. All 87 source pages named in both kits' manifests
    were fetched (65 of them are used here): every Freesound page shows "Creative Commons 0"
    (publicdomain/zero/1.0) and every Kenney pack page shows CC0. Nothing failed the check.
  - Left out: Mixkit (sound-effects `runtime` + ghost-editor non-cc0 files), typing loops, game-style UI blips,
    multi-sound sheets, extra riser/glitch variants, ghost-editor meme sounds (voices, air horn, bike horn, crickets,
    sad violin), wood-plane foley; ghost `cc0-riser-short` duplicates Freesound 685256 (`riser-noise`).
- `library/music/README.md` (new): own-tracks-only rule, how to add a track, the sidecar format
  (`<track>.licence.json`: required `source`, `licence`, `allowed_uses.ads` true/false, `proof`; optional title,
  artist, owner, licence_url, platforms, territory, expires, attribution, notes), what the checks block/warn, and safe
  sources with their limits (own work, commissions, CC0/CC BY on FMA, paid libraries with an ads tier, Pixabay,
  YouTube Audio Library, platform libraries), each with its source link. `library/music/_example.licence.json`,
  `library/music/.gitignore` (tracks, sidecars and proof stay local; only README + example are tracked).
- `tools/sfx_library.py` (new): `--list [--category]`; `--copy NAME|CATEGORY|CATEGORY:N,... --job JOB` (copies to
  `work/sfx/<name>.wav`, upserts `rights.json` entries, rotates to variants the job has not used, prints
  `suggested_gain_db` = sound's max momentary loudness placed `--under-db` (9) dB below the clip-audio bed, measured
  from `work/assembled.mp4` + `clip_audio_gain_db`, capped so the sound's own peak stays under -1 dBFS); `--music-list`;
  `--music TRACK --job JOB` (needs a complete sidecar; copies outside tracks into `work/music/` with the sidecar,
  records rights); `--check-rights --job JOB [--strict]` (ad job: blocked when music has no licence record, licence
  excludes ads, or expired; normal job: warnings; SFX not from the library: warning); `--build [--dry-run]` (dev only:
  rebuilds `library/sfx` + index + LICENSES from the in-repo kits; no network).
- `<job>/rights.json` format (written only by the tool): `{version, job, items[]}`, items of kind `sfx`
  (name, file, library_file, licence, licence_url, author, source, commercial_use, ads, attribution_required, added)
  or `music` (name, file, origin, sidecar, title, artist, source, licence, licence_url, owner, allowed_uses, ads,
  platforms, expires, attribution, proof, proof_found, added). Documented in the sound-design skill.
- `.claude/skills/sound-design/SKILL.md`: rewritten around the library: one `--copy` call, no synthesis/downloads in
  jobs, placement table by category, rules (one SFX per motivated event, rotate variants, 0.15 s spacing, 6-12 dB
  under speech, music-led montage 3-6 dB under the bed), loudness stays -14 LUFS via the finish stage, music only from
  the user's own tracks with sidecars, rights.json format, `--check-rights`, Bash budget.
- `tools/make_sfx.py`: docstring + result note mark it DEV/FALLBACK ONLY (not for Claude job sessions). Code
  unchanged: `tools/render_template.py` still uses it so template renders stay byte-reproducible.
- `tests/test_sfx_library.py` (new, 17 tests): categories/variants, CC0 + allowed sources + no forbidden names, files
  match the index (48 kHz, 16-bit, channels, duration, size < 25 MB), LICENSES lists every file, every source page
  checked CC0, CLI list/filter, copy + rights + rotation + no duplicates, gain maths, unknown-name hint, sidecar
  validation, ad job blocked then unblocked by a sidecar, ads=false blocks, normal job warns, outside track copied with
  sidecar + expiry warning, and a tiny render_edl `--stage all` mixing two library sounds.

**Acceptance tests**
1. `sfx_library.py --list shows at least 6 categories with 3 or more variants in the main ones, each with a licence
   field of CC0`: PASS (9 categories; whoosh 13, hit 18, riser 8, pop 13, click 14, ding 10, glitch 8; paper 2,
   ambience 3; all `"licence": "CC0"`).
2. `A sound pass on gym-01 places SFX only from the library and uses fewer than 8 Bash calls`: the Claude part is
   DEFERRED to the lead's eval run (budget $0; it also needs the sound-designer follow-up below). Scripted
   equivalent on a copy of the gym job (`workspace/zz-test-assets-sound`, original `work/timeline.json` +
   `assembled.mp4` copied from the baseline job): 3 Bash calls (`--list --category hit`, one `--copy` of 13 sounds,
   `--check-rights`) + one plan edit replacing the 16 synthetic cues with 15 library cues at the same times (the
   swell_down 0.2 s after a hit was dropped: same event). No consecutive repeats, min gap 0.25 s. `--check-rights`:
   "Rights OK.", 0 warnings. Full `render_edl --stage finish` with the cool-steel look: ok, 29.78 s, output
   integrated loudness -14.1 LUFS (render took 3:19 on this Air).
3. `Exporting an 'ad' job with unlicensed music is blocked with a clear message; adding the licence sidecar unblocks
   it`: backend PASS via `--check-rights --strict` (tests `test_ad_job_blocked_without_licence_then_unblocked_by_sidecar`,
   `test_ad_job_blocked_when_licence_excludes_ads`). Message: "This job is an ad and its music has no licence record.
   Music 'input/song.wav' has no licence record: add song.licence.json next to the track (source, licence, allowed
   uses incl. ads, proof; see library/music/README.md)." The studio/export wiring is a follow-up (files not owned).
- `scripts/check.sh`: ok (33 python tests, node, compile, doctor).

**Deviations**
- Category names follow the lead's list (`hit` instead of the kit's `impact`; `transition` sounds folded into
  whoosh/glitch; `tick` into click). Typing/ui-blip/meme sounds left out (list above).
- Loudness is measured, not normalised: `index.json` carries `lufs_m_max`/`peak_dbfs` and `--copy` turns them into a
  suggested gain, so files stay as the kits made them.
- `rights.json` lives at `<job>/rights.json` (job root, next to job.json) so T22's export checklist can read it.
- Music check lives in `sfx_library.py --check-rights` (one tool for SFX + music rights) rather than in the studio.

**Follow-ups (files I don't own)**
- `.claude/agents/sound-designer.md` step 2: replace
  "Make sure a kit exists: `<python> tools/make_sfx.py --out <job>/work/sfx` (whoosh, whoosh_short, pop, click, impact,
  riser, swell_down, ding, glitch). Prefer the user's own SFX files in `<job>/input/` when they exist."
  with
  "Pick sounds from the library: `<python> tools/sfx_library.py --list [--category X]`, then copy everything you need
  in ONE call: `<python> tools/sfx_library.py --copy <names or category:N> --job <job>` (writes work/sfx + rights.json,
  prints src and suggested_gain_db). Never synthesise or download sounds; never use tools/make_sfx.py in a job. The
  user's own SFX in `<job>/input/` are fine."
  Step 4: add "one SFX per motivated event; rotate variants; 6-12 dB under speech (suggested_gain_db)". Add step 6:
  "Run `<python> tools/sfx_library.py --check-rights --job <job>` and report its warnings. Music only from the user's
  own tracks with a licence sidecar (`--music-list`, `--music TRACK --job <job>`); never download or generate music."
- Job-session skill lists (T01, orch-core): keep the `sound-effects` add-on skill OUT of job sessions: it downloads
  Mixkit files at runtime and has a different loudness target.
- Export/render gate (studio UI lane; and orch-flow T05 for the pipeline's deterministic finish):
  - `orchestrator/studio.mjs`: add a JSON-returning runner and a rights endpoint:
    ```js
    function runPyJson(script, args) {
      return new Promise((resolve) => {
        const c = spawn(PY_ABS, [path.join(TOOLS, script), ...args], { cwd: ROOT });
        let out = "";
        c.stdout.on("data", (d) => (out += d));
        c.on("close", () => { try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, error: out.slice(-400) }); } });
        c.on("error", (e) => resolve({ ok: false, error: e.message }));
      });
    }
    app.get("/api/jobs/:id/rights", async (req, res) => {
      const j = job(req, res);
      if (!j) return;
      res.json(await runPyJson("sfx_library.py", ["--check-rights", "--job", jobDir(j.id)]));
    });
    ```
    and in `POST /api/jobs/:id/render`, for `kind` `finish`/`all`, before `studioRender(...)`:
    ```js
    const rights = await runPyJson("sfx_library.py", ["--check-rights", "--job", jobDir(j.id)]);
    if (rights.blocked) return res.status(409).json({ error: rights.message, rights });
    ```
    (make the handler `async`). Return `rights.warnings` in the success JSON so the UI can show them.
  - `ui/studio.js`: when the final render/export button is pressed, show `warnings` from the response in the status
    line (non-blocking) and show the 409 `error` text as a blocking message with a link to `library/music/README.md`.
  - Studio SFX picker: in `GET /api/jobs/:id/library`, append the library sounds from `library/sfx/index.json` as
    `{path: "library:<name>", name, kind: "audio", sfx: true, library: true, category, duration}`; when the user drops
    one on the SFX lane, call a new `POST /api/jobs/:id/sfx {names: [...]}` that runs
    `sfx_library.py --copy <names> --job <dir>` and returns `copied[]` (use `copied[i].src` as the clip's `src` and
    `suggested_gain_db` as its gain).
- `README.md` (line ~82 "Built-in assets"): replace the `tools/make_sfx.py` mention with: "`library/sfx/` (89 CC0
  sound effects; `tools/sfx_library.py --list/--copy`, licences in `library/sfx/LICENSES.md`) and `library/music/`
  (your own tracks only, each with a `<track>.licence.json` sidecar; safe sources and their limits in
  `library/music/README.md`). StyleForge never downloads music." Line 19 tools list: add `sfx_library`, `make_look`,
  `export_otio`.
- T22 (export checklist): read `<job>/rights.json` + `sfx_library.py --check-rights` for the rights section.

**Claude usage:** $0.

## T23: Hand-off export to an editor: OpenTimelineIO plus baked layers

**What changed**
- Installed into the MAIN `.venv` (wheels only, nothing compiled): `opentimelineio==0.18.1`
  (cp312 macosx_11_0_arm64, 1.2 MB) and `OpenTimelineIO-Plugins==0.18.1` (pure-Python meta package, 10 kB) with its
  pure-Python adapters: otio-cmx3600-adapter 1.0.0, otio-fcp-adapter 1.0.0, otio-aaf-adapter 2.0.0 + pyaaf2 1.7.1,
  otio-ale/burnins/maya-sequencer/svg/xges adapters (about 0.4 MB together). Checked first with
  `pip download --only-binary=:all:` that every dependency is a wheel.
- `tools/export_otio.py` (new): `--job JOB [--plan] [--out] [--absolute-paths] [--no-edl] [--no-xml]` writes
  `<job>/output/handoff/`:
  - `timeline.otio`: V1 "Edit (source clips)" with source ranges at the plan fps, constant speed as
    `LinearTimeWarp` (OTIO convention: `source_range.duration` = record duration, start = source in), xfades as
    SMPTE dissolves centred on the overlap (`in/out_offset` = overlap/2), every plan field kept in clip metadata
    (`styleforge`: in/out/speed/zoom/focus/flash/transition/gain/note), markers for texts (yellow, with timing) and
    clip notes (green); V2 "Baked clips" (disabled) from `work/seg_NNN.mp4` (zoom/reframe/speed/flash baked) when all
    segments exist; Graphics tracks for `plan.overlays` (stacked when they overlap); "Reference render" (disabled)
    from `output/final.mp4`; A1 clip audio (gaps for photos/muted clips), A2 music (from `music_start`), A3+ SFX
    (stacked when they overlap). Timing comes from `work/timeline.json` when it matches the plan (same clip count and
    sources: the render's real, frame-quantised segment lengths), else is computed from the plan like
    `render_edl.assemble` (same xfade clamp; unknown transition types count as cuts, as in the renderer).
  - `timeline.edl`: CMX 3600 through the plugin, V1 only, cuts only (cut in the middle of each dissolve), one event
    per clip, a unique 8-char reel per source file, M2 lines for constant speed. The plugin writes the source out of
    a speed event as in + record/speed; the tool rewrites it to in + record*speed (the media actually used, which is
    also what the plugin's own reader expects) - verified by reading the EDL back.
  - `timeline.xml`: FCP 7 XML through the plugin (Premiere/Resolve import); stills get an `available_range` so the
    adapter accepts them.
  - `media/`: every referenced file, hard-linked (no extra disk) or copied; links in .otio/.edl/.xml are relative
    (`media/...`), or `file://` with `--absolute-paths`.
  - `grade.cube` (plan LUT), `captions.srt` (copied, or converted from `work/captions.ass` with tags stripped and
    repeated karaoke lines merged), `README.txt` listing what does and does not transfer (zoom/reframe/flash only in
    V2; grade via grade.cube + look values; non-dissolve transitions become dissolves (listed per clip); audio levels,
    ducking and loudness; texts as markers only; graphics placement; speed ramps) plus per-job lists.
  - The JSON result includes `readback` (the .otio re-read with otio: V1 clip count, duration in frames, tracks),
    `not_transferred`, `missing_media` (the export still completes), `edl_events`, `xml_error` if any.
- `tests/test_otio_export.py` (new, 9 tests): the frozen gym-01 plan (`evals/cases/gym-01/plan/edit_plan.json`, 32
  clips) with stand-in media generated by ffmpeg: read-back clip count = 32 and duration = the plan's computed length
  within one frame; speed warps and transition count; SFX count; relative media links exist; EDL has 32 events whose
  source ranges equal the .otio's, with M2 speeds, and plan in/out within a frame for clips cut on both sides; FCP XML
  reads back with 32 clips; plus unit tests for timeline.json matching, unknown transitions, ASS->SRT, overlap lanes.

**Acceptance tests**
1. `timeline.otio opens with otio's own reader and clip count and durations match work/timeline.json`: PASS on the
   real gym footage with the baseline job's own `work/timeline.json` and `work/seg_*.mp4` (copied into
   `workspace/zz-test-assets-sound`): read back 32 V1 clips, 893 frames = 29.767 s vs timeline.json 29.751 s (inside
   one frame; frame boundaries come from cumulative times so the clips sum exactly), 6 tracks incl. the baked V2.
   Without a timeline.json (`workspace/zz-test-assets-gym`, plan only): 32 clips, 888 frames = the plan's nominal
   29.598 s. (The render's frame-quantised segments make the real cut 0.15 s longer than the plan's nominal sum,
   which is why timeline.json wins when present.)
2. `The EDL has one event per clip with correct source in and out`: PASS. 32 events; read back with the plugin's
   reader: 32 clips, same total duration as the .otio, each event's source in and record length equal to the .otio
   clip; speed events carry M2 (e.g. clip 6: source 07:00-07:23 = 13 record frames x 1.8, `M2 E 54.0`). Source in/out
   equal the plan's in/out within one frame for clips with cuts on both sides; clips next to a dissolve are cut at the
   middle of the overlap (listed in README.txt).
3. `Manual check by the user in one NLE they own`: DEFERRED to the user (open `output/handoff/timeline.otio` in
   Resolve, or `timeline.xml` in Premiere; relink to `media/` if asked).
- FCP 7 XML also re-read with otio: 6 tracks, 32 clips on V1 and V2, same duration.
- `scripts/check.sh`: ok (42 python tests, node, compile, doctor).

**Deviations**
- Captions are delivered as `.srt` (the spec allows ".srt or ProRes 4444"); no ProRes 4444 render, to keep exports
  fast on this Air. Overlays are delivered as their source files on Graphics tracks, not re-rendered.
- Baked layers = the renderer's own per-clip segments on a disabled V2 (exact zoom/reframe/speed), plus the final
  render as a disabled reference track; nothing is re-encoded.
- OpenTimelineIO-Plugins installed fine from wheels, so the EDL/XML use it (no fallback writer needed). Final Cut
  Pro X (FCPXML) is not covered by these plugins (the `otio-fcpx-xml-adapter` is separate); not installed.

**Follow-ups (files I don't own)**
- `requirements.txt` (orch-core lane), add:
  ```
  # Hand-off export (tools/export_otio.py): OpenTimelineIO + adapters for EDL / FCP XML. Wheels only, no compiling.
  opentimelineio==0.18.1
  OpenTimelineIO-Plugins==0.18.1
  ```
- `orchestrator/studio.mjs` (UI lane): `POST /api/jobs/:id/handoff` → 409 if the job is busy; else run
  `export_otio.py --job <dir>` with a JSON-returning runner (the `runPyJson` from the T14 follow-up) and return its
  result (`files`, `readback`, `not_transferred`, `missing_media`, `handoff`). Serve `output/handoff/README.txt`
  through the existing file route if there is one.
- `ui/studio.js` (UI lane): an "Export for editor (OTIO/EDL/XML)" action in the project inspector / export menu
  that calls the endpoint and shows a dialog: the folder path, the files, and the `not_transferred` list verbatim
  under the heading "Does not transfer" (spec step 3), plus `missing_media` as a warning.
- `orchestrator/doctor.mjs` (optional): report `opentimelineio` presence (`<py> -c "import opentimelineio"`) as an
  optional feature, like rembg.
- `.claude/skills/render-edit/SKILL.md` (render lanes): one line: "Hand-off to another editor:
  `<python> tools/export_otio.py --job <job>` → `output/handoff/` (timeline.otio, timeline.edl, timeline.xml, media/,
  grade.cube, captions.srt, README.txt). Run `--stage assemble` first so the baked-clip track exists."
- T22 (export versions/checklist): include the hand-off folder as an optional export.

**Claude usage:** $0.

## Review fixes (after T23)
- `tools/export_otio.py`: refuses to replace an `--out` folder that is not empty and not a previous hand-off (it
  used to `rmtree` whatever `--out` named); fps from the plan is rounded (29.97 -> 30) instead of truncated.
- `tools/make_look.py`: with `--job` and no media in `input/`, the LUT is written and the default preview is skipped
  instead of failing after the LUT was written.

## Lane summary
- Commits: T18, T14, T23 (+ these review fixes) on `lane/assets`. No Claude job sessions: $0 of the $0 budget.
- Deferred to the lead's eval run (need a Claude session): T18 planner picks a preset without hand-made LUTs;
  T14 sound pass on gym-01 from the library in < 8 Bash calls. Deferred to the user: T23 manual NLE check.
- Shared-venv installs (MAIN `.venv`): opentimelineio 0.18.1, OpenTimelineIO-Plugins 0.18.1 (+ otio-*-adapter
  pure-Python wheels, pyaaf2 1.7.1). requirements.txt line is a follow-up (T23).
- Test fixtures used and deleted: `workspace/zz-test-assets-gym`, `workspace/zz-test-assets-sound` (copies of the
  gym-01 inputs and of the baseline job's timeline.json, assembled.mp4 and seg_*.mp4; MAIN workspace untouched).
