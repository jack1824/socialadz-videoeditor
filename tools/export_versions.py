#!/usr/bin/env python3
"""Export step: platform versions, a cover frame, A/B variants and a pre-publish checklist. Local, no Claude.

  --versions [all|name,...]  render plan.versions[] = [{name, platform, aspect, overrides}] from the master plan:
                             the frame size for the aspect, the platform profile (safe zone, caption position, bitrate
                             cap), captions re-wrapped for the new width from the master's work/transcript.json
                             (no new transcription), subject focus recomputed from analysis/subjects.json when the
                             clip's focus came from find_subject.py, plus the version's overrides
                             ({"clips": {"3": {"focus_x": 0.2}}, "texts": {"0": {"y": 0.3}}, "overlays": {...},
                             "captions": {"style": {...}}, any other key replaced}). Each renders in
                             work/versions/<name>/ to output/versions/<name>.mp4 (+ <name>_cover.jpg).
  --cover [T]                output/cover.jpg (full output size) from output/final.mp4 at T seconds; default
                             plan.cover.t, else the hook text (first texts[] item, 0.5 s in), else the first caption,
                             else 0.5 s. Writes plan.cover {t, file}.
  --variant NAME --change hook_text|first_clip|cta|cover --value JSON [--render]
                             copy the plan with exactly ONE field group changed -> plan/variants/NAME.json and an entry
                             in plan/variants.json (what changed, from, to); --render makes output/variants/NAME.mp4.
  --checklist                output/publish_checklist.json + .md: rights (tools/sfx_library.py: an ad with unlicensed
                             music or a draft voice is BLOCKED), consent of identifiable people (a reminder, never a
                             block), paid-partnership / commercial label and AI disclosure per platform profile,
                             captions reviewed, QC, versions.

Usage:
  python3 tools/export_versions.py --job JOB --versions all --cover --checklist
  python3 tools/export_versions.py --job JOB --variant hook-b --change hook_text --value '"Stop scrolling: 3 tips"'
"""
from __future__ import annotations

import argparse
import copy
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, media_info, ok, write_json  # noqa: E402
import platforms  # noqa: E402

TOOLS = Path(__file__).resolve().parent
SIZES = {"9:16": (1080, 1920), "1:1": (1080, 1080), "16:9": (1920, 1080), "4:5": (1080, 1350)}
GROUPS = ("hook_text", "first_clip", "cta", "cover")
NAME_OK = set("abcdefghijklmnopqrstuvwxyz0123456789-_")


def read_json(p: Path, default=None):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def safe_name(n: str) -> str:
    n = str(n or "").strip().lower()
    if not n or len(n) > 40 or not set(n) <= NAME_OK:
        die(f"name '{n}': use 1-40 lowercase letters, digits, - or _")
    return n


def tool(script: str, *args: str, env: dict | None = None) -> dict:
    p = subprocess.run([sys.executable, str(TOOLS / script), *args], capture_output=True, text=True,
                       env={**os.environ, **(env or {})})
    try:
        r = json.loads(p.stdout)
    except json.JSONDecodeError:
        r = {"ok": False, "error": (p.stdout + p.stderr)[-800:]}
    if p.returncode != 0 and r.get("ok") is not False:
        r = {"ok": False, "error": (p.stdout + p.stderr)[-800:]}
    return r


# ---------------------------------------------------------------- versions
def apply_overrides(plan: dict, ov: dict) -> dict:
    for key, val in (ov or {}).items():
        if key in ("clips", "texts", "overlays") and isinstance(val, dict):
            items = plan.get(key) or []
            for idx, patch in val.items():
                i = int(idx)
                if 0 <= i < len(items) and isinstance(patch, dict):
                    items[i] = {**items[i], **patch}
                    if key == "clips" and ("focus_x" in patch or "focus_y" in patch):
                        items[i].pop("focus_path", None)
        elif key == "captions" and isinstance(val, dict):
            cap = plan.setdefault("captions", {})
            for k, v in val.items():
                cap[k] = {**(cap.get(k) or {}), **v} if isinstance(v, dict) and isinstance(cap.get(k), dict) else v
        elif key == "output" and isinstance(val, dict):
            plan["output"] = {**plan.get("output", {}), **val}
        else:
            plan[key] = val
    return plan


def version_plan(job: Path, master: dict, v: dict) -> dict:
    name = safe_name(v.get("name"))
    aspect = v.get("aspect") or "9:16"
    if aspect not in SIZES:
        die(f"version {name}: aspect must be one of {', '.join(SIZES)}")
    W, H = SIZES[aspect]
    p = copy.deepcopy({k: val for k, val in master.items() if k != "versions"})
    o = p.setdefault("output", {})
    o.update(width=W, height=H, path=f"output/versions/{name}.mp4")
    if v.get("platform"):
        o["platform"] = v["platform"]
    o.pop("max_bitrate_mbps", None)  # the version's profile sets the cap
    subjects = read_json(job / "analysis" / "subjects.json", {}) or {}
    by_clip = {s.get("clip"): s for s in subjects.get("clips") or [] if s.get("subject")}
    if by_clip:
        from find_subject import focus_for
        for i, c in enumerate(p.get("clips") or []):
            s = by_clip.get(i)
            if c.get("focus_from") == "find_subject" and s and s.get("static") and s.get("source_size"):
                sw, sh = s["source_size"]
                c["focus_x"], c["focus_y"] = focus_for(s["subject"]["x"], s["subject"]["y"], sw, sh, W, H)
    return apply_overrides(p, v.get("overrides") or {})


def render_version(job: Path, plan: dict, name: str, workdir: str, plan_dir: Path) -> dict:
    plan_dir.mkdir(parents=True, exist_ok=True)
    pp = plan_dir / f"{name}.json"
    write_json(pp, plan)
    wdir = job / workdir
    wdir.mkdir(parents=True, exist_ok=True)
    master_tr = job / "work" / "transcript.json"
    if master_tr.exists() and not (wdir / "transcript.json").exists():
        shutil.copy(master_tr, wdir / "transcript.json")  # same cut, same words: captions re-wrap, no transcription
    started = time.time()
    r = tool("render_edl.py", "--job", str(job), "--plan", str(pp), "--workdir", workdir, "--stage", "all")
    if not r.get("ok", True) or "error" in r:
        return {"name": name, "ok": False, "error": r.get("error")}
    fin = r.get("finish") or {}
    cap = r.get("captions") or {}
    return {"name": name, "ok": True, "output": fin.get("output"), "plan": str(pp.relative_to(job)),
            "size": fin.get("size"), "platform": fin.get("platform"), "file": {k: (fin.get("file") or {}).get(k)
                                                                             for k in ("mb", "video_mbps")},
            "captions": {"transcribed": cap.get("transcribed"), "check": cap.get("check")} if cap else None,
            "safe_zone_warnings": fin.get("safe_zone_warnings"), "warnings": fin.get("warnings"),
            "render_s": round(time.time() - started, 1)}


# ---------------------------------------------------------------- cover
def default_cover_time(job: Path, plan: dict) -> tuple[float, str]:
    if (plan.get("cover") or {}).get("t") is not None:
        return float(plan["cover"]["t"]), "plan.cover.t"
    texts = sorted(plan.get("texts") or [], key=lambda t: float(t.get("start", 0)))
    if texts:
        t = texts[0]
        s, e = float(t.get("start", 0)), float(t.get("end", float(t.get("start", 0)) + 1))
        return round(s + min(0.5, (e - s) / 2), 3), "hook text"
    srt = job / "work" / "captions.srt"
    if srt.exists():
        import re
        m = re.search(r"(\d\d):(\d\d):(\d\d),(\d\d\d) --> (\d\d):(\d\d):(\d\d),(\d\d\d)", srt.read_text())
        if m:
            a = int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3]) + int(m[4]) / 1000
            b = int(m[5]) * 3600 + int(m[6]) * 60 + int(m[7]) + int(m[8]) / 1000
            return round((a + b) / 2, 3), "first caption"
    return 0.5, "default 0.5 s"


def cover(job: Path, plan: dict, video: Path, out: Path, t: float | None) -> dict:
    if not video.exists():
        die(f"no video to take the cover from: {video} (render first)")
    how = "argument"
    if t is None:
        t, how = default_cover_time(job, plan)
    dur = float(media_info(video).get("duration") or 0)
    t = min(max(t, 0.0), max(dur - 0.05, 0.0))
    out.parent.mkdir(parents=True, exist_ok=True)
    p = subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.3f}", "-i", str(video), "-frames:v", "1", "-q:v", "2",
                        str(out)], capture_output=True, text=True)
    if p.returncode != 0 or not out.exists():
        die(f"cover failed: {p.stderr[-300:]}")
    mi = media_info(out)
    return {"file": str(out), "t": round(t, 3), "chosen_by": how, "size": [mi.get("width"), mi.get("height")]}


# ---------------------------------------------------------------- variants
def hook_index(plan: dict) -> int | None:
    texts = plan.get("texts") or []
    return min(range(len(texts)), key=lambda i: float(texts[i].get("start", 0))) if texts else None


def cta_index(plan: dict) -> int | None:
    texts = plan.get("texts") or []
    if not texts:
        return None
    tagged = [i for i, t in enumerate(texts) if str(t.get("role", "")).lower() == "cta"]
    return tagged[0] if tagged else max(range(len(texts)), key=lambda i: float(texts[i].get("start", 0)))


def group_values(plan: dict) -> dict:
    """The comparable value of every variant field group, plus 'other' = everything else."""
    p = copy.deepcopy(plan)
    out = {}
    h, c = hook_index(p), cta_index(p)
    out["hook_text"] = (p.get("texts") or [{}])[h].get("text") if h is not None else None
    out["cta"] = (p.get("texts") or [{}])[c].get("text") if c is not None and c != h else None
    out["first_clip"] = (p.get("clips") or [None])[0]
    out["cover"] = (p.get("cover") or {}).get("t")
    texts = p.get("texts") or []
    for i in {h, c} - {None}:
        texts[i] = {k: v for k, v in texts[i].items() if k != "text"}
    rest = {k: v for k, v in p.items() if k not in ("cover",)}
    if rest.get("clips"):
        rest["clips"] = rest["clips"][1:]
    out["other"] = json.dumps(rest, sort_keys=True)
    return out


def diff_groups(a: dict, b: dict) -> list[str]:
    ga, gb = group_values(a), group_values(b)
    return [g for g in (*GROUPS, "other") if json.dumps(ga[g], sort_keys=True) != json.dumps(gb[g], sort_keys=True)]


def make_variant(job: Path, plan: dict, name: str, group: str, value) -> dict:
    if group not in GROUPS:
        die(f"--change must be one of {', '.join(GROUPS)}")
    v = copy.deepcopy(plan)
    if group in ("hook_text", "cta"):
        i = hook_index(v) if group == "hook_text" else cta_index(v)
        if i is None or (group == "cta" and i == hook_index(v)):
            die(f"the plan has no {'hook text' if group == 'hook_text' else 'separate CTA text'} to change")
        before, v["texts"][i] = v["texts"][i].get("text"), {**v["texts"][i], "text": str(value)}
        path = f"texts[{i}].text"
    elif group == "first_clip":
        if not isinstance(value, dict):
            die("first_clip: --value must be a JSON object, e.g. '{\"src\": \"input/b.mp4\", \"in\": 2, \"out\": 3.5}'")
        before = v["clips"][0]
        v["clips"][0] = {**v["clips"][0], **value}
        path = "clips[0]"
    else:
        before = (v.get("cover") or {}).get("t")
        v["cover"] = {**(v.get("cover") or {}), "t": float(value)}
        path = "cover.t"
    changed = diff_groups(plan, v)
    if changed != [group]:
        die(f"the variant would change {changed}, not exactly '{group}'")
    vdir = job / "plan" / "variants"
    vdir.mkdir(parents=True, exist_ok=True)
    write_json(vdir / f"{name}.json", v)
    reg_p = job / "plan" / "variants.json"
    reg = read_json(reg_p, {}) or {}
    items = [x for x in reg.get("variants") or [] if x.get("name") != name]
    entry = {"name": name, "plan": f"plan/variants/{name}.json", "changed": group, "path": path, "from": before,
             "to": value, "created": time.strftime("%Y-%m-%dT%H:%M:%S")}
    items.append(entry)
    write_json(reg_p, {"parent": "plan/edit_plan.json", "rule": "each variant changes exactly one field group",
                       "variants": items})
    return {**entry, "plan_path": str(vdir / f"{name}.json")}


# ---------------------------------------------------------------- checklist
def checklist(job: Path, plan: dict, versions: list[dict]) -> dict:
    jobj = read_json(job / "job.json", {}) or {}
    opts = jobj.get("options") or {}
    prof = platforms.resolve(job, plan)
    items = []

    def add(id_: str, status: str, text: str, **extra):
        items.append({"id": id_, "status": status, "text": text, **extra})

    import sfx_library
    rights = sfx_library.check_rights(job)
    if rights.get("blocked"):
        add("rights", "blocked", rights["message"])
    elif rights.get("warnings"):
        add("rights", "warn", "Rights recorded with warnings: " + " ".join(rights["warnings"]))
    else:
        add("rights", "ok", "Music and sound effects have licence records (rights.json).")
    add("music_rule", "todo", prof.get("music_rule") or "Use only music you have the rights to.")
    add("consent", "todo", "People who can be recognised in the footage (clients, staff, passers-by): make sure they "
        "agreed to appear in this video. A reminder only; it does not block the export.")
    if prof.get("ad") or opts.get("ad"):
        add("commercial_label", "todo", "This is an ad: run it through the platform's ad tools, or turn on the paid-"
            "partnership / commercial-content label when you post it. " + (prof.get("cta_notes") or ""))
    else:
        add("commercial_label", "todo", "If this post promotes a brand or was paid for, turn on the platform's paid-"
            "partnership / commercial-content label.")
    vo = (plan.get("audio") or {}).get("voiceover") or {}
    ai = prof.get("disclosure_notes") or "Label realistic AI-generated or altered content."
    if vo.get("src") and vo.get("draft"):
        add("ai_disclosure", "warn", "The voice-over is a generated draft voice (Kokoro): replace it with a real "
            "recording, or label the post as containing AI-generated audio. " + ai)
    else:
        add("ai_disclosure", "todo", ai + " Colour grading, captions and upscaling need no label.")
    cap = plan.get("captions") or {}
    tr = job / "work" / "transcript.json"
    if cap.get("enabled") and tr.exists():
        o = plan.get("output") or {}
        r = tool("make_captions.py", "--transcript", str(tr), "--list", "--width", str(o.get("width", 1080)),
                 "--height", str(o.get("height", 1920)), "--style", json.dumps(cap.get("style") or {}),
                 "--platform", prof["id"])
        chk = r.get("check") or {}
        flagged = len(chk.get("too_fast") or []) + len(chk.get("review") or []) + len(chk.get("low_confidence") or [])
        edited = bool((read_json(tr, {}) or {}).get("edited"))
        add("captions", "ok" if not flagged else "warn",
            ("Captions were checked and corrected." if edited else "Captions come straight from speech recognition: "
             "read them once.") + (f" {flagged} caption chunk(s) are flagged (too fast, numbers/symbols or unsure "
                                   "words)." if flagged else ""), flagged=flagged, edited=edited)
    elif cap.get("enabled"):
        add("captions", "warn", "Captions are on but there is no transcript yet: render first.")
    qc = read_json(job / "qc" / "qc_report.json")
    if qc is not None:
        add("qc", "ok" if qc.get("passed") else "warn", "QC passed." if qc.get("passed") else
            "QC found issues: " + "; ".join(qc.get("issues") or [])[:600])
    else:
        add("qc", "todo", "QC has not run on the final video (tools/qc.py).")
    for v in versions:
        bad = (v.get("platform") or {}).get("issues") or []
        sz = v.get("safe_zone_warnings") or []
        add(f"version:{v.get('name')}", "warn" if (bad or sz or not v.get("ok")) else "ok",
            f"Version {v.get('name')} ({v.get('size')}): " + ("; ".join(bad + sz) or v.get("error") or "OK"))
    blocked = [i for i in items if i["status"] == "blocked"]
    status = "blocked" if blocked else "ready"
    doc = {"status": status, "platform": prof["id"], "ad": bool(prof.get("ad") or opts.get("ad")), "items": items,
           "created": time.strftime("%Y-%m-%dT%H:%M:%S")}
    out = job / "output" / "publish_checklist.json"
    write_json(out, doc)
    icon = {"ok": "[x]", "todo": "[ ]", "warn": "[!]", "blocked": "[BLOCKED]"}
    md = [f"# Before you publish ({prof.get('label') or prof['id']})", "",
          "Status: **" + ("BLOCKED: fix the items marked BLOCKED first" if blocked else "ready, with reminders") + "**", ""]
    md += [f"- {icon[i['status']]} {i['text']}" for i in items]
    (job / "output" / "publish_checklist.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    return {**doc, "file": str(out)}


def main():
    ap = argparse.ArgumentParser(description="Versions, cover, variants and the pre-publish checklist (local).")
    ap.add_argument("--job", required=True)
    ap.add_argument("--versions", nargs="?", const="all", default=None, help="all, or comma-separated names")
    ap.add_argument("--cover", nargs="?", const="auto", default=None, help="cover time in seconds (default: hook text)")
    ap.add_argument("--variant")
    ap.add_argument("--change", choices=GROUPS)
    ap.add_argument("--value", help="JSON value for --change")
    ap.add_argument("--render", action="store_true", help="--variant: also render it")
    ap.add_argument("--checklist", action="store_true")
    a = ap.parse_args()
    job = Path(a.job).resolve()
    pp = job / "plan" / "edit_plan.json"
    plan = read_json(pp)
    if not isinstance(plan, dict):
        die(f"cannot read {pp}")
    res: dict = {}
    if a.variant:
        if not a.change or a.value is None:
            die("--variant needs --change and --value")
        try:
            value = json.loads(a.value)
        except json.JSONDecodeError:
            value = a.value  # a bare string
        name = safe_name(a.variant)
        res["variant"] = make_variant(job, plan, name, a.change, value)
        if a.render:
            vp = read_json(Path(res["variant"]["plan_path"]))
            vp["output"] = {**vp.get("output", {}), "path": f"output/variants/{name}.mp4"}
            res["variant"]["render"] = render_version(job, vp, name, f"work/variants/{name}", job / "plan" / "variants" / "render")
    versions = []
    if a.versions:
        want = None if a.versions == "all" else {safe_name(n) for n in a.versions.split(",")}
        for v in plan.get("versions") or []:
            if want is not None and safe_name(v.get("name")) not in want:
                continue
            vp = version_plan(job, plan, v)
            name = safe_name(v["name"])
            r = render_version(job, vp, name, f"work/versions/{name}", job / "plan" / "versions")
            if r.get("ok") and r.get("output"):
                r["cover"] = cover(job, vp, Path(r["output"]), job / "output" / "versions" / f"{name}_cover.jpg",
                                   None if a.cover in (None, "auto") else float(a.cover))
            versions.append(r)
        if not versions:
            die("no versions to export: add plan.versions [{name, platform, aspect, overrides}]")
        res["versions"] = versions
    if a.cover is not None:
        t = None if a.cover == "auto" else float(a.cover)
        out_v = job / ((plan.get("output") or {}).get("path") or "output/final.mp4")
        res["cover"] = cover(job, plan, out_v, job / "output" / "cover.jpg", t)
        plan["cover"] = {**(plan.get("cover") or {}), "t": res["cover"]["t"], "file": "output/cover.jpg"}
        write_json(pp, plan)
    if a.checklist:
        res["checklist"] = checklist(job, plan, versions)
    if not res:
        die("nothing to do: give --versions, --cover, --variant or --checklist")
    ok(**res)


if __name__ == "__main__":
    main()
