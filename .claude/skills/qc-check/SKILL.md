---
name: qc-check
description: Measure a finished render against its plan and the reference (size, fps, duration, loudness, black frames, silence, pacing ratio, colour distance) with tools/qc.py. Use after rendering.
---

# QC a render

```bash
<python> tools/qc.py --job <job> [--output output/final.mp4]
```
Writes `<job>/qc/qc_report.json` and `<job>/qc/output_contact_sheet.jpg`.

Read the numbers
- `issues` (hard): wrong size/fps, duration ≠ timeline, loudness more than 2.5 LU from target, black frames, pacing ratio outside 0.6–1.6.
- `compare_to_reference.mean_shot_ratio_out_vs_ref`: 1.0 = same pace. >1.2 slower than the reference.
- `delta_E_means`: average colour distance; <6 close, 6–12 noticeable, >12 different look (fine if the footage content differs a lot, e.g. reference is outdoors and footage indoors — judge visually).
- `saturation_ratio`, `contrast_ratio`: ~0.85–1.15 is a match.
- `long_silences_s`: fine for intentional pauses; bad if the reference is wall-to-wall audio.

Then compare `qc/output_contact_sheet.jpg` with `analysis/ref_contact_sheet.jpg` visually: framing, text placement,
caption look, energy. Numbers alone never decide PASS.
