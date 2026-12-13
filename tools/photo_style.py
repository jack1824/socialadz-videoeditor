#!/usr/bin/env python3
"""Apply a photo look (from plan/photo_plan.json) to a batch of images.

Same grade as video: the reference LUT is applied with ffmpeg lut3d, then
OpenCV uint8 adjustments (exposure, contrast, curves, warmth, saturation,
vignette, grain, sharpen), crop to aspect, optional background removal.

plan/photo_plan.json:
{
  "global": {"lut": "analysis/grade.cube", "lut_strength": 0.85, "exposure": 0.0, "contrast": 1.0,
             "saturation": 1.0, "warmth": 0, "tint": 0, "shadows": 0, "highlights": 0, "fade": 0,
             "vignette": 0.0, "grain": 0, "sharpen": 0.0, "crop": "4:5", "crop_focus": [0.5, 0.5],
             "max_side": 2160, "format": "jpg", "quality": 92, "remove_bg": false},
  "images": [{"src": "input/a.jpg", "overrides": {"exposure": 0.2}}],   # optional, default = every image in input/
  "output_dir": "output"
}

Usage:
  python3 tools/photo_style.py --job JOB [--preview]   # --preview: first image only + before/after sheet
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import contact_sheet, die, list_media, need, ok  # noqa: E402


def curve_lut(p: dict) -> np.ndarray:
    x = np.arange(256, dtype=np.float32) / 255.0
    y = x * (2.0 ** float(p.get("exposure", 0)))
    c = float(p.get("contrast", 1.0))
    y = (y - 0.5) * c + 0.5
    sh, hl = float(p.get("shadows", 0)), float(p.get("highlights", 0))  # -1..1
    y = y + sh * 0.25 * (1 - y) ** 3 * 4 * y      # lift/crush lows
    y = y + hl * 0.25 * y ** 3 * 4 * (1 - y)      # boost/recover highs
    fade = float(p.get("fade", 0))                # 0..0.3 lifted blacks (matte look)
    y = fade + y * (1 - fade)
    return np.clip(y * 255.0, 0, 255).astype(np.uint8)


def crop_aspect(img: np.ndarray, aspect: str | None, focus) -> np.ndarray:
    if not aspect or aspect == "original":
        return img
    a, b = (float(v) for v in aspect.split(":"))
    target = a / b
    h, w = img.shape[:2]
    fx, fy = (focus or [0.5, 0.5])
    if w / h > target:
        nw = int(h * target)
        x = int((w - nw) * fx)
        return img[:, x:x + nw]
    nh = int(w / target)
    y = int((h - nh) * fy)
    return img[y:y + nh, :]


def apply_lut3d(img: np.ndarray, cube: Path, strength: float, tmp: Path) -> np.ndarray:
    src, dst = tmp / "in.png", tmp / "out.png"
    cv2.imwrite(str(src), img)
    r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vf", f"lut3d=file='{cube.resolve().as_posix()}'", str(dst)],
                       capture_output=True, text=True)
    if r.returncode != 0:
        die("lut3d failed: " + r.stderr[-500:])
    g = cv2.imread(str(dst))
    return g if strength >= 0.999 else cv2.addWeighted(g, strength, img, 1 - strength, 0)


def process(img: np.ndarray, p: dict, job: Path, tmp: Path) -> np.ndarray:
    img = crop_aspect(img, p.get("crop"), p.get("crop_focus"))
    ms = int(p.get("max_side", 0) or 0)
    if ms and max(img.shape[:2]) > ms:
        s = ms / max(img.shape[:2])
        img = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    if p.get("lut"):
        cube = Path(p["lut"]) if Path(p["lut"]).is_absolute() else job / p["lut"]
        if cube.exists():
            img = apply_lut3d(img, cube, float(p.get("lut_strength", 1.0)), tmp)
    img = cv2.LUT(img, curve_lut(p))
    warm, tint = float(p.get("warmth", 0)), float(p.get("tint", 0))  # -1..1
    if warm or tint:
        b, g, r = cv2.split(img)
        r = cv2.add(r, int(18 * warm)) if warm > 0 else cv2.subtract(r, int(-18 * warm))
        b = cv2.subtract(b, int(18 * warm)) if warm > 0 else cv2.add(b, int(-18 * warm))
        g = cv2.add(g, int(12 * tint)) if tint > 0 else cv2.subtract(g, int(-12 * tint))
        img = cv2.merge([b, g, r])
    sat = float(p.get("saturation", 1.0))
    if abs(sat - 1) > 1e-3:
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        hsv[..., 1] = cv2.convertScaleAbs(hsv[..., 1], alpha=sat)
        img = cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)
    sh = float(p.get("sharpen", 0))
    if sh > 0:
        blur = cv2.GaussianBlur(img, (0, 0), 1.2)
        img = cv2.addWeighted(img, 1 + sh, blur, -sh, 0)
    v = float(p.get("vignette", 0))  # 0..1
    if v > 0:
        h, w = img.shape[:2]
        k = cv2.getGaussianKernel(w, w * 0.6) @ cv2.getGaussianKernel(h, h * 0.6).T
        mask = (k.T / k.max())
        mask = (1 - v) + v * mask
        img = cv2.convertScaleAbs(img.astype(np.float32) * mask[..., None])
    gr = int(p.get("grain", 0))  # 0..30
    if gr > 0:
        noise = np.zeros(img.shape[:2], np.int16)
        cv2.randn(noise, 0, gr)
        img = cv2.add(img.astype(np.int16), cv2.merge([noise] * 3), dtype=cv2.CV_16S)
        img = np.clip(img, 0, 255).astype(np.uint8)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", required=True)
    ap.add_argument("--plan", default=None)
    ap.add_argument("--preview", action="store_true")
    a = ap.parse_args()
    need("ffmpeg")
    job = Path(a.job).resolve()
    pp = Path(a.plan) if a.plan else job / "plan" / "photo_plan.json"
    if not pp.exists():
        die(f"plan not found: {pp}")
    plan = json.loads(pp.read_text())
    g = plan.get("global", {})
    items = plan.get("images") or [{"src": str(p.relative_to(job))} for p in list_media(job / "input", kinds=("image",))]
    if not items:
        die("no images to process")
    if a.preview:
        items = items[:1]
    outdir = job / (plan.get("output_dir") or "output")
    if a.preview:
        outdir = job / "work" / "preview"
    outdir.mkdir(parents=True, exist_ok=True)
    done = []
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        for it in items:
            src = job / it["src"] if not Path(it["src"]).is_absolute() else Path(it["src"])
            img = cv2.imread(str(src), cv2.IMREAD_COLOR)
            if img is None:
                continue
            p = {**g, **(it.get("overrides") or {})}
            res = process(img, p, job, tmp)
            fmt = p.get("format", "jpg").lower()
            out = outdir / f"{src.stem}_styled.{ 'png' if p.get('remove_bg') else fmt}"
            if p.get("remove_bg"):
                try:
                    from rembg import remove  # type: ignore
                    from PIL import Image
                    rgba = remove(Image.fromarray(cv2.cvtColor(res, cv2.COLOR_BGR2RGB)))
                    rgba.save(out)
                except Exception as e:
                    die(f"remove_bg needs 'pip install rembg' ({e})")
            elif fmt in ("jpg", "jpeg"):
                cv2.imwrite(str(out), res, [cv2.IMWRITE_JPEG_QUALITY, int(p.get("quality", 92))])
            else:
                cv2.imwrite(str(out), res)
            done.append((src, out))
    sheet = None
    if done:
        pairs = []
        labels = []
        for s, o in done[:12]:
            pairs += [s, o]
            labels += [f"before {s.name[:18]}", "after"]
        sheet = contact_sheet(pairs, outdir / "before_after.jpg", cols=4 if len(pairs) >= 4 else len(pairs), cell_w=360, labels=labels)
    ok(outputs=[str(o) for _, o in done], sheet=sheet, preview=a.preview)


if __name__ == "__main__":
    main()
