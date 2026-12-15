#!/usr/bin/env python3
"""Extract comparable job metrics from a StyleForge job folder (logs/events.jsonl, job.json, qc/, output/).

Used by T00 (frozen baseline) and the eval harness (T24). Read-only; never modifies the job.

    python3 evals/metrics.py --job workspace/jobs/<id> [--out evals/baseline/<case>.json]
"""
import argparse
import json
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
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
        r = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration,size,bit_rate",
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
            s["skills_loaded"] = len(sk) if isinstance(sk, list) else sk
            ag = e.get("agents")
            s["agents_loaded"] = len(ag) if isinstance(ag, list) else ag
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
        qc = json.loads((job / "qc" / "qc_report.json").read_text())
    out_file = job / "output" / "final.mp4"
    output = probe(out_file) if out_file.exists() else None
    total_cost = round(sum(s["cost_usd"] for s in stages.values()), 4)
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
        "output": output,
        "qc": {
            "passed": qc.get("passed"),
            "shots_detected": (qc.get("shots") or {}).get("shot_count"),
            "loudness_lufs": qc.get("loudness_lufs"),
            "duration_s": (qc.get("media") or {}).get("duration"),
            "issues": qc.get("issues"),
        } if qc else None,
    }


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
