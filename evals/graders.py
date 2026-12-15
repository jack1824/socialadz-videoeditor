#!/usr/bin/env python3
"""Deterministic graders for eval runs (T24). Pure functions over the run record that evals/run.py builds; no I/O.

Each grader returns one or more grade dicts:
    {"grader": name, "status": "pass" | "fail" | "warn" | "skip" | "unknown", "value": ..., "expected": ...,
     "baseline": ..., "note": "...", "task": "T0x" (the backlog task the number tracks, if any)}

- pass / fail: a hard expectation was met or missed (fails make the case verdict "fail").
- warn: a soft regression (e.g. slower than the baseline) or a missing number; never fails the case.
- skip: not applicable to this case (e.g. no Claude stage ran).
- unknown: the grader cannot decide (the rubric judge stub always says this until T13 lands).

Graders:
  status            job ended in the expected status (default "done")
  qc_passed         QC v2 overall result; qc.<check> one grade per hard check in qc_report.json "checks"
  length            output duration inside case.expect.length_s [min, max]
  frame / platform  output frame size = case.expect.frame; the job's platform profile = case.expect.platform
  captions          plan captions on/off = case.expect.captions (when set)
  cost              total Claude cost <= case.expect.max_cost_usd (default the per-job cap) and vs the baseline
  cost_stage        per-stage Claude cost vs the baseline (warn when higher)
  duration          wall time vs the baseline (warn when more than 50% slower; Macs are noisy)
  denials           policy denials <= case.expect.denials_max
  skills_per_session  every Claude session loads <= case.expect.skills_per_session_max skills (8), no plugin skills
  output_bytes      final file <= the platform profile's file cap and <= case.expect.output_bytes_max
  video_bitrate     average video bitrate <= the profile's export cap for the fps (2% tolerance, as QC)
  render_cost       Claude cost of rendering (stages render/fix/finish) = case.expect.render_stage_cost_usd
                    (0 after T05: finish is deterministic; a Claude repair is reported in the note)
  claude_free       cases marked claude: false ran no Claude session and cost $0
  rubric            T13 rubric critic: optional, a stub that returns "unknown"
"""
from __future__ import annotations

DEFAULT_JOB_CAP_USD = 6.0  # user decision Q2
SKILLS_MAX = 8
SLOWER_WARN = 1.5          # wall time more than 1.5x the baseline -> warn
BITRATE_TOLERANCE = 1.02   # same as tools/platforms.py


def grade(grader, status, value=None, expected=None, baseline=None, note="", task=None) -> dict:
    g = {"grader": grader, "status": status, "value": value, "expected": expected}
    if baseline is not None:
        g["baseline"] = baseline
    if note:
        g["note"] = note
    if task:
        g["task"] = task
    return g


def _num(v):
    try:
        return None if v is None or isinstance(v, bool) else float(v)
    except (TypeError, ValueError):
        return None


def _bm(baseline: dict | None) -> dict:
    """The metrics block of a baseline file (evals/baseline/<case>.json), or {}."""
    if not isinstance(baseline, dict):
        return {}
    return baseline.get("metrics") if isinstance(baseline.get("metrics"), dict) else baseline


# ---------------------------------------------------------------- individual graders
def g_status(run: dict, case: dict, baseline=None) -> list[dict]:
    want = (case.get("expect") or {}).get("status", "done")
    got = run.get("job", {}).get("status")
    stop = run.get("stopped")
    note = f"stopped: {stop['reason']} - {stop.get('detail', '')}" if stop else (run.get("job", {}).get("error") or "")
    return [grade("status", "pass" if got == want else "fail", got, want, note=note)]


def g_qc(run: dict, case: dict, baseline=None) -> list[dict]:
    qc = run.get("qc") or {}
    if not qc:
        return [grade("qc_passed", "skip" if run.get("job", {}).get("status") != "done" else "warn", None, True,
                      note="no QC report (QC did not run)")]
    out = [grade("qc_passed", "pass" if qc.get("passed") else "fail", qc.get("passed"), True,
                 note="; ".join(map(str, qc.get("issues") or []))[:400])]
    for name, passed in sorted((qc.get("checks") or {}).items()):
        if passed is None:
            out.append(grade(f"qc.{name}", "skip", None, True, note="not measured"))
        else:
            out.append(grade(f"qc.{name}", "pass" if passed else "fail", bool(passed), True))
    planned, clips = qc.get("shots_planned"), run.get("metrics", {}).get("plan_clip_count")
    if planned is not None and clips:
        out.append(grade("qc.shots_vs_plan", "pass" if planned == clips else "fail", planned, clips,
                         baseline=_bm(baseline).get("qc", {}).get("shots_detected") if baseline else None,
                         note="QC shot count (timeline) vs plan clips; the baseline value is what QC v1 detected",
                         task="T07"))
    return out


def g_length(run: dict, case: dict, baseline=None) -> list[dict]:
    rng = (case.get("expect") or {}).get("length_s")
    dur = _num((run.get("output") or {}).get("duration_s"))
    if not rng:
        return []
    if dur is None:
        return [grade("length", "fail" if run.get("job", {}).get("status") == "done" else "skip", None, rng,
                      note="no output video")]
    lo, hi = float(rng[0]), float(rng[1])
    return [grade("length", "pass" if lo <= dur <= hi else "fail", round(dur, 3), rng)]


def g_frame(run: dict, case: dict, baseline=None) -> list[dict]:
    want = (case.get("expect") or {}).get("frame")
    o = run.get("output") or {}
    if not want:
        return []
    if not o.get("width"):
        return [grade("frame", "skip", None, list(want), note="no output video")]
    got = [o.get("width"), o.get("height")]
    return [grade("frame", "pass" if got == list(want) else "fail", got, list(want))]


def g_platform(run: dict, case: dict, baseline=None) -> list[dict]:
    want = (case.get("expect") or {}).get("platform")
    got = (run.get("platform") or {}).get("id")
    if not want or not got:
        return []
    return [grade("platform", "pass" if got == want else "fail", got, want, task="T08")]


def g_captions(run: dict, case: dict, baseline=None) -> list[dict]:
    want = (case.get("expect") or {}).get("captions")
    if want is None or run.get("job", {}).get("status") != "done":
        return []
    got = (run.get("plan") or {}).get("captions_enabled")
    return [grade("captions", "pass" if bool(got) == bool(want) else "fail", got, want)]


def g_cost(run: dict, case: dict, baseline=None) -> list[dict]:
    exp = case.get("expect") or {}
    cap = next((c for c in (_num(exp.get("max_cost_usd")), _num(run.get("job_cap_usd"))) if c is not None),
               DEFAULT_JOB_CAP_USD)
    cost = _num(run.get("usage", {}).get("total_cost_usd")) or 0.0
    base = _num(_bm(baseline).get("total_cost_usd"))
    out = [grade("cost", "pass" if cost <= cap + 1e-9 else "fail", round(cost, 4), f"<= {cap:g}", base,
                 note=(f"{cost - base:+.2f} USD vs baseline" if base is not None else ""))]
    base_stages = (_bm(baseline).get("stages") or {})
    for st, u in sorted((run.get("usage", {}).get("by_stage") or {}).items()):
        b = _num((base_stages.get(st) or {}).get("cost_usd"))
        c = _num(u.get("cost_usd")) or 0.0
        status = "pass" if b is None or c <= b * 1.1 + 0.01 else "warn"
        out.append(grade(f"cost_stage.{st}", status, round(c, 4), "<= baseline" if b is not None else None, b))
    return out


def g_duration(run: dict, case: dict, baseline=None) -> list[dict]:
    wall = _num(run.get("wall_seconds"))
    bm = _bm(baseline)
    base_stage = bm.get("stage_seconds") or {}
    base_total = _num(bm.get("wall_seconds")) or (sum(base_stage.values()) if base_stage else None)
    if base_total is None:  # T00 baseline: per-stage duration_ms of the Claude stages
        ms = [_num((s or {}).get("duration_ms")) for s in (bm.get("stages") or {}).values()]
        base_total = sum(x for x in ms if x) / 1000 if any(ms) else None
    if wall is None:
        return [grade("duration", "warn", None, None, base_total, note="no wall time")]
    max_s = _num((case.get("expect") or {}).get("max_wall_seconds"))
    if max_s is not None and wall > max_s:
        return [grade("duration", "fail", round(wall, 1), f"<= {max_s:g}", base_total)]
    if base_total:
        slower = wall > base_total * SLOWER_WARN
        return [grade("duration", "warn" if slower else "pass", round(wall, 1), f"<= {SLOWER_WARN}x baseline",
                      round(base_total, 1), note=f"{wall / base_total:.2f}x baseline")]
    return [grade("duration", "pass", round(wall, 1), f"<= {max_s:g}" if max_s else None, note="no baseline")]


def g_denials(run: dict, case: dict, baseline=None) -> list[dict]:
    mx = (case.get("expect") or {}).get("denials_max")
    n = run.get("denials", {}).get("total")
    base = _bm(baseline).get("total_denials")
    if n is None:
        return [grade("denials", "warn", None, mx, base, note="no events log")]
    if mx is None:
        return [grade("denials", "pass", n, None, base, task="T02")]
    return [grade("denials", "pass" if n <= mx else "fail", n, f"<= {mx}", base, task="T02")]


def g_skills(run: dict, case: dict, baseline=None) -> list[dict]:
    mx = int((case.get("expect") or {}).get("skills_per_session_max", SKILLS_MAX))
    sessions = run.get("sessions") or []
    base = _bm(baseline).get("skills_loaded_max")
    if base is None:
        base = max((_num((s or {}).get("skills_loaded")) or 0 for s in (_bm(baseline).get("stages") or {}).values()),
                   default=None) or None
    if not sessions:
        return [grade("skills_per_session", "skip", None, f"<= {mx}", base, note="no Claude session", task="T01")]
    worst = max(sessions, key=lambda s: s.get("skills_count") or 0)
    n = worst.get("skills_count") or 0
    plug = max((len(s.get("plugin_skills") or []) for s in sessions), default=0)
    out = [grade("skills_per_session", "pass" if n <= mx else "fail", n, f"<= {mx}", base,
                 note=f"largest: {worst.get('stage')} ({n})", task="T01"),
           grade("plugin_skills", "pass" if plug == 0 else "fail", plug, 0, task="T01")]
    return out


def g_output(run: dict, case: dict, baseline=None) -> list[dict]:
    out_v = run.get("output") or {}
    b = out_v.get("bytes")
    prof = run.get("platform") or {}
    base = (_bm(baseline).get("output") or {}).get("bytes")
    if b is None:
        return [grade("output_bytes", "skip", None, None, base, note="no output video", task="T04")]
    caps = [c for c in (prof.get("max_file_bytes"), (case.get("expect") or {}).get("output_bytes_max")) if c]
    cap = min(caps) if caps else None
    res = [grade("output_bytes", "pass" if cap is None or b <= cap else "fail", b,
                 f"<= {cap}" if cap else None, base,
                 note=f"profile {prof.get('id')} cap {prof.get('max_file_bytes')}" if prof else "", task="T04")]
    mbps, cap_mbps = _num(out_v.get("video_mbps")), _num(prof.get("bitrate_cap_mbps"))
    if mbps is not None and cap_mbps:
        res.append(grade("video_bitrate", "pass" if mbps <= cap_mbps * BITRATE_TOLERANCE else "fail", mbps,
                         f"<= {cap_mbps:g}", _num((_bm(baseline).get("output") or {}).get("bitrate_mbps")), task="T04"))
    return res


RENDER_STAGES = ("render", "fix", "finish")  # T05: render/fix were Claude stages; finish is the deterministic render


def render_cost(run: dict) -> tuple[float, float]:
    """(Claude cost of rendering, Claude cost of repairs). After T05 rendering is free; a repair runs only when the
    deterministic finish or QC fails."""
    by = run.get("usage", {}).get("by_stage") or {}
    c = sum(_num((by.get(s) or {}).get("cost_usd")) or 0.0 for s in RENDER_STAGES)
    return round(c, 4), round(_num((by.get("repair") or {}).get("cost_usd")) or 0.0, 4)


def g_render_cost(run: dict, case: dict, baseline=None) -> list[dict]:
    want = _num((case.get("expect") or {}).get("render_stage_cost_usd"))
    base = _num(((_bm(baseline).get("stages") or {}).get("render") or {}).get("cost_usd"))
    if want is None:
        return []
    c, repair = render_cost(run)
    rendered = run.get("job", {}).get("status") == "done"
    status = ("pass" if c <= want + 1e-9 else "fail") if rendered or c else "skip"
    return [grade("render_cost", status, round(c, 4), want, base,
                  note=f"repair stage cost {repair:.2f}" if repair else "", task="T05")]


def g_claude_free(run: dict, case: dict, baseline=None) -> list[dict]:
    if case.get("claude", True):
        return []
    sessions = len(run.get("sessions") or [])
    cost = _num(run.get("usage", {}).get("total_cost_usd")) or 0.0
    return [grade("claude_free", "pass" if sessions == 0 and cost == 0 else "fail",
                  {"sessions": sessions, "cost_usd": cost}, {"sessions": 0, "cost_usd": 0})]


def g_rubric(run: dict, case: dict, baseline=None) -> list[dict]:
    """T13 rubric critic (separate, optional, calibrated against human ratings). Not built yet: always UNKNOWN."""
    if not run.get("rubric_requested"):
        return []
    return [grade("rubric", "unknown", None, None,
                  note="rubric judge not implemented (T13): UNKNOWN is a valid answer, never a pass")]


GRADERS = [g_status, g_qc, g_length, g_frame, g_platform, g_captions, g_cost, g_duration, g_denials, g_skills, g_output, g_render_cost,
           g_claude_free, g_rubric]


def grade_run(run: dict, case: dict, baseline: dict | None = None) -> list[dict]:
    out: list[dict] = []
    for g in GRADERS:
        out += g(run, case, baseline)
    return out


def verdict(grades: list[dict], run: dict | None = None) -> str:
    """fail if any hard grade failed; incomplete if the run was stopped (cap, timeout, error); else pass."""
    if any(g["status"] == "fail" for g in grades):
        return "fail"
    if run and run.get("stopped"):
        return "incomplete"
    return "pass"


# ---------------------------------------------------------------- before/after numbers for the backlog tasks
def improvements(run: dict, baseline: dict | None) -> dict:
    """The backlog's measurable wins as numbers next to the frozen baseline: T01 skills loaded per session,
    T02 policy denials, T04 output bytes, T05 render-stage Claude cost (+ total cost and QC shots)."""
    bm = _bm(baseline)
    if not bm:
        return {}

    def row(task, what, base, now, lower_is_better=True):
        base_n, now_n = _num(base), _num(now)
        r = {"task": task, "what": what, "baseline": base, "now": now}
        if base_n is not None and now_n is not None:
            r["delta"] = round(now_n - base_n, 4)
            r["improved"] = now_n < base_n if lower_is_better else now_n > base_n
            if base_n:
                r["change_pct"] = round((now_n - base_n) / base_n * 100, 1)
        return r

    base_skills = bm.get("skills_loaded_max")
    if base_skills is None:
        base_skills = max(((s or {}).get("skills_loaded") or 0 for s in (bm.get("stages") or {}).values()), default=None)
    now_skills = max(((s.get("skills_count") or 0) for s in run.get("sessions") or []), default=None)
    render_base = ((bm.get("stages") or {}).get("render") or {}).get("cost_usd")
    render_now, repair_now = render_cost(run)
    return {
        "skills_loaded_per_session": row("T01", "most skills loaded by one Claude session", base_skills, now_skills),
        "denials": row("T02", "policy denials in the whole job", bm.get("total_denials"),
                       run.get("denials", {}).get("total")),
        "output_bytes": row("T04", "final.mp4 bytes", (bm.get("output") or {}).get("bytes"),
                            (run.get("output") or {}).get("bytes")),
        "render_stage_cost_usd": row("T05", "Claude cost of rendering (baseline: render stage; now: finish)",
                                     render_base, render_now),
        "render_plus_repair_usd": row("T05", "rendering + repair Claude cost", render_base,
                                      round(render_now + repair_now, 4)),
        "total_cost_usd": row("all", "Claude cost of the whole job", bm.get("total_cost_usd"),
                              run.get("usage", {}).get("total_cost_usd")),
        "qc_shots": row("T07", "QC shot count (baseline: detected by QC v1; now: from the timeline)",
                        (bm.get("qc") or {}).get("shots_detected"), (run.get("qc") or {}).get("shots_planned"),
                        lower_is_better=False),
    }
