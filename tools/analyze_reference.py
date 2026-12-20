#!/usr/bin/env python3
"""Measure a reference video's (or reference photos') editing style.

Produces hard numbers an agent can't eyeball reliably: cut timing, shot-length
distribution, BPM / beats, how tightly cuts snap to beats, energy curve,
motion per shot, flash frames, loudness and colour statistics. Also writes
contact sheets so the agent can *look* at the style (captions, framing,
overlays, transitions) with the Read tool.

Usage:
  python3 tools/analyze_reference.py --input REF.mp4 --out JOB/analysis [--transcribe]
  python3 tools/analyze_reference.py --input REF_IMAGES_DIR --out JOB/analysis
"""
from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import (IMAGE_EXT, color_stats_from_images, contact_sheet, extract_frames, list_media,  # noqa: E402
                    loudness_lufs, media_info, need, ok, run, run_ff, write_json)


def detect_cuts(video: Path, duration: float) -> tuple[list[float], str]:
    """Return cut timestamps (seconds), excluding 0."""
    try:
        from scenedetect import AdaptiveDetector, detect  # type: ignore
        scenes = detect(str(video), AdaptiveDetector(), show_progress=False)
        cuts = [(s[0].seconds if hasattr(s[0], "seconds") else s[0].get_seconds()) for s in scenes][1:]
        return [round(c, 3) for c in cuts], "pyscenedetect-adaptive"
    except Exception:
        pass
    # Fallback: ffmpeg scene score
    p = run(["ffmpeg", "-hide_banner", "-i", str(video), "-an", "-vf", "select='gt(scene,0.32)',showinfo", "-f", "null", "-"], check=False,
            max_seconds=duration + 60 if duration else None)
    import re
    cuts = [float(m) for m in re.findall(r"pts_time:([\d.]+)", p.stderr or "")]
    cuts = [c for c in cuts if 0.05 < c < duration - 0.05]
    return [round(c, 3) for c in cuts], "ffmpeg-scene"


def luma_curve(video: Path, fps: int = 10, w: int = 96, h: int = 96) -> np.ndarray:
    """Decode a tiny fixed-size grayscale proxy (aspect doesn't matter for these metrics)."""
    cmd = ["ffmpeg", "-v", "error", "-i", str(video), "-vf", f"fps={fps},scale={w}:{h},format=gray", "-f", "rawvideo", "-"]
    raw = run_ff(cmd, capture_output=True).stdout
    n = len(raw) // (w * h)
    if n == 0:
        return np.zeros((0, h, w), np.uint8)
    return np.frombuffer(raw[: n * w * h], np.uint8).reshape(n, h, w)


def audio_analysis(video: Path) -> dict:
    out: dict = {}
    try:
        import librosa  # type: ignore
    except Exception:
        out["note"] = "librosa not installed - beat analysis skipped"
        return out
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "a.wav"
        p = run(["ffmpeg", "-y", "-v", "error", "-i", str(video), "-vn", "-ac", "1", "-ar", "22050", str(wav)], check=False)
        if p.returncode != 0 or not wav.exists():
            out["note"] = "no audio stream"
            return out
        y, sr = librosa.load(str(wav), sr=22050, mono=True)
    if len(y) < sr:
        out["note"] = "audio too short"
        return out
    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units="time")
    tempo = float(np.atleast_1d(tempo)[0])
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    onsets = librosa.onset.onset_detect(onset_envelope=onset_env, sr=sr, units="time")
    hop = int(sr * 0.5)
    rms = librosa.feature.rms(y=y, frame_length=hop, hop_length=hop)[0]
    rms_n = (rms / (rms.max() + 1e-9)).round(3)
    rise = np.diff(rms_n, prepend=rms_n[0])
    drop_t = float(np.argmax(rise) * 0.5) if len(rise) else None
    out.update(
        bpm=round(tempo, 1),
        beat_times=[round(float(b), 3) for b in beats],
        beat_interval=round(60.0 / tempo, 3) if tempo else None,
        onset_count=int(len(onsets)),
        energy_curve_0_5s=[float(x) for x in rms_n],
        biggest_energy_rise_at=drop_t,
    )
    return out


def cut_beat_alignment(cuts: list[float], beats: list[float], tol: float = 0.09) -> dict:
    if not cuts or not beats:
        return {}
    b = np.array(beats)
    d = np.array([np.min(np.abs(b - c)) for c in cuts])
    return {
        "fraction_cuts_on_beat": round(float((d <= tol).mean()), 3),
        "median_cut_to_beat_offset": round(float(np.median(d)), 3),
        "tolerance_s": tol,
    }


def shot_stats(bounds: list[float]) -> dict:
    lens = np.diff(bounds)
    if len(lens) == 0:
        return {}
    return {
        "shot_count": int(len(lens)),
        "mean": round(float(lens.mean()), 3),
        "median": round(float(np.median(lens)), 3),
        "min": round(float(lens.min()), 3),
        "max": round(float(lens.max()), 3),
        "p25": round(float(np.percentile(lens, 25)), 3),
        "p75": round(float(np.percentile(lens, 75)), 3),
        "cuts_per_second": round(float((len(lens) - 1) / max(bounds[-1], 1e-6)), 3),
        "first_3s_cuts": int(sum(1 for t in bounds[1:-1] if t < 3.0)),
        "histogram_s": {
            "<0.5": int((lens < 0.5).sum()), "0.5-1": int(((lens >= 0.5) & (lens < 1)).sum()),
            "1-2": int(((lens >= 1) & (lens < 2)).sum()), "2-4": int(((lens >= 2) & (lens < 4)).sum()),
            ">=4": int((lens >= 4).sum()),
        },
    }


def analyze_video(video: Path, out: Path, transcribe: bool) -> dict:
    need("ffmpeg")
    info = media_info(video)
    dur = info.get("duration", 0)
    cuts, method = detect_cuts(video, dur)
    bounds = [0.0] + cuts + [dur]
    shots = [{"i": i, "start": round(bounds[i], 3), "end": round(bounds[i + 1], 3), "dur": round(bounds[i + 1] - bounds[i], 3)}
             for i in range(len(bounds) - 1)]

    # motion + flashes from a tiny proxy
    fps = 10
    frames = luma_curve(video, fps=fps)
    motion = []
    flashes = []
    if len(frames) > 2:
        f = frames.astype(np.int16)
        diff = np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))
        motion = np.concatenate([[diff[0]], diff])
        mean_l = f.mean(axis=(1, 2))
        for i in range(1, len(mean_l) - 1):
            if mean_l[i] > 200 and mean_l[i] - min(mean_l[i - 1], mean_l[i + 1]) > 60:
                flashes.append(round(i / fps, 2))
        for s in shots:
            a, b = int(s["start"] * fps), max(int(s["end"] * fps), int(s["start"] * fps) + 1)
            seg = motion[a:b]
            s["motion"] = round(float(seg.mean()), 2) if len(seg) else 0.0
            s["brightness"] = round(float(mean_l[a:b].mean()), 1) if len(mean_l[a:b]) else 0.0

    audio = audio_analysis(video) if info.get("has_audio") else {"note": "no audio stream"}
    align = cut_beat_alignment(cuts, audio.get("beat_times", []))

    # representative frames: middle of each shot (cap 48)
    pick = shots if len(shots) <= 48 else [shots[int(i)] for i in np.linspace(0, len(shots) - 1, 48)]
    mids = [(s["start"] + s["end"]) / 2 for s in pick]
    fdir = out / "ref_frames"
    frames_p = extract_frames(video, fdir, mids, width=480, prefix="shot")
    labels = [f"#{s['i']} {s['start']:.1f}s d={s['dur']:.2f}" for s in pick]
    contact_sheet(frames_p, out / "ref_contact_sheet.jpg", cols=6, labels=labels)
    # hook: first 3 s densely (captions/hook style live here)
    hook_t = [t / 2 for t in range(0, 7) if t / 2 < dur]
    hook_p = extract_frames(video, out / "ref_hook", hook_t, width=480, prefix="hook")
    contact_sheet(hook_p, out / "ref_hook_sheet.jpg", cols=7, labels=[f"{t:.1f}s" for t in hook_t])

    colors = color_stats_from_images(frames_p)
    transcript = transcribe_words(video) if transcribe and info.get("has_audio") else None

    metrics = {
        "source": str(video),
        "media": info,
        "cut_detection": method,
        "shots": shots,
        "shot_length_stats": shot_stats(bounds),
        "audio": {k: v for k, v in audio.items()},
        "cut_beat_alignment": align,
        "loudness_lufs": loudness_lufs(video) if info.get("has_audio") else None,
        "flash_frames_at": flashes,
        "motion_overall": round(float(np.mean(motion)), 2) if len(motion) else None,
        "color": colors,
        "speech": transcript_summary(transcript, dur) if transcript else None,
        "files": {
            "contact_sheet": str(out / "ref_contact_sheet.jpg"),
            "hook_sheet": str(out / "ref_hook_sheet.jpg"),
            "frames_dir": str(fdir),
        },
    }
    if transcript:
        write_json(out / "ref_transcript.json", transcript)
    return metrics


def transcribe_words(media: Path):
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception:
        return None
    import os
    model = WhisperModel(os.environ.get("SF_WHISPER_MODEL", "small"), device="auto", compute_type="auto")
    segs, _ = model.transcribe(str(media), word_timestamps=True, vad_filter=True)
    words = []
    for s in segs:
        for w in s.words or []:
            words.append({"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)})
    return {"words": words}


def transcript_summary(t: dict, dur: float) -> dict:
    words = t.get("words", [])
    if not words:
        return {"words": 0}
    speak = sum(w["e"] - w["s"] for w in words)
    return {"words": len(words), "words_per_second": round(len(words) / max(dur, 1e-6), 2),
            "speech_ratio": round(speak / max(dur, 1e-6), 2), "first_words": " ".join(w["w"] for w in words[:25])}


def analyze_images(paths: list[Path], out: Path) -> dict:
    import shutil
    fdir = out / "ref_frames"
    fdir.mkdir(parents=True, exist_ok=True)
    local = []
    for i, p in enumerate(paths[:60]):
        dst = fdir / f"ref_{i:03d}{p.suffix.lower()}"
        shutil.copy(p, dst)
        local.append(dst)
    contact_sheet(local, out / "ref_contact_sheet.jpg", cols=min(6, max(1, len(local))))
    infos = [media_info(p) for p in local[:10]]
    return {"source": [str(p) for p in paths], "kind": "images", "media": infos,
            "color": color_stats_from_images(local),
            "files": {"contact_sheet": str(out / "ref_contact_sheet.jpg"), "frames_dir": str(fdir)}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True, help="reference video, image, or folder of images")
    ap.add_argument("--out", required=True)
    ap.add_argument("--transcribe", action="store_true", help="word-level transcript via faster-whisper if installed")
    a = ap.parse_args()
    src, out = Path(a.input), Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    if src.is_dir() or src.suffix.lower() in IMAGE_EXT:
        imgs = list_media(src, kinds=("image",))
        vids = list_media(src, kinds=("video",)) if src.is_dir() else []
        if vids and not imgs:
            src = vids[0]
        else:
            m = analyze_images(imgs, out)
            write_json(out / "metrics.json", m)
            return ok(metrics=str(out / "metrics.json"), kind="images", color=m["color"])
    m = analyze_video(src, out, a.transcribe)
    write_json(out / "metrics.json", m)
    ok(metrics=str(out / "metrics.json"), kind="video", shots=m["shot_length_stats"], bpm=m["audio"].get("bpm"),
       cut_beat_alignment=m["cut_beat_alignment"], loudness=m["loudness_lufs"], contact_sheet=m["files"]["contact_sheet"])


if __name__ == "__main__":
    main()
