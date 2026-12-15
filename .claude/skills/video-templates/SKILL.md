---
name: video-templates
description: How to add or change a ready-made video template in templates/<id>/ - template.json, props.schema.json and props.default.json, fonts with their licences, a deterministic HyperFrames composition, 9:16 safe zones and 16:9 / 1:1 reflow, measured text fitting, gallery preview assets, licence and IP rules - and how tools/render_template.py and the app use it. Use when creating, editing, reviewing or debugging a template, or when a template job fails.
---

# Video templates

A template is an original, ready-made motion design (a HyperFrames composition) with a few editable fields:
title, tagline, end line, accent colour. The user picks one, types their text, and gets a finished video (for now a
template job is created through `POST /api/jobs`; the new-edit form has no template picker yet).
Template jobs render **locally** with `tools/render_template.py` - no reference, no Claude call, cost 0 -
then open in the studio like any other edit.

Adding or changing a template is repo work done in an interactive session (it writes `templates/<id>/`, and maybe a
generator in `tools/`). Headless job stages never edit `templates/`.

## Folder layout

```
templates/<id>/                 id = folder name: lowercase letters, digits, dashes (e.g. magic-school)
  template.json                 catalogue entry the app reads (below)
  props.schema.json             JSON Schema of the props: the template.json field keys plus the reserved `aspect`
  props.default.json            default text, colours and aspect; must pass the schema
  README.md                     what it is, how it is built, credits and licences
  index.html                    root HyperFrames composition (+ compositions/, assets/ if it has scenes)
  hyperframes.json              HyperFrames project file
  props.js                      default props for previewing; the renderer overwrites it in its copy
  fonts/<family>/*.ttf          font files, with the family's licence next to them (OFL.txt, LICENSE)
  vendor/                       bundled runtime libraries (e.g. gsap.min.js), with their licence
  preview.mp4  poster.jpg  strip.jpg     gallery assets (small, committed)
```

## template.json

```json
{"id": "magic-school", "name": "Magic school intro", "description": "Candlelit night over an old castle school: ...",
 "duration": 15, "fps": 30, "aspects": ["9:16", "16:9", "1:1"], "default_aspect": "9:16", "tags": ["intro", "fantasy", "..."],
 "preview": "preview.mp4", "poster": "poster.jpg", "strip": "strip.jpg",
 "engine": {"name": "hyperframes", "version": "0.8.159"},
 "fields": [
   {"key": "title", "label": "Title", "type": "text", "max": 30, "required": true,
    "font": "fonts/cinzel-decorative/CinzelDecorative-Bold.ttf", "fit": {"width": 0.8, "max_lines": 2}},
   {"key": "tagline", "label": "Tagline", "type": "text", "max": 48, "required": false,
    "font": "fonts/im-fell-english/IMFeENit28P.ttf", "fit": {"width": 0.64, "max_lines": 2}},
   {"key": "end_line", "label": "End line", "type": "text", "max": 32, "required": false,
    "font": "fonts/cinzel/Cinzel-VariableFont_wght.ttf", "fit": {"width": 0.76, "max_lines": 2}},
   {"key": "accent", "label": "Accent colour", "type": "color", "default": "#E8B85A"}]}
```
(The values are the real `templates/magic-school/template.json`; only the description and tags are shortened.)

- `aspects`: any of `9:16`, `16:9`, `1:1`. `engine.version` pins the renderer; bump it only after re-checking renders.
- `fields[].type`: `text` (or `textarea`) or `color`. `max` counts characters (code points); `font` + `fit` say how
  the composition measures the field (`fit.width` = fraction of the frame width, `max_lines` = 2). Optional fit keys,
  used by the app's live "may be shrunk / too long" warning and meant to mirror the composition's own layout table:
  `min_px` (smallest readable size), `max_px` (comfortable size), `tracking` (letter spacing in em), and
  `aspects: {"16:9": {...}, "1:1": {...}}` with per-format overrides of `width` / `min_px` / `max_px`. Keep them in
  sync with the composition whenever you change its sizes.
- Paths are relative to the template folder. A folder without a readable `template.json` is skipped by the app.

**`aspect` is a reserved prop, not a field.** Declare it in `props.schema.json` (an enum of the template's `aspects`)
and in `props.default.json` (the default aspect). The job's format lives in `job.options.aspect`, the one source of
truth; the app copies it into `props.aspect` (in `job.props` and in the `--props` file), and the renderer sets the frame
size from it. Never add an `aspect` entry to `fields`.

The server merges submitted props over `props.default.json`, trims text, enforces `required` and `max`, normalises
colours to `#RRGGBB`, and refuses keys that are neither fields, keys of `props.default.json` nor `aspect`. Keep
`props.schema.json` in step (the field keys plus `aspect`, `maxLength` = `max`, a colour pattern).

## Deterministic rendering

Same props + same aspect = the same frames, every time (the HyperFrames contract; see the `hyperframes` skill).
- Randomness only from a seeded PRNG (e.g. `mulberry32(constant seed)`); never `Math.random()`.
- No `Date`, `Date.now()`, `performance.now()`, timers, `requestAnimationFrame` state or network fetches.
  Everything visible is a function of timeline time; one paused GSAP timeline per composition.
- Fonts and libraries load from files in the folder (no CDN, no web-font URLs, no system fonts); wait for
  `document.fonts.load(...)` before measuring or drawing text.
- Music comes from a seeded generator (like `tools/make_magic_music.py`): same arguments, byte-identical file.

## Layout: safe zones and reflow

- Design 9:16 at 1080x1920. Keep all text and key graphics inside the **strictest platform safe zone**: the `generic`
  profile in `data/platforms.json` (`<python> tools/platforms.py --profile generic` prints `safe_rect_px`). Never copy
  the numbers into a template or this skill; read them from the profile.
- Declare the zone the layout keeps clear in `template.json` as `"safe_zone": {"top": .., "bottom": .., "left": ..,
  "right": ..}` (fractions, the same keys as a profile). `render_template.py` compares it with the job's profile and
  warns (`safe_zone.warning`) when the profile is stricter or when the template declares nothing.
- Reflow for 16:9 (1920x1080) and 1:1 (1080x1080) from a per-aspect layout table (positions and sizes as fractions
  of width/height or of min(W, H)); read the aspect from the frame size. Never pillarbox a 9:16 layout.
- Look at a still of every aspect before calling it done.

## Measured text fitting

- Measure with the real font (canvas `measureText` after the font has loaded) inside a box of `fit.width` x frame width.
- Pick the largest size that fits in at most 2 lines, wrapping at spaces with balanced lines; shrink down to a
  minimum size. Never ellipsise, never overflow the safe zone.
- Test the worst case: `max` characters of wide letters (`WWWW...`, `MMMM...`), one long word, and an empty optional
  field. If max-length text cannot fit at the minimum size, lower `max`.
- Template text is baked into the template video; it is not on the studio's TEXT lane. Changing it means a re-render.

## Preview assets (committed) vs full renders (never committed)

Gallery assets are made from a full render of the defaults and committed with the template; keep them small.
```bash
# full render into a scratch job (workspace/ is git-ignored)
<python> tools/render_template.py --template <id> --job workspace/jobs/preview-<id> --props templates/<id>/props.default.json
F=workspace/jobs/preview-<id>/output/final.mp4
# preview.mp4: 6 s, 540 px wide, muted, loops in the gallery (aim for 1.5 MB or less)
ffmpeg -y -ss 0 -t 6 -i $F -an -vf "scale=540:-2,fps=30" -c:v libx264 -crf 28 -preset slow -pix_fmt yuv420p -movflags +faststart templates/<id>/preview.mp4
# poster.jpg: one representative frame (title visible)
ffmpeg -y -ss 7 -i $F -frames:v 1 -vf scale=540:-2 -q:v 4 templates/<id>/poster.jpg
# strip.jpg: 4 frames spread over the duration (fps = 4 / duration)
ffmpeg -y -i $F -vf "fps=4/15,scale=270:-2,tile=4x1" -frames:v 1 -q:v 4 templates/<id>/strip.jpg
```
Never commit full renders, scratch jobs, frame dumps or the renderer's working copy of the template.

## Licences and IP

- Original designs only. No third-party IP: no names, logos, crests, characters, typefaces, colour schemes or
  recognisable scenes from films, games, books or brands (a "magic school" template must not evoke one
  franchise's names, crest or theme tune).
- Fonts: only OFL, Apache 2.0 or other free licences that allow embedding and redistribution. Keep the licence file
  next to the font files and credit the font in the template README.
- Music must be original: generated by code (seeded) or composed for the template. No samples, no sound-alikes of a
  known theme. Sound effects from `tools/make_sfx.py` are fine.
- Images and textures: drawn in code (canvas, SVG, CSS) or original. Bundled libraries keep their licence file.

## How the tool and the app use a template

`<python> tools/render_template.py --template <id> --job <job> --props <json file or inline JSON> [--keep-edits]`
- stdout: progress lines `{"event":"progress","step":"...","pct":N,"text":"..."}`, then the result JSON; on failure
  exit 1 with `{"ok": false, "error": "..."}`.
- Writes `<job>/work/scenes/main.mp4`, the music into `<job>/input/` (e.g. `magic_music.wav`), `<job>/work/sfx/*` and
  `<job>/plan/edit_plan.json`, then renders `<job>/output/final.mp4`.
- `--keep-edits` keeps an existing plan's audio, sfx, texts, overlays, captions and look, and refreshes only the clips
  and output size (the studio's "Re-render template").

App (local, no Claude anywhere in this flow):
- `GET /api/templates` (gallery: template.json fields + `preview_url`, `poster_url`, `strip_url`), `GET /api/templates/<id>`,
  `GET /api/templates/<id>/file/<path>` (any file in the folder, e.g. fonts for measuring text in the browser).
- `POST /api/jobs` with `type=template`, `template`, `title`, `props`, `options.aspect` (media uploads optional) creates
  a job; the pipeline runs `prepare` then `render_template` and stops at `awaiting_approval`, and a job page that is
  watching it opens the studio. The renderer gets `work/tpl_props.json`: the job's props with `aspect` = `options.aspect`.
- Studio: the inspector's project view shows **Template text** (fields, characters left, colour, format) and
  **Re-render template**, which saves the timeline and calls `POST /api/jobs/<id>/template-render` (`--keep-edits`).
- `SF_TEMPLATES_DIR=/path/to/catalogue` points the app at another templates folder (tests).

## Checklist

- [ ] `templates/<id>/template.json` valid; `id` = folder name; `props.schema.json` and `props.default.json` have
      exactly the field keys plus the reserved `aspect` (enum = `aspects`)
- [ ] Renders twice with the same props give identical frames (no Math.random, Date, timers, network)
- [ ] Every listed aspect checked on stills (`render_edl.py --stage stills --guides`): text inside the generic profile's
      safe zone in 9:16; reflowed, not pillarboxed; `template.json` declares its `safe_zone`
- [ ] Worst-case text (max length, wide letters, long word) fits in 2 lines in every aspect
- [ ] Fonts are OFL/Apache/free, with licence files next to them; credits in README.md
- [ ] Design, music and images are original; no third-party IP
- [ ] `preview.mp4` (6 s, 540 px, muted), `poster.jpg`, `strip.jpg` (4 frames) present and small; no full renders committed
- [ ] A template job created through `POST /api/jobs` renders in every aspect, opens in the studio, and
      "Re-render template" with new text and a new format works
