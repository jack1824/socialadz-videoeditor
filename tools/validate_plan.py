#!/usr/bin/env python3
"""Check plan/edit_plan.json before anything renders it. Read-only: renders nothing, writes nothing.

Errors (the plan would fail to render, or render something other than what it says):
  not strict JSON; no clips; a src / overlay / sfx / music / captions file that does not exist; in/out outside the
  source; a clip shorter than 0.04 s; speed, zoom, focus or output values the renderer cannot use; an unknown look preset.
Warnings (renders, but check it):
  length far from the target; very short shots; transitions longer than half a neighbour; texts, overlays or sfx outside
  the timeline; text or captions outside the safe zone; the same source moment used 3+ times or a lot of reuse;
  grain/sharpen on footage upscaled more than 1.5x; a LUT that is missing (and how it will be built).

Usage:
  python3 tools/validate_plan.py --job JOB [--plan PATH] [--target-seconds N]

Result (one JSON object; `timeline` = output start/length of every clip, as render_edl.py assemble will lay them out):
  valid:   {"ok": true,  "valid": true,  "errors": [], "warnings": [...], "timeline": {...}, "stats": {...}}
  invalid: {"ok": false, "valid": false, "error": "2 errors: ...", "errors": [...], ...}  and exit status 1
"""
from __future__ import annotations

import argparse
import difflib
import json
import math
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import AUDIO_EXT, IMAGE_EXT, VIDEO_EXT, media_info  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
try:  # the renderer's own list and speed-ramp maths, so what it learns is accepted here too
    from render_edl import XFADES, ramp_steps  # noqa: E402
except Exception:  # pragma: no cover - render_edl unavailable
    ramp_steps = None
    XFADES = {"fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight", "wipeup", "wipedown", "slideleft",
              "slideright", "slideup", "slidedown", "smoothleft", "smoothright", "smoothup", "smoothdown", "circleopen",
              "circleclose", "radial", "zoomin", "hblur", "pixelize", "distance", "squeezeh", "squeezev", "hlslice",
              "hrslice", "diagtl", "diagbr", "rectcrop", "circlecrop", "fadegrays", "coverleft", "coverright",
              "revealleft", "revealright"}

KNOWN_KEYS = {"output", "clips", "grade", "look", "audio", "captions", "texts", "overlays", "sfx",
              "versions", "cover", "logo", "brand"}  # T22 export (versions, cover), T10 brand kit (logo, brand)
ASPECT_SIZE = {"9:16": (1080, 1920), "16:9": (1920, 1080), "1:1": (1080, 1080), "4:5": (1080, 1350)}
# Vertical safe zone for text centres when no platform profile says otherwise (9:16: platform UI covers the top ~12%
# and the bottom ~20%). data/platforms.json, when present, wins.
DEFAULT_SAFE = {"top": 0.12, "bottom": 0.20}
UPSCALE_SOFT = 1.5     # above this, grain/sharpen make soft footage worse
REUSE_MAX_USES = 2     # the same source moment used more than this -> warning
REUSE_SHARE = 0.30     # more than this share of the output reused -> warning
EPS = 0.05             # seconds of slack for in/out against the probed duration
JL_MAX = 1.5           # audio_lead / audio_tail (J/L cuts) longer than this sound like a mistake


# ---------------------------------------------------------------- job helpers (shared with tools/preflight.py)
def read_json(p: Path):
    try:
        return json.loads(Path(p).read_text())
    except (OSError, ValueError):
        return None


def target_seconds(job: dict | None) -> float | None:
    """Requested length: options.target_seconds, else a length written in the brief ('30-second', '30 s', '45 sec')."""
    job = job or {}
    try:
        t = float((job.get("options") or {}).get("target_seconds") or 0)
        if t > 0:
            return t
    except (TypeError, ValueError):
        pass
    m = re.search(r"\b(\d{1,3}(?:\.\d+)?)\s*-?\s*(?:seconds?|secs?|s)\b", str(job.get("brief") or ""), re.I)
    if m and 3 <= float(m.group(1)) <= 600:
        return float(m.group(1))
    return None


def brief_seconds(job_dir: Path) -> float | None:
    """The approved creative brief's honest length (plan/creative_brief.json, approved and not skipped), if any."""
    b = read_json(Path(job_dir) / "plan" / "creative_brief.json") or {}
    if not isinstance(b, dict) or not b.get("approved") or b.get("skipped"):
        return None
    try:
        t = float((b.get("length") or {}).get("recommended_seconds") or 0)
    except (TypeError, ValueError):
        return None
    return t if t > 0 else None


def output_size(job: dict | None, plan: dict | None = None) -> tuple[int, int]:
    o = (plan or {}).get("output") or {}
    if o.get("width") and o.get("height"):
        try:
            return int(o["width"]), int(o["height"])
        except (TypeError, ValueError):
            pass
    return ASPECT_SIZE.get(((job or {}).get("options") or {}).get("aspect"), (1080, 1920))


def safe_zone(job: dict | None, height: int, width: int) -> dict:
    """{top, bottom} as fractions of the height where text centres should not go. Reads data/platforms.json when present
    (profile = options.platform or the file's default; ads use an ad safe zone when the profile has one)."""
    opts = (job or {}).get("options") or {}
    data = read_json(ROOT / "data" / "platforms.json") or {}
    profiles = data.get("profiles") if isinstance(data.get("profiles"), dict) else data
    name = opts.get("platform") or data.get("default") or "reels"
    prof = profiles.get(name) if isinstance(profiles, dict) else None
    zone = None
    if isinstance(prof, dict):
        for key in (["ad_safe_zone", "safe_zone_ad"] if opts.get("ad") else []) + ["safe_zone", "safe"]:
            if isinstance(prof.get(key), dict):
                zone = prof[key]
                break
    out = dict(DEFAULT_SAFE)
    if zone:
        for k in ("top", "bottom"):
            v = zone.get(k)
            if isinstance(v, (int, float)) and v >= 0:
                v = v / 100 if v > 1 else v  # percent or fraction
                if v < 0.5:
                    out[k] = float(v)
        out["source"] = f"data/platforms.json:{name}"
    else:
        out["source"] = "default"
    if width > height:  # landscape: platform UI is thin; keep a small margin only
        out.update(top=0.06, bottom=0.08)
    return out


# ---------------------------------------------------------------- validation
class Report:
    def __init__(self):
        self.errors: list[str] = []
        self.warnings: list[str] = []

    def err(self, msg: str):
        self.errors.append(msg)

    def warn(self, msg: str):
        self.warnings.append(msg)


def num(v, default=None):
    try:
        f = float(v)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def load_strict(path: Path, r: Report):
    def bad_const(c):
        raise ValueError(f"{c} is not allowed in strict JSON")
    try:
        return json.loads(path.read_text(), parse_constant=bad_const)
    except FileNotFoundError:
        r.err(f"plan not found: {path}")
    except ValueError as e:
        r.err(f"edit_plan.json is not valid strict JSON: {e}")
    return None


def job_path(job: Path, p) -> Path | None:
    if not isinstance(p, str) or not p.strip():
        return None
    q = Path(p)
    return q if q.is_absolute() else job / q


def clip_label(i: int, c: dict) -> str:
    return f"clips[{i}] ({c.get('src')})" if isinstance(c, dict) else f"clips[{i}]"


def check_output(plan: dict, r: Report) -> tuple[int, int, float]:
    o = plan.get("output")
    if o is None:
        r.warn("no `output` block: the renderer uses 1080x1920 @ 30 fps, output/final.mp4")
        o = {}
    if not isinstance(o, dict):
        r.err("`output` must be an object")
        o = {}
    W, H, F = num(o.get("width"), 1080), num(o.get("height"), 1920), num(o.get("fps"), 30)
    for k, v in (("width", W), ("height", H)):
        if v is None or v < 16 or v > 8192 or int(v) != v:
            r.err(f"output.{k} must be a whole number of pixels (16-8192), got {o.get(k)!r}")
        elif int(v) % 2:
            r.err(f"output.{k} {int(v)} must be even (H.264 needs even sizes)")
    if F is None or not 1 <= F <= 120:
        r.err(f"output.fps must be 1-120, got {o.get('fps')!r}")
    p = o.get("path", "output/final.mp4")
    if not isinstance(p, str) or Path(p).is_absolute() or ".." in Path(p).parts:
        r.err(f"output.path must be a path inside the job folder, got {p!r}")
    return int(W or 1080), int(H or 1920), float(F or 30)


def check_clips(job: Path, plan: dict, W: int, H: int, r: Report, probe) -> dict:
    clips = plan.get("clips")
    if not isinstance(clips, list) or not clips:
        r.err("plan has no clips (`clips` must be a non-empty list)")
        return {"duration": 0, "clips": [], "upscale": []}
    durs: list[float | None] = []
    upscale: list[dict] = []
    for i, c in enumerate(clips):
        lab = clip_label(i, c)
        if not isinstance(c, dict):
            r.err(f"{lab} must be an object")
            durs.append(None)
            continue
        src = job_path(job, c.get("src"))
        if src is None:
            r.err(f"{lab}: `src` is missing")
            durs.append(None)
            continue
        if not src.exists():
            r.err(f"{lab}: source not found: {c.get('src')} (files in input/: {', '.join(sorted(p.name for p in (job / 'input').glob('*') if not p.name.startswith('.'))[:12]) or 'none'})")
        ext = src.suffix.lower()
        is_img = ext in IMAGE_EXT
        if ext and ext not in IMAGE_EXT | VIDEO_EXT:
            r.err(f"{lab}: {ext} is not a video or image the renderer reads")
        info = probe(src) if src.exists() else {}
        speed = num(c.get("speed", 1.0), None)
        if speed is None or not 0.05 <= speed <= 16:
            r.err(f"{lab}: speed must be 0.05-16, got {c.get('speed')!r}")
            speed = 1.0
        has_io = "in" in c and "out" in c
        d = None
        if is_img and not has_io:
            d = num(c.get("duration"))
            if d is None:
                r.err(f"{lab}: a still needs `duration` (seconds)")
        elif c.get("duration") is not None and not has_io:
            d = num(c.get("duration"))
        else:
            a, b = num(c.get("in")), num(c.get("out"))
            if a is None or b is None:
                r.err(f"{lab}: a video clip needs numeric `in` and `out` (source seconds)")
            else:
                if a < 0:
                    r.err(f"{lab}: in {a} is before the start of the source")
                if b <= a:
                    r.err(f"{lab}: out {b} must be after in {a}")
                sd = info.get("duration")
                if sd and not is_img and b > sd + EPS:
                    r.err(f"{lab}: out {b} is past the end of the source ({sd:.2f} s)")
                d = (b - a) / speed
                if c.get("speed_ramp") is not None:
                    d = check_ramp(c, lab, a, b, r, d)
        if d is not None:
            if d <= 0.04:
                r.err(f"{lab}: plays for {d:.3f} s; a clip must last more than 0.04 s")
            elif d < 0.2:
                r.warn(f"{lab}: plays for only {d:.2f} s (under 0.2 s reads as a glitch unless it is a deliberate flash)")
        durs.append(d)
        if c.get("input_lut"):
            lut = job_path(job, c.get("input_lut"))
            if lut is None or lut.suffix.lower() != ".cube":
                r.err(f"{lab}: input_lut must be a .cube file (the camera maker's conversion LUT), got {c.get('input_lut')!r}")
            elif not lut.exists():
                r.err(f"{lab}: input_lut not found: {c.get('input_lut')}")
        z = c.get("zoom") or {}
        if not isinstance(z, dict):
            r.err(f"{lab}: zoom must be an object {{from, to}}")
            z = {}
        z0, z1 = num(z.get("from", 1.0), None), num(z.get("to", z.get("from", 1.0)), None)
        for k, v in (("from", z0), ("to", z1)):
            if v is None or not 1.0 <= v <= 4.0:
                r.err(f"{lab}: zoom.{k} must be 1.0-4.0 (1.0 = no zoom; the renderer cannot zoom out), got {z.get(k)!r}")
        for k in ("focus_x", "focus_y"):
            if k in c and (num(c[k]) is None or not 0 <= num(c[k]) <= 1):
                r.err(f"{lab}: {k} must be 0-1, got {c[k]!r}")
        t = c.get("transition_in")
        if t is not None:
            if not isinstance(t, dict):
                r.err(f"{lab}: transition_in must be an object {{type, dur}}")
            else:
                typ = t.get("type", "cut")
                if typ != "cut" and typ not in XFADES:
                    near = difflib.get_close_matches(str(typ), sorted(XFADES), 1)
                    r.warn(f"{lab}: transition '{typ}' is unknown and renders as a cut" + (f" (did you mean '{near[0]}'?)" if near else ""))
                if typ != "cut" and t.get("dur") is not None and (num(t.get("dur")) is None or num(t["dur"]) <= 0):
                    r.err(f"{lab}: transition_in.dur must be > 0, got {t.get('dur')!r}")
        w, h = info.get("width"), info.get("height")
        if w and h:
            base = max(W / w, H / h)
            upscale.append({"i": i, "src": c.get("src"), "upscale": round(base, 2), "with_zoom": round(base * max(z0 or 1, z1 or 1), 2)})
    # timeline exactly as render_edl.py assemble lays it out (xfades overlap; clamps to half a neighbour)
    starts, L = [], 0.0
    tl = []
    if all(d is not None and d > 0 for d in durs):
        L = durs[0]
        starts = [0.0]
        for i in range(1, len(durs)):
            t = clips[i].get("transition_in") or {"type": "cut"}
            typ = t.get("type", "cut") if isinstance(t, dict) else "cut"
            if typ == "cut" or typ not in XFADES:
                starts.append(L)
                L += durs[i]
            else:
                want = num(t.get("dur", 0.3), 0.3)
                T = max(0.04, min(want, durs[i] / 2, L / 2))
                if want - T > 0.01:
                    r.warn(f"{clip_label(i, clips[i])}: transition {want:.2f} s is longer than half a neighbouring shot; it renders as {T:.2f} s")
                starts.append(L - T)
                L = L + durs[i] - T
        tl = [{"i": i, "src": c.get("src"), "start": round(starts[i], 3), "dur": round(durs[i], 3)} for i, c in enumerate(clips)]
    check_jl(job, clips, durs, r, probe)
    return {"duration": round(L, 3), "clips": tl, "upscale": upscale}


def check_ramp(c: dict, lab: str, a: float, b: float, r: Report, d: float) -> float:
    """clips[].speed_ramp [{t, speed}]: shape and limits; returns the clip's output length as render_edl lays it out
    (the integral of 1/speed over the source range), or the constant-speed length when the ramp is unusable."""
    pts = c.get("speed_ramp")
    if not isinstance(pts, list) or len(pts) < 2:
        r.err(f"{lab}: speed_ramp must be a list of at least 2 points {{t, speed}}")
        return d
    span = b - a
    for k, p in enumerate(pts):
        if not isinstance(p, dict) or num(p.get("t")) is None or num(p.get("speed")) is None:
            r.err(f"{lab}: speed_ramp[{k}] needs numeric t (seconds into the clip's source range) and speed")
            return d
        if not 0.05 <= num(p["speed"]) <= 16:
            r.err(f"{lab}: speed_ramp[{k}].speed must be 0.05-16, got {p['speed']!r}")
        if not -EPS <= num(p["t"]) <= span + EPS:
            r.warn(f"{lab}: speed_ramp[{k}].t {num(p['t']):.2f} is outside the clip's source range (0-{span:.2f} s); it is clamped")
    if c.get("speed") not in (None, 1, 1.0):
        r.warn(f"{lab}: speed_ramp replaces speed ({c.get('speed')}); speed is ignored")
    steps = ramp_steps(c) if ramp_steps else None
    return sum((y - x) / v for x, y, v in steps) if steps else d


def check_jl(job: Path, clips: list, durs: list, r: Report, probe):
    """J/L cuts (audio_lead / audio_tail): limits, room in the neighbouring shot, and source sound to borrow."""
    n = len(clips)
    for i, c in enumerate(clips):
        if not isinstance(c, dict):
            continue
        lab = clip_label(i, c)
        for key in ("audio_lead", "audio_tail"):
            if c.get(key) is None:
                continue
            v = num(c.get(key))
            if v is None or v < 0:
                r.err(f"{lab}: {key} must be seconds >= 0, got {c.get(key)!r}")
                continue
            if not v:
                continue
            if v > JL_MAX:
                r.warn(f"{lab}: {key} {v:.2f} s is long (J/L cuts usually run 0.2-{JL_MAX} s)")
            if c.get("speed_ramp"):
                r.warn(f"{lab}: {key} is ignored on a speed-ramped clip")
                continue
            if key == "audio_lead" and i == 0:
                r.warn(f"{lab}: audio_lead on the first clip has no cut before it; it is ignored")
                continue
            if key == "audio_tail" and i == n - 1:
                r.warn(f"{lab}: audio_tail on the last clip has no cut after it; it is ignored")
                continue
            nb = durs[i - 1] if key == "audio_lead" else durs[i + 1]
            if nb is not None and v > nb:
                r.warn(f"{lab}: {key} {v:.2f} s is longer than the {'previous' if key == 'audio_lead' else 'next'} shot ({nb:.2f} s); the audio edit is clamped")
            src = job_path(job, c.get("src"))
            info = probe(src) if src is not None and src.exists() else {}
            if info and info.get("has_audio") is False:
                r.warn(f"{lab}: {key} borrows sound from a source with no sound track (silence fills it)")
                continue
            speed = num(c.get("speed", 1.0), 1.0) or 1.0
            a, b, sd = num(c.get("in")), num(c.get("out")), info.get("duration")
            if key == "audio_lead" and a is not None and v * speed > a + EPS:
                r.warn(f"{lab}: audio_lead {v:.2f} s needs source sound before in {a:.2f} s; the first {v - a / speed:.2f} s are silent")
            if key == "audio_tail" and b is not None and sd and v * speed > sd - b + EPS:
                r.warn(f"{lab}: audio_tail {v:.2f} s needs source sound after out {b:.2f} s (the source ends at {sd:.2f} s); the rest is silent")


def check_reuse(clips: list, r: Report, out_len: float) -> dict:
    """Source moments used more than once (0.1 s bins over each video source)."""
    uses: dict[str, dict[int, int]] = {}
    for c in clips:
        if not isinstance(c, dict) or "in" not in c or "out" not in c:
            continue
        a, b = num(c.get("in")), num(c.get("out"))
        if a is None or b is None or b <= a:
            continue
        bins = uses.setdefault(str(c.get("src")), {})
        for k in range(int(a * 10), max(int(b * 10), int(a * 10) + 1)):
            bins[k] = bins.get(k, 0) + 1
    reused = sum(1 for b in uses.values() for n in b.values() if n > 1) / 10
    worst = max((n for b in uses.values() for n in b.values()), default=0)
    if worst > REUSE_MAX_USES:
        hot = sorted({(s, round(k / 10, 1)) for s, b in uses.items() for k, n in b.items() if n == worst})[:3]
        r.warn(f"the same source moment is used {worst} times (e.g. {', '.join(f'{Path(s).name} @ {t}s' for s, t in hot)}); "
               f"viewers notice repeats: vary the shots or make the edit shorter")
    elif out_len > 0 and reused / out_len > REUSE_SHARE:
        r.warn(f"{reused:.1f} s of source footage is used more than once ({100 * reused / out_len:.0f}% of the {out_len:.1f} s edit)")
    return {"reused_source_seconds": round(reused, 1), "max_uses_of_one_moment": worst}


def check_tracks(job: Path, plan: dict, L: float, W: int, H: int, jobj: dict | None, r: Report, probe):
    zone = safe_zone(jobj, H, W)
    lo, hi = zone["top"], 1 - zone["bottom"]

    def in_timeline(what: str, s, e=None):
        s, e = num(s, 0.0), (num(e) if e is not None else None)
        if s < 0 or (L and s >= L):
            r.warn(f"{what} starts at {s:.2f} s, outside the {L:.2f} s timeline")
        if e is not None:
            if e <= s:
                r.err(f"{what}: end {e} must be after start {s}")
            elif L and e > L + EPS:
                r.warn(f"{what} ends at {e:.2f} s, after the timeline ends ({L:.2f} s): it is cut there")

    for k, t in enumerate(plan.get("texts") or []):
        what = f"texts[{k}]"
        if not isinstance(t, dict):
            r.err(f"{what} must be an object")
            continue
        if not str(t.get("text", "")).strip():
            r.warn(f"{what} has no text")
        in_timeline(what, t.get("start", 0), t.get("end", L or 9999))
        y = num(t.get("y", 0.2), 0.2)
        half = num(t.get("size", H * 0.045), H * 0.045) / H / 2
        if not lo <= y - half or not y + half <= hi:
            r.warn(f"{what} at y {y:.2f} is outside the safe zone ({lo:.2f}-{hi:.2f} of the height, {zone['source']}): platform UI may cover it")
    for k, ov in enumerate(plan.get("overlays") or []):
        what = f"overlays[{k}] ({ov.get('src') if isinstance(ov, dict) else ov})"
        if not isinstance(ov, dict):
            r.err(f"overlays[{k}] must be an object")
            continue
        src = job_path(job, ov.get("src"))
        if src is None or not src.exists():
            r.err(f"{what}: source not found")
        in_timeline(what, ov.get("start", 0), ov.get("end", num(ov.get("start", 0), 0) + 2))
        for key in ("x", "y"):
            if key in ov and (num(ov[key]) is None or not 0 <= num(ov[key]) <= 1):
                r.err(f"{what}: {key} must be 0-1 (centre as a fraction of the frame), got {ov[key]!r}")
        if "width" in ov and (num(ov["width"]) is None or not 0 < num(ov["width"]) <= 2):
            r.err(f"{what}: width must be a fraction of the frame width (0-2), got {ov['width']!r}")
    for k, s in enumerate(plan.get("sfx") or []):
        what = f"sfx[{k}] ({s.get('src') if isinstance(s, dict) else s})"
        if not isinstance(s, dict):
            r.err(f"sfx[{k}] must be an object")
            continue
        src = job_path(job, s.get("src"))
        if src is None or not src.exists():
            r.err(f"{what}: source not found")
        in_timeline(what, s.get("start", 0))
        g = num(s.get("gain_db", -6))
        if g is None or not -60 <= g <= 12:
            r.warn(f"{what}: gain_db {s.get('gain_db')!r} is outside -60..12 dB")
    au = plan.get("audio") or {}
    if not isinstance(au, dict):
        r.err("`audio` must be an object")
        au = {}
    if au.get("music"):
        m = job_path(job, au.get("music"))
        if m is None or not m.exists():
            r.err(f"audio.music not found: {au.get('music')} (the render would silently drop the music)")
        else:
            md = probe(m).get("duration") or 0
            ms = num(au.get("music_start", 0), 0)
            if md and ms >= md:
                r.err(f"audio.music_start {ms} is past the end of the track ({md:.1f} s)")
            elif md and L and md - ms < L - 0.5:
                r.warn(f"the music runs out {L - (md - ms):.1f} s before the edit ends (track {md:.1f} s from {ms:.1f} s)")
    vo = au.get("voiceover")
    if vo is not None:
        if not isinstance(vo, dict):
            r.err("audio.voiceover must be an object {src, start, gain_db, draft}")
        else:
            f = job_path(job, vo.get("src"))
            if f is None or not f.exists():
                r.err(f"audio.voiceover.src not found: {vo.get('src')} (the final render fails without it)")
            elif L:
                vd = probe(f).get("duration") or 0
                st = num(vo.get("start", 0), 0)
                if st < 0:
                    r.err(f"audio.voiceover.start must be >= 0, got {vo.get('start')!r}")
                elif vd and st + vd > L + 0.5:
                    r.warn(f"the voice-over runs {st + vd - L:.1f} s past the end of the edit ({L:.1f} s): it is cut there")
            if vo.get("draft"):
                r.warn("audio.voiceover is the DRAFT voice (tools/draft_vo.py): replace it with a real recording before publishing (ad exports are blocked)")
    cap = plan.get("captions") or {}
    if isinstance(cap, dict) and cap.get("enabled"):
        if cap.get("file"):
            f = job_path(job, cap.get("file"))
            if f is None or not f.exists():
                r.err(f"captions.file not found: {cap.get('file')}")
        y = num((cap.get("style") or {}).get("y"), None) if isinstance(cap.get("style"), dict) else None
        if y is not None and not lo <= y <= hi:
            r.warn(f"captions at y {y:.2f} are outside the safe zone ({lo:.2f}-{hi:.2f}, {zone['source']})")
    return zone


def check_look(job: Path, plan: dict, upscale: list, r: Report):
    g = plan.get("grade") or {}
    if not isinstance(g, dict):
        r.err("`grade` must be an object")
        g = {}
    if g.get("preset"):
        try:
            from make_look import load_looks, resolve
            resolve(str(g["preset"]), load_looks()["looks"])
        except KeyError as e:
            r.err(f"grade.preset: {e.args[0]}")
        except Exception:  # looks file unreadable: make_look will say so at render time
            pass
        s = num(g.get("strength", 1), None)
        if s is None or not 0 <= s <= 1:
            r.err(f"grade.strength must be 0-1, got {g.get('strength')!r}")
    if g.get("lut"):
        lut = job_path(job, g.get("lut"))
        if lut is None or not lut.exists():
            if g.get("preset"):
                r.warn(f"grade.lut {g['lut']} does not exist yet: the orchestrator builds it from look '{g['preset']}' before rendering")
            elif (job / "analysis" / "ref_frames").exists() or any((job / "reference").glob("*")):
                r.warn(f"grade.lut {g['lut']} does not exist yet: the orchestrator builds it from the reference before rendering")
            else:
                r.warn(f"grade.lut {g['lut']} does not exist and there is no look preset or reference to build it: the render has no grade")
    look = plan.get("look") or {}
    if not isinstance(look, dict):
        r.err("`look` must be an object")
        return
    worst = max((u["upscale"] for u in upscale), default=0)
    if worst > UPSCALE_SOFT and (num(look.get("grain"), 0) > 0 or num(look.get("sharpen"), 0) > 0):
        r.warn(f"look.grain/look.sharpen on footage upscaled {worst:.2f}x: grain and sharpening make soft upscaled footage look worse; set both to 0")


def check_extras(plan: dict, r: Report):
    """Top-level keys read by the export step (versions, cover) and the brand kit (brand, logo): shapes only."""
    v = plan.get("versions")
    if v is not None:
        if not isinstance(v, list):
            r.err("`versions` must be a list of {name, platform, aspect, overrides}")
        else:
            names = [x.get("name") for x in v if isinstance(x, dict)]
            if len(names) != len(v) or not all(isinstance(n, str) and n.strip() for n in names):
                r.err("every entry of `versions` needs a name")
            elif len(set(names)) != len(names):
                r.err("`versions` names must be unique (each becomes output/versions/<name>.mp4)")
            for x in v:
                if isinstance(x, dict) and x.get("aspect") and x["aspect"] not in ASPECT_SIZE:
                    r.err(f"versions '{x.get('name')}': aspect must be one of {', '.join(ASPECT_SIZE)}, got {x['aspect']!r}")
    cov = plan.get("cover")
    if cov is not None and not (isinstance(cov, dict) and (cov.get("t") is None or (num(cov.get("t")) is not None and num(cov["t"]) >= 0))):
        r.err("`cover` must be an object {t: seconds into the edit}")
    if "brand" in plan and not isinstance(plan["brand"], bool):
        r.err("`brand` must be true or false (false ignores the brand kit for this plan)")
    if "logo" in plan and not (plan["logo"] is False or isinstance(plan["logo"], dict)):
        r.err("`logo` must be false (no logo) or an object {placement, start, end, max_width}")


def validate(job: Path, plan_path: Path | None = None, target: float | None = None) -> dict:
    r = Report()
    jobj = read_json(job / "job.json") or {}
    plan = load_strict(plan_path or job / "plan" / "edit_plan.json", r)
    timeline, stats, zone = {"duration": 0, "clips": []}, {}, None
    if plan is not None and not isinstance(plan, dict):
        r.err("the plan must be a JSON object")
        plan = None
    if plan is not None:
        for k in plan:
            if k not in KNOWN_KEYS:
                near = difflib.get_close_matches(k, sorted(KNOWN_KEYS), 1, 0.75)
                if near:
                    r.warn(f"unknown key '{k}' (did you mean '{near[0]}'? the renderer ignores '{k}')")
        check_extras(plan, r)
        cache: dict = {}

        def probe(p: Path) -> dict:
            k = str(p)
            if k not in cache:
                cache[k] = media_info(p) if p.exists() else {}
            return cache[k]

        W, H, _ = check_output(plan, r)
        res = check_clips(job, plan, W, H, r, probe)
        timeline = {"duration": res["duration"], "clips": res["clips"]}
        L = res["duration"]
        zone = check_tracks(job, plan, L, W, H, jobj, r, probe)
        check_look(job, plan, res["upscale"], r)
        stats = check_reuse(plan.get("clips") or [], r, L)
        want = target or brief_seconds(job) or target_seconds(jobj)
        if want and L and abs(L - want) > max(1.0, 0.1 * want):
            r.warn(f"the edit is {L:.1f} s; the target is {want:.0f} s")
        stats.update(output_seconds=L, target_seconds=want, shots=len(plan.get("clips") or []),
                     max_upscale=max((u["upscale"] for u in res["upscale"]), default=None),
                     upscale=res["upscale"], safe_zone=zone)
    return {"valid": not r.errors, "errors": r.errors, "warnings": r.warnings, "timeline": timeline, "stats": stats}


def main():
    ap = argparse.ArgumentParser(description="Validate plan/edit_plan.json (read-only)")
    ap.add_argument("--job", required=True)
    ap.add_argument("--plan", default=None, help="plan file (default JOB/plan/edit_plan.json)")
    ap.add_argument("--target-seconds", type=float, default=None, help="override the target length")
    a = ap.parse_args()
    job = Path(a.job).resolve()
    if not job.is_dir():
        print(json.dumps({"ok": False, "valid": False, "error": f"job folder not found: {a.job}", "errors": [f"job folder not found: {a.job}"], "warnings": []}))
        sys.exit(1)
    res = validate(job, Path(a.plan).resolve() if a.plan else None, a.target_seconds)
    if res["valid"]:
        print(json.dumps({"ok": True, **res}, indent=2))
        return
    n = len(res["errors"])
    print(json.dumps({"ok": False, "error": f"{n} error{'s' if n > 1 else ''}: {res['errors'][0]}" + (f" (+{n - 1} more)" if n > 1 else ""), **res}, indent=2))
    sys.exit(1)


if __name__ == "__main__":
    main()
