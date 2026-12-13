---
name: color-match
description: Build a .cube 3D LUT that matches the user's footage or photos to a reference colour look, preview it on a still, and tune strength. Use for any colour grade / look matching.
---

# Match the reference colour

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
