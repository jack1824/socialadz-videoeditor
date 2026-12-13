#!/usr/bin/env python3
"""Word-timed social captions (.ass) from speech, styled to match a reference.

Transcribes with faster-whisper (local, word timestamps), groups words into
short chunks and writes an ASS file with per-word highlight ("karaoke") and an
optional pop-in, which render_edl.py burns in with libass.

Style JSON keys (all optional):
  font "Arial", size 0.055 (fraction of height), bold true, uppercase true,
  primary "#FFFFFF", highlight "#FFE14D", outline 6, shadow 0, outline_color "#000000",
  y 0.72 (vertical centre, 0=top 1=bottom), max_words 3, mode "highlight"|"plain"|"word",
  animation "pop"|"none"

Usage:
  python3 tools/make_captions.py --media work/assembled.mp4 --out work/captions.ass \
      --width 1080 --height 1920 --style '{"highlight":"#00E5FF","max_words":2}'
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--media")
    ap.add_argument("--words", help="existing transcript json {words:[{w,s,e}]}")
    ap.add_argument("--out", required=True)
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--style", default="{}")
    a = ap.parse_args()
    st = json.loads(a.style or "{}")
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
    y = int(H * float(st.get("y", 0.72)))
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
    for ci, ch in enumerate(chunks):
        start = ch[0]["s"]
        nxt = chunks[ci + 1][0]["s"] if ci + 1 < len(chunks) else ch[-1]["e"] + 0.3
        end = nxt if nxt - ch[-1]["e"] < 0.3 else ch[-1]["e"] + 0.15
        toks = [esc(w["w"].upper() if up else w["w"]) for w in ch]
        pos = f"\\an5\\pos({W // 2},{y})"
        if mode == "plain" or mode == "word":
            anim = "\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)" if pop else ""
            lines.append(f"Dialogue: 0,{ts(start)},{ts(end)},Cap,,0,0,0,,{{{pos}{anim}}}{' '.join(toks)}")
            continue
        for wi, w in enumerate(ch):
            s = start if wi == 0 else w["s"]
            e = ch[wi + 1]["s"] if wi + 1 < len(ch) else end
            parts = []
            for k, t in enumerate(toks):
                parts.append(f"{{\\c{hi}\\fscx110\\fscy110}}{t}{{\\c{prim}\\fscx100\\fscy100}}" if k == wi else t)
            anim = "\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)" if (pop and wi == 0) else ""
            lines.append(f"Dialogue: 0,{ts(s)},{ts(e)},Cap,,0,0,0,,{{{pos}{anim}}}{' '.join(parts)}")
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(header + "\n".join(lines) + "\n", encoding="utf-8")
    ok(captions=a.out, words=len(words), chunks=len(chunks))


if __name__ == "__main__":
    main()
