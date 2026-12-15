#!/usr/bin/env python3
"""Platform profiles: the one source of truth for safe zones, length guidance, frame size, bitrate caps and file limits.

Data lives in data/platforms.json (every number carries a source id from docs/research/sources.md). This module loads
it and gives the helpers the renderer, captions, templates and QC use:

  resolve(job, plan)        -> the job's profile: plan.output.platform, else job.json options.platform + options.ad,
                               else the default (reels). options.ad = true picks <platform>_ad (Meta's ad safe zone).
  safe_fracs / safe_rect    -> the area text and logos must stay in (fractions / pixels)
  caption_y                 -> default caption centre: the middle of the lower third of the safe area
  text_y                    -> default text centre: the middle of the upper third of the safe area
  bitrate_cap               -> export video bitrate cap in Mbps for an fps
  check_output              -> file-level checks of a finished render against the profile (size, bitrate, length...)

CLI (JSON out, like every tool):
  python3 tools/platforms.py --list
  python3 tools/platforms.py --job JOB                      # the job's profile + safe rect in px for its plan size
  python3 tools/platforms.py --profile reels_ad --width 1080 --height 1920 --fps 30
  python3 tools/platforms.py --platform tiktok --ad
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
from functools import lru_cache
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, ok  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
DATA = REPO / "data" / "platforms.json"
AD_SUFFIX = "_ad"
BITRATE_TOLERANCE = 1.02  # QC allows 2% over the encode cap (container rounding); platform limits are strict


@lru_cache(maxsize=4)
def _load(path: str) -> dict:
    try:
        d = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        raise ValueError(f"cannot read platform profiles {path}: {e}") from e
    if not isinstance(d.get("profiles"), dict) or d.get("default") not in d["profiles"]:
        raise ValueError(f"{path}: needs a 'profiles' object and a 'default' that names one of them")
    return d


def load(path: str | Path | None = None) -> dict:
    """The profiles file: path, else $SF_PLATFORMS (tests), else data/platforms.json."""
    return _load(str(path or os.environ.get("SF_PLATFORMS") or DATA))


def ids(path=None) -> list[str]:
    return list(load(path)["profiles"])


def _truthy(v) -> bool:
    if isinstance(v, str):
        return v.strip().lower() in ("1", "true", "yes", "on")
    return bool(v)


def profile_id(platform: str | None, ad=False, path=None) -> str | None:
    """Profile id for a platform name or id plus the ad flag; None when the platform is unknown."""
    profiles = load(path)["profiles"]
    if not platform:
        platform = load(path)["default"]
    pid = str(platform).strip().lower()
    if pid not in profiles:
        return None
    if _truthy(ad) and not pid.endswith(AD_SUFFIX) and pid + AD_SUFFIX in profiles:
        pid += AD_SUFFIX
    return pid


def get(pid: str | None = None, path=None) -> dict:
    d = load(path)
    pid = pid or d["default"]
    if pid not in d["profiles"]:
        raise ValueError(f"unknown platform profile '{pid}' (known: {', '.join(d['profiles'])})")
    return {**d["profiles"][pid], "id": pid}


def _job_options(job: Path | None) -> dict:
    if not job:
        return {}
    try:
        j = json.loads((Path(job) / "job.json").read_text(encoding="utf-8"))
        o = j.get("options") if isinstance(j, dict) else None
        return o if isinstance(o, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def resolve(job: str | Path | None = None, plan: dict | None = None, platform: str | None = None, ad=None,
            path=None) -> dict:
    """The profile for a render. Precedence: explicit platform/ad -> plan.output.platform (+ plan.output.ad)
    -> job.json options.platform + options.ad -> default. An unknown name falls back to the default (with a note)."""
    o = (plan or {}).get("output") or {}
    opts = _job_options(Path(job) if job else None)
    tried = []
    for name, flag, src in ((platform, ad, "argument"), (o.get("platform"), o.get("ad"), "plan.output.platform"),
                            (opts.get("platform"), opts.get("ad"), "job.json options")):
        if name:
            pid = profile_id(name, flag if flag is not None else opts.get("ad"), path)
            if pid:
                return {**get(pid, path), "resolved_from": src}
            tried.append(f"{src}={name!r}")
    if opts.get("ad") is not None or ad is not None:  # ad flag without a platform: default platform's ad profile
        pid = profile_id(None, ad if ad is not None else opts.get("ad"), path)
        return {**get(pid, path), "resolved_from": "default platform + ad flag"}
    note = f"default (unknown: {', '.join(tried)})" if tried else "default"
    return {**get(None, path), "resolved_from": note}


# ---------------------------------------------------------------- geometry
def safe_fracs(p: dict) -> dict:
    """Safe area as fractions of the frame: x0, y0 (top-left) and x1, y1 (bottom-right)."""
    z = p.get("safe_zone") or {}
    return {"x0": float(z.get("left", 0)), "y0": float(z.get("top", 0)),
            "x1": 1 - float(z.get("right", 0)), "y1": 1 - float(z.get("bottom", 0))}


def safe_rect(p: dict, W: int, H: int) -> dict:
    """Safe area in pixels (inclusive start, exclusive end), rounded inwards."""
    f = safe_fracs(p)
    x0, y0 = math.ceil(W * f["x0"] - 1e-9), math.ceil(H * f["y0"] - 1e-9)
    x1, y1 = math.floor(W * f["x1"] + 1e-9), math.floor(H * f["y1"] + 1e-9)
    return {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "w": x1 - x0, "h": y1 - y0}


def caption_y(p: dict) -> float:
    """Default caption centre (fraction of height): the middle of the lower third of the safe area."""
    f = safe_fracs(p)
    return round(f["y1"] - (f["y1"] - f["y0"]) / 6, 4)


def text_y(p: dict) -> float:
    """Default on-screen text centre (fraction of height): the middle of the upper third of the safe area."""
    f = safe_fracs(p)
    return round(f["y0"] + (f["y1"] - f["y0"]) / 6, 4)


def caption_max_width(p: dict, W: int) -> int:
    """Widest a centred caption line may be: the safe width."""
    return safe_rect(p, W, 1)["w"]


# ---------------------------------------------------------------- encode limits
def bitrate_cap(p: dict, fps: float = 30) -> float:
    """Export video bitrate cap (Mbps) for this fps, never above the platform's published limit."""
    cap = float(p.get("max_bitrate_mbps_above_30fps") if fps > 30.5 and p.get("max_bitrate_mbps_above_30fps")
                else p.get("max_bitrate_mbps") or 12)
    lim = p.get("platform_max_bitrate_mbps")
    return min(cap, float(lim)) if lim else cap


def max_file_bytes(p: dict) -> int | None:
    mb = p.get("max_file_mb")
    return int(float(mb) * 1_000_000) if mb else None


def check_output(p: dict, stats: dict, width: int | None = None, height: int | None = None,
                 fps: float | None = None, cap_mbps: float | None = None) -> tuple[list[str], list[str]]:
    """File-level checks of a finished render against a profile. stats = render_edl.output_stats().
    Returns (issues, notes): an issue breaks a platform limit or the export cap; a note is guidance."""
    issues, notes = [], []
    name = p.get("label") or p.get("id")
    limit = max_file_bytes(p)
    if limit and stats.get("bytes", 0) > limit:
        issues.append(f"file is {stats['bytes'] / 1e6:.1f} MB, over {name}'s {p['max_file_mb']} MB limit")
    vm = stats.get("video_mbps")
    plim = p.get("platform_max_bitrate_mbps")
    if vm and plim and vm > float(plim):
        issues.append(f"video bitrate {vm} Mbps is over {name}'s {plim} Mbps limit")
    cap = cap_mbps if cap_mbps is not None else bitrate_cap(p, fps or p.get("fps") or 30)
    if vm and cap and vm > cap * BITRATE_TOLERANCE:
        issues.append(f"video bitrate {vm} Mbps is over the {cap:g} Mbps export cap")
    if stats.get("bytes", 0) > 100_000_000 and not (limit and stats["bytes"] > limit):
        notes.append(f"file is {stats['bytes'] / 1e6:.1f} MB (over 100 MB): slow to upload")
    dur = stats.get("duration")
    if dur:
        if p.get("min_duration_s") and dur < float(p["min_duration_s"]) - 0.05:
            issues.append(f"duration {dur:.2f} s is under {name}'s {p['min_duration_s']} s minimum")
        if p.get("max_duration_s") and dur > float(p["max_duration_s"]) + 0.05:
            issues.append(f"duration {dur:.2f} s is over {name}'s {p['max_duration_s']} s maximum")
    if width and height:
        ms = p.get("max_short_side_px")
        if ms and min(width, height) > int(ms):
            issues.append(f"{width}x{height} is above {name}'s {ms}p maximum")
        pa = p.get("aspect")
        if pa and ":" in pa:
            a, b = (float(x) for x in pa.split(":"))
            if abs(width / height - a / b) > 0.03:
                notes.append(f"{width}x{height} is not the profile's {pa} aspect")
    if fps:
        lo, hi = (p.get("fps_range") or [0, 1000])[:2]
        if not (float(lo) - 0.5 <= fps <= float(hi) + 0.5):
            issues.append(f"{fps:g} fps is outside {lo}-{hi} fps")
    vc = stats.get("video_codec")
    if vc and p.get("video_codecs") and vc not in p["video_codecs"]:
        issues.append(f"video codec {vc} is not one of {', '.join(p['video_codecs'])}")
    au = p.get("audio") or {}
    if stats.get("audio_codec") and au.get("codec") and stats["audio_codec"] != au["codec"]:
        notes.append(f"audio codec {stats['audio_codec']} (profile expects {au['codec']})")
    if stats.get("audio_rate") and au.get("sample_rate") and int(stats["audio_rate"]) != int(au["sample_rate"]):
        notes.append(f"audio sample rate {stats['audio_rate']} Hz (profile expects {au['sample_rate']} Hz)")
    return issues, notes


def summary(p: dict, W: int, H: int, fps: float) -> dict:
    """Compact view for agents and tool results."""
    return {"id": p["id"], "label": p.get("label"), "resolved_from": p.get("resolved_from"),
            "safe_zone": {k: p["safe_zone"][k] for k in ("top", "bottom", "left", "right", "basis")},
            "safe_rect_px": safe_rect(p, W, H), "frame": [W, H], "caption_y": caption_y(p), "text_y": text_y(p),
            "bitrate_cap_mbps": bitrate_cap(p, fps), "max_file_mb": p.get("max_file_mb"),
            "duration_s": [p.get("min_duration_s"), p.get("max_duration_s")],
            "length_notes": p.get("length_notes"), "cta_notes": p.get("cta_notes")}


def main():
    ap = argparse.ArgumentParser(description="Platform profiles (data/platforms.json): safe zone, caps, limits.")
    ap.add_argument("--list", action="store_true", help="list the profiles")
    ap.add_argument("--job", help="job folder: use its plan output size and job.json options")
    ap.add_argument("--profile", help="profile id, e.g. reels_ad")
    ap.add_argument("--platform", help="platform name (reels, shorts, tiktok, generic)")
    ap.add_argument("--ad", action="store_true", help="the ad version of --platform")
    ap.add_argument("--width", type=int)
    ap.add_argument("--height", type=int)
    ap.add_argument("--fps", type=float)
    a = ap.parse_args()
    try:
        if a.list:
            d = load()
            ok(default=d["default"], profiles={k: {"label": v.get("label"), "ad": v.get("ad"),
                                                    "safe_zone_basis": v["safe_zone"].get("basis")}
                                                for k, v in d["profiles"].items()})
            return
        plan = {}
        if a.job:
            pp = Path(a.job) / "plan" / "edit_plan.json"
            if pp.exists():
                try:
                    plan = json.loads(pp.read_text(encoding="utf-8"))
                except json.JSONDecodeError:
                    plan = {}
        p = resolve(a.job, plan, a.profile or a.platform, True if a.ad else None)
        o = plan.get("output") or {}
        W = a.width or int(o.get("width") or p["width"])
        H = a.height or int(o.get("height") or p["height"])
        fps = a.fps or float(o.get("fps") or p["fps"])
        ok(profile=summary(p, W, H, fps))
    except ValueError as e:
        die(str(e))


if __name__ == "__main__":
    main()
