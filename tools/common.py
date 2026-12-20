"""Shared helpers for StyleForge media tools (stdlib + numpy only)."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

VIDEO_EXT = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff", ".heic"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}


def die(msg: str, code: int = 1):
    print(json.dumps({"ok": False, "error": msg}))
    sys.exit(code)


def need(binary: str):
    if shutil.which(binary) is None:
        die(f"'{binary}' not found on PATH. Run scripts/doctor to check your setup.")


def run(cmd: list[str], check: bool = True, capture: bool = True, *, max_seconds: float | None = None,
        max_bytes: int | None = None, timeout: float | None = None) -> subprocess.CompletedProcess:
    """Run a command; on failure print the tail of stderr and exit. FFmpeg/ffprobe commands go through the guard
    (run_ff): a time limit, and for ffmpeg an output duration and size cap on every output."""
    if ff_kind(cmd):
        try:
            p = run_ff(cmd, max_seconds=max_seconds, max_bytes=max_bytes, timeout=timeout, capture_output=capture,
                       text=True)
        except FFmpegTimeout as e:
            die(str(e))
    else:
        p = subprocess.run(cmd, capture_output=capture, text=True)
    if check and p.returncode != 0:
        tail = (p.stderr or "")[-2500:]
        die(f"command failed ({p.returncode}): {' '.join(cmd[:8])} ...\n{tail}")
    return p


# ---------- FFmpeg guard ----------
# After a runaway FFmpeg graph (amix -> apad -> atrim that never ended) wrote a 17.5 GB WAV and filled the disk
# (2026-12-16), every ffmpeg/ffprobe call in tools/, tests/ and evals/ goes through run_ff / popen_ff:
#   - a wall-clock timeout (SF_FFMPEG_TIMEOUT, default 1800 s, or 20 x the known output length when that is longer;
#     ffprobe: SF_FFPROBE_TIMEOUT, default 120 s); the process is killed and FFmpegTimeout raised;
#   - ffmpeg only: before every output file, `-t <max_seconds>` when that output sets no duration of its own
#     (-t, -to, -frames[:spec], -vframes, -aframes; -shortest alone is not enough) and `-fs <max_bytes>` when it
#     sets no -fs (not for `-f null`, which writes nothing). Defaults SF_FFMPEG_MAX_SECONDS (3600) and
#     SF_FFMPEG_MAX_BYTES (8 GB); callers that know the output length pass max_seconds (length + margin).
# The limits never change a normal output: -t/-fs only stop an output that would run past them.
FF_TIMEOUT_DEFAULT = 1800.0
FFPROBE_TIMEOUT_DEFAULT = 120.0
FF_MAX_SECONDS_DEFAULT = 3600.0
FF_MAX_BYTES_DEFAULT = 8 * 1024 ** 3
FF_TIMEOUT_PER_SECOND = 20.0  # with a known output length: allow 20 s of wall clock per second of output

# ffmpeg options that take no value (everything else starting with '-' takes exactly one). Boolean options also
# have a "no" form (-noautorotate).
_FF_FLAGS = {
    "y", "n", "hide_banner", "nostats", "stats", "nostdin", "stdin", "an", "vn", "sn", "dn", "shortest", "copyts",
    "start_at_zero", "re", "accurate_seek", "autorotate", "autoscale", "copyinkf", "benchmark", "benchmark_all",
    "xerror", "ignore_unknown", "copy_unknown", "dump", "hex", "vstats", "psnr", "qphist", "bitexact", "fix_sub_duration",
    "print_graphs", "debug_ts", "deinterlace", "intra", "sameq", "same_quant", "find_stream_info",
    # information options (print and exit)
    "version", "buildconf", "formats", "muxers", "demuxers", "devices", "codecs", "decoders", "encoders", "bsfs",
    "protocols", "filters", "pix_fmts", "layouts", "sample_fmts", "dispositions", "colors", "hwaccels", "L",
}
_FF_DURATION_OPTS = {"t", "to", "frames", "vframes", "aframes", "dframes"}


class FFmpegTimeout(subprocess.TimeoutExpired):
    """An ffmpeg/ffprobe call ran past its time limit and was killed."""

    def __str__(self):
        name = os.path.basename(str(self.cmd[0])) if self.cmd else "ffmpeg"
        env = "SF_FFPROBE_TIMEOUT" if name.startswith("ffprobe") else "SF_FFMPEG_TIMEOUT"
        return (f"{name} ran longer than its {self.timeout:g} s limit and was stopped ({env}; raise it for very long "
                f"media): {' '.join(map(str, self.cmd[:10]))} ...")


def ff_kind(cmd) -> str | None:
    """'ffmpeg' or 'ffprobe' when argv[0] is one of them (any path, optional .exe), else None."""
    if isinstance(cmd, (str, bytes)) or not cmd:
        return None
    base = os.path.basename(str(cmd[0])).lower()
    base = base[:-4] if base.endswith(".exe") else base
    return base if base in ("ffmpeg", "ffprobe") else None


def _env_float(name: str, default: float) -> float:
    try:
        v = float(os.environ.get(name, "") or default)
        return v if v > 0 else default
    except ValueError:
        return default


def _ff_flag(name: str) -> bool:
    return name in _FF_FLAGS or (name.startswith("no") and name[2:] in _FF_FLAGS)


def ff_outputs(cmd: list[str]) -> list[tuple[int, int]]:
    """(first option index, filename index) of every output file of an ffmpeg argv. An output's options are the
    tokens since the previous input (-i X) or output filename."""
    outs, i, start, n = [], 1, 1, len(cmd)
    while i < n:
        tok = str(cmd[i])
        if tok == "-i":
            i += 2
            start = i
        elif tok.startswith("-") and len(tok) > 1:
            i += 1 if _ff_flag(tok[1:]) else 2
        else:  # a filename: an output ("-" = stdout)
            outs.append((start, i))
            i += 1
            start = i
    return outs


def ff_guard_args(cmd: list[str], max_seconds: float | None = None, max_bytes: int | None = None) -> list[str]:
    """The ffmpeg argv with `-t max_seconds` (outputs without a duration of their own) and `-fs max_bytes` (outputs
    without -fs, except `-f null`) inserted right before each output filename. ffprobe and other argv: unchanged."""
    cmd = [str(c) for c in cmd]
    if ff_kind(cmd) != "ffmpeg":
        return cmd
    secs = float(max_seconds) if max_seconds else _env_float("SF_FFMPEG_MAX_SECONDS", FF_MAX_SECONDS_DEFAULT)
    size = int(max_bytes) if max_bytes else int(_env_float("SF_FFMPEG_MAX_BYTES", FF_MAX_BYTES_DEFAULT))
    out, prev = [], 0
    for start, fi in ff_outputs(cmd):
        names, fmt, j = set(), None, start
        while j < fi:
            tok = cmd[j]
            if tok.startswith("-") and len(tok) > 1:
                name = tok[1:]
                names.add(name.split(":", 1)[0])
                if name == "f" and j + 1 < fi:
                    fmt = cmd[j + 1]
                j += 1 if _ff_flag(name) else 2
            else:
                j += 1
        add = []
        if not names & _FF_DURATION_OPTS:
            add += ["-t", f"{secs:g}"]
        if "fs" not in names and fmt != "null" and cmd[fi] != os.devnull:
            add += ["-fs", str(size)]
        out += cmd[prev:fi] + add
        prev = fi
    return out + cmd[prev:]


def ff_timeout(cmd, timeout: float | None = None, max_seconds: float | None = None) -> float:
    """Seconds an ffmpeg/ffprobe call may run: the explicit timeout, else SF_FFMPEG_TIMEOUT / SF_FFPROBE_TIMEOUT, else
    the default (ffmpeg: 1800 s, or 20 x a known output length when that is longer; ffprobe: 120 s)."""
    if timeout:
        return float(timeout)
    if ff_kind(cmd) == "ffprobe":
        return _env_float("SF_FFPROBE_TIMEOUT", FFPROBE_TIMEOUT_DEFAULT)
    if os.environ.get("SF_FFMPEG_TIMEOUT"):
        return _env_float("SF_FFMPEG_TIMEOUT", FF_TIMEOUT_DEFAULT)
    return max(FF_TIMEOUT_DEFAULT, FF_TIMEOUT_PER_SECOND * float(max_seconds or 0))


def run_ff(cmd: list[str], *, max_seconds: float | None = None, max_bytes: int | None = None,
           timeout: float | None = None, **kw) -> subprocess.CompletedProcess:
    """subprocess.run for an ffmpeg/ffprobe argv, guarded: output caps inserted (ffmpeg) and a timeout; on expiry the
    process is killed and FFmpegTimeout raised. Other keyword arguments go to subprocess.run."""
    if not ff_kind(cmd):
        raise ValueError(f"run_ff is for ffmpeg/ffprobe, got {cmd[:1]}")
    argv = ff_guard_args(cmd, max_seconds, max_bytes)
    limit = ff_timeout(cmd, timeout, max_seconds)
    try:
        return subprocess.run(argv, timeout=limit, **kw)
    except subprocess.TimeoutExpired as e:
        raise FFmpegTimeout(argv, limit, e.output, e.stderr) from None


def popen_ff(cmd: list[str], *, max_seconds: float | None = None, max_bytes: int | None = None,
             timeout: float | None = None, **kw) -> subprocess.Popen:
    """subprocess.Popen for a streaming ffmpeg/ffprobe call, guarded like run_ff: output caps inserted and a timer
    that kills the process when the time limit passes (proc.ff_timed_out is then True; check_ff_popen raises)."""
    import threading
    if not ff_kind(cmd):
        raise ValueError(f"popen_ff is for ffmpeg/ffprobe, got {cmd[:1]}")
    argv = ff_guard_args(cmd, max_seconds, max_bytes)
    limit = ff_timeout(cmd, timeout, max_seconds)
    proc = subprocess.Popen(argv, **kw)
    proc.ff_timed_out = False
    proc.ff_timeout = limit

    def expire():
        if proc.poll() is None:
            proc.ff_timed_out = True
            proc.kill()

    timer = threading.Timer(limit, expire)
    timer.daemon = True
    timer.start()
    proc.ff_timer = timer
    return proc


def check_ff_popen(proc: subprocess.Popen) -> None:
    """After a popen_ff process ended: stop its timer; raise FFmpegTimeout if the timer killed it."""
    t = getattr(proc, "ff_timer", None)
    if t:
        t.cancel()
    if getattr(proc, "ff_timed_out", False):
        raise FFmpegTimeout(proc.args, getattr(proc, "ff_timeout", 0))


def media_seconds_cap(path: str | Path, margin: float = 60.0) -> float | None:
    """max_seconds for an ffmpeg pass that decodes all of `path` (output as long as the input): its duration + margin,
    or None (= the default cap) when it can't be read. Keeps long sources from being cut at the default cap."""
    try:
        p = run_ff(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                   capture_output=True, text=True)
        d = float((p.stdout or "").strip().splitlines()[0])
    except (subprocess.SubprocessError, OSError, ValueError, IndexError):
        return None
    return d + margin if d > 0 else None


def _ff_excepthook(tp, val, tb, _prev=sys.excepthook):
    """A tool killed by the guard reports it like die() (one JSON line), not with a traceback."""
    if isinstance(val, FFmpegTimeout):
        print(json.dumps({"ok": False, "error": str(val)}))
        return
    _prev(tp, val, tb)


sys.excepthook = _ff_excepthook


def ffprobe(path: str | Path) -> dict:
    need("ffprobe")
    p = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)])
    return json.loads(p.stdout)


def media_info(path: str | Path) -> dict:
    """Compact summary: duration, width, height, fps, has_audio, kind."""
    path = Path(path)
    ext = path.suffix.lower()
    info = {"path": str(path), "kind": "image" if ext in IMAGE_EXT else "audio" if ext in AUDIO_EXT else "video"}
    try:
        d = ffprobe(path)
    except SystemExit:
        info["error"] = "ffprobe failed"
        return info
    v = next((s for s in d.get("streams", []) if s.get("codec_type") == "video"), None)
    a = next((s for s in d.get("streams", []) if s.get("codec_type") == "audio"), None)
    dur = float(d.get("format", {}).get("duration") or 0)
    info["duration"] = round(dur, 3)
    info["has_audio"] = a is not None
    if v:
        w, h = int(v.get("width", 0)), int(v.get("height", 0))
        rot = 0
        for sd in v.get("side_data_list", []) or []:
            if "rotation" in sd:
                rot = int(sd["rotation"])
        if abs(rot) in (90, 270):
            w, h = h, w
        info.update(width=w, height=h)
        fr = v.get("avg_frame_rate") or v.get("r_frame_rate") or "0/1"
        try:
            n, dd = fr.split("/")
            info["fps"] = round(float(n) / float(dd), 3) if float(dd) else 0
        except Exception:
            info["fps"] = 0
        info["aspect"] = aspect_name(w, h)
    return info


def aspect_name(w: int, h: int) -> str:
    if not w or not h:
        return "unknown"
    r = w / h
    for name, val in (("9:16", 9 / 16), ("4:5", 4 / 5), ("1:1", 1.0), ("16:9", 16 / 9), ("4:3", 4 / 3), ("21:9", 21 / 9)):
        if abs(r - val) < 0.03:
            return name
    return f"{w}:{h}"


def list_media(folder: str | Path, kinds=("video", "image", "audio")) -> list[Path]:
    exts = set()
    if "video" in kinds:
        exts |= VIDEO_EXT
    if "image" in kinds:
        exts |= IMAGE_EXT
    if "audio" in kinds:
        exts |= AUDIO_EXT
    folder = Path(folder)
    if folder.is_file():
        return [folder]
    return sorted(p for p in folder.rglob("*") if p.suffix.lower() in exts and p.is_file())


# ---------- HDR / colour transfer ----------
HDR_TRANSFERS = {"arib-std-b67": "hlg", "smpte2084": "pq"}
_TAG_CACHE: dict = {}


def color_tags(path: str | Path) -> dict:
    """Colour tags of the first video stream: color_transfer, color_primaries, color_space, pix_fmt (cached)."""
    path = Path(path)
    try:
        key = (str(path.resolve()), path.stat().st_mtime_ns)
    except OSError:
        return {}
    if key not in _TAG_CACHE:
        p = run_ff(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=color_transfer,color_primaries,color_space,color_range,pix_fmt", "-of", "json", str(path)],
                           capture_output=True, text=True)
        try:
            st = (json.loads(p.stdout or "{}").get("streams") or [{}])[0]
        except ValueError:
            st = {}
        _TAG_CACHE[key] = {k: st.get(k) for k in ("color_transfer", "color_primaries", "color_space", "color_range", "pix_fmt")}
    return _TAG_CACHE[key]


def hdr_class(path: str | Path) -> str | None:
    """'hlg' or 'pq' for HDR video, else None (SDR, images, unknown)."""
    if Path(path).suffix.lower() in IMAGE_EXT:
        return None
    return HDR_TRANSFERS.get(str(color_tags(path).get("color_transfer") or "").lower())


HDR_NPL = 203  # cd/m2 that becomes SDR white: BT.2408 reference white, where phones put SDR-level picture in HLG/PQ


def tonemap_filters(path: str | Path, npl: int = HDR_NPL) -> list[str]:
    """HLG/PQ -> SDR BT.709 (S46, S47): to linear light with reference white (npl) at 1.0, BT.2020 -> BT.709
    primaries, Mobius tone curve (keeps contrast and colour of in-range picture, rolls off highlights above white),
    back to BT.709 transfer and matrix, limited range, 8-bit 4:2:0. Empty for SDR sources, so their chain is unchanged.
    (Hable at npl 100, the common recipe, came out 34% darker than the SDR original on the BT.2408 test fixture.)"""
    cls = hdr_class(path)
    if not cls:
        return []
    t = color_tags(path)
    tin = "arib-std-b67" if cls == "hlg" else "smpte2084"
    pin = "bt2020" if str(t.get("color_primaries") or "bt2020").startswith("bt2020") else "bt709"
    mtx = "bt2020nc" if str(t.get("color_space") or "bt2020nc").startswith("bt2020") else "bt709"
    rng = "pc" if str(t.get("color_range") or "") in ("pc", "jpeg") else "tv"
    # setparams first: zscale finds no conversion path when the decoded frames carry no colour properties
    return [f"setparams=range={rng}:color_primaries={pin}:color_trc={tin}:colorspace={mtx}",
            f"zscale=tin={tin}:pin={pin}:min={mtx}:rin={rng}:t=linear:npl={npl}", "format=gbrpf32le", "zscale=p=bt709",
            "tonemap=tonemap=mobius:desat=0", "zscale=t=bt709:m=bt709:r=tv", "format=yuv420p"]


def extract_frames(video: str | Path, out_dir: str | Path, times: list[float], width: int = 640, prefix: str = "f") -> list[Path]:
    """Grab single frames at given timestamps (fast seek). HDR (HLG/PQ) video is tone-mapped to SDR first, so contact
    sheets and LUTs see the picture the render will show."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    vf = ",".join(tonemap_filters(video) + [f"scale={width}:-2"])
    for i, t in enumerate(times):
        p = out_dir / f"{prefix}_{i:03d}_{t:07.2f}.jpg"
        run(["ffmpeg", "-y", "-v", "error", "-ss", f"{max(t, 0):.3f}", "-i", str(video), "-frames:v", "1",
             "-vf", vf, "-q:v", "3", str(p)])
        if p.exists():
            paths.append(p)
    return paths


def contact_sheet(images: list[Path], out: str | Path, cols: int = 6, cell_w: int = 320, labels: list[str] | None = None):
    """Tile frames into one JPEG so an agent can see a whole video at a glance."""
    import cv2
    import numpy as np

    imgs = [cv2.imread(str(p)) for p in images]
    imgs = [im for im in imgs if im is not None]
    if not imgs:
        return None
    h0, w0 = imgs[0].shape[:2]
    cell_h = int(cell_w * h0 / w0)
    rows = (len(imgs) + cols - 1) // cols
    sheet = np.full((rows * cell_h, cols * cell_w, 3), 20, np.uint8)
    for i, im in enumerate(imgs):
        r, c = divmod(i, cols)
        ih, iw = im.shape[:2]
        s = min(cell_w / iw, cell_h / ih)
        nw, nh = max(1, int(iw * s)), max(1, int(ih * s))
        fit = cv2.resize(im, (nw, nh), interpolation=cv2.INTER_AREA)
        im = np.full((cell_h, cell_w, 3), 20, np.uint8)
        im[(cell_h - nh) // 2:(cell_h - nh) // 2 + nh, (cell_w - nw) // 2:(cell_w - nw) // 2 + nw] = fit
        if labels and i < len(labels):
            cv2.rectangle(im, (0, 0), (cell_w, 22), (0, 0, 0), -1)
            cv2.putText(im, labels[i], (4, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1, cv2.LINE_AA)
        sheet[r * cell_h:(r + 1) * cell_h, c * cell_w:(c + 1) * cell_w] = im
    cv2.imwrite(str(out), sheet, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return str(out)


def loudness_lufs(path: str | Path) -> float | None:
    p = run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-vn", "-af", "ebur128=framelog=quiet", "-f", "null", "-"], check=False)
    m = re.findall(r"I:\s+(-?[\d.]+)\s+LUFS", p.stderr or "")
    return float(m[-1]) if m else None


def write_json(path: str | Path, data):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(data, indent=2))


def ok(**kw):
    kw = {"ok": True, **kw}
    print(json.dumps(kw, indent=2))


# ---------- colour maths (sRGB <-> CIELAB, vectorised) ----------

def srgb_to_lab(rgb):
    """rgb: float array [...,3] in 0..1 -> Lab."""
    import numpy as np
    rgb = np.clip(rgb, 0, 1)
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    M = np.array([[0.4124564, 0.3575761, 0.1804375],
                  [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]])
    xyz = lin @ M.T
    xyz = xyz / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    L = 116 * f[..., 1] - 16
    a = 500 * (f[..., 0] - f[..., 1])
    b = 200 * (f[..., 1] - f[..., 2])
    return np.stack([L, a, b], -1)


def lab_to_srgb(lab):
    import numpy as np
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    fy = (L + 16) / 116
    fx = fy + a / 500
    fz = fy - b / 200
    e, k = 216 / 24389, 24389 / 27

    def finv(f):
        f3 = f ** 3
        return np.where(f3 > e, f3, (116 * f - 16) / k)

    xyz = np.stack([finv(fx), np.where(L > k * e, fy ** 3, L / k), finv(fz)], -1)
    xyz = xyz * np.array([0.95047, 1.0, 1.08883])
    Minv = np.array([[3.2404542, -1.5371385, -0.4985314],
                     [-0.9692660, 1.8760108, 0.0415560],
                     [0.0556434, -0.2040259, 1.0572252]])
    lin = xyz @ Minv.T
    lin = np.clip(lin, 0, 1)
    rgb = np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
    return np.clip(rgb, 0, 1)


def color_stats_from_images(paths: list[Path], max_side: int = 256) -> dict:
    """Lab mean/std + percentiles + saturation summary over a set of frames."""
    import cv2
    import numpy as np
    pix = []
    sats = []
    for p in paths:
        im = cv2.imread(str(p))
        if im is None:
            continue
        s = max_side / max(im.shape[:2])
        if s < 1:
            im = cv2.resize(im, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
        hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
        sats.append(hsv[..., 1].reshape(-1))
        pix.append(cv2.cvtColor(im, cv2.COLOR_BGR2RGB).reshape(-1, 3))
    if not pix:
        return {}
    rgb = np.concatenate(pix).astype(np.float32) / 255.0
    lab = srgb_to_lab(rgb)
    sat = np.concatenate(sats).astype(np.float32) / 255.0
    L = lab[:, 0]
    return {
        "lab_mean": [round(float(x), 3) for x in lab.mean(0)],
        "lab_std": [round(float(x), 3) for x in lab.std(0)],
        "L_p02": round(float(np.percentile(L, 2)), 2),
        "L_p50": round(float(np.percentile(L, 50)), 2),
        "L_p98": round(float(np.percentile(L, 98)), 2),
        "saturation_mean": round(float(sat.mean()), 3),
        "warmth_b_mean": round(float(lab[:, 2].mean()), 3),
        "tint_a_mean": round(float(lab[:, 1].mean()), 3),
        "contrast_L_std": round(float(L.std()), 3),
        "n_frames": len(pix),
    }
