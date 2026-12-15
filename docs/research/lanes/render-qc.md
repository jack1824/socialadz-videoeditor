# Lane render-qc (wave 1): T04, T08, T07

Branch `lane/render-qc`, from `feature/research-upgrades` @ 97ba679. Claude job-session budget $0: no sessions started.
Test job: `workspace/zz-test-render-qc-gym/` (git-ignored copy of `workspace/jobs/20261214-230417-1b37`: job.json, input/,
plan/, analysis/, work/sfx; the original was only read). The MacBook was shared with two other lanes during every timing
below (load average 20-60), so wall-clock times are noisy; CPU time (user) is the fairer comparison.

## T04: Cap the export bitrate and check file size

What changed
- `tools/render_edl.py`: `output.max_bitrate_mbps` (default 12 at up to 30 fps, 16 above; `0` = no cap). The final encode
  (`final_video_args`) is CRF + `-maxrate` (0.97 x cap) + `-bufsize` (2 x maxrate) + `vbv-init` scaled with the duration so
  the *average* stays under the cap, `-profile:v high`, `-g fps*2`, `-flags +cgop`, yuv420p, AAC 192k `-ar 48000`,
  `+faststart`. `finish` now returns `file` (bytes, MB, avg/video Mbps, codecs, profile, sample rate, cap, encode seconds)
  and `warnings` (file over 100 MB, video bitrate over the cap).
- `.claude/skills/plan-edit/SKILL.md`, `.claude/skills/render-edit/SKILL.md`: the new field, the encode settings, the
  finish report and what to do with a warning.
- `tests/test_render_bitrate.py` (new): cap defaults, VBV maths (worst-case average <= cap for 6.7-600 s), encoder args,
  plan default, and a real 8 s render of incompressible noise at a 1 Mbps cap (video <= 1 Mbps, H.264 High, yuv420p,
  AAC 48 kHz, moov before mdat, keyframes <= 2 s apart).

Acceptance (gym plan, same plan, same assembled.mp4; `render_edl.py --job workspace/zz-test-render-qc-gym --stage finish`)

| | before (main @ 97ba679) | after (T04) |
|---|---|---|
| final.mp4 bytes | 340,864,247 (reproduced byte-for-byte) | 43,424,507 |
| average video bitrate | 91.45 Mbps | 11.51 Mbps (cap 12) |
| whole-file average | 91.6 Mbps | 11.66 Mbps |
| finish stage wall / user CPU | 271.8 s / 287.2 s | 254.2 s / 217.0 s |
| assemble stage (unchanged by T04) | 228.3 s wall | same |
| loudness / true peak | -14.0 LUFS / -1.4 dBTP | -14.0 LUFS / -1.4 dBTP |

- ffprobe: `h264 High`, `yuv420p`, `30/1`, `aac` 48000 Hz; top-level boxes `ftyp, moov, free, mdat` (moov first);
  keyframes at most 2 s apart (0, 0.3, 1.37, 3.33, ... 28.77).
- Under 60 MB: yes (43.4 MB). Average video bitrate at or below the cap: yes (11.51 <= 12).
- `scripts/check.sh`: passes (see the commit).

Deviations
- The triple encode (segments CRF 16 -> assembled CRF 16 -> final) is unchanged: T04's steps don't ask for it and the audit
  files it as "later". Follow-up idea for the render lane: build the finish graph from the segments + concat instead of
  re-encoding `assembled.mp4`, or write the intermediates with `-crf 0 -preset ultrafast` if disk allows.
- `vbv-init` scaling is an addition: without it a video that sits at the cap for its whole length averages up to
  `0.9 x bufsize / duration` over the cap (x264 starts with a 90% full buffer), which would break "average at or below
  the cap" for short videos.

## T08: Platform profiles and one source of truth for safe zones

What changed
- `data/platforms.json` (new): profiles `reels` (default), `reels_ad`, `shorts`, `shorts_ad`, `tiktok`, `tiktok_ad`,
  `generic`. Each: frame size/fps, `fps_range`, codecs, `safe_zone` {top, bottom, left, right, basis, note},
  `max_bitrate_mbps` (12) / `max_bitrate_mbps_above_30fps` (16) with `bitrate_basis`, `platform_max_bitrate_mbps`
  (Instagram 25 [S4]), `max_file_mb` (Instagram 300 [S4], TikTok ads 500 [S7], else null), min/max duration (Instagram
  3-900 s [S4], Shorts <= 180 s and <= 1080p [S1]), `recommended_bitrate_mbps` for Shorts (8 / 12 [S2]), `length_notes`,
  `cta_notes`, `music_rule`, `disclosure_notes`, and `sources` (id, title, URL, date shown, accessed, used_for) for every
  source the profile cites (checked by a test against `docs/research/sources.md`).
- Safe zone: `reels_ad` = Meta's published Reels ads zone (top 0.14, bottom 0.35, sides 0.06 [S5][S6], basis
  `published`). Every other profile uses that same zone marked `derived`: TikTok and Google publish overlay files, not
  numbers [S7], Meta publishes none for organic Reels, and the spec says use the strictest published zone and no
  community pixel figures.
- `tools/platforms.py` (new): `load`, `profile_id`, `get`, `resolve(job, plan)` (plan.output.platform -> job.json
  options.platform + options.ad -> default reels; unknown names fall back with a note), `safe_fracs`, `safe_rect`,
  `caption_y` (middle of the lower third of the safe area: 0.565), `text_y` (middle of its upper third: 0.225),
  `caption_max_width`, `bitrate_cap`, `max_file_bytes`, `check_output` (size, platform bitrate limit, export cap,
  duration, max resolution, aspect, fps range, codecs), CLI (`--list`, `--job`, `--profile`, `--platform --ad`).
- `tools/render_edl.py`: plan defaults (size, fps, bitrate cap) come from the profile; captions get `--platform`;
  default text y = profile `text_y`; `finish` adds `platform` {id, resolved_from, issues, notes}, `safe_zone_warnings`
  (estimated text/caption/overlay boxes outside the zone) and folds them into `warnings`; `stills --guides` draws the
  safe zone in red and stills return `platform` + `safe_zone_warnings`.
- `tools/make_captions.py`: `--platform`; default y = profile `caption_y` (was 0.72, inside Meta's bottom 35% zone);
  lines wrap/shrink to the safe width (min of 0.9 W and the zone width); result reports y, where it came from, the
  line width and the safe rect.
- `tools/render_template.py`: `zone_check` compares `template.json` `safe_zone` (new optional declaration) with the job's
  profile; result gains `safe_zone`, `file`, `warnings`.
- Skills: `platform-profiles` (new), `plan-edit` (`output.platform`, defaults, no numbers), `social-captions`,
  `video-templates` (layout rule now "the generic profile's zone, read from the tool"; `template.json` `safe_zone`),
  `render-edit` (`--guides`, finish fields).
- Tests: `tests/test_platforms.py` (data/sources, helpers, CLI, no stray numbers in the skills, caption ink),
  `tests/test_render_platform.py` (plan defaults from job/plan, text default, layout warnings, template zone check,
  stills guides on a real render).

Acceptance
- grep for 0.12, 0.15, 0.80, 0.72 and 18% in this lane's skills: no safe-zone statements left (remaining hits are
  transition durations: `smoothleft 0.15-0.2 s`, `flash 0.12 s`). In `.claude/agents/` two remain:
  `motion-designer.md:22` and `qc-reviewer.md:18` (not this lane's files; exact replacements in Follow-ups).
  `tests/test_platforms.py::NoStraySafeZoneNumbersTest` enforces it for the lane's skills.
- reels_ad default captions (`make_captions.py --platform reels_ad`, 6 chunks incl. a 12-M word, rendered with libass
  on a grey frame, ink measured): ink rows 989-1178 = y 0.515-0.614 (zone 0.14-0.65), columns 67-1013 = x 0.062-0.938
  (zone 0.06-0.94): PASS. The old default (y 0.72) measures y 0.670-0.768: outside. Test:
  `CaptionPlacementTest`.
- Every profile has >= 1 source with URL and date (`DataTest.test_every_profile_cites_url_and_date`): PASS.
- Gym copy: `render_edl.py --stage stills --times 1,10,25 --guides` draws the zone; profile `reels` (default),
  `safe_zone_warnings: []` (the gym plan has no text).
- `scripts/check.sh`: passes.

Deviations
- Default profile is `reels` (user decision Q3), not `generic` as the T08 spec said; `generic` exists as the strictest.
- Organic profiles carry the same zone as the Meta ad zone (derived, per the spec's "strictest published" rule), so
  `options.ad` changes limits/notes but not the zone today. If the user wants looser organic placement, it needs a
  published source first.
- UI (Platform choice in New edit), `server.mjs` and the two agent files are not this lane's: exact changes below.
- `render_template.py` cannot move text inside a template (text is baked into the HyperFrames scene); it compares the
  template's declared zone with the profile and warns. magic-school declares none and its README says it keeps
  y 0.12-0.80 / 8% sides, which is looser than every profile at the top (0.12 < 0.14) and bottom (0.20 < 0.35).

Follow-ups (exact, for the owning lanes)
1. `.claude/agents/motion-designer.md:21-22` (orch-core/orch-flow/director): replace
   `centre position as fractions). Keep text inside safe zones on 9:16 (y between 0.12 and 0.80).` with
   `centre position as fractions). Keep text and logos inside the job's platform safe zone: run`
   `` `<python> tools/platforms.py --job <job>` `` `and use safe_rect_px (platform-profiles skill); check with stills --guides.`
   and add `platform-profiles` to its `skills:` line.
2. `.claude/agents/qc-reviewer.md:17-18`: replace
   `caption readability/placement/safe zones (keep text out of the bottom ~18% and top ~10%` /
   `on 9:16 where platform UI sits)` with `caption readability/placement/safe zones (qc_report.json "safe_zone" and`
   `"platform" hold the measured result against the job's platform profile; never use other numbers)`, and add
   `platform-profiles` to `skills:`.
3. `ui/index.html` (ui lane), after the Format fieldset (line ~214):
   ```html
   <fieldset class="field">
     <legend id="platL">Platform</legend>
     <div class="seg" role="radiogroup" aria-labelledby="platL">
       <label><input type="radio" name="platform" value="reels" checked /><span>Reels</span></label>
       <label><input type="radio" name="platform" value="shorts" /><span>Shorts</span></label>
       <label><input type="radio" name="platform" value="tiktok" /><span>TikTok</span></label>
       <label><input type="radio" name="platform" value="generic" /><span>Any</span></label>
     </div>
     <label class="check"><input type="checkbox" name="ad" /> <span>This is a paid ad <small>(stricter text zone and ad limits)</small></span></label>
   </fieldset>
   ```
   and the same two controls in the template form (`options: { aspect }` at `ui/app.js:789` becomes
   `options: { aspect, platform, ad }`).
4. `ui/app.js:512` (ui lane): after `const options = { aspect: aspect() };` add
   `options.platform = form.querySelector('input[name="platform"]:checked')?.value || "reels";`
   `if (F.ad?.checked) options.ad = true;`. Optional: show `profile.length_notes` next to the length chips (from a
   `GET /api/platforms` that returns `data/platforms.json`).
5. `orchestrator/server.mjs:61` (ui lane, wave 4): validate before `writeJob`:
   ```js
   const PLATFORMS = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "platforms.json"), "utf8"));
   const base = Object.keys(PLATFORMS.profiles).filter((k) => !k.endsWith("_ad"));
   if (!base.includes(options.platform)) options.platform = PLATFORMS.default;
   options.ad = [true, "true"].includes(options.ad);
   ```
   (same in `createTemplateJob`), plus `GET /api/platforms` serving the file for the UI.
6. `orchestrator/prompts.mjs` `brief(job)` (orch lanes): add
   `` lines.push(`Platform profile: ${o.platform || "reels"}${o.ad ? " (ad)" : ""} - safe zone, caps and limits: <python> tools/platforms.py --job <job> (platform-profiles skill).`) ``
   and add `platform-profiles` to the plan/render/review stage skill lists from T01.
7. `templates/magic-school/` (lead / template owner): add `"safe_zone": {"top": 0.12, "bottom": 0.20, "left": 0.08,
   "right": 0.08}` to `template.json` (what its layout keeps today), then move the end line / tagline so the layout
   fits the `generic` zone (top >= 0.14, bottom >= 0.35) and update the declaration; check with `--guides` stills.

## T07: QC v2: check against the timeline and the platform profile

What changed
- `tools/qc.py` rewritten (QC v2, `qc_version: 2`). Shots come from `work/timeline.json`; a quick ffmpeg scene
  detector (192 px copy, inside the same decode pass) only cross-checks it (`timeline.detected_cuts`, `matched_cuts`,
  `agreement`); PySceneDetect is used only when there is no timeline. Hard checks in `checks.<name>`: frame size, fps,
  duration vs timeline, `timeline_current` (timeline clips/sources/lengths still match the plan), `platform`
  (`platforms.check_output`: file size, platform bitrate limit, export cap, length, max resolution, fps range, codecs),
  loudness (2.5 LU; note past 1 LU), true peak <= -1 dBTP (ebur128 peak=true), black frames outside planned fades,
  frozen picture in video clips, all-silent output, caption reading speed (90th percentile of displayed chunks <= 20
  characters/s; karaoke events merged into chunks; .ass and .srt) and lines (<= 2), captions missing, text + caption
  ink inside the profile safe zone (texts/captions rendered alone on grey through `render_edl.video_graph` at 10 fps,
  ink measured per frame), reference leak (gradient-correlation fingerprints of 33x32 thumbnails every 0.5 s; audio
  4 s windows normalised cross-correlation vs the reference), pacing vs a reference. Soft notes: first cut, first
  on-screen text, longest shot, heavy reuse, upscale per clip (with and without zoom), silences, overlay ink outside
  the zone, aspect mismatch. Frames for the critic: `qc/critic_frames/clip_*` (<= 16 clip midpoints) and `hook_*`
  (0-3 s every 0.5 s), long edge 1280, grabbed in one decode pass; contact sheet from all clip midpoints (<= 36).
  `timings_s` per phase. All v1 fields kept (`output, media, loudness_lufs, shots, color, compare_to_reference,
  black_segments, long_silences_s, issues, notes, passed, output_contact_sheet`); usages checked with grep in `ui/`,
  `orchestrator/`, `.claude/`, `evals/` (UI reads only the sheet path; `evals/metrics.py` reads `passed`,
  `shots.shot_count`, `loudness_lufs`, `media.duration`, `issues`).
- `tools/platforms.py`: `SF_PLATFORMS` env var to point at another profiles file (tests).
- `.claude/skills/qc-check/SKILL.md`: the v2 report format, field by field, and how to act on it.
- `tests/test_qc_v2.py` (new): caption parsing/merging/CPS, .srt, reuse and cut agreement, a real 3-clip render
  per case: shots from the timeline, caption at y 0.90 fails the safe zone for reels_ad, 30 characters/s fails the
  reading speed, v1 fields + critic frames, stale timeline fails, size cap breaks the profile (via `SF_PLATFORMS`),
  reference leak found (graded, resized copy + mixed audio) and not found (unrelated clip).

Acceptance
| | QC v1 on the old render (baseline) | QC v2 on the old render | QC v2 on the T04 render |
|---|---|---|---|
| shots | 3 (detected) | **32** (timeline; detector found 4 cuts, 2 matched) | 32 |
| passed | true | **false** | true |
| issues | none | 340.9 MB over Instagram Reels' 300 MB; 91.45 Mbps over its 25 Mbps limit; over the 12 Mbps export cap | none |
| notes | silences | silences; no on-screen text; **heavy reuse** (24 of 32 clips, 73% of the running time; 26.8 s of footage from 20.85 s); **upscaled up to 2.26x** (3.28x with zoom) in 31 clips; detector agreement low | same notes |
| QC run time (wall, shared Mac) | not re-timed | 57 s (first version with PySceneDetect: 311 s) | 19.5 s |

- Commands: `python tools/qc.py --job workspace/zz-test-render-qc-gym --output output/final_baseline.mp4` and
  `python tools/qc.py --job workspace/zz-test-render-qc-gym`.
- A caption at y 0.90 fails the safe-zone check for reels_ad: `QcRenderTest.test_caption_at_y_090_fails_safe_zone_for_reels_ad`
  (ink y reaches > 0.65; `checks.safe_zone_text.passed = false`, caption speed passes).
- A 30-characters-per-second caption fails the reading-speed check: `QcRenderTest.test_30_cps_caption_fails_reading_speed`
  (cps_p90 30; safe zone passes).
- Leak check numbers: graded + resized copy of the reference with other noise mixed in: frame similarity 1.0, audio
  correlation 0.975 -> leak; unrelated clip: 0.094 and 0.036 -> clean.
- `scripts/check.sh`: passes (34 tests).

Deviations
- "Reuse count per source range" is measured (`reuse.max_uses`, per-clip reuse, share of running time) but reported
  as a note, not a failure: with short footage reuse is a creative/footage decision (Q14), and the acceptance test asks
  for a note.
- Caption speed fails on the 90th percentile of chunks, not on any single chunk: word-timed captions of fast speech
  always have a few short chunks above 20 cps, and no plan change can fix those; single fast chunks are listed in
  `captions.too_fast` and a note.
- The frame-leak check uses gradient correlation instead of a bit hash: a 1024-bit dHash scored a graded, resized copy
  of the reference at 133 bits (not a match) because flat areas flip bits; gradient correlation separates 1.0 / 0.094.
  It still misses crops (a 16:9 reference reframed to 9:16); documented in the skill.
- The cut-detection cross-check uses ffmpeg's scene score in the shared decode pass instead of PySceneDetect (59 s of
  the first 110 s run); PySceneDetect stays as the fallback when there is no timeline.

Follow-ups
1. `.claude/agents/qc-reviewer.md` (director lane, T13): step 2 should read `qc/critic_frames/` (separate frames,
   long edge 1280) for captions/safe zones/framing and keep the contact sheets for pacing; step 3's safe-zone sentence
   as in T08 follow-up 2; never re-judge what `checks` measured.
2. `evals/metrics.py` (evals lane, T24): `qc.shots_detected` now reads the timeline's shot count in v2 reports; add
   `"qc_version": qc.get("qc_version", 1)`, `"shots_detected": (qc.get("timeline") or {}).get("detected_cuts")` for
   v2 and keep `shots.shot_count` as `shots_planned`; also record `file.mb`, `file.video_mbps`, `checks`.
3. `orchestrator/pipeline.mjs` (orch-flow, T05): the review stage can run `tools/qc.py` deterministically and skip the
   Claude fix round when `passed` is false only for platform/size issues (a re-render with the cap fixes those).

## More follow-ups found while checking usages (T08)

8. `ui/studio.js:534` (ui lane, wave 4): the caption "Height" slider has `def: 0.72` (inside Meta's bottom 35% zone)
   and `ui/studio.js:347`/`:885` place texts at `y 0.2` by default. Use the job's profile instead: serve
   `GET /api/jobs/<id>/platform` (output of `tools/platforms.py --job <job>`) and set the slider default to
   `profile.caption_y`, new texts to `profile.text_y`; draw `profile.safe_rect_px` as a toggleable guide on the preview
   (the same box `render_edl.py --stage stills --guides` draws), and show `finish.safe_zone_warnings` after a render.
9. `README.md:117` (orch-core) says templates keep "9:16 safe zones"; point it at `data/platforms.json` /
   the platform-profiles skill when the template layout is updated (follow-up 7).

## Claude usage

T04, T08, T07: $0 job-session usage (no orchestrator or Agent SDK sessions were started; all checks are deterministic).
