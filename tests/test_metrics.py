import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "evals"))
import metrics  # noqa: E402


class BaselineTest(unittest.TestCase):
    def test_gym01_baseline_matches_events(self):
        base = json.loads((ROOT / "evals/baseline/gym-01.json").read_text())
        m = base["metrics"]
        self.assertAlmostEqual(m["stages"]["plan"]["cost_usd"], 2.93, places=2)
        self.assertAlmostEqual(m["stages"]["render"]["cost_usd"], 0.65, places=2)
        self.assertEqual(m["total_denials"], 17)
        self.assertEqual(m["stages"]["plan"]["skills_loaded"], 87)
        self.assertEqual(m["plan_clip_count"], 32)
        self.assertEqual(m["qc"]["shots_detected"], 3)
        self.assertEqual(m["output"]["bytes"], 340864247)

    def test_metrics_reads_frozen_case(self):
        case = ROOT / "evals/cases/gym-01"
        m = metrics.build(case)
        self.assertEqual(m["total_denials"], 17)
        self.assertEqual(m["stages"]["plan"]["turns"], 9)


class QcV2Test(unittest.TestCase):
    """render-qc follow-up: v2 reports take shots from the timeline; the detector's count is timeline.detected_cuts."""

    def test_v2_report_fields(self):
        q = {"qc_version": 2, "passed": False, "issues": ["over the cap"], "notes": ["a", "b"],
             "shots": {"shot_count": 32}, "media": {"duration": 29.78}, "loudness_lufs": -14.0,
             "timeline": {"source": "work/timeline.json", "planned_shots": 32, "plan_clips": 32, "detected_cuts": 4,
                          "matched_cuts": 2, "agreement": 0.06},
             "file": {"bytes": 340864247, "mb": 340.86, "video_mbps": 91.45},
             "audio": {"true_peak_dbtp": -1.4}, "platform": {"id": "reels"},
             "checks": {"platform": {"passed": False, "detail": {}}, "loudness": {"passed": True}}}
        s = metrics.qc_summary(q)
        self.assertEqual(s["qc_version"], 2)
        self.assertEqual(s["cuts_detected"], 4)
        self.assertEqual(s["shots_detected"], 5)
        self.assertEqual(s["shots_planned"], 32)
        self.assertEqual(s["file_mb"], 340.86)
        self.assertEqual(s["video_mbps"], 91.45)
        self.assertEqual(s["checks"], {"platform": False, "loudness": True})
        self.assertEqual(s["platform"], "reels")

    def test_v1_report_keeps_its_meaning(self):
        s = metrics.qc_summary({"passed": True, "shots": {"shot_count": 3}, "issues": []})
        self.assertEqual((s["qc_version"], s["shots_detected"], s["shots_planned"]), (1, 3, None))

    def test_usage_and_stage_seconds_from_job_json(self):
        j = {"cost_usd": 2.5, "usage": [{"stage": "plan", "total_cost_usd": 2.0, "num_turns": 9, "denials": 1,
                                         "subtype": "success", "model": "claude-opus-5-5", "effort": "high"},
                                        {"stage": "repair", "total_cost_usd": 0.5, "subtype": "success"}],
             "history": [{"stage": "plan", "startedAt": "2026-12-16T10:00:00.000Z", "endedAt": "2026-12-16T10:02:30.000Z"}]}
        u = metrics.usage_summary(j)
        self.assertEqual(u["total_cost_usd"], 2.5)
        self.assertEqual(u["by_stage"]["plan"]["turns"], 9)
        self.assertEqual(u["by_stage"]["plan"]["effort"], "high")
        self.assertEqual(metrics.stage_seconds(j), {"plan": 150.0})
        self.assertIsNone(metrics.usage_summary({}))


if __name__ == "__main__":
    unittest.main()
