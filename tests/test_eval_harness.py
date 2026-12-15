"""Eval harness (T24): cases, gate handling, cost/timeout stops, graders, reports. No server, no Claude."""
import email.parser
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "evals"))
import graders  # noqa: E402
import metrics  # noqa: E402
import run as harness  # noqa: E402


class FakeClient:
    """Stands in for run.Client: replays job states; records approvals/cancels."""

    def __init__(self, states, cost=None):
        self.states = list(states)
        self.i = 0
        self.posts = []

    def get_json(self, path):
        st = self.states[min(self.i, len(self.states) - 1)]
        self.i += 1
        return 200, dict(st)

    def post_json(self, path, data=None):
        self.posts.append((path, data))
        return 200, {"ok": True}


def drive(client, **kw):
    t = {"now": 0.0}

    def clock():
        return t["now"]

    def sleep(s):
        t["now"] += s

    with redirect_stderr(io.StringIO()):
        return harness.drive(client, "J1", clock=clock, sleep=sleep, poll_s=1.0,
                             **{"routes": ["/api/jobs/:id/approve"], "cap": 6.0, "timeout_s": 100, **kw})


class GateTest(unittest.TestCase):
    def test_routes_found_in_orchestrator_source(self):
        routes = harness.discover_routes()
        self.assertIn("/api/jobs/:id/approve", routes)

    def test_routes_from_a_future_server(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "server.mjs"
            f.write_text('app.post("/api/jobs/:id/approve", h);\napp.post(`/api/jobs/:id/brief/approve`, h);\n'
                         "app.post('/api/jobs/:id/cancel', h);\n")
            self.assertEqual(harness.discover_routes([f]), ["/api/jobs/:id/approve", "/api/jobs/:id/brief/approve"])

    def test_gate_names(self):
        self.assertEqual(harness.gate_name({"status": "awaiting_approval", "stage": "approval"}), "approval")
        self.assertEqual(harness.gate_name({"status": "awaiting_brief_approval", "stage": "x"}), "brief")
        self.assertEqual(harness.gate_name({"status": "awaiting_approval", "stage": "brief"}), "brief")
        self.assertEqual(harness.gate_name({"status": "awaiting_approval", "gate": "rough_cut"}), "rough_cut")

    def test_endpoint_per_gate(self):
        routes = ["/api/jobs/:id/approve", "/api/jobs/:id/brief/approve"]
        self.assertEqual(harness.approve_endpoint(routes, "brief"), "/api/jobs/:id/brief/approve")
        self.assertEqual(harness.approve_endpoint(routes, "approval"), "/api/jobs/:id/approve")
        self.assertEqual(harness.approve_endpoint(routes, "never_heard_of"), "/api/jobs/:id/approve")
        self.assertEqual(harness.approve_endpoint(["/api/jobs/:id/approve/:gate"], "brief"), "/api/jobs/:id/approve/brief")
        self.assertEqual(harness.approve_endpoint(["/api/jobs/:id/approve-rough_cut", "/api/jobs/:id/approve"],
                                                  "rough_cut"), "/api/jobs/:id/approve-rough_cut")
        self.assertIsNone(harness.approve_endpoint([], "approval"))

    def test_approves_every_gate_including_unknown_stages(self):
        c = FakeClient([
            {"status": "running", "stage": "prepare"},
            {"status": "awaiting_approval", "stage": "preflight"},   # T09 footage gate
            {"status": "running", "stage": "analyze"},
            {"status": "awaiting_approval", "stage": "brief"},
            {"status": "running", "stage": "plan", "cost_usd": 1.0},
            {"status": "awaiting_approval", "stage": "approval", "cost_usd": 2.0},
            {"status": "running", "stage": "finish", "cost_usd": 2.0},
            {"status": "awaiting_approval", "stage": "some_new_gate", "cost_usd": 2.0},
            {"status": "done", "stage": "done", "cost_usd": 2.5},
        ])
        res = drive(c, routes=["/api/jobs/:id/approve", "/api/jobs/:id/brief/approve"])
        self.assertIsNone(res["stopped"])
        self.assertEqual([g["gate"] for g in res["gates"]], ["preflight", "brief", "approval", "some_new_gate"])
        self.assertEqual([p for p, _ in c.posts], ["/api/jobs/J1/approve", "/api/jobs/J1/brief/approve",
                                                   "/api/jobs/J1/approve", "/api/jobs/J1/approve"])
        self.assertEqual(res["job"]["status"], "done")

    def test_cost_cap_cancels(self):
        c = FakeClient([{"status": "running", "stage": "plan", "cost_usd": 1},
                        {"status": "running", "stage": "plan", "cost_usd": 6.2}])
        res = drive(c)
        self.assertEqual(res["stopped"]["reason"], "cost_cap")
        self.assertEqual(c.posts[-1][0], "/api/jobs/J1/cancel")

    def test_forecast_stops_before_the_gate(self):
        c = FakeClient([{"status": "awaiting_approval", "stage": "approval", "cost_usd": 4.0,
                         "usage": [{"stage": "plan", "total_cost_usd": 4.0}]}])
        res = drive(c, forecast={"plan": 2.5, "repair": 0.75, "review": 1.5})
        self.assertEqual(res["stopped"]["reason"], "cost_forecast")
        self.assertEqual(c.posts, [])  # not approved, not cancelled: the job waits for a human

    def test_timeout_cancels(self):
        c = FakeClient([{"status": "running", "stage": "plan"}])
        res = drive(c, timeout_s=5)
        self.assertEqual(res["stopped"]["reason"], "timeout")
        self.assertIn("/api/jobs/J1/cancel", [p for p, _ in c.posts])

    def test_failed_job_ends_without_approval(self):
        res = drive(FakeClient([{"status": "failed", "stage": "plan", "error": "boom"}]))
        self.assertIsNone(res["stopped"])
        self.assertEqual(res["job"]["status"], "failed")

    def test_runaway_gates_stop(self):
        c = FakeClient([{"status": "awaiting_approval", "stage": f"g{i}"} for i in range(40)])
        res = drive(c, timeout_s=1000)
        self.assertEqual(res["stopped"]["reason"], "too_many_gates")


class CaseTest(unittest.TestCase):
    def test_cases_load_and_flag_claude(self):
        ids = harness.list_cases()
        for want in ("gym-01", "template-magic-school", "studio-only", "talking-head-01", "landscape-to-vertical-01",
                     "photos-only-01"):
            self.assertIn(want, ids)
        flags = {c: harness.load_case(c)["claude"] for c in ids}
        self.assertFalse(flags["template-magic-school"])
        self.assertFalse(flags["template-end-card"])
        self.assertFalse(flags["studio-only"])
        self.assertTrue(flags["gym-01"])
        self.assertTrue(flags["talking-head-01"])

    def test_claude_case_needs_yes_and_starts_nothing(self):
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(io.StringIO()):
            code = harness.main(["--case", "gym-01", "--port", "4799"])
        self.assertEqual(code, 2)
        self.assertIn("needs --yes", out.getvalue())
        self.assertIn("$3.60", out.getvalue())

    def test_port_4777_refused(self):
        with self.assertRaises(SystemExit):
            harness.Server(None, 4777, 6, Path(tempfile.gettempdir()) / "x.log")
        with self.assertRaises(SystemExit):
            harness.Server("http://127.0.0.1:4777", 4796, 6, Path(tempfile.gettempdir()) / "x.log")

    def test_preflight_gate_off_sets_the_job_option(self):
        sent = {}

        class C(harness.Client):
            def post_multipart(self, path, fields, files):
                sent.update(fields)
                return 200, {"id": "J9"}

        case = harness.load_case("studio-only")
        jid = harness.create_job(C("http://127.0.0.1:1"), {**case, "job": {**case["job"], "options": {"aspect": "9:16"}}},
                                 {"media": [Path(__file__)], "music": None, "reference": []}, "", "off")
        self.assertEqual(jid, "J9")
        self.assertIs(json.loads(sent["options"])["preflight_gate"], False)

    def test_fixtures_are_generated(self):
        with tempfile.TemporaryDirectory() as d:
            v = harness.generate_fixture({"name": "a.mp4", "size": "64x64", "fps": 10, "seconds": 0.5,
                                          "pattern": "mandelbrot", "tone_hz": 440}, Path(d) / "fx")
            i = harness.generate_fixture({"name": "b.png", "kind": "image", "size": "64x48", "pattern": "smptebars"},
                                         Path(d) / "fx")
            self.assertGreater(v.stat().st_size, 1000)
            info = harness.ffprobe_streams(v)
            self.assertEqual((info["width"], info["height"], info["audio_codec"]), (64, 64, "aac"))
            self.assertTrue(i.exists())

    def test_multipart_body_parses(self):
        captured = {}

        class C(harness.Client):
            def _req(self, method, path, body=None, ctype=None):
                captured.update(body=body, ctype=ctype)
                return 200, b'{"id": "x"}'

        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "clip.mp4"
            f.write_bytes(b"\x00\x01data")
            st, body = C("http://127.0.0.1:1").post_multipart("/api/jobs", {"type": "video", "options": '{"a": 1}'},
                                                               [("media", f)])
        self.assertEqual(body, {"id": "x"})
        msg = email.parser.BytesParser().parsebytes(b"Content-Type: " + captured["ctype"].encode() + b"\r\n\r\n" +
                                                    captured["body"])
        parts = {p.get_param("name", header="content-disposition"): p for p in msg.get_payload()}
        self.assertEqual(parts["type"].get_payload(decode=True), b"video")
        self.assertEqual(parts["media"].get_filename(), "clip.mp4")
        self.assertEqual(parts["media"].get_payload(decode=True), b"\x00\x01data")


def run_record(**kw):
    base = {"job": {"status": "done"}, "usage": {"total_cost_usd": 3.0, "by_stage": {"plan": {"cost_usd": 3.0}}},
            "sessions": [{"stage": "plan", "skills_count": 7, "plugin_skills": []}],
            "denials": {"total": 1}, "output": {"bytes": 40_000_000, "duration_s": 22.0, "width": 1080, "height": 1920,
                                                 "video_mbps": 11.4},
            "platform": {"id": "reels", "max_file_bytes": 300_000_000, "bitrate_cap_mbps": 12.0},
            "qc": {"passed": True, "checks": {"loudness": True, "platform": True}, "shots_planned": 30},
            "metrics": {"plan_clip_count": 30}, "wall_seconds": 600, "plan": {"captions_enabled": False}}
    base.update(kw)
    return base


class GraderTest(unittest.TestCase):
    def setUp(self):
        self.case = harness.load_case("gym-01")
        self.base = json.loads((ROOT / "evals/baseline/gym-01.json").read_text())

    def by(self, grades):
        return {g["grader"]: g for g in grades}

    def test_good_run_passes_and_marks_improvements(self):
        r = run_record()
        g = self.by(graders.grade_run(r, self.case, self.base))
        for k in ("status", "qc_passed", "qc.loudness", "length", "frame", "cost", "denials", "skills_per_session",
                  "plugin_skills", "output_bytes", "video_bitrate", "render_cost", "qc.shots_vs_plan", "platform"):
            self.assertEqual(g[k]["status"], "pass", k)
        self.assertEqual(graders.verdict(list(g.values()), r), "pass")
        imp = graders.improvements(r, self.base)
        self.assertEqual(imp["skills_loaded_per_session"]["baseline"], 87)
        self.assertEqual(imp["skills_loaded_per_session"]["now"], 7)
        self.assertTrue(imp["skills_loaded_per_session"]["improved"])
        self.assertEqual(imp["denials"]["baseline"], 17)
        self.assertTrue(imp["denials"]["improved"])
        self.assertEqual(imp["output_bytes"]["baseline"], 340864247)
        self.assertTrue(imp["output_bytes"]["improved"])
        self.assertAlmostEqual(imp["render_stage_cost_usd"]["baseline"], 0.6485)
        r2 = run_record(usage={"total_cost_usd": 3.4, "by_stage": {"plan": {"cost_usd": 3.0}, "finish": {"cost_usd": 0},
                                                                   "repair": {"cost_usd": 0.4}}})
        self.assertEqual(graders.render_cost(r2), (0.0, 0.4))
        self.assertEqual(graders.improvements(r2, self.base)["render_plus_repair_usd"]["now"], 0.4)
        self.assertEqual(imp["render_stage_cost_usd"]["now"], 0.0)
        self.assertTrue(imp["qc_shots"]["improved"])

    def test_regressions_fail(self):
        r = run_record(sessions=[{"stage": "plan", "skills_count": 87, "plugin_skills": ["a:b"]}],
                       denials={"total": 17}, output={"bytes": 340_864_247, "duration_s": 29.8, "width": 1080,
                                                      "height": 1920, "video_mbps": 91.5},
                       usage={"total_cost_usd": 6.5, "by_stage": {"plan": {"cost_usd": 2.9}, "render": {"cost_usd": 0.65}}},
                       qc={"passed": False, "checks": {"platform": False}, "issues": ["too big"]})
        g = self.by(graders.grade_run(r, self.case, self.base))
        for k in ("skills_per_session", "plugin_skills", "denials", "output_bytes", "video_bitrate", "render_cost",
                  "cost", "qc_passed", "qc.platform"):
            self.assertEqual(g[k]["status"], "fail", k)
        self.assertEqual(graders.verdict(list(g.values()), r), "fail")

    def test_claude_free_case(self):
        case = harness.load_case("studio-only")
        g = self.by(graders.grade_run(run_record(sessions=[], usage={"total_cost_usd": 0.0, "by_stage": {}},
                                                 output={"bytes": 6e6, "duration_s": 7.4, "width": 1080, "height": 1920}),
                                      case, None))
        self.assertEqual(g["claude_free"]["status"], "pass")
        self.assertEqual(g["cost"]["expected"], "<= 0")
        g = self.by(graders.grade_run(run_record(sessions=[{"stage": "plan", "skills_count": 3}],
                                                 usage={"total_cost_usd": 0.2, "by_stage": {}}), case, None))
        self.assertEqual(g["claude_free"]["status"], "fail")
        self.assertEqual(g["cost"]["status"], "fail")

    def test_stopped_run_is_incomplete_and_rubric_is_unknown(self):
        r = run_record(stopped={"reason": "cost_forecast", "detail": "x"}, job={"status": "awaiting_approval"},
                       rubric_requested=True, output=None, qc=None)
        grades = graders.grade_run(r, self.case, self.base)
        g = self.by(grades)
        self.assertEqual(g["status"]["status"], "fail")
        self.assertEqual(g["rubric"]["status"], "unknown")
        self.assertEqual(graders.verdict([x for x in grades if x["grader"] != "status"], r), "incomplete")

    def test_markdown_report(self):
        r = run_record(job={"status": "done", "id": "J"}, gates=[{"gate": "approval", "http": 200}])
        rep = {"case": "gym-01", "run_at": "t", "git": {"commit": "abc", "branch": "b"}, "run": r,
               "grades": graders.grade_run(r, self.case, self.base), "verdict": "pass",
               "improvements": graders.improvements(r, self.base)}
        md = harness.markdown(rep)
        self.assertIn("| T01 |", md)
        self.assertIn("| skills_per_session | pass |", md)


class EventsTest(unittest.TestCase):
    def test_frozen_gym_events(self):
        ev = metrics.read_events(ROOT / "evals/cases/gym-01")
        sessions, denials, tools = harness.events_summary(ev)
        self.assertEqual(denials["total"], 17)
        self.assertEqual(max(s["skills_count"] for s in sessions), 87)
        self.assertEqual(tools["render_edl_runs"], 13)
        self.assertEqual(tools["skill_calls"], 0)


if __name__ == "__main__":
    unittest.main()
