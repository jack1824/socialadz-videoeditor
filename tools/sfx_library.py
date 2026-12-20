#!/usr/bin/env python3
"""StyleForge sound library: CC0 sound effects in library/sfx, the user's own music in library/music, and a
per-job rights record (<job>/rights.json).

Jobs pick sounds from here; they never synthesise or download sounds (tools/make_sfx.py is a dev fallback only).

Usage:
  python3 tools/sfx_library.py --list [--category whoosh]
  python3 tools/sfx_library.py --copy whoosh-classic,hit-metal-clang,riser:2 --job JOB   # -> JOB/work/sfx + rights.json
  python3 tools/sfx_library.py --music-list
  python3 tools/sfx_library.py --music library/music/track.mp3 --job JOB                # needs track.licence.json
  python3 tools/sfx_library.py --check-rights --job JOB [--strict]                      # music/SFX rights before export
  python3 tools/sfx_library.py --build                                                   # dev: rebuild library/sfx

`--copy` takes names from --list, or CATEGORY / CATEGORY:N to take the next N variants of a category the job has not
used yet (rotation). Each result has `src` (the plan path, e.g. work/sfx/whoosh-classic.wav) and a `suggested_gain_db`
that puts the sound --under-db (default 9) dB below the clip-audio bed.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, loudness_lufs, need, ok  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
LIB = ROOT / "library" / "sfx"
MUSIC = ROOT / "library" / "music"
INDEX = LIB / "index.json"
CATEGORIES = {
    "whoosh": "air movement for cuts, slides, whips, zooms and text flying in",
    "hit": "impacts, booms, clangs and stings for drops, reveals, slams and punch-ins",
    "riser": "build-ups and swells that end on a drop or reveal",
    "pop": "small soft pops for text, stickers, emoji and graphics appearing",
    "click": "clicks and ticks for UI, cursor, counters, list items and checkmarks",
    "ding": "bells, chimes and confirmations for success, numbers, prices and the CTA",
    "glitch": "digital glitches, tape and scratch effects for glitch/pixelize transitions and 'wait' moments",
    "paper": "paper flips and page turns for cards, photos and collage moves",
    "ambience": "room tone to fill gaps under cuts and silent photos (loop or trim; keep very low)",
}
MAIN_CATEGORIES = ("whoosh", "hit", "riser", "pop", "click")
BUILT = "2026-12-16"
LICENCE_CHECK = "2026-12-16: the source page shows CC0 (Freesound 'Creative Commons 0'; Kenney pack page 'CC0')"
CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/"
FORBIDDEN_SOURCES = ("mixkit", "sonniss", "pixabay", "epidemic", "artlist", "youtube.com/audiolibrary")


def now() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


# ---------------------------------------------------------------- library index
def load_index() -> dict:
    if not INDEX.exists():
        die(f"{INDEX} missing - run tools/sfx_library.py --build")
    return json.loads(INDEX.read_text())


def by_name(index: dict) -> dict:
    return {s["name"]: s for s in index["sounds"]}


def cmd_list(index: dict, category: str | None):
    sounds = index["sounds"]
    if category:
        if category not in CATEGORIES:
            die(f"unknown category '{category}'. Categories: {', '.join(CATEGORIES)}")
        sounds = [s for s in sounds if s["category"] == category]
    counts = {c: sum(1 for s in index["sounds"] if s["category"] == c) for c in CATEGORIES}
    ok(categories={c: {"count": counts[c], "use_for": CATEGORIES[c], "default": index.get("defaults", {}).get(c)}
                   for c in CATEGORIES if counts[c] and (not category or c == category)},
       sounds=[{"name": s["name"], "category": s["category"], "duration": s["duration"],
                "lufs_m_max": s["loudness"]["lufs_m_max"], "licence": s["licence"], "what": s.get("what", "")}
               for s in sounds])


# ---------------------------------------------------------------- job rights record
def rights_path(job: Path) -> Path:
    return job / "rights.json"


def read_rights(job: Path) -> dict:
    p = rights_path(job)
    if p.exists():
        try:
            d = json.loads(p.read_text())
            if isinstance(d, dict) and isinstance(d.get("items"), list):
                return d
        except json.JSONDecodeError:
            pass
    return {"version": 1, "job": job.name, "items": []}


def upsert_right(rights: dict, item: dict):
    """One entry per (kind, file): re-copying a sound updates its entry instead of adding a duplicate."""
    for i, it in enumerate(rights["items"]):
        if it.get("kind") == item["kind"] and it.get("file") == item["file"]:
            item["added"] = it.get("added", item["added"])
            rights["items"][i] = item
            return
    rights["items"].append(item)


def write_rights(job: Path, rights: dict):
    rights_path(job).write_text(json.dumps(rights, indent=2) + "\n")


# ---------------------------------------------------------------- --copy
def bed_lufs(job: Path, override: float | None) -> tuple[float, str]:
    if override is not None:
        return override, "given (--bed-lufs)"
    asm = job / "work" / "assembled.mp4"
    plan = read_json(job / "plan" / "edit_plan.json") or {}
    au = plan.get("audio") or {}
    if asm.exists() and au.get("keep_clip_audio", True):
        m = loudness_lufs(asm)
        if m is not None and m > -60:
            g = float(au.get("clip_audio_gain_db", 0))
            return round(m + g, 1), f"measured work/assembled.mp4 ({m:.1f} LUFS) + clip_audio_gain_db ({g:+g})"
    return -16.0, "assumed -16 LUFS (no assembled clip audio to measure; pass --bed-lufs)"


def suggested_gain(s: dict, bed: float, under: float) -> float:
    want = bed - under - float(s["loudness"]["lufs_m_max"])
    ceiling = -1.0 - float(s["loudness"]["peak_dbfs"])  # never push a sound's own peak above -1 dBFS
    return round(max(-30.0, min(want, ceiling, 6.0)), 1)


def resolve_tokens(tokens: list[str], index: dict, used: set[str]) -> list[dict]:
    names = by_name(index)
    picked: list[dict] = []
    for tok in tokens:
        tok = tok.strip()
        if not tok:
            continue
        m = re.fullmatch(r"([a-z]+)(?::(\d+))?", tok)
        if tok in names:
            picked.append(names[tok])
        elif m and m[1] in CATEGORIES:
            n = int(m[2] or 1)
            pool = [s for s in index["sounds"] if s["category"] == m[1]]
            default = index.get("defaults", {}).get(m[1])
            pool.sort(key=lambda s: (s["name"] in used or s in picked, s["name"] != default))
            if not pool:
                die(f"no sounds in category '{m[1]}'")
            picked += pool[:n]
        else:
            close = [k for k in names if tok.split(":")[0] in k][:6]
            die(f"unknown sound '{tok}'" + (f"; did you mean {', '.join(close)}?" if close else "; see --list"))
    seen, out = set(), []
    for s in picked:
        if s["name"] not in seen:
            seen.add(s["name"])
            out.append(s)
    return out


def cmd_copy(index: dict, tokens: list[str], job: Path, under: float, bed_override: float | None):
    if not job.is_dir():
        die(f"job folder not found: {job}")
    rights = read_rights(job)
    used = {it.get("name") for it in rights["items"] if it.get("kind") == "sfx"}
    sounds = resolve_tokens(tokens, index, used)
    dest = job / "work" / "sfx"
    dest.mkdir(parents=True, exist_ok=True)
    bed, how = bed_lufs(job, bed_override)
    out = []
    for s in sounds:
        src = LIB / s["file"]
        if not src.exists():
            die(f"library file missing: {src}")
        target = dest / f"{s['name']}.wav"
        shutil.copyfile(src, target)
        rel = target.relative_to(job).as_posix()
        upsert_right(rights, {
            "kind": "sfx", "name": s["name"], "file": rel, "library_file": f"library/sfx/{s['file']}",
            "licence": s["licence"], "licence_url": s["licence_url"], "author": s["author"], "source": s["source"],
            "commercial_use": True, "ads": True, "attribution_required": False, "added": now()})
        out.append({"name": s["name"], "category": s["category"], "src": rel, "duration": s["duration"],
                    "suggested_gain_db": suggested_gain(s, bed, under)})
    write_rights(job, rights)
    ok(copied=out, rights=str(rights_path(job)), bed_lufs=bed, bed_from=how, under_db=under,
       note="Put each in plan.sfx as {src, start, gain_db}; output-time seconds from work/timeline.json.")


# ---------------------------------------------------------------- music (user's own tracks only)
MUSIC_EXT = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".aiff", ".aif"}
SIDECAR_REQUIRED = ("source", "licence", "allowed_uses", "proof")


def read_json(p: Path):
    try:
        return json.loads(Path(p).read_text())
    except (OSError, json.JSONDecodeError):
        return None


def sidecar_for(track: Path) -> Path | None:
    for c in (track.with_name(track.stem + ".licence.json"), track.with_name(track.name + ".licence.json")):
        if c.exists():
            return c
    return None


def check_sidecar(sc: dict | None) -> list[str]:
    if not isinstance(sc, dict):
        return ["the sidecar is not valid JSON"]
    errs = [f"missing '{k}'" for k in SIDECAR_REQUIRED if k not in sc]
    au = sc.get("allowed_uses")
    if "allowed_uses" in sc and not (isinstance(au, dict) and isinstance(au.get("ads"), bool)):
        errs.append("'allowed_uses.ads' must be true or false")
    if "licence" in sc and not str(sc.get("licence") or "").strip():
        errs.append("'licence' is empty")
    return errs


def proof_exists(sc: dict, base: Path) -> bool:
    p = str(sc.get("proof") or "").strip()
    if not p or p.lower() in ("self", "self-made", "own recording", "composed by me"):
        return bool(p)
    q = Path(p)
    return (q if q.is_absolute() else base / q).exists() or (ROOT / q).exists()


def music_list():
    tracks = sorted(p for p in MUSIC.rglob("*") if p.suffix.lower() in MUSIC_EXT and p.is_file()) if MUSIC.exists() else []
    out = []
    for t in tracks:
        scp = sidecar_for(t)
        sc = read_json(scp) if scp else None
        errs = check_sidecar(sc) if scp else ["no sidecar"]
        out.append({"track": t.relative_to(ROOT).as_posix(), "sidecar": scp.relative_to(ROOT).as_posix() if scp else None,
                    "usable": not errs, "ads": bool(sc and (sc.get("allowed_uses") or {}).get("ads") is True),
                    "licence": (sc or {}).get("licence"), "problems": errs})
    ok(tracks=out, note="Music comes only from the user's own tracks with a licence sidecar (library/music/README.md). "
                        "Never download music.")


def music_entry(track_in_job: str, origin: Path, scp: Path, sc: dict) -> dict:
    au = sc.get("allowed_uses") or {}
    return {"kind": "music", "name": sc.get("title") or origin.stem, "file": track_in_job,
            "origin": rel_to_root(origin), "sidecar": rel_to_root(scp),
            "title": sc.get("title"), "artist": sc.get("artist"), "source": sc.get("source"), "licence": sc.get("licence"),
            "licence_url": sc.get("licence_url"), "owner": sc.get("owner"), "allowed_uses": au, "ads": au.get("ads") is True,
            "platforms": sc.get("platforms"), "expires": sc.get("expires"), "attribution": sc.get("attribution"),
            "proof": sc.get("proof"), "proof_found": proof_exists(sc, scp.parent), "added": now()}


def rel_to_root(p: Path) -> str:
    try:
        return p.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(p)


def cmd_music(track: Path, job: Path):
    if not job.is_dir():
        die(f"job folder not found: {job}")
    if not track.exists() and not track.is_absolute():
        for base in (job, ROOT):
            if (base / track).exists():
                track = base / track
                break
    if not track.exists():
        die(f"track not found: {track}")
    if any(k in str(track).lower() for k in FORBIDDEN_SOURCES):
        die("this looks like a stock/platform library file; only the user's own licensed tracks may be used")
    scp = sidecar_for(track)
    if not scp:
        die(f"no licence sidecar for {track.name}: add {track.stem}.licence.json next to it (format: library/music/README.md)")
    sc = read_json(scp)
    errs = check_sidecar(sc)
    if errs:
        die(f"licence sidecar {scp.name} is incomplete: {'; '.join(errs)} (format: library/music/README.md)")
    job_r = job.resolve()
    if job_r in track.resolve().parents:
        dest = track.resolve()
    else:
        dest = job_r / "work" / "music" / track.name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(track, dest)
        shutil.copyfile(scp, dest.with_name(dest.stem + ".licence.json"))
    rel = dest.relative_to(job_r).as_posix()
    rights = read_rights(job)
    item = music_entry(rel, track, scp, sc)
    upsert_right(rights, item)
    write_rights(job, rights)
    ok(music=rel, ads=item["ads"], licence=item["licence"], proof_found=item["proof_found"], rights=str(rights_path(job)),
       note="Set plan.audio.music to `music`.")


# ---------------------------------------------------------------- --check-rights
def check_rights(job: Path) -> dict:
    jobj = read_json(job / "job.json") or {}
    is_ad = bool((jobj.get("options") or {}).get("ad"))
    plan = read_json(job / "plan" / "edit_plan.json") or {}
    rights = read_rights(job)
    items = rights["items"]
    warnings: list[str] = []
    blocked, reasons = False, []

    def find(kind: str, f: str):
        return next((it for it in items if it.get("kind") == kind and it.get("file") == f), None)

    music = (plan.get("audio") or {}).get("music")
    music_info = None
    if music:
        mp = Path(music) if Path(music).is_absolute() else job / music
        rec = find("music", music)
        if rec is None and mp.exists():
            scp = sidecar_for(mp)
            sc = read_json(scp) if scp else None
            if scp and not check_sidecar(sc):
                rec = music_entry(music, mp, scp, sc)
                warnings.append(f"Music '{music}' has a licence sidecar but no rights.json entry; "
                                f"run sfx_library.py --music {music} --job <job> to record it.")
        music_info = {"file": music, "recorded": rec is not None, "ads": bool(rec and rec.get("ads"))}
        if rec is None:
            msg = (f"Music '{music}' has no licence record: add {Path(music).stem}.licence.json next to the track "
                   "(source, licence, allowed uses incl. ads, proof; see library/music/README.md).")
            if is_ad:
                blocked = True
                reasons.append("This job is an ad and its music has no licence record. " + msg)
            else:
                warnings.append(msg)
        else:
            if is_ad and not rec.get("ads"):
                blocked = True
                reasons.append(f"This job is an ad, but the licence for music '{music}' does not allow ads "
                               "(allowed_uses.ads is false). Use another track or a licence that covers ads.")
            if not rec.get("proof_found"):
                warnings.append(f"Music '{music}': proof of licence ('{rec.get('proof')}') was not found.")
            exp = rec.get("expires")
            if exp and str(exp) < dt.date.today().isoformat():
                warnings.append(f"Music '{music}': the licence expired on {exp}.")
                if is_ad:
                    blocked = True
                    reasons.append(f"The licence for music '{music}' expired on {exp}.")
    sfx_out = []
    for s in plan.get("sfx") or []:
        src = s.get("src", "")
        rec = find("sfx", src)
        sfx_out.append({"src": src, "recorded": rec is not None, "licence": rec and rec.get("licence")})
        if rec is None:
            warnings.append(f"SFX '{src}' is not from the library (no rights.json entry); check its licence "
                            "or replace it with a library sound (sfx_library.py --copy).")
    vo = (plan.get("audio") or {}).get("voiceover") or {}
    vo_info = None
    if vo.get("src"):
        vo_info = {"src": vo["src"], "draft": bool(vo.get("draft"))}
    if vo.get("src") and vo.get("draft"):  # a Kokoro draft voice (tools/draft_vo.py) is for timing, not publishing
        if is_ad and not (jobj.get("options") or {}).get("allow_draft_voice"):
            blocked = True
            reasons.append(f"This job is an ad and its voice-over '{vo['src']}' is still the DRAFT voice (Kokoro). "
                           "Replace it with the real recording (audio.voiceover.src, draft false), or confirm in the "
                           "studio that the draft voice may be exported.")
        else:
            warnings.append(f"Voice-over '{vo['src']}' is a DRAFT voice (Kokoro): replace it with a real recording "
                            "before publishing.")
    msg = " ".join(reasons) if blocked else ("Rights OK." if not warnings else "Rights OK with warnings.")
    return {"ad": is_ad, "blocked": blocked, "message": msg, "warnings": warnings, "music": music_info, "sfx": sfx_out,
            "voiceover": vo_info}


# ---------------------------------------------------------------- --build (dev only)
SE = ROOT / ".claude" / "skills" / "sound-effects" / "sfx"
GE = ROOT / "vendor" / "ghost-editor" / "library" / "sfx"
# (kit, source file, category, library name, what). kit: "se" = .claude/skills/sound-effects/sfx, "ge" = ghost-editor.
SELECTION = [
    ("se", "kit/whoosh.ogg", "whoosh", "whoosh-classic", "medium air whoosh"),
    ("se", "whoosh/fs830856.ogg", "whoosh", "whoosh-short-air", "short airy whoosh"),
    ("se", "whoosh/fs810485.ogg", "whoosh", "whoosh-medium", "medium whoosh"),
    ("se", "whoosh/fs393811.ogg", "whoosh", "whoosh-tiny", "very short whoosh"),
    ("se", "whoosh/fs-127197-fast-simple-chop-5-aif.ogg", "whoosh", "whoosh-fast-chop", "fast chop whoosh"),
    ("se", "whoosh/fs-683101-quick-woosh.ogg", "whoosh", "whoosh-quick", "quick whoosh"),
    ("se", "whoosh/fs-169867-swoosh.ogg", "whoosh", "whoosh-swoosh-long", "long swoosh"),
    ("se", "transition/fs-702773-swipe-wav.ogg", "whoosh", "whoosh-swipe", "swipe"),
    ("se", "transition/fs-786514-swoosh-v2.ogg", "whoosh", "whoosh-snap", "short snappy swoosh"),
    ("se", "transition/fs-816262-broomstick-whoosh-3-quiet-okm1.ogg", "whoosh", "whoosh-soft", "soft quiet whoosh"),
    ("se", "transition/fs-683096-woosh.ogg", "whoosh", "whoosh-woosh", "woosh"),
    ("ge", "cc0-whoosh-reverse.wav", "whoosh", "whoosh-reverse", "backwards whoosh that peaks into the cut (~0.5 s)"),
    ("ge", "cc0-cartoon-zip.wav", "whoosh", "whoosh-zip", "quick cartoon zip (playful)"),
    ("se", "kit/impact.ogg", "hit", "hit-soft", "soft impact"),
    ("se", "impact/fs524817.ogg", "hit", "hit-thud", "thud"),
    ("se", "impact/fs745291.ogg", "hit", "hit-tight", "short tight hit"),
    ("se", "impact/fs-177242-cinematic-impact.ogg", "hit", "hit-cinematic", "cinematic impact with a long tail"),
    ("se", "impact/fs-222517-dramatic-hit.ogg", "hit", "hit-dramatic", "dramatic hit"),
    ("se", "impact/fs-347561-micheal-bay-hit.ogg", "hit", "hit-blockbuster", "big blockbuster-style hit"),
    ("se", "impact/kenney-impact-impactpunch-heavy-000.ogg", "hit", "hit-punch-1", "heavy punch"),
    ("se", "impact/kenney-impact-impactpunch-heavy-001.ogg", "hit", "hit-punch-2", "heavy punch"),
    ("se", "impact/kenney-impact-impactsoft-heavy-000.ogg", "hit", "hit-soft-heavy-1", "soft heavy impact"),
    ("se", "impact/kenney-impact-impactsoft-heavy-001.ogg", "hit", "hit-soft-heavy-2", "soft heavy impact"),
    ("se", "impact/kenney-sci-lowfrequency-explosion-000.ogg", "hit", "hit-low-boom-1", "low boom"),
    ("se", "impact/kenney-sci-lowfrequency-explosion-001.ogg", "hit", "hit-low-boom-2", "short low boom"),
    ("ge", "cc0-deep-boom.wav", "hit", "hit-deep-boom", "deep explosion boom"),
    ("ge", "cc0-metal-clang.wav", "hit", "hit-metal-clang", "metal pan clang (weights, tools)"),
    ("ge", "cc0-gong-hit.wav", "hit", "hit-gong", "orchestral gong"),
    ("ge", "cc0-whip-crack.wav", "hit", "hit-whip-crack", "whip crack"),
    ("ge", "cc0-glass-break.wav", "hit", "hit-glass-break", "glass window breaking"),
    ("ge", "cc0-piano-sting.wav", "hit", "hit-piano-sting", "minor piano chord sting"),
    ("se", "kit/riser.ogg", "riser", "riser-subtle", "subtle cinematic riser"),
    ("se", "riser/fs867126.ogg", "riser", "riser-short", "short riser (~2 s)"),
    ("se", "riser/fs-685256-riser-sound-effect-short-wav.ogg", "riser", "riser-noise", "noise riser (~2.5 s)"),
    ("se", "riser/fs-464250-echo-chromatic-riser-wav.ogg", "riser", "riser-echo", "echoing chromatic riser (6 s)"),
    ("se", "riser/fs-396161-scary-hits-risers-001.ogg", "riser", "riser-tension", "dark tension riser (6 s)"),
    ("se", "riser/kenney-digital-powerup1.ogg", "riser", "riser-power-up", "short digital power-up"),
    ("ge", "cc0-swell-short.wav", "riser", "riser-swell", "short movie swell, peak at ~1.55 s"),
    ("ge", "cc0-dark-sting.wav", "riser", "riser-dark-crescendo", "dark orchestral crescendo"),
    ("se", "kit/pop.ogg", "pop", "pop-neutral", "neutral pop"),
    ("se", "pop/fs527522.ogg", "pop", "pop-small", "small pop"),
    ("se", "pop/fs323738.ogg", "pop", "pop-light", "light pop"),
    ("se", "pop/fs202230.ogg", "pop", "pop-round", "round pop"),
    ("se", "pop/fs-447910-plop.ogg", "pop", "pop-plop", "plop"),
    ("se", "pop/fs-258269-mouth-pop.ogg", "pop", "pop-mouth", "mouth pop"),
    ("se", "pop/fs-824189-pop-in-sfx.ogg", "pop", "pop-in", "pop-in"),
    ("se", "pop/kenney-interface-drop-001.ogg", "pop", "pop-drop-1", "drop pop"),
    ("se", "pop/kenney-interface-drop-002.ogg", "pop", "pop-drop-2", "drop pop"),
    ("se", "pop/kenney-interface-drop-003.ogg", "pop", "pop-drop-3", "drop pop"),
    ("se", "pop/kenney-interface-pluck-001.ogg", "pop", "pop-pluck-1", "pluck"),
    ("se", "pop/kenney-interface-pluck-002.ogg", "pop", "pop-pluck-2", "pluck"),
    ("se", "pop/kenney-interface-maximize-001.ogg", "pop", "pop-up", "rising pop-up"),
    ("se", "kit/click.ogg", "click", "click-classic", "classic click"),
    ("se", "kit/tick.ogg", "click", "click-tick", "tick"),
    ("se", "click/fs788933.ogg", "click", "click-soft", "soft click"),
    ("se", "click/kenney-interface-click-001.ogg", "click", "click-ui", "UI click"),
    ("se", "click/kenney-interface-select-001.ogg", "click", "click-select-1", "select click"),
    ("se", "click/kenney-interface-select-002.ogg", "click", "click-select-2", "select click"),
    ("se", "click/kenney-interface-select-003.ogg", "click", "click-select-3", "select click with tail"),
    ("se", "click/kenney-interface-tick-001.ogg", "click", "click-tick-ui", "UI tick"),
    ("se", "click/kenney-interface-toggle-001.ogg", "click", "click-toggle-1", "toggle"),
    ("se", "click/kenney-interface-toggle-002.ogg", "click", "click-toggle-2", "toggle"),
    ("se", "tick/fs528561.ogg", "click", "click-tick-2", "tick"),
    ("se", "tick/fs384187.ogg", "click", "click-tick-3", "tick"),
    ("se", "tick/fs721514.ogg", "click", "click-tick-4", "tiny tick"),
    ("se", "pop/fs-467951-ui-button-click.ogg", "click", "click-button", "button click"),
    ("se", "ding/fs-571513-soft-notifications-bell-ding-d.ogg", "ding", "ding-bell-soft", "soft notification bell"),
    ("se", "ding/fs-349504-triangle-open-04.ogg", "ding", "ding-triangle", "open triangle, long ring"),
    ("se", "ding/fs-634690-lil-pip.ogg", "ding", "ding-pip", "tiny pip"),
    ("se", "ding/kenney-interface-bong-001.ogg", "ding", "ding-bong", "short bong"),
    ("se", "ding/kenney-interface-confirmation-001.ogg", "ding", "ding-confirm-1", "confirmation"),
    ("se", "ding/kenney-interface-confirmation-002.ogg", "ding", "ding-confirm-2", "confirmation"),
    ("se", "ding/kenney-interface-confirmation-003.ogg", "ding", "ding-confirm-3", "confirmation"),
    ("se", "ding/kenney-interface-glass-001.ogg", "ding", "ding-glass-1", "glass ding"),
    ("se", "ding/kenney-interface-glass-002.ogg", "ding", "ding-glass-2", "glass ding"),
    ("ge", "cc0-tada.wav", "ding", "ding-tada", "brass ta-da (win, done, reveal)"),
    ("ge", "cc0-glitch-hit.wav", "glitch", "glitch-hit", "digital glitch hit"),
    ("se", "transition/fs-856168-cyberpunk-glitch-hologram-tran.ogg", "glitch", "glitch-hologram", "glitchy hologram transition"),
    ("se", "glitch/fs-339521-vhs-rewind-forward-and-eject.ogg", "glitch", "glitch-vhs", "VHS rewind/forward"),
    ("se", "glitch/fs-402451-fast-forward.ogg", "glitch", "glitch-fast-forward", "tape fast-forward"),
    ("se", "glitch/kenney-interface-glitch-002.ogg", "glitch", "glitch-blip", "tiny glitch blip"),
    ("se", "glitch/kenney-sci-computernoise-000.ogg", "glitch", "glitch-computer", "computer noise"),
    ("ge", "cc0-error-beep.wav", "glitch", "glitch-error-beep", "soft error beep (wrong, myth)"),
    ("ge", "cc0-vinyl-scratch.wav", "glitch", "glitch-record-scratch", "record scratch (wait, twist)"),
    ("ge", "cc0-paper-flip.wav", "paper", "paper-flip", "paper flip"),
    ("ge", "cc0-paper-riffle.wav", "paper", "paper-page-turn", "page turn"),
    ("se", "ambience/fs-329533-room-tone-in-an-apartment-livi.ogg", "ambience", "ambience-room-tone-1", "apartment room tone (17 s)"),
    ("se", "ambience/fs-426767-apartment-room-tone-wav.ogg", "ambience", "ambience-room-tone-2", "apartment room tone (20 s)"),
    ("se", "ambience/fs-329569-roomtone-bedroom-yew.ogg", "ambience", "ambience-room-tone-3", "bedroom room tone (20 s)"),
]
DEFAULTS = {"whoosh": "whoosh-classic", "hit": "hit-soft", "riser": "riser-subtle", "pop": "pop-neutral",
            "click": "click-classic", "ding": "ding-bell-soft", "glitch": "glitch-hit", "paper": "paper-flip",
            "ambience": "ambience-room-tone-1"}


def source_meta(kit: str, f: str, se_man: dict, ge_man: dict) -> dict:
    if kit == "se":
        rec = next((x for x in se_man["bundled"] if x["file"] == f), None)
        if rec:
            author = rec.get("attribution", "").split(" via ")[0].split(" (")[0]
            return {"author": author, "source": rec["source_url"], "licence_name": rec["license"],
                    "licence_url": rec.get("license_url") or CC0_URL, "credit": rec.get("attribution")}
        rec = next((x for x in se_man["default_kit"] if x.get("file") == f), None)
        if rec:
            return {"author": rec["creator"], "source": rec["source_url"], "licence_name": rec["license"],
                    "licence_url": CC0_URL, "credit": rec.get("credit"), "title": rec.get("title")}
    else:
        rec = next((v for v in ge_man.values() if v.get("file") == f), None)
        if rec:
            m = re.match(r'(\S+)\s+"([^"]+)"\s+by\s+(\S+)', rec["source"])
            return {"author": m[3] if m else "", "source": m[1] if m else rec["source"].split()[0],
                    "licence_name": "CC0 1.0", "licence_url": rec.get("licence_url") or CC0_URL,
                    "title": m[2] if m else None, "credit": None, "ghost_licence": rec.get("licence")}
    die(f"no manifest entry for {kit}:{f}")


def measure(path: Path) -> dict:
    """Peak (sample, dBFS), max momentary loudness (400 ms, LUFS) and integrated loudness (LUFS, null if too short)."""
    import numpy as np
    import soundfile as sf
    x, _ = sf.read(str(path), always_2d=True)
    peak = float(np.abs(x).max())
    p = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af",
                        "apad=pad_dur=0.4,ebur128=metadata=1,ametadata=print:key=lavfi.r128.M", "-f", "null", "-"],
                       capture_output=True, text=True)
    ms = [float(v) for v in re.findall(r"lavfi\.r128\.M=(-?[\d.]+)", p.stderr or "")]
    ii = re.findall(r"I:\s+(-?[\d.]+)\s+LUFS", p.stderr or "")
    li = float(ii[-1]) if ii else None
    return {"peak_dbfs": round(20 * np.log10(max(peak, 1e-9)), 1),
            "lufs_m_max": round(max(ms), 1) if ms else None,
            "lufs_i": round(li, 1) if li is not None and li > -69 and len(x) / 48000 >= 1.0 else None}


def cmd_build(dry: bool):
    """Dev only: rebuild library/sfx from the two CC0 kits already in the repo (no downloads)."""
    import numpy as np
    import soundfile as sf
    need("ffmpeg")
    se_man = json.loads((SE / "manifest.json").read_text())
    ge_man = json.loads((GE / "manifest.json").read_text())
    names = [s[3] for s in SELECTION]
    if len(set(names)) != len(names):
        die("duplicate names in SELECTION")
    sounds, total = [], 0
    for kit, f, cat, name, what in SELECTION:
        src = (SE if kit == "se" else GE) / f
        meta = source_meta(kit, f, se_man, ge_man)
        if "CC0" not in meta["licence_name"] or any(k in meta["source"].lower() for k in FORBIDDEN_SOURCES):
            die(f"{src}: not CC0 or from a forbidden source ({meta['licence_name']}, {meta['source']})")
        x, sr = sf.read(str(src), always_2d=True)
        mono = x.shape[1] == 1 or float(np.abs(x[:, 0] - x[:, 1]).max()) < 1e-4
        rel = f"{cat}/{name}.wav"
        out = LIB / rel
        if not dry:
            out.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-map_metadata", "-1", "-fflags", "+bitexact",
                            "-flags:a", "+bitexact", "-ar", "48000", "-ac", "1" if mono else "2", "-c:a", "pcm_s16le",
                            str(out)], check=True)
            info = sf.info(str(out))
            dur, ch = round(info.frames / info.samplerate, 3), info.channels
            total += out.stat().st_size
            loud = measure(out)
        else:
            dur, ch, loud = round(len(x) / sr, 3), 1 if mono else 2, {}
            total += int(len(x) * 48000 / sr) * 2 * ch + 44
        sounds.append({"name": name, "category": cat, "file": rel, "what": what, "duration": dur, "channels": ch,
                       "loudness": loud, "licence": "CC0", "licence_name": "CC0 1.0 Universal (public domain dedication)",
                       "licence_url": meta["licence_url"], "author": meta["author"], "source": meta["source"],
                       "title": meta.get("title"), "origin": (src.relative_to(ROOT)).as_posix(),
                       "licence_checked": LICENCE_CHECK})
    if dry:
        ok(dry_run=True, sounds=len(sounds), estimated_mb=round(total / 1e6, 2))
        return
    keep = {s["file"] for s in sounds}
    for p in LIB.rglob("*.wav"):
        if p.relative_to(LIB).as_posix() not in keep:
            p.unlink()
    index = {
        "version": 1, "built": BUILT,
        "format": "WAV, PCM 16-bit, 48 kHz; mono where the source is mono, else stereo. No other processing.",
        "loudness_note": "lufs_m_max = loudest 400 ms momentary loudness (EBU R128 M); lufs_i = integrated, null under 1 s; "
                         "peak_dbfs = sample peak. Use them to set gain_db (see the sound-design skill).",
        "licence_note": "Every sound is CC0 1.0 (public domain): commercial use and ads allowed, no attribution required. "
                        "See LICENSES.md. Never add Mixkit, Sonniss, Pixabay or platform-library files here.",
        "categories": CATEGORIES, "defaults": DEFAULTS, "total_bytes": total, "sounds": sounds}
    INDEX.write_text(json.dumps(index, indent=1) + "\n")
    write_licences(sounds, total)
    ok(sounds=len(sounds), total_mb=round(total / 1e6, 2), index=str(INDEX))


def write_licences(sounds: list[dict], total: int):
    lines = [
        "# Licences: library/sfx",
        "",
        "Every file here is **CC0 1.0 Universal** (public domain dedication), https://creativecommons.org/publicdomain/zero/1.0/.",
        "You may use, change and redistribute them, including in ads and monetised videos, with no attribution.",
        "Credit is given below anyway.",
        "",
        "## Where they come from",
        "- `.claude/skills/sound-effects/sfx/` (its `LICENSES.md` and `manifest.json`): Kenney audio packs (each pack's",
        "  License.txt states CC0) and Freesound sounds whose page shows CC0. The files are Freesound HQ previews.",
        "- `vendor/ghost-editor/library/sfx/cc0-*.wav` (its `manifest.json`, `pack: cc0`): Freesound sounds whose page",
        "  shows CC0. The Mixkit files in that folder are **not** used (Mixkit's licence forbids redistribution).",
        f"- Licence re-checked {LICENCE_CHECK.split(':')[0]}: every source page listed below was fetched and shows CC0",
        "  (Freesound: \"Creative Commons 0\"; Kenney pack pages: \"CC0\").",
        "",
        "## Changes made",
        "Converted to WAV, PCM 16-bit, 48 kHz; mono where the source is mono (or both channels are identical); metadata",
        "stripped. No level, length or EQ changes beyond what the source kits already did (see their licence files).",
        "",
        "## Not included",
        "- Mixkit (sound-effects kit `runtime`, ghost-editor non-`cc0-` files), Sonniss, Pixabay, YouTube Audio Library and",
        "  any platform library: their licences forbid redistribution. Never commit them.",
        "- From the CC0 kits, left out to keep the library small and on-brand: typing loops, game-style UI blips,",
        "  multi-sound sheets (`swipe-various`, `user-interface-menu-sounds`), extra riser/glitch variants, the",
        "  ghost-editor meme sounds (voices, air horn, bike horn, crickets, sad violin) and wood-plane foley; the",
        "  ghost-editor `cc0-riser-short` is the same Freesound sound as `riser-noise`.",
        "",
        f"Total: {len(sounds)} files, {total / 1e6:.1f} MB.",
        "",
        "| File | Category | Seconds | Author | Source |",
        "|---|---|---|---|---|",
    ]
    for s in sounds:
        lines.append(f"| {s['file']} | {s['category']} | {s['duration']} | {s['author']} | [source]({s['source']}) |")
    (LIB / "LICENSES.md").write_text("\n".join(lines) + "\n")


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description="StyleForge sound library (CC0 SFX, user music, rights record)")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--category")
    ap.add_argument("--copy", help="comma-separated names, CATEGORY or CATEGORY:N")
    ap.add_argument("--job")
    ap.add_argument("--under-db", type=float, default=9.0, help="dB below the bed for suggested_gain_db (6-12)")
    ap.add_argument("--bed-lufs", type=float, default=None, help="loudness of the bed the SFX sit under")
    ap.add_argument("--music", help="a user's own track with a .licence.json sidecar")
    ap.add_argument("--music-list", action="store_true")
    ap.add_argument("--check-rights", action="store_true")
    ap.add_argument("--strict", action="store_true", help="with --check-rights: fail (exit 1) when blocked")
    ap.add_argument("--build", action="store_true", help="dev only: rebuild library/sfx from the repo's CC0 kits")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    job = Path(a.job).resolve() if a.job else None
    if a.build:
        cmd_build(a.dry_run)
    elif a.list:
        cmd_list(load_index(), a.category)
    elif a.copy:
        if not job:
            die("--copy needs --job")
        cmd_copy(load_index(), a.copy.split(","), job, a.under_db, a.bed_lufs)
    elif a.music_list:
        music_list()
    elif a.music:
        if not job:
            die("--music needs --job")
        cmd_music(Path(a.music), job)
    elif a.check_rights:
        if not job or not job.is_dir():
            die("--check-rights needs --job JOB")
        res = check_rights(job)
        if a.strict and res["blocked"]:
            die(res["message"])
        ok(**res)
    else:
        die("give --list, --copy, --music, --music-list, --check-rights or --build")


if __name__ == "__main__":
    main()
