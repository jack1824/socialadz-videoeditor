"""T18: named look presets (data/looks.json + tools/make_look.py)."""
import itertools
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)
import make_look  # noqa: E402

REQUIRED = ["clean", "warm-film", "cool-steel", "teal-warm", "moody-low-key", "bright-airy", "black-white"]
NEUTRAL = {"lift": [0, 0, 0], "gamma": [1, 1, 1], "gain": [1, 1, 1], "contrast": 1.0, "pivot": 0.45, "saturation": 1.0}


class LooksDataTest(unittest.TestCase):
    def setUp(self):
        self.data = make_look.load_looks()
        self.looks = self.data["looks"]

    def test_required_looks_present_and_valid(self):
        for k in REQUIRED:
            self.assertIn(k, self.looks)
            self.assertEqual(make_look.validate(self.looks[k]), [], k)
            self.assertTrue(self.looks[k].get("description"))
        self.assertIn(self.data["default"], self.looks)

    def test_plan_look_keys_are_ones_render_edl_reads(self):
        allowed = {"contrast", "saturation", "brightness", "gamma", "vignette", "sharpen", "grain"}
        for k, lk in self.looks.items():
            self.assertLessEqual(set(lk.get("plan_look", {})), allowed, k)

    def test_resolve_loose_names(self):
        r = lambda n: make_look.resolve(n, self.looks)  # noqa: E731
        self.assertEqual(r("cool steel"), "cool-steel")
        self.assertEqual(r("Cool Steel"), "cool-steel")
        self.assertEqual(r("teal and warm"), "teal-warm")
        self.assertEqual(r("Teal & warm"), "teal-warm")
        self.assertEqual(r("black and white"), "black-white")
        self.assertEqual(r("moody_low_key"), "moody-low-key")
        with self.assertRaises(KeyError):
            r("no such look")

    def test_validate_rejects_bad_values(self):
        bad = dict(NEUTRAL, lift=[0, 0], saturation=5)
        errs = make_look.validate(bad)
        self.assertTrue(any("lift" in e for e in errs))
        self.assertTrue(any("saturation" in e for e in errs))


class GradingMathTest(unittest.TestCase):
    def test_neutral_look_and_zero_strength_are_identity(self):
        g = np.linspace(0, 1, 9)
        b, gg, r = np.meshgrid(g, g, g, indexing="ij")
        ident = np.stack([r, gg, b], -1).reshape(-1, 3)
        np.testing.assert_allclose(make_look.build_lut(NEUTRAL, 9), ident, atol=1e-9)
        steel = make_look.load_looks()["looks"]["cool-steel"]
        np.testing.assert_allclose(make_look.build_lut(steel, 9, strength=0.0), ident, atol=1e-9)

    def test_cube_order_red_fastest(self):
        lut = make_look.build_lut(NEUTRAL, 3)
        np.testing.assert_allclose(lut[1], [0.5, 0, 0])   # second row: red moves first
        np.testing.assert_allclose(lut[3], [0, 0.5, 0])
        np.testing.assert_allclose(lut[9], [0, 0, 0.5])

    def test_s_curve_keeps_endpoints_and_slope(self):
        for c, p in ((1.2, 0.45), (1.5, 0.38), (1.08, 0.5)):
            y = make_look.contrast_curve(np.array([0.0, 1.0]), c, p)
            np.testing.assert_allclose(y, [0, 1], atol=1e-9)
            e = 1e-5
            slope = (make_look.contrast_curve(np.array([p + e]), c, p) - make_look.contrast_curve(np.array([p - e]), c, p)) / (2 * e)
            self.assertAlmostEqual(float(slope[0]), c, places=3)

    def test_black_white_is_neutral_grey(self):
        lut = make_look.build_lut(make_look.load_looks()["looks"]["black-white"], 17)
        self.assertLess(float(np.abs(lut[:, 0] - lut[:, 1]).max()), 1e-9)
        self.assertLess(float(np.abs(lut[:, 1] - lut[:, 2]).max()), 1e-9)

    def test_looks_differ_and_stay_in_range(self):
        looks = make_look.load_looks()["looks"]
        luts = {k: make_look.build_lut(v, 17) for k, v in looks.items()}
        for k, lut in luts.items():
            self.assertGreaterEqual(float(lut.min()), 0.0, k)
            self.assertLessEqual(float(lut.max()), 1.0, k)
        for a, b in itertools.combinations(luts, 2):
            self.assertGreater(float(np.abs(luts[a] - luts[b]).mean()), 0.01, f"{a} vs {b}")

    def test_cool_steel_is_cool_and_warm_film_is_warm(self):
        looks = make_look.load_looks()["looks"]
        mid = np.array([[0.5, 0.5, 0.5]])
        steel = make_look.apply_look(mid, looks["cool-steel"])[0]
        warm = make_look.apply_look(mid, looks["warm-film"])[0]
        self.assertGreater(steel[2], steel[0])   # blue above red
        self.assertGreater(warm[0], warm[2])     # red above blue

    def test_write_read_cube_roundtrip(self):
        lut = make_look.build_lut(make_look.load_looks()["looks"]["teal-warm"], 33)
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "x.cube"
            make_look.write_cube(p, lut, 33, "t")
            size, rows = make_look.read_cube(p)
        self.assertEqual(size, 33)
        self.assertEqual(rows.shape, (33 ** 3, 3))
        np.testing.assert_allclose(rows, lut, atol=1e-6)


@unittest.skipIf(shutil.which("ffmpeg") is None, "ffmpeg not on PATH")
class CliTest(unittest.TestCase):
    """The CLI writes cubes ffmpeg's lut3d accepts, and every look grades a frame visibly differently."""

    def run_tool(self, *args):
        p = subprocess.run([sys.executable, str(ROOT / "tools" / "make_look.py"), *args], capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        return json.loads(p.stdout)

    def test_list(self):
        res = self.run_tool("--list")
        self.assertTrue(res["ok"])
        self.assertEqual([x["name"] for x in res["looks"]][:len(REQUIRED)], REQUIRED)

    def test_cool_steel_cube_and_previews_on_a_frame(self):
        import cv2
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            job = td / "job"
            (job / "input").mkdir(parents=True)
            frame = job / "input" / "frame.png"
            run_ff(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x568", "-frames:v", "1", str(frame)],
                   check=True)
            res = self.run_tool("--job", str(job), "--look", "cool steel")
            self.assertEqual(res["look"], "cool-steel")
            self.assertEqual(res["plan_patch"]["grade"]["lut"], "analysis/grade.cube")
            self.assertTrue(Path(res["preview"]).exists())
            size, rows = make_look.read_cube(job / "analysis" / "grade.cube")
            self.assertEqual((size, len(rows)), (33, 33 ** 3))
            graded = {}
            for k in REQUIRED:
                out = td / f"{k}.png"
                cube = td / f"{k}.cube"
                self.run_tool("--look", k, "--out", str(cube))
                p = run_ff(["ffmpeg", "-v", "error", "-y", "-i", str(frame), "-vf", f"lut3d=file='{cube.as_posix()}'", str(out)],
                           capture_output=True, text=True)
                self.assertEqual(p.returncode, 0, p.stderr)
                graded[k] = cv2.imread(str(out)).astype(float)
            for a, b in itertools.combinations(REQUIRED, 2):
                self.assertGreater(float(np.abs(graded[a] - graded[b]).mean()), 1.0, f"{a} vs {b}")
            sheet = self.run_tool("--sheet", str(td / "sheet.jpg"), "--source", str(frame))
            self.assertTrue(Path(sheet["sheet"]).exists())

    def test_unknown_look_fails_cleanly(self):
        p = subprocess.run([sys.executable, str(ROOT / "tools" / "make_look.py"), "--look", "nope", "--out", "/dev/null"],
                           capture_output=True, text=True)
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("unknown look", json.loads(p.stdout)["error"])


if __name__ == "__main__":
    unittest.main()
