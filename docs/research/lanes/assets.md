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
