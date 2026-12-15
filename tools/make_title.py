#!/usr/bin/env python3
"""Animated text graphic with a transparent background (VP9 WebM with alpha), no extra installs.

For quick hook titles, lower thirds and callouts that drop onto the GRAPHICS track (plan.overlays).
For richer motion design use HyperFrames / Remotion skills (see the motion-graphics skill).

Animations: pop (scale-in), slide (rise + fade), fade, punch (scale-in with overshoot), type (letters appear).

Brand defaults (T10): any style option not given on the command line (--color, --stroke, --stroke-color, --box,
--font/--fontfile) comes from the brand kit's text_style (brand/brand.json via tools/brand.py: text colour, stroke,
box, heading font file). Explicit options always win. With no brand file, SF_BRAND=none or --no-brand the old
defaults apply (white text, 6 px black stroke, no box, the system "Sans" font). The result says where the style came from.

Usage:
  python3 tools/make_title.py --text "3 MISTAKES" --out JOB/work/graphics/hook.webm \
      --width 1000 --height 260 --duration 1.8 --anim pop --size 120 --color "#FFFFFF" --box "#2442C9"
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, need, ok  # noqa: E402
import brand as brandkit  # noqa: E402

# Defaults when neither the command line nor the brand kit sets a style option (the behaviour before T10).
PLAIN = {"color": "#FFFFFF", "stroke": 6, "stroke_color": "#000000", "box": "", "font": "Sans", "fontfile": ""}


def resolve_style(a, b: dict | None) -> tuple[dict, dict]:
    """Style values: command line > brand text_style > PLAIN. Returns (style, source per key)."""
    bd = brandkit.title_defaults(b)
    style, src = {}, {}
    for k in ("color", "stroke", "stroke_color", "box", "font", "fontfile"):
        v = getattr(a, k)
        if v is not None:
            style[k], src[k] = v, "argument"
        elif k in bd and not (k == "fontfile" and a.font is not None):
            style[k], src[k] = bd[k], "brand"
        else:
            style[k], src[k] = PLAIN[k], "default"
    if style["fontfile"] and not Path(style["fontfile"]).is_file():
        die(f"font file not found: {style['fontfile']}")
    return style, src


def ff_color(hexs: str, alpha: float = 1.0) -> str:
    h = hexs.lstrip("#")
    return f"0x{h}@{alpha:.2f}" if len(h) == 6 else "white"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--width", type=int, default=1000)
    ap.add_argument("--height", type=int, default=260)
    ap.add_argument("--duration", type=float, default=2.0)
    ap.add_argument("--anim", default="pop", choices=["pop", "slide", "fade", "punch", "type"])
    ap.add_argument("--size", type=int, default=110)
    ap.add_argument("--color", default=None, help="text colour (default: brand text_style.color, else #FFFFFF)")
    ap.add_argument("--stroke", type=int, default=None, help="outline px (default: brand, else 6)")
    ap.add_argument("--stroke-color", default=None, help="outline colour (default: brand, else #000000)")
    ap.add_argument("--box", default=None, help="background bar colour, e.g. #2442C9; empty = none (default: brand, else none)")
    ap.add_argument("--font", default=None, help="system font name (default: the brand heading font file, else Sans)")
    ap.add_argument("--fontfile", default=None, help="font file (default: the brand heading font file)")
    ap.add_argument("--no-brand", action="store_true", help="ignore the brand kit (old defaults)")
    ap.add_argument("--fps", type=int, default=30)
    a = ap.parse_args()
    need("ffmpeg")
    try:
        b = None if a.no_brand else brandkit.load()
    except brandkit.BrandError as e:
        die(f"brand kit: {e} (fix brand/brand.json or pass --no-brand)")
    style, style_src = resolve_style(a, b)
    a.color, a.stroke, a.stroke_color, a.box = style["color"], int(style["stroke"]), style["stroke_color"], style["box"]
    a.font, a.fontfile = style["font"], style["fontfile"]
    W, H, D = a.width, a.height, a.duration
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    fade_out = "1"  # global alpha fade-out is applied at the end of the graph
    with tempfile.TemporaryDirectory() as td:
        tf = Path(td) / "t.txt"
        tf.write_text(a.text, encoding="utf-8")
        font = f"fontfile='{Path(a.fontfile).resolve().as_posix()}'" if a.fontfile else f"font='{a.font}'"
        base = (f"drawtext=textfile='{tf.as_posix()}':{font}:fontcolor={ff_color(a.color)}:borderw={a.stroke}"
                f":bordercolor={ff_color(a.stroke_color)}")
        S = a.size
        if a.anim in ("pop", "punch"):
            k = "1.12-0.12*cos(min(t/0.22,1)*PI)" if a.anim == "punch" else "1"
            size = f"{S}*min(1,0.55+0.45*t/0.14)*if(lt(t,0.22),{k},1)" if a.anim == "punch" else f"{S}*min(1,0.55+0.45*t/0.14)"
            text = f"{base}:fontsize='{size}':x=(w-text_w)/2:y=(h-text_h)/2:alpha='min(1,t/0.08)*{fade_out}'"
        elif a.anim == "slide":
            text = f"{base}:fontsize={S}:x=(w-text_w)/2:y='(h-text_h)/2+{H * 0.25:.1f}*max(0,1-t/0.25)^2':alpha='min(1,t/0.2)*{fade_out}'"
        elif a.anim == "fade":
            text = f"{base}:fontsize={S}:x=(w-text_w)/2:y=(h-text_h)/2:alpha='min(1,t/0.3)*{fade_out}'"
        else:  # type: reveal letters left to right with a moving crop
            text = f"{base}:fontsize={S}:x=(w-text_w)/2:y=(h-text_h)/2:alpha='{fade_out}'"
        graph = [f"color=c=black@0.0:s={W}x{H}:r={a.fps}:d={D:.3f},format=rgba[bg]"]
        cur = "bg"
        if a.box:
            graph.append(f"color=c={ff_color(a.box, 0.92)}:s={W}x{H}:r={a.fps}:d={D:.3f},format=rgba[bar]")
            bx = "-W+W*min(1,t/0.18)" if a.anim != "fade" else "0"
            graph.append(f"[bg][bar]overlay=x='{bx}':y=0:format=auto[b1]")
            cur = "b1"
        post = [text]
        if a.anim == "type":
            n = max(1, len(a.text))
            post.append(f"geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,W*min(1,T/{max(0.3, 0.06 * n):.3f})),alpha(X,Y),0)'")
        post.append(f"fade=t=out:st={max(D - 0.2, 0):.3f}:d=0.2:alpha=1,format=yuva420p")
        graph.append(f"[{cur}]{','.join(post)}[out]")
        cmd = ["ffmpeg", "-y", "-v", "error", "-filter_complex", ";".join(graph), "-map", "[out]",
               "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-b:v", "0", "-crf", "30", "-t", f"{D:.3f}", str(out)]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode != 0:
            die("title render failed: " + p.stderr[-1200:])
    ok(graphic=str(out), width=W, height=H, duration=D, style=style, style_from=style_src,
       brand=(b or {}).get("name") if b else None,
       hint="add to plan.overlays: {src, start, end, x, y, width (fraction of frame)}")


if __name__ == "__main__":
    main()
