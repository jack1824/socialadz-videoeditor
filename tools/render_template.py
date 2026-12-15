#!/usr/bin/env python3
"""Render a ready-made template from templates/<id>/ into a finished, editable job. Local only, no Claude.

Steps (each prints one compact progress line on stdout, then the result JSON comes last):
  1. props    merge the props over props.default.json, check them against props.schema.json
              (required, type, minLength/maxLength in characters, enum, pattern, hex colours) -> <job>/work/tpl/props.json
  2. copy     fresh copy of the template in <job>/work/tpl/, props + aspect injected as the template README says
              (props.js = window.__SF_PROPS = {...}; the frame size on #root in index.html)
  3. scene    npx -y hyperframes@<engine.version> render -> <job>/work/scenes/main.mp4 (HyperFrames progress is streamed)
  4. music    seeded music -> <job>/input/<name>.wav, sound effects -> <job>/work/sfx/
              (each effect is placed on a picture sync point the template defines, e.g. templates/magic-school/sync.js)
  5. plan     <job>/plan/edit_plan.json: the scene as one clip, music, sfx, no captions/texts/overlays/grade
  6. edit     tools/render_edl.py (assemble, captions if enabled, finish = --stage all) -> <job>/output/final.mp4

Platform: render_edl.py reads the job's platform profile (job.json options.platform / options.ad, tools/platforms.py)
for the bitrate cap; the result's safe_zone compares template.json "safe_zone" (what the layout keeps clear, as
fractions) with that profile and warns when the profile is stricter.

Aspect: --aspect, else job.json options.aspect (the app's format setting), else props.aspect, else the template's
default_aspect. The props written to the copy always carry the aspect that was rendered.

Brand-aware templates (template.json "brand": true, e.g. end-card, lower-third; T10): every empty text/colour prop
takes the brand kit's value (brand/brand.json through tools/brand.py; no brand file or SF_BRAND=none: the template's
own fallbacks). The renderer also adds, after the props are checked:
  fonts      the brand's heading/body font files, copied into <copy>/brand/fonts/ (url, family, weight)
  logo       the brand logo copied to <copy>/brand/ ("" = none: the template draws a monogram)
  safe_zone  the job's platform profile zone (template.json "safe_zone": "profile"): the layout fits inside it
  backdrop   "brand" (full frame) or "none" (transparent, --overlay)
template.json "duration_prop" (e.g. "seconds", inside "duration_range") sets the length: the root's data-duration
in the copy is rewritten. Same props + same brand files + same profile = the same frames.

--overlay OUT.webm: render the template with a transparent background (HyperFrames --format webm, VP9 + alpha) into
the job (e.g. <job>/work/graphics/lower_third.webm) and stop; the result has a plan.overlays entry to paste.
--clip OUT.mp4: render the scene (brand backdrop) into the job's work/ (e.g. an end card for the last clip of an edit)
and stop; the result has a plan.clips entry. Both leave plan/ and output/ alone. --prepare-only stops after the copy.

--keep-edits: when <job>/plan/edit_plan.json exists, keep everything in it (audio, sfx, texts, overlays, captions,
look, grade) and refresh only the clips and the output size. Clips that use the template scene are re-pointed at the
new scene and clamped to its length; other clips are kept while their file exists; if no scene clip is left, the
scene goes first.

Usage:
  python3 tools/render_template.py --template magic-school --job JOB --props JOB/work/tpl_props.json
  python3 tools/render_template.py --template magic-school --job JOB --props '{"title": "My channel"}' [--keep-edits]
  python3 tools/render_template.py ... --scene-only     (stop after work/scenes/main.mp4; for template checks)
  python3 tools/render_template.py --template lower-third --job JOB --props '{"name": "Ana Ruiz", "role": "Coach"}' \
      --overlay JOB/work/graphics/lower_third.webm
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, loudness_lufs, media_info, ok, write_json  # noqa: E402
import platforms  # noqa: E402
import brand as brandkit  # noqa: E402

TOOLS = Path(__file__).resolve().parent
REPO = TOOLS.parent
BIN = REPO / "bin"
SIZES = {"9:16": (1080, 1920), "16:9": (1920, 1080), "1:1": (1080, 1080)}
SCENE_REL = "work/scenes/main.mp4"
HEX = re.compile(r"^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})$")
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
SIZE_ATTR = re.compile(r'data-width="\d+" data-height="\d+"')
DUR_ATTR = 'data-duration="{}"'

# Files of the template folder a render does not need (gallery assets, docs, HyperFrames state of the source).
COPY_IGNORE = shutil.ignore_patterns("README.md", "preview.mp4", "poster.jpg", "strip.jpg", ".hyperframes",
                                     "renders", ".DS_Store", "*.log")

# Music and sound effects per template. Times are for the template's own duration and scale with the scene.
# Each sound effect is pinned to a picture sync point that the template itself defines ("sync_file", read with
# read_sync), so the sound follows the picture: start = sync[at] + offset ("at" may also be a list of points:
# their midpoint). The music's sparkle accents ("accents_at") come from the same points. Gains are balanced against
# music_gain_db 0 (the cue is about -14 LUFS / -1.5 dBTP).
# magic-school: original seeded cue (tools/make_magic_music.py) + make_sfx kit. Sync points live in
# templates/magic-school/sync.js. Peaks inside the files: whoosh 0.32 s (-6 dB from 0.17 to 0.44 s), riser at its
# end (2.0 s), ding 4-7 ms, impact 9-18 ms.
SOUNDTRACKS = {
    "magic-school": {
        "music": {"tool": "make_magic_music.py", "out": "input/magic_music.wav", "seed": 7, "ref_duration": 15.0,
                  "accents_at": ["title_reveal"]},  # a sparkle flourish in the cue as the title lights up
        "sync_file": "sync.js",
        "sfx_kit": ["whoosh", "riser", "ding", "impact"],
        "sfx": [
            # the trail eases in and out, so it sweeps fastest halfway between trail_start and trail_end (4.33 s);
            # the whoosh peaks 0.32 s into its file, right on that sweep
            {"src": "work/sfx/whoosh.wav", "at": ["trail_start", "trail_end"], "offset": -0.32, "gain_db": -11,
             "note": "Light trail sweeps across"},
            {"src": "work/sfx/riser.wav", "at": "burst", "offset": -2.0, "gain_db": -13,
             "note": "Builds into the sparkle burst"},
            {"src": "work/sfx/ding.wav", "at": "title_reveal", "offset": 0.0, "gain_db": -12, "note": "Title letters light up"},
            # the impact's attack peaks 9-18 ms in, on the first frame that shows the landed seal (11.967 s); -8 dB
            # because the music's A7 bass is about 4 dB louder at 11.95 s than at 11.0 s (the stamp lifts 60-160 Hz by 4.9 dB)
            {"src": "work/sfx/impact.wav", "at": "seal_stamp", "offset": 0.0, "gain_db": -8, "note": "Wax seal stamp"},
        ],
        "audio": {"music_start": 0, "music_gain_db": 0, "keep_clip_audio": False, "clip_audio_gain_db": 0,
                  "duck_music_under_speech": False, "fade_out": 0.4, "target_lufs": -14},
    },
    # Brand templates: two quiet make_sfx accents on fixed picture moments, no music (the edit they close usually
    # has its own). Times are for the default 4 s card; they do not stretch with "seconds".
    "end-card": {
        "ref_duration": 4.0, "scale": False,
        "sfx_kit": ["whoosh_short", "pop"],
        "sfx": [{"src": "work/sfx/whoosh_short.wav", "start": 0.3, "gain_db": -14, "note": "Name rises in"},
                {"src": "work/sfx/pop.wav", "start": 1.02, "gain_db": -12, "note": "Call-to-action button pops in"}],
        "audio": {"music_start": 0, "keep_clip_audio": False, "duck_music_under_speech": False, "fade_out": 0.3,
                  "target_lufs": -14},
    },
    "lower-third": {
        "ref_duration": 4.0, "scale": False,
        "sfx_kit": ["whoosh_short", "click"],
        "sfx": [{"src": "work/sfx/whoosh_short.wav", "start": 0.05, "gain_db": -16, "note": "Bar slides in"},
                {"src": "work/sfx/click.wav", "start": 0.42, "gain_db": -18, "note": "Name lands"}],
        "audio": {"music_start": 0, "keep_clip_audio": False, "duck_music_under_speech": False, "fade_out": 0.3,
                  "target_lufs": -14},
    },
}
SYNC_JS = re.compile(r"^\s*window\.__SF_SYNC\s*=\s*(\{.*\})\s*;?\s*$", re.M)

_child: subprocess.Popen | None = None  # the running HyperFrames process, stopped if we are asked to stop


# ---------------------------------------------------------------- output helpers
def progress(step: str, pct: float, text: str):
    print(json.dumps({"event": "progress", "step": step, "pct": int(max(0, min(100, round(pct)))), "text": text},
                     ensure_ascii=False, separators=(",", ":")), flush=True)


def _kill_child():
    if _child and _child.poll() is None:
        try:
            if hasattr(os, "killpg"):
                os.killpg(_child.pid, signal.SIGTERM)
            else:
                _child.terminate()
        except OSError:
            pass


def _stop(signum, _frame):
    _kill_child()
    die("stopped before the template render finished", 128 + int(signum))


def read_json(path: Path, what: str):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        die(f"{what} not found: {path}")
    except (OSError, json.JSONDecodeError) as e:
        die(f"{what} is not valid JSON ({path}): {e}")


def tool_env() -> dict:
    env = dict(os.environ)
    parts = [p for p in env.get("PATH", "").split(os.pathsep) if p and Path(p) != BIN]
    env["PATH"] = os.pathsep.join([str(BIN), *parts])
    env.update({"HYPERFRAMES_NO_TELEMETRY": "1", "DO_NOT_TRACK": "1", "HYPERFRAMES_NO_UPDATE_CHECK": "1",
                "NO_COLOR": "1", "FORCE_COLOR": "0", "PYTHONIOENCODING": "utf-8"})
    return env


def run_json_tool(args: list[str], what: str, env: dict, timeout: int = 1800) -> dict:
    """Run a python tool that prints common.ok()/die() JSON on stdout; die with its error on failure.
    The tool runs in its own process group (like HyperFrames), so a stop or a timeout also ends its children,
    e.g. render_edl's ffmpeg, instead of leaving them to finish the job after we reported it stopped."""
    global _child
    _child = subprocess.Popen([sys.executable, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace", env=env,
                              cwd=str(REPO), start_new_session=hasattr(os, "killpg"))
    try:
        stdout, stderr = _child.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_child()
        die(f"{what} took longer than {timeout} s and was stopped")
    p = subprocess.CompletedProcess(_child.args, _child.returncode, stdout, stderr)
    _child = None
    out = p.stdout or ""
    res = None
    i = out.find("{")
    if i >= 0:
        try:
            res = json.loads(out[i:])
        except json.JSONDecodeError:
            res = None
    if p.returncode != 0 or not isinstance(res, dict) or res.get("ok") is False:
        err = res.get("error") if isinstance(res, dict) else None
        die(f"{what} failed: " + (err or ((p.stderr or "") + out)[-1500:].strip() or f"exit code {p.returncode}"))
    return res


# ---------------------------------------------------------------- 1. props
def load_props_arg(arg: str) -> dict:
    s = arg.strip()
    if s.startswith(("{", "[")):
        try:
            v = json.loads(s)
        except json.JSONDecodeError as e:
            die(f"--props is not valid JSON: {e}")
    else:
        v = read_json(Path(s).expanduser(), "props file")
    if not isinstance(v, dict):
        die("--props must be a JSON object")
    return v


def colour_keys(tpl: dict, schema_props: dict) -> set[str]:
    keys = {f.get("key") for f in tpl.get("fields") or [] if f.get("type") == "color"}
    for k, spec in schema_props.items():
        pat = str(spec.get("pattern") or "")
        if spec.get("format") == "color" or ("#" in pat and "A-F" in pat):
            keys.add(k)
    return keys


def validate_props(tpl: dict, schema: dict, defaults: dict, raw: dict) -> tuple[dict, list[str]]:
    """The small JSON Schema subset templates use. Returns (props, ignored keys); dies listing every error."""
    sprops = schema.get("properties") or {}
    required = set(schema.get("required") or [])
    colours = colour_keys(tpl, sprops)
    props: dict = {}
    for k, spec in sprops.items():
        if k in defaults:
            props[k] = defaults[k]
        elif "default" in spec:
            props[k] = spec["default"]
    ignored = []
    for k, v in raw.items():
        if k not in sprops and schema.get("additionalProperties", True) is False:
            ignored.append(k)
            continue
        if v is not None:
            props[k] = v
    errors = []
    for k, spec in sprops.items():
        label = spec.get("title") or k
        if k not in props:
            if k in required:
                errors.append(f"{label} is required.")
            continue
        v = props[k]
        t = spec.get("type")
        if t == "string":
            if isinstance(v, bool) or not isinstance(v, (str, int, float)):
                errors.append(f"{label} must be text.")
                continue
            v = (v if isinstance(v, str) else str(v)).replace("\r\n", "\n").replace("\r", "\n").strip()
            if k in colours:
                if not v:
                    v = str(spec.get("default") or defaults.get(k) or "")
                if not v and spec.get("pattern") and re.search(spec["pattern"], ""):
                    props[k] = ""  # optional colour left empty: the template uses its own fallback
                    continue
                if not HEX.match(v):
                    errors.append(f"{label} must be a colour like #E8B85A.")
                    continue
                v = v.upper()
                if len(v) == 4:
                    v = "#" + "".join(c * 2 for c in v[1:])
            n = len(v)  # code points, like the app's character count
            if "enum" in spec and v not in spec["enum"]:
                errors.append(f"{label} must be one of {', '.join(map(str, spec['enum']))}.")
                continue
            if "minLength" in spec and n < int(spec["minLength"]):
                errors.append(f"{label} is required." if int(spec["minLength"]) == 1
                              else f"{label} is too short: {n} characters, the minimum is {spec['minLength']}.")
                continue
            if "maxLength" in spec and n > int(spec["maxLength"]):
                errors.append(f"{label} is too long: {n} characters, the limit is {spec['maxLength']}.")
                continue
            if spec.get("pattern") and k not in colours and not re.search(spec["pattern"], v):
                errors.append(f"{label} does not have the expected format.")
                continue
            if k in required and not v:
                errors.append(f"{label} is required.")
                continue
        elif t in ("number", "integer"):
            if isinstance(v, bool) or not isinstance(v, (int, float)) or (t == "integer" and int(v) != v):
                errors.append(f"{label} must be a {'whole ' if t == 'integer' else ''}number.")
                continue
        elif t == "boolean" and not isinstance(v, bool):
            errors.append(f"{label} must be true or false.")
            continue
        props[k] = v
    if errors:
        die("props are not valid: " + " ".join(errors))
    return props, ignored


def pick_aspect(tpl: dict, job: Path, cli: str | None, props: dict) -> tuple[str, str]:
    aspects = [a for a in (tpl.get("aspects") or ["9:16"]) if a in SIZES]
    if not aspects:
        die("template.json lists no supported aspect (9:16, 16:9, 1:1)")
    if cli:
        if cli not in aspects:
            die(f"This template comes in {', '.join(aspects)} - pick one of those.")
        return cli, "--aspect"
    jp = job / "job.json"
    if jp.exists():
        try:
            ja = ((json.loads(jp.read_text(encoding="utf-8")) or {}).get("options") or {}).get("aspect")
        except (OSError, json.JSONDecodeError, AttributeError):
            ja = None
        if ja in aspects:
            return ja, "job.json options.aspect"
    if props.get("aspect") in aspects:
        return props["aspect"], "props"
    if props.get("aspect"):
        die(f"This template comes in {', '.join(aspects)} - pick one of those.")
    d = tpl.get("default_aspect")
    return (d if d in aspects else aspects[0]), "template default"


# ---------------------------------------------------------------- 2. copy + inject
def safe_rmtree(path: Path, inside: Path):
    rp, ri = path.resolve(), inside.resolve()
    if rp == ri or ri not in rp.parents:
        die(f"refusing to delete {path}: not inside {inside}")
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def prepare_copy(src: Path, dst: Path, job: Path, props: dict, aspect: str, duration: tuple[float, float] | None = None,
                 assets: list[tuple[Path, str]] | None = None):
    # HyperFrames keeps only small state in a project (.hyperframes/: history id, lock); there is no render cache
    # worth keeping, and a stale lock could block the next render, so every run starts from a clean copy.
    # The caches that matter (npx package, headless browser) live outside the job and are reused automatically.
    safe_rmtree(dst, job)
    shutil.copytree(src, dst, ignore=COPY_IGNORE)
    write_json(dst / "props.json", props)
    (dst / "props.js").write_text("window.__SF_PROPS = " + json.dumps(props, ensure_ascii=True) + ";\n", encoding="utf-8")
    idx = dst / "index.html"
    if not idx.exists():
        die(f"template has no index.html: {src}")
    html = idx.read_text(encoding="utf-8")
    if len(SIZE_ATTR.findall(html)) != 1:
        die('template index.html must contain data-width="..." data-height="..." exactly once')
    w, h = SIZES[aspect]
    html = SIZE_ATTR.sub(f'data-width="{w}" data-height="{h}"', html)
    if duration and duration[0] != duration[1]:  # template.json duration_prop: every full-length data-duration
        old = DUR_ATTR.format(f"{duration[0]:g}")
        if old not in html:
            die(f'template index.html has no {old} to change the length with')
        html = html.replace(old, DUR_ATTR.format(f"{duration[1]:g}"))
    idx.write_text(html, encoding="utf-8")
    for srcf, rel in assets or []:  # brand fonts and logo, copied into the render copy
        d = dst / rel
        d.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(srcf, d)


# ---------------------------------------------------------------- 3. scene (HyperFrames)
HF_TEXT = {"compile": "Compiling the template", "extract_video": "Preparing media", "process_audio": "Preparing media",
           "start_browsers": "Starting the renderer", "encode": "Encoding the scene video",
           "assemble": "Finishing the scene video"}


def render_scene(copy: Path, out: Path, version: str, fps: int, env: dict, log: Path, lo: float, hi: float,
                 timeout: int = 1200, fmt: str = "mp4"):
    """npx -y hyperframes@<version> render <copy> (README recipe, without --quiet so progress can be streamed)."""
    global _child
    npx = shutil.which("npx", path=env["PATH"])
    if not npx:
        die("npx (Node.js) not found on PATH - HyperFrames needs Node.js 22. Run scripts/doctor to check your setup.")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        die(f"template engine version must be pinned (x.y.z), got {version!r}")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + f".rendering.{fmt}")  # the previous scene stays usable if this render fails
    if tmp.exists():
        tmp.unlink()
    cmd = [npx, "-y", f"hyperframes@{version}", "render", str(copy), "--output", str(tmp),
           "--quality", "high", "--fps", str(fps), "--strict"] + (["--format", fmt] if fmt != "mp4" else [])
    tail: list[str] = []
    last = (None, -1)
    timed_out = threading.Event()
    with open(log, "w", encoding="utf-8") as lf:
        lf.write("$ " + " ".join(cmd) + "\n")
        _child = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                  text=True, encoding="utf-8", errors="replace", bufsize=1, cwd=str(copy), env=env,
                                  start_new_session=hasattr(os, "killpg"))

        def on_timeout():
            timed_out.set()
            _kill_child()

        timer = threading.Timer(timeout, on_timeout)
        timer.start()
        try:
            for line in _child.stdout:
                line = ANSI.sub("", line.rstrip("\r\n"))
                lf.write(line + "\n")
                tail = (tail + [line])[-60:]
                if not line.startswith("@hf-progress "):
                    continue
                try:
                    st = json.loads(line[len("@hf-progress "):])
                except json.JSONDecodeError:
                    continue
                code = str(st.get("code") or "")
                pct = lo + (hi - lo) * max(0.0, min(100.0, float(st.get("pct") or 0))) / 100.0
                if code == "capture" and st.get("total"):
                    text = f"Drawing frame {int(st.get('done') or 0)} of {int(st['total'])}"
                else:
                    text = HF_TEXT.get(code, "Rendering the scene")
                if (code, int(pct)) != last:
                    last = (code, int(pct))
                    progress("scene", pct, text)
            rc = _child.wait()
        finally:
            timer.cancel()
    _child = None
    if timed_out.is_set():
        die(f"the HyperFrames render took longer than {timeout} s and was stopped (log: {log})")
    if rc != 0 or not tmp.exists() or tmp.stat().st_size == 0:
        useful = [t for t in tail if t.strip() and not t.startswith(("@hf-progress", "[initSession", "[BrowserManager"))]
        die(f"HyperFrames render failed (exit {rc}); log: {log}\n" + "\n".join(useful[-25:])[-2000:])
    os.replace(tmp, out)


def check_scene(path: Path, size: tuple[int, int], fps: int, duration: float) -> dict:
    info = media_info(path)
    if info.get("error") or not info.get("duration"):
        die(f"the rendered scene could not be read: {path}")
    if (info.get("width"), info.get("height")) != size:
        die(f"the scene is {info.get('width')}x{info.get('height')}, expected {size[0]}x{size[1]}")
    if abs(float(info["duration"]) - duration) > 0.15:
        die(f"the scene lasts {info['duration']} s, expected {duration} s")
    if abs(float(info.get("fps") or 0) - fps) > 0.5:
        die(f"the scene is {info.get('fps')} fps, expected {fps}")
    return info


# ---------------------------------------------------------------- 4. music + sfx
def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def make_music(job: Path, spec: dict, duration: float, env: dict) -> dict:
    """Seeded, so the same arguments give the same bytes: reuse the file when its stamp still matches."""
    tool = TOOLS / spec["tool"]
    if not tool.exists():
        die(f"music tool missing: {tool}")
    out = job / spec["out"]
    stamp_p = job / "work" / "tpl_music.json"
    k = duration / float(spec.get("ref_duration") or duration)
    accents = [round(float(x) * k, 3) for x in spec.get("accents") or [] if 0 < float(x) * k < duration]
    want = {"tool": spec["tool"], "tool_sha256": sha256(tool), "seed": spec["seed"], "duration": round(duration, 3),
            "sr": 48000, "accents": accents}
    if out.exists() and stamp_p.exists():
        try:
            stamp = json.loads(stamp_p.read_text(encoding="utf-8"))
            if all(stamp.get(k) == v for k, v in want.items()) and stamp.get("sha256") == sha256(out):
                return {"out": str(out), "reused": True, "lufs": stamp.get("lufs")}
        except (OSError, json.JSONDecodeError):
            pass
    args = [str(tool), "--out", str(out), "--seed", str(spec["seed"]), "--duration", f"{duration:.3f}", "--sr", "48000"]
    if accents:
        args += ["--accent-times", ",".join(f"{x:.3f}" for x in accents)]
    res = run_json_tool(args, "music generation", env, timeout=600)
    write_json(stamp_p, {**want, "sha256": res.get("sha256") or sha256(out), "lufs": res.get("integrated_lufs")})
    return {"out": str(out), "reused": False, "lufs": res.get("integrated_lufs"), "true_peak_dbtp": res.get("true_peak_dbtp")}


def read_sync(tdir: Path, sound: dict) -> dict:
    """The template's picture sync points (seconds on its own timeline) from its sync file, one line of the form
    window.__SF_SYNC = {...plain JSON...};  The composition reads the same file, so sound and picture share them."""
    name = sound.get("sync_file")
    if not name:
        return {}
    p = tdir / name
    try:
        text = p.read_text(encoding="utf-8")
    except OSError as e:
        die(f"template sync file missing or unreadable: {p} ({e})")
    m = SYNC_JS.search(text)
    try:
        sync = json.loads(m.group(1)) if m else None
    except json.JSONDecodeError:
        sync = None
    if not isinstance(sync, dict):
        die(f"{p} must contain one line: window.__SF_SYNC = {{...plain JSON...}};")
    return sync


def sync_time(sync: dict, at, sound: dict) -> float:
    """A sync point's time; a list of points means their midpoint."""
    names = at if isinstance(at, list) else [at]
    vals = []
    for name in names:
        v = sync.get(name)
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            die(f"sync point {name!r} is missing from the template's {sound.get('sync_file')}")
        vals.append(float(v))
    if not vals:
        die("a sound cue names no sync point")
    return sum(vals) / len(vals)


def resolve_sfx(sound: dict, sync: dict) -> list[dict]:
    """Each cue's start on the template timeline: sync[at] + offset (or a fixed start)."""
    cues = []
    for s in sound.get("sfx") or []:
        cue = {k: v for k, v in s.items() if k not in ("at", "offset")}
        if "at" in s:
            cue["start"] = sync_time(sync, s["at"], sound) + float(s.get("offset") or 0)
        cue["start"] = round(max(0.0, float(cue["start"])), 3)
        cues.append(cue)
    return cues


def resolve_music(sound: dict, sync: dict) -> dict | None:
    """The music spec with its accent times (template timeline) resolved from the sync points."""
    if not sound.get("music"):
        return None
    music = {k: v for k, v in sound["music"].items() if k != "accents_at"}
    music["accents"] = [round(sync_time(sync, at, sound), 3) for at in sound["music"].get("accents_at") or []]
    return music


def make_sfx(job: Path, names: list[str], env: dict) -> list[str]:
    res = run_json_tool([str(TOOLS / "make_sfx.py"), "--out", str(job / "work" / "sfx"), "--only", ",".join(names)],
                        "sound effects", env, timeout=300)
    files = res.get("files") or []
    if len(files) != len(names):
        die(f"sound effects: expected {len(names)} files, got {len(files)}")
    return files


# ---------------------------------------------------------------- 5. plan
def scene_clip(duration: float, tpl: dict) -> dict:
    return {"src": SCENE_REL, "in": 0, "out": round(duration, 3),
            "note": f"Template scene ({tpl.get('name') or tpl.get('id')}): its text is baked in, re-render the template to change it"}


def is_scene(c: dict) -> bool:
    s = str(c.get("src") or "").replace("\\", "/")
    while s.startswith("./"):
        s = s[2:]
    return s == SCENE_REL


def refresh_clips(job: Path, old, duration: float, tpl: dict) -> tuple[list, int]:
    clips, dropped, has_scene = [], 0, False
    for c in old if isinstance(old, list) else []:
        if not isinstance(c, dict):
            dropped += 1
            continue
        if is_scene(c):
            c = dict(c)
            a = min(max(float(c.get("in") or 0), 0.0), max(duration - 0.1, 0.0))
            b = float(c.get("out") if c.get("out") is not None else duration)
            if b > duration or b <= a + 0.05:
                b = duration
            c.update({"src": SCENE_REL, "in": round(a, 3), "out": round(b, 3)})
            c.pop("duration", None)
            clips.append(c)
            has_scene = True
        else:
            src = Path(str(c.get("src") or ""))
            if c.get("src") and (src if src.is_absolute() else job / src).exists():
                clips.append(c)
            else:
                dropped += 1  # render_edl would stop on a missing source
    if not has_scene:
        clips.insert(0, scene_clip(duration, tpl))
    return clips, dropped


def build_plan(job: Path, tpl: dict, aspect: str, fps: int, duration: float, sound: dict | None,
               keep: bool) -> tuple[dict, bool, int]:
    w, h = SIZES[aspect]
    plan_p = job / "plan" / "edit_plan.json"
    if keep and plan_p.exists():
        old = read_json(plan_p, "plan/edit_plan.json")
        if not isinstance(old, dict):
            die("plan/edit_plan.json must be a JSON object")
        plan = dict(old)
        plan["output"] = {**(old.get("output") if isinstance(old.get("output"), dict) else {}), "width": w, "height": h}
        plan["output"].setdefault("fps", fps)
        plan["output"].setdefault("path", "output/final.mp4")
        plan["clips"], dropped = refresh_clips(job, old.get("clips"), duration, tpl)
        return plan, True, dropped
    audio = {"music_start": 0, "keep_clip_audio": False, "duck_music_under_speech": False, "fade_out": 0.4,
             "target_lufs": -14}
    sfx = []
    if sound:
        ref = sound.get("ref_duration") or (sound.get("music") or {}).get("ref_duration") or duration
        k = duration / float(ref) if sound.get("scale", True) else 1.0
        audio = {**({"music": sound["music"]["out"]} if sound.get("music") else {}), **sound["audio"]}
        sfx = [{**s, "start": round(float(s["start"]) * k, 3)} for s in sound["sfx"] if float(s["start"]) * k < duration]
    plan = {
        "output": {"width": w, "height": h, "fps": fps, "path": "output/final.mp4", "crf": 18, "preset": "veryfast"},
        "clips": [scene_clip(duration, tpl)],
        "look": {"contrast": 1.0, "saturation": 1.0, "brightness": 0.0, "gamma": 1.0, "vignette": False, "grain": 0, "sharpen": 0},
        "audio": audio,
        "captions": {"enabled": False},
        "texts": [],
        "overlays": [],
        "sfx": sfx,
    }
    return plan, False, 0


# ---------------------------------------------------------------- brand-aware templates (T10)
def load_brand(job: Path) -> tuple[dict | None, str | None]:
    """The brand kit with the job's platform overrides merged; (None, None) without a brand file."""
    try:
        prof = platforms.resolve(job, None)
        b = brandkit.load(platform=prof["id"])
    except brandkit.BrandError as e:
        die(f"brand kit: {e}")
    return b, (b or {}).get("_file")


def brand_fill(tpl_id: str, raw: dict, defaults: dict, b: dict | None) -> tuple[dict, list[str]]:
    """Props with every empty text/colour/number taken from the brand kit (explicit job values win)."""
    bp = brandkit.template_props(b, tpl_id)
    out = dict(raw)
    filled = []
    for k, v in bp.items():
        if k.startswith("_"):
            continue
        cur = out.get(k, defaults.get(k))
        # the server stores every prop merged over props.default.json, so a length equal to the template default
        # counts as "not chosen" and the brand's length applies
        if cur is None or cur == "" or (k == "seconds" and raw.get(k) in (None, defaults.get(k))):
            out[k] = v
            filled.append(k)
    return out, filled


def brand_assets(b: dict | None, tpl_id: str) -> tuple[dict, str, list[tuple[Path, str]]]:
    """fonts prop, logo prop and the files to copy into the render copy. Without a brand, the placeholder kit's
    fonts in brand/fonts/ are used when they exist, so the template still renders with real font files."""
    bp = brandkit.template_props(b, tpl_id) if b else {}
    fonts = bp.get("_fonts") or brandkit.placeholder_fonts()
    assets, out = [], {}
    for role in ("heading", "body"):
        f = fonts.get(role)
        if not f or not Path(f["file"]).is_file():
            continue
        rel = f"brand/fonts/{role}{Path(f['file']).suffix.lower()}"
        assets.append((Path(f["file"]), rel))
        out[role] = {"url": rel, "family": f["family"], "weight": int(f.get("weight") or 400)}
    logo = ""
    if bp.get("_logo") and Path(bp["_logo"]).is_file():
        logo = f"brand/logo{Path(bp['_logo']).suffix.lower()}"
        assets.append((Path(bp["_logo"]), logo))
    return out, logo, assets


def template_duration(tpl: dict, props: dict) -> float:
    base = float(tpl.get("duration") or 15)
    key = tpl.get("duration_prop")
    if not key or props.get(key) in (None, ""):
        return base
    lo, hi = (tpl.get("duration_range") or [base, base])[:2]
    try:
        v = round(float(props[key]), 2)
    except (TypeError, ValueError):
        die(f"{key} must be a number of seconds")
    if not float(lo) <= v <= float(hi):
        die(f"{key} must be between {lo:g} and {hi:g} seconds")
    return v


# ---------------------------------------------------------------- platform safe zone
def zone_check(tpl: dict, job: Path, plan: dict, aspect: str) -> dict:
    """Compare the safe zone the template says its layout keeps (template.json "safe_zone", fractions) with the job's
    platform profile (tools/platforms.py). Template text is baked into the scene, so this is a declared check; look at
    stills with --guides to confirm."""
    prof = platforms.resolve(job, plan)
    pz = prof["safe_zone"]
    res = {"platform": prof["id"], "resolved_from": prof.get("resolved_from"),
           "profile_zone": {k: pz[k] for k in ("top", "bottom", "left", "right", "basis")},
           "template_zone": tpl.get("safe_zone")}
    tz = tpl.get("safe_zone")
    if tz == "profile":  # the layout is computed inside the zone the renderer passes (props.safe_zone)
        res["template_zone"] = {"follows": "profile", **{k: pz[k] for k in ("top", "bottom", "left", "right")}}
    elif not isinstance(tz, dict):
        res["warning"] = ("template.json declares no safe_zone: check the template's text against the profile on stills "
                          "(render_edl.py --stage stills --guides)")
    else:
        looser = [k for k in ("top", "bottom", "left", "right") if float(tz.get(k, 0)) + 1e-9 < float(pz[k])]
        if looser:
            res["warning"] = ("the template's text may sit outside " + prof["id"] + "'s safe zone: it keeps " +
                              ", ".join(f"{k} {float(tz.get(k, 0)):.0%} (profile {float(pz[k]):.0%})" for k in looser) +
                              "; check stills with --guides")
    if prof.get("aspect") and prof["aspect"] != aspect:
        res["note"] = f"the profile's zone is written for {prof['aspect']}; this render is {aspect}"
    return res


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description="Render a template from templates/<id>/ into a job (local, no Claude).")
    ap.add_argument("--template", required=True, help="template id (folder name under templates/)")
    ap.add_argument("--job", required=True, help="job folder (must exist)")
    ap.add_argument("--props", required=True, help="props: a JSON file path or an inline JSON object")
    ap.add_argument("--keep-edits", action="store_true", help="keep an existing plan's edits; refresh only clips + output size")
    ap.add_argument("--aspect", default=None, help="override the aspect (9:16, 16:9, 1:1)")
    ap.add_argument("--scene-only", action="store_true", help="stop after work/scenes/main.mp4 (template checks)")
    ap.add_argument("--prepare-only", action="store_true", help="stop after the render copy in work/tpl (layout checks)")
    ap.add_argument("--overlay", metavar="OUT.webm", help="brand templates: transparent VP9 WebM into the job, then stop")
    ap.add_argument("--clip", metavar="OUT.mp4", help="brand templates: the scene as an MP4 inside the job (e.g. an end "
                                                       "card for the last clip of an edit), then stop; plan untouched")
    a = ap.parse_args()
    t0 = time.time()
    timings: dict = {}

    def lap(name: str, since: float) -> float:
        now = time.time()
        timings[name] = round(now - since, 2)
        return now

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    env = tool_env()
    os.environ["PATH"] = env["PATH"]  # common.media_info / ffprobe use the bundled FFmpeg too

    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", a.template):
        die("template id must be lowercase letters, digits and dashes")
    tdir = Path(os.environ.get("SF_TEMPLATES_DIR") or REPO / "templates") / a.template
    if not (tdir / "template.json").exists():
        die(f"template not found: {tdir}")
    job = Path(a.job).expanduser().resolve()
    if not job.is_dir():
        die(f"job folder not found: {job}")
    for d in ("input", "work", "plan", "output"):
        (job / d).mkdir(exist_ok=True)

    # 1. props
    progress("props", 2, "Checking the text and colours")
    tpl = read_json(tdir / "template.json", "template.json")
    schema = read_json(tdir / "props.schema.json", "props.schema.json")
    defaults = read_json(tdir / "props.default.json", "props.default.json") if (tdir / "props.default.json").exists() else {}
    raw = load_props_arg(a.props)
    defaults = defaults if isinstance(defaults, dict) else {}
    brand_info = None
    bk = None
    if tpl.get("brand"):  # empty text/colours come from the brand kit
        bk, bfile = load_brand(job)
        raw, filled = brand_fill(a.template, raw, defaults, bk)
        brand_info = {"file": os.path.relpath(bfile, REPO) if bfile else None, "filled": filled,
                      "warnings": (bk or {}).get("_warnings", [])}
    props, ignored = validate_props(tpl, schema, defaults, raw)
    aspect, aspect_from = pick_aspect(tpl, job, a.aspect, props)
    if "aspect" in (schema.get("properties") or {}):
        props["aspect"] = aspect
    fps = int(tpl.get("fps") or 30)
    duration = template_duration(tpl, props)
    if (a.overlay or a.clip) and not tpl.get("brand"):
        die("--overlay / --clip are for brand templates (template.json \"brand\": true); use a template job otherwise")
    if a.overlay and a.clip:
        die("use --overlay or --clip, not both")
    copy_props = dict(props)
    assets: list = []
    if tpl.get("brand"):
        fonts, logo, assets = brand_assets(bk, a.template)
        copy_props.update(fonts=fonts, logo=logo, backdrop="none" if a.overlay else "brand")
        if brand_info is not None:
            brand_info.update(fonts={r: f["family"] for r, f in fonts.items()}, logo=logo or None)
    if tpl.get("safe_zone") == "profile":
        prof = platforms.resolve(job, None)
        copy_props["safe_zone"] = {k: float(prof["safe_zone"][k]) for k in ("top", "bottom", "left", "right")}
        copy_props["platform"] = prof["id"]
    engine = tpl.get("engine") or {}
    if engine.get("name", "hyperframes") != "hyperframes":
        die(f"unsupported template engine: {engine.get('name')}")
    sound = None if (a.overlay or a.clip) else SOUNDTRACKS.get(a.template)
    sync: dict = {}
    if sound:  # checked before the scene render, so a broken sync file fails fast
        sync = read_sync(tdir, sound)
        sound = {**sound, "sfx": resolve_sfx(sound, sync), "music": resolve_music(sound, sync)}
    copy = job / "work" / "tpl"
    t = lap("props", t0)

    # 2. copy + inject
    progress("copy", 5, "Preparing a fresh copy of the template")
    prepare_copy(tdir, copy, job, copy_props, aspect, (float(tpl.get("duration") or 15), duration), assets)
    t = lap("copy", t)
    if a.prepare_only:
        ok(copy=str(copy), aspect=aspect, duration=duration, props=copy_props, ignored_props=ignored, brand=brand_info,
           prepare_only=True, timings=timings)
        return

    if a.overlay or a.clip:  # a graphic for an edit (plan.overlays / plan.clips); the job's plan and output untouched
        w, h = SIZES[aspect]
        ext = ".webm" if a.overlay else ".mp4"
        out = Path(a.overlay or a.clip).expanduser()
        out = (out if out.is_absolute() else Path.cwd() / out).resolve()
        if job not in out.parents or out.suffix.lower() != ext or out.parent.name in ("output", "plan"):
            die(f"{'--overlay' if a.overlay else '--clip'} must be a {ext} path inside the job's work/ folder "
                f"(e.g. <job>/work/graphics/{a.template.replace('-', '_')}{ext})")
        what = "transparent overlay" if a.overlay else "clip"
        progress("scene", 8, f"Rendering the {aspect} {what} ({w}x{h})")
        render_scene(copy, out, str(engine.get("version") or ""), fps, env, job / "work" / "tpl_render.log", 8, 95,
                     fmt="webm" if a.overlay else "mp4")
        oi = media_info(out)
        if (oi.get("width"), oi.get("height")) != (w, h) or abs(float(oi.get("duration") or 0) - duration) > 0.15:
            die(f"the overlay is {oi.get('width')}x{oi.get('height')} / {oi.get('duration')} s, expected {w}x{h} / {duration} s")
        rel = os.path.relpath(out, job)
        timings["total"] = round(time.time() - t0, 2)
        progress("done", 100, f"{what.capitalize()} ready")
        name = tpl.get("name") or a.template
        entry = ({"plan_overlay": {"src": rel, "start": 0.0, "end": round(duration, 3), "x": 0.5, "y": 0.5, "width": 1.0,
                                   "note": f"{name}: full-frame transparent overlay, already inside the "
                                           f"{copy_props.get('platform', 'profile')} safe zone; set start/end on the timeline"}}
                 if a.overlay else
                 {"plan_clip": {"src": rel, "in": 0, "out": round(duration, 3),
                                "note": f"{name} (brand kit); its text is baked in: re-render it to change it"}})
        ok(output=str(out), width=w, height=h, duration=float(oi.get("duration") or duration), fps=oi.get("fps"),
           aspect=aspect, props=copy_props, ignored_props=ignored, brand=brand_info,
           safe_zone=copy_props.get("safe_zone"), timings=timings, **entry)
        return

    # 3. scene
    w, h = SIZES[aspect]
    progress("scene", 8, f"Rendering the {aspect} scene ({w}x{h})")
    scene = job / SCENE_REL
    render_scene(copy, scene, str(engine.get("version") or ""), fps, env, job / "work" / "tpl_render.log", 8, 70)
    info = check_scene(scene, (w, h), fps, duration)
    scene_dur = float(info["duration"])
    t = lap("scene", t)
    if a.scene_only:
        progress("done", 100, "Scene ready")
        ok(output=str(scene), scene=str(scene), duration=scene_dur, width=w, height=h, fps=info.get("fps"),
           aspect=aspect, aspect_from=aspect_from, props=copy_props if tpl.get("brand") else props,
           ignored_props=ignored, brand=brand_info, scene_only=True, timings=timings)
        return

    # 4. music + sfx
    music = None
    sfx_files: list[str] = []
    if sound:
        if sound.get("music"):
            progress("music", 72, "Composing the music")
            music = make_music(job, sound["music"], scene_dur, env)
            t = lap("music", t)
        progress("sfx", 76, "Making the sound effects")
        sfx_files = make_sfx(job, sound["sfx_kit"], env)
        t = lap("sfx", t)

    # 5. plan
    progress("plan", 78, "Writing the edit plan")
    plan, kept, dropped = build_plan(job, tpl, aspect, fps, scene_dur, sound, a.keep_edits)
    write_json(job / "plan" / "edit_plan.json", plan)
    t = lap("plan", t)

    # 6. edit render: render_edl assemble + captions (when enabled) + finish, i.e. --stage all in steps
    edl = str(TOOLS / "render_edl.py")
    progress("assemble", 80, "Assembling the timeline")
    run_json_tool([edl, "--job", str(job), "--stage", "assemble"], "render_edl assemble", env)
    t = lap("assemble", t)
    captions = "disabled"
    if (plan.get("captions") or {}).get("enabled"):
        progress("captions", 86, "Making captions")
        cap = run_json_tool([edl, "--job", str(job), "--stage", "captions"], "render_edl captions", env)
        captions = (cap.get("captions") or {}).get("captions", "failed")  # a path, "disabled" or "failed"
        t = lap("captions", t)
    progress("finish", 88, "Mixing the sound and encoding the final video")
    fin = run_json_tool([edl, "--job", str(job), "--stage", "finish"], "render_edl finish", env)
    t = lap("finish", t)

    zone = zone_check(tpl, job, plan, aspect)
    progress("check", 98, "Checking the final video")
    out = Path((fin.get("finish") or {}).get("output") or job / plan["output"].get("path", "output/final.mp4"))
    fi = media_info(out)
    if fi.get("error") or (fi.get("width"), fi.get("height")) != (int(plan["output"]["width"]), int(plan["output"]["height"])):
        die(f"final video is missing or has the wrong size: {out}")
    lufs = loudness_lufs(out) if fi.get("has_audio") else None
    lap("check", t)
    timings["total"] = round(time.time() - t0, 2)
    progress("done", 100, "Template video ready")
    ok(output=str(out), duration=fi.get("duration"), width=fi.get("width"), height=fi.get("height"), fps=fi.get("fps"),
       has_audio=fi.get("has_audio"), loudness_lufs=lufs, aspect=aspect, aspect_from=aspect_from,
       props=copy_props if tpl.get("brand") else props, brand=brand_info, ignored_props=ignored, template=a.template, scene=str(scene), scene_duration=scene_dur,
       music=music, sfx=sfx_files, sync=sync, captions=captions, plan=str(job / "plan" / "edit_plan.json"), kept_edits=kept,
       dropped_clips=dropped, safe_zone=zone, file=(fin.get("finish") or {}).get("file"),
       warnings=(fin.get("finish") or {}).get("warnings", []) + ([zone["warning"]] if zone.get("warning") else []),
       timings=timings)


if __name__ == "__main__":
    main()
