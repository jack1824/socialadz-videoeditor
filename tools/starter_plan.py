#!/usr/bin/env python3
"""Starter timeline without Claude: every upload in order, plain cuts, rough cut rendered.

Writes <job>/plan/edit_plan.json (plan-edit schema) and <job>/plan/plan_summary.md, then runs
render_edl.py --stage assemble so work/assembled.mp4 is ready for the studio preview.

What the plan contains (deterministic, no model calls):
  - clips and photos in upload order (see "Upload order" below)
  - each video: its most active window of --seconds-per-clip seconds, taken from
    analysis/footage/footage_index.json (segments[].motion); with no motion data, its first N s;
    always clamped to the clip's length
  - each photo: a 1.5 s still
  - plain cuts; no zoom, flash, grade, look, captions, texts, overlays or sfx
  - music: job.json options.music if that file exists, else the first audio file in input/ (upload
    order); music_start 0, clip audio kept, no ducking, target -14 LUFS
  - output: 9:16 1080x1920, 16:9 1920x1080, 1:1 1080x1080 or 4:5 1080x1350 at 30 fps, output/final.mp4
    (--aspect, else job.json options.aspect if it is one of those, else 9:16)
If footage_index.json is missing (or unreadable) it is built first with tools/index_footage.py.
An existing plan/edit_plan.json is copied to plan/history/edit_plan_<ms>.json before it is replaced.

Upload order: the server writes uploads into input/ one after another, in the order they were picked,
so file creation time is upload order (st_birthtime on macOS/Windows; mtime on systems without a birth
time). Ties keep index_footage's order (sorted path names). Copying a job folder resets creation
times, so a copied job falls back to roughly name order.

Usage:
  python3 tools/starter_plan.py --job JOB [--seconds-per-clip 3] [--aspect 9:16|16:9|1:1|4:5] [--no-render]
"""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import math
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import AUDIO_EXT, IMAGE_EXT, VIDEO_EXT, die, list_media, media_info, ok, write_json  # noqa: E402

TOOLS = Path(__file__).resolve().parent
REPO = TOOLS.parent
SIZES = {"9:16": (1080, 1920), "16:9": (1920, 1080), "1:1": (1080, 1080), "4:5": (1080, 1350)}
DEFAULT_ASPECT = "9:16"
FPS = 30
STILL_SECONDS = 1.5
MIN_VIDEO_SECONDS = 0.3   # shorter videos are skipped
END_GUARD = 0.05          # stay this far from a video's end so the last frame really exists
GRID = 0.05               # step (s) when searching for the most active window


def progress(msg: str):
    print(msg, file=sys.stderr, flush=True)


def last_json(text: str):
    """Last JSON object printed by a tool (a tool may print a failed sub-step's JSON before its result)."""
    dec, i, last = json.JSONDecoder(), 0, None
    while True:
        j = text.find("{", i)
        if j < 0:
            return last
        try:
            obj, i = dec.raw_decode(text, j)
            if isinstance(obj, dict):
                last = obj
        except json.JSONDecodeError:
            i = j + 1


def run_tool(script: str, args: list[str]) -> tuple[bool, dict, str]:
    """Run a sibling tool with this interpreter. Returns (ok, result JSON, error text)."""
    # the child writes UTF-8 and we read UTF-8, whatever the system locale (cp1252 on many Windows machines)
    p = subprocess.run([sys.executable, str(TOOLS / script), *args], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    res = last_json(p.stdout or "") or {}
    if p.returncode != 0 or res.get("ok") is False:
        err = res.get("error") or (p.stderr or p.stdout or "").strip()[-1500:] or f"exit code {p.returncode}"
        return False, res, str(err)
    return True, res, ""


def quiet_info(path: Path) -> dict:
    """media_info without letting a failed ffprobe print its error JSON into our stdout. Never raises: a probe that
    crashes (e.g. ffprobe output the system locale cannot decode) counts as an unreadable file."""
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            return media_info(path)
    except Exception as e:  # noqa: BLE001
        return {"error": f"{type(e).__name__}: {e}"[:300]}


def created_at(p: Path) -> float:
    st = p.stat()
    t = getattr(st, "st_birthtime", None)
    if not t:
        t = st.st_ctime if os.name == "nt" else st.st_mtime
    return float(t)


def hidden(p: Path, base: Path) -> bool:
    return any(part.startswith(".") for part in p.relative_to(base).parts)


def read_job(job: Path, notes: list[str]) -> dict:
    jp = job / "job.json"
    if not jp.exists():
        return {}
    try:
        data = json.loads(jp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError) as e:  # ValueError covers JSONDecodeError and UnicodeDecodeError
        notes.append(f"job.json could not be read ({e}); used default settings.")
        return {}


def load_index(job: Path, inp: Path, notes: list[str]) -> tuple[dict, str | None]:
    """footage_index.json, built first if missing or unreadable. Returns (index, error); {} when indexing failed."""
    idx_path = job / "analysis" / "footage" / "footage_index.json"
    index = None
    if idx_path.exists():
        try:
            index = json.loads(idx_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            index = None
    if not isinstance(index, dict):
        progress("Indexing footage")
        good, _, err = run_tool("index_footage.py", ["--input", str(inp), "--out", str(idx_path.parent)])
        if good:
            try:
                index = json.loads(idx_path.read_text(encoding="utf-8"))
            except (OSError, ValueError) as e:
                good, err = False, str(e)
        if not good:
            notes.append("The footage index could not be built, so each video's first seconds are used "
                         "instead of its most active part.")
            return {}, (err or "unknown error")[-800:]
    return (index if isinstance(index, dict) else {}), None


def index_finder(index: dict, job: Path):
    """Map input files to index entries (index paths may be absolute or relative to the repo/cwd/job)."""
    by_path: dict[Path, dict] = {}
    by_name: dict[str, list[dict]] = {}
    for kind in ("videos", "images", "audio"):
        for e in index.get(kind) or []:
            s = e.get("path") if isinstance(e, dict) else None
            if not s:
                continue
            p = Path(s)
            for cand in ([p] if p.is_absolute() else [Path.cwd() / p, REPO / p, job / p]):
                try:
                    if cand.exists():
                        by_path[cand.resolve()] = e
                        break
                except OSError:
                    continue
            by_name.setdefault(p.name, []).append(e)

    def find(f: Path) -> dict | None:
        e = by_path.get(f.resolve())
        if e is None:
            same = by_name.get(f.name) or []
            e = same[0] if len(same) == 1 else None
        return e

    return find


def on_grid(t: float) -> float:
    """t rounded down to whole frames, so in/out points and clip lengths stay on the FPS grid."""
    return math.floor(t * FPS + 1e-6) / FPS


def pick_window(segments, dur: float, want: float) -> tuple[float, float, str]:
    """Most active `want`-second window of a video from the index's per-shot motion.
    Ties (e.g. a single-shot clip) take the middle of the tied range, which avoids shaky starts and ends.
    The window length and its start are whole frames, so the assembled video and its audio stay the same length."""
    usable = dur - END_GUARD if dur > 4 * END_GUARD else dur
    whole = usable < want - 1e-6
    n = on_grid(min(want, usable)) or min(want, usable)
    pieces = []
    for s in segments or []:
        try:
            a, b, m = float(s["start"]), float(s["end"]), float(s["motion"])
        except (KeyError, TypeError, ValueError):
            pieces = []
            break
        a, b = max(0.0, a), min(usable, b)
        if b > a:
            pieces.append((a, b, m))
    span = usable - n
    if whole or not pieces or span < GRID:
        return 0.0, round(n, 3), "whole clip" if whole else f"first {round(n, 2):g} s"

    def score(s0: float) -> float:
        s1 = s0 + n
        return sum(max(0.0, min(b, s1) - max(a, s0)) * m for a, b, m in pieces) / n

    starts = [k * GRID for k in range(int(span / GRID + 1e-9) + 1)]
    if span - starts[-1] > 1e-6:
        starts.append(span)
    scores = [score(s) for s in starts]
    best = max(scores)
    tol = 1e-6 * max(1.0, abs(best))
    first = next(k for k, v in enumerate(scores) if v >= best - tol)
    last = first
    while last + 1 < len(scores) and scores[last + 1] >= best - tol:
        last += 1
    s0 = round((starts[first] + starts[last]) / 2 * FPS) / FPS
    s0 = min(max(s0, 0.0), on_grid(span))
    return round(s0, 3), round(s0 + n, 3), f"most active {round(n, 2):g} s"


def usable_audio(p: Path, find) -> bool:
    info = find(p) or quiet_info(p)
    return not info.get("error") and bool(info.get("has_audio")) and float(info.get("duration") or 0) > 0


def choose_music(job: Path, options: dict, audio_files: list[Path], find, notes: list[str]) -> str | None:
    opt = options.get("music")
    if isinstance(opt, str) and opt.strip():
        mp = (job / opt.strip()).resolve()
        inside = mp == job or job in mp.parents
        if inside and mp.is_file() and mp.suffix.lower() in AUDIO_EXT and usable_audio(mp, find):
            return mp.relative_to(job).as_posix()
        notes.append(f"Music from the job settings ({opt}) was not usable; looked for another audio file in input/.")
    for p in audio_files:
        if usable_audio(p, find):
            return p.relative_to(job).as_posix()
        notes.append(f"Skipped {p.name} as music: it could not be read.")
    return None


def backup_plan(plan_path: Path) -> str | None:
    if not plan_path.exists():
        return None
    hist = plan_path.parent / "history"
    hist.mkdir(parents=True, exist_ok=True)
    dst = hist / f"edit_plan_{int(time.time() * 1000)}.json"
    shutil.copyfile(plan_path, dst)
    return str(dst)


def write_summary(path: Path, rows: list[dict], total: float, aspect: str, W: int, H: int, want: float,
                  music: str | None, skipped: list[str], notes: list[str], backup: str | None):
    n = len(rows)
    lines = [
        "# Starter timeline",
        "",
        f"Starter timeline: {n} clip{'s' if n != 1 else ''}, {total:.1f} s, made without Claude. Your videos and photos "
        f"play in the order you uploaded them: each video gives its most active {want:g} s, each photo shows for "
        f"{STILL_SECONDS:g} s, joined with plain cuts.",
        "",
        f"- Format: {aspect} ({W}x{H}), {FPS} fps",
        (f"- Music: {music} from the start, clip sound kept, no ducking" if music
         else "- Music: none (no audio file in the uploads), clip sound kept"),
        "- Captions, text, graphics and sound effects: none yet",
        "",
        "| # | File | Part used | Length |",
        "|---|---|---|---|",
    ]
    for i, r in enumerate(rows, 1):
        lines.append(f"| {i} | {r['name']} | {r['used']} | {r['dur']:.2f} s |")
    extra = [f"Skipped {s}." for s in skipped] + notes
    if backup:
        extra.append(f"The previous plan was saved to {Path(backup).parent.name}/{Path(backup).name}.")
    if extra:
        lines += ["", "Notes:"] + [f"- {x}" for x in extra]
    lines += ["", "Open the studio to trim, reorder or add effects, or ask Claude to restyle it.", ""]
    path.write_text("\n".join(lines), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="Starter timeline from the uploads, without Claude.")
    ap.add_argument("--job", required=True)
    ap.add_argument("--seconds-per-clip", type=float, default=3.0)
    ap.add_argument("--aspect", choices=list(SIZES), default=None)
    ap.add_argument("--no-render", action="store_true", help="write the plan only, skip render_edl --stage assemble")
    ap.add_argument("--use-cleanup", action="store_true",
                    help="talking heads: use analysis/cleanup.json's kept ranges (pauses, fillers, retakes removed) "
                         "for clips it covers, instead of one window per clip (opt-in; the proposals are not reviewed)")
    a = ap.parse_args()

    job = Path(a.job).resolve()
    if not job.is_dir():
        die(f"job folder not found: {a.job}")
    inp = job / "input"
    if not inp.is_dir():
        die(f"no input folder in {job}")
    want = float(a.seconds_per_clip)
    if not (0.2 <= want <= 600):
        die("--seconds-per-clip must be between 0.2 and 600")

    notes: list[str] = []
    jobj = read_job(job, notes)
    options = jobj.get("options") if isinstance(jobj.get("options"), dict) else {}
    aspect = a.aspect or (options.get("aspect") if options.get("aspect") in SIZES else DEFAULT_ASPECT)
    W, H = SIZES[aspect]

    files = [p for p in list_media(inp) if not hidden(p, inp)]
    if not any(p.suffix.lower() in VIDEO_EXT | IMAGE_EXT for p in files):
        die("No videos or photos in input/ - add at least one clip or photo.")
    index, index_error = load_index(job, inp, notes)
    find = index_finder(index, job)
    ordered = sorted(files, key=created_at)  # stable: equal times keep index (name) order

    cleanup: dict = {}
    if a.use_cleanup:
        try:
            doc = json.loads((job / "analysis" / "cleanup.json").read_text())
            cleanup = {c["src"]: c for c in doc.get("clips") or [] if (c.get("if_all_accepted") or {}).get("clips")}
        except (OSError, ValueError, KeyError, TypeError):
            notes.append("--use-cleanup: analysis/cleanup.json is missing or unreadable (run tools/cleanup_speech.py); "
                         "clips are used as usual.")
    clips, rows, skipped, audio_files = [], [], [], []
    for p in ordered:
        ext = p.suffix.lower()
        rel = p.relative_to(job).as_posix()
        if ext in AUDIO_EXT:
            audio_files.append(p)
            continue
        entry = find(p)
        info = entry or quiet_info(p)
        if info.get("error") or not info.get("width"):
            skipped.append(f"{p.name}: it could not be read")
            continue
        if ext in IMAGE_EXT:
            clips.append({"src": rel, "duration": STILL_SECONDS, "note": f"{p.name} - photo",
                          "transition_in": {"type": "cut"}})
            rows.append({"name": p.name, "used": "photo", "dur": STILL_SECONDS})
            continue
        dur = float(info.get("duration") or 0)
        if rel in cleanup:  # all clean-up proposals accepted for this source: its kept ranges, in order
            acc = cleanup[rel]["if_all_accepted"]
            for k, cl in enumerate(acc["clips"]):
                clips.append({"src": rel, "in": round(float(cl["in"]), 3), "out": round(float(cl["out"]), 3),
                              "note": f"{p.name} - kept part {k + 1} after clean-up", "transition_in": {"type": "cut"}})
                rows.append({"name": p.name, "used": f"{float(cl['in']):.2f}-{float(cl['out']):.2f} s (clean-up)",
                             "dur": float(cl["out"]) - float(cl["in"])})
            notes.append(f"{p.name}: clean-up applied ({acc.get('cut_s', 0):.1f} s of pauses, fillers and retakes removed; "
                         "check the cuts in the studio).")
            continue
        if dur < MIN_VIDEO_SECONDS:
            skipped.append(f"{p.name}: it is shorter than {MIN_VIDEO_SECONDS:g} s")
            continue
        t0, t1, how = pick_window(entry.get("segments") if entry else None, dur, want)
        if entry is None and index:
            notes.append(f"{p.name} is not in the footage index, so its first seconds are used.")
        if how == "whole clip":
            notes.append(f"{p.name} is {dur:.1f} s long, so all of it is used.")
        clips.append({"src": rel, "in": t0, "out": t1, "note": f"{p.name} - {how}",
                      "transition_in": {"type": "cut"}})
        rows.append({"name": p.name, "used": f"{t0:.2f}-{t1:.2f} s", "dur": t1 - t0})
    if not clips:
        die("No usable videos or photos in input/ (" + "; ".join(skipped) + ").")

    music = choose_music(job, options, audio_files, find, notes)
    audio = {"music": music, "music_start": 0, "music_gain_db": -4, "keep_clip_audio": True, "clip_audio_gain_db": 0,
             "duck_music_under_speech": False, "fade_out": 0.8, "target_lufs": -14}
    if not music:
        del audio["music"]
    plan = {
        "output": {"width": W, "height": H, "fps": FPS, "path": "output/final.mp4", "crf": 18, "preset": "veryfast"},
        "clips": clips,
        "audio": audio,
        "captions": {"enabled": False},
        "texts": [],
        "overlays": [],
        "sfx": [],
    }
    planned = round(sum(r["dur"] for r in rows), 3)
    plan_path = job / "plan" / "edit_plan.json"
    summary_path = job / "plan" / "plan_summary.md"
    backup = backup_plan(plan_path)
    write_json(plan_path, plan)
    write_summary(summary_path, rows, planned, aspect, W, H, want, music, skipped, notes, backup)

    result = {"plan": str(plan_path), "summary": str(summary_path), "clips": len(clips), "duration": planned,
              "planned_duration": planned, "assembled": None, "aspect": aspect, "size": f"{W}x{H}", "music": music,
              "order": "upload order (file creation time)", "skipped": skipped, "notes": notes}
    if backup:
        result["previous_plan"] = backup
    if index_error:
        result["index_error"] = index_error
    if not a.no_render:
        progress(f"Rendering the rough cut ({len(clips)} clips)")
        good, res, err = run_tool("render_edl.py", ["--job", str(job), "--stage", "assemble"])
        if not good:
            die(f"rough cut failed: {err}")
        asm = res.get("assemble") or {}
        result["assembled"] = asm.get("assembled")
        result["duration"] = asm.get("duration", planned)
    ok(ok=True, **result)


if __name__ == "__main__":
    main()
