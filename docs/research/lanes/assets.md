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
