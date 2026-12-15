#!/usr/bin/env python3
"""DEV / FALLBACK ONLY - not for Claude job sessions. Sound passes pick CC0 sounds from library/sfx with
tools/sfx_library.py (--list, --copy NAME --job JOB), which also writes the job's rights.json entry.
Remaining users: tools/render_template.py (template renders keep this kit so their output stays byte-reproducible),
development and tests.

Synthesises a small SFX kit from maths (no licence questions).
Writes WAV files: whoosh, whoosh_short, pop, click, impact, riser, swell_down, ding, glitch.

Usage:
  python3 tools/make_sfx.py --out /tmp/sfx [--only whoosh,pop]
"""
from __future__ import annotations

import argparse
import sys
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import ok  # noqa: E402

SR = 48000
rng = np.random.default_rng(7)


def env(n, a=0.01, r=0.2, curve=2.0):
    t = np.linspace(0, 1, n)
    e = np.minimum(1, t / max(a, 1e-4)) * (1 - t) ** curve
    return e


def lowpass_sweep(x, f0, f1):
    """One-pole low-pass whose cutoff sweeps f0->f1 (Hz)."""
    out = np.empty_like(x)
    fc = np.geomspace(f0, f1, len(x))
    a = np.exp(-2 * np.pi * fc / SR)
    y = 0.0
    for i, v in enumerate(x):
        y = (1 - a[i]) * v + a[i] * y
        out[i] = y
    return out


def norm(x, peak=0.89):
    return x / (np.abs(x).max() + 1e-9) * peak


def whoosh(d=0.55):
    n = int(SR * d)
    noise = rng.standard_normal(n)
    up = lowpass_sweep(noise, 300, 6000)
    e = np.sin(np.linspace(0, np.pi, n)) ** 2
    return norm(up * e)


def pop():
    n = int(SR * 0.09)
    t = np.arange(n) / SR
    f = 900 * np.exp(-t * 35) + 180
    return norm(np.sin(2 * np.pi * np.cumsum(f) / SR) * env(n, 0.002, curve=3))


def click():
    n = int(SR * 0.03)
    return norm(rng.standard_normal(n) * env(n, 0.0005, curve=8), 0.7)


def impact():
    n = int(SR * 0.9)
    t = np.arange(n) / SR
    f = 120 * np.exp(-t * 6) + 38
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * env(n, 0.003, curve=2.5)
    crack = lowpass_sweep(rng.standard_normal(n), 5000, 400) * env(n, 0.001, curve=12)
    return norm(body + 0.5 * crack)


def riser(d=2.0):
    n = int(SR * d)
    t = np.arange(n) / SR
    f = np.geomspace(180, 1400, n)
    tone = np.sin(2 * np.pi * np.cumsum(f) / SR)
    noise = lowpass_sweep(rng.standard_normal(n), 400, 9000)
    e = (t / d) ** 2
    return norm((0.5 * tone + noise) * e)


def swell_down(d=1.2):
    return norm(riser(d)[::-1])


def ding():
    n = int(SR * 1.2)
    t = np.arange(n) / SR
    x = sum(np.sin(2 * np.pi * f * t) * np.exp(-t * k) for f, k in ((1320, 3), (2640, 5), (3960, 8)))
    return norm(x * env(n, 0.002, curve=0.5))


def glitch():
    n = int(SR * 0.25)
    x = np.sign(np.sin(2 * np.pi * 60 * np.arange(n) / SR)) * rng.standard_normal(n) * 0.6
    gate = (rng.random(n // 600 + 1) > 0.4).repeat(600)[:n]
    return norm(x * gate * env(n, 0.001, curve=1))


KIT = {"whoosh": whoosh, "whoosh_short": lambda: whoosh(0.3), "pop": pop, "click": click, "impact": impact,
       "riser": riser, "swell_down": swell_down, "ding": ding, "glitch": glitch}


def write(path: Path, x):
    x16 = (np.clip(x, -1, 1) * 32767).astype(np.int16)
    st = np.repeat(x16[:, None], 2, axis=1)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(st.tobytes())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    names = [n for n in a.only.split(",") if n] or list(KIT)
    files = []
    for n in names:
        if n not in KIT:
            continue
        p = out / f"{n}.wav"
        write(p, KIT[n]())
        files.append(str(p))
    ok(files=files, note="dev/fallback kit: sound passes in jobs use tools/sfx_library.py (CC0 library + rights.json)")


if __name__ == "__main__":
    main()
