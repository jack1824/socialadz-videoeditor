#!/usr/bin/env python3
"""Quality-check a render against the plan and the reference style.

Measures the output the same way the reference was measured (cut pacing,
colour, loudness) and flags technical problems (wrong size/fps, black frames,
long silences, clipping loudness). Writes qc/qc_report.json and an output
contact sheet the reviewer agent compares with the reference sheet.

Usage:
  python3 tools/qc.py --job JOB [--output output/final.mp4]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from analyze_reference import detect_cuts, shot_stats  # noqa: E402
from common import (color_stats_from_images, contact_sheet, extract_frames, loudness_lufs, media_info,  # noqa: E402
                    need, ok, run, write_json)


def black_and_silence(path: Path) -> dict:
    p = run(["ffmpeg", "-hide_banner", "-i", str(path), "-vf", "blackdetect=d=0.25:pix_th=0.08",
             "-af", "silencedetect=n=-45dB:d=1.2", "-f", "null", "-"], check=False)
    err = p.stderr or ""
    blacks = [(float(a), float(b)) for a, b in re.findall(r"black_start:([\d.]+) black_end:([\d.]+)", err)]
    sil = re.findall(r"silence_duration: ([\d.]+)", err)
    return {"black_segments": blacks, "long_silences_s": [float(s) for s in sil]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", required=True)
    ap.add_argument("--output", default=None)
    a = ap.parse_args()
    need("ffmpeg")
    job = Path(a.job).resolve()
    plan_p = job / "plan" / "edit_plan.json"
    plan = json.loads(plan_p.read_text()) if plan_p.exists() else {}
    outp = Path(a.output) if a.output else job / (plan.get("output", {}).get("path") or "output/final.mp4")
    if not outp.is_absolute():
        outp = job / outp
    if not outp.exists():
        ok(passed=False, issues=[f"output missing: {outp}"])
        return
    info = media_info(outp)
    dur = info.get("duration", 0)
    issues, notes = [], []
    o = plan.get("output", {})
    if o:
        if (info.get("width"), info.get("height")) != (o.get("width"), o.get("height")):
            issues.append(f"size {info.get('width')}x{info.get('height')} != plan {o.get('width')}x{o.get('height')}")
        if o.get("fps") and abs((info.get("fps") or 0) - o["fps"]) > 0.5:
            issues.append(f"fps {info.get('fps')} != plan {o['fps']}")
    tl = job / "work" / "timeline.json"
    if tl.exists():
        exp = json.loads(tl.read_text()).get("duration", dur)
        if abs(exp - dur) > 0.3:
            issues.append(f"duration {dur}s differs from timeline {exp}s")
    lufs = loudness_lufs(outp) if info.get("has_audio") else None
    target = (plan.get("audio") or {}).get("target_lufs", -14)
    if lufs is not None and abs(lufs - target) > 2.5:
        issues.append(f"loudness {lufs} LUFS (target {target})")
    bs = black_and_silence(outp)
    if bs["black_segments"]:
        issues.append(f"black frames at {bs['black_segments'][:5]}")
    if bs["long_silences_s"]:
        notes.append(f"silent stretches (s): {bs['long_silences_s'][:5]}")

    cuts, _ = detect_cuts(outp, dur)
    bounds = [0.0] + cuts + [dur]
    out_shots = shot_stats(bounds)
    mids = [(bounds[i] + bounds[i + 1]) / 2 for i in range(len(bounds) - 1)]
    if len(mids) > 36:
        mids = [mids[int(i)] for i in np.linspace(0, len(mids) - 1, 36)]
    qdir = job / "qc"
    frames = extract_frames(outp, qdir / "out_frames", mids, width=480, prefix="out")
    sheet = contact_sheet(frames, qdir / "output_contact_sheet.jpg", cols=6, labels=[f"{t:.1f}s" for t in mids])
    out_color = color_stats_from_images(frames)

    compare = {}
    mp = job / "analysis" / "metrics.json"
    if mp.exists():
        ref = json.loads(mp.read_text())
        rs = ref.get("shot_length_stats") or {}
        if rs.get("mean") and out_shots.get("mean"):
            ratio = out_shots["mean"] / rs["mean"]
            compare["mean_shot_ratio_out_vs_ref"] = round(ratio, 2)
            if ratio > 1.6 or ratio < 0.6:
                issues.append(f"pacing off: mean shot {out_shots['mean']}s vs reference {rs['mean']}s")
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
    report = {"output": str(outp), "media": info, "loudness_lufs": lufs, "shots": out_shots, "color": out_color,
              "compare_to_reference": compare, **bs, "issues": issues, "notes": notes, "passed": not issues,
              "output_contact_sheet": sheet}
    write_json(qdir / "qc_report.json", report)
    ok(passed=not issues, issues=issues, notes=notes, compare=compare, report=str(qdir / "qc_report.json"), sheet=sheet)


if __name__ == "__main__":
    main()
