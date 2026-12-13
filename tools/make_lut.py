#!/usr/bin/env python3
"""Build a .cube 3D LUT that moves your footage's colour toward a reference look.

Method: statistical colour transfer in CIELAB (Reinhard-style mean/std
matching per channel, ratios clamped for safety), baked into a 33^3 LUT so the
same grade applies identically to every frame via ffmpeg `lut3d` - for video
and photos alike.

Usage:
  python3 tools/make_lut.py --reference JOB/analysis/ref_frames --source JOB/input \
      --out JOB/analysis/grade.cube --strength 0.8 --preview JOB/analysis/grade_preview.jpg
"""
from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import (IMAGE_EXT, VIDEO_EXT, extract_frames, list_media, media_info, need, ok, run,  # noqa: E402
                    srgb_to_lab, lab_to_srgb)


def gather_frames(src: Path, tmp: Path, per_video: int = 12) -> list[Path]:
    paths: list[Path] = []
    items = list_media(src, kinds=("video", "image")) if src.is_dir() else [src]
    for i, p in enumerate(items):
        ext = p.suffix.lower()
        if ext in IMAGE_EXT:
            paths.append(p)
        elif ext in VIDEO_EXT:
            d = media_info(p).get("duration", 0) or 0
            if d <= 0:
                continue
            ts = list(np.linspace(d * 0.05, d * 0.95, per_video))
            paths += extract_frames(p, tmp / f"v{i}", ts, width=480)
    return paths


def lab_pixels(paths: list[Path], max_side: int = 256) -> np.ndarray:
    import cv2
    pix = []
    for p in paths:
        im = cv2.imread(str(p))
        if im is None:
            continue
        s = max_side / max(im.shape[:2])
        if s < 1:
            im = cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
        pix.append(cv2.cvtColor(im, cv2.COLOR_BGR2RGB).reshape(-1, 3))
    if not pix:
        raise SystemExit("no readable frames")
    rgb = np.concatenate(pix).astype(np.float32) / 255.0
    return srgb_to_lab(rgb)


def build_lut(src_lab, ref_lab, size: int, strength: float, luma_strength: float, sat_boost: float) -> np.ndarray:
    mu_s, sd_s = src_lab.mean(0), src_lab.std(0) + 1e-6
    mu_r, sd_r = ref_lab.mean(0), ref_lab.std(0) + 1e-6
    ratio = np.clip(sd_r / sd_s, 0.5, 2.0)
    g = np.linspace(0, 1, size)
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")  # blue slowest, red fastest (cube order)
    rgb = np.stack([r, gg, b], -1).reshape(-1, 3)
    lab = srgb_to_lab(rgb)
    tgt = (lab - mu_s) * ratio + mu_r
    w = np.array([luma_strength, strength, strength])
    out = lab + w * (tgt - lab)
    if sat_boost != 1.0:
        out[:, 1:] *= sat_boost
    return lab_to_srgb(out)


def write_cube(path: Path, lut: np.ndarray, size: int, title: str):
    with open(path, "w") as f:
        f.write(f'TITLE "{title}"\nLUT_3D_SIZE {size}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n')
        for row in lut:
            f.write(f"{row[0]:.6f} {row[1]:.6f} {row[2]:.6f}\n")


def preview(src_frame: Path, ref_frame: Path | None, cube: Path, out: Path):
    import cv2
    with tempfile.TemporaryDirectory() as td:
        graded = Path(td) / "g.jpg"
        run(["ffmpeg", "-y", "-v", "error", "-i", str(src_frame), "-vf", f"lut3d=file='{cube.as_posix()}'", "-q:v", "2", str(graded)])
        a, b = cv2.imread(str(src_frame)), cv2.imread(str(graded))
        tiles = [a, b]
        if ref_frame is not None:
            c = cv2.imread(str(ref_frame))
            if c is not None:
                tiles.append(c)
        h = 360
        tiles = [cv2.resize(t, (int(t.shape[1] * h / t.shape[0]), h)) for t in tiles if t is not None]
        for t, label in zip(tiles, ["original", "graded", "reference"]):
            cv2.putText(t, label, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2, cv2.LINE_AA)
        cv2.imwrite(str(out), cv2.hconcat(tiles), [cv2.IMWRITE_JPEG_QUALITY, 88])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reference", required=True, help="reference video, image or folder")
    ap.add_argument("--source", required=True, help="your footage/photo, or folder")
    ap.add_argument("--out", required=True, help="output .cube path")
    ap.add_argument("--strength", type=float, default=0.8, help="0..1 colour (a/b) transfer strength")
    ap.add_argument("--luma-strength", type=float, default=None, help="0..1 brightness/contrast transfer (default 0.7*strength)")
    ap.add_argument("--saturation", type=float, default=1.0, help="extra chroma multiplier after transfer")
    ap.add_argument("--size", type=int, default=33)
    ap.add_argument("--preview", default=None, help="write original|graded|reference comparison JPEG here")
    a = ap.parse_args()
    need("ffmpeg")
    ls = a.luma_strength if a.luma_strength is not None else 0.7 * a.strength
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        ref_frames = gather_frames(Path(a.reference), tmp / "ref")
        src_frames = gather_frames(Path(a.source), tmp / "src")
        if not ref_frames or not src_frames:
            raise SystemExit("could not read reference or source frames")
        lut = build_lut(lab_pixels(src_frames), lab_pixels(ref_frames), a.size, a.strength, ls, a.saturation)
        out = Path(a.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        write_cube(out, lut, a.size, "StyleForge reference match")
        if a.preview:
            preview(src_frames[len(src_frames) // 2], ref_frames[len(ref_frames) // 2], out, Path(a.preview))
    ok(lut=str(out), strength=a.strength, luma_strength=ls, preview=a.preview)


if __name__ == "__main__":
    main()
