#!/usr/bin/env python3
"""Index the user's own footage/photos so the planner can choose shots.

For each video: duration, size, fps, audio, colour (transfer sdr/hlg/pq/log, primaries, bit depth), rotation,
internal shot boundaries, motion per shot, and a labelled contact sheet (timestamps burned in) that the agent can
look at. For images: size/aspect and one combined contact sheet. tools/preflight.py turns this into warnings.

Usage:
  python3 tools/index_footage.py --input JOB/input --out JOB/analysis/footage [--transcribe]
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from analyze_reference import detect_cuts, luma_curve, transcribe_words  # noqa: E402
from common import contact_sheet, extract_frames, list_media, media_info, ok, write_json  # noqa: E402
from preflight import stream_info  # noqa: E402

CLEANUP_MIN_WORDS = 20  # a clip with this many words is talking footage: run the clean-up proposals


def index_video(p: Path, out: Path, idx: int, transcribe: bool) -> dict:
    info = media_info(p)
    dur = info.get("duration", 0) or 0
    cuts, _ = detect_cuts(p, dur) if dur > 1 else ([], "none")
    bounds = [0.0] + cuts + [dur]
    frames = luma_curve(p, fps=5)
    motion = None
    if len(frames) > 2:
        d = np.abs(np.diff(frames.astype(np.int16), axis=0)).mean(axis=(1, 2))
        motion = np.concatenate([[d[0]], d])
    segments = []
    for i in range(len(bounds) - 1):
        a, b = bounds[i], bounds[i + 1]
        seg = {"start": round(a, 2), "end": round(b, 2)}
        if motion is not None:
            m = motion[int(a * 5): max(int(b * 5), int(a * 5) + 1)]
            seg["motion"] = round(float(m.mean()), 2) if len(m) else 0
        segments.append(seg)
    # sample ~1 frame / 1.5s, max 24, labelled with timestamps
    n = int(min(24, max(4, dur / 1.5)))
    times = list(np.linspace(0.1, max(dur - 0.1, 0.1), n))
    fr = extract_frames(p, out / f"clip{idx:02d}_frames", times, width=360, prefix="t")
    sheet = out / f"clip{idx:02d}_sheet.jpg"
    contact_sheet(fr, sheet, cols=6, cell_w=280, labels=[f"{p.name[:14]} {t:.1f}s" for t in times])
    color = stream_info(p)
    entry = {"id": f"clip{idx:02d}", "path": str(p), **info, "rotation": color.get("rotation", 0), "color": color,
             "segments": segments, "contact_sheet": str(sheet)}
    if transcribe and info.get("has_audio"):
        t = transcribe_words(p)
        if t:
            entry["transcript_words"] = len(t["words"])
            entry["transcript_text"] = " ".join(w["w"] for w in t["words"])[:1500]
            write_json(out / f"clip{idx:02d}_transcript.json", t)
    return entry


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--transcribe", action="store_true")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    vids = list_media(a.input, kinds=("video",))
    imgs = list_media(a.input, kinds=("image",))
    auds = list_media(a.input, kinds=("audio",))
    index = {"videos": [], "images": [], "audio": []}
    for i, v in enumerate(vids):
        index["videos"].append(index_video(v, out, i, a.transcribe))
    if imgs:
        index["images"] = [media_info(p) for p in imgs]
        contact_sheet(imgs[:48], out / "images_sheet.jpg", cols=6, cell_w=260, labels=[p.name[:24] for p in imgs[:48]])
        index["images_sheet"] = str(out / "images_sheet.jpg")
    index["audio"] = [media_info(p) for p in auds]
    index["total_video_seconds"] = round(sum(v.get("duration", 0) for v in index["videos"]), 2)
    write_json(out / "footage_index.json", index)
    cleanup = None
    if a.transcribe and any(int(v.get("transcript_words") or 0) >= CLEANUP_MIN_WORDS for v in index["videos"]):
        # talking footage: propose silence / filler / retake cuts once (proposals only; tools/cleanup_speech.py)
        job = Path(a.input).resolve().parent
        p = subprocess.run([sys.executable, str(Path(__file__).parent / "cleanup_speech.py"), "--job", str(job)],
                           capture_output=True, text=True)
        if p.returncode == 0:
            cleanup = str(job / "analysis" / "cleanup.json")
            index["cleanup"] = "analysis/cleanup.json"
            write_json(out / "footage_index.json", index)
    ok(index=str(out / "footage_index.json"), videos=len(vids), images=len(imgs), audio=len(auds),
       total_video_seconds=index["total_video_seconds"], cleanup=cleanup)


if __name__ == "__main__":
    main()
