# Lane evals-brand (wave 2): T24, T10 (assets), render-qc follow-ups

Branch `lane/evals-brand`, from `feature/research-upgrades` @ 083a486, merged with `origin/feature/research-upgrades`
@ 5239105 (orch-flow: T05 T06 T09) during the lane. Port 4796. Claude job-session budget $0: **no Claude session was
started** (the lead runs the real gym-01 eval after this wave). Test fixtures: `workspace/zz-test-evals-*` (git-ignored,
deleted at the end); eval jobs are created by the server and deleted by the harness.

## T24: Eval harness (frozen jobs, deterministic graders, cost and time regression)

What changed
- `evals/run.py` (new): per case creates the job through `POST /api/jobs` on a server it starts itself (port 4796,
  never 4777, `SF_BUDGET_JOB` = the cap) or on `--base-url`; uploads `cases/<case>/input/` files or ffmpeg-generated
  fixtures (`inputs.generate`, test patterns + tones, under `workspace/zz-test-evals-fixtures/`); polls the job and
  approves **every gate**: any status starting `awaiting`, gate name from `job.gate` / `awaiting_<gate>` / `job.stage`;
  approve routes are discovered from `orchestrator/*.mjs` (`app.post("/api/jobs/:id/...approve...")`; a route naming
  the gate, else `:gate`, else `/api/jobs/:id/approve`; unknown names use the generic route). With the orch-flow merge
  this covers the T09 footage gate (`awaiting_approval` + stage `preflight`) and the plan/rough-cut gate (stage
  `approval`); `--preflight-gate off` skips the footage gate (server env `SF_PREFLIGHT_GATE=off` + job option
  `preflight_gate: false`, which also works with `--base-url`), `--critic off` sets `SF_CRITIC=off`.
  Stops with a reason in the report: `cost_cap` (job `cost_usd` > cap, default $6; job cancelled), `cost_forecast`
  (before approving a gate: spend + `case.forecast_usd` of the stages not yet in `usage[]` > cap; job left waiting;
  `--no-forecast`), `timeout` (cancelled), `approve_failed`, `too_many_gates` (12), `inputs`, `create_failed`, `server`;
  `--max-total-usd` stops starting cases. Collects job.json `usage[]` (T03) per stage, events (sessions: model, effort,
  skills, plugin skills, agents, MCP; denials; Skill calls; render_edl runs), stage wall times (job history), outputs
  (ffprobe), the platform profile (file cap, bitrate cap), QC v2 (runs `tools/qc.py` itself when the pipeline left no
  report newer than the output, $0). Claude cases print the estimate and need `--yes`. Writes
  `evals/reports/<date>/<case>.json` + `.md` (`-2`, `-3` when run again the same day; `--overwrite`). Deletes the job
  unless `--keep-job` / `--job-name <id>` (renames the kept folder + job.json id). `--save-baseline`, `--dry-run`,
  `--list`, `--rubric`. Stdlib only (urllib multipart; `requests` is not in requirements.txt).
- `evals/graders.py` (new): status, qc_passed + one `qc.<check>` per QC v2 check, qc.shots_vs_plan, length, frame,
  platform, captions, cost (+ per stage vs baseline, warn), duration (warn at 1.5x baseline, fail past
  `max_wall_seconds`), denials, skills_per_session (<= 8) + plugin_skills (0), output_bytes (profile file cap and
  `output_bytes_max`), video_bitrate (profile cap), render_cost (Claude cost of render/fix/finish = 0 after T05; repair
  reported separately), claude_free (`claude: false` cases), rubric (stub: always `unknown`, T13). `verdict()` = fail /
  incomplete (stopped) / pass. `improvements()` = the backlog numbers next to the baseline: T01 skills per session,
  T02 denials, T04 bytes, T05 render cost (and render + repair), total cost, T07 QC shots.
- Cases (`evals/cases/<case>/case.json`): `gym-01` (Claude, ~$3.60, forecast plan 2.5 / repair 0.75 / review 1),
  `template-magic-school` ($0), `studio-only` ($0, 2 generated clips + 1 photo), `template-end-card` ($0, T10),
  `talking-head-01` (Claude, user-supplied speech recording: TTS voices have no usable licence), `landscape-to-vertical-01`
  (Claude, 2 generated 16:9 clips or real ones), `photos-only-01` (Claude, 5 generated stills or real ones). The Claude
  synthetic cases were not run.
- `evals/metrics.py` (render-qc follow-up 2): `qc_summary()` reads v1 and v2 reports: `shots_detected` = what the
  picture detector found (v2: `timeline.detected_cuts` + 1, so it stays comparable with v1's 3 "shots"), `cuts_detected`,
  `shots_planned` (timeline), `cut_agreement`, `file_mb`, `file_bytes`, `video_mbps`, `true_peak_dbtp`, `platform`,
  `checks` (name -> passed), `issues`. Also `usage_summary()` (job.json `usage[]`), `stage_seconds()` (history),
  `skills_loaded_max`, `plugin_skills_max`, MCP servers per stage. The frozen baseline file is unchanged.
- `evals/README.md` (harness, report contents, graders, cases), `evals/reports/.gitignore` (server logs, media).
- Tests: `tests/test_eval_harness.py` (22: route discovery incl. a future `/brief/approve`, gate names, endpoint per gate,
  approving preflight/brief/approval/unknown gates with a fake client, cost cap cancel, forecast stop without cancel,
  timeout cancel, failed job, runaway gates, case loading/flags, `--yes` refusal starts nothing, port 4777 refused,
  fixture generation, multipart body parsed back, graders pass/fail/incomplete/unknown, improvements vs the gym
  baseline, markdown, events of the frozen gym case), `tests/test_metrics.py` (+3: v2 fields, v1 meaning, usage).

Acceptance
- `$0` cases end to end through the server on port 4796 (`evals/run.py --case template-magic-school --case studio-only
  --case template-end-card [--save-baseline]`): see "Eval report of the $0 cases" below. Reports in
  `evals/reports/2026-12-16/`, baselines in `evals/baseline/{template-magic-school,studio-only,template-end-card}.json`.
- `python evals/run.py --case gym-01 --yes` (the spec's acceptance) is the lead's run after this wave ($0 here). What
  it will show: `--case gym-01` without `--yes` prints "estimated $3.60 (cap $6 per job) - needs --yes" and exits 2
  without starting a server (tested); the report's `improvements` block marks T01 (skills 87 -> n), T02 (denials 17 ->
  n), T04 (340,864,247 bytes -> n), T05 (render $0.65 -> finish $0, repair separately) as numbers (tested with a
  synthetic run against the real baseline file).
- `scripts/check.sh`: passes (see the last commit).

Deviations
- `qc.shots_detected` for v2 = `detected_cuts + 1` (shots), not the raw cut count: the baseline's 3 is a shot count;
  the raw count is kept as `cuts_detected`.
- Job ids: the server names jobs (`<date>-<time>-<hex>`), so eval jobs are not `zz-test-*`; the harness deletes them
  after the report unless kept. `--job-name` renames a kept job.
- `cost_forecast` is a heuristic from expected stage costs (case.forecast_usd); the hard stop is the server's own
  `SF_BUDGET_JOB` plus the harness's `cost_cap` cancel.

## T10 (assets): brand kit, end card and lower third templates, make_title brand defaults

What changed
- `brand/brand.json` (new, Q4): placeholder kit filled from one file: name "StyleForge", tagline "Where every edit
  casts a spell", end line "Follow for more", handle/website empty, logo slot empty, colours from magic-school (primary
  #13235A, accent #E8B85A, text #F6E7C6, background #0A1234, caption highlight = accent), fonts heading Cinzel 600, body
  and caption Montserrat Bold (both OFL, copied unmodified with their licence files into `brand/fonts/`), tone do/don't,
  3 CTA lines, intro max 3 s, caption style, text style, lower third, end card, loudness -14, platform overrides `{}`.
  `brand/.gitignore` keeps the user's logo and new font folders local; `brand/logo/.gitkeep`.
- `brand/README.md`: every field (type, default, who reads it), rules, licences. A test checks every key of brand.json
  is in the table.
- `tools/brand.py` (new): `load(path, platform)` (None without a brand file or with `SF_BRAND=none`; `BrandError` with
  field-level messages), `validate()` (colours as hex or a colour role; fonts must be .ttf/.otf inside the repo with a
  licence file next to them; logo png/svg/webp; text limits = the templates' field limits; seconds 2-6; loudness
  -24..-9; platform overrides merged, `_ad` profiles use the base name), `colour()`, `font()`, `summary()` (<= 10 lines
  for prompts), `template_props()` (end-card, lower-third, magic-school), `title_defaults()`, `caption_defaults()`
  (make_captions `--style` keys), `placeholder_fonts()`. CLI: `--check`, `--summary`, `--template-props`, `--platform`,
  `--file`. JSON results per tools/common.py.
- `templates/end-card/` (new, HyperFrames 0.8.159, 4 s, 9:16/16:9/1:1): logo in a drawn ring or the name's first letter
  on a disc, name (heading font), accent rule, tagline, CTA button (accent fill, text colour picked for contrast) with a
  shine, handle; brand background with glow, seeded motes, vignette. Measured text fitting, stack scaled to fit the zone.
- `templates/lower-third/` (new, 4 s): accent stripe, bar-colour panel, name (heading) + role (body, tracked caps);
  left/right/centre at the bottom of the zone; `backdrop` brand gradient + seeded bokeh, or transparent.
- Both: `"brand": true`, `"safe_zone": "profile"` (layout computed inside `props.safe_zone`), `"duration_prop":
  "seconds"` (2-6 s), every text/colour prop empty by default = brand kit; publish `window.__sfLayout` (zone + boxes);
  `hyperframes lint`: 0 errors, 0 warnings; gallery `preview.mp4` / `poster.jpg` / `strip.jpg` (each < 75 KB).
- `tools/render_template.py`: brand-aware templates: empty props filled from the brand (`brand_fill`), fonts + logo
  copied into the render copy (`brand/fonts/<role>.ttf`, placeholders without a brand), `safe_zone`/`platform` from
  the job's profile, `backdrop`; `#root data-duration` rewritten for `seconds`; optional empty colours allowed by the
  schema pattern; music optional in `SOUNDTRACKS` (end-card/lower-third: two make_sfx accents, no music); `zone_check`
  accepts `"profile"`; new `--prepare-only` (layout checks), `--overlay OUT.webm` (transparent VP9 + `plan_overlay`),
  `--clip OUT.mp4` (`plan_clip`; both refuse paths outside `<job>/work`). magic-school's behaviour is unchanged
  (`brand: null`, same props, same bytes).
- `tools/make_title.py`: `--color/--stroke/--stroke-color/--box/--font/--fontfile` default to the brand's `text_style`
  (text colour, 6 px black stroke, no box, the heading font file) when not given; `--no-brand` / `SF_BRAND=none` /
  no brand file = the old defaults; the result reports `style` and `style_from` per key.
- `.claude/skills/brand-kit/SKILL.md` (new): reading the kit, what applies it, rules (hook first, intro cap, one CTA,
  tone, kit fonts/logo only, safe zone), adding the end card (`--clip`) and lower third (`--overlay`) to an edit.
- `.claude/skills/video-templates/SKILL.md`: the three templates, profile-driven safe zones (`"profile"` vs a fixed
  zone), measuring with the layout probe, a "Brand-aware templates" section, checklist.
- `tests/template_layout.mjs` (new): serves prepared copies on 127.0.0.1, opens them in the headless Chrome HyperFrames
  installed (puppeteer-core from the npx cache) and prints `__sfLayout` / `__magicSchool`.
- Tests: `tests/test_brand.py` (14), `tests/test_templates_brand.py` (11; the layout class is skipped when the cached
  Chrome is missing).

Acceptance
- "The end card renders with the brand's CTA line inside the platform safe zone at 9:16, 16:9 and 1:1": PASS.
  Layout probe (`tests/test_templates_brand.py::LayoutInZoneTest`, 19 prepared copies in one Chrome): end card and
  lower third, all three aspects, organic `reels` zone and `reels_ad` zone, default text and worst-case text (30/48/32
  wide-letter characters): every box (ring, name, tagline, button, handle; strap, name, role) inside the zone (1 px
  tolerance), fonts `loaded`, default text never shrunk below its minimum, CTA box text = "Follow for more". Rendered
  at 9:16 (full template job: 4.0 s, 1080x1920, -14.6 LUFS, 0.92 MB, QC v2 passed) and as scenes at 16:9 and 1:1
  (checked by eye with the organic zone drawn: inside).
- Lower third rendered at 9:16 as a job (4.0 s, -13.5 LUFS, 0.21 MB, QC passed) and as an overlay
  (`--overlay work/graphics/lower_third.webm`: VP9, `ALPHA_MODE=1`, 1080x1920, composited over a test pattern by eye).
- Byte-reproducible: end-card scene rendered twice at 9:16 with the same props: same md5 (97f28140...).
- "With no brand.json the pipeline behaves exactly as before": `make_title.py` with `SF_BRAND=none` vs the pre-T10
  `make_title.py`: decoded frames identical (framemd5; the old tool's own .webm bytes differ run to run, so frames are
  the honest comparison); magic-school jobs ignore the brand; brand templates without a kit fall back to their own
  defaults + the placeholder fonts. Captions and prompts do not read the brand yet (follow-ups), so they are unchanged.
- "With a filled brand.json, a new job's captions use the brand caption font and highlight colour": NOT done here —
  `tools/make_captions.py` / `render_edl.py` belong to render-media; `brand.caption_defaults()` returns make_captions
  `--style` keys and the exact change is follow-up 5.
- `scripts/check.sh`: passes.

Deviations
- The spec's `brand/brand.example.json` is `brand/brand.json` itself (Q4: one committed file with placeholders).
- Fonts are copied into `brand/fonts/` (310 KB) so the kit is self-contained; templates do not bundle fonts (the
  renderer copies the kit's files into each render copy).
- `logo.placement/max_width/min_px/opacity`, `loudness_lufs`, `intro_max_seconds`, `tone` are validated and
  documented but only read by follow-ups (overlays, finish, prompts).
- Save-as-series (spec step 5) not done: it needs `styles/` + server work (wave 3).

## render-qc follow-up: magic-school safe zone

- `templates/magic-school/template.json`: `"safe_zone": {"top": 0.1, "bottom": 0.22, "left": 0.1, "right": 0.1}` (the
  organic zone, profile `reels`, default for template jobs). Measured with the layout probe (default text): 9:16 and
  1:1 already fitted; 16:9's end line reached y 0.79, so its centre moved 0.76 -> 0.745 (`LAYOUTS["16:9"].end.y`, now
  y 0.72-0.78). README layout + safe-zone section updated with the measured boxes.
- Re-render: 9:16 scene after the change = **byte-identical** to before (md5 54f99bbe... = the old render here and the
  14-Dec job in MAIN), rendered twice. 16:9 changed (end line 1.5% higher; the seeded candle search places candles
  around the new band); rendered twice: same md5 (f0757e53...). Contact sheet old vs new at 12.3 s and 14.0 s with the
  zone drawn: `/private/tmp/claude-501/s/336442741185/scratchpad/ms_169_compare.jpg` (old end line crosses y 0.78,
  new one is inside).
- Not met: the ads zone (y 0.14-0.65). The end line (y 0.66-0.70), parchment (to 0.60) and seal (to 0.64) would need a
  new layout; an ad job gets `render_template.py`'s warning. Recommendation: if ads need an intro, use a short
  brand-aware template (end-card style) instead of re-laying out the 15 s intro.

## Eval report of the $0 cases (acceptance of T24, run through the server on port 4796)

`evals/run.py --case template-magic-school --case studio-only --case template-end-card --save-baseline` (run 1,
writes `evals/baseline/<case>.json`), then the same without `--save-baseline` (run 2, graded against those baselines).
Reports: `evals/reports/2026-12-16/<case>.json|.md` (run 1) and `<case>-2.json|.md` (run 2). Each run: server started
and stopped by the harness, job created through `POST /api/jobs`, the gate (`awaiting_approval` / stage `approval`)
approved through `/api/jobs/:id/approve` (HTTP 200), QC v2 run by the harness (template and studio jobs have no QC
stage), job deleted afterwards. Claude: 0 sessions, $0.

| Case | Verdict (run 1 / 2) | Grades | Wall s (1 / 2) | Output | QC v2 |
|---|---|---|---|---|---|
| template-magic-school | PASS / PASS | 23, 0 failed | 42.2 / 52.2 | 15.0 s, 1080x1920, 8,033,773 bytes both runs, 4.08 Mbps | passed, 11 hard checks |
| studio-only | PASS / PASS | 23, 0 failed | 12.1 / 12.1 | 7.37 s, 1080x1920, 6,872,081 / 6,868,234 bytes, 7.3 Mbps | passed, 11 checks; 3 shots = 3 plan clips |
| template-end-card | PASS / PASS | 23, 0 failed | 12.0 / 16.1 | 4.0 s, 1080x1920, 903,599 / 904,535 bytes, 1.77 Mbps | passed, 11 checks |

Graders per case: status, qc_passed, qc.{black_frames, duration, fps, frame_size, freeze_frames, loudness, not_silent,
platform, timeline_current, true_peak}, qc.shots_vs_plan, length, frame, platform (reels), cost ($0 <= $0), duration
(run 2 vs baseline: pass, < 1.5x), denials (0), skills_per_session (skip: no session), output_bytes (<= 60 MB and the
300 MB Instagram cap), video_bitrate (<= 12 Mbps), claude_free (0 sessions, $0). The template scenes are
byte-identical run to run; the final MP4 is byte-identical for magic-school but differs by < 0.2% for the end card and
the studio job (render_edl's encode), so the byte grader compares against caps, not exact bytes.

## Follow-ups (files I do not own; exact changes)

1. `orchestrator/server.mjs` (director, wave 3): brand API for the UI page.
   ```js
   import { spawnSync } from "node:child_process"; // + PY_ABS from ./config.mjs
   const brandTool = (args) => {
     const r = spawnSync(PY_ABS, [path.join(ROOT, "tools", "brand.py"), ...args], { cwd: ROOT, encoding: "utf8" });
     try { return { status: r.status, json: JSON.parse(r.stdout) }; } catch { return { status: 500, json: { ok: false, error: (r.stderr || "").slice(-400) } }; }
   };
   app.get("/api/brand", (req, res) => { const r = brandTool([]); res.status(r.status === 0 ? 200 : 400).json(r.json); });
   app.put("/api/brand", (req, res) => {
     const b = req.body?.brand;
     if (!b || typeof b !== "object" || Array.isArray(b)) return res.status(400).json({ error: "brand must be an object" });
     const file = path.join(ROOT, "brand", "brand.json"), tmp = file + ".tmp";
     fs.writeFileSync(tmp, JSON.stringify(b, null, 2) + "\n");
     const r = brandTool(["--check", "--file", tmp]);
     if (r.status !== 0) { fs.rmSync(tmp, { force: true }); return res.status(400).json(r.json); }
     fs.renameSync(tmp, file);
     res.json({ ok: true, warnings: r.json.warnings || [] });
   });
   const brandUpload = multer({
     storage: multer.diskStorage({
       destination: (req, file, cb) => { const d = path.join(ROOT, "brand", req.params.kind === "logo" ? "logo" : "fonts/uploads"); fs.mkdirSync(d, { recursive: true }); cb(null, d); },
       filename: (req, file, cb) => cb(null, safeName(file.originalname)),
     }),
     limits: { fileSize: 20 * 1024 ** 2, files: 4 },
   });
   app.post("/api/brand/:kind(logo|font)", brandUpload.array("files", 4), (req, res) => {
     const allowed = req.params.kind === "logo" ? /\.(png|svg|webp)$/i : /\.(ttf|otf|txt|md)$/i;
     const files = (req.files || []).map((f) => path.relative(ROOT, f.path).split(path.sep).join("/"));
     const bad = files.filter((f) => !allowed.test(f));
     bad.forEach((f) => fs.rmSync(path.join(ROOT, f), { force: true }));
     if (bad.length) return res.status(400).json({ error: `not allowed: ${bad.join(", ")}` });
     res.json({ ok: true, files }); // the page then sets logo.file / fonts.<role>.file + licence and PUTs the brand
   });
   ```
   (`brand/fonts/uploads/` and `brand/logo/*` are git-ignored by `brand/.gitignore`.)
2. `orchestrator/prompts.mjs` `brief(job)` (director): add the brand note to every stage prompt.
   ```js
   import { spawnSync } from "node:child_process"; import path from "node:path"; import { ROOT, PY_ABS } from "./config.mjs";
   function brandNote(o) {
     const platform = o.platform ? `${o.platform}${o.ad ? "_ad" : ""}` : null;
     const r = spawnSync(PY_ABS, [path.join(ROOT, "tools", "brand.py"), "--summary", ...(platform ? ["--platform", platform] : [])], { cwd: ROOT, encoding: "utf8" });
     try { const j = JSON.parse(r.stdout); return j.ok && j.summary ? j.summary : ""; } catch { return ""; }
   }
   // in brief(job), after the Options line:
   const bn = brandNote(o);
   if (bn) lines.push(`Brand kit (brand-kit skill; follow it unless the brief says otherwise):\n${bn}`);
   ```
   With no brand file the note is empty (prompts unchanged).
3. `orchestrator/stages.mjs` (director): add `"brand-kit"` to the `plan`, `motion` and `studio` skill lists (plan: 4
   skills, motion: 7, studio: 5; all <= 8).
4. `.claude/agents/edit-planner.md` and `motion-designer.md` (director): add "Brand: follow the brand kit note in the
   prompt (brand-kit skill): branding before the hook <= intro_max_seconds, one CTA from cta.lines; titles via
   `tools/make_title.py` already use the brand style; end card = `tools/render_template.py --template end-card --job <job>
   --props '{}' --clip <job>/work/graphics/end_card.mp4` (append the returned plan_clip), lower third = `--template
   lower-third ... --overlay <job>/work/graphics/lower_third.webm` (add plan_overlay)."
5. `tools/make_captions.py` (render-media; checked against the merged T16 version): brand caption defaults under the
   plan's style. In `main()`, right after the `prof = platforms.get(...)` try block (it follows
   `st = json.loads(a.style or "{}")`):
   ```python
   import brand as brandkit  # top, next to `import platforms`
   ap.add_argument("--no-brand", action="store_true")  # with the other arguments
   if not a.no_brand:
       try:
           bd = brandkit.caption_defaults(brandkit.load(platform=prof["id"]), a.height)
       except brandkit.BrandError:
           bd = {}
       st = {**{k: v for k, v in bd.items() if k in ("font", "size", "primary", "highlight", "outline_color", "outline", "uppercase")}, **st}
   ```
   and in `tools/render_edl.py` `text_chain` (render-media), where `filt = "subtitles" if ass.suffix.lower() == ".srt"
   else "ass"` builds the burn filter (line ~404 after the T16 merge), append `:fontsdir=<dir>` with
   `<dir> = os.path.dirname(brand.caption_defaults(brand.load(platform=prof_id))["fontfile"])` when a brand is loaded,
   so libass finds the brand font (a family name alone resolves only system fonts; fontconfig has no config on this
   Mac: "Fontconfig error: Cannot load default config file").
6. `tools/render_edl.py` (render-media / render-adv): `audio.target_lufs` default from `brand.loudness_lufs` when the
   plan has none; a logo bug overlay from `brand.logo` (placement, max_width, min_px, opacity, inside the profile zone).
7. `ui/**` (ui lane, wave 4): a Brand page (form over `GET/PUT /api/brand`, logo/font uploads with the licence file
   required); in the template picker, empty brand fields show the brand value as the placeholder (`GET /api/brand`
   -> `brand.template_props` equivalents); the lower third is mainly an overlay: offer "Add lower third" in the
   studio GRAPHICS lane (runs `render_template.py --overlay` through a new studio endpoint).
8. `README.md` / `CLAUDE.md` (director): brand kit (one file, `tools/brand.py`, brand-kit skill), the two new
   templates, and the eval harness (`evals/README.md`).
9. Lead: run `evals/run.py --case gym-01 --yes [--job-name gym-eval-<date>]` after this merge (needs the gym inputs in
   `evals/cases/gym-01/input/`, present in MAIN). `--preflight-gate approve` (default) approves the footage gate.

## Claude usage

$0 job-session usage (no orchestrator or Agent SDK sessions; all eval runs were `claude: false` cases).
