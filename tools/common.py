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


def run(cmd: list[str], check: bool = True, capture: bool = True) -> subprocess.CompletedProcess:
    """Run a command; on failure print the tail of stderr and exit."""
    p = subprocess.run(cmd, capture_output=capture, text=True)
    if check and p.returncode != 0:
        tail = (p.stderr or "")[-2500:]
        die(f"command failed ({p.returncode}): {' '.join(cmd[:8])} ...\n{tail}")
    return p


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
        p = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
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
