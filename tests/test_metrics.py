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


if __name__ == "__main__":
    unittest.main()
