#!/usr/bin/env python3
"""Where is the subject? Per clip: one focus point for a static shot, or a smoothed path when the subject moves.

Apple Vision only (through PyObjC: pyobjc-framework-Vision, macOS 14 here), on the user's Mac, no model download:
each sampled frame (every 3rd frame, 480 px) is checked for faces (VNDetectFaceRectanglesRequest), else people
(VNDetectHumanRectanglesRequest), else the most salient object (VNGenerateObjectnessBasedSaliencyImageRequest).
The largest hit gives the subject centre. If the centre moves less than 5% of the frame, the clip gets ONE focus point
(the median: no drift); otherwise a smoothed path (exponential, alpha 0.15, run forward and backward so it
does not lag), simplified to keyframes.

Output (JSON on stdout; --job writes analysis/subjects.json):
  subject: {x, y}              median subject centre, fractions of the source frame (0,0 = top-left)
  static: true|false
  focus_x / focus_y            the same point as render_edl's crop position for --width x --height output (static)
  focus_path: [{t, x, y}]      moving subject: t = SOURCE seconds, x/y = subject centre fractions (render_edl crops
                               so the subject stays centred where the frame allows)
  detectors: counts per frame of face / human / saliency / none;  timing_s, frames

Usage:
  python3 tools/find_subject.py --clip input/talk.mov [--in 2.0 --out 9.5] [--width 1080 --height 1920]
  python3 tools/find_subject.py --job JOB [--write-plan] [--all]
    --job: every plan clip whose source aspect differs from the output (or all with --all); --write-plan sets
    focus_x/focus_y (static) or focus_path (moving) on those clips in plan/edit_plan.json (a backup is kept).
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import IMAGE_EXT, die, media_info, ok, write_json  # noqa: E402

SAMPLE_WIDTH = 480
STEP = 3              # every 3rd frame
STATIC_MOVE = 0.05    # subject moving less than this (fraction of the frame) -> one focus point
FACE_SHARE = 0.3      # use faces when they are found in at least this share of the sampled frames
EMA_ALPHA = 0.15
SIMPLIFY = 0.01       # keyframe tolerance (fraction of the frame)
MAX_KEYS = 40


def vision_available() -> bool:
    try:
        import Quartz  # noqa: F401
        import Vision  # noqa: F401
        return True
    except Exception:
        return False


def _cgimage(frame: np.ndarray):
    import Quartz
    h, w = frame.shape[:2]
    data = frame.tobytes()
    prov = Quartz.CGDataProviderCreateWithData(None, data, len(data), None)
    info = Quartz.kCGBitmapByteOrder32Little | Quartz.kCGImageAlphaNoneSkipFirst
    return Quartz.CGImageCreate(w, h, 8, 32, w * 4, Quartz.CGColorSpaceCreateDeviceRGB(), info, prov, None, False,
                                Quartz.kCGRenderingIntentDefault)


def detect(frame: np.ndarray) -> dict:
    """Subject centres (x, y from the top-left, fractions) of one BGRA frame per detector that found something:
    {"face": (x, y), "human": (x, y), "saliency": (x, y)} (largest box of each)."""
    import Vision
    from Foundation import NSDictionary
    handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(_cgimage(frame), NSDictionary.dictionary())
    face = Vision.VNDetectFaceRectanglesRequest.alloc().init()
    human = Vision.VNDetectHumanRectanglesRequest.alloc().init()
    # objectness saliency: boxes around the objects; attention saliency is a centre-biased heat map (a disc at x 0.80
    # came back at 0.60 from it, at 0.805 from objectness)
    sal = Vision.VNGenerateObjectnessBasedSaliencyImageRequest.alloc().init()
    handler.performRequests_error_([face, human, sal], None)

    def largest(objs):
        best = None
        for o in objs or []:
            b = o.boundingBox()
            area = b.size.width * b.size.height
            if best is None or area > best[0]:
                best = (area, b.origin.x + b.size.width / 2, 1 - (b.origin.y + b.size.height / 2))
        return best

    out = {}
    for kind, objs in (("face", face.results()), ("human", human.results()),
                       ("saliency", [o for r in (sal.results() or []) for o in (r.salientObjects() or [])])):
        hit = largest(objs)
        if hit:
            out[kind] = (float(hit[1]), float(hit[2]))
    return out


def sample_frames(src: Path, t0: float, t1: float | None, fps: float, width: int = SAMPLE_WIDTH, step: int = STEP):
    """Every `step`-th frame of [t0, t1) as BGRA at `width` px, with their source times."""
    is_img = src.suffix.lower() in IMAGE_EXT
    info = media_info(src)
    w, h = info.get("width") or 1, info.get("height") or 1
    H = int(round(width * h / w / 2) * 2)
    cmd = ["ffmpeg", "-v", "error"] + ([] if is_img else ["-ss", f"{t0:.3f}"]) + ["-i", str(src)]
    if t1 is not None and not is_img:
        cmd += ["-t", f"{max(t1 - t0, 0.05):.3f}"]
    vf = f"scale={width}:{H}" if is_img else f"select='not(mod(n,{step}))',scale={width}:{H}"
    cmd += ["-vf", vf, "-fps_mode", "passthrough", "-frames:v", "1" if is_img else "100000",
            "-pix_fmt", "bgra", "-f", "rawvideo", "-"]
    p = subprocess.run(cmd, capture_output=True)
    n = len(p.stdout) // (width * H * 4)
    frames = np.frombuffer(p.stdout[: n * width * H * 4], np.uint8).reshape(n, H, width, 4)
    times = [t0 + k * step / (fps or 30) for k in range(n)]
    return times, frames


def simplify(pts: list[tuple[float, float, float]], eps: float) -> list[tuple[float, float, float]]:
    """Ramer-Douglas-Peucker on (t, x, y): keep the points the path needs within eps (frame fractions)."""
    if len(pts) <= 2:
        return pts
    t0, x0, y0 = pts[0]
    t1, x1, y1 = pts[-1]
    worst, k = -1.0, 0
    for i in range(1, len(pts) - 1):
        t, x, y = pts[i]
        f = (t - t0) / (t1 - t0) if t1 > t0 else 0
        d = max(abs(x - (x0 + f * (x1 - x0))), abs(y - (y0 + f * (y1 - y0))))
        if d > worst:
            worst, k = d, i
    if worst <= eps:
        return [pts[0], pts[-1]]
    return simplify(pts[: k + 1], eps)[:-1] + simplify(pts[k:], eps)


def focus_for(x: float, y: float, sw: int, sh: int, W: int, H: int) -> tuple[float, float]:
    """render_edl's focus_x/focus_y that centres source point (x, y) in a W x H cover-scaled crop."""
    s = max(W / sw, H / sh)
    iw, ih = sw * s, sh * s
    fx = (x * iw - W / 2) / (iw - W) if iw - W > 1 else 0.5
    fy = (y * ih - H / 2) / (ih - H) if ih - H > 1 else 0.5
    return round(min(max(fx, 0.0), 1.0), 4), round(min(max(fy, 0.0), 1.0), 4)


def analyse(src: Path, t0: float = 0.0, t1: float | None = None, W: int = 1080, H: int = 1920) -> dict:
    if not vision_available():
        die("Apple Vision is not available (pip install pyobjc-framework-Vision==13.1; macOS only)")
    info = media_info(src)
    fps = float(info.get("fps") or 30)
    started = time.time()
    times, frames = sample_frames(src, t0, t1, fps)
    per = [(t, detect(f)) for t, f in zip(times, frames)]
    counts = {k: sum(1 for _, d in per if k in d) for k in ("face", "human", "saliency")}
    counts["none"] = sum(1 for _, d in per if not d)
    # ONE detector per clip, so the point does not jump between a face and a body centre: faces when they are found
    # in at least FACE_SHARE of the frames, else the detector that found something most often
    kind = "face" if counts["face"] >= FACE_SHARE * max(len(per), 1) else \
        max(("human", "saliency", "face"), key=lambda k: counts[k])
    hits = [(t, d[kind][0], d[kind][1]) for t, d in per if kind in d]
    took = round(time.time() - started, 2)
    res = {"src": str(src), "in": t0, "out": t1, "frames": len(frames), "detectors": counts, "used": kind,
           "timing_s": took, "source_size": [info.get("width"), info.get("height")]}
    if not hits:
        res.update(static=True, subject=None, note="no subject found: keep the centre or choose by eye")
        return res
    xs, ys = np.array([h[1] for h in hits]), np.array([h[2] for h in hits])
    mx, my = float(np.median(xs)), float(np.median(ys))
    sw0, sh0 = info.get("width") or 1, info.get("height") or 1
    # only the axis the crop can move along counts (landscape -> vertical: x; vertical -> landscape: y); robust
    # spread (5th-95th percentile) so one stray detection does not make a static shot "moving"
    axes = [xs] if sw0 / sh0 > W / H + 0.01 else [ys] if sw0 / sh0 < W / H - 0.01 else [xs, ys]
    move = float(max(np.percentile(a, 95) - np.percentile(a, 5) for a in axes)) / 2
    res["subject"] = {"x": round(mx, 4), "y": round(my, 4)}
    res["movement"] = round(move, 3)
    sw, sh = info.get("width") or 1, info.get("height") or 1
    if move < STATIC_MOVE or len(hits) < 3:
        fx, fy = focus_for(mx, my, sw, sh, W, H)
        res.update(static=True, focus_x=fx, focus_y=fy)
        return res
    def ema(vals):
        out, e = [], vals[0]
        for v in vals:
            e += EMA_ALPHA * (v - e)
            out.append(e)
        return out

    # exponential moving average forward, then backward over the result: a calm camera with no lag behind the
    # subject (a forward-only EMA trails a walking subject by about half a second)
    def zero_lag(vals):  # padded with point-reflected copies at both ends (as filtfilt does): no lag at the ends
        n = len(vals)
        pad = min(n - 1, int(3 / EMA_ALPHA))
        ext = [2 * vals[0] - v for v in vals[pad:0:-1]] + vals + [2 * vals[-1] - v for v in vals[-2:-pad - 2:-1]]
        return ema(ema(ext)[::-1])[::-1][pad:pad + n]

    sx = zero_lag([h[1] for h in hits])
    sy = zero_lag([h[2] for h in hits])
    sm = [(round(h[0], 3), x, y) for h, x, y in zip(hits, sx, sy)]
    keys = simplify(sm, SIMPLIFY)
    while len(keys) > MAX_KEYS:
        keys = keys[::2] + ([keys[-1]] if len(keys) % 2 == 0 else [])
    res.update(static=False, focus_path=[{"t": t, "x": round(x, 4), "y": round(y, 4)} for t, x, y in keys])
    return res


def main():
    ap = argparse.ArgumentParser(description="Find the subject per clip with Apple Vision (opt-in, local).")
    ap.add_argument("--clip")
    ap.add_argument("--in", dest="t_in", type=float, default=0.0)
    ap.add_argument("--out", dest="t_out", type=float, default=None)
    ap.add_argument("--width", type=int, default=1080, help="output width for focus_x/focus_y")
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--job")
    ap.add_argument("--all", action="store_true", help="--job: every clip, not only those whose aspect differs")
    ap.add_argument("--write-plan", action="store_true", help="--job: write focus_x/focus_y or focus_path into the plan")
    a = ap.parse_args()
    if a.clip:
        ok(**analyse(Path(a.clip), a.t_in, a.t_out, a.width, a.height))
        return
    if not a.job:
        die("give --clip or --job")
    job = Path(a.job).resolve()
    pp = job / "plan" / "edit_plan.json"
    try:
        plan = json.loads(pp.read_text())
    except (OSError, json.JSONDecodeError) as e:
        die(f"cannot read {pp}: {e}")
    o = plan.get("output") or {}
    W, H = int(o.get("width") or 1080), int(o.get("height") or 1920)
    out, written, t_all = [], 0, time.time()
    for i, c in enumerate(plan.get("clips") or []):
        src = job / c["src"]
        if not src.exists():
            continue
        mi = media_info(src)
        sw, sh = mi.get("width") or 0, mi.get("height") or 0
        if not (sw and sh) or (not a.all and abs(sw / sh - W / H) < 0.02):
            continue
        is_img = src.suffix.lower() in IMAGE_EXT
        r = analyse(src, 0.0 if is_img else float(c.get("in", 0)), None if is_img else float(c.get("out", 0)), W, H)
        r["clip"] = i
        out.append(r)
        if a.write_plan and r.get("subject"):
            c.pop("focus_path", None)
            if r.get("static"):
                c["focus_x"], c["focus_y"] = r["focus_x"], r["focus_y"]
            else:
                c["focus_path"] = r["focus_path"]
            c["focus_from"] = "find_subject"
            written += 1
    doc = {"version": 1, "output": [W, H], "clips": out, "timing_s": round(time.time() - t_all, 2)}
    write_json(job / "analysis" / "subjects.json", doc)
    if a.write_plan and written:
        shutil.copy(pp, pp.with_suffix(".before_subjects.json"))
        write_json(pp, plan)
    ok(subjects=str(job / "analysis" / "subjects.json"), clips=len(out), written=written, timing_s=doc["timing_s"])


if __name__ == "__main__":
    main()
