#!/usr/bin/env python3
"""Word-timed social captions (.ass + .srt) from an editable word transcript, styled to match a reference.

The words live in work/transcript.json (format below; the social-captions skill documents it). It is made once by
transcribing with faster-whisper (local, word timestamps, VAD) and then reused: fixing a word edits the transcript
and re-times only that span, so captions rebuild without transcribing again. Words are grouped into chunks, each
chunk is fitted (measured with Pillow in the caption font: one line, else two balanced lines; a chunk that would
need a smaller font is split instead) and timed for reading: at least MIN_DISPLAY seconds on screen and at most
MAX_CPS characters per second; when speech is faster than that, chunks are merged (up to two lines) and may run up
to MAX_LAG seconds behind the voice, catching up in pauses. Chunks still too fast are flagged.

Style JSON keys (all optional):
  font "Arial", size 0.055 (fraction of height), bold true, uppercase true,
  primary "#FFFFFF", highlight "#FFE14D", outline 6, shadow 0, outline_color "#000000",
  y (vertical centre, 0=top 1=bottom; default: the platform profile's caption_y = the middle of the lower third of
  its safe zone, see tools/platforms.py), max_words 3, mode "highlight"|"plain"|"word", animation "pop"|"none"

transcript.json: {"version": 1, "source", "source_duration", "timeline_sig", "language", "model", "created",
  "edited": bool, "words": [{"w", "s", "e", "conf", "edited"?}], "edits": [{"at", "from", "to", "old", "new", "timing"}]}
  Times are seconds in the media it was made from (for jobs: work/assembled.mp4, i.e. output time).

Usage:
  build:  python3 tools/make_captions.py --media work/assembled.mp4 --transcript work/transcript.json \
              --out work/captions.ass --srt work/captions.srt --width 1080 --height 1920 --platform reels --style '{...}'
          python3 tools/make_captions.py --transcript work/transcript.json --out ... (reuse, no transcription)
          python3 tools/make_captions.py --words analysis/footage/clip00_transcript.json --out ...   (any {words:[...]})
  list:   python3 tools/make_captions.py --transcript work/transcript.json --list [--style ... --width --height]
  edit:   python3 tools/make_captions.py --transcript work/transcript.json --edit '{"from": 12, "to": 15, "text": "fixed words"}'
"""
from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, media_seconds_cap, ok, run_ff  # noqa: E402
import platforms  # noqa: E402
import brand as brandkit  # noqa: E402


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


MAX_CPS = 20.0        # characters per second (Netflix adult guideline, S61); same rule as QC v2
MIN_DISPLAY = 0.4     # seconds a chunk stays on screen at least
MIN_DISPLAY_WORD = 0.25  # the same in "word" mode (one word at a time)
MAX_LAG = 1.5         # seconds captions may run behind the voice when speech is too fast to read
MAX_CHARS = 42        # longest chunk text when merging for reading speed (two lines of ~21)
REALIGN_SHARE = 1 / 3  # an edit that changes more than this share of a span is re-timed as a whole
REVIEW = re.compile(r"[0-9%$€£¥&@#+=/]")  # numbers and symbols: often mis-heard or mis-written; flag for review


def transcribe(media: str) -> tuple[list[dict], dict]:
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except Exception:
        die("faster-whisper not installed (pip install faster-whisper) - captions skipped")
    name = os.environ.get("SF_WHISPER_MODEL", "small")
    model = WhisperModel(name, device="auto", compute_type="auto")
    segs, info = model.transcribe(media, word_timestamps=True, vad_filter=True)
    words = []
    for s in segs:
        for w in s.words or []:
            if w.word.strip():
                words.append({"w": w.word.strip(), "s": round(float(w.start), 3), "e": round(float(w.end), 3),
                              "conf": round(float(getattr(w, "probability", 0) or 0), 3)})
    return words, {"model": name, "language": getattr(info, "language", None),
                   "language_probability": round(float(getattr(info, "language_probability", 0) or 0), 3),
                   "source_duration": round(float(getattr(info, "duration", 0) or 0), 3)}


def vad_segments(media: str) -> list[tuple[float, float]] | None:
    """Speech regions (s) from Silero VAD, bundled with faster-whisper; None when unavailable."""
    try:
        import numpy as np
        from faster_whisper.vad import VadOptions, get_speech_timestamps  # type: ignore
    except Exception:
        return None
    p = run_ff(["ffmpeg", "-v", "error", "-i", str(media), "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
               capture_output=True, max_seconds=media_seconds_cap(media))
    a = np.frombuffer(p.stdout, np.float32)
    if a.size < 1600:
        return []
    opts = VadOptions(threshold=0.5, min_speech_duration_ms=200, min_silence_duration_ms=300, speech_pad_ms=30)
    return [(t["start"] / 16000, t["end"] / 16000) for t in get_speech_timestamps(a, opts)]


def snap_to_speech(words: list[dict], segs: list[tuple[float, float]]) -> int:
    """Whisper often stretches a word across the pause before or after it. Move a word's start that falls in a
    pause to where speech resumes, and an end that falls in a pause back to where speech stopped. Returns how many
    words moved."""
    if not segs:
        return 0
    moved = 0
    for w in words:
        s, e = w["s"], w["e"]
        if not any(a <= s < b for a, b in segs):
            nxt = next((a for a, b in segs if a > s), None)
            if nxt is not None and nxt < e - 0.05:
                s = round(nxt, 3)
        if not any(a < e <= b for a, b in segs):
            prv = next((b for a, b in reversed(segs) if b < e), None)
            if prv is not None and prv > s + 0.05:
                e = round(prv, 3)
        if (s, e) != (w["s"], w["e"]):
            w["s"], w["e"] = s, e
            moved += 1
    return moved


def load_words(path: Path) -> tuple[list[dict], dict]:
    """Words from a transcript.json or any {"words": [{w, s, e}]} file (e.g. analysis/footage/clip00_transcript.json)."""
    d = json.loads(Path(path).read_text(encoding="utf-8"))
    words = [{**w, "s": float(w["s"]), "e": float(w["e"])} for w in d.get("words") or [] if str(w.get("w", "")).strip()]
    return words, d


def save_transcript(path: Path, words: list[dict], meta: dict):
    doc = {"version": 1, **{k: v for k, v in meta.items() if k not in ("words", "version")}, "words": words}
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")


def chunk_ranges(words: list[dict], max_words: int) -> list[tuple[int, int]]:
    """Word index ranges [i, j): break at max_words, at pauses over 0.45 s and after . ? ! ,"""
    out, start = [], 0
    for i, w in enumerate(words):
        if i > start and (i - start >= max_words or w["s"] - words[i - 1]["e"] > 0.45):
            out.append((start, i))
            start = i
        if w["w"][-1:] in ".?!,":
            out.append((start, i + 1))
            start = i + 1
    if start < len(words):
        out.append((start, len(words)))
    return out


def chunk(words: list[dict], max_words: int) -> list[list[dict]]:
    return [words[i:j] for i, j in chunk_ranges(words, max_words)]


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


def libass_family(fontfile: str | None) -> str | None:
    """The family name libass matches for a font file: the legacy name-table family (nameID 1), e.g.
    "Montserrat ExtraBold" for Montserrat-Bold.ttf, whose typographic family (nameID 16) "Montserrat" libass does not
    match, so a Style naming "Montserrat" silently falls back to a system font."""
    import struct
    try:
        d = Path(fontfile).read_bytes()
        if d[:4] == b"ttcf":
            return None
        n = struct.unpack(">H", d[4:6])[0]
        for i in range(n):
            tag, _cs, off, _ln = struct.unpack(">4sIII", d[12 + 16 * i:28 + 16 * i])
            if tag != b"name":
                continue
            _fmt, cnt, so = struct.unpack(">HHH", d[off:off + 6])
            names = {}
            for k in range(cnt):
                pid, _eid, _lid, nid, ln, o = struct.unpack(">HHHHHH", d[off + 6 + 12 * k:off + 18 + 12 * k])
                if nid == 1 and (pid, nid) not in names:
                    raw = d[off + so + o:off + so + o + ln]
                    names[(pid, nid)] = raw.decode("utf-16-be" if pid in (0, 3) else "latin-1", "replace")
            return names.get((3, 1)) or names.get((0, 1)) or names.get((1, 1))
    except (OSError, struct.error, TypeError, ValueError):
        return None
    return None


class Measurer:
    """Width in output pixels of caption text as libass draws it at a given ASS font size.

    libass sizes a font so that ascent + descent equals the ASS Fontsize, while Pillow sizes by the em square,
    so the Pillow width is rescaled by Fontsize / (ascent + descent). Without a font file it falls back to an
    average bold-caps advance of 0.62 x Fontsize per character."""

    REF = 1000

    def __init__(self, font_name: str, bold: bool, fontfile: str | None = None):
        self.font = None
        path = fontfile if fontfile and Path(fontfile).is_file() else find_font(font_name, bold)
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


# ---------------------------------------------------------------- layout: fit, split, merge, time for reading
class Layout:
    """Chunks with their line break, font size and display window, from a word list and a style."""

    def __init__(self, words: list[dict], st: dict, W: int, H: int, prof: dict, end_limit: float | None = None):
        self.words, self.st, self.W, self.H = words, st, W, H
        self.size = int(H * float(st.get("size", 0.055)))
        self.up = st.get("uppercase", True)
        self.mode = st.get("mode", "highlight")
        self.maxw = 1 if self.mode == "word" else int(st.get("max_words", 3))
        self.bold = st.get("bold", True)
        self.meas = Measurer(st.get("font", "Arial"), bool(self.bold), st.get("fontfile"))
        self.outline = int(st.get("outline", 6))
        self.max_w = min(0.9 * W, platforms.caption_max_width(prof, W))
        self.hi_scale = 1.0 if self.mode in ("plain", "word") else 1.1
        self.end_limit = end_limit
        self.min_display = MIN_DISPLAY_WORD if self.mode == "word" else MIN_DISPLAY
        self.split = self.merged = 0
        self.chunks = self._time(self._merge(self._fit_all(chunk_ranges(words, self.maxw))))

    def tokens(self, i: int, j: int) -> list[str]:
        return [esc(w["w"].upper() if self.up else w["w"]) for w in self.words[i:j]]

    def fit(self, i: int, j: int):
        return fit_chunk(self.meas, self.tokens(i, j), self.size, self.max_w, self.outline, self.hi_scale)

    def _fit_all(self, ranges):
        out = []
        for i, j in ranges:
            brk, fs = self.fit(i, j)
            if fs < self.size and j - i >= 2:  # would need a smaller font: split into two chunks instead
                k = i + (brk or (j - i) // 2)
                self.split += 1
                out += self._fit_all([(i, k), (k, j)])
            else:
                out.append((i, j))
        return out

    def _text_len(self, i: int, j: int) -> int:
        return len(" ".join(self.tokens(i, j)))

    def _merge(self, ranges):
        """Speech too fast to read: join a chunk with the next one (no pause between them) while the text still fits
        two lines at full size and MAX_CHARS. Fewer, fuller chunks keep the captions closer to the voice."""
        r = list(ranges)
        k = 0
        while k + 1 < len(r):
            (i, j), (j2, j3) = r[k], r[k + 1]
            avail = self.words[j2]["s"] - self.words[i]["s"]
            gap = self.words[j2]["s"] - self.words[j - 1]["e"]
            fast = self._text_len(i, j) / MAX_CPS > avail + 0.05
            if fast and self.mode != "word" and gap < 0.45 and self.words[j - 1]["w"][-1:] not in ".?!" and \
                    self._text_len(i, j3) <= MAX_CHARS and self.fit(i, j3)[1] >= self.size:
                r[k:k + 2] = [(i, j3)]
                self.merged += 1
                continue
            k += 1
        return r

    def _time(self, ranges):
        out = []
        prev_end = 0.0
        for k, (i, j) in enumerate(ranges):
            w0, w1 = self.words[i], self.words[j - 1]
            nxt = self.words[ranges[k + 1][0]]["s"] if k + 1 < len(ranges) else None
            text_len = self._text_len(i, j)
            start = max(w0["s"], prev_end)
            natural = (nxt if nxt is not None and nxt - w1["e"] < 0.3 else w1["e"] + 0.15)
            end = max(natural, start + max(self.min_display, text_len / MAX_CPS))
            limit = (nxt + MAX_LAG) if nxt is not None else (self.end_limit if self.end_limit else end)
            end = max(min(end, limit), start + 0.05)
            brk, fs = self.fit(i, j)
            cps = round(text_len / max(end - start, 1e-3), 1)
            flags = []
            if cps > MAX_CPS:
                flags.append("too_fast")
            if end - start < self.min_display - 1e-6:
                flags.append("short")
            if any(REVIEW.search(w["w"]) for w in self.words[i:j]):
                flags.append("review_numbers_symbols")
            if any(float(w.get("conf", 1) or 1) < 0.5 and not w.get("edited") for w in self.words[i:j]):
                flags.append("low_confidence")
            out.append({"from": i, "to": j, "start": round(start, 3), "end": round(end, 3),
                        "lag": round(start - w0["s"], 3), "text": " ".join(w["w"] for w in self.words[i:j]),
                        "lines": 1 if brk is None else 2, "brk": brk, "fs": fs, "chars": text_len, "cps": cps,
                        "flags": flags})
            prev_end = end
        return out

    def lines_of(self, c: dict, parts: list[str]) -> str:
        b = c["brk"]
        return " ".join(parts) if b is None else " ".join(parts[:b]) + "\\N" + " ".join(parts[b:])

    def report(self) -> dict:
        cps = [c["cps"] for c in self.chunks]
        return {"chunks": len(self.chunks), "split": self.split, "merged": self.merged,
                "cps_max": max(cps, default=None), "lines_max": max((c["lines"] for c in self.chunks), default=0),
                "max_lag_s": max((c["lag"] for c in self.chunks), default=0),
                "too_fast": [c["from"] for c in self.chunks if "too_fast" in c["flags"]],
                "review": [c["from"] for c in self.chunks if "review_numbers_symbols" in c["flags"]],
                "low_confidence": [c["from"] for c in self.chunks if "low_confidence" in c["flags"]]}


def write_ass(L: Layout, out: Path, y: int):
    st, W, H = L.st, L.W, L.H
    prim = ass_color(st.get("primary", "#FFFFFF"))
    hi = ass_color(st.get("highlight", "#FFE14D"))
    oc = ass_color(st.get("outline_color", "#000000"))
    pop = st.get("animation", "pop") == "pop"
    bold = -1 if L.bold else 0
    header = (
        "[Script Info]\nScriptType: v4.00+\nWrapStyle: 2\nScaledBorderAndShadow: yes\n"
        f"PlayResX: {W}\nPlayResY: {H}\n\n[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Cap,{st.get('font', 'Arial')},{L.size},{prim},{hi},{oc},&H64000000,{bold},0,0,0,100,100,0,0,1,"
        f"{L.outline},{int(st.get('shadow', 0))},5,40,40,40,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    lines = []
    for c in L.chunks:
        toks = L.tokens(c["from"], c["to"])
        fs_tag = f"\\fs{c['fs']}" if c["fs"] < L.size else ""
        pos = f"\\an5\\pos({W // 2},{y}){fs_tag}"
        start, end = c["start"], c["end"]
        if L.mode in ("plain", "word"):
            anim = "\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)" if pop else ""
            lines.append(f"Dialogue: 0,{ts(start)},{ts(end)},Cap,,0,0,0,,{{{pos}{anim}}}{L.lines_of(c, toks)}")
            continue
        ws = L.words[c["from"]:c["to"]]
        for wi in range(len(ws)):  # karaoke: each word lit at its spoken time (+ the chunk's lag), inside the window
            s = start if wi == 0 else min(max(ws[wi]["s"] + c["lag"], start), end)
            e = end if wi + 1 == len(ws) else min(max(ws[wi + 1]["s"] + c["lag"], s), end)
            if e <= s:
                continue
            parts = [f"{{\\c{hi}\\fscx110\\fscy110}}{t}{{\\c{prim}\\fscx100\\fscy100}}" if k == wi else t
                     for k, t in enumerate(toks)]
            anim = "\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)" if (pop and wi == 0) else ""
            lines.append(f"Dialogue: 0,{ts(s)},{ts(e)},Cap,,0,0,0,,{{{pos}{anim}}}{L.lines_of(c, parts)}")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(header + "\n".join(lines) + "\n", encoding="utf-8")


def srt_ts(t: float) -> str:
    ms = int(round(max(t, 0) * 1000))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def write_srt(L: Layout, out: Path):
    """Same chunks, times, line breaks and letter case as the burned captions."""
    blocks = []
    for n, c in enumerate(L.chunks, start=1):
        words = [w["w"].upper() if L.up else w["w"] for w in L.words[c["from"]:c["to"]]]
        b = c["brk"]
        text = " ".join(words) if b is None else " ".join(words[:b]) + "\n" + " ".join(words[b:])
        blocks.append(f"{n}\n{srt_ts(c['start'])} --> {srt_ts(c['end'])}\n{text}\n")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(blocks), encoding="utf-8")


# ---------------------------------------------------------------- editing the transcript
def _norm(t: str) -> str:
    return re.sub(r"[^\w']+", "", t.lower())


def spread(tokens: list[str], s: float, e: float) -> list[tuple[float, float]]:
    """Times for tokens over [s, e] in proportion to their length (a small gap between words)."""
    n = len(tokens)
    if n == 0:
        return []
    e = max(e, s + 0.08 * n)
    weights = [len(t) + 1 for t in tokens]
    total = float(sum(weights))
    out, t = [], s
    for w in weights:
        d = (e - s) * w / total
        out.append((round(t, 3), round(t + d * 0.92, 3)))
        t += d
    return out


def edit_words(words: list[dict], i: int, j: int, text: str) -> tuple[list[dict], dict]:
    """Replace words[i:j] with `text`. Unchanged words keep their times; changed ones are spread over the span they
    replace. If more than a third of the span changes, the whole span is re-timed in proportion to word length
    (forced alignment with stable-ts was not added: it ships as an sdist that needs torch and openai-whisper).
    Edited words get conf 1.0 and "edited": true."""
    if not (0 <= i <= j <= len(words)):
        raise ValueError(f"word range {i}:{j} is outside 0:{len(words)}")
    old = words[i:j]
    new = text.split()
    s = old[0]["s"] if old else (words[i - 1]["e"] if i > 0 else 0.0)
    e = old[-1]["e"] if old else (words[i]["s"] if i < len(words) else s + 0.3)
    sm = difflib.SequenceMatcher(None, [_norm(w["w"]) for w in old], [_norm(t) for t in new], autojunk=False)
    ops = sm.get_opcodes()
    changed = sum(j2 - j1 for tag, i1, i2, j1, j2 in ops if tag != "equal")
    share = changed / max(len(new), len(old), 1)
    out: list[dict] = []
    timing = "kept + spread"
    if share > REALIGN_SHARE:
        timing = "proportional (more than a third changed)"
        times = spread(new, s, e)
        out = [{"w": t, "s": a, "e": b, "conf": 1.0, "edited": True} for t, (a, b) in zip(new, times)]
    else:
        for tag, i1, i2, j1, j2 in ops:
            if tag == "equal":
                for k in range(i2 - i1):
                    out.append({**old[i1 + k], "w": new[j1 + k]})  # same word (case/punctuation may change)
            elif j2 > j1:  # replace or insert: spread over what it replaces, else over the gap
                a = old[i1]["s"] if i2 > i1 else (old[i1 - 1]["e"] if i1 > 0 else s)
                b = old[i2 - 1]["e"] if i2 > i1 else (old[i1]["s"] if i1 < len(old) else e)
                if b - a < 0.06 * (j2 - j1):  # no room (inserted between touching words): re-time the whole span
                    times = spread(new, s, e)
                    out = [{"w": t, "s": x, "e": y, "conf": 1.0, "edited": True} for t, (x, y) in zip(new, times)]
                    timing = "proportional (no room for the inserted words)"
                    break
                for t, (x, y) in zip(new[j1:j2], spread(new[j1:j2], a, b)):
                    out.append({"w": t, "s": x, "e": y, "conf": 1.0, "edited": True})
    words = words[:i] + out + words[j:]
    info = {"from": i, "to": j, "old": " ".join(w["w"] for w in old), "new": " ".join(new), "timing": timing,
            "changed_share": round(share, 2), "new_to": i + len(out)}
    return words, info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--media", help="transcribe this file (writes --transcript when given)")
    ap.add_argument("--words", help="any {words:[{w,s,e}]} file to caption (read only)")
    ap.add_argument("--transcript", help="work/transcript.json: read it, or write it after --media")
    ap.add_argument("--timeline-sig", default=None, help="stored in a new transcript: the cut it belongs to")
    ap.add_argument("--out", help="captions .ass to write")
    ap.add_argument("--srt", help="also write this .srt (same chunks and text as the .ass)")
    ap.add_argument("--duration", type=float, default=None, help="media length: last caption ends by then")
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--style", default="{}")
    ap.add_argument("--platform", default=None, help="platform profile id (data/platforms.json); default: the default profile")
    ap.add_argument("--list", action="store_true", help="print the chunks (word ranges, times, cps, flags) for editing")
    ap.add_argument("--edit", help='JSON {"from": i, "to": j, "text": "..."} (or a list of them): fix words in --transcript')
    ap.add_argument("--no-brand", action="store_true", help="ignore the brand kit's caption style (brand/brand.json)")
    a = ap.parse_args()
    st = json.loads(a.style or "{}")
    try:
        prof = platforms.get(platforms.profile_id(a.platform) or a.platform)
    except ValueError as e:
        die(str(e))
    brand_name = None
    if not a.no_brand:  # brand caption style UNDER the plan's style: explicit plan values win
        try:
            bk = brandkit.load(platform=prof["id"])
            bd = brandkit.caption_defaults(bk, a.height)
        except brandkit.BrandError:
            bk, bd = None, {}
        if bd:
            brand_name = (bk or {}).get("name") or "brand"
            keys = ("font", "fontfile", "size", "primary", "highlight", "outline_color", "outline", "uppercase")
            if "font" in st:  # the plan names its own font: the brand's file is not that font
                keys = tuple(k for k in keys if k not in ("font", "fontfile"))
            bd = {k: v for k, v in bd.items() if k in keys}
            fam = libass_family(bd.get("fontfile"))
            if fam and "font" in bd:
                bd["font"] = fam  # the name libass finds in the brand's fontsdir
            st = {**bd, **st}
    tpath = Path(a.transcript) if a.transcript else None
    meta: dict = {}
    transcribed = False
    if a.media:
        words, info = transcribe(a.media)
        segs = vad_segments(a.media)
        info["snapped_to_vad"] = snap_to_speech(words, segs) if segs else None
        src = os.path.relpath(a.media, tpath.parent.parent) if tpath else a.media  # job-relative for work/transcript.json
        meta = {"source": src, **info, "timeline_sig": a.timeline_sig or None, "edited": False, "edits": [],
                "created": time.strftime("%Y-%m-%dT%H:%M:%S")}
        transcribed = True
        if tpath:
            save_transcript(tpath, words, meta)
    elif tpath and tpath.exists():
        words, meta = load_words(tpath)
    elif a.words:
        words, meta = load_words(Path(a.words))
    else:
        die("give --media, --transcript (existing) or --words")

    if a.edit:
        if not tpath or not tpath.exists():
            die("--edit needs an existing --transcript")
        try:
            edits = json.loads(a.edit)
            applied = []
            for ed in edits if isinstance(edits, list) else [edits]:
                words, inf = edit_words(words, int(ed["from"]), int(ed["to"]), str(ed.get("text", "")))
                applied.append({**inf, "at": time.strftime("%Y-%m-%dT%H:%M:%S")})
        except (ValueError, KeyError, TypeError, json.JSONDecodeError) as e:
            die(f"bad --edit: {e}")
        meta = {**meta, "edited": True, "edits": (meta.get("edits") or []) + applied}
        save_transcript(tpath, words, meta)
        if not a.out and not a.list:
            ok(transcript=str(tpath), edits=applied, words=len(words))
            return

    if not words:
        die("no speech found - nothing to caption")
    W, H = a.width, a.height
    end_limit = a.duration or meta.get("source_duration") or None
    lay = Layout(words, st, W, H, prof, end_limit)
    if a.list:
        ok(transcript=str(tpath) if tpath else a.words, words=len(words), edited=bool(meta.get("edited")),
           chunks=[{k: c[k] for k in ("from", "to", "start", "end", "text", "lines", "cps", "lag", "flags")}
                   for c in lay.chunks], check=lay.report())
        return
    if not a.out:
        die("give --out to write captions (or --list / --edit)")
    y_frac = float(st["y"]) if st.get("y") is not None else platforms.caption_y(prof)
    write_ass(lay, Path(a.out), int(round(H * y_frac)))
    if a.srt:
        write_srt(lay, Path(a.srt))
    rep = lay.report()
    ok(captions=a.out, srt=a.srt, transcript=str(tpath) if tpath else None, transcribed=transcribed,
       words=len(words), chunks=rep["chunks"], wrapped=sum(c["lines"] == 2 for c in lay.chunks),
       shrunk=sum(c["fs"] < lay.size for c in lay.chunks), check=rep,
       measured_with=("font" if lay.meas.font is not None else "estimate"), platform=prof["id"], brand=brand_name,
       font=st.get("font", "Arial"), y=round(y_frac, 4),
       y_from=("style" if st.get("y") is not None else "platform profile"), max_line_px=int(lay.max_w),
       safe_rect_px=platforms.safe_rect(prof, W, H))


if __name__ == "__main__":
    main()
