#!/usr/bin/env python3
"""Waveform peaks for the studio timeline (cached JSON).

Usage:
  python3 tools/peaks.py --media JOB/work/assembled.mp4 --out JOB/work/peaks/assembled.json [--per-second 50]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import media_seconds_cap, need, ok, run_ff, write_json  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--media", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--per-second", type=int, default=50)
    a = ap.parse_args()
    need("ffmpeg")
    sr = 8000
    raw = run_ff(["ffmpeg", "-v", "error", "-i", a.media, "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"],
                 capture_output=True, max_seconds=media_seconds_cap(a.media)).stdout
    x = np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0
    hop = max(1, sr // a.per_second)
    n = len(x) // hop
    if n == 0:
        write_json(a.out, {"duration": 0, "per_second": a.per_second, "peaks": []})
        return ok(out=a.out, peaks=0)
    p = np.abs(x[: n * hop]).reshape(n, hop).max(axis=1)
    p = p / (p.max() + 1e-9)
    write_json(a.out, {"duration": round(len(x) / sr, 3), "per_second": a.per_second, "peaks": [round(float(v), 3) for v in p]})
    ok(out=a.out, peaks=int(n))


if __name__ == "__main__":
    main()
