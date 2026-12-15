#!/usr/bin/env python3
"""Named colour looks for jobs without a reference: build a .cube 3D LUT from data/looks.json.

Each look is StyleForge's own parameter set (lift/gamma/gain per channel, a contrast curve on luma, saturation),
baked with numpy into a 33-point LUT that render_edl applies with ffmpeg `lut3d`, exactly like a reference LUT
from make_lut.py. No third-party LUT files.

Usage:
  python3 tools/make_look.py --list
  python3 tools/make_look.py --job JOB --look "cool steel"            # JOB/analysis/grade.cube + look_preview.jpg
  python3 tools/make_look.py --look cool-steel --out JOB/analysis/grade.cube \
      [--strength 0.8] [--source JOB/input --preview JOB/analysis/look_preview.jpg]
  python3 tools/make_look.py --sheet JOB/analysis/looks_sheet.jpg --source JOB/input   # every look on one frame

The JSON result carries `plan_patch` = {"grade": {...}, "look": {...}} to merge into plan/edit_plan.json.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import IMAGE_EXT, VIDEO_EXT, contact_sheet, die, extract_frames, list_media, media_info, need, ok, run  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
LOOKS_FILE = ROOT / "data" / "looks.json"
LUMA = np.array([0.2126, 0.7152, 0.0722])  # Rec.709


# ---------------------------------------------------------------- looks data
def load_looks(path: Path = LOOKS_FILE) -> dict:
    data = json.loads(Path(path).read_text())
    looks = data.get("looks") or {}
    for key, lk in looks.items():
        problems = validate(lk)
        if problems:
            raise ValueError(f"look '{key}' in {path}: " + "; ".join(problems))
    return data


def validate(lk: dict) -> list[str]:
    errs = []
    for k in ("lift", "gamma", "gain"):
        v = lk.get(k)
        if not (isinstance(v, list) and len(v) == 3 and all(isinstance(x, (int, float)) for x in v)):
            errs.append(f"{k} must be [R, G, B] numbers")
    if not errs:
        if any(abs(x) > 0.25 for x in lk["lift"]):
            errs.append("lift must be within -0.25..0.25")
        if any(not 0.3 <= x <= 3.0 for x in lk["gamma"]):
            errs.append("gamma must be within 0.3..3")
        if any(not 0.3 <= x <= 2.0 for x in lk["gain"]):
            errs.append("gain must be within 0.3..2")
    if not 0.5 <= float(lk.get("contrast", 1.0)) <= 2.0:
        errs.append("contrast must be within 0.5..2")
    if not 0.1 <= float(lk.get("pivot", 0.45)) <= 0.9:
        errs.append("pivot must be within 0.1..0.9")
    if not 0.0 <= float(lk.get("saturation", 1.0)) <= 2.0:
        errs.append("saturation must be within 0..2")
    return errs


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower().replace("&", " and ")).strip("-")


def resolve(name: str, looks: dict) -> str:
    """Look key from a key, a title or a loose spelling ('cool steel', 'Teal & warm', 'black_white')."""
    want = _norm(name)
    for key, lk in looks.items():
        if want in (_norm(key), _norm(lk.get("title", ""))):
            return key
    squash = want.replace("-and-", "-").replace("-", "")
    for key, lk in looks.items():
        if squash in (_norm(key).replace("-", ""), _norm(lk.get("title", "")).replace("-and-", "-").replace("-", "")):
            return key
    raise KeyError(f"unknown look '{name}'. Known: {', '.join(looks)}")


# ---------------------------------------------------------------- grading maths
def _s_curve_k(c: float, p: float) -> float:
    """tanh steepness whose endpoint-preserving S-curve has slope c at pivot p (c > 1)."""
    lo, hi = 1e-4, 60.0
    for _ in range(80):
        k = (lo + hi) / 2
        slope = k / (np.tanh(k * (1 - p)) + np.tanh(k * p))
        lo, hi = (k, hi) if slope < c else (lo, k)
    return (lo + hi) / 2


def contrast_curve(y: np.ndarray, c: float, p: float) -> np.ndarray:
    if abs(c - 1.0) < 1e-6:
        return y
    if c < 1.0:  # matte: flatten toward the pivot (lifts blacks, lowers whites)
        return p + (y - p) * c
    k = _s_curve_k(c, p)
    a, b = np.tanh(-k * p), np.tanh(k * (1 - p))
    return (np.tanh(k * (y - p)) - a) / (b - a)


def apply_look(rgb: np.ndarray, lk: dict, strength: float = 1.0) -> np.ndarray:
    """rgb: float array [..., 3] in 0..1 (display sRGB). Returns the graded array, same shape."""
    x = np.clip(np.asarray(rgb, dtype=np.float64), 0, 1)
    lift, gamma, gain = (np.array(lk[k], dtype=np.float64) for k in ("lift", "gamma", "gain"))
    y = np.clip(gain * x + lift * (1 - x), 0, 1) ** (1.0 / gamma)
    lum = y @ LUMA
    y = y + (contrast_curve(lum, float(lk.get("contrast", 1.0)), float(lk.get("pivot", 0.45))) - lum)[..., None]
    y = np.clip(y, 0, 1)
    lum = (y @ LUMA)[..., None]
    y = np.clip(lum + (y - lum) * float(lk.get("saturation", 1.0)), 0, 1)
    s = float(np.clip(strength, 0, 1))
    return x + s * (y - x)


def build_lut(lk: dict, size: int = 33, strength: float = 1.0) -> np.ndarray:
    """(size^3, 3) table in .cube order: red changes fastest, then green, then blue."""
    g = np.linspace(0, 1, size)
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")
    return apply_look(np.stack([r, gg, b], -1).reshape(-1, 3), lk, strength)


def write_cube(path: Path, lut: np.ndarray, size: int, title: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        f.write(f'TITLE "{title}"\nLUT_3D_SIZE {size}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n')
        for row in lut:
            f.write(f"{row[0]:.6f} {row[1]:.6f} {row[2]:.6f}\n")


def read_cube(path: Path) -> tuple[int, np.ndarray]:
    size, rows = 0, []
    for line in Path(path).read_text().splitlines():
        t = line.strip()
        if t.startswith("LUT_3D_SIZE"):
            size = int(t.split()[1])
        elif t and (t[0].isdigit() or t[0] in "-."):
            rows.append([float(v) for v in t.split()])
    return size, np.array(rows)


# ---------------------------------------------------------------- previews
def pick_frame(source: Path, tmp: Path) -> Path:
    """A representative still from an image, a video (middle frame) or a folder (first video, else first image)."""
    if source.is_dir():
        items = list_media(source, kinds=("video", "image"))
        vids = [p for p in items if p.suffix.lower() in VIDEO_EXT]
        source = vids[0] if vids else (items[0] if items else source)
    ext = source.suffix.lower()
    if ext in IMAGE_EXT and source.is_file():
        return source
    if ext in VIDEO_EXT and source.is_file():
        d = float(media_info(source).get("duration") or 0)
        got = extract_frames(source, tmp, [d * 0.5], width=720, prefix="src")
        if got:
            return got[0]
    die(f"no usable frame in {source}")


def grade_still(frame: Path, cube: Path, out: Path):
    run(["ffmpeg", "-y", "-v", "error", "-i", str(frame), "-vf", f"lut3d=file='{cube.as_posix()}'", "-q:v", "2", str(out)])


def preview(frame: Path, cube: Path, out: Path, label: str):
    import cv2
    with tempfile.TemporaryDirectory() as td:
        graded = Path(td) / "g.jpg"
        grade_still(frame, cube, graded)
        h = 640
        tiles = []
        for p, text in ((frame, "original"), (graded, label)):
            im = cv2.imread(str(p))
            im = cv2.resize(im, (int(im.shape[1] * h / im.shape[0]), h), interpolation=cv2.INTER_AREA)
            cv2.rectangle(im, (0, 0), (im.shape[1], 30), (0, 0, 0), -1)
            cv2.putText(im, text, (8, 21), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 1, cv2.LINE_AA)
            tiles.append(im)
        out.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(out), cv2.hconcat(tiles), [cv2.IMWRITE_JPEG_QUALITY, 88])


def sheet(frame: Path, data: dict, keys: list[str], out: Path, size: int, tmp: Path) -> dict:
    stills, labels = [frame], ["original"]
    for key in keys:
        lk = data["looks"][key]
        cube = tmp / f"{key}.cube"
        write_cube(cube, build_lut(lk, size), size, lk.get("title", key))
        g = tmp / f"{key}.jpg"
        grade_still(frame, cube, g)
        stills.append(g)
        labels.append(lk.get("title", key))
    out.parent.mkdir(parents=True, exist_ok=True)
    return {"sheet": contact_sheet(stills, out, cols=4, cell_w=270, labels=labels), "looks": keys}


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--list", action="store_true", help="print the named looks")
    ap.add_argument("--look", help="look name, e.g. 'cool steel' (see --list)")
    ap.add_argument("--job", help="job folder: defaults --out to analysis/grade.cube, --source to input/, "
                                  "--preview to analysis/look_preview.jpg")
    ap.add_argument("--out", help="output .cube path")
    ap.add_argument("--strength", type=float, default=1.0, help="0..1 blend of the look with the untouched image")
    ap.add_argument("--size", type=int, default=33)
    ap.add_argument("--source", help="image, video or folder to preview on")
    ap.add_argument("--preview", help="original | graded JPEG for --look")
    ap.add_argument("--sheet", help="contact sheet JPEG with every look (or --looks) on one --source frame")
    ap.add_argument("--looks", help="comma-separated subset for --sheet")
    ap.add_argument("--looks-file", default=str(LOOKS_FILE))
    a = ap.parse_args()
    try:
        data = load_looks(Path(a.looks_file))
    except (OSError, ValueError) as e:
        die(f"cannot read looks: {e}")
    looks = data["looks"]

    if a.list:
        ok(default=data.get("default"), looks=[{"name": k, "title": v.get("title", k), "description": v.get("description", ""),
                                                "good_for": v.get("good_for", []), "plan_look": v.get("plan_look", {})}
                                               for k, v in looks.items()])
        return

    job = Path(a.job).resolve() if a.job else None
    source = Path(a.source) if a.source else (job / "input" if job else None)
    if not 2 <= a.size <= 65:
        die("--size must be 2..65")

    if a.sheet:
        need("ffmpeg")
        if not source or not source.exists():
            die("--sheet needs --source (or --job with an input/ folder)")
        try:
            keys = [resolve(n, looks) for n in a.looks.split(",")] if a.looks else list(looks)
        except KeyError as e:
            die(str(e.args[0]))
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            res = sheet(pick_frame(source, tmp), data, keys, Path(a.sheet), a.size, tmp)
        ok(**res)
        return

    if not a.look:
        die("give --list, --look NAME or --sheet OUT")
    try:
        key = resolve(a.look, looks)
    except KeyError as e:
        die(str(e.args[0]))
    lk = looks[key]
    out = Path(a.out) if a.out else (job / "analysis" / "grade.cube" if job else None)
    if out is None:
        die("give --out (or --job)")
    strength = float(np.clip(a.strength, 0, 1))
    write_cube(out, build_lut(lk, a.size, strength), a.size, f"StyleForge look: {lk.get('title', key)}")
    prev = Path(a.preview) if a.preview else None
    if prev is None and job and source and source.exists() and list_media(source, kinds=("video", "image")):
        prev = job / "analysis" / "look_preview.jpg"  # default preview only when the job has a frame to show
    if prev is not None:
        need("ffmpeg")
        if not source or not source.exists():
            die("--preview needs --source (or --job with an input/ folder)")
        with tempfile.TemporaryDirectory() as td:
            preview(pick_frame(source, Path(td)), out, prev, f"{lk.get('title', key)} ({strength:g})")
    lut_ref = str(out)
    if job:
        try:
            lut_ref = out.resolve().relative_to(job).as_posix()
        except ValueError:
            pass
    plan_look = dict(lk.get("plan_look") or {})
    ok(lut=str(out), look=key, title=lk.get("title", key), strength=strength, plan_look=plan_look,
       plan_patch={"grade": {"lut": lut_ref, "preset": key, "strength": strength}, "look": plan_look},
       preview=str(prev) if prev else None)


if __name__ == "__main__":
    main()
