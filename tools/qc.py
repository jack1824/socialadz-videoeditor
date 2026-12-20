#!/usr/bin/env python3
"""QC v2: check a render against its timeline, its plan and the job's platform profile. No model, deterministic.

Shots come from work/timeline.json (written by render_edl.py assemble); picture-based cut detection is only a
cross-check. Hard checks (any failure -> passed: false): frame size and fps vs the plan, duration vs the timeline,
the platform profile (file size, bitrate limit and export cap, length, resolution, fps, codecs), loudness and true
peak, black frames outside planned fades, frozen picture in video clips, an all-silent output, caption reading speed
and line count, text and caption ink inside the profile's safe zone, and no reference footage or audio in the output.
Soft notes: first cut, first on-screen text, longest shot, reused footage, upscaling, silences, overlay placement.

Writes qc/qc_report.json (format: the qc-check skill), qc/output_contact_sheet.jpg (clip midpoints),
qc/critic_frames/*.jpg (long edge 1280: up to 16 clip midpoints + the first 3 s every 0.5 s).

Usage:
  python3 tools/qc.py --job JOB [--output output/final.mp4] [--no-detect]
"""
from __future__ import annotations

import argparse
import copy
import json
import re
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from analyze_reference import detect_cuts, shot_stats  # noqa: E402
from common import (IMAGE_EXT, color_stats_from_images, contact_sheet, list_media, media_info,  # noqa: E402
                    check_ff_popen, need, ok, popen_ff, run, run_ff, write_json)
import platforms  # noqa: E402
import render_edl  # noqa: E402

QC_VERSION = 2
TRUE_PEAK_MAX = -1.0      # dBTP
LOUDNESS_ISSUE_LU = 2.5   # |integrated - target| above this is an issue; above 1 LU a note
CPS_MAX = 20.0            # characters per second (Netflix adult guideline [S61])
CAPTION_LINES_MAX = 2
INK_TOLERANCE_PX = 2
SCAN_FPS = 10             # frames per second rendered for the safe-zone ink check
REUSE_HEAVY = 0.25        # share of output time showing source moments used more than once
UPSCALE_NOTE = 1.5
LEAK_FRAME_SIM = 0.7      # gradient correlation of 33x32 grey thumbnails: at or above = the same picture
LEAK_AUDIO_ISSUE = 0.5    # normalised cross-correlation
LEAK_AUDIO_NOTE = 0.3
SCENE_THRESHOLD = 0.3     # ffmpeg scene score for the cut-detection cross-check


# ---------------------------------------------------------------- measurements
def signal_scan(path: Path, has_audio: bool, scene: bool = True) -> dict:
    """One decode pass: black frames, frozen picture, scene changes (a quick cut detector on a 192 px copy, used only
    to cross-check the timeline), silences, loudness, loudness range and true peak."""
    vf = "blackdetect=d=0.25:pix_th=0.08,freezedetect=n=-60dB:d=1"
    fc = (f"[0:v]split[v1][v2];[v1]{vf}[vo];[v2]scale=192:-2,select='gt(scene,{SCENE_THRESHOLD})',showinfo[vs]"
          if scene else f"[0:v]{vf}[vo]")
    maps = ["-map", "[vo]"] + (["-map", "[vs]"] if scene else [])
    if has_audio:
        fc += ";[0:a]silencedetect=n=-45dB:d=1.2,ebur128=peak=true:framelog=quiet[ao]"
        maps += ["-map", "[ao]"]
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-filter_complex", fc, *maps, "-f", "null", "-"]
    err = run(cmd, check=False).stderr or ""
    scene_cuts = sorted({round(float(x), 3) for x in re.findall(r"pts_time:\s*([\d.]+)", err)})
    blacks = [(float(a), float(b)) for a, b in re.findall(r"black_start:([\d.]+) black_end:([\d.]+)", err)]
    fs = [float(x) for x in re.findall(r"freeze_start: ([\d.]+)", err)]
    fe = [float(x) for x in re.findall(r"freeze_end: ([\d.]+)", err)]
    freezes = [(s, fe[i] if i < len(fe) else None) for i, s in enumerate(fs)]
    ss = [float(x) for x in re.findall(r"silence_start: (-?[\d.]+)", err)]
    se = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", err)]
    sd = [float(x) for x in re.findall(r"silence_duration: ([\d.]+)", err)]
    silences = [(max(s, 0.0), se[i] if i < len(se) else None) for i, s in enumerate(ss)]
    summ = err[err.rfind("Summary:"):] if "Summary:" in err else ""
    num = lambda pat: (float(m.group(1)) if (m := re.search(pat, summ)) else None)  # noqa: E731
    return {"black_segments": blacks, "freeze_segments": freezes, "silence_segments": silences, "scene_cuts": scene_cuts,
            "long_silences_s": sd, "integrated_lufs": num(r"I:\s+(-?[\d.]+)\s+LUFS"),
            "lra": num(r"LRA:\s+(-?[\d.]+)\s+LU"), "true_peak_dbtp": num(r"Peak:\s+(-?[\d.]+|-inf)\s+dBFS")}


def read_timeline(job: Path) -> dict | None:
    p = job / "work" / "timeline.json"
    try:
        tl = json.loads(p.read_text())
        return tl if isinstance(tl.get("clips"), list) and tl["clips"] else None
    except (OSError, json.JSONDecodeError, AttributeError):
        return None


def cut_agreement(planned: list[float], detected: list[float], clips: list[dict]) -> int:
    """How many planned cuts have a detected cut nearby (transitions widen the window to their length)."""
    hit = 0
    for k, t in enumerate(planned, start=1):
        tr = (clips[k].get("transition_in") or {}) if k < len(clips) else {}
        tol = max(0.12, float(tr.get("dur", 0)) + 0.06 if tr.get("type", "cut") != "cut" else 0.12)
        if any(abs(d - t) <= tol for d in detected):
            hit += 1
    return hit


# ---------------------------------------------------------------- captions
def _ass_time(s: str) -> float:
    h, m, sec = s.strip().split(":")
    return int(h) * 3600 + int(m) * 60 + float(sec)


def _srt_time(s: str) -> float:
    h, m, rest = s.strip().replace(",", ".").split(":")
    return int(h) * 3600 + int(m) * 60 + float(rest)


def caption_events(path: Path) -> list[dict]:
    """[{start, end, text, lines}] from an .ass or .srt file; ASS override tags removed."""
    out = []
    raw = path.read_text(encoding="utf-8", errors="replace")
    if path.suffix.lower() == ".srt":
        for block in re.split(r"\n\s*\n", raw.replace("\r", "")):
            m = re.search(r"([\d:,.]+)\s*-->\s*([\d:,.]+)", block)
            if not m:
                continue
            body = block[m.end():].strip().split("\n")
            text = " ".join(x.strip() for x in body if x.strip())
            out.append({"start": _srt_time(m.group(1)), "end": _srt_time(m.group(2)), "text": text,
                        "lines": max(1, len([x for x in body if x.strip()]))})
        return out
    for ln in raw.splitlines():
        if not ln.startswith("Dialogue:"):
            continue
        parts = ln.split(",", 9)
        if len(parts) < 10:
            continue
        plain = re.sub(r"\{[^}]*\}", "", parts[9])
        lines = [x.strip() for x in re.split(r"\\[Nn]", plain)]
        out.append({"start": _ass_time(parts[1]), "end": _ass_time(parts[2]), "text": " ".join(x for x in lines if x),
                    "lines": max(1, len([x for x in lines if x]))})
    return out


def caption_check(events: list[dict]) -> dict:
    """Merge karaoke events (same text back to back) into displayed chunks; reading speed and lines per chunk."""
    chunks: list[dict] = []
    for e in sorted(events, key=lambda e: e["start"]):
        if not e["text"]:
            continue
        last = chunks[-1] if chunks else None
        if last and last["text"] == e["text"] and abs(e["start"] - last["end"]) <= 0.06:
            last["end"] = max(last["end"], e["end"])
            last["lines"] = max(last["lines"], e["lines"])
        else:
            chunks.append(dict(e))
    for c in chunks:
        c["chars"] = len(c["text"])
        c["cps"] = round(c["chars"] / max(c["end"] - c["start"], 1 / 30), 1)
    cps = np.array([c["cps"] for c in chunks]) if chunks else np.zeros(0)
    fast = sorted((c for c in chunks if c["cps"] > CPS_MAX), key=lambda c: -c["cps"])
    return {"events": len(events), "chunks": len(chunks),
            "cps_max": float(cps.max()) if cps.size else None,
            "cps_p90": round(float(np.percentile(cps, 90)), 1) if cps.size else None,
            "cps_mean": round(float(cps.mean()), 1) if cps.size else None,
            "lines_max": max((c["lines"] for c in chunks), default=0),
            "first_s": round(chunks[0]["start"], 2) if chunks else None,
            "too_fast": [{"t": round(c["start"], 2), "text": c["text"][:40], "cps": c["cps"]} for c in fast[:5]],
            "too_many_lines": [{"t": round(c["start"], 2), "text": c["text"][:40], "lines": c["lines"]}
                               for c in chunks if c["lines"] > CAPTION_LINES_MAX][:5]}


# ---------------------------------------------------------------- safe zone (render the text layers alone, measure ink)
def ink_scan(job: Path, plan: dict, rect: dict, W: int, H: int, L: float, layer: str) -> dict:
    """Render only texts + captions (layer "text") or only overlays narrower than the frame (layer "overlays") on a
    plain grey frame, SCAN_FPS frames a second, and measure where any ink lands against the safe rect."""
    p2 = copy.deepcopy({k: v for k, v in plan.items() if k != "_profile"})
    p2["_profile"] = plan.get("_profile")
    p2["grade"], p2["look"] = {}, {}
    if layer == "text":
        p2["overlays"] = []
    else:
        p2["texts"], p2["captions"] = [], {"enabled": False}
        p2["overlays"] = [ov for ov in plan.get("overlays") or [] if float(ov.get("width", 1.0)) < 0.95]
    vargs, vparts, vlabel = render_edl.video_graph(job, p2, 1)
    F = int(plan["output"].get("fps") or 30)
    cmd = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"color=c=0x808080:s={W}x{H}:r={F}:d={L:.3f}", *vargs,
           "-filter_complex", ";".join(vparts + [f"[{vlabel}]fps={SCAN_FPS},format=gray[g]"]), "-map", "[g]",
           "-f", "rawvideo", "-"]
    proc = popen_ff(cmd, cwd=str(job), stdout=subprocess.PIPE, stderr=subprocess.PIPE, max_seconds=L + 5)
    n = inked = 0
    bg = None
    union = [W, H, -1, -1]
    outside = []
    tol = INK_TOLERANCE_PX
    while True:
        buf = proc.stdout.read(W * H)
        if len(buf) < W * H:
            break
        fr = np.frombuffer(buf, np.uint8).reshape(H, W)
        if bg is None:
            bg = int(np.median(fr))
        m = np.abs(fr.astype(np.int16) - bg) > 24
        n += 1
        rows = np.flatnonzero(m.any(1))
        if not rows.size:
            continue
        cols = np.flatnonzero(m.any(0))
        inked += 1
        bb = [int(cols[0]), int(rows[0]), int(cols[-1]), int(rows[-1])]
        union = [min(union[0], bb[0]), min(union[1], bb[1]), max(union[2], bb[2]), max(union[3], bb[3])]
        if bb[0] < rect["x0"] - tol or bb[1] < rect["y0"] - tol or bb[2] > rect["x1"] - 1 + tol or bb[3] > rect["y1"] - 1 + tol:
            outside.append({"t": round((n - 1) / SCAN_FPS, 2), "ink_px": bb,
                            "ink_y": [round(bb[1] / H, 3), round((bb[3] + 1) / H, 3)],
                            "ink_x": [round(bb[0] / W, 3), round((bb[2] + 1) / W, 3)]})
    err = proc.stderr.read().decode(errors="replace")
    proc.wait()
    check_ff_popen(proc)
    res = {"frames_checked": n, "frames_with_ink": inked, "outside_frames": len(outside), "outside": outside[:8],
           "ink_union_px": union if inked else None, "passed": not outside}
    if proc.returncode != 0 or n == 0:
        res.update(passed=None, error=(err or "no frames rendered")[-600:])
    return res


# ---------------------------------------------------------------- footage use
def reuse_stats(plan: dict, timeline: dict | None) -> dict:
    """Source moments used more than once: per clip, how many clips overlap its source range (> 0.1 s)."""
    clips = plan.get("clips") or []
    durs = [c.get("dur") for c in (timeline or {}).get("clips", [])]
    uses = []
    for i, c in enumerate(clips):
        n = 1
        for j, d in enumerate(clips):
            if i == j or d.get("src") != c.get("src"):
                continue
            if c.get("in") is None or d.get("in") is None:  # stills: the same photo twice
                n += 1
                continue
            ov = min(float(c["out"]), float(d["out"])) - max(float(c["in"]), float(d["in"]))
            if ov > 0.1:
                n += 1
        uses.append(n)
    out_d = [float(durs[i]) if i < len(durs) and durs[i] is not None else render_edl.clip_duration(c)
             for i, c in enumerate(clips)]
    total = sum(out_d) or 1.0
    reused = [i for i, n in enumerate(uses) if n > 1]
    srcs = {}
    for c in clips:
        if c.get("in") is not None:
            srcs.setdefault(c["src"], []).append((float(c["in"]), float(c["out"])))
    used, union = 0.0, 0.0
    for iv in srcs.values():
        used += sum(b - a for a, b in iv)
        cur = None
        for a, b in sorted(iv):
            if cur and a <= cur[1]:
                cur[1] = max(cur[1], b)
            else:
                if cur:
                    union += cur[1] - cur[0]
                cur = [a, b]
        if cur:
            union += cur[1] - cur[0]
    return {"clips_reusing_footage": len(reused), "share_reused": round(sum(out_d[i] for i in reused) / total, 3),
            "max_uses": max(uses, default=0), "source_seconds_used": round(used, 2),
            "unique_source_seconds": round(union, 2), "reused_clips": reused[:40]}


def upscale_stats(job: Path, plan: dict) -> dict:
    """How much each clip is enlarged to fill the frame: cover scale, and with the clip's zoom on top."""
    W, H = int(plan["output"]["width"]), int(plan["output"]["height"])
    sizes: dict = {}
    per = []
    for i, c in enumerate(plan.get("clips") or []):
        src = render_edl.rp(job, c.get("src"))
        if src not in sizes:
            mi = media_info(src) if src and src.exists() else {}
            sizes[src] = (mi.get("width"), mi.get("height"))
        sw, sh = sizes[src]
        if not sw or not sh:
            continue
        base = max(W / sw, H / sh)
        z = c.get("zoom") or {}
        zm = max(float(z.get("from", 1.0)), float(z.get("to", z.get("from", 1.0))))
        per.append({"clip": i, "source": f"{sw}x{sh}", "factor": round(base, 2), "with_zoom": round(base * zm, 2)})
    return {"max": max((p["factor"] for p in per), default=None),
            "max_with_zoom": max((p["with_zoom"] for p in per), default=None),
            "clips_over_1_5": sum(1 for p in per if p["factor"] > UPSCALE_NOTE), "per_clip": per}


def planned_fades(plan: dict, timeline: dict | None) -> list[tuple[float, float]]:
    spans = []
    tl = (timeline or {}).get("clips") or []
    for i, c in enumerate(plan.get("clips") or []):
        if i >= len(tl):
            break
        s = float(tl[i]["start"])
        if c.get("fade_in_black"):
            spans.append((s, s + float(c["fade_in_black"])))
        tr = c.get("transition_in") or {}
        if tr.get("type") in ("fadeblack", "fade") and i > 0:
            spans.append((s, s + float(tr.get("dur", 0.3))))
    return spans


def clip_at(t: float, timeline: dict | None) -> int | None:
    for c in reversed((timeline or {}).get("clips") or []):
        if float(c["start"]) <= t:
            return int(c["i"])
    return None


# ---------------------------------------------------------------- frames
def grab_frames(video: Path, out_dir: Path, items: list[tuple[str, float]], width: int, fps: float) -> list[Path | None]:
    """Frames at the given times in ONE decode pass (select by frame number); names like common.extract_frames.
    items = [(prefix, t)]; returns the paths in item order (None if the video ended first)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    fps = fps or 30
    ns = sorted({max(0, int(round(t * fps))) for _, t in items})
    if not ns:
        return []
    tmp = out_dir / "_grab"
    if tmp.exists():
        for f in tmp.glob("*.jpg"):
            f.unlink()
    tmp.mkdir(exist_ok=True)
    expr = "+".join(f"eq(n,{n})" for n in ns)
    run(["ffmpeg", "-y", "-v", "error", "-i", str(video), "-an", "-vf", f"select='{expr}',scale={width}:-2",
         "-fps_mode", "passthrough", "-q:v", "3", str(tmp / "f_%04d.jpg")], check=False)
    got = sorted(tmp.glob("f_*.jpg"))
    by_n = {n: got[k] for k, n in enumerate(ns) if k < len(got)}
    out: list[Path | None] = []
    count: dict = {}
    for prefix, t in items:
        i = count[prefix] = count.get(prefix, -1) + 1
        src = by_n.get(max(0, int(round(t * fps))))
        if src is None:
            out.append(None)
            continue
        dst = out_dir / f"{prefix}_{i:03d}_{t:07.2f}.jpg"
        dst.write_bytes(src.read_bytes())
        out.append(dst)
    for f in got:
        f.unlink()
    tmp.rmdir()
    return out


# ---------------------------------------------------------------- reference leak
def _thumbs(path: Path, fps: float, limit: int) -> np.ndarray:
    kind = "image" if path.suffix.lower() in IMAGE_EXT else "video"
    vf = ("" if kind == "image" else f"fps={fps},") + "scale=33:32:flags=area,format=gray"
    p = run_ff(["ffmpeg", "-v", "error", "-i", str(path), "-vf", vf, "-frames:v", str(limit),
                "-f", "rawvideo", "-"], capture_output=True)
    n = len(p.stdout) // (33 * 32)
    return np.frombuffer(p.stdout[: n * 33 * 32], np.uint8).reshape(n, 32, 33) if n else np.zeros((0, 32, 33), np.uint8)


def _features(th: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Unit-length gradient fields of the thumbnails (a frame's fingerprint: grading, brightness and resizing change it
    little; unrelated pictures correlate near 0) and a flag for frames with enough detail to compare."""
    t = th.astype(np.float64)
    g = np.concatenate([np.diff(t, axis=2).reshape(len(t), -1), np.diff(t, axis=1).reshape(len(t), -1)], 1)
    g -= g.mean(1, keepdims=True)
    g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
    return g, t.reshape(len(t), -1).std(1) > 6


def _audio(path: Path, rate: int = 4000, seconds: float = 180) -> np.ndarray:
    p = run_ff(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-t", str(seconds), "-ac", "1", "-ar", str(rate),
                "-f", "f32le", "-"], capture_output=True)
    a = np.frombuffer(p.stdout, np.float32).astype(np.float64)
    return np.append(a[0], a[1:] - 0.97 * a[:-1]) if a.size > 1 else a  # pre-emphasis: hum and bass don't dominate


def _max_xcorr(x: np.ndarray, r: np.ndarray) -> float:
    """Highest normalised cross-correlation of window x anywhere in r."""
    n, m = len(x), len(r)
    if n < 400 or m < n:
        return 0.0
    nx = np.linalg.norm(x)
    if nx < 1e-6:
        return 0.0
    size = 1 << int(np.ceil(np.log2(n + m)))
    c = np.fft.irfft(np.fft.rfft(r, size) * np.conj(np.fft.rfft(x, size)), size)[: m - n + 1]
    e = np.concatenate([[0.0], np.cumsum(r * r)])
    er = np.sqrt(np.maximum(e[n:] - e[: m - n + 1], 1e-12))
    return float(np.max(np.abs(c) / (nx * er)))


def reference_leak(job: Path, outp: Path, dur: float) -> dict:
    refs = list_media(job / "reference") if (job / "reference").exists() else []
    if not refs:
        return {"checked": False, "reason": "no reference files", "passed": True}
    of, ok_o = _features(_thumbs(outp, 2, int(dur * 2) + 2))
    best_sim, best = -1.0, None
    for r in refs:
        if r.suffix.lower() in (".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"):
            continue
        rf, ok_r = _features(_thumbs(r, 2, 480))
        if not len(rf) or not len(of):
            continue
        sim = of @ rf.T
        sim[~ok_o, :] = -1
        sim[:, ~ok_r] = -1
        k = np.unravel_index(int(np.argmax(sim)), sim.shape)
        if sim[k] > best_sim:
            best_sim = float(sim[k])
            best = {"reference": r.name, "output_t": round(float(k[0]) / 2, 2), "reference_t": round(float(k[1]) / 2, 2)}
    corr, corr_at = 0.0, None
    oa = _audio(outp)
    if oa.size:
        win, hop = 4 * 4000, 2 * 4000
        for r in refs:
            if r.suffix.lower() in IMAGE_EXT:
                continue
            ra = _audio(r)
            for s in range(0, max(len(oa) - win, 0) + 1, hop):
                v = _max_xcorr(oa[s:s + win], ra)
                if v > corr:
                    corr, corr_at = v, {"reference": r.name, "output_t": round(s / 4000, 1)}
    frame_leak = best is not None and best_sim >= LEAK_FRAME_SIM
    audio_leak = corr >= LEAK_AUDIO_ISSUE
    return {"checked": True, "references": [r.name for r in refs],
            "closest_frame_similarity": round(best_sim, 3) if best else None, "closest_frame": best,
            "frame_threshold": LEAK_FRAME_SIM, "max_audio_correlation": round(corr, 3),
            "audio_at": corr_at, "audio_threshold": LEAK_AUDIO_ISSUE, "frame_leak": frame_leak, "audio_leak": audio_leak,
            "passed": not (frame_leak or audio_leak)}


# ---------------------------------------------------------------- main
def loudness_target(job: Path, plan: dict) -> float:
    """The loudness the renderer aimed at (render_edl finish): plan audio.target_lufs, else the brand kit's
    loudness_lufs, else -14."""
    au = plan.get("audio") or {}
    if au.get("target_lufs") is not None:
        return float(au["target_lufs"])
    try:
        b = render_edl.brand_of(job, dict(plan))  # a copy: brand_of caches the kit on the dict it gets
    except Exception:  # noqa: BLE001 - an unreadable kit must not break QC
        b = None
    return float((b or {}).get("loudness_lufs") or -14)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", required=True)
    ap.add_argument("--output", default=None)
    ap.add_argument("--no-detect", action="store_true", help="skip the picture-based cut detection cross-check")
    a = ap.parse_args()
    need("ffmpeg")
    job = Path(a.job).resolve()
    plan_p = job / "plan" / "edit_plan.json"
    try:
        raw_plan = json.loads(plan_p.read_text()) if plan_p.exists() else {}
    except json.JSONDecodeError:
        raw_plan = {}
    outp = Path(a.output) if a.output else job / ((raw_plan.get("output") or {}).get("path") or "output/final.mp4")
    if not outp.is_absolute():
        outp = job / outp
    if not outp.exists():
        ok(passed=False, issues=[f"output missing: {outp}"])
        return
    plan = render_edl.load_plan(job, plan_p) if raw_plan.get("clips") else {**raw_plan, "output": raw_plan.get("output") or {}}
    try:
        prof = plan.get("_profile") or platforms.resolve(job, plan)
    except ValueError as e:
        ok(passed=False, issues=[str(e)])
        return
    plan["_profile"] = prof
    qdir = job / "qc"
    qdir.mkdir(parents=True, exist_ok=True)
    info = media_info(outp)
    dur = float(info.get("duration") or 0)
    W, H, fps = int(info.get("width") or 0), int(info.get("height") or 0), float(info.get("fps") or 0)
    stats = render_edl.output_stats(outp)
    issues, notes = [], []
    checks: dict = {}
    timings: dict = {}
    clock = [time.time()]

    def lap(name: str):
        now = time.time()
        timings[name] = round(now - clock[0], 1)
        clock[0] = now

    def check(name: str, passed, detail=None, issue: str | None = None):
        checks[name] = {"passed": passed, **({"detail": detail} if detail is not None else {})}
        if passed is False and issue:
            issues.append(issue)

    # ---- frame size, fps, duration vs the plan and the timeline
    o = plan.get("output") or {}
    if o.get("width") and o.get("height"):
        same = (W, H) == (int(o["width"]), int(o["height"]))
        check("frame_size", same, f"{W}x{H}", f"size {W}x{H} != plan {o['width']}x{o['height']}")
    if o.get("fps"):
        check("fps", abs(fps - float(o["fps"])) <= 0.5, fps, f"fps {fps} != plan {o['fps']}")
    timeline = read_timeline(job)
    plan_clips = len(plan.get("clips") or [])
    if timeline:
        exp = float(timeline.get("duration", dur))
        check("duration", abs(exp - dur) <= 0.3, {"output": dur, "timeline": exp},
              f"duration {dur}s differs from timeline {exp}s")
        n_tl = len(timeline["clips"])
        stale = []  # clips whose planned length no longer matches the assembled one (plan edited after assemble)
        for i, (c, t) in enumerate(zip(plan.get("clips") or [], timeline["clips"])):
            try:
                if abs(render_edl.clip_duration(c) - float(t["dur"])) > 0.07 or c.get("src") != t.get("src"):
                    stale.append(i)
            except (KeyError, TypeError, ValueError, SystemExit):
                stale.append(i)
        current = (n_tl == plan_clips or not plan_clips) and not stale
        check("timeline_current", current, {"timeline_clips": n_tl, "plan_clips": plan_clips, "changed_clips": stale[:10]},
              f"work/timeline.json does not match the plan ({n_tl} vs {plan_clips} clips, changed: {stale[:10]}): "
              "the render is older than the plan; re-run render_edl.py --stage assemble")
    # ---- platform profile
    cap = o.get("max_bitrate_mbps")
    p_issues, p_notes = platforms.check_output(prof, stats, W, H, fps, cap_mbps=float(cap) if cap is not None else None)
    check("platform", not p_issues, {"issues": p_issues}, None)
    issues += p_issues
    notes += p_notes

    # ---- picture and sound in one pass (also the quick cut detector for the cross-check)
    sig = signal_scan(outp, bool(info.get("has_audio")), scene=not a.no_detect)
    lap("signal_scan")

    # ---- shots: the timeline, cut detection only as a cross-check
    tl_info: dict = {"plan_clips": plan_clips}
    if timeline:
        starts = [float(c["start"]) for c in timeline["clips"]]
        bounds = starts + [float(timeline.get("duration", dur))]
        tl_info.update(source="work/timeline.json", planned_shots=len(starts))
    else:
        bounds = None
        tl_info.update(source="detected")
        notes.append("no work/timeline.json: shots were detected from the picture (render with render_edl.py for exact shots)")
    detected = None
    if not timeline:  # no timeline: the same detector as the reference analysis, so pacing stays comparable
        detected, how = detect_cuts(outp, dur)
        tl_info.update(detected_cuts=len(detected), detector=how)
    elif not a.no_detect:
        detected = [c for c in sig["scene_cuts"] if 0.05 < c < dur - 0.05]
        tl_info.update(detected_cuts=len(detected), detector=f"ffmpeg scene > {SCENE_THRESHOLD} (192 px)")
        if timeline and len(starts) > 1:
            hit = cut_agreement(starts[1:], detected, plan.get("clips") or [])
            tl_info.update(matched_cuts=hit, agreement=round(hit / (len(starts) - 1), 2))
            if hit / (len(starts) - 1) < 0.5:
                notes.append(f"cut detection found {hit} of {len(starts) - 1} planned cuts (similar-looking shots or soft "
                             "transitions); shot counts come from the timeline")
    if bounds is None:
        bounds = [0.0] + (detected or []) + [dur]
    out_shots = shot_stats(bounds)
    lap("shots")

    au = plan.get("audio") or {}
    target = loudness_target(job, plan)
    lufs, tp = sig["integrated_lufs"], sig["true_peak_dbtp"]
    if info.get("has_audio") and lufs is not None:
        check("loudness", abs(lufs - target) <= LOUDNESS_ISSUE_LU, {"lufs": lufs, "target": target},
              f"loudness {lufs} LUFS (target {target})")
        if LOUDNESS_ISSUE_LU >= abs(lufs - target) > 1.0:
            notes.append(f"loudness {lufs} LUFS is more than 1 LU from the {target} target")
    if tp is not None:
        check("true_peak", tp <= TRUE_PEAK_MAX, tp, f"true peak {tp} dBTP is above {TRUE_PEAK_MAX} dBTP")
    fades = planned_fades(plan, timeline)
    bad_black = [b for b in sig["black_segments"]
                 if not any(b[0] >= s - 0.1 and b[1] <= e + 0.15 for s, e in fades)]
    check("black_frames", not bad_black, [list(b) for b in sig["black_segments"]],
          f"black frames outside planned fades at {[tuple(round(x, 2) for x in b) for b in bad_black[:5]]}")
    bad_freeze = []
    for s, e in sig["freeze_segments"]:
        e = e if e is not None else dur
        i = clip_at((s + e) / 2, timeline)
        src = str((plan.get("clips") or [{}])[i].get("src", "")) if i is not None and i < plan_clips else ""
        if Path(src).suffix.lower() in IMAGE_EXT or src.startswith("work/"):
            continue  # stills and rendered graphics may hold
        bad_freeze.append((round(s, 2), round(e, 2)))
    check("freeze_frames", not bad_freeze, [list(f) for f in sig["freeze_segments"]],
          f"frozen picture in video clips at {bad_freeze[:5]}")
    silent = sum(((e if e is not None else dur) - s) for s, e in sig["silence_segments"])
    expects_audio = bool(au.get("music") or plan.get("sfx") or au.get("keep_clip_audio", True))
    if info.get("has_audio") and dur:
        check("not_silent", not (expects_audio and silent >= 0.9 * dur), round(silent, 2),
              "the output is silent although the plan has sound")
    if sig["long_silences_s"]:
        notes.append(f"silent stretches (s): {[round(x, 2) for x in sig['long_silences_s'][:5]]}")

    # ---- captions: reading speed and lines
    cap_cfg = plan.get("captions") or {}
    cap_report = None
    if cap_cfg.get("enabled"):
        cf = render_edl.rp(job, cap_cfg.get("file")) if cap_cfg.get("file") else job / "work" / "captions.ass"
        if cf and cf.exists():
            cap_report = {"file": str(cf), **caption_check(caption_events(cf))}
            fast = cap_report["cps_p90"] is not None and cap_report["cps_p90"] > CPS_MAX
            check("caption_speed", not fast, {"cps_p90": cap_report["cps_p90"], "cps_max": cap_report["cps_max"]},
                  f"captions read too fast: 90th percentile {cap_report['cps_p90']} characters/s (max {CPS_MAX:g}); "
                  f"e.g. {cap_report['too_fast'][:2]}")
            if not fast and cap_report["too_fast"]:
                notes.append(f"{len(cap_report['too_fast'])}+ caption chunks above {CPS_MAX:g} characters/s, "
                             f"e.g. {cap_report['too_fast'][0]}")
            check("caption_lines", cap_report["lines_max"] <= CAPTION_LINES_MAX, cap_report["lines_max"],
                  f"captions with more than {CAPTION_LINES_MAX} lines: {cap_report['too_many_lines'][:2]}")
        else:
            check("captions_present", False, str(cf), "captions are on in the plan but the caption file is missing "
                  "(not burned in): run render_edl.py --stage captions, or turn captions off")

    # ---- safe zone: measured ink of texts + captions (issue) and of overlay graphics (note)
    rect = platforms.safe_rect(prof, W, H) if W and H else None
    zone: dict = {"profile": prof["id"], "rect_px": rect,
                  "zone": {k: prof["safe_zone"][k] for k in ("top", "bottom", "left", "right", "basis")}}
    has_text = bool(plan.get("texts")) or bool(cap_report)
    if rect and plan.get("clips") and has_text:
        zone["text"] = ink_scan(job, plan, rect, W, H, dur, "text")
        t = zone["text"]
        if t["passed"] is None:
            notes.append(f"safe-zone check could not render the text layers: {t.get('error', '')[:200]}")
        else:
            first = t["outside"][0] if t["outside"] else None
            check("safe_zone_text", t["passed"], {"outside_frames": t["outside_frames"]},
                  f"text or captions leave the {prof['id']} safe zone in {t['outside_frames']} of {t['frames_checked']} "
                  f"checked frames, e.g. at {first['t'] if first else '?'} s ink y {first['ink_y'] if first else ''} "
                  f"x {first['ink_x'] if first else ''} (zone y {prof['safe_zone']['top']}-{1 - prof['safe_zone']['bottom']:.2f}, "
                  f"x {prof['safe_zone']['left']}-{1 - prof['safe_zone']['right']:.2f})")
    elif not has_text:
        zone["text"] = {"passed": True, "note": "no texts or captions in the plan"}
    if rect and any(float(ov.get("width", 1.0)) < 0.95 for ov in plan.get("overlays") or []):
        zone["overlays"] = ink_scan(job, plan, rect, W, H, dur, "overlays")
        if zone["overlays"].get("passed") is False:
            notes.append(f"overlay graphics reach outside the {prof['id']} safe zone in "
                         f"{zone['overlays']['outside_frames']} checked frames: fine for effects, not for text or logos")
    if prof.get("aspect") and W and H and media_info_aspect(W, H) != prof["aspect"]:
        notes.append(f"the {prof['id']} safe zone is written for {prof['aspect']}; this output is {W}x{H}")

    lap("captions_safe_zone")
    # ---- reference leak
    leak = reference_leak(job, outp, dur)
    lap("reference_leak")
    if leak.get("checked"):
        check("reference_leak", leak["passed"], {k: leak[k] for k in ("closest_frame_similarity", "max_audio_correlation")},
              "the output contains reference material: " + ", ".join(
                  x for x, on in ((f"a frame matching {leak['closest_frame']}", leak["frame_leak"]),
                                  (f"audio correlating {leak['max_audio_correlation']} with {leak['audio_at']}",
                                   leak["audio_leak"])) if on))
        if not leak["audio_leak"] and leak["max_audio_correlation"] >= LEAK_AUDIO_NOTE:
            notes.append(f"output audio correlates {leak['max_audio_correlation']} with the reference: listen for reused audio")

    # ---- soft notes
    reuse = reuse_stats(plan, timeline) if plan.get("clips") else {}
    ups = upscale_stats(job, plan) if plan.get("clips") else {}
    tl_clips = (timeline or {}).get("clips") or []
    first_text = min([float(t.get("start", 0)) for t in plan.get("texts") or []] +
                     ([cap_report["first_s"]] if cap_report and cap_report.get("first_s") is not None else []), default=None)
    soft = {"first_cut_s": round(float(tl_clips[1]["start"]), 2) if len(tl_clips) > 1 else None,
            "first_text_s": first_text, "longest_shot_s": out_shots.get("max"),
            "share_reused": reuse.get("share_reused"), "upscale_max": ups.get("max"),
            "upscale_max_with_zoom": ups.get("max_with_zoom")}
    if soft["first_cut_s"] is not None and soft["first_cut_s"] > 3:
        notes.append(f"first cut at {soft['first_cut_s']} s: a slow open for short-form")
    if first_text is None:
        notes.append("no on-screen text or captions: sound-off viewers get no words")
    elif first_text > 3:
        notes.append(f"first on-screen text at {first_text} s")
    if out_shots.get("max") and out_shots["max"] > 5:
        notes.append(f"longest shot {out_shots['max']} s")
    if reuse.get("share_reused", 0) >= REUSE_HEAVY:
        notes.append(f"heavy reuse: {reuse['clips_reusing_footage']} of {plan_clips} clips "
                     f"({reuse['share_reused']:.0%} of the running time) show source moments used more than once "
                     f"({reuse['source_seconds_used']} s of footage drawn from {reuse['unique_source_seconds']} s)")
    if ups.get("max") and ups["max"] > UPSCALE_NOTE:
        notes.append(f"upscaled up to {ups['max']}x ({ups['max_with_zoom']}x with zoom) in {ups['clips_over_1_5']} "
                     "clips: soft picture; avoid grain and sharpen")

    # ---- frames: contact sheet (clip midpoints) + separate frames for the critic
    mids = [float(c["start"]) + float(c["dur"]) / 2 for c in tl_clips] if tl_clips else \
        [(bounds[i] + bounds[i + 1]) / 2 for i in range(len(bounds) - 1)]
    mids = [min(m, max(dur - 0.05, 0)) for m in mids]
    if len(mids) > 36:
        mids = [mids[int(i)] for i in np.linspace(0, len(mids) - 1, 36)]
    long_edge = min(1280, max(W, H) or 1280)
    fw = int(round(long_edge * W / max(W, H) / 2) * 2) if W and H else 720
    cdir = qdir / "critic_frames"
    if cdir.exists():
        for old in cdir.glob("*.jpg"):
            old.unlink()
    hook_t = [t / 2 for t in range(7) if t / 2 < dur - 0.02]
    got = grab_frames(outp, cdir, [("clip", t) for t in mids] + [("hook", t) for t in hook_t], fw, fps)
    frames = [f for f in got[:len(mids)] if f]
    hook = [f for f in got[len(mids):] if f]
    sheet = contact_sheet(frames, qdir / "output_contact_sheet.jpg", cols=6, labels=[f"{t:.1f}s" for t in mids])
    pick = [frames[int(i)] for i in np.linspace(0, len(frames) - 1, min(16, len(frames)))] if frames else []
    for f in frames:
        if f not in pick:
            f.unlink()
    out_color = color_stats_from_images(pick)
    lap("frames")

    # ---- compare with the reference style (when it was analysed)
    compare = {}
    mp = job / "analysis" / "metrics.json"
    if mp.exists():
        ref = json.loads(mp.read_text())
        rs = ref.get("shot_length_stats") or {}
        if rs.get("mean") and out_shots.get("mean"):
            ratio = out_shots["mean"] / rs["mean"]
            compare["mean_shot_ratio_out_vs_ref"] = round(ratio, 2)
            check("pacing", 0.6 <= ratio <= 1.6, round(ratio, 2),
                  f"pacing off: mean shot {out_shots['mean']}s vs reference {rs['mean']}s")
        rc = ref.get("color") or {}
        if rc.get("lab_mean") and out_color.get("lab_mean"):
            d = np.array(out_color["lab_mean"]) - np.array(rc["lab_mean"])
            compare["lab_mean_delta"] = [round(float(x), 2) for x in d]
            compare["delta_E_means"] = round(float(np.linalg.norm(d)), 2)
            compare["saturation_ratio"] = round(out_color["saturation_mean"] / max(rc["saturation_mean"], 1e-6), 2)
            compare["contrast_ratio"] = round(out_color["contrast_L_std"] / max(rc["contrast_L_std"], 1e-6), 2)
            if compare["delta_E_means"] > 12:
                notes.append("average colour is far from reference (check grade strength / LUT)")
        compare["reference_contact_sheet"] = (ref.get("files") or {}).get("contact_sheet")

    report = {
        "qc_version": QC_VERSION,
        # v1 fields (read by agents, evals/metrics.py and the UI)
        "output": str(outp), "media": info, "loudness_lufs": lufs, "shots": out_shots, "color": out_color,
        "compare_to_reference": compare, "black_segments": sig["black_segments"],
        "long_silences_s": sig["long_silences_s"], "issues": issues, "notes": notes, "passed": not issues,
        "output_contact_sheet": sheet,
        # v2
        "checks": checks,
        "platform": platforms.summary(prof, W or int(o.get("width") or 1080), H or int(o.get("height") or 1920),
                                      fps or 30),
        "file": stats,
        "timeline": tl_info,
        "audio": {"integrated_lufs": lufs, "target_lufs": target, "true_peak_dbtp": tp, "lra": sig["lra"],
                  "silence_segments": sig["silence_segments"]},
        "freeze_segments": sig["freeze_segments"],
        "captions": cap_report,
        "safe_zone": zone,
        "reference_leak": leak,
        "reuse": reuse,
        "upscale": ups,
        "soft": soft,
        "critic_frames": [str(p) for p in pick],
        "hook_frames": [str(p) for p in hook],
        "timings_s": timings,
    }
    write_json(qdir / "qc_report.json", report)
    ok(passed=not issues, issues=issues, notes=notes, compare=compare, report=str(qdir / "qc_report.json"), sheet=sheet,
       shots=out_shots.get("shot_count"), platform=prof["id"], file_mb=stats.get("mb"), video_mbps=stats.get("video_mbps"))


def media_info_aspect(w: int, h: int) -> str:
    from common import aspect_name
    return aspect_name(w, h)


if __name__ == "__main__":
    main()
