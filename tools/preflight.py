#!/usr/bin/env python3
"""Footage preflight: what the user's clips can and cannot give the requested edit, before any Claude stage.

Reads JOB/analysis/footage/footage_index.json (tools/index_footage.py) and job.json, probes each source with ffprobe
(colour tags, rotation, frame timing, audio level) and samples three frames per clip (sharpness = variance of the
Laplacian, exposure). Writes JOB/analysis/preflight.json:
  clips[]  per source: size, upscale to the output size, fps, variable frame rate, colour transfer (sdr | hlg | pq |
           log), rotation, audio / silent / speech, sharpness, exposure
  job      total video seconds vs the target, photos, share of vertical footage, music present
  warnings [{code, severity: "warn" | "info", text, clips}] in plain words for the job page
  flags    for the planner: no_grain_sharpen, prefer_shorter, suggested_seconds, max_upscale, hdr_clips

Usage:
  python3 tools/preflight.py --job JOB [--target-seconds N]
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import IMAGE_EXT, die, list_media, media_info, need, ok, write_json  # noqa: E402
from validate_plan import output_size, read_json, target_seconds  # noqa: E402

UPSCALE_WARN = 1.5   # above this a 1080 px export looks soft (and grain/sharpen make it worse)
UPSCALE_NOTE = 1.1
LOG_WORDS = re.compile(r"\b(apple[\s_-]?log|s-?log\d?|v-?log|c-?log\d?|f-?log\d?|n-?log|d-?log|log-?c\d?|hlg-?log)\b", re.I)


# ---------------------------------------------------------------- probing (also used by tools/index_footage.py)
def ffprobe_json(path: Path, *extra: str) -> dict:
    p = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", *extra, str(path)], capture_output=True, text=True)
    try:
        return json.loads(p.stdout or "{}")
    except ValueError:
        return {}


def transfer_class(v: dict, tags_text: str = "") -> str:
    """sdr | hlg | pq | log | unknown from a video stream's ffprobe fields (+ any tag text)."""
    trc = str(v.get("color_transfer") or "").lower()
    if trc == "arib-std-b67":
        return "hlg"
    if trc == "smpte2084":
        return "pq"
    if LOG_WORDS.search(tags_text):
        return "log"
    bits = 10 if re.search(r"10|12", str(v.get("pix_fmt") or "")) else 8
    if bits >= 10 and str(v.get("color_primaries") or "").lower().startswith("bt2020") and trc in ("", "unknown", "linear"):
        return "log"  # wide-gamut 10-bit with no HDR transfer: almost always a log profile
    return "sdr" if trc or v else "unknown"


def stream_info(path: Path) -> dict:
    """Colour, rotation and audio facts of a video file (one ffprobe call)."""
    d = ffprobe_json(path, "-show_streams", "-show_format")
    streams = d.get("streams") or []
    v = next((s for s in streams if s.get("codec_type") == "video"), {}) or {}
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    rot = 0
    for sd in v.get("side_data_list") or []:
        if "rotation" in sd:
            rot = int(float(sd["rotation"]))
    if not rot and (v.get("tags") or {}).get("rotate"):
        rot = int(float(v["tags"]["rotate"]))
    tags = json.dumps([v.get("tags") or {}, (d.get("format") or {}).get("tags") or {}])
    pix = str(v.get("pix_fmt") or "")
    return {
        "codec": v.get("codec_name"),
        "pix_fmt": pix or None,
        "bit_depth": 12 if "12" in pix else 10 if "10" in pix else 8,
        "color_transfer": v.get("color_transfer"),
        "color_primaries": v.get("color_primaries"),
        "color_space": v.get("color_space"),
        "color_range": v.get("color_range"),
        "transfer_class": transfer_class(v, tags),
        "rotation": rot,
        "r_frame_rate": v.get("r_frame_rate"),
        "avg_frame_rate": v.get("avg_frame_rate"),
        "audio_codec": a.get("codec_name") if a else None,
    }


def frame_timing(path: Path, seconds: float = 10.0) -> dict:
    """Variable frame rate check on the first `seconds`: share of frame gaps more than 25% off the median gap."""
    p = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-read_intervals", f"%+{seconds}",
                        "-show_entries", "packet=pts_time", "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    ts = sorted(float(x) for x in re.findall(r"^\s*(-?[\d.]+)", p.stdout or "", re.M))
    if len(ts) < 10:
        return {"vfr": None}
    d = np.diff(np.array(ts))
    d = d[d > 0]
    if not len(d):
        return {"vfr": None}
    med = float(np.median(d))
    irregular = float(np.mean(np.abs(d - med) > 0.25 * med))
    return {"vfr": irregular > 0.05, "irregular_share": round(irregular, 3), "median_frame_ms": round(med * 1000, 2)}


def audio_level(path: Path) -> dict:
    p = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-vn", "-af", "volumedetect", "-f", "null", "-"],
                       capture_output=True, text=True)
    m = re.search(r"max_volume:\s*(-?[\d.]+|-inf) dB", p.stderr or "")
    mean = re.search(r"mean_volume:\s*(-?[\d.]+|-inf) dB", p.stderr or "")
    mx = float(m.group(1)) if m and m.group(1) != "-inf" else -120.0
    return {"max_db": mx, "mean_db": float(mean.group(1)) if mean and mean.group(1) != "-inf" else -120.0, "silent": mx < -50}


def gray_frame(path: Path, t: float) -> np.ndarray | None:
    """One frame at native size as 8-bit luma (rotation applied by ffmpeg)."""
    info = media_info(path)
    w, h = info.get("width"), info.get("height")
    if not w or not h:
        return None
    p = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{max(t, 0):.3f}", "-i", str(path), "-frames:v", "1",
                        "-vf", f"scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True)
    if p.returncode or len(p.stdout) < w * h:
        return None
    return np.frombuffer(p.stdout[: w * h], np.uint8).reshape(h, w)


def picture_stats(path: Path, duration: float) -> dict:
    import cv2
    times = [duration * f for f in (0.25, 0.5, 0.75)] if duration > 0.5 else [0.0]
    sharp, means, lows, highs = [], [], [], []
    for t in times:
        g = gray_frame(path, t)
        if g is None:
            continue
        sharp.append(float(cv2.Laplacian(g, cv2.CV_64F).var()))
        means.append(float(g.mean()))
        lows.append(float((g < 16).mean()))
        highs.append(float((g > 240).mean()))
    if not sharp:
        return {}
    return {"sharpness": round(float(np.median(sharp)), 1), "luma_mean": round(float(np.mean(means)), 1),
            "crushed_share": round(float(np.mean(lows)), 3), "clipped_share": round(float(np.mean(highs)), 3)}


# ---------------------------------------------------------------- the check
def names(items: list[dict], k: int = 4) -> str:
    n = [Path(c["path"]).name for c in items]
    return ", ".join(n[:k]) + (f" and {len(n) - k} more" if len(n) > k else "")


def preflight(job: Path, target: float | None = None) -> dict:
    jobj = read_json(job / "job.json") or {}
    opts = jobj.get("options") or {}
    W, H = output_size(jobj)
    want = target or target_seconds(jobj)
    index = read_json(job / "analysis" / "footage" / "footage_index.json")
    if index is None:
        die("analysis/footage/footage_index.json is missing - run tools/index_footage.py first")
    clips = []
    for v in index.get("videos") or []:
        p = Path(v.get("path", ""))
        if not p.is_absolute():
            p = job / p
        si = v.get("color") if isinstance(v.get("color"), dict) and "transfer_class" in v.get("color") else stream_info(p)
        w, h = v.get("width") or 0, v.get("height") or 0
        dur = float(v.get("duration") or 0)
        c = {"path": str(p), "kind": "video", "width": w, "height": h, "duration": round(dur, 2), "fps": v.get("fps"),
             "upscale": round(max(W / w, H / h), 2) if w and h else None, "vertical": bool(h > w),
             **{k: si.get(k) for k in ("transfer_class", "color_transfer", "color_primaries", "bit_depth", "pix_fmt", "rotation")},
             "has_audio": bool(v.get("has_audio"))}
        c.update(frame_timing(p))
        if c["has_audio"]:
            c["audio"] = audio_level(p)
        if "transcript_words" in v:
            c["speech"] = int(v.get("transcript_words") or 0) > 0
        c.update(picture_stats(p, dur))
        clips.append(c)
    photos = []
    for im in index.get("images") or []:
        w, h = im.get("width") or 0, im.get("height") or 0
        photos.append({"path": im.get("path"), "kind": "image", "width": w, "height": h,
                       "upscale": round(max(W / w, H / h), 2) if w and h else None})
    total = round(sum(c["duration"] for c in clips), 2)
    vertical = round(sum(c["duration"] for c in clips if c["vertical"]) / total, 2) if total else 0
    music = bool(opts.get("music")) or bool(index.get("audio"))
    out_vertical = H > W
    warnings: list[dict] = []

    def add(code, severity, text, items=None):
        warnings.append({"code": code, "severity": severity, "text": text, **({"clips": [Path(c["path"]).name for c in items]} if items else {})})

    # length
    if want and total < want:
        extra = f"; {len(photos)} photo{'s' if len(photos) != 1 else ''} can fill a few seconds" if photos else ""
        add("footage_short", "warn", f"Your clips total {total:.0f} s but the edit is {want:.0f} s: shots will repeat, or the edit "
            f"comes out shorter (about {max(total, 1):.0f} s{extra}). Add more footage for a full {want:.0f} s.")
    elif want and total < 1.5 * want:
        add("footage_tight", "info", f"Your clips total {total:.0f} s for a {want:.0f} s edit: little choice of shots, so expect some reuse.")
    if not clips and photos:
        add("photos_only", "info", "Only photos: the edit is made of stills with movement (zoom/pan).")
    # resolution
    soft = [c for c in clips if (c["upscale"] or 0) > UPSCALE_WARN]
    mild = [c for c in clips if UPSCALE_NOTE < (c["upscale"] or 0) <= UPSCALE_WARN]
    if soft:
        worst = max(c["upscale"] for c in soft)
        # picture width that is left for the export's width after the crop to the output shape
        widths = sorted({round(W / c["upscale"]) for c in soft})
        cropped = any(round(W / c["upscale"]) < (c["width"] if W <= H else c["height"]) - 2 for c in soft)
        add("low_res", "warn", f"{'These clips are' if len(soft) > 1 else 'This clip is'} {'/'.join(map(str, widths))} px wide"
            f"{' after cropping to the frame' if cropped else ''}; a {W} px export will look soft (enlarged "
            f"{'up to ' if len({c['upscale'] for c in soft}) > 1 else ''}{worst:.2f}x): "
            f"{names(soft)}. Grain and sharpening are left off.", soft)
    if mild:
        add("upscaled", "info", f"{names(mild)}: slightly below the export size (up to {max(c['upscale'] for c in mild):.2f}x), a little softer.", mild)
    soft_photos = [p for p in photos if (p["upscale"] or 0) > UPSCALE_WARN]
    if soft_photos:
        add("low_res_photos", "info", f"{names(soft_photos)}: small photo{'s' if len(soft_photos) > 1 else ''}, enlarged "
            f"{max(p['upscale'] for p in soft_photos):.2f}x.", soft_photos)
    # colour
    for cls, what in (("hlg", "HDR (HLG)"), ("pq", "HDR (PQ / HDR10)")):
        hit = [c for c in clips if c.get("transfer_class") == cls]
        if hit:
            add(f"hdr_{cls}", "warn", f"{names(hit)}: {what} video. It is converted to normal (SDR) video before grading, so very bright "
                "highlights are rolled off and colours may differ a little from the phone's HDR view. For exact colours export these "
                "clips as SDR (HDR off / 'Most compatible' on the phone).", hit)
    logs = [c for c in clips if c.get("transfer_class") == "log"]
    if logs:
        add("log", "warn", f"{names(logs)}: looks like log footage (flat colour profile). It is not converted automatically: it needs "
            "the camera maker's conversion LUT (for Apple Log, Apple's Apple Log to Rec.709 LUT) before grading; add the .cube to "
            "your files (the plan sets it as clips[].input_lut) or export the clips with a normal colour profile.", logs)
    # timing, rotation, sound, picture
    vfr = [c for c in clips if c.get("vfr")]
    if vfr:
        add("vfr", "info", f"{names(vfr)}: variable frame rate (common on phones). It is converted to a steady frame rate; fast motion may "
            "stutter slightly.", vfr)
    rot = [c for c in clips if c.get("rotation")]
    if rot:
        add("rotation", "info", f"{names(rot)}: recorded sideways with a rotation flag; it is turned upright automatically.", rot)
    silent = [c for c in clips if c["has_audio"] and (c.get("audio") or {}).get("silent")]
    mute = [c for c in clips if not c["has_audio"]]
    if mute:
        add("no_audio", "info", f"{names(mute)}: no sound track.", mute)
    if silent:
        add("silent_audio", "info", f"{names(silent)}: the sound track is silent.", silent)
    if not music:
        add("no_music", "info", "No music track: the edit uses the clips' own sound and sound effects. Add a track you have the rights "
            "to if you want music.")
    if out_vertical and total and vertical < 0.5:
        add("landscape", "info", f"Most of your footage is horizontal ({100 - 100 * vertical:.0f}%): it is cropped to vertical, keeping "
            "about a third of the width, so framing matters.")
    dark = [c for c in clips if (c.get("luma_mean") or 255) < 45]
    if dark:
        add("dark", "info", f"{names(dark)}: very dark footage; dark looks will crush it, brightening adds noise.", dark)
    blurry = [c for c in clips if c.get("sharpness") is not None and c["sharpness"] < 40]
    if blurry:
        add("blurry", "info", f"{names(blurry)}: soft or out of focus in the sampled frames.", blurry)

    max_up = max((c["upscale"] or 0 for c in clips), default=0) or None
    flags = {
        "no_grain_sharpen": bool(max_up and max_up > UPSCALE_WARN),
        "prefer_shorter": bool(want and total < want),
        "suggested_seconds": round(min(want, total), 1) if (want and total and total < want) else want,
        "max_upscale": max_up,
        "hdr_clips": [Path(c["path"]).name for c in clips if c.get("transfer_class") in ("hlg", "pq", "log")],
        # speech in the footage: suggest the voice clean-up chain (render_edl audio.voice_chain)
        "voice_chain": "light" if any(c.get("speech") for c in clips) else None,
        "speech_clips": [Path(c["path"]).name for c in clips if c.get("speech")],
    }
    return {
        "output": {"width": W, "height": H},
        "target_seconds": want,
        "clips": clips,
        "photos": photos,
        "job": {"total_video_seconds": total, "videos": len(clips), "photos": len(photos), "vertical_share": vertical,
                "music": music, "max_upscale": max_up},
        "warnings": warnings,
        "flags": flags,
    }


def main():
    ap = argparse.ArgumentParser(description="Footage preflight (writes analysis/preflight.json)")
    ap.add_argument("--job", required=True)
    ap.add_argument("--target-seconds", type=float, default=None)
    a = ap.parse_args()
    need("ffprobe")
    need("ffmpeg")
    job = Path(a.job).resolve()
    res = preflight(job, a.target_seconds)
    out = job / "analysis" / "preflight.json"
    write_json(out, res)
    ok(preflight=str(out), warnings=res["warnings"], flags=res["flags"], job=res["job"], target_seconds=res["target_seconds"],
       summary=f"{sum(w['severity'] == 'warn' for w in res['warnings'])} warning(s), {sum(w['severity'] == 'info' for w in res['warnings'])} note(s)")


if __name__ == "__main__":
    main()
