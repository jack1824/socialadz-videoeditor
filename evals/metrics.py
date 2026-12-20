#!/usr/bin/env python3
"""Extract comparable job metrics from a StyleForge job folder (logs/events.jsonl, job.json, qc/, output/).

Used by T00 (frozen baseline) and the eval harness (T24, evals/run.py). Read-only; never modifies the job.

    python3 evals/metrics.py --job workspace/jobs/<id> [--out evals/baseline/<case>.json]

QC: reads v1 reports (shots.shot_count = cuts detected in the picture) and v2 reports (qc_version 2: shots come from
work/timeline.json; the picture detector only cross-checks it in timeline.detected_cuts). `qc.shots_detected` is
always "shots the detector found" (v2: detected_cuts + 1) and `qc.shots_planned` the timeline's shot count.
"""
import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)

FFPROBE = str(ROOT / "bin" / "ffprobe") if (ROOT / "bin" / "ffprobe").exists() else "ffprobe"


def read_events(job: Path):
    p = job / "logs" / "events.jsonl"
    out = []
    if not p.exists():
        return out
    for line in p.read_text(errors="replace").splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out


def probe(path: Path):
    try:
        r = run_ff([FFPROBE, "-v", "error", "-show_entries", "format=duration,size,bit_rate",
                    "-of", "json", str(path)], capture_output=True, text=True, timeout=60)
        f = json.loads(r.stdout or "{}").get("format", {})
        return {"bytes": int(f.get("size", 0)), "duration_s": round(float(f.get("duration", 0)), 3),
                "bitrate_mbps": round(int(f.get("bit_rate", 0)) / 1e6, 2)}
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}


def stage_metrics(events):
    stages = defaultdict(lambda: {"cost_usd": 0.0, "turns": 0, "duration_ms": 0, "denials": 0,
                                  "tool_calls": 0, "skill_calls": 0, "sessions": 0})
    order = []
    cur = None
    stage_start = {}
    for e in events:
        t = e.get("type")
        st = e.get("stage") or cur
        if t == "stage":
            cur = e["stage"]
            if cur not in order:
                order.append(cur)
            stage_start.setdefault(cur, e.get("t"))
            stages[cur]
            continue
        if st is None:
            continue
        s = stages[st]
        if t == "session":
            s["sessions"] += 1
            s["model"] = e.get("model")
            sk = e.get("skills")
            n = len(sk) if isinstance(sk, list) else (sk if sk is not None else e.get("skills_count"))
            s["skills_loaded"] = n
            s["skills_loaded_max"] = max(s.get("skills_loaded_max") or 0, n or 0)
            ps = e.get("plugin_skills")
            if ps is not None or isinstance(sk, list):
                pn = len(ps) if isinstance(ps, list) else sum(1 for x in sk if ":" in str(x))
                s["plugin_skills_max"] = max(s.get("plugin_skills_max") or 0, pn)
            ag = e.get("agents")
            s["agents_loaded"] = len(ag) if isinstance(ag, list) else ag
            if isinstance(e.get("mcp_servers"), list):
                s["mcp_servers"] = sorted(set(s.get("mcp_servers", [])) | set(map(str, e["mcp_servers"])))
            if "effort" in e:
                s["effort"] = e["effort"]
        elif t == "result":
            s["cost_usd"] = round(s["cost_usd"] + float(e.get("cost_usd") or 0), 4)
            s["turns"] += int(e.get("turns") or 0)
            s["duration_ms"] += int(e.get("duration_ms") or 0)
            s["subtype"] = e.get("subtype")
        elif t == "denied":
            s["denials"] += 1
        elif t == "tool":
            s["tool_calls"] += 1
            if e.get("name") == "Skill":
                s["skill_calls"] += 1
    return order, stages


def build(job: Path):
    job = job.resolve()
    events = read_events(job)
    order, stages = stage_metrics(events)
    tools = Counter(e.get("name") for e in events if e.get("type") == "tool")
    # Count real runs only: a Bash call that executes tools/render_edl.py --job (not Reads or greps of the file),
    # or an orchestrator tool event named render_edl.py.
    render_edl = sum(1 for e in events if e.get("type") == "tool" and (
        str(e.get("name")).startswith("render_edl") or
        (e.get("name") == "Bash" and "tools/render_edl.py --job" in str(e.get("detail") or ""))))
    jobj = json.loads((job / "job.json").read_text()) if (job / "job.json").exists() else {}
    plan = {}
    if (job / "plan" / "edit_plan.json").exists():
        try:
            plan = json.loads((job / "plan" / "edit_plan.json").read_text())
        except json.JSONDecodeError:
            plan = {}
    qc = {}
    if (job / "qc" / "qc_report.json").exists():
        try:
            qc = json.loads((job / "qc" / "qc_report.json").read_text())
        except json.JSONDecodeError:
            qc = {}
    out_file = job / "output" / "final.mp4"
    output = probe(out_file) if out_file.exists() else None
    total_cost = round(sum(s["cost_usd"] for s in stages.values()), 4)
    sessions = [s for s in stages.values() if s.get("sessions")]
    return {
        "job": str(job.relative_to(ROOT)) if str(job).startswith(str(ROOT)) else str(job),
        "status": jobj.get("status"),
        "stages_run": order,
        "stages": {k: stages[k] for k in order} | {k: v for k, v in stages.items() if k not in order},
        "total_cost_usd": total_cost,
        "total_denials": sum(s["denials"] for s in stages.values()),
        "total_skill_calls": sum(s["skill_calls"] for s in stages.values()),
        "render_edl_invocations": render_edl,
        "tool_counts": dict(tools.most_common()),
        "plan_clip_count": len(plan.get("clips", [])),
        "skills_loaded_max": max((s.get("skills_loaded_max") or s.get("skills_loaded") or 0 for s in sessions), default=None),
        "plugin_skills_max": max((s.get("plugin_skills_max") or 0 for s in sessions), default=None),
        "usage": usage_summary(jobj),
        "stage_seconds": stage_seconds(jobj),
        "output": output,
        "qc": qc_summary(qc) if qc else None,
    }


def qc_summary(qc: dict) -> dict:
    """The QC fields evals compare. v1 and v2 reports give the same keys (v2-only ones are None for v1)."""
    v = qc.get("qc_version", 1)
    tl = qc.get("timeline") or {}
    f = qc.get("file") or {}
    shots = (qc.get("shots") or {}).get("shot_count")
    cuts = tl.get("detected_cuts")
    if v >= 2:
        detected = cuts + 1 if isinstance(cuts, int) else None
        planned = tl.get("planned_shots", shots if tl.get("source") == "work/timeline.json" else None)
    else:  # v1 counted shots from cuts it detected in the picture
        detected, planned = shots, None
    checks = qc.get("checks") or {}
    return {
        "qc_version": v,
        "passed": qc.get("passed"),
        "shots_detected": detected,
        "cuts_detected": cuts,
        "shots_planned": planned,
        "cut_agreement": tl.get("agreement"),
        "loudness_lufs": qc.get("loudness_lufs"),
        "true_peak_dbtp": (qc.get("audio") or {}).get("true_peak_dbtp"),
        "duration_s": (qc.get("media") or {}).get("duration"),
        "file_mb": f.get("mb"),
        "file_bytes": f.get("bytes"),
        "video_mbps": f.get("video_mbps"),
        "platform": (qc.get("platform") or {}).get("id"),
        "checks": {k: (c.get("passed") if isinstance(c, dict) else c) for k, c in checks.items()},
        "issues": qc.get("issues"),
        "notes_count": len(qc.get("notes") or []),
    }


def usage_summary(jobj: dict) -> dict | None:
    """job.json usage[] (T03): one entry per Claude stage run, also for failed or stopped runs."""
    usage = jobj.get("usage")
    if not isinstance(usage, list):
        return None
    by_stage: dict = {}
    for u in usage:
        if not isinstance(u, dict):
            continue
        st = by_stage.setdefault(str(u.get("stage")), {"runs": 0, "cost_usd": 0.0, "turns": 0, "duration_ms": 0,
                                                        "denials": 0, "subtypes": []})
        st["runs"] += 1
        st["cost_usd"] = round(st["cost_usd"] + float(u.get("total_cost_usd") or 0), 4)
        st["turns"] += int(u.get("num_turns") or 0)
        st["duration_ms"] += int(u.get("duration_ms") or 0)
        st["denials"] += int(u.get("denials") or 0)
        st["subtypes"].append(u.get("subtype"))
        for k in ("model", "effort", "max_budget_usd"):
            if u.get(k) is not None:
                st[k] = u[k]
    return {"runs": len(usage), "total_cost_usd": round(sum(s["cost_usd"] for s in by_stage.values()), 4),
            "job_cost_usd": jobj.get("cost_usd"), "by_stage": by_stage}


def stage_seconds(jobj: dict) -> dict:
    """Wall time per stage run from job.json history (startedAt/endedAt); repeated stages add up."""
    from datetime import datetime
    out: dict = {}
    for h in jobj.get("history") or []:
        try:
            a = datetime.fromisoformat(str(h["startedAt"]).replace("Z", "+00:00"))
            b = datetime.fromisoformat(str(h["endedAt"]).replace("Z", "+00:00"))
        except (KeyError, ValueError, TypeError):
            continue
        out[h.get("stage")] = round(out.get(h.get("stage"), 0) + (b - a).total_seconds(), 2)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", required=True)
    ap.add_argument("--out")
    a = ap.parse_args()
    m = build(Path(a.job))
    txt = json.dumps(m, indent=2)
    if a.out:
        Path(a.out).write_text(txt + "\n")
    print(txt)


if __name__ == "__main__":
    sys.exit(main())
