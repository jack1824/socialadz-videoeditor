#!/usr/bin/env python3
"""Brand kit loader: brand/brand.json -> one validated, resolved brand for every tool, template and prompt.

The user fills ONE file, brand/brand.json (every field: brand/README.md). This module checks it and resolves it:
colour roles ("accent") become hex, font roles ("heading") become {family, file (absolute), weight, licence}, and a
platform's overrides (brand.json "platforms": {"tiktok": {...}}) are merged on top. Tools call load(); with no brand
file (or SF_BRAND=none) load() returns None and every caller keeps its old, brand-free behaviour.

Result JSON follows tools/common.py: {"ok": true, ...} on stdout, {"ok": false, "error": "..."} and exit 1 on errors.

CLI:
  python3 tools/brand.py                          # validate + print the resolved brand
  python3 tools/brand.py --check                  # validate only: errors, warnings
  python3 tools/brand.py --summary [--platform tiktok]       # the short brand note for stage prompts (<= 10 lines)
  python3 tools/brand.py --template-props end-card [--platform reels]  # props a template gets from the brand
  python3 tools/brand.py --file other/brand.json ...           # another brand file (also: SF_BRAND=<path>)

Python:
  import brand; b = brand.load()            # None when there is no brand
  brand.colour(b, "accent"); brand.font(b, "caption")["file"]; brand.summary(b); brand.template_props(b, "end-card")
"""
from __future__ import annotations

import argparse
import copy
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, ok  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
DEFAULT_FILE = REPO / "brand" / "brand.json"
HEX = re.compile(r"^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})$")
COLOUR_ROLES = ("primary", "accent", "text", "background", "caption_highlight")
FONT_ROLES = ("heading", "body", "caption")
FONT_EXT = (".ttf", ".otf")  # what FFmpeg drawtext, libass and Chrome all read
LICENCE_NAMES = re.compile(r"^(OFL|LICEN[CS]E|COPYING|UFL|APACHE)[\w.-]*(\.txt|\.md)?$", re.I)
LOGO_EXT = (".png", ".svg", ".webp")
PLACEMENTS = ("top-left", "top-right", "bottom-left", "bottom-right", "center")
ALIGNS = ("left", "center", "right")
SECONDS_RANGE = (2.0, 6.0)  # end card / lower third length the templates can stretch to

# Defaults for every optional field. A brand file may leave any of these out.
DEFAULTS: dict = {
    "version": 1,
    "placeholder": False,
    "name": "",
    "tagline": "",
    "end_line": "",
    "handle": "",
    "website": "",
    "logo": {"file": "", "placement": "top-right", "max_width": 0.16, "min_px": 96, "opacity": 1.0},
    "colors": {"primary": "#13235A", "accent": "#E8B85A", "text": "#F6E7C6", "background": "#0A1234",
               "caption_highlight": "accent"},
    "fonts": {},
    "tone": {"do": [], "dont": []},
    "cta": {"lines": [], "default": ""},
    "intro_max_seconds": 3,
    "caption_style": {"font": "caption", "size_px": 64, "color": "#FFFFFF", "highlight": "caption_highlight",
                      "outline_color": "#000000", "outline_px": 5, "uppercase": False, "max_lines": 2},
    "text_style": {"font": "heading", "color": "text", "stroke_px": 6, "stroke_color": "#000000", "box": ""},
    "lower_third": {"template": "lower-third", "seconds": 4, "align": "left", "bar": "primary", "accent": "accent",
                    "name_color": "text", "role_color": "accent"},
    "end_card": {"template": "end-card", "seconds": 4, "background": "background", "show_logo": True,
                 "show_tagline": True, "cta": "default"},
    "loudness_lufs": -14,
    "platforms": {},
}


# The placeholder kit's font files (brand/fonts/, OFL). Brand-aware templates fall back to these when there is no
# brand file, so they still render with real font files instead of whatever the system has.
PLACEHOLDER_FONTS = {
    "heading": {"family": "Cinzel", "file": "brand/fonts/cinzel/Cinzel-VariableFont_wght.ttf", "weight": 600},
    "body": {"family": "Montserrat", "file": "brand/fonts/montserrat/Montserrat-Bold.ttf", "weight": 700},
}


def placeholder_fonts() -> dict:
    """{role: {family, file (absolute), weight}} for the placeholder fonts that exist on disk."""
    out = {}
    for role, f in PLACEHOLDER_FONTS.items():
        fp = REPO / f["file"]
        if fp.is_file():
            out[role] = {**f, "file": str(fp)}
    return out


class BrandError(ValueError):
    """brand.json cannot be used; the message says which field and what to do."""


# ---------------------------------------------------------------- loading
def brand_file(path: str | Path | None = None) -> Path | None:
    """The brand file to use: path, else $SF_BRAND, else brand/brand.json. None = no brand
    (SF_BRAND=none/off/0, or the file does not exist)."""
    env = os.environ.get("SF_BRAND", "")
    if path is None and env.strip().lower() in ("none", "off", "0", "false", "no"):
        return None
    p = Path(path or env or DEFAULT_FILE).expanduser()
    if not p.is_absolute():
        p = REPO / p
    return p if p.exists() else None


def _merge(base, over):
    if isinstance(base, dict) and isinstance(over, dict):
        out = dict(base)
        for k, v in over.items():
            out[k] = _merge(base.get(k), v) if k in base else copy.deepcopy(v)
        return out
    return copy.deepcopy(over)


def _hex(v: str) -> str:
    v = v.strip().upper()
    return "#" + "".join(c * 2 for c in v[1:]) if len(v) == 4 else v


def _repo_path(rel: str) -> Path:
    p = Path(rel).expanduser()
    return p if p.is_absolute() else (REPO / p)


def validate(raw: dict, platform: str | None = None) -> tuple[dict, list[str], list[str]]:
    """Check a brand.json object. Returns (resolved brand, errors, warnings); never raises."""
    errors: list[str] = []
    warnings: list[str] = []
    if not isinstance(raw, dict):
        return {}, ["brand.json must be a JSON object"], []
    known = set(DEFAULTS)
    for k in raw:
        if k not in known and not k.startswith("_") and k != "$schema":
            warnings.append(f"unknown field '{k}' is ignored (fields: brand/README.md)")
    b = _merge(DEFAULTS, {k: v for k, v in raw.items() if k in known})
    over = (raw.get("platforms") or {}) if isinstance(raw.get("platforms"), dict) else {}
    if platform:
        base = str(platform).replace("_ad", "")
        for key in (base, str(platform)):
            if isinstance(over.get(key), dict):
                b = _merge(b, {k: v for k, v in over[key].items() if k in known and k != "platforms"})
    b["platforms"] = over

    for k in ("name", "tagline", "end_line", "handle", "website"):
        if not isinstance(b.get(k), str):
            errors.append(f"{k} must be text")
    # limits = the templates' field limits (end-card, lower-third, magic-school), so brand text always fits them
    for k, mx in (("name", 30), ("tagline", 48), ("end_line", 32), ("handle", 30)):
        if isinstance(b.get(k), str) and len(b[k]) > mx:
            errors.append(f"{k} is {len(b[k])} characters; keep it to {mx} so it fits the templates")
    if not str(b.get("name") or "").strip():
        errors.append("name is required (the brand or channel name)")

    # colours: hex, or the name of another colour role (one level)
    cols = b.get("colors") if isinstance(b.get("colors"), dict) else {}
    resolved: dict = {}
    for role, v in cols.items():
        if isinstance(v, str) and HEX.match(v.strip()):
            resolved[role] = _hex(v)
    for role, v in cols.items():
        if role in resolved:
            continue
        if isinstance(v, str) and v in resolved:
            resolved[role] = resolved[v]
        else:
            errors.append(f"colors.{role} must be a colour like #E8B85A or another colour's name, got {v!r}")
    for role in COLOUR_ROLES:
        if role not in resolved and role in cols:
            continue
        resolved.setdefault(role, _hex(DEFAULTS["colors"]["accent"]) if role == "caption_highlight" else
                            _hex(DEFAULTS["colors"].get(role, "#FFFFFF")))
    b["colors"] = resolved

    # fonts: role -> {family, file, weight, licence}; file must be a .ttf/.otf with a licence file next to it
    fonts = b.get("fonts") if isinstance(b.get("fonts"), dict) else {}
    rf: dict = {}
    for role, f in fonts.items():
        if not isinstance(f, dict):
            errors.append(f"fonts.{role} must be an object with family, file, weight, licence")
            continue
        fam = str(f.get("family") or "").strip()
        file = str(f.get("file") or "").strip()
        if not fam or not file:
            errors.append(f"fonts.{role} needs a family and a file")
            continue
        fp = _repo_path(file)
        if fp.suffix.lower() not in FONT_EXT:
            errors.append(f"fonts.{role}.file must be a .ttf or .otf file (FFmpeg, captions and templates read those): {file}")
            continue
        if not fp.is_file():
            errors.append(f"fonts.{role}.file not found: {file}")
            continue
        lic = str(f.get("licence") or "").strip()
        lp = _repo_path(lic) if lic else None
        if lp is None:  # look next to the font
            cands = [x for x in fp.parent.iterdir() if x.is_file() and LICENCE_NAMES.match(x.name)]
            lp = cands[0] if cands else None
        if lp is None or not lp.is_file():
            errors.append(f"fonts.{role}: no licence file next to {file} (add OFL.txt or LICENSE; only fonts whose "
                          "licence allows embedding may be used)")
            continue
        try:
            weight = int(f.get("weight") or 400)
        except (TypeError, ValueError):
            errors.append(f"fonts.{role}.weight must be a number like 400 or 700")
            continue
        rf[role] = {"family": fam, "file": str(fp), "rel": os.path.relpath(fp, REPO), "weight": weight,
                    "licence": str(lp), "licence_rel": os.path.relpath(lp, REPO)}
    for role in FONT_ROLES:  # body falls back to heading, caption to body
        if role not in rf:
            fb = {"body": "heading", "caption": "body", "heading": "body"}[role]
            if fb in rf:
                rf[role] = {**rf[fb], "fallback_of": fb}
            elif fonts:
                warnings.append(f"fonts.{role} is not set: tools use their own default font")
    b["fonts"] = rf

    # logo: optional; png/svg/webp inside the repo (brand/logo/ is the place)
    logo = b.get("logo") if isinstance(b.get("logo"), dict) else {}
    lf = str(logo.get("file") or "").strip()
    if lf:
        lpth = _repo_path(lf)
        if lpth.suffix.lower() not in LOGO_EXT:
            errors.append(f"logo.file must be .png, .svg or .webp (transparent background): {lf}")
        elif not lpth.is_file():
            errors.append(f"logo.file not found: {lf}")
        else:
            logo["path"] = str(lpth)
            logo["rel"] = os.path.relpath(lpth, REPO)
    if logo.get("placement") not in PLACEMENTS:
        errors.append(f"logo.placement must be one of {', '.join(PLACEMENTS)}")
    for k, lo, hi in (("max_width", 0.04, 0.5), ("opacity", 0.1, 1.0)):
        try:
            if not lo <= float(logo.get(k)) <= hi:
                errors.append(f"logo.{k} must be between {lo} and {hi}")
        except (TypeError, ValueError):
            errors.append(f"logo.{k} must be a number")
    b["logo"] = logo

    tone = b.get("tone") if isinstance(b.get("tone"), dict) else {}
    for k in ("do", "dont"):
        if not isinstance(tone.get(k), list) or not all(isinstance(x, str) for x in tone.get(k) or []):
            errors.append(f"tone.{k} must be a list of short sentences")
    cta = b.get("cta") if isinstance(b.get("cta"), dict) else {}
    lines = cta.get("lines")
    if not isinstance(lines, list) or not all(isinstance(x, str) and x.strip() for x in lines or []):
        errors.append("cta.lines must be a list of call-to-action lines")
        lines = []
    for x in lines:
        if len(x) > 32:
            errors.append(f"cta line '{x[:20]}...' is {len(x)} characters; keep CTA lines to 32 (the end card button)")
    d = cta.get("default")
    if d and not isinstance(d, str):
        errors.append("cta.default must be text")
    cta["resolved"] = (d if isinstance(d, str) and d.strip() else (lines[0] if lines else b.get("end_line") or ""))
    b["cta"] = cta

    try:
        ims = float(b.get("intro_max_seconds"))
        if not 0 < ims <= 15:
            errors.append("intro_max_seconds must be between 0 and 15")
    except (TypeError, ValueError):
        errors.append("intro_max_seconds must be a number of seconds")
    try:
        lufs = float(b.get("loudness_lufs"))
        if not -24 <= lufs <= -9:
            errors.append("loudness_lufs must be between -24 and -9 (platforms play about -14)")
    except (TypeError, ValueError):
        errors.append("loudness_lufs must be a number")

    def colour_ref(where: str, v, allow_empty=False):
        if allow_empty and (v is None or v == ""):
            return ""
        if isinstance(v, str) and HEX.match(v.strip()):
            return _hex(v)
        if isinstance(v, str) and v in resolved:
            return resolved[v]
        errors.append(f"{where} must be a colour (#RRGGBB) or a colour name from colors, got {v!r}")
        return None

    def font_ref(where: str, v):
        if v in rf:
            return v
        if v in FONT_ROLES and not rf:
            return v  # no fonts at all: tools use their defaults
        errors.append(f"{where} must name a font role ({', '.join(FONT_ROLES)}), got {v!r}")
        return None

    cs = b.get("caption_style") if isinstance(b.get("caption_style"), dict) else {}
    font_ref("caption_style.font", cs.get("font"))
    for k in ("color", "highlight", "outline_color"):
        cs[f"{k}_hex"] = colour_ref(f"caption_style.{k}", cs.get(k))
    for k, lo, hi in (("size_px", 24, 160), ("outline_px", 0, 20), ("max_lines", 1, 3)):
        try:
            if not lo <= float(cs.get(k)) <= hi:
                errors.append(f"caption_style.{k} must be between {lo} and {hi}")
        except (TypeError, ValueError):
            errors.append(f"caption_style.{k} must be a number")
    b["caption_style"] = cs
    ts = b.get("text_style") if isinstance(b.get("text_style"), dict) else {}
    font_ref("text_style.font", ts.get("font"))
    ts["color_hex"] = colour_ref("text_style.color", ts.get("color"))
    ts["stroke_color_hex"] = colour_ref("text_style.stroke_color", ts.get("stroke_color"))
    ts["box_hex"] = colour_ref("text_style.box", ts.get("box"), allow_empty=True)
    b["text_style"] = ts
    lt = b.get("lower_third") if isinstance(b.get("lower_third"), dict) else {}
    for k in ("bar", "accent", "name_color", "role_color"):
        lt[f"{k}_hex"] = colour_ref(f"lower_third.{k}", lt.get(k))
    if lt.get("align") not in ALIGNS:
        errors.append(f"lower_third.align must be one of {', '.join(ALIGNS)}")
    ec = b.get("end_card") if isinstance(b.get("end_card"), dict) else {}
    ec["background_hex"] = colour_ref("end_card.background", ec.get("background"))
    c = ec.get("cta")
    ec["cta_text"] = cta["resolved"] if c in (None, "", "default") else (lines[int(c)] if isinstance(c, int) and 0 <= c < len(lines) else str(c))
    for blk, name in ((lt, "lower_third"), (ec, "end_card")):
        try:
            if not SECONDS_RANGE[0] <= float(blk.get("seconds")) <= SECONDS_RANGE[1]:
                errors.append(f"{name}.seconds must be between {SECONDS_RANGE[0]:g} and {SECONDS_RANGE[1]:g}")
        except (TypeError, ValueError):
            errors.append(f"{name}.seconds must be a number")
    b["lower_third"], b["end_card"] = lt, ec
    if platform:
        b["platform"] = str(platform)
    return b, errors, warnings


def load(path: str | Path | None = None, platform: str | None = None, strict: bool = True) -> dict | None:
    """The resolved brand, or None when there is no brand file. strict: raise BrandError on errors."""
    p = brand_file(path)
    if p is None:
        if path is not None:
            raise BrandError(f"brand file not found: {path}")
        return None
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        raise BrandError(f"{p} is not valid JSON: {e}") from e
    b, errors, warnings = validate(raw, platform)
    b["_file"] = str(p)
    b["_warnings"] = warnings
    if errors and strict:
        raise BrandError(f"{os.path.relpath(p, REPO)}: " + "; ".join(errors))
    b["_errors"] = errors
    return b


# ---------------------------------------------------------------- accessors
def colour(b: dict | None, role: str, default: str | None = None) -> str | None:
    """Hex for a colour role (or a hex passed through); default when there is no brand or no such role."""
    if isinstance(role, str) and HEX.match(role):
        return _hex(role)
    if not b:
        return default
    return (b.get("colors") or {}).get(role, default)


def font(b: dict | None, role: str) -> dict | None:
    """{family, file (absolute), rel, weight, licence} of a font role, or None."""
    if not b:
        return None
    return (b.get("fonts") or {}).get(role)


def summary(b: dict | None, max_lines: int = 10) -> str:
    """Short brand note for stage prompts (T10: 'a 10-line brand summary'). Empty without a brand."""
    if not b:
        return ""
    c = b["colors"]
    f = b.get("fonts") or {}
    if b.get("placeholder"):
        # The repo ships a placeholder kit until the user fills brand/brand.json (user decision Q4). Its fonts and
        # colours are harmless defaults; its name, CTA and end card would brand a client's video, so they stay out.
        c = b["colors"]
        return ("Brand kit: PLACEHOLDER (the user has not filled brand/brand.json yet). Use its fonts and colours only as "
                "neutral defaults for captions and titles; do NOT add a brand name, logo, end card, lower third or brand "
                "CTA unless the brief asks for one.\n"
                f"Default colours: text {c.get('text')}, accent {c.get('accent')}, caption highlight {c.get('caption_highlight')}")
    lines = [f"Brand: {b['name']}" + (f" - \"{b['tagline']}\"" if b.get("tagline") else "") +
             (f" ({b['handle']})" if b.get("handle") else ""),
             f"Colours: primary {c.get('primary')}, accent {c.get('accent')}, text {c.get('text')}, "
             f"background {c.get('background')}, caption highlight {c.get('caption_highlight')}"]
    if f:
        lines.append("Fonts: " + ", ".join(f"{r} {v['family']} {v['weight']}" for r, v in f.items()))
    if b["tone"].get("do"):
        lines.append("Tone, do: " + "; ".join(b["tone"]["do"]))
    if b["tone"].get("dont"):
        lines.append("Tone, don't: " + "; ".join(b["tone"]["dont"]))
    if b["cta"].get("lines"):
        lines.append(f"CTA (default first): {b['cta']['resolved']}" +
                     "".join(f" | {x}" for x in b["cta"]["lines"] if x != b["cta"]["resolved"]))
    lines.append(f"Intro / branding before the hook: at most {float(b['intro_max_seconds']):g} s")
    lines.append(f"End card: templates/{b['end_card'].get('template')} ({float(b['end_card'].get('seconds')):g} s); "
                 f"lower third: templates/{b['lower_third'].get('template')}")
    lines.append("Logo: " + (b["logo"].get("rel") or "none yet (end card shows the name's first letter)"))
    lines.append("Captions, titles and templates take these by default: tools/brand.py (brand-kit skill)")
    return "\n".join(lines[:max_lines])


def template_props(b: dict | None, template_id: str) -> dict:
    """Default props a brand-aware template gets (render_template.py merges the job's own props over them).
    Font files are absolute paths here; the renderer copies them into the template copy."""
    if not b:
        return {}
    c = b["colors"]
    f = b.get("fonts") or {}
    common = {"accent": c["accent"], "primary": c["primary"], "text_color": c["text"],
              "background": c["background"]}
    fonts = {r: {"file": v["file"], "family": v["family"], "weight": v["weight"]} for r, v in f.items()}
    if template_id == "end-card":
        ec = b["end_card"]
        return {**common, "name": b["name"], "tagline": b["tagline"] if ec.get("show_tagline", True) else "",
                "cta": ec.get("cta_text") or b["cta"]["resolved"], "handle": b.get("handle") or "",
                "background": ec.get("background_hex") or c["background"], "seconds": float(ec.get("seconds") or 4),
                "_fonts": fonts, "_logo": b["logo"].get("path") if ec.get("show_logo", True) else None}
    if template_id == "lower-third":
        lt = b["lower_third"]
        return {**common, "name": b["name"], "role": b.get("handle") or b.get("tagline") or "",
                "align": lt.get("align", "left"), "bar": lt.get("bar_hex") or c["primary"],
                "accent": lt.get("accent_hex") or c["accent"], "name_color": lt.get("name_color_hex") or c["text"],
                "role_color": lt.get("role_color_hex") or c["accent"], "seconds": float(lt.get("seconds") or 4),
                "_fonts": fonts, "_logo": None}
    if template_id == "magic-school":
        return {"title": b["name"], "tagline": b["tagline"], "end_line": b["end_line"] or b["cta"]["resolved"],
                "accent": c["accent"]}
    return {}


def title_defaults(b: dict | None) -> dict:
    """make_title.py defaults from text_style: color, stroke, stroke_color, box, fontfile. {} without a brand."""
    if not b:
        return {}
    ts = b["text_style"]
    f = font(b, ts.get("font")) or {}
    out = {"color": ts.get("color_hex"), "stroke": int(ts.get("stroke_px") or 0),
           "stroke_color": ts.get("stroke_color_hex"), "box": ts.get("box_hex") or "", "fontfile": f.get("file", "")}
    return {k: v for k, v in out.items() if v is not None}


def caption_defaults(b: dict | None, height: int = 1920) -> dict:
    """make_captions.py --style keys from caption_style: font (family name for libass), fontfile (the file; libass
    finds it through fontsdir), size (fraction of the frame height, as make_captions expects; size_px is for a
    1920-high 9:16 frame), primary, highlight, outline_color, outline, uppercase, max_lines. {} without a brand.
    Explicit plan.captions.style values must win over these (the make_captions follow-up merges them underneath)."""
    if not b:
        return {}
    cs = b["caption_style"]
    f = font(b, cs.get("font")) or {}
    out = {"font": f.get("family"), "fontfile": f.get("file"), "size": round(float(cs.get("size_px") or 64) / 1920, 4),
           "primary": cs.get("color_hex"), "highlight": cs.get("highlight_hex"), "outline_color": cs.get("outline_color_hex"),
           "outline": int(cs.get("outline_px") or 0), "uppercase": bool(cs.get("uppercase")),
           "max_lines": int(cs.get("max_lines") or 2)}
    return {k: v for k, v in out.items() if v is not None}


def public(b: dict | None) -> dict | None:
    """The resolved brand without private keys (for JSON output)."""
    if b is None:
        return None
    return {k: v for k, v in b.items() if not k.startswith("_")}


# ---------------------------------------------------------------- CLI
def main():
    ap = argparse.ArgumentParser(description="Load and check the brand kit (brand/brand.json).")
    ap.add_argument("--file", help="brand file (default: $SF_BRAND or brand/brand.json)")
    ap.add_argument("--platform", help="merge this platform's overrides (reels, shorts, tiktok, ...)")
    ap.add_argument("--check", action="store_true", help="validate only")
    ap.add_argument("--summary", action="store_true", help="print the short brand note for prompts")
    ap.add_argument("--template-props", metavar="TEMPLATE", help="props a brand-aware template gets")
    a = ap.parse_args()
    p = brand_file(a.file)
    if p is None:
        if a.file:
            die(f"brand file not found: {a.file}")
        ok(brand=None, note="no brand file (brand/brand.json missing or SF_BRAND=none): tools use their defaults")
        return
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        die(f"{p} is not valid JSON: {e}")
    b, errors, warnings = validate(raw, a.platform)
    if errors:
        print(json.dumps({"ok": False, "error": "brand.json has problems: " + "; ".join(errors), "errors": errors,
                          "warnings": warnings, "file": str(p)}, indent=2))
        sys.exit(1)
    if a.check:
        ok(file=str(p), errors=[], warnings=warnings)
    elif a.summary:
        ok(file=str(p), summary=summary(b), warnings=warnings)
    elif a.template_props:
        ok(file=str(p), template=a.template_props, props=template_props(b, a.template_props), warnings=warnings)
    else:
        ok(file=str(p), brand=public(b), warnings=warnings)


if __name__ == "__main__":
    main()
