#!/usr/bin/env python3
"""Eval harness (T24): run frozen cases end to end through the StyleForge HTTP API and grade them.

For each case (evals/cases/<case>/case.json) the harness
  1. prints a Claude cost estimate; a case that runs Claude needs --yes (cases with "claude": false never do),
  2. starts the server on a private port (default 4796, never 4777) or uses --base-url,
  3. creates the job through POST /api/jobs (uploads the case's input files, or fixtures it generates with ffmpeg),
  4. polls the job; whenever it waits at ANY gate (status "awaiting_*": the footage gate at stage "preflight",
     the plan/rough-cut gate at "approval", later the brief gate) it calls the matching approve endpoint, found in
     orchestrator/*.mjs (user decision Q11 allows auto-approval for eval runs); unknown gate/stage names fall back
     to POST /api/jobs/<id>/approve. --preflight-gate off skips the footage gate instead,
  5. stops with a clear report on error, cancel, timeout, or when the job's Claude spend passes the per-job cap
     (default $6, Q2; the server it starts also gets SF_BUDGET_JOB = the cap),
  6. collects per-stage usage (job.json usage[], T03), events (sessions, skills, denials, tools), outputs and
     QC v2 (qc/qc_report.json; runs tools/qc.py itself when the pipeline did not, $0),
  7. grades the run (evals/graders.py) against evals/baseline/<case>.json and writes
     evals/reports/<date>/<case>.json + <case>.md,
  8. deletes the job unless --keep-job or --job-name (rename the kept job, e.g. to reuse it in the studio).

Usage:
  python3 evals/run.py --list
  python3 evals/run.py --case template-magic-school --case studio-only        # $0 cases, no --yes needed
  python3 evals/run.py --case gym-01 --yes [--keep-job] [--job-name gym-eval-20261216]
  python3 evals/run.py --all --yes --max-total-usd 12
  python3 evals/run.py --case gym-01 --dry-run                                # estimate only, starts nothing

Exit code: 0 all graded cases passed, 1 a case failed or stopped, 2 a Claude case was skipped for lack of --yes.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVALS = ROOT / "evals"
CASES = EVALS / "cases"
BASELINES = EVALS / "baseline"
REPORTS = EVALS / "reports"
sys.path.insert(0, str(EVALS))
sys.path.insert(0, str(ROOT / "tools"))
import graders  # noqa: E402
import metrics  # noqa: E402
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)

HARNESS_VERSION = 1
DEFAULT_PORT = 4796
FORBIDDEN_PORTS = {4777}  # the user's own server
DEFAULT_JOB_CAP_USD = 6.0
TERMINAL = {"done", "failed", "cancelled", "interrupted"}
BUSY = {"created", "queued", "running"}
MAX_GATES = 12
FFMPEG = str(ROOT / "bin" / "ffmpeg") if (ROOT / "bin" / "ffmpeg").exists() else "ffmpeg"
FFPROBE = str(ROOT / "bin" / "ffprobe") if (ROOT / "bin" / "ffprobe").exists() else "ffprobe"
MEDIA = re.compile(r"\.(mp4|mov|mkv|webm|m4v|avi|jpe?g|png|webp|bmp|tiff?|heic)$", re.I)
JOB_NAME = re.compile(r"^[\w-]{1,80}$")


class Stop(Exception):
    """A run stops early; reason is one of inputs, create_failed, cost_cap, cost_forecast, timeout, approve_failed,
    too_many_gates, no_approve_endpoint, server, interrupted."""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(f"{reason}: {detail}")
        self.reason, self.detail = reason, detail


def log(msg: str):
    print(f"[eval {datetime.now().strftime('%H:%M:%S')}] {msg}", file=sys.stderr, flush=True)


# ---------------------------------------------------------------- cases
def list_cases() -> list[str]:
    return sorted(p.parent.name for p in CASES.glob("*/case.json"))


def load_case(cid: str) -> dict:
    p = CASES / cid / "case.json"
    if not p.exists():
        raise SystemExit(f"unknown case {cid!r}: {p} not found (cases: {', '.join(list_cases())})")
    case = json.loads(p.read_text())
    case.setdefault("id", cid)
    case["_dir"] = str(p.parent)
    job = case.get("job") or {}
    if job.get("type") not in ("video", "photo", "template"):
        raise SystemExit(f"case {cid}: job.type must be video, photo or template")
    # template and "Open studio now" jobs make no Claude call (product invariant); anything else does
    default_claude = not (job.get("type") == "template" or (job.get("options") or {}).get("studio_only") is True)
    case.setdefault("claude", default_claude)
    if case["claude"] is False and not (job.get("type") == "template" or (job.get("options") or {}).get("studio_only")):
        raise SystemExit(f"case {cid}: only template and studio_only jobs can be claude: false")
    return case


def load_baseline(case: dict) -> tuple[dict | None, str | None]:
    rel = case.get("baseline") or f"evals/baseline/{case['id']}.json"
    p = ROOT / rel
    if not p.exists():
        return None, None
    return json.loads(p.read_text()), rel


def estimate_usd(case: dict, baseline: dict | None) -> float:
    if not case.get("claude"):
        return 0.0
    if case.get("estimate_usd") is not None:
        return float(case["estimate_usd"])
    m = graders._bm(baseline)
    return float(m.get("total_cost_usd") or DEFAULT_JOB_CAP_USD)


# ---------------------------------------------------------------- fixtures and inputs
def generate_fixture(spec: dict, out: Path) -> Path:
    """Deterministic synthetic media (ffmpeg lavfi): never the user's footage, never committed."""
    out.mkdir(parents=True, exist_ok=True)
    name = spec["name"]
    if not re.fullmatch(r"[\w.-]+", name):
        raise SystemExit(f"fixture name {name!r}: letters, digits, dot, dash, underscore only")
    dst = out / name
    pattern = spec.get("pattern", "testsrc2")
    if pattern not in ("testsrc", "testsrc2", "smptebars", "smptehdbars", "rgbtestsrc", "pal75bars", "yuvtestsrc",
                       "mandelbrot", "life", "cellauto"):
        raise SystemExit(f"fixture {name}: unknown pattern {pattern}")
    size = spec.get("size", "1080x1920")
    if not re.fullmatch(r"\d{2,4}x\d{2,4}", size):
        raise SystemExit(f"fixture {name}: size must be WxH")
    secs = 1.0
    if spec.get("kind", "video") == "image":
        cmd = [FFMPEG, "-y", "-v", "error", "-f", "lavfi", "-i", f"{pattern}=size={size}", "-frames:v", "1", str(dst)]
    else:
        secs = float(spec.get("seconds", 3))
        fps = int(spec.get("fps", 30))
        cmd = [FFMPEG, "-y", "-v", "error", "-f", "lavfi", "-t", f"{secs:g}", "-i", f"{pattern}=size={size}:rate={fps}"]
        if spec.get("tone_hz"):
            cmd += ["-f", "lavfi", "-i", f"sine=frequency={float(spec['tone_hz'])}:sample_rate=48000:duration={secs}",
                    "-c:a", "aac", "-b:a", "128k"]
        cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-threads", "1",
                "-shortest", str(dst)]
    p = run_ff(cmd, capture_output=True, text=True, max_seconds=secs + 5)
    if p.returncode != 0 or not dst.exists():
        raise SystemExit(f"fixture {name} failed: {p.stderr[-500:]}")
    return dst


def case_inputs(case: dict, fixtures_dir: Path) -> dict:
    """{"media": [paths], "music": path|None, "reference": [paths]}."""
    inp = case.get("inputs") or {}
    cdir = Path(case["_dir"])
    media: list[Path] = []
    if inp.get("generate"):
        media += [generate_fixture(s, fixtures_dir) for s in inp["generate"]]
    if inp.get("dir") or inp.get("media"):
        d = (cdir / inp.get("dir", "input")).resolve()
        if not d.is_dir():
            raise SystemExit(f"case {case['id']}: input folder {d} is missing. {inp.get('note') or ''} "
                             f"(footage stays on this machine: evals/cases/<case>/input/ is git-ignored)")
        names = inp.get("media") or sorted(f.name for f in d.iterdir() if MEDIA.search(f.name))
        for n in names:
            f = d / n
            if not f.is_file():
                raise SystemExit(f"case {case['id']}: input file missing: {f}")
            media.append(f)
    music = (cdir / inp.get("dir", "input") / inp["music"]) if inp.get("music") else None
    refs = [(cdir / inp.get("dir", "input") / r) for r in inp.get("reference") or []]
    if not media and (case.get("job") or {}).get("type") != "template":
        raise SystemExit(f"case {case['id']}: no input media")
    return {"media": media, "music": music, "reference": refs}


# ---------------------------------------------------------------- HTTP (stdlib only)
class Client:
    def __init__(self, base: str, timeout: float = 60):
        self.base = base.rstrip("/")
        self.timeout = timeout

    def _req(self, method: str, path: str, body: bytes | None = None, ctype: str | None = None):
        req = urllib.request.Request(self.base + path, data=body, method=method)
        if ctype:
            req.add_header("Content-Type", ctype)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read()
                return r.status, raw
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    @staticmethod
    def _json(raw: bytes):
        try:
            return json.loads(raw.decode("utf-8") or "null")
        except (ValueError, UnicodeDecodeError):
            return {"raw": raw[:500].decode("utf-8", "replace")}

    def get_json(self, path: str):
        st, raw = self._req("GET", path)
        return st, self._json(raw)

    def get_bytes(self, path: str):
        return self._req("GET", path)

    def post_json(self, path: str, data: dict | None = None):
        st, raw = self._req("POST", path, json.dumps(data or {}).encode(), "application/json")
        return st, self._json(raw)

    def post_multipart(self, path: str, fields: dict, files: list[tuple[str, Path]]):
        boundary = "----sfeval" + uuid.uuid4().hex
        parts: list[bytes] = []
        for k, v in fields.items():
            if v is None:
                continue
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n'.encode() +
                         str(v).encode("utf-8") + b"\r\n")
        for field, f in files:
            ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; filename="{f.name}"\r\n'
                         f"Content-Type: {ctype}\r\n\r\n".encode() + f.read_bytes() + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        st, raw = self._req("POST", path, b"".join(parts), f"multipart/form-data; boundary={boundary}")
        return st, self._json(raw)


# ---------------------------------------------------------------- server
def port_open(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


class Server:
    """The orchestrator on a private port, started and stopped by the harness (or an existing one via --base-url)."""

    def __init__(self, base_url: str | None, port: int, job_cap: float, log_path: Path, env: dict | None = None):
        self.proc: subprocess.Popen | None = None
        self.extra_env = dict(env or {})
        self.log_path = log_path
        self.port = port
        self.job_cap = job_cap
        self.started = False
        if base_url:
            m = re.match(r"^http://(127\.0\.0\.1|localhost):(\d+)/?$", base_url)
            if not m:
                raise SystemExit("--base-url must be http://127.0.0.1:<port> (the server is local only)")
            if int(m.group(2)) in FORBIDDEN_PORTS:
                raise SystemExit("port 4777 is the user's own server: run evals on a private port (4790-4799)")
            self.base = base_url.rstrip("/")
        else:
            if port in FORBIDDEN_PORTS:
                raise SystemExit("port 4777 is the user's own server: run evals on a private port (4790-4799)")
            self.base = f"http://127.0.0.1:{port}"
        self.external = bool(base_url)

    def start(self):
        if self.external:
            st, _ = Client(self.base, 10).get_json("/api/jobs")
            if st != 200:
                raise SystemExit(f"no StyleForge server answers at {self.base}")
            return
        if port_open(self.port):
            raise SystemExit(f"port {self.port} is already in use: stop that process or pass --base-url "
                             f"http://127.0.0.1:{self.port} to use the server running there")
        env = {**os.environ, "SF_PORT": str(self.port), "SF_BUDGET_JOB": f"{self.job_cap:g}", **self.extra_env}
        if (ROOT / "bin").exists():
            env["PATH"] = f"{ROOT / 'bin'}{os.pathsep}{env.get('PATH', '')}"
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        lf = open(self.log_path, "a", encoding="utf-8")
        self.proc = subprocess.Popen(["node", str(ROOT / "orchestrator" / "server.mjs")], cwd=str(ROOT / "orchestrator"),
                                     env=env, stdout=lf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                     start_new_session=True)
        c = Client(self.base, 5)
        for _ in range(120):
            if self.proc.poll() is not None:
                raise SystemExit(f"the server exited (code {self.proc.returncode}); log: {self.log_path}")
            try:
                st, _ = c.get_json("/api/jobs")
                if st == 200:
                    self.started = True
                    log(f"server up at {self.base} (log {self.log_path.relative_to(ROOT)})")
                    return
            except (urllib.error.URLError, ConnectionError, OSError):
                pass
            time.sleep(0.5)
        self.stop()
        raise SystemExit(f"the server did not answer within 60 s; log: {self.log_path}")

    def stop(self):
        if not self.proc or self.proc.poll() is not None:
            return
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
        except OSError:
            self.proc.terminate()
        try:
            self.proc.wait(10)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(self.proc.pid, signal.SIGKILL)
            except OSError:
                self.proc.kill()
        log("server stopped")


# ---------------------------------------------------------------- gates
ROUTE = re.compile(r"""app\.post\(\s*["'`](/api/jobs/:id/[^"'`]+)["'`]""")


def discover_routes(sources: list[Path] | None = None) -> list[str]:
    """POST routes of the orchestrator that approve something (read from the source, so new gates are found)."""
    files = sources if sources is not None else sorted((ROOT / "orchestrator").glob("*.mjs"))
    out: list[str] = []
    for f in files:
        if f.name.endswith(".test.mjs"):
            continue
        try:
            text = f.read_text(encoding="utf-8")
        except OSError:
            continue
        out += [m.group(1) for m in ROUTE.finditer(text) if "approve" in m.group(1)]
    return sorted(set(out))


def gate_name(job: dict) -> str:
    """Which gate a waiting job is at: job.gate, else from the status (awaiting_<gate>[_approval]), else job.stage."""
    if job.get("gate"):
        return str(job["gate"])
    st = str(job.get("status") or "")
    m = re.fullmatch(r"awaiting_(\w+?)(?:_approval)?", st)
    if m and m.group(1) != "approval":
        return m.group(1)
    stage = str(job.get("stage") or "approval")
    return stage


def is_waiting(job: dict) -> bool:
    return str(job.get("status") or "").startswith("awaiting")


def approve_endpoint(routes: list[str], gate: str) -> str | None:
    """The route that approves `gate`: one naming the gate (…/brief/approve, …/approve-brief, …/approve_brief),
    else one with a :gate parameter, else the generic /api/jobs/:id/approve. None when nothing approves."""
    g = re.escape(gate)
    named = [r for r in routes if gate != "approval" and re.search(rf"(^|[/_-]){g}([/_-]|$)", r.split(":id", 1)[-1])]
    if named:
        return sorted(named, key=len)[0]
    param = [r for r in routes if ":gate" in r or ":stage" in r]
    if param and gate != "approval":
        return param[0].replace(":gate", gate).replace(":stage", gate)
    if "/api/jobs/:id/approve" in routes:
        return "/api/jobs/:id/approve"
    return sorted(routes, key=len)[0] if routes else None


def drive(client: Client, job_id: str, *, routes: list[str], cap: float, timeout_s: float, poll_s: float,
          forecast: dict | None = None, on_poll=None, sleep=time.sleep, clock=time.time) -> dict:
    """Poll the job to the end, approving every gate. Returns {"job", "gates", "stopped", "polls"}.
    forecast: {stage: expected_cost} - before approving a gate, the harness refuses to go on when the job's spend
    plus the expected cost of the stages still to come would pass the cap."""
    t0 = clock()
    gates: list[dict] = []
    stopped = None
    last = None
    job: dict = {}
    polls = 0
    approved_at, approved_at_t = None, 0.0  # (gate, stage, status) of the last approval, until the job moves on
    while True:
        st, job = client.get_json(f"/api/jobs/{job_id}")
        polls += 1
        if on_poll:
            on_poll(job)
        if st != 200:
            stopped = {"reason": "server", "detail": f"GET job answered {st}: {job}"}
            break
        status, stage = job.get("status"), job.get("stage")
        if (status, stage) != last:
            log(f"{job_id}: {status} / {stage} (${float(job.get('cost_usd') or 0):.2f})")
            last = (status, stage)
        cost = float(job.get("cost_usd") or 0)
        if cost > cap + 1e-9:
            client.post_json(f"/api/jobs/{job_id}/cancel")
            stopped = {"reason": "cost_cap", "detail": f"the job spent ${cost:.2f}, over the ${cap:g} per-job cap"}
            break
        if status in TERMINAL:
            break
        if is_waiting(job):
            g = gate_name(job)
            if approved_at == (g, stage, status) and clock() - approved_at_t < 30:
                sleep(poll_s)
                continue
            if len(gates) >= MAX_GATES:
                client.post_json(f"/api/jobs/{job_id}/cancel")
                stopped = {"reason": "too_many_gates", "detail": f"{len(gates)} approvals and still waiting"}
                break
            if forecast:
                done_stages = {u.get("stage") for u in job.get("usage") or []}
                rest = sum(v for k, v in forecast.items() if k not in done_stages)
                if cost + rest > cap + 1e-9:
                    stopped = {"reason": "cost_forecast",
                               "detail": f"spent ${cost:.2f}; the stages still to come are expected to cost ${rest:.2f}, "
                                         f"over the ${cap:g} cap - not approving gate '{g}' (job left waiting)"}
                    break
            ep = approve_endpoint(routes, g)
            if not ep:
                stopped = {"reason": "no_approve_endpoint", "detail": f"no approve route found for gate '{g}'"}
                break
            path = ep.replace(":id", job_id)
            code, body = client.post_json(path, {"gate": g, "source": "eval-harness"})
            gates.append({"gate": g, "stage": stage, "status": status, "endpoint": ep, "http": code,
                          "at_s": round(clock() - t0, 1), "cost_usd_before": cost})
            log(f"{job_id}: approved gate '{g}' via {ep} -> {code}")
            if code == 409:  # the job moved on in the meantime: poll again
                pass
            elif code >= 400:
                stopped = {"reason": "approve_failed", "detail": f"{ep} answered {code}: {body}"}
                break
            approved_at, approved_at_t = (g, stage, status), clock()
        if clock() - t0 > timeout_s:
            client.post_json(f"/api/jobs/{job_id}/cancel")
            stopped = {"reason": "timeout", "detail": f"no result after {timeout_s:.0f} s (job cancelled)"}
            st, job = client.get_json(f"/api/jobs/{job_id}")
            break
        sleep(poll_s)
    return {"job": job, "gates": gates, "stopped": stopped, "polls": polls, "seconds": round(clock() - t0, 1)}



# ---------------------------------------------------------------- collection
def ffprobe_streams(path: Path) -> dict:
    try:
        r = run_ff([FFPROBE, "-v", "error", "-show_entries",
                    "format=duration,size,bit_rate:stream=codec_type,codec_name,width,height,avg_frame_rate,bit_rate",
                    "-of", "json", str(path)], capture_output=True, text=True, timeout=60)
        d = json.loads(r.stdout or "{}")
    except (OSError, ValueError, subprocess.TimeoutExpired) as e:
        return {"error": str(e)}
    fmt = d.get("format") or {}
    v = next((s for s in d.get("streams", []) if s.get("codec_type") == "video"), {})
    a = next((s for s in d.get("streams", []) if s.get("codec_type") == "audio"), {})
    size = int(fmt.get("size") or path.stat().st_size)
    dur = float(fmt.get("duration") or 0)
    fps = None
    if v.get("avg_frame_rate") and "/" in v["avg_frame_rate"]:
        n, dd = v["avg_frame_rate"].split("/")
        fps = round(int(n) / int(dd), 3) if int(dd) else None
    vbr = float(v.get("bit_rate") or 0) or (max(size * 8 / dur - float(a.get("bit_rate") or 0), 0) if dur else 0)
    return {"bytes": size, "mb": round(size / 1e6, 2), "duration_s": round(dur, 3), "width": v.get("width"),
            "height": v.get("height"), "fps": fps, "video_codec": v.get("codec_name"),
            "audio_codec": a.get("codec_name"), "video_mbps": round(vbr / 1e6, 2) if vbr else None,
            "avg_mbps": round(size * 8 / dur / 1e6, 2) if dur else None}


def events_summary(events: list[dict]) -> tuple[list[dict], dict, dict]:
    sessions, denials, tools = [], {"total": 0, "by_stage": {}, "items": []}, {"skill_calls": 0, "render_edl_runs": 0,
                                                                               "by_name": {}}
    for e in events:
        t = e.get("type")
        if t == "session":
            sk = e.get("skills") if isinstance(e.get("skills"), list) else []
            sessions.append({"stage": e.get("stage"), "model": e.get("model"), "effort": e.get("effort"),
                             "skills_count": e.get("skills_count", len(sk)),
                             "plugin_skills": e.get("plugin_skills", [s for s in sk if ":" in str(s)]),
                             "agents_count": e.get("agents_count", len(e.get("agents") or [])),
                             "mcp_servers": e.get("mcp_servers", [])})
        elif t == "denied":
            denials["total"] += 1
            st = str(e.get("stage"))
            denials["by_stage"][st] = denials["by_stage"].get(st, 0) + 1
            if len(denials["items"]) < 20:
                denials["items"].append({"stage": e.get("stage"), "tool": e.get("tool"),
                                         "reason": str(e.get("reason") or "")[:200]})
        elif t == "tool":
            n = str(e.get("name"))
            tools["by_name"][n] = tools["by_name"].get(n, 0) + 1
            if n == "Skill":
                tools["skill_calls"] += 1
            if n.startswith("render_edl") or (n == "Bash" and "tools/render_edl.py --job" in str(e.get("detail") or "")):
                tools["render_edl_runs"] += 1
    return sessions, denials, tools


def run_qc(jdir: Path, timeout: int = 900) -> dict:
    """tools/qc.py (QC v2, deterministic, no Claude) when the pipeline left no report newer than the output."""
    out = jdir / "output" / "final.mp4"
    rep = jdir / "qc" / "qc_report.json"
    if not out.exists():
        return {"ran": False, "why": "no output/final.mp4"}
    if rep.exists() and rep.stat().st_mtime >= out.stat().st_mtime:
        return {"ran": False, "why": "pipeline report is newer than the output"}
    py = str(ROOT / ".venv" / "bin" / "python") if (ROOT / ".venv" / "bin" / "python").exists() else sys.executable
    env = {**os.environ}
    if (ROOT / "bin").exists():
        env["PATH"] = f"{ROOT / 'bin'}{os.pathsep}{env.get('PATH', '')}"
    t = time.time()
    p = subprocess.run([py, str(ROOT / "tools" / "qc.py"), "--job", str(jdir)], cwd=str(ROOT), env=env,
                       capture_output=True, text=True, timeout=timeout)
    res = {"ran": True, "seconds": round(time.time() - t, 1), "exit": p.returncode}
    if p.returncode != 0:
        res["error"] = (p.stdout[-400:] + p.stderr[-400:]).strip()
    return res


def platform_info(jdir: Path, fps: float | None) -> dict:
    try:
        import platforms
        plan = {}
        pp = jdir / "plan" / "edit_plan.json"
        if pp.exists():
            plan = json.loads(pp.read_text())
        prof = platforms.resolve(jdir, plan)
        return {"id": prof["id"], "resolved_from": prof.get("resolved_from"),
                "max_file_bytes": platforms.max_file_bytes(prof),
                "bitrate_cap_mbps": platforms.bitrate_cap(prof, fps or 30)}
    except Exception as e:  # noqa: BLE001 - a broken profile file must not lose the report
        return {"error": str(e)}


def fetch_remote(client: Client, job_id: str, dst: Path) -> Path:
    """Copy the small job files through the file API when the job folder is not on this machine."""
    for rel in ("job.json", "logs/events.jsonl", "plan/edit_plan.json", "qc/qc_report.json", "work/timeline.json"):
        st, raw = client.get_bytes(f"/api/jobs/{job_id}/file?path={urllib.request.quote(rel)}")
        if st == 200:
            (dst / rel).parent.mkdir(parents=True, exist_ok=True)
            (dst / rel).write_bytes(raw)
    return dst


def collect(client: Client, job_id: str, jdir: Path | None, drive_res: dict, *, qc: bool, case: dict) -> dict:
    run: dict = {"job_id": job_id}
    st, job = client.get_json(f"/api/jobs/{job_id}")
    job = job if st == 200 else drive_res.get("job") or {}
    notes = []
    if jdir is None or not jdir.exists():
        jdir = fetch_remote(client, job_id, ROOT / "workspace" / f"zz-test-evals-remote-{job_id}")
        notes.append("job folder is not on this machine: small files fetched through the API; output not probed")
    qc_run = run_qc(jdir) if qc and job.get("status") == "done" else {"ran": False, "why": "disabled or job not done"}
    m = metrics.build(jdir)
    events = metrics.read_events(jdir)
    sessions, denials, tools = events_summary(events)
    usage = m.get("usage") or {}
    if not usage.get("by_stage"):  # jobs from before T03 carry no usage[]: fall back to the result events
        by = {k: {"runs": v.get("sessions", 0), "cost_usd": v.get("cost_usd", 0.0), "turns": v.get("turns", 0),
                  "duration_ms": v.get("duration_ms", 0), "denials": v.get("denials", 0)}
              for k, v in (m.get("stages") or {}).items() if v.get("sessions") or v.get("cost_usd")}
        usage = {"runs": sum(v["runs"] for v in by.values()), "by_stage": by, "source": "events",
                 "total_cost_usd": round(sum(v["cost_usd"] for v in by.values()), 4)}
    else:
        usage["source"] = "job.json usage[]"
    outputs = []
    for rel in job.get("outputs") or []:
        f = jdir / rel
        if f.suffix.lower() in (".mp4", ".mov", ".webm", ".mkv") and f.exists():
            outputs.append({"path": rel, **ffprobe_streams(f)})
    main = next((o for o in outputs if o["path"] == "output/final.mp4"), outputs[0] if outputs else None)
    plan_sum = None
    try:
        pl = json.loads((jdir / "plan" / "edit_plan.json").read_text())
        plan_sum = {"clips": len(pl.get("clips") or []), "captions_enabled": bool((pl.get("captions") or {}).get("enabled")),
                    "texts": len(pl.get("texts") or []), "overlays": len(pl.get("overlays") or []),
                    "sfx": len(pl.get("sfx") or []), "music": bool((pl.get("audio") or {}).get("music")),
                    "platform": (pl.get("output") or {}).get("platform")}
    except (OSError, ValueError):
        pass
    run.update({
        "job": {"id": job_id, "type": job.get("type"), "status": job.get("status"), "stage": job.get("stage"),
                "error": job.get("error"), "cost_usd": job.get("cost_usd"), "options": job.get("options"),
                "template": job.get("template"), "dir": str(jdir.relative_to(ROOT)) if str(jdir).startswith(str(ROOT)) else str(jdir)},
        "gates": drive_res.get("gates", []),
        "stopped": drive_res.get("stopped"),
        "wall_seconds": drive_res.get("seconds"),
        "stage_seconds": m.get("stage_seconds"),
        "usage": usage,
        "sessions": sessions,
        "denials": denials,
        "tools": tools,
        "outputs": outputs,
        "output": main,
        "plan": plan_sum,
        "platform": platform_info(jdir, (main or {}).get("fps")),
        "qc_run": qc_run,
        "qc": m.get("qc"),
        "metrics": m,
        "notes": notes,
    })
    return run


# ---------------------------------------------------------------- reports
def git_info() -> dict:
    def g(*a):
        p = subprocess.run(["git", *a], cwd=str(ROOT), capture_output=True, text=True)
        return p.stdout.strip() if p.returncode == 0 else None
    return {"commit": g("rev-parse", "--short", "HEAD"), "branch": g("rev-parse", "--abbrev-ref", "HEAD"),
            "dirty": bool(g("status", "--porcelain", "--untracked-files=no"))}


def report_path(day: str, cid: str, overwrite: bool) -> Path:
    d = REPORTS / day
    d.mkdir(parents=True, exist_ok=True)
    p = d / f"{cid}.json"
    n = 2
    while p.exists() and not overwrite:
        p = d / f"{cid}-{n}.json"
        n += 1
    return p


def fmt(v) -> str:
    if v is None:
        return "-"
    if isinstance(v, float):
        return f"{v:.4g}"
    if isinstance(v, (dict, list)):
        return json.dumps(v, separators=(",", ":"))[:60]
    return str(v)[:80]


def markdown(rep: dict) -> str:
    r = rep["run"]
    lines = [f"# Eval {rep['case']} - {rep['verdict'].upper()}", "",
             f"{rep['run_at']} | commit {rep['git'].get('commit')} ({rep['git'].get('branch')}) | job {r['job']['id']} "
             f"({r['job']['status']}) | wall {fmt(r.get('wall_seconds'))} s | Claude ${fmt(r['usage'].get('total_cost_usd'))}",
             ""]
    if r.get("stopped"):
        lines += [f"**Stopped:** {r['stopped']['reason']} - {r['stopped'].get('detail', '')}", ""]
    lines += ["| grader | status | value | expected | baseline |", "|---|---|---|---|---|"]
    for g in rep["grades"]:
        lines.append(f"| {g['grader']} | {g['status']} | {fmt(g.get('value'))} | {fmt(g.get('expected'))} | "
                     f"{fmt(g.get('baseline'))} |")
    if rep.get("improvements"):
        lines += ["", "| task | measure | baseline | now | change |", "|---|---|---|---|---|"]
        for k, v in rep["improvements"].items():
            ch = f"{v['change_pct']:+.1f}%" if "change_pct" in v else fmt(v.get("delta"))
            lines.append(f"| {v['task']} | {v['what']} | {fmt(v.get('baseline'))} | {fmt(v.get('now'))} | {ch} |")
    if r.get("gates"):
        lines += ["", "Gates approved: " + ", ".join(f"{g['gate']} ({g['http']})" for g in r["gates"])]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- one case
def create_job(client: Client, case: dict, inputs: dict, title_suffix: str, preflight_gate: str = "approve") -> str:
    job = dict(case["job"])
    if preflight_gate == "off" and job["type"] == "video":  # pipeline: options.preflight_gate === false skips the gate
        job["options"] = {**(job.get("options") or {}), "preflight_gate": False}
    title = (job.get("title") or case["id"]) + title_suffix
    if job["type"] == "template":
        payload = {"type": "template", "template": job["template"], "title": title, "props": job.get("props") or {},
                   "options": job.get("options") or {}, "brief": job.get("brief", "")}
        if inputs["media"]:
            st, body = client.post_multipart("/api/jobs", {**{k: v for k, v in payload.items() if isinstance(v, str)},
                                                           "props": json.dumps(payload["props"]),
                                                           "options": json.dumps(payload["options"])},
                                             [("media", f) for f in inputs["media"]])
        else:
            st, body = client.post_json("/api/jobs", payload)
    else:
        fields = {"type": job["type"], "title": title, "brief": job.get("brief", ""),
                  "referenceUrl": job.get("referenceUrl"), "options": json.dumps(job.get("options") or {})}
        files = [("media", f) for f in inputs["media"]]
        if inputs.get("music"):
            files.append(("music", inputs["music"]))
        files += [("reference", f) for f in inputs.get("reference") or []]
        st, body = client.post_multipart("/api/jobs", fields, files)
    if st != 200 or not isinstance(body, dict) or not body.get("id"):
        raise Stop("create_failed", f"POST /api/jobs answered {st}: {body}")
    return body["id"]


def forecast_for(case: dict, baseline: dict | None) -> dict:
    """Expected Claude cost per stage (case.forecast_usd, else the baseline's per-stage costs)."""
    if not case.get("claude"):
        return {}
    if isinstance(case.get("forecast_usd"), dict):
        return {k: float(v) for k, v in case["forecast_usd"].items()}
    stages = graders._bm(baseline).get("stages") or {}
    return {k: float(v.get("cost_usd") or 0) for k, v in stages.items() if v.get("cost_usd")}


def run_case(case: dict, server: Server, args, day: str) -> dict:
    baseline, base_rel = load_baseline(case)
    cap = float(case.get("job_cap_usd") or args.job_cap)
    timeout_s = float(args.timeout or case.get("timeout_s") or (3600 if case.get("claude") else 900))
    fixtures = ROOT / "workspace" / f"zz-test-evals-fixtures" / case["id"]
    t_start = datetime.now().astimezone()
    client = Client(server.base)
    run: dict = {}
    job_id = None
    try:
        try:
            inputs = case_inputs(case, fixtures)
        except SystemExit as e:  # missing footage or a broken fixture: report it, go on with the next case
            raise Stop("inputs", str(e)) from None
        job_id = create_job(client, case, inputs, f" [eval {day}]", args.preflight_gate)
        log(f"{case['id']}: job {job_id} created ({len(inputs['media'])} file(s) uploaded)")
        routes = discover_routes()
        res = drive(client, job_id, routes=routes, cap=cap, timeout_s=timeout_s, poll_s=args.poll,
                    forecast=forecast_for(case, baseline) if args.forecast else None)
        jdir = Path(args.jobs_dir or ROOT / "workspace" / "jobs") / job_id
        run = collect(client, job_id, jdir, res, qc=not args.no_qc, case=case)
    except Stop as s:
        run = {"job": {"id": job_id, "status": None}, "stopped": {"reason": s.reason, "detail": s.detail},
               "usage": {}, "sessions": [], "denials": {}, "outputs": [], "notes": []}
    run["job_cap_usd"] = cap
    run["rubric_requested"] = bool(args.rubric)
    grades = graders.grade_run(run, case, baseline)
    rep = {
        "case": case["id"], "harness_version": HARNESS_VERSION, "run_at": t_start.isoformat(timespec="seconds"),
        "git": git_info(), "server": {"base_url": server.base, "started_by_harness": not server.external},
        "case_spec": {k: v for k, v in case.items() if not k.startswith("_")},
        "flags": {"preflight_gate": args.preflight_gate, "critic": args.critic, "job_cap_usd": cap,
                  "forecast": args.forecast, "qc_by_harness": not args.no_qc},
        "baseline_file": base_rel, "estimate_usd": estimate_usd(case, baseline),
        "run": run, "grades": grades, "verdict": graders.verdict(grades, run),
        "improvements": graders.improvements(run, baseline),
    }
    # keep or delete the job (test jobs never stay behind unless asked)
    jdir = Path(args.jobs_dir or ROOT / "workspace" / "jobs") / job_id if job_id else None
    if jdir and jdir.exists():
        if args.job_name:
            dst = jdir.parent / args.job_name
            if dst.exists():
                rep["run"]["notes"].append(f"--job-name {args.job_name}: that job already exists; kept as {job_id}")
            else:
                jdir.rename(dst)
                jp = dst / "job.json"
                j = json.loads(jp.read_text())
                j["id"] = args.job_name
                j["title"] = f"{j.get('title', '')}".replace(f" [eval {day}]", "") + f" (eval {case['id']})"
                jp.write_text(json.dumps(j, indent=2))
                rep["run"]["job"]["kept_as"] = args.job_name
                log(f"{case['id']}: job kept as workspace/jobs/{args.job_name}")
        elif args.keep_job:
            rep["run"]["job"]["kept_as"] = job_id
            log(f"{case['id']}: job kept as workspace/jobs/{job_id}")
        else:
            safe = jdir.resolve().parent == (Path(args.jobs_dir or ROOT / "workspace" / "jobs")).resolve()
            if safe and JOB_NAME.match(job_id):
                shutil.rmtree(jdir)
                rep["run"]["job"]["deleted"] = True
    remote = ROOT / "workspace" / f"zz-test-evals-remote-{job_id}"
    if job_id and remote.exists():
        shutil.rmtree(remote)
    if fixtures.exists() and not (args.keep_job or args.job_name):
        shutil.rmtree(fixtures)
        if not any(fixtures.parent.iterdir()):
            fixtures.parent.rmdir()
    p = report_path(day, case["id"], args.overwrite)
    p.write_text(json.dumps(rep, indent=2, default=str) + "\n")
    p.with_suffix(".md").write_text(markdown(rep))
    rep["_report"] = str(p.relative_to(ROOT))
    if args.save_baseline and rep["verdict"] == "pass" and run.get("metrics"):
        bp = BASELINES / f"{case['id']}.json"
        bp.write_text(json.dumps({
            "case": case["id"], "frozen_on": day, "source": f"evals/run.py ({rep['_report']})",
            "metrics": {**run["metrics"], "wall_seconds": run.get("wall_seconds"),
                        "total_cost_usd": run["usage"].get("total_cost_usd", 0.0)},
        }, indent=2) + "\n")
        rep["baseline_saved"] = str(bp.relative_to(ROOT))
    return rep


# ---------------------------------------------------------------- main
def main(argv=None):
    ap = argparse.ArgumentParser(description="StyleForge eval harness (T24)")
    ap.add_argument("--case", action="append", default=[], help="case id (repeatable)")
    ap.add_argument("--all", action="store_true", help="every case in evals/cases")
    ap.add_argument("--list", action="store_true", help="list cases with their cost estimate")
    ap.add_argument("--yes", action="store_true", help="allow cases that run Claude (costs usage)")
    ap.add_argument("--dry-run", action="store_true", help="print the plan and estimates, start nothing")
    ap.add_argument("--base-url", help="use a running server (http://127.0.0.1:<port>) instead of starting one")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"port for the server the harness starts ({DEFAULT_PORT})")
    ap.add_argument("--jobs-dir", help="the server's workspace/jobs folder when --base-url points at another checkout")
    ap.add_argument("--job-cap", type=float, default=DEFAULT_JOB_CAP_USD, help="per-job Claude cap in USD (6)")
    ap.add_argument("--max-total-usd", type=float, help="start no further case once this run has spent this much")
    ap.add_argument("--no-forecast", dest="forecast", action="store_false",
                    help="do not stop before a gate when the baseline's stage costs say the cap would be passed")
    ap.add_argument("--timeout", type=float, help="seconds per case (default: case.timeout_s, else 3600 / 900)")
    ap.add_argument("--poll", type=float, default=2.0, help="seconds between job polls")
    ap.add_argument("--keep-job", action="store_true", help="keep the job folder (default: delete it)")
    ap.add_argument("--job-name", help="keep the job and rename it to this id (one case only)")
    ap.add_argument("--preflight-gate", choices=["approve", "off"], default="approve",
                    help="footage gate (T09): approve it like any gate (default), or switch it off (SF_PREFLIGHT_GATE=off "
                         "for the server the harness starts + job option preflight_gate: false)")
    ap.add_argument("--critic", choices=["on", "off"], default="on",
                    help="off: start the server with SF_CRITIC=off (no Claude review after QC); needs the harness's own server")
    ap.add_argument("--no-qc", action="store_true", help="do not run tools/qc.py when the pipeline did not")
    ap.add_argument("--rubric", action="store_true", help="add the T13 rubric grader (a stub: UNKNOWN)")
    ap.add_argument("--save-baseline", action="store_true", help="write evals/baseline/<case>.json from a passing run")
    ap.add_argument("--overwrite", action="store_true", help="overwrite today's report instead of <case>-2.json")
    ap.add_argument("--date", help=argparse.SUPPRESS)
    args = ap.parse_args(argv)

    if args.list:
        for cid in list_cases():
            c = load_case(cid)
            b, _ = load_baseline(c)
            print(f"{cid:28s} {'claude' if c['claude'] else 'no-claude':9s} ~${estimate_usd(c, b):.2f}  "
                  f"{c.get('description', '')[:80]}")
        return 0
    ids = list_cases() if args.all else args.case
    if not ids:
        ap.error("give --case <id> (repeatable), --all or --list")
    if args.job_name and (len(ids) != 1 or not JOB_NAME.match(args.job_name)):
        ap.error("--job-name needs exactly one case and a name of letters, digits, '-' or '_'")
    cases = [load_case(c) for c in ids]
    day = args.date or datetime.now().strftime("%Y-%m-%d")

    plan, refused = [], []
    for c in cases:
        b, _ = load_baseline(c)
        est = estimate_usd(c, b)
        if c["claude"]:
            print(f"{c['id']}: runs Claude - estimated ${est:.2f} (cap ${float(c.get('job_cap_usd') or args.job_cap):g} "
                  f"per job){'' if args.yes else ' - needs --yes'}")
            if not args.yes:
                refused.append(c["id"])
                continue
        else:
            print(f"{c['id']}: no Claude call ($0)")
        plan.append(c)
    total_est = sum(estimate_usd(c, load_baseline(c)[0]) for c in plan)
    print(f"estimated Claude usage for this run: ${total_est:.2f}")
    if refused:
        print(f"skipped without --yes: {', '.join(refused)} (re-run with --yes to spend Claude usage)")
    if args.dry_run or not plan:
        return 2 if refused else 0

    env = {}
    if args.preflight_gate == "off":
        env["SF_PREFLIGHT_GATE"] = "off"
    if args.critic == "off":
        if args.base_url:
            ap.error("--critic off needs the harness's own server (it sets SF_CRITIC=off); drop --base-url")
        env["SF_CRITIC"] = "off"
    server = Server(args.base_url, args.port, args.job_cap, REPORTS / day / "logs" / "server.log", env)
    reports = []
    spent = 0.0
    stopping = {"flag": False}

    def on_signal(signum, _frame):
        stopping["flag"] = True
        server.stop()
        raise SystemExit(f"interrupted (signal {signum})")

    signal.signal(signal.SIGTERM, on_signal)
    try:
        server.start()
        for c in plan:
            if args.max_total_usd is not None and spent >= args.max_total_usd:
                print(f"{c['id']}: not started - this run already spent ${spent:.2f} (limit ${args.max_total_usd:g})")
                continue
            log(f"--- case {c['id']}")
            rep = run_case(c, server, args, day)
            spent += float(rep["run"].get("usage", {}).get("total_cost_usd") or 0)
            reports.append(rep)
            fails = [g for g in rep["grades"] if g["status"] == "fail"]
            print(f"{c['id']}: {rep['verdict'].upper()} - {len(rep['grades'])} grades, {len(fails)} failed, "
                  f"Claude ${float(rep['run'].get('usage', {}).get('total_cost_usd') or 0):.2f}, report {rep['_report']}")
            for g in fails:
                print(f"   FAIL {g['grader']}: {fmt(g.get('value'))} (expected {fmt(g.get('expected'))}) {g.get('note', '')}")
    finally:
        server.stop()
    print(f"Claude usage spent in this run: ${spent:.2f}")
    bad = any(r["verdict"] != "pass" for r in reports)
    return 1 if bad else (2 if refused else 0)


if __name__ == "__main__":
    sys.exit(main())
