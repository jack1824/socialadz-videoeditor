#!/usr/bin/env python3
"""Beat grid for the user's music so cuts can snap to it.

Outputs BPM, beat times, bar starts (every 4th beat from the strongest phase),
a 0.5 s energy curve and the biggest energy rise ("drop"), plus helper grids
for cutting every beat / every 2 beats starting at an offset.

Usage:
  python3 tools/beats.py --audio input/song.mp3 --out analysis/music_beats.json [--start 12.0 --duration 30]
"""
from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from common import die, ok, run, write_json  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--start", type=float, default=0.0, help="music offset that will be used in the edit")
    ap.add_argument("--duration", type=float, default=None)
    a = ap.parse_args()
    try:
        import librosa  # type: ignore
    except Exception:
        die("librosa not installed (pip install librosa soundfile)")
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "m.wav"
        cmd = ["ffmpeg", "-y", "-v", "error", "-ss", str(a.start), "-i", a.audio]
        if a.duration:
            cmd += ["-t", str(a.duration)]
        run(cmd + ["-vn", "-ac", "1", "-ar", "22050", str(wav)])
        y, sr = librosa.load(str(wav), sr=22050, mono=True)
    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units="time")
    tempo = float(np.atleast_1d(tempo)[0])
    beats = np.asarray(beats, dtype=float)
    onset = librosa.onset.onset_strength(y=y, sr=sr)
    frames = librosa.time_to_frames(beats, sr=sr)
    frames = frames[frames < len(onset)]
    strength = onset[frames] if len(frames) else np.array([])
    phase = int(np.argmax([strength[p::4].sum() for p in range(4)])) if len(strength) >= 8 else 0
    hop = int(sr * 0.5)
    rms = librosa.feature.rms(y=y, frame_length=hop, hop_length=hop)[0]
    rms_n = rms / (rms.max() + 1e-9)
    rise = np.diff(rms_n, prepend=rms_n[0])
    res = {
        "audio": a.audio, "offset_used": a.start, "bpm": round(tempo, 2),
        "beat_interval": round(60 / tempo, 4) if tempo else None,
        "beats": [round(float(b), 3) for b in beats],
        "bars": [round(float(b), 3) for b in beats[phase::4]],
        "every_2_beats": [round(float(b), 3) for b in beats[phase::2]],
        "energy_curve_0_5s": [round(float(x), 3) for x in rms_n],
        "drop_at": round(float(np.argmax(rise) * 0.5), 2) if len(rise) else None,
        "note": "times are relative to --start (i.e. to the music as it will play in the edit)",
    }
    write_json(a.out, res)
    ok(out=a.out, bpm=res["bpm"], beats=len(res["beats"]), drop_at=res["drop_at"])


if __name__ == "__main__":
    main()
