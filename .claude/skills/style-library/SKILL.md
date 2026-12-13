---
name: style-library
description: Save a job's analysed style (style_profile.json, grade.cube, metrics) as a named preset in styles/, or load a saved preset into a new job so it can be reused without a reference link. Use when the user says save/reuse/apply "my style" or a named style.
---

# Style presets

A preset is a folder `styles/<name>/` containing `style_profile.json`, `style_profile.md`, `metrics.json`,
`grade.cube` (optional) and `ref_contact_sheet.jpg`.

Save from a finished job (from the repo root):
```bash
mkdir -p styles/<name> && cp workspace/jobs/<id>/analysis/{style_profile.json,style_profile.md,metrics.json,ref_contact_sheet.jpg} styles/<name>/ \
  && cp workspace/jobs/<id>/analysis/grade.cube styles/<name>/ 2>/dev/null || true
```
The UI's "Save style" button does the same.

Load into a job: copy those files into the job's `analysis/` folder. A preset's `grade.cube` was built for the
footage of the job it came from; for very different footage rebuild it with `make_lut.py` using
`--reference styles/<name>/ref_contact_sheet.jpg` (or keep it if the preview looks right).
Use kebab-case names (`my-reels-v1`, `client-cafe`).
