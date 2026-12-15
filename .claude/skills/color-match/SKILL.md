---
name: color-match
description: Build a .cube 3D LUT that matches the user's footage or photos to a reference colour look, or pick a named look preset when there is no reference (tools/make_look.py), preview it on a still, and tune strength. Use for any colour grade / look matching.
---

# Colour: reference match or named look

Two ways to get `analysis/grade.cube`. Never write a LUT by hand (no numpy/Python one-liners, no hand-typed .cube):
one of these two tools always does it.

## A. No reference: pick a named look (tools/make_look.py)

```bash
<python> tools/make_look.py --list                                   # names, descriptions, good_for, plan_look
<python> tools/make_look.py --sheet <job>/analysis/looks_sheet.jpg --source <job>/input   # every look on one frame
<python> tools/make_look.py --job <job> --look "cool steel"          # writes analysis/grade.cube + analysis/look_preview.jpg
```

| Look (`--look`) | Feel | Good for |
|---|---|---|
| `clean` (default) | neutral, a touch of contrast and colour | talking head, product, brand ads, mixed footage |
| `warm-film` | warm highlights, lifted warm blacks, muted colour (+ grain) | lifestyle, food, cafe, travel, sunset |
| `cool-steel` | cold blue-grey, firm contrast, restrained colour | gym, sport, fitness, tech, night city |
| `teal-warm` | teal shadows against warm highlights and skin | cinematic, outdoor, action, promo |
| `moody-low-key` | dark mids, deep shadows, muted colour (+ vignette) | drama, night, luxury; needs well-exposed footage |
| `bright-airy` | lifted, light, soft matte, pastel | beauty, wellness, home, daylight interiors |
| `black-white` | neutral monochrome, firm S-curve (+ grain) | documentary, portrait, mixed lighting |

How to choose: match the brief's mood and the footage (look at `analysis/footage/*_sheet.jpg` or the looks sheet). Dark,
mixed-light phone footage: prefer `clean`, `cool-steel` or `black-white`; avoid `moody-low-key` and `bright-airy`
(they crush or haze dark footage). Unsure: `clean`.

Then copy the JSON result's `plan_patch` into the plan:
`plan.grade = {"lut": "analysis/grade.cube", "preset": "<look>", "strength": 1}` and merge `plan_patch.look` into
`plan.look` (it only sets vignette/grain/sharpen; contrast and saturation stay 1 because the LUT holds them).
Read `analysis/look_preview.jpg` (original | graded). Too strong: rebuild with `--strength 0.6`-`0.8`.
The looks are StyleForge's own parameter sets in `data/looks.json` (lift/gamma/gain per channel, contrast curve, saturation);
add a new look there rather than inventing a LUT in a job.

## B. With a reference: match it (tools/make_lut.py)

```bash
<python> tools/make_lut.py --reference <job>/analysis/ref_frames --source <job>/input \
  --out <job>/analysis/grade.cube --strength 0.8 --preview <job>/analysis/grade_preview.jpg
```
- `--reference`: folder of reference frames/photos, a reference image, or the reference video.
- `--source`: the user's footage/photos (folder or file). Stats are pooled across all of them.
- `--strength` (0..1): colour (a*/b*) transfer. `--luma-strength` (default 0.7×strength): brightness/contrast transfer.
- `--saturation` (e.g. 1.1): extra chroma after the transfer.
- Preview = original | graded | reference side by side. Read it.

Tuning guide
- Skin too orange/green or colours "poster-like" → lower `--strength` to 0.5–0.6.
- Blacks crushed / too dark → lower `--luma-strength` to 0.3–0.4.
- Look right but flat → keep LUT, add `look.contrast` 1.05–1.12 in the plan (applied after the LUT).
- Reference is black & white → `--saturation 0` and `look.saturation: 0`.
- Very different scenes in the user's footage (day + night) → build per-scene LUTs (`grade_day.cube`, `grade_night.cube`)
  only if the result is clearly wrong; otherwise one LUT keeps the edit consistent like the reference.

The same `.cube` is used for video (`plan.grade.lut`, applied with ffmpeg `lut3d`) and photos (`photo_plan.global.lut`).
External `.cube` LUTs from the user (in `input/`) can be used directly instead.
