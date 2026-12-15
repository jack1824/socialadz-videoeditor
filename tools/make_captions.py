#!/usr/bin/env python3
"""Word-timed social captions (.ass) from speech, styled to match a reference.

Transcribes with faster-whisper (local, word timestamps), groups words into
short chunks and writes an ASS file with per-word highlight ("karaoke") and an
optional pop-in, which render_edl.py burns in with libass.

Style JSON keys (all optional):
  font "Arial", size 0.055 (fraction of height), bold true, uppercase true,
  primary "#FFFFFF", highlight "#FFE14D", outline 6, shadow 0, outline_color "#000000",
  y (vertical centre, 0=top 1=bottom; default: the platform profile's caption_y = the middle of the lower third of
  its safe zone, see tools/platforms.py), max_words 3, mode "highlight"|"plain"|"word", animation "pop"|"none"

The platform profile (--platform, a profile id from data/platforms.json; default: the profile's default) sets the
default y and the widest a line may be (the safe width between the side margins). Each chunk is measured with Pillow
in the caption font. A chunk wider than the safe width is wrapped onto 2 lines (between words); if it is still too
wide, that chunk alone gets a smaller font size (\\fs), and the highlight styling stays as it is.

Usage:
  python3 tools/make_captions.py --media work/assembled.mp4 --out work/captions.ass \
      --width 1080 --height 1920 --platform reels_ad --style '{"highlight":"#00E5FF","max_words":2}'
  python3 tools/make_captions.py --words transcript.json ...   # reuse an existing transcript
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, ok  # noqa: E402
import platforms  # noqa: E402


def ass_color(hexstr: str, alpha: int = 0) -> str:
    h = hexstr.lstrip("#")
    if len(h) != 6:
        h = "FFFFFF"
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper()


def ts(t: float) -> str:
    t = max(t, 0)
    h = int(t // 3600)
    m = int(t % 3600 // 60)
    s = t % 60
    return f"{h}:{m:02d}:{s:05.2f}"


def transcribe(media: str) -> list[dict]:
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception:
        die("faster-whisper not installed (pip install faster-whisper) - captions skipped")
    model = WhisperModel(os.environ.get("SF_WHISPER_MODEL", "small"), device="auto", compute_type="auto")
    segs, _ = model.transcribe(media, word_timestamps=True, vad_filter=True)
    words = []
    for s in segs:
        for w in s.words or []:
            if w.word.strip():
                words.append({"w": w.word.strip(), "s": float(w.start), "e": float(w.end)})
    return words


def chunk(words: list[dict], max_words: int) -> list[list[dict]]:
    out, cur = [], []
    for i, w in enumerate(words):
        if cur and (len(cur) >= max_words or w["s"] - cur[-1]["e"] > 0.45):
            out.append(cur)
            cur = []
        cur.append(w)
        if w["w"][-1:] in ".?!," and len(cur) >= 1:
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return out


def esc(t: str) -> str:
    return t.replace("{", "(").replace("}", ")").replace("\\", "/")


# ---------------------------------------------------------------- fitting captions to the frame width
FONT_DIRS = [Path("/System/Library/Fonts/Supplemental"), Path("/System/Library/Fonts"), Path("/Library/Fonts"),
             Path.home() / "Library" / "Fonts", Path("C:/Windows/Fonts"), Path("/usr/share/fonts"),
             Path("/usr/local/share/fonts"), Path.home() / ".fonts"]
FALLBACK_FONTS = ["DejaVuSans-Bold.ttf", "DejaVuSans.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Regular.ttf"]


def find_font(name: str, bold: bool) -> str | None:
    """Path of a font file for an ASS font name (as libass would pick it), or None."""
    base = name.replace(" ", "")
    wanted = ([f"{name} Bold.ttf", f"{base}-Bold.ttf", f"{base}bd.ttf", f"{base.lower()}bd.ttf"] if bold else []) + \
             [f"{name}.ttf", f"{base}.ttf", f"{base}-Regular.ttf", f"{base.lower()}.ttf", f"{name}.ttc", f"{base}.otf"]
    for fname in wanted + FALLBACK_FONTS:
        for d in FONT_DIRS:
            if (d / fname).is_file():
                return str(d / fname)
            if d.is_dir() and d.name == "fonts":  # Linux: fonts live in nested family folders
                hit = next(d.rglob(fname), None)
                if hit:
                    return str(hit)
    return None


class Measurer:
    """Width in output pixels of caption text as libass draws it at a given ASS font size.

    libass sizes a font so that ascent + descent equals the ASS Fontsize, while Pillow sizes by the em square,
    so the Pillow width is rescaled by Fontsize / (ascent + descent). Without a font file it falls back to an
    average bold-caps advance of 0.62 x Fontsize per character."""

    REF = 1000

    def __init__(self, font_name: str, bold: bool):
        self.font = None
        path = find_font(font_name, bold)
        if path:
            try:
                from PIL import ImageFont
                self.font = ImageFont.truetype(path, self.REF)
                asc, desc = self.font.getmetrics()
                self.k = 1.0 / (asc + desc)
            except Exception:
                self.font = None

    def width(self, text: str, size: float) -> float:
        if self.font is None:
            return len(text) * 0.62 * size
        return self.font.getlength(text) * self.k * size


def line_width(m: Measurer, toks: list[str], size: float, outline: int, hi_scale: float) -> float:
    """Widest rendering of one line: the widest word highlighted (scaled), plus the outline on both sides."""
    if not toks:
        return 0.0
    words = [m.width(t, size) for t in toks]
    base = m.width(" ".join(toks), size)
    return base + max(words) * (hi_scale - 1.0) + 2 * outline


def fit_chunk(m: Measurer, toks: list[str], size: int, max_w: float, outline: int, hi_scale: float):
    """Return (break_index or None, font size) so the chunk fits in max_w: one line if it fits, else the
    best 2-line split (break between words), else that split (or one line) at a smaller font size."""
    if line_width(m, toks, size, outline, hi_scale) <= max_w:
        return None, size
    brk, widest = None, line_width(m, toks, size, outline, hi_scale)
    for i in range(1, len(toks)):
        w = max(line_width(m, toks[:i], size, outline, hi_scale), line_width(m, toks[i:], size, outline, hi_scale))
        if w < widest:
            brk, widest = i, w
    if widest <= max_w:
        return brk, size
    # Still too wide: shrink this chunk only (outline does not scale with \fs, so solve for the text part).
    text_w = widest - 2 * outline
    new = int(size * (max_w - 2 * outline) / text_w) if text_w > 0 else size
    return brk, max(8, min(size, new))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--media")
    ap.add_argument("--words", help="existing transcript json {words:[{w,s,e}]}")
    ap.add_argument("--out", required=True)
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--style", default="{}")
    ap.add_argument("--platform", default=None, help="platform profile id (data/platforms.json); default: the default profile")
    a = ap.parse_args()
    st = json.loads(a.style or "{}")
    try:
        prof = platforms.get(platforms.profile_id(a.platform) or a.platform)
    except ValueError as e:
        die(str(e))
    if a.words:
        words = json.loads(Path(a.words).read_text())["words"]
    elif a.media:
        words = transcribe(a.media)
    else:
        die("give --media or --words")
    if not words:
        die("no speech found - nothing to caption")

    W, H = a.width, a.height
    size = int(H * float(st.get("size", 0.055)))
    up = st.get("uppercase", True)
    prim = ass_color(st.get("primary", "#FFFFFF"))
    hi = ass_color(st.get("highlight", "#FFE14D"))
    oc = ass_color(st.get("outline_color", "#000000"))
    y_frac = float(st["y"]) if st.get("y") is not None else platforms.caption_y(prof)
    y = int(round(H * y_frac))
    mode = st.get("mode", "highlight")
    maxw = 1 if mode == "word" else int(st.get("max_words", 3))
    pop = st.get("animation", "pop") == "pop"
    bold = -1 if st.get("bold", True) else 0

    header = (
        "[Script Info]\nScriptType: v4.00+\nWrapStyle: 2\nScaledBorderAndShadow: yes\n"
        f"PlayResX: {W}\nPlayResY: {H}\n\n[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Cap,{st.get('font', 'Arial')},{size},{prim},{hi},{oc},&H64000000,{bold},0,0,0,100,100,0,0,1,"
        f"{int(st.get('outline', 6))},{int(st.get('shadow', 0))},5,40,40,40,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    lines = []
    chunks = chunk(words, maxw)
    meas = Measurer(st.get("font", "Arial"), bold == -1)
    outline = int(st.get("outline", 6))
    max_w = min(0.9 * W, platforms.caption_max_width(prof, W))
    hi_scale = 1.0 if mode in ("plain", "word") else 1.1
    wrapped = shrunk = 0
    for ci, ch in enumerate(chunks):
        start = ch[0]["s"]
        nxt = chunks[ci + 1][0]["s"] if ci + 1 < len(chunks) else ch[-1]["e"] + 0.3
        end = nxt if nxt - ch[-1]["e"] < 0.3 else ch[-1]["e"] + 0.15
        toks = [esc(w["w"].upper() if up else w["w"]) for w in ch]
        brk, fs = fit_chunk(meas, toks, size, max_w, outline, hi_scale)
        wrapped += brk is not None
        shrunk += fs < size
        fs_tag = f"\\fs{fs}" if fs < size else ""
        pos = f"\\an5\\pos({W // 2},{y}){fs_tag}"

        def join(parts: list[str]) -> str:
            if brk is None:
                return " ".join(parts)
            return " ".join(parts[:brk]) + "\\N" + " ".join(parts[brk:])

        if mode == "plain" or mode == "word":
            anim = "\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)" if pop else ""
            lines.append(f"Dialogue: 0,{ts(start)},{ts(end)},Cap,,0,0,0,,{{{pos}{anim}}}{join(toks)}")
            continue
        for wi, w in enumerate(ch):
            s = start if wi == 0 else w["s"]
            e = ch[wi + 1]["s"] if wi + 1 < len(ch) else end
            parts = []
            for k, t in enumerate(toks):
                parts.append(f"{{\\c{hi}\\fscx110\\fscy110}}{t}{{\\c{prim}\\fscx100\\fscy100}}" if k == wi else t)
            anim = "\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)" if (pop and wi == 0) else ""
            lines.append(f"Dialogue: 0,{ts(s)},{ts(e)},Cap,,0,0,0,,{{{pos}{anim}}}{join(parts)}")
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(header + "\n".join(lines) + "\n", encoding="utf-8")
    ok(captions=a.out, words=len(words), chunks=len(chunks), wrapped=wrapped, shrunk=shrunk,
       measured_with=("font" if meas.font is not None else "estimate"), platform=prof["id"], y=round(y_frac, 4),
       y_from=("style" if st.get("y") is not None else "platform profile"), max_line_px=int(max_w),
       safe_rect_px=platforms.safe_rect(prof, W, H))


if __name__ == "__main__":
    main()
