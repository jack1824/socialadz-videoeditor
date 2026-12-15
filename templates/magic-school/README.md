# Magic school intro

A 15 second, 30 fps intro in an original "magic school" style: a candlelit night over an old castle school,
deep midnight blue, warm candle gold, aged parchment and drifting golden dust, with slow camera moves and smooth
easing. Built with HyperFrames 0.8.159. Everything is drawn in code (canvas): the castle, sky, clouds, moon, candles,
light trail, sparkles, parchment and wax seal. There are no images, no video and no network access at render time.

| Section | Time (s) | What happens | Layer |
| --- | --- | --- | --- |
| 1 | 0.0-2.8 | Night sky, slow clouds, twinkling stars, an original castle (observatory dome, clock tower, great hall, viaduct) with lit windows, golden dust rising, slow push-in that becomes a tilt up to the sky | `#s1-night` (runs the full 15 s as the world) |
| 2 | 2.8-5.5 | Floating candles drift down into frame at three depths (parallax, flicker, warm glow); a thin golden light trail sweeps across the frame like a wand stroke | `#s2-candles` |
| 3 | 5.5-9.0 | The trail bursts into sparkles that fly to the glyphs of the **title** (Cinzel Decorative, gold, inner glow) at y = 0.38; a few sparkles keep shimmering | `#s3-title` |
| 4 | 9.0-12.5 | Parchment unrolls below the title, the **tagline** is inked on left to right (IM Fell English italic), a wax seal with the title's first letter stamps in | `#s4-scroll` |
| 5 | 12.5-15.0 | Everything dims, the **end line** fades up in Cinzel with a soft golden glow, a final sparkle sweep, fade to black over the last 0.4 s | `#s5-finale`, `#fade` |

## Files

```
template.json          catalogue entry the app reads
props.schema.json      JSON Schema (draft-07) of the props
props.default.json     default props (pass the schema)
props.js               props for this copy: window.__SF_PROPS = {...}; a renderer overwrites it in its copy
sync.js                picture sync points (trail, burst, title reveal, wax seal), shared by the picture and the sound
index.html             root HyperFrames composition: five section canvases, #vignette, #fade, the GSAP timeline
src/magic-school.js    all drawing, the per-aspect layout table, measured text fitting, particles
hyperframes.json       HyperFrames project file
meta.json              project id and name
fonts/<family>/        font files with their OFL licence (OFL.txt) next to them
vendor/gsap.min.js     GSAP 3.14.2, bundled so renders never need the network (licence note in vendor/GSAP-LICENSE.txt)
preview.mp4 poster.jpg strip.jpg   small gallery assets made from a default 9:16 render
```

## Props

| Key | Type | Max | Default | Font | Fit (9:16 width, lines) |
| --- | --- | --- | --- | --- | --- |
| `title` (required) | text | 30 | `StyleForge` | `fonts/cinzel-decorative/CinzelDecorative-Bold.ttf` | 0.80, 2 |
| `tagline` | text | 48 | `Where every edit casts a spell` | `fonts/im-fell-english/IMFeENit28P.ttf` | 0.64, 2 |
| `end_line` | text | 32 | `Follow for more` | `fonts/cinzel/Cinzel-VariableFont_wght.ttf` (weight 600) | 0.76, 2 |
| `accent` | colour `#RRGGBB` | | `#E8B85A` | | |
| `aspect` | `9:16`, `16:9`, `1:1` | | `9:16` | | |

- Every visible word comes from props. The wax-seal letter is the first letter or digit of `title`, upper-cased
  (`École de Magie` gives `É`).
- An empty `tagline` or `end_line` hides that element. An empty `title` falls back to the default (the schema requires one).
- `max` counts characters (code points). The limits were chosen so that the worst case (only wide letters such as
  `W` and `M`, with spaces) still fits above the minimum size in every aspect.
- `accent` colours the title gradient, light trail, sparkles, dust, scroll caps and end line. Candle flames, windows
  and the red wax stay natural.

## Render recipe (for `tools/render_template.py` or any renderer)

Never render inside `templates/magic-school/`: HyperFrames writes state (`.hyperframes/`, `renders/`) into the project
folder it renders. Always work on a copy.

1. **Copy** the whole folder `templates/magic-school/` to a working folder, for example `<job>/work/template/`
   (`README.md`, `preview.mp4`, `poster.jpg` and `strip.jpg` may be left out).
2. **Props**: merge the user's props over `props.default.json`, check them against `props.schema.json`, then overwrite
   `<copy>/props.js` with exactly one line (UTF-8; ASCII-escaped JSON is safest):
   ```js
   window.__SF_PROPS = {"title": "StyleForge", "tagline": "Where every edit casts a spell", "end_line": "Follow for more", "aspect": "9:16", "accent": "#E8B85A"};
   ```
   Python: `open(copy / "props.js", "w", encoding="utf-8").write("window.__SF_PROPS = " + json.dumps(props, ensure_ascii=True) + ";\n")`
3. **Aspect**: in `<copy>/index.html`, replace the frame size on `#root`. The text `data-width="1080" data-height="1920"`
   appears exactly once (regex `data-width="\d+" data-height="\d+"`, one match):

   | `aspect` | write | output size |
   | --- | --- | --- |
   | `9:16` | `data-width="1080" data-height="1920"` | 1080 x 1920 |
   | `16:9` | `data-width="1920" data-height="1080"` | 1920 x 1080 |
   | `1:1` | `data-width="1080" data-height="1080"` | 1080 x 1080 |

   The composition reads its aspect from this size and reflows (it never crops or pillarboxes).
4. **Render** (any working directory):
   ```bash
   npx -y hyperframes@0.8.159 render <copy> --output <job>/work/scenes/main.mp4 --quality high --fps 30 --strict --quiet
   ```
   Put the bundled FFmpeg first on `PATH` (`export PATH="<repo>/bin:$PATH"`). Exit code 0 means success.
   The output is an H.264 MP4 (yuv420p), exactly 15.000 s, 450 frames at 30 fps, **no audio track**, at the size in
   the table above. A 9:16 render takes about 30 s on an Apple M2.

Notes for renderers:
- `props.js` is the source of truth. HyperFrames variables (`--variables`, `--variables-file`, or the Studio variables
  panel) also work for `title`, `tagline`, `end_line` and `accent`; a variable wins only when its value differs from the
  declared default. Variables cannot change the frame size, so the aspect always goes through step 3.
- The page publishes what it fitted as `window.__magicSchool` (lines, font sizes, boxes, seal letter, candles) for tests.
- `sync.js` holds the picture sync points (one line, plain JSON): `trail_start` 3.2, `trail_end` 5.45, `burst` 5.5,
  `title_reveal` 6.5, `seal_stamp` 11.95. The composition times the trail, burst, title reveal and seal from it, and
  `tools/render_template.py` places the sound on the same points: whoosh peaking on the trail's fastest sweep
  (midpoint of trail_start and trail_end, 4.33 s), riser ending on the burst, ding and a music sparkle accent on the
  title reveal, impact on the seal stamp. Change a moment there and picture and sound move together.
- Same props and aspect give identical frames (checked by snapshotting twice: pixel-identical).

## Layout and safe zones

Text stays inside **y 0.10-0.78** of the height and **x 0.10-0.90** of the width in every aspect: the organic Reels /
Shorts / TikTok zone in `data/platforms.json` (profiles `reels`, `shorts`, `tiktok`, the default for template jobs).
`template.json` declares it as `"safe_zone": {"top": 0.1, "bottom": 0.22, "left": 0.1, "right": 0.1}`, and
`tools/render_template.py` warns when a job's profile is stricter. The paid-ads zone (`*_ad` profiles: y 0.14-0.65)
is **not** met: the end line sits at y 0.68 and the parchment and seal reach y 0.64, so an ad job gets that warning
(an intro of this length is not an ad format). Measured text boxes (default text, `window.__magicSchool`, fractions):

| Aspect | Title | Tagline | End line | Parchment | Seal |
| --- | --- | --- | --- | --- | --- |
| 9:16 | x 0.10-0.90, y 0.35-0.41 | y 0.51-0.55 | x 0.12-0.88, y 0.66-0.70 | y 0.47-0.60 | x 0.75-0.87, y 0.57-0.64 |
| 16:9 | x 0.27-0.73, y 0.21-0.33 | y 0.51-0.57 | x 0.34-0.67, y 0.72-0.78 (was 0.73-0.79 before 2026-12-16) | y 0.46-0.66 | y 0.60-0.72 |
| 1:1 | x 0.10-0.90, y 0.21-0.32 | y 0.46-0.51 | x 0.19-0.81, y 0.71-0.77 | y 0.41-0.60 | y 0.54-0.66 |

Positions come from the per-aspect table `LAYOUTS` in `src/magic-school.js` (fractions of W and H):

| Element | 9:16 (1080x1920) | 16:9 (1920x1080) | 1:1 (1080x1080) |
| --- | --- | --- | --- |
| Title centre y, fit width, size max / min | 0.38, 0.80, 150 / 60 px | 0.272, 0.62, 124 / 52 px | 0.265, 0.80, 118 / 48 px |
| Parchment top, height, width | 0.474, 0.13, 0.80 | 0.455, 0.20, 0.45 | 0.405, 0.19, 0.72 |
| Tagline fit width, size max / min | 0.64, 58 / 30 px | 0.40, 56 / 28 px | 0.58, 50 / 26 px |
| End line centre y, fit width, size max / min | 0.68, 0.76, 78 / 34 px | 0.745, 0.56, 60 / 28 px | 0.74, 0.74, 60 / 28 px |

The castle, candles and moon reflow too: the castle is scaled per aspect and sits low, candles are placed by a seeded
search that keeps them clear of the text boxes, the parchment rollers, the moon and the end line's full-width band
(a candle beside the end line reads as a stray bar), and never lets candles on different depths overlap. When a depth
comes up short (1:1 with a two-line title), a second seeded pass adds candles that may stand in a text zone during
the candle beat and fade out before that zone's text needs it (title zone 5.7-6.2 s, parchment and end line zones
8.5-9.0 s), so beat 2 keeps its depth in every aspect.

### Measured text fitting

After `document.fonts.load(...)` resolves for the bundled fonts, each field is measured with canvas `measureText` in
its real font, weight and letter spacing. The fitter tries one line and every two-line split at a space, gives each the
largest size that fits the box width, the box height and the size cap, and keeps the best (two lines only when they are
clearly larger, which also balances the split). It then re-measures and shrinks until the widest line fits. Text is
never cut or ellipsised and never leaves its box. The same routine runs for every aspect; the boxes come from the table.

## Checking it

Work on a prepared copy (steps 1-3), then from inside it:

```bash
npx -y hyperframes@0.8.159 lint
npx -y hyperframes@0.8.159 check --json
npx -y hyperframes@0.8.159 snapshot --at 1.0,3.5,5.0,6.5,8.5,10.5,12.0,14.0 --no-end --describe false -o <dir>
```

Always pass `--describe false` to `snapshot`: otherwise it sends frames to a cloud vision model when a Gemini key is set.
Current state: lint 0 errors / 0 warnings; check passes (runtime, layout, contrast); a black-frame detector
(`blackdetect=d=0.03:pix_th=0.10`) fires only on the last frames of the fade; night frames average about 56-80 luma
(limited range), clearly deep blue rather than black.

## Preview assets

Made from `output/final.mp4` of a default 9:16 job rendered with `tools/render_template.py` (`F` below), with the
bundled FFmpeg first on `PATH`. All three are small and muted, and are the only rendered files committed:

```bash
# preview.mp4: 540x960, 6.000 s, no audio. Source 6.7-12.7 s (title forming, parchment, ink, seal), and the last
# 0.5 s crossfades into source 6.2-6.7 s, so the clip loops seamlessly back to its first frame.
ffmpeg -y -ss 6.7 -t 6 -i F -ss 6.2 -t 0.5 -i F -filter_complex \
  "[0:v]scale=540:-2,fps=30,settb=AVTB[a];[1:v]scale=540:-2,fps=30,settb=AVTB[b];[a][b]xfade=transition=fade:duration=0.5:offset=5.5,format=yuv420p[v]" \
  -map "[v]" -an -c:v libx264 -crf 22 -preset slow -movflags +faststart preview.mp4
# poster.jpg: 540x960, the finished title card at 12.3 s
ffmpeg -y -ss 12.3 -i F -frames:v 1 -vf scale=540:-2 -q:v 4 poster.jpg
# strip.jpg: 1216x540, four frames side by side at 540 px tall: night castle (1.0 s), candles and wand trail (5.0 s),
# title card (12.3 s), end line (14.0 s)
ffmpeg -y -ss 1.0 -i F -ss 5.0 -i F -ss 12.3 -i F -ss 14.0 -i F -filter_complex \
  "[0:v]trim=end_frame=1,scale=-2:540[a];[1:v]trim=end_frame=1,scale=-2:540[b];[2:v]trim=end_frame=1,scale=-2:540[c];[3:v]trim=end_frame=1,scale=-2:540[d];[a][b][c][d]hstack=inputs=4" \
  -frames:v 1 -q:v 4 strip.jpg
```

Re-make all three whenever the look changes.

## Credits and licences

- **Cinzel Decorative** (Bold, Black) - Copyright 2012 Natanael Gama, with Reserved Font Name "Cinzel". SIL Open Font
  License 1.1, `fonts/cinzel-decorative/OFL.txt`.
- **IM FELL English** (Roman, Italic) - Copyright 2007 Igino Marini, with Reserved Font Name "IM FELL English".
  SIL Open Font License 1.1, `fonts/im-fell-english/OFL.txt`.
- **Cinzel** (variable weight) - Copyright 2020 The Cinzel Project Authors. SIL Open Font License 1.1,
  `fonts/cinzel/OFL.txt`.
- Fonts were downloaded once from the google/fonts GitHub repository (`ofl/cinzeldecorative`, `ofl/imfellenglish`,
  `ofl/cinzel`) and are unmodified (`Cinzel[wght].ttf` is saved as `Cinzel-VariableFont_wght.ttf`).
- **GSAP 3.14.2** (`vendor/gsap.min.js`, unmodified) - Copyright 2008-2025 GreenSock, standard "no charge" licence,
  https://gsap.com/standard-license (see `vendor/GSAP-LICENSE.txt`).

## Original design

The castle, scene and motion are original and drawn in code. The template uses no film, book or game names, logos,
crests, characters, spells, house colours, lettering or recognisable shots. Keep it that way when editing: no franchise
names in defaults or tags, no crests or four-colour house sets, no owls carrying letters, no lightning-bolt lettering.
