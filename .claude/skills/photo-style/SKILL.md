---
name: photo-style
description: Apply a reference photo look to a batch of images with plan/photo_plan.json and tools/photo_style.py (LUT, curves, warmth, saturation, grain, vignette, crop, optional background removal). Use for photo editing jobs.
---

# Photo look

`<job>/plan/photo_plan.json` (paths inside are relative to the job folder):
```json
{
  "global": {"lut": "analysis/grade.cube", "lut_strength": 0.85,
             "exposure": 0.0, "contrast": 1.05, "shadows": 0.0, "highlights": 0.0, "fade": 0.04,
             "warmth": 0.2, "tint": 0.0, "saturation": 1.05,
             "vignette": 0.25, "grain": 5, "sharpen": 0.3,
             "crop": "4:5", "crop_focus": [0.5, 0.45], "max_side": 2160,
             "format": "jpg", "quality": 92, "remove_bg": false, "remove_bg_model": "isnet-general-use"},
  "images": [{"src": "input/IMG_01.jpg", "overrides": {"exposure": 0.3, "crop_focus": [0.4, 0.4]}}],
  "output_dir": "output"
}
```
Ranges: exposure in stops (−2..2); contrast 0.7..1.4; shadows/highlights −1..1 (positive lifts); fade 0..0.3
(matte blacks); warmth/tint −1..1; saturation 0..2; vignette 0..1; grain 0..30; sharpen 0..1;
crop `"original"`, `"1:1"`, `"4:5"`, `"9:16"`, `"16:9"`, `"3:2"`. Omit `images` to process every image in `input/`.
`remove_bg: true` writes a transparent PNG with rembg (`pip install "rembg>=2.0.60,<3"`); `remove_bg_model` picks a
model with a commercial-use licence from `BG_MODELS` in tools/photo_style.py (default isnet-general-use; never rembg's
own default, whose model is paid for commercial use).

Commands (from the repo root; `<job>` = job folder):
```bash
<python> tools/photo_style.py --job <job> --preview   # first image only → <job>/work/preview/before_after.jpg
<python> tools/photo_style.py --job <job>             # all images → <job>/output/*_styled.jpg + before_after.jpg
```
For generative edits the tools can't do (replace a background, relight, remove objects), use a ComfyUI MCP
server if the user has one configured (see README); otherwise say it's out of scope.
