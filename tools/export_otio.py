#!/usr/bin/env python3
"""Hand-off export for finishing in another editor (Premiere, Resolve, Final Cut, Avid): OpenTimelineIO.

Reads plan/edit_plan.json (and work/timeline.json when it matches the plan) and writes <job>/output/handoff/:
  timeline.otio   V1 "Edit (source clips)": source ranges + linear speed (LinearTimeWarp), dissolves for xfades,
                  a marker per text overlay and per clip note;
                  V2 "Baked clips" (disabled): the rendered work/seg_*.mp4 with zoom/reframe/speed/flash baked in;
                  V3+ "Graphics": plan.overlays at their times; "Reference render" (disabled): output/final.mp4;
                  A1 clip audio, A2 music, A3+ SFX.
  timeline.edl    single-track CMX 3600 EDL (cuts only, one event per clip), via OpenTimelineIO-Plugins.
  timeline.xml    FCP 7 XML (Premiere/Resolve import), via OpenTimelineIO-Plugins, when the adapter accepts it.
  media/          every referenced file (hard link, else copy); the .otio/.edl/.xml point at media/ relatively.
  grade.cube      the plan's LUT, if any; captions.srt when captions exist; README.txt: what does and does not transfer.

Usage:
  python3 tools/export_otio.py --job JOB [--out output/handoff] [--absolute-paths] [--no-edl] [--no-xml]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import IMAGE_EXT, die, media_info, ok  # noqa: E402

DISSOLVE_LIKE = {"fade", "dissolve"}
try:  # the renderer's list of xfade transitions: any other type renders as a cut
    from render_edl import XFADES  # noqa: E402
except Exception:  # noqa: BLE001
    XFADES = DISSOLVE_LIKE
NOT_TRANSFERRED_ALWAYS = [
    "Zoom, reframe/focus crop, flash and fade-in-from-black: baked into the 'Baked clips' track (V2) only.",
    "Colour grade: the LUT is grade.cube in this folder (apply it in your editor); plan.look values are listed below.",
    "Transitions other than a plain dissolve: exported as dissolves of the same length.",
    "Audio levels (clip gain, music/SFX gain_db), music ducking under speech, fades and the -14 LUFS loudness pass.",
    "Text overlays: markers with the text and timing on V1, not rendered titles. Burned captions: captions.srt (no style).",
    "Graphics position, scale, opacity and fades: the files sit on the Graphics track at their times; placement is in the clip metadata.",
    "Speed ramps (only constant speed transfers, as LinearTimeWarp in .otio and M2 in the EDL).",
]


def otio_mod():
    try:
        import opentimelineio as otio
    except ImportError:
        die("opentimelineio is not installed: <venv>/bin/pip install opentimelineio==0.18.1 OpenTimelineIO-Plugins==0.18.1")
    return otio


# ---------------------------------------------------------------- timing
def clip_len(c: dict) -> float:
    if c.get("duration") is not None and ("in" not in c or "out" not in c):
        return float(c["duration"])
    return (float(c["out"]) - float(c["in"])) / float(c.get("speed", 1.0) or 1.0)


def layout(plan: dict, timeline: dict | None) -> tuple[list[dict], float, str]:
    """Each clip's start/dur in output time and the overlap (xfade) with the previous clip, like render_edl.assemble."""
    clips = plan["clips"]
    tl = (timeline or {}).get("clips") or []
    use_tl = len(tl) == len(clips) and all(t.get("src") == c.get("src") for t, c in zip(tl, clips))
    out, L = [], 0.0
    for i, c in enumerate(clips):
        d = float(tl[i]["dur"]) if use_tl else clip_len(c)
        t = c.get("transition_in") or {"type": "cut"} if i else {"type": "cut"}
        typ = t.get("type", "cut")
        if i == 0 or typ == "cut" or typ not in XFADES:
            start, T = L, 0.0
            L += d
        else:
            T = max(0.04, min(float(t.get("dur", 0.3)), d / 2, L / 2))
            start = L - T
            L = L + d - T
        if use_tl:
            start = float(tl[i]["start"])
            if T > 0:  # xfade: the real overlap from the render's segment lengths
                T = max(0.0, out[-1]["start"] + out[-1]["dur"] - start)
        out.append({"start": start, "dur": d, "overlap": T, "type": typ})
    if use_tl:
        L = float(timeline.get("duration") or (out[-1]["start"] + out[-1]["dur"]))
    return out, L, "work/timeline.json" if use_tl else "plan (computed)"


def frame_cuts(lay: list[dict], L: float, fps: int) -> list[tuple[int, int]]:
    """Visible [first, last) frames per clip: cut in the middle of each overlap; frames from cumulative times so they sum
    exactly to round(L * fps)."""
    n = len(lay)
    bounds = [0]
    for i in range(1, n):
        bounds.append(round((lay[i]["start"] + lay[i]["overlap"] / 2) * fps))
    bounds.append(round(L * fps))
    return [(bounds[i], max(bounds[i] + 1, bounds[i + 1])) for i in range(n)]


# ---------------------------------------------------------------- media folder
class Media:
    def __init__(self, job: Path, handoff: Path, absolute: bool):
        self.job, self.handoff, self.absolute = job, handoff, absolute
        self.dir = handoff / "media"
        self.map: dict[str, str] = {}
        self.info: dict[str, dict] = {}

    def add(self, rel: str, sub: str = "") -> str | None:
        """Hard-link (or copy) a job file into media/<sub>/ once; return its URL for the timeline files."""
        if rel in self.map:
            return self.map[rel]
        src = Path(rel) if Path(rel).is_absolute() else self.job / rel
        if not src.exists():
            return None
        d = self.dir / sub if sub else self.dir
        d.mkdir(parents=True, exist_ok=True)
        dest = d / src.name
        k = 1
        while dest.exists() and not _same(dest, src):
            dest = d / f"{src.stem}_{k}{src.suffix}"
            k += 1
        if not dest.exists():
            try:
                os.link(src, dest)
            except OSError:
                shutil.copy2(src, dest)
        url = dest.resolve().as_uri() if self.absolute else dest.relative_to(self.handoff).as_posix()
        self.map[rel] = url
        self.info[rel] = media_info(src)
        return url


def _same(a: Path, b: Path) -> bool:
    try:
        return os.path.samefile(a, b)
    except OSError:
        return False


# ---------------------------------------------------------------- build
def build(job: Path, plan: dict, timeline: dict | None, handoff: Path, absolute: bool) -> tuple[object, dict]:
    otio = otio_mod()
    RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
    fps = int(round(float((plan.get("output") or {}).get("fps", 30))))
    lay, L, timing_from = layout(plan, timeline)
    cuts = frame_cuts(lay, L, fps)
    media = Media(job, handoff, absolute)
    report = {"timing_from": timing_from, "fps": fps, "missing_media": [], "not_transferred": list(NOT_TRANSFERRED_ALWAYS),
              "per_clip": []}

    def ref(rel: str, sub: str = "", still: bool = False, frames: int = 0):
        url = media.add(rel, sub)
        if url is None:
            if rel not in report["missing_media"]:
                report["missing_media"].append(rel)
            return otio.schema.MissingReference(name=Path(rel).name)
        info = media.info.get(rel) or {}
        avail = None
        if still:  # a still has no length of its own: offer exactly what the clip uses
            avail = TR(RT(0, fps), RT(max(1, frames), fps))
        elif info.get("duration"):
            avail = TR(RT(0, fps), RT(round(float(info["duration"]) * fps), fps))
        r = otio.schema.ExternalReference(target_url=url, available_range=avail)
        r.metadata["styleforge"] = {"job_path": rel, "native_fps": info.get("fps"), "size": [info.get("width"), info.get("height")]}
        return r

    tl = otio.schema.Timeline(name=f"StyleForge {job.name}", global_start_time=RT(0, fps))
    tl.metadata["styleforge"] = {"job": job.name, "plan": "plan/edit_plan.json", "duration_s": round(L, 3), "timing_from": timing_from,
                                 "output": plan.get("output"), "grade": plan.get("grade"), "look": plan.get("look"),
                                 "audio": plan.get("audio")}
    v1 = otio.schema.Track(name="V1 Edit (source clips)", kind=otio.schema.TrackKind.Video)
    a1 = otio.schema.Track(name="A1 Clip audio", kind=otio.schema.TrackKind.Audio)
    zooms, others = [], []
    for i, (c, lt, (f0, f1)) in enumerate(zip(plan["clips"], lay, cuts)):
        speed = float(c.get("speed", 1.0) or 1.0)
        still = Path(c["src"]).suffix.lower() in IMAGE_EXT
        # timeline second where this clip's visible part starts, relative to the clip's own start in the render
        off = f0 / fps - lt["start"]
        src_in = 0.0 if still else float(c.get("in", 0)) + max(0.0, off) * speed
        rng = TR(RT(round(src_in * fps), fps), RT(f1 - f0, fps))
        name = f"{i + 1:02d} {Path(c['src']).name}"
        meta = {"plan_index": i, "src": c["src"], "in": c.get("in"), "out": c.get("out"), "speed": speed,
                "zoom": c.get("zoom"), "focus_x": c.get("focus_x"), "focus_y": c.get("focus_y"), "flash": c.get("flash"),
                "fade_in_black": c.get("fade_in_black"), "transition_in": c.get("transition_in"), "gain_db": c.get("gain_db"),
                "mute": c.get("mute"), "note": c.get("note"), "still": still}
        vc = otio.schema.Clip(name=name, media_reference=ref(c["src"], still=still, frames=f1 - f0), source_range=rng)
        vc.metadata["styleforge"] = meta
        if abs(speed - 1.0) > 1e-6 and not still:
            vc.effects.append(otio.schema.LinearTimeWarp(name="speed", time_scalar=speed))
        if i and lt["overlap"] > 0:
            half = max(1, round(lt["overlap"] * fps / 2))
            v1.append(otio.schema.Transition(name=lt["type"], transition_type=otio.schema.TransitionTypes.SMPTE_Dissolve,
                                             in_offset=RT(half, fps), out_offset=RT(half, fps)))
            if lt["type"] not in DISSOLVE_LIKE:
                others.append(f"{i + 1} ({lt['type']})")
        v1.append(vc)
        z = c.get("zoom") or {}
        if (z and (abs(float(z.get("from", 1)) - 1) > 1e-3 or abs(float(z.get("to", z.get("from", 1))) - 1) > 1e-3)) \
                or c.get("focus_x") not in (None, 0.5) or c.get("focus_y") not in (None, 0.5) or c.get("flash") or c.get("fade_in_black"):
            zooms.append(str(i + 1))
        if still or c.get("mute"):
            a1.append(otio.schema.Gap(source_range=TR(RT(0, fps), RT(f1 - f0, fps))))
        else:
            ac = otio.schema.Clip(name=name, media_reference=ref(c["src"]), source_range=rng)
            ac.metadata["styleforge"] = {"plan_index": i, "gain_db": c.get("gain_db", 0)}
            if abs(speed - 1.0) > 1e-6:
                ac.effects.append(otio.schema.LinearTimeWarp(name="speed", time_scalar=speed))
            a1.append(ac)
        if c.get("note"):
            v1.markers.append(otio.schema.Marker(name=f"note {i + 1}: {c['note']}"[:200], marked_range=TR(RT(f0, fps), RT(0, fps)),
                                                 color=otio.schema.MarkerColor.GREEN))
        report["per_clip"].append({"i": i + 1, "record": [f0, f1], "source_in_frames": rng.start_time.value, "speed": speed})
    for k, t in enumerate(plan.get("texts") or []):
        s = float(t.get("start", 0))
        e = min(float(t.get("end", L)), L)
        m = otio.schema.Marker(name=f"TEXT: {t.get('text', '')}"[:200], marked_range=TR(RT(round(s * fps), fps), RT(max(0, round((e - s) * fps)), fps)),
                               color=otio.schema.MarkerColor.YELLOW)
        m.metadata["styleforge"] = {"text": t}
        v1.markers.append(m)
    tracks = [v1]

    # V2: baked segments (render_edl's work/seg_NNN.mp4 = clip i with zoom/reframe/speed/flash already applied)
    segs = [f"work/seg_{i:03d}.mp4" for i in range(len(plan["clips"]))]
    if all((job / s).exists() for s in segs):
        v2 = otio.schema.Track(name="V2 Baked clips (zoom/reframe/speed applied)", kind=otio.schema.TrackKind.Video)
        v2.enabled = False
        for i, (s, lt, (f0, f1)) in enumerate(zip(segs, lay, cuts)):
            off = max(0.0, f0 / fps - lt["start"])
            bc = otio.schema.Clip(name=f"{i + 1:02d} baked", media_reference=ref(s, "baked"),
                                  source_range=TR(RT(round(off * fps), fps), RT(f1 - f0, fps)))
            v2.append(bc)
        tracks.append(v2)
        report["baked_track"] = True
    else:
        report["baked_track"] = False
        report["not_transferred"].append("No baked clips: run render_edl --stage assemble first to get work/seg_*.mp4.")

    # Graphics overlays (stacked tracks when they overlap)
    ovs = sorted(enumerate(plan.get("overlays") or []), key=lambda kv: float(kv[1].get("start", 0)))
    for lane in lanes([(float(o.get("start", 0)), float(o.get("end", float(o.get("start", 0)) + 2)), (k, o)) for k, o in ovs], L):
        tr = otio.schema.Track(name=f"V{len(tracks) + 1} Graphics", kind=otio.schema.TrackKind.Video)
        fill(otio, tr, lane, fps, lambda item, dur: graphic_clip(otio, item, dur, fps, ref))
        tracks.append(tr)

    final = (plan.get("output") or {}).get("path", "output/final.mp4")
    if (job / final).exists():
        rv = otio.schema.Track(name=f"V{len(tracks) + 1} Reference render (disabled)", kind=otio.schema.TrackKind.Video)
        rv.enabled = False
        rv.append(otio.schema.Clip(name="final render", media_reference=ref(final, "reference"),
                                   source_range=TR(RT(0, fps), RT(round(L * fps), fps))))
        tracks.append(rv)

    audio = [a1]
    au = plan.get("audio") or {}
    if au.get("music"):
        a2 = otio.schema.Track(name="A2 Music", kind=otio.schema.TrackKind.Audio)
        ms = float(au.get("music_start", 0))
        r = ref(au["music"], "music")
        mdur = float((media.info.get(au["music"]) or {}).get("duration") or (ms + L))
        n = max(1, min(round(L * fps), round((mdur - ms) * fps)))
        mc = otio.schema.Clip(name=Path(au["music"]).name, media_reference=r, source_range=TR(RT(round(ms * fps), fps), RT(n, fps)))
        mc.metadata["styleforge"] = {k: au.get(k) for k in ("music_gain_db", "music_start", "duck_music_under_speech", "fade_out")}
        a2.append(mc)
        audio.append(a2)
    sfx = sorted(enumerate(plan.get("sfx") or []), key=lambda kv: float(kv[1].get("start", 0)))
    items = []
    for k, s in sfx:
        st = float(s.get("start", 0))
        info = media_info(job / s["src"]) if (job / s.get("src", "")).exists() else {}
        items.append((st, min(L, st + float(info.get("duration") or 0.5)), (k, s)))
    for lane in lanes(items, L):
        tr = otio.schema.Track(name=f"A{len(audio) + 1} SFX", kind=otio.schema.TrackKind.Audio)
        fill(otio, tr, lane, fps, lambda item, dur: sfx_clip(otio, item, dur, fps, ref))
        audio.append(tr)
    for t in tracks + audio:
        tl.tracks.append(t)
    if zooms:
        report["not_transferred"].append(f"Clips with zoom/reframe/flash/fade baked only in V2: {', '.join(zooms)}.")
    if others:
        report["not_transferred"].append(f"Transitions exported as dissolves: clips {', '.join(others)}.")
    report["duration_frames"] = round(L * fps)
    report["duration_s"] = round(L, 3)
    report["clips"] = len(plan["clips"])
    report["media_files"] = len(set(media.map.values()))
    return tl, report


def lanes(items: list[tuple[float, float, object]], L: float) -> list[list[tuple[float, float, object]]]:
    """Greedy track assignment so overlapping items go on separate tracks."""
    out: list[list[tuple[float, float, object]]] = []
    for st, en, obj in sorted(items, key=lambda x: x[0]):
        st, en = max(0.0, st), min(L, en)
        if en <= st:
            continue
        for lane in out:
            if lane[-1][1] <= st + 1e-6:
                lane.append((st, en, obj))
                break
        else:
            out.append([(st, en, obj)])
    return out


def fill(otio, tr, lane, fps: int, make):
    RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
    pos = 0
    for st, en, obj in lane:
        f0, f1 = round(st * fps), round(en * fps)
        if f1 <= max(f0, pos):
            continue
        f0 = max(f0, pos)
        if f0 > pos:
            tr.append(otio.schema.Gap(source_range=TR(RT(0, fps), RT(f0 - pos, fps))))
        tr.append(make(obj, f1 - f0))
        pos = f1


def graphic_clip(otio, item, dur: int, fps: int, ref):
    RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
    k, o = item
    still = Path(o["src"]).suffix.lower() in IMAGE_EXT
    c = otio.schema.Clip(name=f"graphic {k + 1} {Path(o['src']).name}", media_reference=ref(o["src"], "graphics", still=still, frames=dur),
                         source_range=TR(RT(0, fps), RT(dur, fps)))
    c.metadata["styleforge"] = {"overlay": o}
    return c


def sfx_clip(otio, item, dur: int, fps: int, ref):
    RT, TR = otio.opentime.RationalTime, otio.opentime.TimeRange
    k, s = item
    c = otio.schema.Clip(name=f"sfx {k + 1} {Path(s['src']).name}", media_reference=ref(s["src"], "sfx"),
                         source_range=TR(RT(0, fps), RT(dur, fps)))
    c.metadata["styleforge"] = {"sfx": s}
    return c


# ---------------------------------------------------------------- EDL (cuts only, one event per clip)
EVENT = re.compile(r"^(\d{3,})(\s+\S+\s+\S+\s+\S+\s+)(\d\d:\d\d:\d\d:\d\d) (\d\d:\d\d:\d\d:\d\d) (\d\d:\d\d:\d\d:\d\d) (\d\d:\d\d:\d\d:\d\d)")


def write_edl(otio, tl, path: Path, fps: int, report: dict):
    """Single-track CMX 3600 from V1 with the dissolves removed (cut at their middle). The plugin writes an M2 line for
    constant speed but computes the source out as in + record/speed; we rewrite it to in + record*speed, the media
    actually used (which is also what the plugin's own reader expects)."""
    RT = otio.opentime.RationalTime
    v1 = tl.tracks[0]
    edl_tl = otio.schema.Timeline(name=tl.name, global_start_time=RT(0, fps))
    t = otio.schema.Track(name="V1", kind=otio.schema.TrackKind.Video)
    speeds, reels = [], {}
    for item in v1:
        if isinstance(item, otio.schema.Clip):
            c = item.clone()
            c.markers[:] = []
            # one short, unique reel per source file; the M2 line repeats clip.name, so name the event by its reel too
            # (the file stays in the "* FROM CLIP:" comment for relinking)
            key = getattr(c.media_reference, "target_url", c.name)
            if key not in reels:
                base = re.sub(r"[^A-Za-z0-9]", "", Path(str(key)).stem).upper()[:8] or "CLIP"
                reel, n = base, 1
                while reel in reels.values():
                    reel = f"{base[:8 - len(str(n))]}{n}"
                    n += 1
                reels[key] = reel
            c.name = reels[key]
            c.metadata["cmx_3600"] = {"reel": reels[key]}
            t.append(c)
            speeds.append(next((e.time_scalar for e in c.effects if isinstance(e, otio.schema.LinearTimeWarp)), 1.0))
    edl_tl.tracks.append(t)
    text = otio.adapters.write_to_string(edl_tl, "cmx_3600", rate=fps)
    out, k = [], -1
    for line in text.splitlines():
        m = EVENT.match(line)
        if m:
            k += 1
            s = speeds[k] if k < len(speeds) else 1.0
            if abs(s - 1.0) > 1e-6:
                sin = otio.opentime.from_timecode(m[3], fps)
                rin, rout = otio.opentime.from_timecode(m[5], fps), otio.opentime.from_timecode(m[6], fps)
                sout = sin + RT(round((rout - rin).value * s), fps)
                line = f"{m[1]}{m[2]}{m[3]} {otio.opentime.to_timecode(sout, fps)} {m[5]} {m[6]}" + line[m.end():]
        out.append(line)
    path.write_text("\n".join(out) + "\n")
    report["edl_events"] = k + 1


# ---------------------------------------------------------------- captions
def ass_to_srt(ass: Path, srt: Path) -> int:
    def sec(t: str) -> float:
        h, m, s = t.split(":")
        return int(h) * 3600 + int(m) * 60 + float(s)

    def stamp(x: float) -> str:
        ms = round(x * 1000)
        return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"

    events: list[list] = []
    for line in ass.read_text(errors="replace").splitlines():
        if not line.startswith("Dialogue:"):
            continue
        parts = line.split(",", 9)
        if len(parts) < 10:
            continue
        txt = re.sub(r"\{[^}]*\}", "", parts[9]).replace("\\N", "\n").replace("\\n", "\n").strip()
        if not txt:
            continue
        s, e = sec(parts[1]), sec(parts[2])
        if events and events[-1][2] == txt and s - events[-1][1] < 0.05:
            events[-1][1] = max(events[-1][1], e)
        else:
            events.append([s, e, txt])
    srt.write_text("".join(f"{i}\n{stamp(s)} --> {stamp(e)}\n{t}\n\n" for i, (s, e, t) in enumerate(events, 1)))
    return len(events)


def extras(job: Path, plan: dict, handoff: Path, report: dict):
    g = (plan.get("grade") or {}).get("lut")
    if g and (job / g).exists():
        shutil.copyfile(job / g, handoff / "grade.cube")
        report["lut"] = "grade.cube"
    cap = plan.get("captions") or {}
    cfile = cap.get("file")
    src = job / cfile if cfile else None
    if src is not None and src.exists() and src.suffix.lower() == ".srt":
        shutil.copyfile(src, handoff / "captions.srt")
        report["captions"] = "captions.srt (copied)"
    elif (job / "work" / "captions.srt").exists():
        shutil.copyfile(job / "work" / "captions.srt", handoff / "captions.srt")
        report["captions"] = "captions.srt (copied)"
    else:
        ass = src if src is not None and src.exists() and src.suffix.lower() == ".ass" else job / "work" / "captions.ass"
        if cap.get("enabled") and ass.exists():
            n = ass_to_srt(ass, handoff / "captions.srt")
            report["captions"] = f"captions.srt ({n} cues, converted from {ass.name})"


def write_readme(handoff: Path, plan: dict, report: dict):
    lines = [
        "StyleForge hand-off",
        "===================",
        f"Timeline: {report['clips']} clips, {report['duration_s']} s at {report['fps']} fps (timing from {report['timing_from']}).",
        "",
        "Files",
        "- timeline.otio : OpenTimelineIO (Resolve: File > Import > Timeline; Premiere/Final Cut via an OTIO converter).",
        "  V1 source clips with speed and dissolves; V2 baked clips (disabled: enable to see zooms/reframes exactly as rendered);",
        "  Graphics tracks; Reference render (disabled); A1 clip audio, A2 music, A3+ SFX. Markers: text overlays and clip notes.",
        "- timeline.edl  : CMX 3600, V1 only, cuts only, one event per clip (fallback for any editor).",
        "- timeline.xml  : FCP 7 XML for Premiere Pro / Resolve, when present.",
        "- media/        : every file the timelines use (relink to this folder if your editor asks).",
        "- grade.cube    : the colour LUT (when the plan has one). captions.srt: captions (when the plan has them).",
        "",
        "What does NOT transfer",
    ] + [f"- {x}" for x in report["not_transferred"]]
    look = plan.get("look") or {}
    if look:
        lines += ["", "Look values to recreate after the LUT: " + ", ".join(f"{k}={v}" for k, v in look.items())]
    if report.get("missing_media"):
        lines += ["", "Missing media (not found in the job): " + ", ".join(report["missing_media"])]
    (handoff / "README.txt").write_text("\n".join(lines) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", required=True)
    ap.add_argument("--plan", default=None)
    ap.add_argument("--out", default=None, help="hand-off folder (default JOB/output/handoff)")
    ap.add_argument("--absolute-paths", action="store_true", help="file:// URLs instead of relative media/ paths")
    ap.add_argument("--no-edl", action="store_true")
    ap.add_argument("--no-xml", action="store_true")
    a = ap.parse_args()
    otio = otio_mod()
    job = Path(a.job).resolve()
    pp = Path(a.plan) if a.plan else job / "plan" / "edit_plan.json"
    try:
        plan = json.loads(pp.read_text())
    except (OSError, json.JSONDecodeError) as e:
        die(f"cannot read plan {pp}: {e}")
    if not plan.get("clips"):
        die("plan has no clips")
    tlj = job / "work" / "timeline.json"
    timeline = json.loads(tlj.read_text()) if tlj.exists() else None
    handoff = Path(a.out).resolve() if a.out else job / "output" / "handoff"
    if handoff.exists():
        if any(handoff.iterdir()) and not (handoff / "timeline.otio").exists():
            die(f"refusing to replace {handoff}: it is not empty and is not a previous hand-off folder")
        shutil.rmtree(handoff)
    handoff.mkdir(parents=True)
    tl, report = build(job, plan, timeline, handoff, a.absolute_paths)
    otio.adapters.write_to_file(tl, str(handoff / "timeline.otio"))
    files = ["timeline.otio"]
    if not a.no_edl:
        try:
            write_edl(otio, tl, handoff / "timeline.edl", report["fps"], report)
            files.append("timeline.edl")
        except Exception as e:  # noqa: BLE001 - adapter errors are reported, not fatal
            report["edl_error"] = f"{type(e).__name__}: {e}"[:300]
    if not a.no_xml:
        try:
            otio.adapters.write_to_file(tl, str(handoff / "timeline.xml"), adapter_name="fcp_xml")
            files.append("timeline.xml")
        except Exception as e:  # noqa: BLE001
            report["xml_error"] = f"{type(e).__name__}: {e}"[:300]
    extras(job, plan, handoff, report)
    write_readme(handoff, plan, report)
    back = otio.adapters.read_from_file(str(handoff / "timeline.otio"))
    v1 = back.tracks[0]
    check = {"clips_v1": sum(1 for x in v1 if isinstance(x, otio.schema.Clip)),
             "duration_frames": back.duration().value, "tracks": len(back.tracks)}
    report.pop("per_clip", None)
    ok(handoff=str(handoff), files=files, readback=check, **report)


if __name__ == "__main__":
    main()
