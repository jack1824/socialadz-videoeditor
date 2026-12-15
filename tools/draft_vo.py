#!/usr/bin/env python3
"""DRAFT voice-over from a script with a local TTS (Kokoro-82M through kokoro-onnx), to judge script timing before
the real voice is recorded. The output is always a draft: never publish it as the final voice.

Runs in the separate TTS venv (see requirements-tts.txt):
  .venv-tts/bin/python tools/draft_vo.py --setup                       # one-time model download (~92 + 28 MB); ask first
  .venv-tts/bin/python tools/draft_vo.py --text "Your script." --out JOB/work/vo_draft.wav [--voice af_heart] [--pace 150 | --speed X]
  .venv-tts/bin/python tools/draft_vo.py --brief JOB [--out JOB/work/vo_draft.wav]   # script from plan/creative_brief.json
  .venv-tts/bin/python tools/draft_vo.py --list-voices

Output: 48 kHz mono 16-bit WAV, a sidecar <out>.json ({draft: true, text, voice, model, licences}), and a JSON result
with `draft: true`, duration, words per second, per-line timings, generation time and the plan patch
`audio.voiceover = {src, draft: true, ...}`. Models live in models/kokoro/ (git-ignored; SF_KOKORO_DIR overrides) and
are downloaded only by --setup / --download, never silently.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.request
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, ok  # noqa: E402  (stdlib-only at import time, so it works in .venv-tts)

ROOT = Path(__file__).resolve().parents[1]
MODELS_DIR = Path(os.environ.get("SF_KOKORO_DIR") or ROOT / "models" / "kokoro")
OUT_RATE = 48000
MAX_DOWNLOAD = 500 * 1024 * 1024  # never fetch a single file over 500 MB
RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
MODEL_FILES = {  # name -> (bytes, sha256): sizes from the GitHub release, hashes of the files fetched on 2026-12-16
    "kokoro-v1.0.int8.onnx": (92361271, "6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb"),
    "voices-v1.0.bin": (28214398, "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"),
}
MODEL = "kokoro-v1.0.int8.onnx"
VOICES = "voices-v1.0.bin"
DEFAULT_VOICE = "af_heart"
LANG_BY_PREFIX = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi", "i": "it", "j": "ja", "p": "pt-br", "z": "cmn"}
LICENCES = {
    "model": "Kokoro-82M weights: Apache-2.0 (hexgrad/Kokoro-82M); ONNX conversion: MIT (taylorchu/kokoro-onnx)",
    "voices": "Kokoro-82M voice style vectors: Apache-2.0",
    "runtime": "kokoro-onnx 0.6.1: MIT; onnxruntime: MIT; phonemizer: GPL-3.0+; eSpeak NG (espeakng-loader): GPL-3.0+",
    "output": "Draft only: for timing the script. Replace with a recorded or properly licensed voice before publishing.",
}


# ---------------------------------------------------------------- script text
def script_from_brief(job: Path) -> tuple[list[str], str]:
    """Voice-over lines from <job>/plan/creative_brief.json.

    Assumed schema (director lane's creative brief, docs/research/workflow-audit.md 5.1): `vo_script` is a string or a
    list of strings / {text|line}. Also accepted: `script`, `voiceover`, `vo` (same shapes, or {script|text})."""
    p = job / "plan" / "creative_brief.json"
    if not p.exists():
        die(f"no creative brief at {p}; pass --text instead")
    try:
        brief = json.loads(p.read_text())
    except json.JSONDecodeError as e:
        die(f"creative_brief.json is not valid JSON: {e}")
    for key in ("vo_script", "script", "voiceover", "vo"):
        lines = as_lines(brief.get(key))
        if lines:
            return lines, f"plan/creative_brief.json:{key}"
    die("the creative brief has no voice-over script (vo_script); nothing to read")


def as_lines(v) -> list[str]:
    if v is None:
        return []
    if isinstance(v, str):
        return [ln.strip() for ln in v.splitlines() if ln.strip()]
    if isinstance(v, dict):
        return as_lines(v.get("script") or v.get("text") or v.get("lines"))
    if isinstance(v, list):
        out = []
        for x in v:
            if isinstance(x, dict):
                x = x.get("text") or x.get("line")
            if isinstance(x, str):
                out += as_lines(x)
        return out
    return []


def count_words(lines: list[str]) -> int:
    return sum(len(re.findall(r"[\w'’-]+", ln)) for ln in lines)


# ---------------------------------------------------------------- models
def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def models_present(d: Path) -> bool:
    return all((d / n).exists() and (d / n).stat().st_size == size for n, (size, _) in MODEL_FILES.items())


def download_models(d: Path) -> list[dict]:
    """Fetch the INT8 model and the voices file once: size checked before (HEAD) and after, hash recorded."""
    d.mkdir(parents=True, exist_ok=True)
    done = []
    for name, (size, digest) in MODEL_FILES.items():
        dest = d / name
        if dest.exists() and dest.stat().st_size == size:
            h = sha256(dest)
            if digest and h != digest:
                die(f"{dest} has the right size but sha256 {h}, not the pinned {digest}: delete it and run --setup again")
            done.append({"file": name, "bytes": size, "sha256": h, "status": "present, verified"})
            continue
        req = urllib.request.Request(RELEASE + name, method="HEAD", headers={"User-Agent": "styleforge-draft-vo"})
        with urllib.request.urlopen(req, timeout=60) as r:
            length = int(r.headers.get("Content-Length") or 0)
        if length > MAX_DOWNLOAD:
            die(f"{name} is {length / 1e6:.0f} MB, over the 500 MB limit: not downloading")
        if length != size:
            die(f"{name}: the release now reports {length} bytes, expected {size}; not downloading (check the release)")
        part = dest.with_suffix(dest.suffix + ".part")
        for attempt in range(1, 4):  # a stalled transfer times out after 60 s without data; try three times
            try:
                fetch(RELEASE + name, part)
                break
            except (OSError, TimeoutError) as e:  # URLError and socket timeouts are OSErrors
                part.unlink(missing_ok=True)
                if attempt == 3:
                    die(f"download of {name} failed three times ({type(e).__name__}: {e}); run --setup again later")
        if part.stat().st_size != size:
            got = part.stat().st_size
            part.unlink()
            die(f"{name}: downloaded {got} bytes, expected {size}")
        h = sha256(part)
        if digest and h != digest:
            part.unlink()
            die(f"{name}: sha256 {h} does not match the pinned {digest}")
        part.rename(dest)
        done.append({"file": name, "bytes": size, "sha256": h, "status": "downloaded"})
    return done


def fetch(url: str, part: Path):
    req = urllib.request.Request(url, headers={"User-Agent": "styleforge-draft-vo"})
    with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
            if f.tell() > MAX_DOWNLOAD:
                raise OSError("file grew past 500 MB while downloading; stopped")


def load_kokoro(d: Path):
    if not models_present(d):
        die(f"Kokoro model files are missing in {d}. Ask the user first, then run once: "
            f"{Path(sys.executable).as_posix()} tools/draft_vo.py --setup  (downloads ~92 MB model + ~28 MB voices)")
    try:
        from kokoro_onnx import Kokoro
    except ImportError:
        die("kokoro-onnx is not installed in this Python. Run draft_vo.py with .venv-tts/bin/python "
            "(set up from requirements-tts.txt)")
    return Kokoro(str(d / MODEL), str(d / VOICES))


# ---------------------------------------------------------------- audio
def resample(x, sr: int, rate: int = OUT_RATE):
    """Band-limited resampling with numpy's FFT (24 kHz -> 48 kHz for Kokoro). Pads with silence against wrap-around."""
    import numpy as np
    if sr == rate:
        return x.astype(np.float64)
    pad = int(sr * 0.05)
    xp = np.concatenate([np.zeros(pad), x.astype(np.float64), np.zeros(pad)])
    n = len(xp)
    m = int(round(n * rate / sr))
    X = np.fft.rfft(xp)
    Y = np.zeros(m // 2 + 1, dtype=complex)
    k = min(len(X), len(Y))
    Y[:k] = X[:k]
    y = np.fft.irfft(Y, m) * (m / n)
    p2 = int(round(pad * rate / sr))
    return y[p2:m - p2]


def write_wav(path: Path, y, rate: int = OUT_RATE, peak_db: float = -3.0):
    import numpy as np
    peak = float(np.abs(y).max()) if len(y) else 0.0
    if peak > 0:
        y = y * (10 ** (peak_db / 20) / peak)
    pcm = (np.clip(y, -1, 1) * 32767).astype("<i2")
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())


def synthesize(kokoro, lines: list[str], voice: str, speed: float, lang: str, gap: float):
    """One Kokoro call per line (it splits sentences and pauses itself); `gap` seconds of silence between lines."""
    import numpy as np
    parts, segs, t, sr = [], [], 0.0, 24000
    for i, line in enumerate(lines):
        audio, sr = kokoro.create(line, voice=voice, speed=speed, lang=lang)
        dur = len(audio) / sr
        segs.append({"text": line, "start": round(t, 3), "end": round(t + dur, 3)})
        parts.append(np.asarray(audio, dtype=np.float32))
        t += dur
        if i < len(lines) - 1 and gap > 0:
            parts.append(np.zeros(int(sr * gap), dtype=np.float32))
            t += gap
    return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32), sr, segs


def synthesize_at_pace(kokoro, lines: list[str], voice: str, lang: str, gap: float, pace_wpm: float,
                       speed: float | None):
    """Kokoro voices speak at different rates (about 175-205 wpm at speed 1). To judge script timing the draft should
    run at the planning pace (default 150 wpm, the usual voice-over convention), so the speed is fitted: up to three
    passes until words / duration is within 8% of the pace. An explicit --speed skips the fitting."""
    words = count_words(lines)
    s = speed if speed else 0.8
    passes = 0
    while True:
        passes += 1
        audio, sr, segs = synthesize(kokoro, lines, voice, s, lang, gap)
        dur = len(audio) / sr
        if speed or not pace_wpm or not dur or passes == 3:
            return audio, sr, segs, s, passes
        target = pace_wpm / 60.0
        if abs(words / dur - target) / target <= 0.08:
            return audio, sr, segs, s, passes
        gaps = gap * (len(lines) - 1)
        want = max(0.5, words / target - gaps)
        s = round(min(2.0, max(0.5, s * (dur - gaps) / want)), 3)


def rel_to(p: Path, base: Path | None) -> str:
    if base:
        try:
            return p.resolve().relative_to(base.resolve()).as_posix()
        except ValueError:
            pass
    return str(p)


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description="Draft voice-over with Kokoro-82M (local, offline after --setup)")
    ap.add_argument("--text", help="the script; blank lines/newlines separate lines")
    ap.add_argument("--text-file", help="read the script from a UTF-8 text file")
    ap.add_argument("--brief", help="job folder: read vo_script from plan/creative_brief.json")
    ap.add_argument("--job", help="job folder for plan-relative paths (implied by --brief)")
    ap.add_argument("--out", help="output WAV (default <job>/work/vo_draft.wav)")
    ap.add_argument("--voice", default=DEFAULT_VOICE, help=f"Kokoro voice (default {DEFAULT_VOICE}; --list-voices)")
    ap.add_argument("--speed", type=float, default=None, help="fixed Kokoro speed 0.5..2.0 (default: fitted to --pace)")
    ap.add_argument("--pace", type=float, default=150.0, help="target words per minute incl. pauses (default 150; 0 = speed 1)")
    ap.add_argument("--lang", help="espeak language (default from the voice prefix: a=en-us, b=en-gb, ...)")
    ap.add_argument("--gap", type=float, default=0.4, help="seconds of silence between script lines")
    ap.add_argument("--models-dir", default=str(MODELS_DIR))
    ap.add_argument("--setup", action="store_true", help="download the model files (once) and exit")
    ap.add_argument("--download", action="store_true", help="download missing model files before generating")
    ap.add_argument("--list-voices", action="store_true")
    a = ap.parse_args()
    md = Path(a.models_dir)

    if a.setup:
        files = download_models(md)
        ok(models_dir=str(md), files=files, licences=LICENCES)
        return
    if a.list_voices:
        k = load_kokoro(md)
        names = sorted(k.get_voices()) if hasattr(k, "get_voices") else sorted(k.voices.keys())
        ok(voices=names, default=DEFAULT_VOICE, note="first letter = language (a en-us, b en-gb, ...), second = f/m")
        return

    job = Path(a.brief or a.job).resolve() if (a.brief or a.job) else None
    if a.brief:
        lines, source = script_from_brief(job)
    elif a.text_file:
        lines, source = as_lines(Path(a.text_file).read_text(encoding="utf-8")), a.text_file
    elif a.text:
        lines, source = as_lines(a.text), "--text"
    else:
        die("give --text, --text-file or --brief JOB (or --setup / --list-voices)")
    if not lines:
        die("the script is empty")
    if a.speed is not None and not 0.5 <= a.speed <= 2.0:
        die("--speed must be between 0.5 and 2.0")
    if a.pace < 0 or (a.pace and not 60 <= a.pace <= 260):
        die("--pace must be 60..260 words per minute (or 0 for speed 1)")
    fixed = a.speed if a.speed is not None else (None if a.pace else 1.0)
    out = Path(a.out) if a.out else (job / "work" / "vo_draft.wav" if job else None)
    if out is None:
        die("give --out (or --brief/--job for the default <job>/work/vo_draft.wav)")
    if out.suffix.lower() != ".wav":
        die("--out must be a .wav file")
    lang = a.lang or LANG_BY_PREFIX.get(a.voice[:1], "en-us")

    if a.download and not models_present(md):
        download_models(md)
    t0 = time.perf_counter()
    kokoro = load_kokoro(md)
    t_load = time.perf_counter() - t0
    voices = kokoro.get_voices() if hasattr(kokoro, "get_voices") else list(kokoro.voices.keys())
    if a.voice not in voices:
        die(f"unknown voice '{a.voice}'. Voices: {', '.join(sorted(voices))}")
    t1 = time.perf_counter()
    try:
        audio, sr, segs, speed, passes = synthesize_at_pace(kokoro, lines, a.voice, lang, a.gap, a.pace, fixed)
    except Exception as e:  # noqa: BLE001 - phonemizer/onnx errors become a clean JSON error
        die(f"speech generation failed: {type(e).__name__}: {e}")
    t_gen = time.perf_counter() - t1
    y = resample(audio, sr, OUT_RATE)
    write_wav(out, y)
    dur = len(y) / OUT_RATE
    words = count_words(lines)
    src = rel_to(out, job)
    side = out.with_suffix(".json")
    meta = {"draft": True, "kind": "voiceover", "engine": "kokoro-onnx 0.6.1", "model": MODEL, "voice": a.voice, "lang": lang,
            "speed": speed, "text": "\n".join(lines), "lines": segs, "source": source, "duration": round(dur, 3), "words": words,
            "licences": LICENCES, "made": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    side.write_text(json.dumps(meta, indent=2) + "\n")
    ok(draft=True, out=str(out), sidecar=str(side), duration=round(dur, 3), sample_rate=OUT_RATE, channels=1,
       words=words, words_per_second=round(words / dur, 2) if dur else None,
       words_per_minute=round(60 * words / dur) if dur else None, pace_target=a.pace if fixed is None else None,
       voice=a.voice, lang=lang, speed=speed, passes=passes,
       lines=segs, source=source, load_seconds=round(t_load, 2), gen_seconds=round(t_gen, 2),
       realtime_factor=round(t_gen / dur, 3) if dur else None,
       plan_patch={"audio": {"voiceover": {"src": src, "draft": True, "start": 0, "gain_db": 0, "voice": a.voice,
                                           "engine": "kokoro"}}},
       note="DRAFT voice for timing only: keep audio.voiceover.draft = true until a real recording replaces it.")


if __name__ == "__main__":
    main()
