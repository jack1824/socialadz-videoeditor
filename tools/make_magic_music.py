#!/usr/bin/env python3
"""Synthesise an original, calm, cinematic "magic school" intro cue (numpy only, seeded).

Usage:
  python3 tools/make_magic_music.py --out JOB/work/music/magic_intro.wav [--seed 7] [--duration 15.0] [--sr 48000]
                                    [--accent-times 6.5,...]

--accent-times (optional): comma-separated seconds on the output timeline (not scaled by --duration). Each one gets a
short glassy sparkle flourish (a quick three-note pickup that lands on the time, then a few fading twinkles and a
breath of high air), e.g. on the moment a title lights up. Without it the cue is exactly as before.

Output: stereo 24-bit PCM WAV, true peak normalised to about -1.5 dBTP. The same arguments always give a
byte-identical file; the seed only changes small performance details (ensemble detune, vibrato, timing and
velocity humanising, sparkle placement, reverb texture), never the composition. Times below are for the
15 s reference; --duration stretches the whole timeline proportionally (note decays stay natural).

Timeline (15 s)
  0.0-5.5    string pad fades in; low strings swell (crescendo plus an opening filter) peaking at 5.5
  5.3-7.0    title reveal: a quick rising chime run lands on 5.5 with soft felt timpani, then a sparkle
             shimmer (glassy twinkles plus a breath of high air) decays by about 7.0
  7.0-12.5   progression continues; the dominant bar slows down (ritardando) into the resolution
  12.5       resolving D minor (add9) chord: top-down chime roll, low D, felt timpani
  13.0-14.95 tail fades out; the last 50 ms are digital silence

Sound effects are not part of this cue. tools/render_template.py places the make_sfx kit on the picture sync
points the template defines (templates/magic-school/sync.js), not on this chord map: the whoosh on the light
trail's fastest sweep (peak about 4.33 s), the riser ending on the sparkle burst at 5.5 s, the ding as the title
lights up at 6.5 s and the impact on the wax seal stamp at 11.95 s (inside the A7 bar, not on its downbeat at 11.0).
render_template.py also passes the title reveal (6.5 s) as an --accent-times sparkle.

Harmony: D minor, 4/4, quarter = 87.3 bpm (0.6875 s), dominant bar slowing to 80 bpm
  bar  time (s)        chord     roman  pad voicing        arpeggio voicing (low to high)
  1    0.000-2.750     Dm        i      D3 A3 D4 F4        D4 A4 F5 A5 D6
  2    2.750-5.500     Bb        VI     Bb2 F3 D4 F4       Bb3 F4 D5 Bb5 D6
  3    5.500-8.250     Fmaj7     III    F3 A3 C4 E4        F4 C5 G5 A5 C6
  4a   8.250-9.625     C         VII    C3 G3 C4 E4        C4 G4 E5 G5
  4b   9.625-11.000    Gm        iv     D3 G3 Bb3 D4       G4 Bb4 D5 Bb5
  5    11.000-12.500   A7        V7     C#3 G3 A3 E4       A4 E5 G5 C#6
  6    12.500-15.000   Dm(add9)  i      D3 A3 D4 F4 E5     roll D6 A5 F5 A4 D4, then a soft E6
  Bass (low strings): D2 Bb1 F2 C2 G2 A2 D2.
  Arpeggio figure: four-beat bars play a wave v0 v1 v2 v3 v4 v3 v2 v1 in even eighths (peak on beat 3);
  two-beat bars climb v0 v1 v2 v3. The peaks give the line D6 D6 C6, then G5 Bb5 C#6 resolving to D6, and
  the pad's inner voices move by step into the last chord (C#3 to D3, G3 to F3). The title chord is Fmaj7
  so the kit's 'ding' (E6, 1320 Hz) sits inside the harmony.

Why this is original (and does not resemble any well-known film theme)
  - Key of D minor, not E minor, and a duple 4/4 pulse in even eighths: no 3/4 or 3/8 waltz lilt anywhere.
  - There is no lead melody to quote. The motion is broken chords over a stock i-VI-III-VII then iv-V7-i
    progression, voiced and paced for this cue.
  - Every arpeggio starts on its chord root and climbs by fifths, sixths and thirds. The forbidden opening
    shape (rising perfect fourth, rising minor third, then a step down) never occurs: _contour_guard()
    scans the chime line and refuses to render if even the rising fourth plus minor third pair appears,
    and the random sparkles are re-drawn whenever they would form it.
  - The tone is a soft music-box tine under a warm low-pass and reverb, sitting under strings, not a
    celesta lead line.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sys
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import die, loudness_lufs, ok  # noqa: E402

REF_DUR = 15.0
BEAT = 0.6875  # seconds per quarter note (87.27 bpm)
TARGET_TP_DB = -1.5

# (name, roman, start s, end s, pad voicing, arpeggio voicing, bass) - MIDI numbers, times at 15 s
CHORDS = [
    ("Dm", "i", 0.0, 2.75, (50, 57, 62, 65), (62, 69, 77, 81, 86), 38),
    ("Bb", "VI", 2.75, 5.5, (46, 53, 62, 65), (58, 65, 74, 82, 86), 34),
    ("Fmaj7", "III", 5.5, 8.25, (53, 57, 60, 64), (65, 72, 79, 81, 84), 41),
    ("C", "VII", 8.25, 9.625, (48, 55, 60, 64), (60, 67, 76, 79), 36),
    ("Gm", "iv", 9.625, 11.0, (50, 55, 58, 62), (67, 70, 74, 82), 43),
    ("A7", "V7", 11.0, 12.5, (49, 55, 57, 64), (69, 76, 79, 85), 45),
    ("Dm(add9)", "i", 12.5, 15.0, (50, 57, 62, 65, 76), (86, 81, 77, 69, 62), 38),
]
SWELL_PEAK = 5.5
SHIMMER = (5.5, 7.0)
RESOLVE = 12.5
FADE_START = 13.0
TIMPANI = ((5.5, 41, 0.8), (12.5, 38, 1.0))  # time, midi, velocity
TITLE_RUN = (86, 89, 91, 93, 96, 100)  # D6 F6 G6 A6 C7 E7, a 0.23 s pickup whose top note lands on the title
SPARKLE_POOL = (88, 89, 91, 93, 96, 98, 100)  # E6 F6 G6 A6 C7 D7 E7
FINAL_BELL = (13.1, 88)  # E6, the add9 of the last chord

# chime partials: (frequency ratio, amplitude, decay multiplier)
BOX = ((1.0, 1.0, 1.0), (2.0, 0.22, 0.5), (3.0, 0.06, 0.3), (4.2, 0.03, 0.15))
GLASS = ((1.0, 1.0, 1.0), (2.0, 0.12, 0.45), (2.76, 0.05, 0.25))

LAYERS = ("pad", "bass", "swell", "arp", "timpani", "shimmer")


def mtof(m: float) -> float:
    return 440.0 * 2.0 ** ((m - 69) / 12.0)


# ---------- contour guard (keeps the line clear of a famous rising-fourth opening shape) ----------

def _has_forbidden(seq) -> bool:
    iv = np.diff(np.asarray(seq, dtype=int))
    return any(iv[i] == 5 and iv[i + 1] == 3 for i in range(len(iv) - 1))


def _contour_guard(seq, label: str):
    iv = np.diff(np.asarray(seq, dtype=int))
    if len(iv) and iv[0] == 5:
        die(f"{label}: line opens with a rising perfect fourth; refusing to render")
    if _has_forbidden(seq):
        die(f"{label}: rising fourth followed by rising minor third found; refusing to render")


# ---------- small DSP helpers ----------

def cos_ramp(n: int) -> np.ndarray:
    return 0.5 - 0.5 * np.cos(np.pi * np.linspace(0.0, 1.0, max(n, 1)))


def envelope(n: int, sr: int, attack: float, release_at: float | None, release: float) -> np.ndarray:
    """Raised-cosine attack, flat sustain, raised-cosine release starting at release_at (s)."""
    t = np.arange(n) / sr
    a = np.clip(t / max(attack, 1e-3), 0.0, 1.0)
    e = 0.5 - 0.5 * np.cos(np.pi * a)
    if release_at is not None:
        r = np.clip((t - release_at) / max(release, 1e-3), 0.0, 1.0)
        e = e * (0.5 + 0.5 * np.cos(np.pi * r))
    return e


def band_mask(f: np.ndarray, lo: float | None, hi: float | None, order: int = 2) -> np.ndarray:
    m = np.ones_like(f)
    if lo:
        r = (f / lo) ** order
        m *= r / np.sqrt(1.0 + r * r)
    if hi:
        m *= 1.0 / np.sqrt(1.0 + (f / hi) ** (2 * order))
    return m


def fft_filter(x: np.ndarray, sr: int, lo: float | None, hi: float | None, order: int = 2) -> np.ndarray:
    """Zero-phase band filter along the last axis (signals here start and end silent, so no wrap issues)."""
    n = x.shape[-1]
    f = np.fft.rfftfreq(n, 1.0 / sr)
    return np.fft.irfft(np.fft.rfft(x, axis=-1) * band_mask(f, lo, hi, order), n, axis=-1)


def additive(phase: np.ndarray, f0: float, sr: int, fc, rng, order: int = 4, tilt: float = 1.0,
             fmax: float = 6000.0) -> np.ndarray:
    """Band-limited saw-like tone (string body): harmonics 1/h^tilt through a smooth low-pass at fc.

    fc may be a number or a per-sample array (time-varying brightness). Output RMS is about 1/sqrt(2).
    """
    top = min(fmax, 0.45 * sr)
    hmax = max(1, int(top // f0))
    phs = rng.uniform(0.0, 2.0 * np.pi, hmax)
    # fade the last harmonics out smoothly instead of stopping at a hard ceiling
    taper = [1.0 if h * f0 < 0.6 * top else 0.5 + 0.5 * np.cos(np.pi * (h * f0 / top - 0.6) / 0.4)
             for h in range(1, hmax + 1)]
    x = np.zeros_like(phase)
    if np.isscalar(fc):
        amps = np.array([taper[h - 1] * h ** -tilt / np.sqrt(1.0 + (h * f0 / fc) ** order) for h in range(1, hmax + 1)])
        amps /= np.sqrt(np.sum(amps ** 2))
        for h in range(1, hmax + 1):
            x += amps[h - 1] * np.sin(h * phase + phs[h - 1])
        return x
    norm = np.zeros_like(phase)
    for h in range(1, hmax + 1):
        a = taper[h - 1] * h ** -tilt / np.sqrt(1.0 + (h * f0 / fc) ** order)
        x += a * np.sin(h * phase + phs[h - 1])
        norm += a * a
    return x / np.sqrt(norm)


class Mix:
    """Stereo dry bus plus a reverb send bus."""

    def __init__(self, n: int, sr: int):
        self.n, self.sr = n, sr
        self.dry = np.zeros((2, n))
        self.send = np.zeros((2, n))

    def add(self, start_s: float, x: np.ndarray, pan: float = 0.0, send: float = 0.0):
        if x.ndim == 1:
            th = (np.clip(pan, -1.0, 1.0) + 1.0) * np.pi / 4.0
            x = np.stack([np.cos(th) * x, np.sin(th) * x]) * np.sqrt(2.0)
        i0 = int(round(start_s * self.sr))
        a, b = max(i0, 0), min(i0 + x.shape[1], self.n)
        if b <= a:
            return
        seg = x[:, a - i0:b - i0]
        self.dry[:, a:b] += seg
        if send:
            self.send[:, a:b] += seg * send


# ---------- instruments ----------

def strings(mix: Mix, rng, t0, t1, midis, attack, release, level, gain_fn, end_s, send=0.25, fc=2200.0):
    """Soft string-ensemble pad: three detuned, gently vibrato'd desks per voice, spread in stereo.

    Three desks of unequal level (instead of two equal ones) keep the chorus beating shallow, also in mono.
    """
    sr = mix.sr
    seg_end = min(t1 + release, end_s)
    n = int((seg_end - t0) * sr)
    if n <= 0:
        return
    t = np.arange(n) / sr
    g = level * gain_fn(t0 + t) * envelope(n, sr, attack, t1 - t0 if t1 < end_s else None, release)
    vib_on = np.clip(t / 0.8, 0.0, 1.0)
    nv = len(midis)
    for i, m in enumerate(midis):
        f = mtof(m)
        base_pan = (i / (nv - 1) - 0.5) * 0.5 if nv > 1 else 0.0
        for side, amp in ((-1.0, 0.75), (0.0, 1.0), (1.0, 0.75)):
            fd = f * 2.0 ** ((side * 6.0 + rng.uniform(-1.5, 1.5)) / 1200.0)
            rate = rng.uniform(4.6, 5.6)
            inst = fd * (1.0 + 0.0016 * vib_on * np.sin(2 * np.pi * rate * t + rng.uniform(0, 2 * np.pi)))
            phase = 2 * np.pi * np.cumsum(inst) / sr
            x = additive(phase, fd, sr, fc, rng, fmax=5000.0) * g * amp
            mix.add(t0, x, pan=base_pan + 0.45 * side, send=send)


def low_strings(mix: Mix, rng, t0, t1, midi, attack, release, level, amp_fn, fc_fn, end_s, send=0.12):
    """Cello/bass section with time-varying brightness (used for the bass line and the swell)."""
    sr = mix.sr
    seg_end = min(t1 + release, end_s)
    n = int((seg_end - t0) * sr)
    if n <= 0:
        return
    t = np.arange(n) / sr
    ta = t0 + t
    g = level * amp_fn(ta) * envelope(n, sr, attack, t1 - t0 if t1 < end_s else None, release)
    fc = fc_fn(ta)
    vib_on = np.clip(t / 1.0, 0.0, 1.0)
    # a centred main section plus a quieter, slightly detuned desk for width (kept quiet so beating stays shallow)
    for cents, amp, pan in ((0.0, 1.0, 0.0), (1.5 + rng.uniform(-0.5, 0.5), 0.35, rng.choice((-0.5, 0.5)))):
        fd = mtof(midi) * 2.0 ** (cents / 1200.0)
        inst = fd * (1.0 + 0.0012 * vib_on * np.sin(2 * np.pi * rng.uniform(4.2, 5.0) * t + rng.uniform(0, 2 * np.pi)))
        phase = 2 * np.pi * np.cumsum(inst) / sr
        x = additive(phase, fd, sr, fc, rng, fmax=3000.0) * g * amp
        mix.add(t0, x, pan=float(pan), send=send)


def chime(mix: Mix, t, midi, vel, pan, partials=BOX, tau_scale=1.0, send=0.45, lp=4500.0):
    """Music-box tine: near-sine with a few quickly decaying upper partials, low-passed."""
    sr = mix.sr
    f = mtof(midi)
    tau = float(np.clip(1.5 * (523.25 / f) ** 0.4, 0.45, 2.4)) * tau_scale
    dur = min(5.0 * tau, 3.2)
    n = int(dur * sr)
    tt = np.arange(n) / sr
    x = np.zeros(n)
    for ratio, amp, dmul in partials:
        fp = f * ratio
        if fp >= 0.45 * sr:
            continue
        w = 1.0 / np.sqrt(1.0 + (fp / lp) ** 2)
        x += amp * w * np.sin(2 * np.pi * fp * tt) * np.exp(-tt / (tau * dmul))
    na = int(0.005 * sr)
    x[:na] *= cos_ramp(na)
    nr = int(0.08 * sr)
    x[-nr:] *= cos_ramp(nr)[::-1]
    mix.add(t, vel * x, pan=pan, send=send)


def felt_timpani(mix: Mix, rng, t, midi, vel, send=0.25):
    """Soft felt-mallet low drum: slight pitch settle, few partials, muffled thump."""
    sr = mix.sr
    f = mtof(midi)
    n = int(2.4 * sr)
    tt = np.arange(n) / sr
    ph = 2 * np.pi * np.cumsum(f * (1.0 + 0.035 * np.exp(-tt / 0.05))) / sr
    x = (np.sin(ph) * np.exp(-tt / 1.1) + 0.35 * np.sin(1.5 * ph) * np.exp(-tt / 0.6)
         + 0.18 * np.sin(2.0 * ph) * np.exp(-tt / 0.45) + 0.08 * np.sin(2.5 * ph) * np.exp(-tt / 0.3))
    thump = fft_filter(rng.standard_normal(n), sr, None, 350.0, order=4) * np.exp(-tt / 0.025)
    x += 0.6 * thump / (np.abs(thump).max() + 1e-9) * 0.5
    na = int(0.012 * sr)
    x[:na] *= cos_ramp(na)
    nr = int(0.2 * sr)
    x[-nr:] *= cos_ramp(nr)[::-1]
    mix.add(t, vel * x, pan=0.0, send=send)


# ---------- the score ----------

def arpeggio_events(k: float, rng) -> list[tuple[float, int, float]]:
    dyn_t = np.array([0.0, 2.75, 5.5, 8.25, 11.0, 12.5]) * k
    dyn_v = np.array([0.5, 0.62, 0.8, 0.78, 0.84, 0.92])
    raw = []
    for _name, _roman, t0, t1, _pad, arp, _bass in CHORDS[:-1]:
        pat = (0, 1, 2, 3, 4, 3, 2, 1) if len(arp) == 5 else (0, 1, 2, 3)
        step = (t1 - t0) / len(pat)
        for j, idx in enumerate(pat):
            acc = 1.0 if j == 0 else 0.9 if j == len(pat) // 2 else 0.8 if j % 2 == 0 else 0.68
            if idx == len(arp) - 1:
                acc += 0.08
            raw.append(((t0 + j * step) * k, arp[idx], acc))
    t_res = CHORDS[-1][2] * k
    for j, m in enumerate(CHORDS[-1][5]):  # top-down roll on the resolution
        raw.append((t_res + 0.065 * j, m, 0.8 - 0.05 * j))
    raw.append((FINAL_BELL[0] * k, FINAL_BELL[1], 0.55))
    _contour_guard([m for _, m, _ in raw], "chime line")
    out = []
    for i, (t, m, acc) in enumerate(raw):
        jit = 0.0 if i == 0 else float(np.clip(rng.normal(0.0, 0.004), -0.008, 0.008))
        vel = acc * float(np.interp(t, dyn_t, dyn_v)) * float(1.0 + np.clip(rng.normal(0.0, 0.05), -0.1, 0.1))
        out.append((max(t + jit, 0.0), m, vel))
    return out


def sparkle_events(k: float, rng) -> list[tuple[float, int, float, float]]:
    t0, t1 = SHIMMER[0] * k, SHIMMER[1] * k
    ev = []
    nrun = len(TITLE_RUN)
    for i, m in enumerate(TITLE_RUN):  # quick rising run whose top note lands on the title downbeat
        ev.append((t0 - 0.045 * (nrun - 1) + 0.045 * i, m, 0.45 + 0.4 * i / (nrun - 1), -0.5 + i / (nrun - 1)))
    times = np.sort(t0 + 0.12 + (t1 - t0 - 0.2) * rng.beta(1.2, 2.6, 16))
    seq = list(TITLE_RUN)
    for t in times:
        for _ in range(64):
            m = int(rng.choice(SPARKLE_POOL))
            if m != seq[-1] and not _has_forbidden(seq[-2:] + [m]):
                break
        seq.append(m)
        vel = float(np.exp(-(t - t0) / (0.9 * k)) * rng.uniform(0.55, 1.0))
        ev.append((float(t), m, vel, float(rng.uniform(-0.8, 0.8))))
    _contour_guard(seq, "sparkle line")
    return ev


ACCENT_RUN = (89, 93, 96)  # F6 A6 C7, a 0.1 s pickup that lands on the accent time (inside Fmaj7 and the pool)


def accent_events(times, rng) -> list[tuple[float, int, float, float]]:
    """A short sparkle flourish on each accent time: three-note pickup landing on it, then a few fading twinkles."""
    ev = []
    for t in times:
        seq = list(ACCENT_RUN)
        for i, m in enumerate(ACCENT_RUN):
            ev.append((max(0.0, t - 0.05 * (len(ACCENT_RUN) - 1 - i)), m, 0.5 + 0.25 * i, -0.4 + 0.4 * i))
        for dt in np.sort(0.12 + 0.8 * rng.beta(1.2, 2.4, 6)):
            for _ in range(64):
                m = int(rng.choice(SPARKLE_POOL))
                if m != seq[-1] and not _has_forbidden(seq[-2:] + [m]):
                    break
            seq.append(m)
            ev.append((float(t + dt), m, float(np.exp(-dt / 0.5) * rng.uniform(0.5, 0.9)), float(rng.uniform(-0.8, 0.8))))
        _contour_guard(seq, "accent line")
    return ev


def synthesise(seed: int, duration: float, sr: int, layers=LAYERS, accents=()) -> np.ndarray:
    """Return the un-normalised stereo master, shape (2, n). accents: seconds on the output timeline."""
    # one independent stream per layer, so muting a layer never changes the others
    rngs = {name: np.random.default_rng([seed, i]) for i, name in enumerate(LAYERS + ("reverb",))}
    k = duration / REF_DUR
    n = int(round(duration * sr))
    mix = Mix(n, sr)
    end_s = duration

    def db_curve(times, dbs):
        tt = np.asarray(times, float) * k
        return lambda t: 10.0 ** (np.interp(t, tt, dbs) / 20.0)

    # 1) string pad, crescendo into the title then settling
    pad_gain = db_curve([0, 1.0, 5.45, 6.3, 11.0, 12.4, 15.0], [-5.2, -5.2, 0.0, -2.2, -1.4, -0.5, -0.5])
    for ci, (_name, _r, t0, t1, pad, _arp, _bass) in enumerate(CHORDS):
        attack = 1.4 * k if ci == 0 else 0.45
        if "pad" in layers:
            strings(mix, rngs["pad"], t0 * k, t1 * k, pad, attack, 0.9, 0.072, pad_gain, end_s)

    # 2) bass line (low strings)
    bass_amp = db_curve([0, 5.45, 6.3, 11.0, 12.5, 15.0], [-6.0, -1.0, -4.0, -3.0, 0.0, 0.0])
    bass_fc = lambda t: np.interp(t, np.array([0, 5.45, 6.3, 12.5, 15.0]) * k, [420, 1100, 600, 760, 700])  # noqa: E731
    for ci, (_name, _r, t0, t1, _pad, _arp, bass) in enumerate(CHORDS):
        if "bass" in layers:
            low_strings(mix, rngs["bass"], t0 * k, t1 * k, bass, 1.2 * k if ci == 0 else 0.3, 0.8, 0.12,
                        bass_amp, bass_fc, end_s)

    # 3) low swell building into the title (fifth + octave over the bass, crescendo and opening filter)
    s0, s1 = 0.8 * k, (SWELL_PEAK - 0.05) * k
    swell_amp = lambda t: np.clip((t - s0) / (s1 - s0), 0.0, 1.0) ** 2.4  # noqa: E731
    swell_fc = lambda t: 300.0 + 1500.0 * swell_amp(t)  # noqa: E731
    if "swell" in layers:
        for t0, t1, notes, att, rel in ((0.8, 2.75, (45, 50), 1.0, 0.5), (2.75, SWELL_PEAK, (41, 46), 0.35, 0.6)):
            for m in notes:
                low_strings(mix, rngs["swell"], t0 * k, t1 * k, m, att, rel, 0.24, swell_amp, swell_fc, end_s,
                            send=0.2)

    # 4) music-box arpeggio + resolution roll
    arp = arpeggio_events(k, rngs["arp"])
    if "arp" in layers:
        for t, m, vel in arp:
            pan = float(np.clip((m - 74) / 24.0, -0.6, 0.6) + rngs["arp"].uniform(-0.1, 0.1))
            chime(mix, t, m, 0.26 * vel, pan)

    # 5) felt timpani on the title and on the resolution
    for t, m, vel in TIMPANI:
        if "timpani" in layers:
            felt_timpani(mix, rngs["timpani"], t * k, m, 0.28 * vel)

    # 6) sparkle shimmer around the title reveal, plus a breath of high air
    sparkles = sparkle_events(k, rngs["shimmer"])
    if "shimmer" in layers:
        for t, m, vel, pan in sparkles:
            chime(mix, t, m, 0.13 * vel, pan, partials=GLASS, tau_scale=0.45, send=0.7, lp=6000.0)
        a0, a1 = (SHIMMER[0] - 0.45) * k, min((SHIMMER[1] + 0.6) * k, end_s)
        na = int((a1 - a0) * sr)
        ta = np.arange(na) / sr + a0
        air = fft_filter(rngs["shimmer"].standard_normal((2, na)), sr, 3500.0, 9000.0, order=2)
        peak = SHIMMER[0] * k + 0.02  # the air peaks right on the title hit, catching the end of a riser SFX
        rise = np.clip((ta - a0) / (peak - a0), 0.0, 1.0)
        env = np.where(ta < peak, np.sin(0.5 * np.pi * rise) ** 2, np.exp(-(ta - peak) / (0.5 * k)))
        nr = int(0.3 * sr)
        env[-nr:] *= cos_ramp(nr)[::-1]
        mix.add(a0, 0.03 * air * env, send=0.6)

    # 7) optional sparkle accents (own random stream, so without accents the cue is byte-identical to before)
    if accents and "shimmer" in layers:
        rng_acc = np.random.default_rng([seed, 100])
        for t, m, vel, pan in accent_events(accents, rng_acc):
            if t < end_s - 0.3:
                chime(mix, t, m, 0.12 * vel, pan, partials=GLASS, tau_scale=0.45, send=0.7, lp=6000.0)
        for t in accents:
            a0, a1 = max(0.0, t - 0.25), min(t + 1.2, end_s)
            na = int((a1 - a0) * sr)
            if na < int(0.4 * sr):
                continue
            ta = np.arange(na) / sr + a0
            air = fft_filter(rng_acc.standard_normal((2, na)), sr, 4000.0, 9000.0, order=2)
            env = np.where(ta < t, np.sin(0.5 * np.pi * np.clip((ta - a0) / max(t - a0, 1e-3), 0.0, 1.0)) ** 2,
                           np.exp(-(ta - t) / 0.35))
            nr = int(0.2 * sr)
            env[-nr:] *= cos_ramp(nr)[::-1]
            mix.add(a0, 0.018 * air * env, send=0.6)

    # reverb (FFT convolution with a seeded, frequency-dependent decaying-noise impulse response)
    wet = convolve(mix.send, reverb_ir(rngs["reverb"], sr))
    master = mix.dry + 0.32 * wet

    # gentle master tone: 30 Hz high-pass, 11 kHz low-pass (zero-phase)
    pad_n = int(0.5 * sr)
    master = fft_filter(np.pad(master, ((0, 0), (pad_n, pad_n))), sr, 30.0, 11000.0)[:, pad_n:-pad_n]

    # master fades: 10 ms in, cosine out from 13.0 s (scaled) to 50 ms before the end, then silence
    t = np.arange(n) / sr
    fade_in = np.clip(t / 0.01, 0.0, 1.0)
    fs, fe = FADE_START * k, duration - 0.05
    r = np.clip((t - fs) / (fe - fs), 0.0, 1.0)
    return master * fade_in * (0.5 + 0.5 * np.cos(np.pi * r))


def reverb_ir(rng, sr: int, length: float = 2.8) -> np.ndarray:
    n = int(length * sr)
    t = np.arange(n) / sr
    f = np.fft.rfftfreq(n, 1.0 / sr)
    lp = lambda fc: 1.0 / (1.0 + (f / fc) ** 4)  # noqa: E731
    masks = ((lp(400.0), 2.0), (lp(3000.0) - lp(400.0), 2.3), (1.0 - lp(3000.0), 1.1))  # (band, RT60 s)
    pre = int(0.018 * sr)
    ir = np.zeros((2, n))
    for ch in range(2):
        spec = np.fft.rfft(rng.standard_normal(n))
        tail = sum(np.fft.irfft(spec * m, n) * np.exp(-6.9078 * t / rt) for m, rt in masks)
        tail[: int(0.01 * sr)] *= cos_ramp(int(0.01 * sr))
        tail = np.concatenate([np.zeros(pre), tail[: n - pre]])
        tail /= np.sqrt(np.sum(tail ** 2))
        for d, g in ((0.011, 0.45), (0.019, 0.32), (0.029, 0.26), (0.041, 0.2), (0.053, 0.15)):
            i = int((d + rng.uniform(-0.002, 0.002)) * sr)
            tail[i] += g * (1.0 if rng.random() > 0.5 else -1.0) * 0.5
        ir[ch] = tail
    return ir


def convolve(x: np.ndarray, h: np.ndarray) -> np.ndarray:
    n = x.shape[1]
    size = 1 << (n + h.shape[1] - 2).bit_length()
    return np.fft.irfft(np.fft.rfft(x, size, axis=1) * np.fft.rfft(h, size, axis=1), size, axis=1)[:, :n]


def true_peak(x: np.ndarray, over: int = 4) -> float:
    n = x.shape[1]
    return float(np.abs(np.fft.irfft(np.fft.rfft(x, axis=1), n * over, axis=1) * over).max())


def write_wav24(path: Path, x: np.ndarray, sr: int):
    """Written to a temporary file next to the target, then renamed, so a stopped run never leaves half a WAV.
    The file is opened before the wave writer exists, so an unwritable path fails cleanly (no __del__ noise)."""
    q = np.clip(np.round(x.T * 8388607.0), -8388608, 8388607).astype("<i4")
    raw = q.reshape(-1).view(np.uint8).reshape(-1, 4)[:, :3].tobytes()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.stem + ".part.wav")
    try:
        with open(tmp, "wb") as f:
            with wave.open(f, "wb") as w:
                w.setnchannels(2)
                w.setsampwidth(3)
                w.setframerate(sr)
                w.writeframes(raw)
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def main():
    ap = argparse.ArgumentParser(description="Original calm cinematic 'magic school' intro cue (local synthesis).")
    ap.add_argument("--out", required=True, help="output .wav path")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--duration", type=float, default=REF_DUR, help="seconds; the timeline scales with it")
    ap.add_argument("--sr", type=int, default=48000)
    ap.add_argument("--accent-times", default="",
                    help="optional comma-separated seconds (output timeline) for sparkle accents, e.g. 6.5")
    a = ap.parse_args()
    out = Path(a.out)
    if out.suffix.lower() != ".wav":
        die("--out must be a .wav file")
    if not 8.0 <= a.duration <= 60.0:
        die("--duration must be between 8 and 60 seconds")
    if not 22050 <= a.sr <= 192000:
        die("--sr must be between 22050 and 192000")
    if a.seed < 0:
        die("--seed must be zero or positive")
    accents = []
    for item in (v.strip() for v in a.accent_times.split(",")):
        if not item:
            continue
        try:
            v = float(item)
        except ValueError:
            die(f"--accent-times: {item!r} is not a number of seconds")
        if not (np.isfinite(v) and 0 < v < a.duration - 0.3):
            die(f"--accent-times: {item} is outside the cue (0 to {a.duration - 0.3:.2f} s)")
        accents.append(v)
    accents = sorted(set(accents))

    x = synthesise(a.seed, a.duration, a.sr, accents=accents)
    tp = true_peak(x)
    if not np.isfinite(tp) or tp <= 0:
        die("synthesis produced silence or invalid samples")
    x *= 10.0 ** (TARGET_TP_DB / 20.0) / tp
    try:
        write_wav24(out, x, a.sr)
    except OSError as e:
        die(f"could not write {out}: {e}")

    k = a.duration / REF_DUR
    lufs = loudness_lufs(out) if shutil.which("ffmpeg") else None
    ok(out=str(out), seed=a.seed, duration=round(x.shape[1] / a.sr, 3), sr=a.sr, channels=2, bits=24,
       sample_peak_dbfs=round(20 * np.log10(np.abs(x).max()), 2),
       true_peak_dbtp=round(20 * np.log10(true_peak(x)), 2), integrated_lufs=lufs,
       key="D minor", meter="4/4", bpm=round(60 / BEAT, 2),
       progression=[f"{c[0]} ({c[1]}) @ {round(c[2] * k, 3)}s" for c in CHORDS],
       markers={"swell_peak": round(SWELL_PEAK * k, 3), "shimmer": [round(SHIMMER[0] * k, 3), round(SHIMMER[1] * k, 3)],
                "resolve": round(RESOLVE * k, 3), "fade_start": round(FADE_START * k, 3),
                "silent_from": round(a.duration - 0.05, 3), "accents": [round(v, 3) for v in accents]},
       sha256=hashlib.sha256(out.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
