#!/usr/bin/env python3
"""Deterministic renderer: turns plan/edit_plan.json into a finished video.

The agent decides *what* the edit is (the plan); this script decides *how* to
encode it, so renders are repeatable and never depend on hand-typed ffmpeg.

Stages:
  assemble  -> work/seg_*.mp4 per clip, then work/assembled.mp4 (cuts/xfades, speed, zoom, reframe)
  captions  -> work/captions.ass from assembled audio (needs faster-whisper)
  finish    -> output video: LUT grade, look, overlay graphics, text, captions, music + ducking, SFX, loudness
  all       -> assemble + captions (if enabled) + finish
  stills    -> preview frames of the finished look at given times without a full encode (--guides: safe zone box)

Platform: the job's profile (tools/platforms.py, data/platforms.json) sets the default frame size, the bitrate cap,
the default text and caption positions, and the safe zone that finish/stills warn about.

Usage:
  python3 tools/render_edl.py --job JOB --stage all
  python3 tools/render_edl.py --job JOB --stage stills --times 0.5,3,7.2
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import (HDR_NPL, IMAGE_EXT, FFmpegTimeout, contact_sheet, die, ffprobe, hdr_class, media_info,  # noqa: E402
                    media_seconds_cap, need, ok, run, run_ff, tonemap_filters, write_json)
import platforms  # noqa: E402
import brand as brandkit  # noqa: E402

XFADES = {"fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight", "wipeup", "wipedown",
          "slideleft", "slideright", "slideup", "slidedown", "smoothleft", "smoothright", "smoothup", "smoothdown",
          "circleopen", "circleclose", "radial", "zoomin", "hblur", "pixelize", "distance", "squeezeh", "squeezev",
          "hlslice", "hrslice", "diagtl", "diagbr", "rectcrop", "circlecrop", "fadegrays", "coverleft", "coverright",
          "revealleft", "revealright"}


def load_plan(job: Path, plan_path: Path | None) -> dict:
    p = plan_path or job / "plan" / "edit_plan.json"
    if not p.exists():
        die(f"plan not found: {p}")
    try:
        plan = json.loads(p.read_text())
    except json.JSONDecodeError as e:
        die(f"edit_plan.json is not valid JSON: {e}")
    if not plan.get("clips"):
        die("plan has no clips")
    o = plan.setdefault("output", {})
    prof = profile_of(job, plan)
    o.setdefault("width", int(prof.get("width") or 1080))
    o.setdefault("height", int(prof.get("height") or 1920))
    o.setdefault("fps", prof.get("fps") or 30)
    o.setdefault("path", "output/final.mp4")
    o.setdefault("crf", 18)
    o.setdefault("preset", "veryfast")
    if o.get("max_bitrate_mbps") is None:
        o["max_bitrate_mbps"] = default_bitrate_cap(float(o["fps"]), prof)
    return plan


def brand_of(job: Path, plan: dict) -> dict | None:
    """The brand kit (tools/brand.py; brand/brand.json or $SF_BRAND) for this job's platform, cached on the in-memory
    plan as "_brand". None when there is no brand (or SF_BRAND=none, or plan "brand": false): everything brand-free."""
    if "_brand" not in plan:
        b = None
        if plan.get("brand", True) is not False:
            try:
                b = brandkit.load(platform=profile_of(job, plan)["id"])
            except brandkit.BrandError as e:
                plan["_brand_error"] = str(e)
        plan["_brand"] = b
    return plan["_brand"]


LOGO_MARGIN = 0.02  # fraction of the frame between the logo and the safe-zone edge


def logo_overlay(job: Path, plan: dict) -> dict | None:
    """A logo bug from brand.logo, placed inside the platform safe zone, as a plan-style overlay; None when the brand
    has no logo file, the plan sets "logo": false, or the file is not a PNG/WebP (SVG is not decoded by this FFmpeg)."""
    b = brand_of(job, plan)
    want = plan.get("logo", True)
    if not b or want is False:
        return None
    lg = {**(b.get("logo") or {}), **(want if isinstance(want, dict) else {})}
    f = lg.get("file") or ""
    src = Path(f) if Path(f).is_absolute() else Path(brandkit.REPO) / f
    if not f or not src.is_file() or src.suffix.lower() not in (".png", ".webp"):
        return None
    mi = media_info(src)
    if not mi.get("width") or not mi.get("height"):
        return None
    o = plan["output"]
    W, H = int(o["width"]), int(o["height"])
    z = platforms.safe_fracs(profile_of(job, plan))
    wf = min(max(float(lg.get("max_width") or 0.16), float(lg.get("min_px") or 0) / W), z["x1"] - z["x0"])
    hf = wf * W * mi["height"] / mi["width"] / H
    place = str(lg.get("placement") or "top-right")
    x = {"left": z["x0"] + LOGO_MARGIN + wf / 2, "right": z["x1"] - LOGO_MARGIN - wf / 2}.get(
        place.split("-")[-1], (z["x0"] + z["x1"]) / 2)
    y = {"top": z["y0"] + LOGO_MARGIN + hf / 2, "bottom": z["y1"] - LOGO_MARGIN - hf / 2}.get(
        place.split("-")[0], (z["y0"] + z["y1"]) / 2)
    end = float(lg.get("end") or 36000)
    try:
        end = min(end, float(json.loads((wd(job) / "timeline.json").read_text()).get("duration") or end))
    except (OSError, ValueError):
        pass
    return {"src": str(src), "start": float(lg.get("start") or 0), "end": end, "x": round(x, 4), "y": round(y, 4),
            "width": round(wf, 4), "opacity": float(lg.get("opacity") or 1.0), "_logo": True}


def all_overlays(job: Path, plan: dict) -> list[dict]:
    lg = logo_overlay(job, plan)
    return list(plan.get("overlays") or []) + ([lg] if lg else [])


def profile_of(job: Path, plan: dict) -> dict:
    """The job's platform profile (tools/platforms.py): plan.output.platform, else job.json options, else the default.
    Cached on the in-memory plan as "_profile" (never written back)."""
    if not isinstance(plan.get("_profile"), dict):
        try:
            plan["_profile"] = platforms.resolve(job, plan)
        except ValueError as e:
            die(str(e))
    return plan["_profile"]


# ---------------------------------------------------------------- export encode (bitrate cap, file size)
BIG_FILE_BYTES = 100_000_000
BT709_TAGS = ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"]  # finish warns above this even when no platform limit is broken


def default_bitrate_cap(fps: float, profile: dict | None = None) -> float:
    """Video bitrate cap in Mbps from the platform profile (data/platforms.json): 12 up to 30 fps, 16 above in every
    current profile. An opinion set about 1.5x above YouTube's upload recommendation (8 / 12 Mbps for 1080p SDR at
    24-30 / 48-60 fps, [S2]), never above a platform's published limit (Instagram 25 Mbps, [S4])."""
    return float(platforms.bitrate_cap(profile or platforms.get(), fps))


def vbv_settings(cap_mbps: float, duration: float) -> dict:
    """x264 VBV numbers that keep the AVERAGE video bitrate at or under cap_mbps (CRF still sets the quality).

    maxrate = 0.97 x cap and bufsize = 2 x maxrate. x264 starts with the buffer vbv-init full (default 0.9), and those
    bits come on top of maxrate x duration, so a video that sits at the cap the whole time would average above it.
    vbv-init is scaled with the duration (0.015 per second, between 0.1 and 0.9) so the overshoot stays under 3%:
    average <= maxrate x (1 + 2 x vbv-init / duration) <= cap for anything 6.7 s or longer."""
    maxrate = cap_mbps * 0.97
    init = max(0.1, min(0.9, 0.015 * max(duration, 0.0)))
    return {"maxrate_kbps": int(maxrate * 1000), "bufsize_kbps": int(2 * maxrate * 1000), "vbv_init": round(init, 3)}


def final_video_args(o: dict, duration: float) -> list[str]:
    """libx264 settings for the delivered file: CRF + bitrate cap, High profile, closed 2 s GOP, yuv420p."""
    F = float(o["fps"])
    args = ["-c:v", "libx264", "-preset", str(o["preset"]), "-crf", str(o["crf"])]
    cap = float(o.get("max_bitrate_mbps") or 0)
    if cap > 0:  # 0 = no cap (e.g. an archive master); platform exports always have one
        v = vbv_settings(cap, duration)
        args += ["-maxrate", f"{v['maxrate_kbps']}k", "-bufsize", f"{v['bufsize_kbps']}k",
                 "-x264-params", f"vbv-init={v['vbv_init']}"]
    args += ["-profile:v", "high", "-g", str(max(1, round(F * 2))), "-flags", "+cgop", *BT709_TAGS,
             "-r", str(o["fps"]), "-pix_fmt", "yuv420p"]
    return args


def output_stats(path: Path) -> dict:
    """Bytes, duration and average bitrates (whole file and video stream) of a finished file."""
    d = ffprobe(path)
    fmt = d.get("format") or {}
    size = int(fmt.get("size") or path.stat().st_size)
    dur = float(fmt.get("duration") or 0)
    v = next((s for s in d.get("streams", []) if s.get("codec_type") == "video"), {})
    a = next((s for s in d.get("streams", []) if s.get("codec_type") == "audio"), {})
    vbr = float(v.get("bit_rate") or 0)
    abr = float(a.get("bit_rate") or 0)
    if not vbr and dur:  # some containers carry no per-stream bit_rate: everything but the audio
        vbr = max(size * 8 / dur - abr, 0)
    return {"bytes": size, "mb": round(size / 1e6, 2), "duration": round(dur, 3),
            "avg_mbps": round(size * 8 / dur / 1e6, 2) if dur else None,
            "video_mbps": round(vbr / 1e6, 2) if vbr else None,
            "audio_kbps": round(abr / 1e3) if abr else None,
            "video_codec": v.get("codec_name"), "video_profile": v.get("profile"), "pix_fmt": v.get("pix_fmt"),
            "audio_codec": a.get("codec_name"), "audio_rate": int(a["sample_rate"]) if a.get("sample_rate") else None}


def size_warnings(stats: dict, cap_mbps: float) -> list[str]:
    w = []
    if stats["bytes"] > BIG_FILE_BYTES:
        w.append(f"file is {stats['mb']} MB (over 100 MB)")
    if cap_mbps and stats.get("video_mbps") and stats["video_mbps"] > cap_mbps:
        w.append(f"average video bitrate {stats['video_mbps']} Mbps is over the {cap_mbps:g} Mbps cap")
    return w


WORK = "work"  # working folder inside the job; export_versions.py renders each version in work/versions/<name>


def wd(job: Path) -> Path:
    """The job's working folder (work/, or --workdir)."""
    return job / WORK


def rp(job: Path, p: str | None) -> Path | None:
    if not p:
        return None
    q = Path(p)
    return q if q.is_absolute() else job / q


def atempo_chain(speed: float) -> str:
    parts = []
    s = speed
    while s > 2.0:
        parts.append("atempo=2.0")
        s /= 2.0
    while s < 0.5:
        parts.append("atempo=0.5")
        s /= 0.5
    parts.append(f"atempo={s:.5f}")
    return ",".join(parts)


RAMP_STEPS = 10        # constant-speed pieces per changing section of a speed ramp (spec: 8-12)
RAMP_BLUR_ABOVE = 1.5  # ramp_blur: frame blending (tmix) on pieces faster than this
INTERP_MAX_S = 3.0     # interpolate (minterpolate) only short slow-motion clips: it is slow on CPU


def ramp_steps(c: dict) -> list[tuple[float, float, float]] | None:
    """clips[].speed_ramp [{t: seconds into the clip's source range, speed}] -> constant-speed pieces
    (source start, source end, speed), relative to `in`. Speed is linear in source time between points and held
    before the first / after the last; each changing section gets RAMP_STEPS pieces whose speed keeps that section's
    exact duration (integral of ds / speed). None when the clip has no (valid) ramp."""
    pts = c.get("speed_ramp")
    if not isinstance(pts, list) or len(pts) < 2 or c.get("in") is None:
        return None
    try:
        pts = sorted((float(p["t"]), max(0.05, float(p["speed"]))) for p in pts)
    except (KeyError, TypeError, ValueError):
        return None
    span = float(c["out"]) - float(c["in"])
    knots = [(0.0, pts[0][1])] + [(min(max(t, 0.0), span), v) for t, v in pts] + [(span, pts[-1][1])]
    out = []
    for (t0, v0), (t1, v1) in zip(knots, knots[1:]):
        if t1 - t0 < 1e-4:
            continue
        n = 1 if abs(v1 - v0) < 1e-6 else RAMP_STEPS
        for k in range(n):
            a, b = t0 + (t1 - t0) * k / n, t0 + (t1 - t0) * (k + 1) / n
            va, vb = v0 + (v1 - v0) * (a - t0) / (t1 - t0), v0 + (v1 - v0) * (b - t0) / (t1 - t0)
            dur = (b - a) / va if abs(vb - va) < 1e-9 else (b - a) * math.log(vb / va) / (vb - va)
            out.append((round(a, 5), round(b, 5), (b - a) / dur))
    return out or None


def src_to_out(c: dict, t_src: float) -> float:
    """Output seconds (from the clip's first frame) of a source time inside the clip, speed and ramp included."""
    t_in = float(c.get("in", 0) or 0)
    steps = ramp_steps(c)
    if not steps:
        return (t_src - t_in) / float(c.get("speed", 1.0) or 1.0)
    rel, out = t_src - t_in, 0.0
    for a, b, v in steps:
        if rel <= a:
            break
        out += (min(rel, b) - a) / v
    if rel > steps[-1][1]:
        out += (rel - steps[-1][1]) / steps[-1][2]
    if rel < 0:
        out = rel / steps[0][2]
    return out


def clip_duration(c: dict) -> float:
    if c.get("duration") is not None and ("in" not in c or "out" not in c):
        return float(c["duration"])
    steps = ramp_steps(c)
    if steps:
        d = sum((b - a) / v for a, b, v in steps)
    else:
        d = (float(c["out"]) - float(c["in"])) / float(c.get("speed", 1.0) or 1.0)
    if d <= 0.04:
        die(f"clip has non-positive duration: {c}")
    return d


# ---------------------------------------------------------------- assemble
STAB_SHIFT = 32    # deshake search range in source pixels (rx = ry; the filter allows 0-64)
STAB_CROP = 0.03   # crop-in after deshake, a fraction of each side's length, hides most of the mirrored edge
STAB_MAX_SIDE = 1920  # sources above this long side are scaled down before deshake (speed; shift is in these pixels)


def stabilise_opts(c: dict) -> dict | None:
    """clips[].stabilise (alias stabilize): true, or {"shift": 8-64 px, "crop": 0-0.2}. None when off."""
    v = c.get("stabilise", c.get("stabilize"))
    if not v:
        return None
    o = v if isinstance(v, dict) else {}
    shift = int(max(4, min(64, float(o.get("shift", STAB_SHIFT)))))
    crop = max(0.0, min(0.2, float(o.get("crop", STAB_CROP))))
    return {"shift": shift, "crop": crop}


def stabilise_filters(c: dict, src_w: int | None, src_h: int | None) -> list[str]:
    """deshake (translation only: no rotation or rolling-shutter fix) with mirrored edges, then a centred crop-in."""
    st = stabilise_opts(c)
    if not st:
        return []
    vf = []
    if src_w and src_h and max(src_w, src_h) > STAB_MAX_SIDE:
        vf.append(f"scale={STAB_MAX_SIDE}:-2" if src_w >= src_h else f"scale=-2:{STAB_MAX_SIDE}")
    vf.append(f"deshake=rx={st['shift']}:ry={st['shift']}:edge=mirror")
    if st["crop"] > 0:
        k = 1 - st["crop"]
        vf.append(f"crop=trunc(iw*{k:.4f}/2)*2:trunc(ih*{k:.4f}/2)*2")
    return vf


def abs_esc(p: Path) -> str:
    return p.resolve().as_posix().replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


_LOG_CACHE: dict = {}


def color_pre(job: Path, c: dict, src: Path) -> tuple[list[str], dict | None]:
    """Filters that bring a video source to SDR BT.709 before the clip chain, and what was done.
    clips[].input_lut (a camera's .cube, e.g. Apple's Apple Log LUT) wins; HLG/PQ are tone-mapped; log footage without
    a LUT is left alone and reported (never guessed)."""
    if c.get("input_lut"):
        lut = rp(job, c["input_lut"])
        if not lut or not lut.exists():
            die(f"input_lut not found: {c['input_lut']}")
        return [f"lut3d=file='{abs_esc(lut)}'", "format=yuv420p"], {"input_lut": c["input_lut"]}
    cls = hdr_class(src)
    if cls:
        return tonemap_filters(src), {"hdr": cls, "tonemap": "mobius", "npl": HDR_NPL}
    key = str(src.resolve())
    if key not in _LOG_CACHE:
        try:
            from preflight import stream_info  # noqa: E402
            _LOG_CACHE[key] = stream_info(src).get("transfer_class") == "log"
        except Exception:
            _LOG_CACHE[key] = False
    return [], ({"log": True} if _LOG_CACHE[key] else None)


def path_expr(points: list[dict], axis: str, t_in: float, speed: float, c: dict | None = None) -> str:
    """ffmpeg expression of a focus_path axis over the segment's output time t: linear between keyframes, held before
    the first and after the last. Keyframe t values are source seconds (mapped through the clip's speed or ramp)."""
    pts = sorted(points, key=lambda p: float(p["t"]))
    T = [src_to_out(c, float(p["t"])) if c is not None else (float(p["t"]) - t_in) / speed for p in pts]
    V = [min(max(float(p[axis]), 0.0), 1.0) for p in pts]
    expr = f"{V[-1]:.4f}"
    for k in range(len(pts) - 2, -1, -1):
        a, b = T[k], T[k + 1]
        if b - a < 1e-6:
            continue
        expr = f"if(lt(t,{b:.4f}),{V[k]:.4f}+({V[k + 1] - V[k]:.4f})*(t-{a:.4f})/{b - a:.4f},{expr})"
    return f"if(lt(t,{T[0]:.4f}),{V[0]:.4f},{expr})"


def reframe_crop(c: dict, W: int, H: int, speed: float) -> str:
    """The crop after the cover scale: a fixed window from focus_x/focus_y, or one that follows clips[].focus_path
    (subject centre per source second, from tools/find_subject.py) and keeps the subject centred where it can."""
    path = c.get("focus_path")
    if isinstance(path, list) and path and all(isinstance(p, dict) and {"t", "x", "y"} <= set(p) for p in path):
        t_in = float(c.get("in", 0) or 0)
        ux, uy = path_expr(path, "x", t_in, speed, c), path_expr(path, "y", t_in, speed, c)
        return f"crop={W}:{H}:'clip(({ux})*iw-{W}/2,0,iw-{W})':'clip(({uy})*ih-{H}/2,0,ih-{H})'"
    fx, fy = float(c.get("focus_x", 0.5)), float(c.get("focus_y", 0.5))
    return f"crop={W}:{H}:'(iw-{W})*{fx:.4f}':'(ih-{H})*{fy:.4f}'"


def segment_filters(c: dict, is_img: bool, W: int, H: int, F: int, D: float,
                    src_w: int | None = None, src_h: int | None = None, pre: list[str] | None = None) -> list[str]:
    """The per-clip picture chain: (to SDR), (stabilise), speed, cover-scale + reframe crop, zoom, flash, fade, fps."""
    speed = float(c.get("speed", 1.0) or 1.0)
    z = c.get("zoom") or {}
    z0, z1 = float(z.get("from", 1.0)), float(z.get("to", z.get("from", 1.0)))
    timing = ["__RAMP__"] if (not is_img and ramp_steps(c)) else [f"setpts=(PTS-STARTPTS)/{speed:.5f}"]
    if not is_img and c.get("interpolate") and speed < 1 and not ramp_steps(c) and D <= INTERP_MAX_S:
        timing.append(f"minterpolate=fps={F}:mi_mode=mci:mc_mode=aobmc:vsbmc=1")  # real in-between frames
    vf = [] if is_img else list(pre or []) + stabilise_filters(c, src_w, src_h) + timing
    vf += [
        f"scale='if(gt(a,{W}/{H}),-2,{W})':'if(gt(a,{W}/{H}),{H},-2)'",
        reframe_crop(c, W, H, speed),
    ]
    if abs(z0 - 1) > 1e-3 or abs(z1 - 1) > 1e-3:
        Z = f"({z0:.4f}+({z1 - z0:.4f})*min(t/{D:.4f},1))"
        # zoom.x / zoom.y (0..1, default 0.5 = centre) anchor the zoom: x 0.2 keeps the left side and crops more
        # from the right (e.g. to push a bystander at the right edge out of frame)
        zx = min(1.0, max(0.0, float(z.get("x", 0.5))))
        zy = min(1.0, max(0.0, float(z.get("y", 0.5))))
        cx = f"'(iw-{W})/2'" if abs(zx - 0.5) < 1e-6 else f"'(iw-{W})*{zx:.4f}'"
        cy = f"'(ih-{H})/2'" if abs(zy - 0.5) < 1e-6 else f"'(ih-{H})*{zy:.4f}'"
        vf += [f"scale=w='trunc({W}*{Z}/2)*2':h='trunc({H}*{Z}/2)*2':eval=frame",
               f"crop={W}:{H}:{cx}:{cy}"]
    if c.get("flash"):
        vf.append("fade=t=in:st=0:d=0.12:color=white")
    if c.get("fade_in_black"):
        vf.append(f"fade=t=in:st=0:d={float(c['fade_in_black']):.3f}")
    vf += [f"fps={F}", "setsar=1", "format=yuv420p"]
    return vf


def render_segment(job: Path, c: dict, i: int, W: int, H: int, F: int, crf: int, preset: str) -> tuple[Path, float, dict | None]:
    src = rp(job, c["src"])
    if not src or not src.exists():
        die(f"clip {i}: source not found: {c.get('src')}")
    is_img = src.suffix.lower() in IMAGE_EXT
    speed = float(c.get("speed", 1.0) or 1.0)
    D = clip_duration(c)
    mi = media_info(src) if not is_img else {}
    pre, cinfo = color_pre(job, c, src) if not is_img else ([], None)
    vf = segment_filters(c, is_img, W, H, F, D, mi.get("width"), mi.get("height"), pre)

    cmd = ["ffmpeg", "-y", "-v", "error"]
    if is_img:
        cmd += ["-loop", "1", "-framerate", str(F), "-t", f"{D:.4f}", "-i", str(src)]
    else:
        cmd += ["-ss", f"{float(c['in']):.4f}", "-t", f"{float(c['out']) - float(c['in']):.4f}", "-i", str(src)]
    has_a = (not is_img) and mi.get("has_audio") and not c.get("mute")
    if not has_a:
        cmd += ["-f", "lavfi", "-t", f"{D:.4f}", "-i", "anullsrc=r=48000:cl=stereo"]
    steps = ramp_steps(c) if not is_img else None
    gain = float(c.get("gain_db", 0))
    if steps:  # speed ramp: constant-speed pieces of the source, joined (picture and sound cut the same way)
        k = vf.index("__RAMP__")
        head, tail, n = vf[:k] or ["null"], vf[k + 1:], len(steps)
        blur = bool(c.get("ramp_blur"))
        fc = f"[0:v]{','.join(head)},split={n}" + "".join(f"[rs{j}]" for j in range(n))
        for j, (a, b, v) in enumerate(steps):
            tm = "tmix=frames=3," if blur and v > RAMP_BLUR_ABOVE else ""
            fc += f";[rs{j}]trim=start={a:.5f}:end={b:.5f},{tm}setpts=(PTS-STARTPTS)/{v:.5f}[rp{j}]"
        fc += ";" + "".join(f"[rp{j}]" for j in range(n)) + f"concat=n={n}:v=1:a=0[rv];[rv]{','.join(tail)}[v]"
        if has_a:
            # each piece of sound at its own tempo, then padded/trimmed to that piece's exact picture length, so the
            # small loss atempo has at the end of a short piece cannot add up (unpadded: 0.24 s early after a 1 s ramp)
            fc += f";[0:a]asplit={n}" + "".join(f"[ra{j}]" for j in range(n))
            for j, (a, b, v) in enumerate(steps):
                fc += (f";[ra{j}]atrim=start={a:.5f}:end={b:.5f},asetpts=PTS-STARTPTS,aresample=48000,"
                       f"{atempo_chain(v)},apad,atrim=duration={(b - a) / v:.6f}[rq{j}]")
            # apad=whole_dur after the multi-input concat (see jl_audio: plain apad + atrim after a multi-input
            # filter may never end); the output -t D is the hard stop
            fc += (";" + "".join(f"[rq{j}]" for j in range(n)) + f"concat=n={n}:v=0:a=1,"
                   f"aformat=channel_layouts=stereo,volume={gain}dB,apad=whole_dur={D:.4f},atrim=duration={D:.4f}[a]")
    else:
        fc = f"[0:v]{','.join(vf)}[v]"
    if has_a:
        if not steps:
            fc += (f";[0:a]asetpts=PTS-STARTPTS,{atempo_chain(speed)},aresample=48000,"
                   f"aformat=channel_layouts=stereo,volume={gain}dB,apad,atrim=duration={D:.4f}[a]")
        amap = "[a]"
    else:
        amap = "1:a"
    out = wd(job) / f"seg_{i:03d}.mp4"
    tags = BT709_TAGS if pre else []  # converted clips are BT.709 now; SDR segments stay byte-identical
    cmd += ["-filter_complex", fc, "-map", "[v]", "-map", amap, "-t", f"{D:.4f}",
            "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-r", str(F), *tags,
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", str(out)]
    run(cmd, max_seconds=D + 5)
    real = media_info(out).get("duration", D)
    return out, float(real), cinfo


JL_FADE = 0.02  # seconds of crossfade at an audio edit


def jl_audio(job: Path, plan: dict, starts: list[float], durs: list[float], L: float) -> dict:
    """J and L cuts: rebuild the cut's sound track with audio edits moved off the picture cuts.
    clips[i].audio_lead = this clip's sound starts that much before its picture (J-cut, replaces the end of the
    previous clip's sound); clips[i].audio_tail = this clip's sound runs on that much over the next clip's picture
    (L-cut). Each clip's sound fills [its audio edit in, its audio edit out], taken from its source at the clip's
    speed, with a short crossfade at every edit. The picture and the total length do not change."""
    clips, n = plan["clips"], len(plan["clips"])
    notes: list[str] = []
    cut = [0.0] * (n + 1)
    xf = [JL_FADE] * (n + 1)
    for i in range(1, n):
        overlap = max(0.0, starts[i - 1] + durs[i - 1] - starts[i])  # xfade transitions overlap their neighbours
        cut[i] = starts[i] + overlap / 2
        xf[i] = max(JL_FADE, overlap / 2)
    cut[n] = L
    lead = [float(c.get("audio_lead") or 0) for c in clips]
    tail = [float(c.get("audio_tail") or 0) for c in clips]
    for i, c in enumerate(clips):
        if (lead[i] or tail[i]) and ramp_steps(c):
            notes.append(f"clip {i}: audio_lead/audio_tail are ignored on a speed-ramped clip")
            lead[i] = tail[i] = 0.0
    e = [0.0] * (n + 1)
    e[n] = L
    for i in range(1, n):
        want = cut[i] - lead[i] + tail[i - 1]
        lo, hi = e[i - 1] + 0.05, cut[i + 1] - 0.05
        e[i] = min(max(want, lo), hi)
        if abs(e[i] - want) > 1e-3:
            notes.append(f"audio edit {i - 1}/{i} clamped to {e[i]:.2f} s (asked {want:.2f} s)")
    inputs, parts, labels = [], [], []
    for i, c in enumerate(clips):
        src = rp(job, c["src"])
        if src.suffix.lower() in IMAGE_EXT or c.get("mute") or not media_info(src).get("has_audio"):
            continue
        wa, wb = max(0.0, e[i] - (xf[i] if i else 0)), min(L, e[i + 1] + (xf[i + 1] if i + 1 < n else 0))
        if wb - wa < 0.02:
            continue
        sp = float(c.get("speed", 1.0) or 1.0)
        sa = float(c["in"]) + (wa - starts[i]) * sp
        sb = float(c["in"]) + (wb - starts[i]) * sp
        pad = 0.0
        if sa < 0:
            notes.append(f"clip {i}: the source starts {-sa / sp:.2f} s too late for its J-cut: silence there")
            pad, sa = -sa / sp, 0.0
        k = len(labels)
        inputs += ["-ss", f"{sa:.4f}", "-t", f"{max(sb - sa, 0.02):.4f}", "-i", str(src)]
        fin = xf[i] if i else 0
        fout = xf[i + 1] if i + 1 < n else 0
        chain = [f"[{k}:a]asetpts=PTS-STARTPTS", atempo_chain(sp), "aresample=48000", "aformat=channel_layouts=stereo",
                 f"volume={float(c.get('gain_db', 0))}dB"]
        if pad:
            chain.append(f"adelay={int(pad * 1000)}|{int(pad * 1000)}")
        chain += ["apad", f"atrim=duration={wb - wa:.4f}"]
        if fin:
            chain.append(f"afade=t=in:d={fin * 2:.4f}")
        if fout:
            chain.append(f"afade=t=out:st={max(wb - wa - fout * 2, 0):.4f}:d={fout * 2:.4f}")
        chain.append(f"adelay={int(round(wa * 1000))}|{int(round(wa * 1000))}")
        parts.append(",".join(chain) + f"[j{k}]")
        labels.append(f"[j{k}]")
    wav = wd(job) / "jl_audio.wav"
    if labels:
        # apad=whole_dur, not apad + atrim: after a multi-input amix, "apad,atrim=duration" never ends (FFmpeg 9.1;
        # it filled the disk once). The output -t below is a second, hard stop.
        fc = ";".join(parts) + f";{''.join(labels)}amix=inputs={len(labels)}:normalize=0:duration=longest," \
             f"apad=whole_dur={L:.4f},atrim=duration={L:.4f}[ja]"
        run(["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", fc, "-map", "[ja]", "-t", f"{L:.4f}",
             "-c:a", "pcm_s24le", str(wav)], max_seconds=L + 5)  # -t: a hard stop, whatever the graph does
    else:
        run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-t", f"{L:.4f}", "-i", "anullsrc=r=48000:cl=stereo",
             "-c:a", "pcm_s24le", str(wav)], max_seconds=L + 5)
    asm = wd(job) / "assembled.mp4"
    tmp = wd(job) / "assembled_jl.mp4"
    run(["ffmpeg", "-y", "-v", "error", "-i", str(asm), "-i", str(wav), "-map", "0:v", "-map", "1:a", "-c:v", "copy",
         "-c:a", "aac", "-b:a", "192k", "-t", f"{L:.4f}", str(tmp)], max_seconds=L + 5)
    tmp.replace(asm)
    edits = [{"between": [i - 1, i], "picture_cut": round(cut[i], 3), "audio_cut": round(e[i], 3),
              "offset": round(e[i] - cut[i], 3)} for i in range(1, n) if abs(e[i] - cut[i]) > 1e-3]
    return {"audio_edits": edits, **({"notes": notes} if notes else {})}


def assemble(job: Path, plan: dict) -> dict:
    o = plan["output"]
    W, H, F = int(o["width"]), int(o["height"]), int(o["fps"])
    wd(job).mkdir(parents=True, exist_ok=True)
    segs, durs, colour = [], [], {}
    for i, c in enumerate(plan["clips"]):
        s, d, ci = render_segment(job, c, i, W, H, F, 16, o["preset"])
        segs.append(s)
        durs.append(d)
        if ci:
            colour[i] = ci
    inputs = []
    for s in segs:
        inputs += ["-i", str(s)]
    parts = [f"[{i}:v]settb=AVTB,setpts=PTS-STARTPTS[v{i}];[{i}:a]asetpts=PTS-STARTPTS[a{i}]" for i in range(len(segs))]
    cv, ca, L = "v0", "a0", durs[0]
    starts = [0.0]
    for i in range(1, len(segs)):
        t = plan["clips"][i].get("transition_in") or {"type": "cut"}
        typ = t.get("type", "cut")
        if typ == "cut" or typ not in XFADES:
            parts.append(f"[{cv}][{ca}][v{i}][a{i}]concat=n=2:v=1:a=1[vc{i}][ac{i}]")
            starts.append(L)
            L += durs[i]
        else:
            T = max(0.04, min(float(t.get("dur", 0.3)), durs[i] / 2, L / 2))
            parts.append(f"[{cv}][v{i}]xfade=transition={typ}:duration={T:.4f}:offset={L - T:.4f}[vc{i}]")
            parts.append(f"[{ca}][a{i}]acrossfade=d={T:.4f}[ac{i}]")
            starts.append(L - T)
            L = L + durs[i] - T
        cv, ca = f"vc{i}", f"ac{i}"
    out = wd(job) / "assembled.mp4"
    cmd = ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", ";".join(parts), "-map", f"[{cv}]", "-map", f"[{ca}]",
           "-c:v", "libx264", "-preset", o["preset"], "-crf", "16", "-r", str(F), "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "192k", str(out)]
    run(cmd, max_seconds=L + 5)  # the guard adds -t L+5: the cut can't run past its planned length
    timeline = {"duration": round(L, 3), "clips": [
        {"i": i, "src": c["src"], "start": round(starts[i], 3), "dur": round(durs[i], 3), "note": c.get("note")}
        for i, c in enumerate(plan["clips"])]}
    jl = None
    if any(float(c.get("audio_lead") or 0) or float(c.get("audio_tail") or 0) for c in plan["clips"]):
        jl = jl_audio(job, plan, starts, durs, L)
        timeline["audio_edits"] = jl["audio_edits"]
    write_json(wd(job) / "timeline.json", timeline)
    stab = [i for i, c in enumerate(plan["clips"]) if stabilise_opts(c) and rp(job, c["src"]).suffix.lower() not in IMAGE_EXT]
    res = {"assembled": str(out), "duration": round(L, 3), "clips": len(segs), "stabilised_clips": stab}
    if jl:
        res["jl_cuts"] = jl
    ramps = [i for i, c in enumerate(plan["clips"]) if ramp_steps(c)]
    if ramps:
        res["speed_ramps"] = ramps
    if colour:
        res["hdr_clips"] = {i: v["hdr"] for i, v in colour.items() if v.get("hdr")}
        res["input_lut_clips"] = [i for i, v in colour.items() if v.get("input_lut")]
        logs = [i for i, v in colour.items() if v.get("log")]
        if logs:
            res["log_clips"] = logs
            res["warnings"] = [f"clips {logs} look like log footage (flat colour profile): they are not converted. Add the "
                               "camera's conversion LUT as clips[].input_lut (for Apple Log: Apple's Apple Log to Rec.709 "
                               "LUT), or export the clips with a normal colour profile."]
    return res


# ---------------------------------------------------------------- captions
def captions(job: Path, plan: dict, retranscribe: bool = False) -> dict:
    """work/captions.ass + work/captions.srt from work/transcript.json. The transcript is made (faster-whisper on
    work/assembled.mp4) only when it is missing, belongs to another cut, or --retranscribe is given; word fixes made
    in it (make_captions.py --edit, the studio) are kept and used."""
    cap = plan.get("captions") or {}
    if not cap.get("enabled"):
        return {"captions": "disabled"}
    if cap.get("file"):
        return {"captions": str(rp(job, cap["file"]))}
    o = plan["output"]
    asm = wd(job) / "assembled.mp4"
    tr = wd(job) / "transcript.json"
    sig = timeline_sig(job)
    note = None
    have = None
    if tr.exists() and not retranscribe:
        try:
            have = json.loads(tr.read_text())
        except json.JSONDecodeError:
            have = None
    reuse = bool(have) and (have.get("timeline_sig") == sig or have.get("edited"))
    if reuse and have.get("timeline_sig") != sig:
        note = ("transcript.json has word fixes but was made for an earlier cut: kept as is; its times may not match "
                "this cut (re-run with --retranscribe to start over, which drops the fixes)")
    style = json.dumps(cap.get("style") or {})
    args = [sys.executable, str(Path(__file__).parent / "make_captions.py"), "--transcript", str(tr),
            "--out", str(wd(job) / "captions.ass"), "--srt", str(wd(job) / "captions.srt"),
            "--width", str(o["width"]), "--height", str(o["height"]), "--style", style,
            "--platform", profile_of(job, plan)["id"], "--duration", f"{media_info(asm).get('duration', 0):.3f}"]
    if not reuse:
        args += ["--media", str(asm), "--timeline-sig", sig or ""]
    if brand_of(job, plan) is None:
        args.append("--no-brand")
    p = subprocess.run(args, capture_output=True, text=True)
    if p.returncode != 0:
        return {"captions": "failed", "detail": (p.stdout + p.stderr)[-800:]}
    try:
        r = json.loads(p.stdout)
    except json.JSONDecodeError:
        r = {}
    out = {"captions": str(wd(job) / "captions.ass"), "srt": str(wd(job) / "captions.srt"),
           "transcript": str(tr), "transcribed": not reuse, "check": r.get("check")}
    if note:
        out["note"] = note
    return out


# ---------------------------------------------------------------- finish
def esc_rel(job: Path, p: Path) -> str:
    """Filter-arg path: relative to job dir (ffmpeg runs with cwd=job) so no drive colons to escape."""
    try:
        s = p.resolve().relative_to(job.resolve()).as_posix()
    except ValueError:
        s = p.resolve().as_posix()
    return s.replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


def look_chain(job: Path, plan: dict) -> list[str]:
    """Grade + look: applied to the footage only (graphics/text sit on top, ungraded)."""
    vf = []
    g = plan.get("grade") or {}
    lut = rp(job, g.get("lut"))
    if lut and lut.exists():
        vf.append(f"lut3d=file='{esc_rel(job, lut)}'")
    look = plan.get("look") or {}
    eq = []
    for k, d in (("contrast", 1.0), ("saturation", 1.0), ("brightness", 0.0), ("gamma", 1.0)):
        if k in look and abs(float(look[k]) - d) > 1e-3:
            eq.append(f"{k}={float(look[k]):.3f}")
    if eq:
        vf.append("eq=" + ":".join(eq))
    if look.get("vignette"):
        vf.append("vignette=PI/5")
    if float(look.get("sharpen", 0)) > 0:
        vf.append(f"unsharp=5:5:{float(look['sharpen']):.2f}")
    if int(look.get("grain", 0)) > 0:
        vf.append(f"noise=alls={int(look['grain'])}:allf=t")
    return vf or ["null"]


def drawtext_filter(job: Path, plan: dict, k: int, t: dict) -> str:
    H = plan["output"]["height"]
    tf = wd(job) / f"text_{k}.txt"
    tf.parent.mkdir(parents=True, exist_ok=True)
    tf.write_text(str(t.get("text", "")))
    size = int(t.get("size", round(H * 0.045)))
    x = t.get("x", "center")
    xs = "(w-text_w)/2" if x == "center" else f"w*{float(x):.3f}-text_w/2"
    ys = f"h*{float(t['y'] if t.get('y') is not None else platforms.text_y(profile_of(job, plan))):.3f}-text_h/2"
    font = f":fontfile='{esc_rel(job, rp(job, t['fontfile']))}'" if t.get("fontfile") else f":font='{t.get('font', 'Sans')}'"
    box = ":box=1:boxcolor=black@0.55:boxborderw=18" if t.get("box") else ""
    return (f"drawtext=textfile='{esc_rel(job, tf)}'{font}:fontsize={size}:fontcolor={t.get('color', 'white')}"
            f":borderw={int(t.get('stroke', 4))}:bordercolor=black@0.85{box}:x={xs}:y={ys}"
            f":enable='between(t,{float(t.get('start', 0)):.3f},{float(t.get('end', 9999)):.3f})'")


def text_chain(job: Path, plan: dict) -> list[str]:
    """Text overlays + burned captions (drawn last, on top of everything). Texts drawn behind the subject are not
    here: video_graph draws them under the person mask."""
    behind = behind_subject(job, plan)
    vf = [drawtext_filter(job, plan, k, t) for k, t in enumerate(plan.get("texts") or [])
          if not (behind and t.get("behind_subject"))]
    cap = plan.get("captions") or {}
    ass = rp(job, cap.get("file")) if cap.get("file") else wd(job) / "captions.ass"
    if cap.get("enabled") and ass and ass.exists():
        filt = "subtitles" if ass.suffix.lower() == ".srt" else "ass"
        fonts = ""
        cf = (brandkit.caption_defaults(brand_of(job, plan)) or {}).get("fontfile")
        if cf and Path(cf).is_file():  # libass finds the brand font by family name only in a fontsdir
            fonts = f":fontsdir='{abs_esc(Path(cf).parent)}'"
        vf.append(f"{filt}='{esc_rel(job, ass)}'{fonts}")
    return vf


# ---------------------------------------------------------------- text / graphics behind the subject (T27)
def behind_subject(job: Path, plan: dict) -> dict | None:
    """The person mask for texts[]/overlays[] marked "behind_subject": true, made once per cut with Apple Vision
    (tools/subject_mask.py, cached in work/masks/). None when nothing is marked or the mask cannot be made (then the
    elements are drawn on top as usual and plan["_behind_note"] says why)."""
    if "_behind" in plan:
        return plan["_behind"]
    plan["_behind"] = None
    items = [t for t in plan.get("texts") or [] if t.get("behind_subject")] + \
            [o for o in plan.get("overlays") or [] if o.get("behind_subject")]
    if not items:
        return None
    asm = wd(job) / "assembled.mp4"
    if not asm.exists():
        plan["_behind_note"] = "behind_subject needs work/assembled.mp4 (run --stage assemble first)"
        return None
    import subject_mask as SM
    spans = merge_segments([(float(i.get("start", 0)), float(i.get("end", i.get("start", 0) + 2))) for i in items], 0.0)
    long = [f"{a:.2f}-{b:.2f}" for a, b in spans if b - a > SM.MAX_RANGE + 1e-6]
    if long:
        plan["_behind_note"] = (f"behind_subject ranges {long} are longer than {SM.MAX_RANGE:g} s: drawn on top instead "
                                "(person masks are limited to short ranges)")
        return None
    st = asm.stat()
    key = {"ranges": [[a, b] for a, b in spans], "assembled": [st.st_size, st.st_mtime_ns], "scale": 0.5,
           "quality": "balanced"}
    mdir = wd(job) / "masks"
    mask, meta = mdir / "subject.mkv", mdir / "subject.json"
    try:
        if mask.exists() and meta.exists() and json.loads(meta.read_text()).get("key") == key:
            plan["_behind"] = {**json.loads(meta.read_text()), "mask": str(mask), "cached": True}
            return plan["_behind"]
    except (OSError, json.JSONDecodeError):
        pass
    if not SM.vision_available():
        plan["_behind_note"] = "behind_subject needs Apple Vision (pyobjc-framework-Vision): drawn on top instead"
        return None
    try:
        res = SM.make_mask(asm, [(a, b) for a, b in spans], mask, 0.5, "balanced")
    except SystemExit:
        plan["_behind_note"] = "the person mask could not be made: behind_subject elements are drawn on top"
        return None
    write_json(meta, {"key": key, **res})
    plan["_behind"] = {"key": key, **res, "mask": str(mask), "cached": False}
    return plan["_behind"]


def video_graph(job: Path, plan: dict, first_input: int, seek: float | None = None) -> tuple[list[str], list[str], str]:
    """Build the finished-picture graph on input 0.
    Returns (extra ffmpeg input args, filter_complex parts, output label).
    Overlay graphics (plan.overlays) are extra inputs starting at index `first_input`. Elements marked
    behind_subject are drawn on the picture first and the person (picture x person mask) is laid back on top.
    seek: the time input 0 starts at (stills), so the mask input is seeked the same way."""
    W, H = int(plan["output"]["width"]), int(plan["output"]["height"])
    args: list[str] = []
    parts = [f"[0:v]{','.join(look_chain(job, plan))}[vg0]"]
    cur = "vg0"
    idx = first_input
    behind = behind_subject(job, plan)
    overlays = all_overlays(job, plan)

    def add_overlay(k: int, ov: dict):
        nonlocal cur, idx
        src = rp(job, ov.get("src"))
        if not src or not src.exists():
            die(f"overlay {k}: source not found: {ov.get('src')}")
        start = float(ov.get("start", 0))
        end = float(ov.get("end", start + 2))
        if src.suffix.lower() in IMAGE_EXT:
            args.extend(["-loop", "1", "-t", f"{end:.3f}", "-i", str(src.resolve())])
        else:
            if src.suffix.lower() == ".webm":  # use libvpx so VP8/VP9 alpha channels survive decoding
                codec = next((st.get("codec_name") for st in ffprobe(src).get("streams", []) if st.get("codec_type") == "video"), "")
                if codec in ("vp9", "vp8"):
                    args.extend(["-c:v", "libvpx-vp9" if codec == "vp9" else "libvpx"])
            args.extend(["-i", str(src.resolve())])
        w = float(ov.get("width", 1.0))          # fraction of frame width
        x, y = float(ov.get("x", 0.5)), float(ov.get("y", 0.5))  # centre, fractions
        op = float(ov.get("opacity", 1.0))
        chain = [f"setpts=PTS-STARTPTS+{start:.3f}/TB", f"scale={int(W * w)}:-2", "format=rgba"]
        if op < 0.999:
            chain.append(f"colorchannelmixer=aa={op:.3f}")
        if ov.get("fade", 0):
            fd = float(ov["fade"])
            chain.append(f"fade=t=in:st={start:.3f}:d={fd:.3f}:alpha=1,fade=t=out:st={max(end - fd, start):.3f}:d={fd:.3f}:alpha=1")
        parts.append(f"[{idx}:v]{','.join(chain)}[ov{k}]")
        parts.append(f"[{cur}][ov{k}]overlay=x='{W * x:.1f}-w/2':y='{H * y:.1f}-h/2':eof_action=pass"
                     f":enable='between(t,{start:.3f},{end:.3f})'[vg{k + 1}]")
        cur = f"vg{k + 1}"
        idx += 1

    if behind:
        parts.append(f"[{cur}]split=2[vbk][vsj]")
        cur = "vbk"
        for k, ov in enumerate(overlays):
            if ov.get("behind_subject") and not ov.get("_logo"):
                add_overlay(k, ov)
        texts = [drawtext_filter(job, plan, k, t) for k, t in enumerate(plan.get("texts") or []) if t.get("behind_subject")]
        if texts:
            parts.append(f"[{cur}]{','.join(texts)}[vbt]")
            cur = "vbt"
        args.extend((["-ss", f"{seek:.3f}"] if seek is not None else []) + ["-i", str(Path(behind["mask"]).resolve())])
        parts.append(f"[{idx}:v]scale={W}:{H},format=gray[vmk]")
        parts.append("[vsj]format=yuva420p[vsa];[vsa][vmk]alphamerge[vsubj]")
        parts.append(f"[{cur}][vsubj]overlay=eof_action=pass:format=auto[vbm]")
        cur = "vbm"
        idx += 1
    for k, ov in enumerate(overlays):
        if not (behind and ov.get("behind_subject") and not ov.get("_logo")):
            add_overlay(k, ov)
    post = text_chain(job, plan) + ["format=yuv420p"]
    parts.append(f"[{cur}]{','.join(post)}[vout]")
    return args, parts, "vout"


TRUE_PEAK_CEILING = -1.5  # dBTP for the finished mix (leaves room for the AAC encode, which adds about 0.1 dB)


def loudness_filter(job: Path, inputs: list[str], fc: list[str], mix: str, target: float,
                    L: float | None = None) -> tuple[str, dict]:
    """Loudness for the final mix, measured first (pass 1, audio only), then applied (pass 2).

    The mix gets one constant gain to the target when its true peak allows it (also when trimming the gain by up to
    0.5 dB keeps the peak under the ceiling), so its dynamics and balance stay as mixed. Only when a constant gain
    can't reach the target without clipping does it fall back to loudnorm's dynamic mode (with the measured values),
    which is what a single loudnorm pass always did: that pass lifts quiet intros and lands above the target.
    If the measurement fails (e.g. a silent mix) the plain single-pass loudnorm is used, as before."""
    base = f"loudnorm=I={target}:TP={TRUE_PEAK_CEILING}:LRA=11"
    probe = ["ffmpeg", "-hide_banner", "-nostats", "-v", "info", *inputs,
             "-filter_complex", ";".join(fc + [f"{mix}{base}:print_format=json[ln]"]), "-map", "[ln]", "-f", "null", "-"]
    p = run_ff(probe, cwd=str(job), capture_output=True, text=True, max_seconds=L + 5 if L else None)
    err = p.stderr or ""
    i, j = err.rfind("{"), err.rfind("}")
    try:
        m = json.loads(err[i:j + 1]) if p.returncode == 0 and 0 <= i < j else {}
        mi, mtp, mlra, mth = (float(m[k]) for k in ("input_i", "input_tp", "input_lra", "input_thresh"))
    except (KeyError, TypeError, ValueError):
        return base, {"mode": "single-pass", "note": "could not measure the mix"}
    if not all(abs(v) < 1e3 for v in (mi, mtp, mlra, mth)) or mi < -60:
        return base, {"mode": "single-pass", "note": "mix too quiet to measure"}
    gain = target - mi
    room = TRUE_PEAK_CEILING - mtp  # the most gain the true peak allows
    info = {"measured_lufs": round(mi, 2), "measured_true_peak_dbtp": round(mtp, 2), "measured_lra": round(mlra, 2)}
    if gain <= room + 0.5:
        g = min(gain, room)
        return f"volume={g:.2f}dB", {"mode": "linear", "gain_db": round(g, 2), **info}
    dyn = (f"{base}:measured_I={mi:.2f}:measured_TP={mtp:.2f}:measured_LRA={mlra:.2f}"
           f":measured_thresh={mth:.2f}:offset={float(m.get('target_offset') or 0):.2f}:linear=true")
    return dyn, {"mode": "dynamic", **info}


# ---------------------------------------------------------------- voice chain + speech-aware ducking
# FFmpeg filters only (S108): high-pass, FFT denoise, de-esser, gentle compression. The denoiser learns the noise
# from the longest pause between speech regions: that pause is copied in front of the voice, afftdn samples it
# (sample_noise), and the copy is trimmed off again, so the whole clip is cleaned with the learned profile. Without a
# pause it tracks the noise instead. The compressor threshold sits a few dB above the measured speech level so it only
# evens out loud syllables. Loudness is still set last, on the whole mix (loudness_filter).
VOICE_CHAINS = {  # highpass Hz, afftdn options, deesser intensity, compressor ratio, threshold above speech (dB)
    "light": {"hp": 80, "dn": "nr=18:nf=-50", "ds": 0.4, "ratio": 3, "above": 2.0, "attack": 10, "release": 150},
    "strong": {"hp": 90, "dn": "nr=30:nf=-50:rf=-60", "ds": 0.6, "ratio": 4, "above": 0.0, "attack": 8, "release": 120},
}
NOISE_SAMPLE_MIN = 0.4  # shortest pause (s) the denoiser may learn the noise from


def noise_window(segs: list[tuple[float, float]], L: float) -> tuple[float, float] | None:
    """The longest stretch without speech (at least NOISE_SAMPLE_MIN, 0.1 s clear of words), capped at 2 s."""
    edges = [0.0] + [x for a, b in sorted(segs) for x in (a, b)] + [max(L - 0.05, 0.0)]
    best = None
    for k in range(0, len(edges) - 1, 2):
        a, b = edges[k] + 0.1, edges[k + 1] - 0.1
        if b - a >= NOISE_SAMPLE_MIN and (best is None or b - a > best[1] - best[0]):
            best = (a, b)
    return (round(best[0], 3), round(min(best[1], best[0] + 2.0), 3)) if best else None


def voice_graph(mode: str, segs, speech_db: float | None, L: float, gain_db: float) -> tuple[str, dict]:
    """Filtergraph text from [0:a] (clip audio) through the voice chain, left open so the caller adds a label."""
    head = f"[0:a]volume={gain_db}dB"
    if mode not in VOICE_CHAINS:
        return head, {}
    v = VOICE_CHAINS[mode]
    win = noise_window(segs, L) if segs else None
    level = speech_db if speech_db is not None else -24.0
    thr = min(1.0, max(0.001, 10 ** ((level + v["above"]) / 20)))
    tail = (f"deesser=i={v['ds']},acompressor=threshold={thr:.4f}:ratio={v['ratio']}:attack={v['attack']}"
            f":release={v['release']}")
    if win:
        w = win[1] - win[0]
        expr = (f"{head},highpass=f={v['hp']},asplit=2[vcx][vcn];"
                f"[vcn]atrim=start={win[0]:.3f}:end={win[1]:.3f},asetpts=PTS-STARTPTS[vcs];"
                f"[vcs][vcx]concat=n=2:v=0:a=1,"
                f"asendcmd=c='0.000 afftdn@dn sample_noise start;{w:.3f} afftdn@dn sample_noise stop',"
                f"afftdn@dn={v['dn']},atrim=start={w:.3f},asetpts=PTS-STARTPTS,{tail}")
    else:
        expr = f"{head},highpass=f={v['hp']},afftdn={v['dn']}:tn=1,{tail}"
    return expr, {"noise_profile_from": list(win) if win else "tracked", "speech_level_dbfs": speech_db,
                  "compressor_threshold_dbfs": round(20 * __import__("math").log10(thr), 1)}


def speech_level(job: Path, segs: list[tuple[float, float]], gain_db: float) -> float | None:
    """RMS (dBFS) of the clip audio inside the speech regions, after the clip gain."""
    import numpy as np
    if not segs:
        return None
    a = decode_audio(wd(job) / "assembled.mp4", 16000, 1).astype(np.float64)
    t = np.arange(len(a)) / 16000
    m = np.zeros(len(a), bool)
    for s0, s1 in segs:
        m[(t >= s0) & (t < s1)] = True
    return round(float(10 * np.log10(np.mean(a[m] ** 2) + 1e-12)) + gain_db, 1) if m.any() else None
DUCK_ATTACK = 0.15   # music is fully down this long before the first word
DUCK_HOLD = 0.40     # gaps between words shorter than this stay ducked (no pumping)
DUCK_RELEASE = 0.60  # music comes back over this long after speech
DUCK_DB = 10.0       # default depth (audio.duck_db)
SR = 48000


def timeline_sig(job: Path) -> str | None:
    """Fingerprint of the assembled cut (sources, starts, lengths): output-time data like transcript.json is only
    valid for the cut it was made from."""
    try:
        tl = json.loads((wd(job) / "timeline.json").read_text())
    except (OSError, json.JSONDecodeError):
        return None
    key = [(c.get("src"), c.get("start"), c.get("dur")) for c in tl.get("clips") or []]
    return hashlib.sha1(json.dumps([tl.get("duration"), key]).encode()).hexdigest()[:16]


def merge_segments(segs: list[tuple[float, float]], hold: float) -> list[tuple[float, float]]:
    out: list[list[float]] = []
    for a, b in sorted(segs):
        if out and a - out[-1][1] < hold:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(round(a, 3), round(b, 3)) for a, b in out]


def decode_audio(src: Path, rate: int, channels: int, af: str | None = None, max_seconds: float | None = None):
    """Raw float audio of src (through af). max_seconds: the output's known length + margin (default: src's)."""
    import numpy as np
    cmd = ["ffmpeg", "-v", "error", "-i", str(src), "-vn"] + (["-af", af] if af else []) + \
          ["-ac", str(channels), "-ar", str(rate), "-f", "f32le", "-"]
    p = run_ff(cmd, capture_output=True, max_seconds=max_seconds or media_seconds_cap(src))
    a = np.frombuffer(p.stdout, np.float32)
    return a.reshape(-1, channels) if channels > 1 else a


def speech_segments(job: Path) -> tuple[list[tuple[float, float]] | None, str | None]:
    """Output-time speech regions of the clip audio: from work/transcript.json when it belongs to this cut, else
    Silero VAD (bundled with faster-whisper) on work/assembled.mp4. (None, None) when neither is available."""
    tr = wd(job) / "transcript.json"
    if tr.exists():
        try:
            t = json.loads(tr.read_text())
            if t.get("timeline_sig") and t["timeline_sig"] == timeline_sig(job):
                return [(float(w["s"]), float(w["e"])) for w in t.get("words") or []], "transcript"
        except (json.JSONDecodeError, KeyError, TypeError, ValueError):
            pass
    try:
        from faster_whisper.vad import VadOptions, get_speech_timestamps  # type: ignore
    except Exception:
        return None, None
    audio = decode_audio(wd(job) / "assembled.mp4", 16000, 1)
    if audio.size < 1600:
        return [], "vad"
    opts = VadOptions(threshold=0.5, min_speech_duration_ms=200, min_silence_duration_ms=300, speech_pad_ms=30)
    ts = get_speech_timestamps(audio, opts)
    return [(t["start"] / 16000, t["end"] / 16000) for t in ts], "vad"


def duck_gain(times, segs: list[tuple[float, float]], depth_db: float):
    """Linear music gain at `times`: down by depth_db during speech, ramping DUCK_ATTACK before each region and back
    over DUCK_RELEASE after it; gaps under DUCK_HOLD are held down. Ramps are linear in dB."""
    import numpy as np
    f = np.zeros_like(times, dtype=np.float64)
    for a, b in merge_segments(segs, DUCK_HOLD):
        xs = [a - DUCK_ATTACK, a, b, b + DUCK_RELEASE]
        lo, hi = np.searchsorted(times, xs[0]), np.searchsorted(times, xs[-1])
        if hi > lo:
            f[lo:hi] = np.maximum(f[lo:hi], np.interp(times[lo:hi], xs, [0, 1, 1, 0]))
    return 10 ** (-depth_db * f / 20)


def ducked_music(job: Path, music: Path, au: dict, L: float, segs: list[tuple[float, float]]) -> tuple[Path, float]:
    """Music bed (start, gain, padded/trimmed to the cut) with the speech envelope applied, as raw float stereo."""
    import numpy as np
    mg, ms = float(au.get("music_gain_db", -4)), float(au.get("music_start", 0))
    af = (f"atrim=start={ms:.3f},asetpts=PTS-STARTPTS,aresample={SR},aformat=channel_layouts=stereo,"
          f"volume={mg}dB,apad,atrim=duration={L:.3f}")
    m = decode_audio(music, SR, 2, af, max_seconds=L + 5)  # af ends in atrim=duration=L
    depth = float(au.get("duck_db", DUCK_DB))
    g = duck_gain(np.arange(len(m)) / SR, segs, depth).astype(np.float32)
    out = wd(job) / "audio" / "music_ducked.f32"
    out.parent.mkdir(parents=True, exist_ok=True)
    (m * g[:, None]).astype(np.float32).tofile(out)
    return out, depth


def stem_levels(job: Path, inputs: list[str], parts: list[str], labels: list[str], segs) -> dict:
    """RMS (dBFS) of each stem inside and outside the speech regions, from one audio-only pass."""
    import numpy as np
    d = wd(job) / "audio"
    d.mkdir(parents=True, exist_ok=True)
    outs = [d / f"stem_{k}.f32" for k in range(len(labels))]
    cmd = ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", ";".join(parts)]
    L = float(media_info(wd(job) / "assembled.mp4").get("duration") or 0) or 3600.0
    for lab, f in zip(labels, outs):
        cmd += ["-map", f"[{lab}]", "-t", f"{L:.3f}", "-ac", "1", "-ar", "8000", "-f", "f32le", str(f)]
    p = run_ff(cmd, cwd=str(job), capture_output=True, text=True, max_seconds=L + 5)
    if p.returncode != 0:
        return {"error": (p.stderr or "")[-300:]}
    res = {}
    for lab, f in zip(labels, outs):
        a = np.fromfile(f, np.float32).astype(np.float64)
        f.unlink()
        t = np.arange(len(a)) / 8000
        inside = np.zeros(len(a), bool)
        for s0, s1 in segs:
            inside[(t >= s0) & (t < s1)] = True
        db = lambda x: round(float(10 * np.log10(np.mean(x ** 2) + 1e-12)), 1) if x.size else None  # noqa: E731
        res[lab] = {"speech_db": db(a[inside]), "other_db": db(a[~inside])}
    return res


def voiceover_segments(vsrc: Path, vo: dict) -> list[tuple[float, float]]:
    """Output-time spans of the voice-over's lines from its sidecar (<src minus .wav>.json, written by
    tools/draft_vo.py: lines [{text, start, end}]), shifted by voiceover.start. [] without a sidecar."""
    side = vsrc.with_suffix(".json")
    try:
        lines = json.loads(side.read_text()).get("lines") or []
    except (OSError, json.JSONDecodeError, AttributeError):
        return []
    st = float(vo.get("start", 0) or 0)
    out = []
    for ln in lines:
        try:
            out.append((st + float(ln["start"]), st + float(ln["end"])))
        except (KeyError, TypeError, ValueError):
            continue
    return out


def finish(job: Path, plan: dict) -> dict:
    o = plan["output"]
    asm = wd(job) / "assembled.mp4"
    if not asm.exists():
        die("work/assembled.mp4 missing - run --stage assemble first")
    L = media_info(asm).get("duration", 0)
    au = plan.get("audio") or {}
    music = rp(job, au.get("music"))
    keep = au.get("keep_clip_audio", True)
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(asm.resolve())]
    n_in = 1
    fc: list[str] = []
    # ---- audio bed (inputs placed right after the assembled video)
    has_music = bool(music and music.exists())
    cg = float(au.get("clip_audio_gain_db", 0))
    chain_mode = str(au.get("voice_chain") or "off").lower()
    chain_mode = chain_mode if chain_mode in VOICE_CHAINS else "off"
    duck_mode = str(au.get("ducking") or ("auto" if au.get("duck_music_under_speech", True) else "off")).lower()
    want_speech = keep and (chain_mode != "off" or has_music)  # music: for timeline ducking and the voice/music ratio
    segs, seg_src = speech_segments(job) if want_speech else (None, None)
    vo = au.get("voiceover") or {}
    vsrc = rp(job, vo.get("src")) if vo.get("src") else None
    if vo.get("src") and (not vsrc or not vsrc.exists()):
        die(f"voiceover: source not found: {vo.get('src')}")
    vo_segs = voiceover_segments(vsrc, vo) if vsrc else []
    # music ducks under the clip speech AND the voice-over lines
    duck_segs = ((segs or []) + vo_segs) if vo_segs else segs
    ainfo: dict = {"voice_chain": chain_mode, "speech_source": seg_src,
                   "speech_segments": len(merge_segments(segs, DUCK_HOLD)) if segs else (0 if segs is not None else None),
                   "speech_s": round(sum(b - a for a, b in merge_segments(segs, DUCK_HOLD)), 2) if segs else None}
    voice = f"[0:a]volume={cg}dB"
    if chain_mode != "off" and segs is not None and not segs:
        ainfo["voice_chain"] = f"{chain_mode} skipped: no speech found"
    elif chain_mode != "off":
        voice, ainfo["voice_chain_detail"] = voice_graph(
            chain_mode, merge_segments(segs, DUCK_HOLD) if segs else None,
            speech_level(job, segs, cg) if segs else None, L, cg)
    duck = "none"
    if has_music and (keep or vo_segs):
        duck = duck_mode if duck_mode in ("sidechain", "off") else \
            ("timeline" if duck_segs else "sidechain" if duck_segs is None else "none")
        if duck == "sidechain" and not keep:
            duck = "none"  # nothing to key on without clip sound
        if duck_mode in ("auto", "timeline") and duck_segs is None:
            ainfo["note"] = "no transcript and no VAD (faster-whisper missing): fell back to sidechain ducking"
    ainfo["ducking"] = duck
    stems: list[str] = []
    if has_music:
        mi = n_in
        n_in += 1
        if duck == "timeline":
            raw, ainfo["duck_db"] = ducked_music(job, music, au, L, duck_segs)
            cmd += ["-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", str(raw.resolve())]
            fc.append(f"[{mi}:a]anull[mu]")
        else:
            cmd += ["-i", str(music.resolve())]
            mg, ms = float(au.get("music_gain_db", -4)), float(au.get("music_start", 0))
            fc.append(f"[{mi}:a]atrim=start={ms:.3f},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume={mg}dB,apad,atrim=duration={L:.3f}[m]")
            if keep and duck == "sidechain":
                fc.append(f"{voice},asplit=2[vo][sc]")
                fc.append("[m][sc]sidechaincompress=threshold=0.03:ratio=8:attack=15:release=350[mu]")
            else:
                fc.append("[m]anull[mu]")
        if keep:
            if duck != "sidechain":
                fc.append(f"{voice}[vo]")
            stems = ["vo", "mu"]
            mix_bed = "[vo][mu]amix=inputs=2:duration=first:normalize=0[abed]"
        else:
            mix_bed = "[mu]anull[abed]"
    elif keep:
        mix_bed = f"{voice}[abed]"
    else:
        cmd += ["-f", "lavfi", "-t", f"{L:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
        mix_bed = f"[{n_in}:a]anull[abed]"
        n_in += 1
    if stems and segs:  # voice-to-music ratio and the bed's measured drop during speech
        lv = stem_levels(job, cmd[4:], list(fc), stems, merge_segments(segs, DUCK_HOLD))
        v, m = lv.get("vo") or {}, lv.get("mu") or {}
        if v.get("speech_db") is not None and m.get("speech_db") is not None:
            ainfo["voice_to_music_db"] = round(v["speech_db"] - m["speech_db"], 1)
        if m.get("other_db") is not None and m.get("speech_db") is not None:
            ainfo["music_drop_in_speech_db"] = round(m["other_db"] - m["speech_db"], 1)
        ainfo["stems_db"] = lv
    if vsrc:  # the voice-over (draft or recorded) joins the bed before SFX and the loudness pass
        cmd += ["-i", str(vsrc.resolve())]
        vst = int(float(vo.get("start", 0) or 0) * 1000)
        fc.append(f"[{n_in}:a]aresample=48000,aformat=channel_layouts=stereo,volume={float(vo.get('gain_db', 0))}dB,"
                  f"adelay={vst}|{vst},apad,atrim=duration={L:.3f}[vox]")
        n_in += 1
        mix_bed = mix_bed.replace("[abed]", "[abed0]") + ";[abed0][vox]amix=inputs=2:duration=first:normalize=0[abed]"
        ainfo["voiceover"] = {"src": vo["src"], "draft": bool(vo.get("draft")), "lines": len(vo_segs),
                              "ducks_music": bool(vo_segs and duck == "timeline")}
        if vo_segs:
            ainfo["speech_source"] = (f"{seg_src}+voiceover" if seg_src else "voiceover")
    fc.append(mix_bed)
    # ---- sound effects
    sfx_labels = []
    for k, s in enumerate(plan.get("sfx") or []):
        src = rp(job, s.get("src"))
        if not src or not src.exists():
            die(f"sfx {k}: source not found: {s.get('src')}")
        cmd += ["-i", str(src.resolve())]
        ms = int(float(s.get("start", 0)) * 1000)
        fc.append(f"[{n_in}:a]aresample=48000,aformat=channel_layouts=stereo,volume={float(s.get('gain_db', -6))}dB,adelay={ms}|{ms}[sfx{k}]")
        sfx_labels.append(f"[sfx{k}]")
        n_in += 1
    target = float(au["target_lufs"]) if au.get("target_lufs") is not None else \
        float((brand_of(job, plan) or {}).get("loudness_lufs") or -14)
    fade_out = float(au.get("fade_out", 0.8))
    tail = f"afade=t=out:st={max(L - fade_out, 0):.3f}:d={fade_out:.3f}," if fade_out > 0 else ""
    if sfx_labels:
        mix = f"[abed]{''.join(sfx_labels)}amix=inputs={len(sfx_labels) + 1}:duration=first:normalize=0,{tail}"
    else:
        mix = f"[abed]{tail}"
    norm, loud = loudness_filter(job, cmd[4:], fc, mix, target, L)  # cmd[4:] = the inputs (cmd = ffmpeg -y -v error ...)
    fc.append(f"{mix}{norm},aresample=48000[aout]")
    # ---- picture
    vargs, vparts, vlabel = video_graph(job, plan, n_in)
    cmd += vargs
    fc = vparts + fc
    out = rp(job, o["path"])
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd += ["-filter_complex", ";".join(fc), "-map", f"[{vlabel}]", "-map", "[aout]", "-t", f"{L:.3f}",
            *final_video_args(o, L),
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", str(out.resolve())]
    t0 = time.time()
    try:
        p = run_ff(cmd, cwd=str(job), capture_output=True, text=True, max_seconds=L + 5)
    except FFmpegTimeout as e:
        die(f"finish failed: {e}")
    if p.returncode != 0:
        die("finish failed:\n" + (p.stderr or "")[-2500:])
    enc_s = round(time.time() - t0, 1)
    srt = None
    capc = plan.get("captions") or {}
    if capc.get("enabled"):  # the burned captions as a sidecar next to the video
        src_srt = rp(job, capc["file"]) if capc.get("file") else wd(job) / "captions.srt"
        if src_srt and src_srt.exists() and src_srt.suffix.lower() == ".srt":
            srt = out.parent / "captions.srt"
            srt.write_bytes(src_srt.read_bytes())
    info = media_info(out)
    stats = output_stats(out)
    cap = float(o.get("max_bitrate_mbps") or 0)
    prof = profile_of(job, plan)
    p_issues, p_notes = platforms.check_output(prof, stats, info.get("width"), info.get("height"), info.get("fps"),
                                               cap_mbps=cap or None)
    layout = layout_warnings(job, plan)
    warnings = size_warnings(stats, cap)
    warnings += [w for w in p_issues if w not in warnings and "export cap" not in w] + layout
    return {"output": str(out), "duration": info.get("duration"), "size": f"{info.get('width')}x{info.get('height')}",
            "loudness": {"target_lufs": target, **loud},
            "file": {**stats, "max_bitrate_mbps": cap or None, "encode_s": enc_s}, "audio": ainfo,
            "captions_srt": str(srt) if srt else None,
            "behind_subject": ({k: v for k, v in plan["_behind"].items() if k != "key"} if plan.get("_behind")
                               else plan.get("_behind_note")),
            "brand": ({"name": brand_of(job, plan).get("name"), "logo": bool(logo_overlay(job, plan)),
                       "target_lufs": target, "target_from": "plan" if au.get("target_lufs") is not None else "brand"}
                      if brand_of(job, plan) else None),
            "platform": {"id": prof["id"], "resolved_from": prof.get("resolved_from"), "issues": p_issues,
                         "notes": p_notes},
            "safe_zone_warnings": layout,
            "warnings": warnings}


# ---------------------------------------------------------------- safe-zone estimate (QC measures the real ink)
def layout_warnings(job: Path, plan: dict) -> list[str]:
    """Texts, captions and overlays whose estimated box leaves the profile's safe zone. An estimate from sizes in the
    plan (drawtext does not wrap; ~0.6 x size per character); tools/qc.py measures the rendered ink."""
    o = plan["output"]
    W, H = int(o["width"]), int(o["height"])
    prof = profile_of(job, plan)
    f = platforms.safe_fracs(prof)
    zone = f"safe zone y {f['y0']:.2f}-{f['y1']:.2f}, x {f['x0']:.2f}-{f['x1']:.2f} ({prof['id']})"
    out = []

    def outside(x0, y0, x1, y1) -> bool:
        e = 0.002
        return x0 < f["x0"] - e or y0 < f["y0"] - e or x1 > f["x1"] + e or y1 > f["y1"] + e

    for k, t in enumerate(plan.get("texts") or []):
        size = float(t.get("size", round(H * 0.045)))
        lines = str(t.get("text", "")).split("\n") or [""]
        pad = float(t.get("stroke", 4)) + (18 if t.get("box") else 0)
        w = (max(len(ln) for ln in lines) * 0.6 * size + 2 * pad) / W
        h = (len(lines) * size * 1.2 + 2 * pad) / H
        y = float(t["y"]) if t.get("y") is not None else platforms.text_y(prof)
        x = 0.5 if t.get("x", "center") == "center" else float(t["x"])
        if outside(x - w / 2, y - h / 2, x + w / 2, y + h / 2):
            out.append(f"texts[{k}] '{str(t.get('text', ''))[:30]}' (about y {y - h / 2:.2f}-{y + h / 2:.2f}, "
                       f"x {x - w / 2:.2f}-{x + w / 2:.2f}) leaves the {zone}")
    cap = plan.get("captions") or {}
    st = cap.get("style") or {}
    if cap.get("enabled") and st.get("y") is not None:
        y, half = float(st["y"]), float(st.get("size", 0.055)) * 1.1  # two lines at the highlight scale
        if outside(0.5, y - half, 0.5, y + half):
            out.append(f"captions.style.y {y:.2f} puts two-line captions (about y {y - half:.2f}-{y + half:.2f}) "
                       f"outside the {zone}; leave y out for the profile default {platforms.caption_y(prof):.3f}")
    for k, ov in enumerate(all_overlays(job, plan)):
        w = float(ov.get("width", 1.0))
        if w >= 0.95:  # full-frame graphics are treated as effects, not text
            continue
        src = rp(job, ov.get("src"))
        mi = media_info(src) if src and src.exists() else {}
        if not mi.get("width") or not mi.get("height"):
            continue
        h = w * W * mi["height"] / mi["width"] / H
        x, y = float(ov.get("x", 0.5)), float(ov.get("y", 0.5))
        if outside(x - w / 2, y - h / 2, x + w / 2, y + h / 2):
            out.append(f"{'brand logo' if ov.get('_logo') else f'overlays[{k}]'} {ov.get('src')} (y {y - h / 2:.2f}-{y + h / 2:.2f}, x {x - w / 2:.2f}-{x + w / 2:.2f}) "
                       f"leaves the {zone}; fine only if its text and logos stay inside")
    return out


def stills(job: Path, plan: dict, times: list[float], guides: bool = False) -> dict:
    asm = wd(job) / "assembled.mp4"
    if not asm.exists():
        die("work/assembled.mp4 missing - run --stage assemble first")
    sd = wd(job) / "stills"
    sd.mkdir(parents=True, exist_ok=True)
    paths = []
    for k, t in enumerate(times):
        vargs, vparts, vlabel = video_graph(job, plan, 1, seek=t)
        if guides:  # outline the platform safe zone on the stills (never in the render)
            r = platforms.safe_rect(profile_of(job, plan), int(plan["output"]["width"]), int(plan["output"]["height"]))
            vparts = vparts + [f"[{vlabel}]drawbox=x={r['x0']}:y={r['y0']}:w={r['w']}:h={r['h']}:color=red@0.8:t=4[vguide]"]
            vlabel = "vguide"
        p = sd / f"still_{k:02d}.jpg"
        cmd = ["ffmpeg", "-y", "-v", "error", "-copyts", "-ss", f"{t:.3f}", "-i", str(asm.resolve()), *vargs,
               "-filter_complex", ";".join(vparts), "-map", f"[{vlabel}]", "-frames:v", "1", "-q:v", "2", str(p.resolve())]
        r = run_ff(cmd, cwd=str(job), capture_output=True, text=True)
        if r.returncode == 0 and p.exists():
            paths.append(p)
    sheet = contact_sheet(paths, sd / "stills_sheet.jpg", cols=min(4, max(1, len(paths))), labels=[f"{t:.2f}s" for t in times])
    return {"stills": [str(p) for p in paths], "sheet": sheet, "platform": profile_of(job, plan)["id"],
            "safe_zone_warnings": layout_warnings(job, plan)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", required=True)
    ap.add_argument("--plan", default=None)
    ap.add_argument("--stage", default="all", choices=["assemble", "captions", "finish", "all", "stills"])
    ap.add_argument("--times", default="", help="comma-separated seconds for --stage stills")
    ap.add_argument("--guides", action="store_true", help="stills: outline the platform safe zone in red")
    ap.add_argument("--retranscribe", action="store_true", help="captions: transcribe again (drops word fixes)")
    ap.add_argument("--workdir", default="work", help="working folder inside the job (versions: work/versions/<name>)")
    a = ap.parse_args()
    need("ffmpeg")
    job = Path(a.job).resolve()
    global WORK
    WORK = a.workdir.strip("/") or "work"
    if Path(WORK).is_absolute() or ".." in Path(WORK).parts:
        die("--workdir must be a folder inside the job")
    plan = load_plan(job, Path(a.plan) if a.plan else None)
    res: dict = {}
    if a.stage in ("assemble", "all"):
        res["assemble"] = assemble(job, plan)
    if a.stage in ("captions", "all"):
        res["captions"] = captions(job, plan, a.retranscribe)
    if a.stage in ("finish", "all"):
        res["finish"] = finish(job, plan)
    if a.stage == "stills":
        ts = [float(x) for x in a.times.split(",") if x.strip()] or [0.5]
        res["stills"] = stills(job, plan, ts, a.guides)
    ok(**res)


if __name__ == "__main__":
    main()
