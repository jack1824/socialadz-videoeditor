#!/usr/bin/env python3
"""Person mask video for text-behind-subject: Apple Vision person segmentation through PyObjC, on this Mac, no model
download, no rembg (its default model is paid for commercial use) and no non-commercial models.

Writes a grey mask video the length of the media (white = person), FFV1 in .mkv, at --scale of the media size.
Only frames inside --ranges are segmented (the rest is black), and every range must be under MAX_RANGE seconds:
segmentation costs about a fifth of a second per frame on this Mac (see the render-adv lane log for the timing).

render_edl.py calls it for texts[] / overlays[] with "behind_subject": true and puts those elements between the
picture and the person (alphamerge + overlay).

Usage:
  python3 tools/subject_mask.py --media work/assembled.mp4 --ranges 1.0-3.5,8-9 --out work/masks/subject.mkv
      [--scale 0.5] [--quality fast|balanced|accurate]
  python3 tools/subject_mask.py --clip input/talk.mov --in 2 --out 6 --mask-out mask.mkv     (one source range)
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import check_ff_popen, die, media_info, ok, popen_ff  # noqa: E402

MAX_RANGE = 5.0  # seconds per range until timing on more Macs is known
QUALITY = {"fast": 2, "balanced": 1, "accurate": 0}  # VNGeneratePersonSegmentationRequestQualityLevel values
ONE_COMPONENT_8 = 1278226488  # kCVPixelFormatType_OneComponent8 ('L008')


def vision_available() -> bool:
    try:
        import Quartz  # noqa: F401
        import Vision  # noqa: F401
        return True
    except Exception:
        return False


class Segmenter:
    def __init__(self, quality: str = "balanced"):
        import Vision
        self.req = Vision.VNGeneratePersonSegmentationRequest.alloc().initWithCompletionHandler_(None)
        self.req.setQualityLevel_(QUALITY.get(quality, 1))
        self.req.setOutputPixelFormat_(ONE_COMPONENT_8)

    def __call__(self, frame: np.ndarray, out_w: int, out_h: int) -> np.ndarray:
        """Person mask (uint8, out_h x out_w) of one BGRA frame."""
        import cv2
        import Quartz
        import Vision
        from Foundation import NSDictionary
        sys.path.insert(0, str(Path(__file__).parent))
        from find_subject import _cgimage
        h = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(_cgimage(frame), NSDictionary.dictionary())
        h.performRequests_error_([self.req], None)
        res = self.req.results() or []
        if not res:
            return np.zeros((out_h, out_w), np.uint8)
        pb = res[0].pixelBuffer()
        Quartz.CVPixelBufferLockBaseAddress(pb, 1)
        try:
            w, hh = Quartz.CVPixelBufferGetWidth(pb), Quartz.CVPixelBufferGetHeight(pb)
            bpr = Quartz.CVPixelBufferGetBytesPerRow(pb)
            a = np.frombuffer(Quartz.CVPixelBufferGetBaseAddress(pb).as_buffer(bpr * hh), np.uint8).reshape(hh, bpr)[:, :w]
            a = a.copy()
        finally:
            Quartz.CVPixelBufferUnlockBaseAddress(pb, 1)
        return cv2.resize(a, (out_w, out_h), interpolation=cv2.INTER_LINEAR)


def parse_ranges(text: str) -> list[tuple[float, float]]:
    out = []
    for part in [p for p in (text or "").split(",") if p.strip()]:
        a, b = (float(x) for x in part.split("-"))
        if b <= a:
            raise ValueError(f"range {part}: end before start")
        if b - a > MAX_RANGE + 1e-6:
            raise ValueError(f"range {part} is {b - a:.1f} s; masks are limited to {MAX_RANGE:g} s per range")
        out.append((a, b))
    return sorted(out)


def decode(media: Path, a: float, b: float, w: int, h: int):
    """BGRA frames of [a, b) at w x h, in order."""
    p = popen_ff(["ffmpeg", "-v", "error", "-ss", f"{a:.3f}", "-t", f"{b - a:.3f}", "-i", str(media), "-an",
                  "-vf", f"scale={w}:{h}", "-pix_fmt", "bgra", "-f", "rawvideo", "-"], stdout=subprocess.PIPE,
                 stderr=subprocess.DEVNULL, max_seconds=b - a + 5)
    n = w * h * 4
    try:
        while True:
            buf = p.stdout.read(n)
            if len(buf) < n:
                break
            yield np.frombuffer(buf, np.uint8).reshape(h, w, 4)
    finally:  # the caller may stop early (range end): stop the decoder quietly
        p.stdout.close()
        p.terminate()
        p.wait()
        check_ff_popen(p)


def make_mask(media: Path, ranges: list[tuple[float, float]], out: Path, scale: float = 0.5,
              quality: str = "balanced", seg_width: int = 540) -> dict:
    """Full-length grey mask video of `media`: segmented inside ranges, black elsewhere."""
    if not vision_available():
        die("Apple Vision is not available (pip install pyobjc-framework-Vision==13.1; macOS only)")
    info = media_info(media)
    W, H, fps, dur = int(info["width"]), int(info["height"]), float(info.get("fps") or 30), float(info.get("duration") or 0)
    mw, mh = max(2, int(round(W * scale / 2)) * 2), max(2, int(round(H * scale / 2)) * 2)
    sw = min(seg_width, W)
    sh = int(round(sw * H / W / 2)) * 2
    seg = Segmenter(quality)
    out.parent.mkdir(parents=True, exist_ok=True)
    enc = popen_ff(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{mw}x{mh}",
                    "-r", f"{fps:.6f}", "-i", "-", "-c:v", "ffv1", "-pix_fmt", "gray", str(out)],
                   stdin=subprocess.PIPE, max_seconds=dur + 5)

    def put(buf: bytes):
        try:
            enc.stdin.write(buf)
        except BrokenPipeError:  # the encoder died (or the FFmpeg guard stopped it)
            enc.wait()
            check_ff_popen(enc)
            die("writing the mask video failed (the encoder stopped early)")

    total = int(round(dur * fps))
    black = np.zeros((mh, mw), np.uint8).tobytes()
    segmented, seg_time = 0, 0.0
    n = 0
    for a, b in ranges:
        first, last = int(np.ceil(a * fps - 1e-6)), min(int(np.ceil(b * fps - 1e-6)), total)
        while n < first and n < total:
            put(black)
            n += 1
        for f in decode(media, first / fps, last / fps, sw, sh):
            if n >= last:
                break
            t0 = time.time()
            m = seg(f, mw, mh)
            seg_time += time.time() - t0
            segmented += 1
            put(m.tobytes())
            n += 1
        while n < last:  # decoder ended early: hold black
            put(black)
            n += 1
    while n < total:
        put(black)
        n += 1
    enc.stdin.close()
    enc.wait()
    check_ff_popen(enc)
    if enc.returncode != 0:
        die("writing the mask video failed")
    return {"mask": str(out), "frames": total, "segmented_frames": segmented, "size": [mw, mh], "quality": quality,
            "segment_width": sw, "segment_s": round(seg_time, 2),
            "ms_per_frame": round(1000 * seg_time / segmented, 1) if segmented else None,
            "seconds_per_video_second": round(seg_time / max(segmented / fps, 1e-6), 2) if segmented else None}


def main():
    ap = argparse.ArgumentParser(description="Person mask video with Apple Vision (opt-in, local).")
    ap.add_argument("--media", help="the cut (work/assembled.mp4) or any video")
    ap.add_argument("--ranges", default="", help="comma-separated a-b seconds to segment (each under 5 s)")
    ap.add_argument("--out", dest="mask_out_alias", default=None, help="mask video path (.mkv)")
    ap.add_argument("--clip", help="a source clip; use --in/--out-time and --mask-out")
    ap.add_argument("--in", dest="t_in", type=float, default=0.0)
    ap.add_argument("--out-time", dest="t_out", type=float, default=None)
    ap.add_argument("--mask-out", default=None)
    ap.add_argument("--scale", type=float, default=0.5)
    ap.add_argument("--quality", choices=list(QUALITY), default="balanced")
    ap.add_argument("--segment-width", type=int, default=540, help="frame width Vision sees (px)")
    a = ap.parse_args()
    try:
        if a.clip:
            end = a.t_out if a.t_out is not None else float(media_info(a.clip).get("duration") or 0)
            ranges = parse_ranges(f"{a.t_in}-{end}")
            out = Path(a.mask_out or Path(a.clip).with_suffix(".mask.mkv"))
            ok(**make_mask(Path(a.clip), ranges, out, a.scale, a.quality, a.segment_width))
            return
        if not a.media or not a.mask_out_alias:
            die("give --media, --ranges and --out (or --clip ... --mask-out)")
        ok(**make_mask(Path(a.media), parse_ranges(a.ranges), Path(a.mask_out_alias), a.scale, a.quality,
                       a.segment_width))
    except ValueError as e:
        die(str(e))


if __name__ == "__main__":
    main()
