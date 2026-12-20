"""T08: render_edl and render_template read the platform profile (defaults, caps, safe-zone warnings, guides)."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)
sys.path.insert(0, str(Path(__file__).parent))
if (ROOT / "bin" / "ffmpeg").exists():
    os.environ["PATH"] = str(ROOT / "bin") + os.pathsep + os.environ.get("PATH", "")

import platforms  # noqa: E402
import render_edl  # noqa: E402
import render_template  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None


def write_job(td: Path, plan: dict, options: dict | None = None) -> Path:
    job = td / "job"
    for d in ("input", "plan", "work", "output"):
        (job / d).mkdir(parents=True, exist_ok=True)
    (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
    if options is not None:
        (job / "job.json").write_text(json.dumps({"options": options}))
    return job


CLIP = {"src": "input/a.mp4", "in": 0, "out": 2}


class PlanDefaultsTest(unittest.TestCase):
    def test_profile_from_job_and_plan(self):
        with tempfile.TemporaryDirectory() as td:
            job = write_job(Path(td), {"clips": [CLIP]}, {"platform": "tiktok", "ad": True})
            plan = render_edl.load_plan(job, None)
            self.assertEqual(plan["_profile"]["id"], "tiktok_ad")
            self.assertEqual((plan["output"]["width"], plan["output"]["height"], plan["output"]["fps"]), (1080, 1920, 30))
            self.assertEqual(plan["output"]["max_bitrate_mbps"], 12.0)
            job2 = write_job(Path(td) / "b", {"clips": [CLIP], "output": {"platform": "shorts", "fps": 60}})
            plan2 = render_edl.load_plan(job2, None)
            self.assertEqual(plan2["_profile"]["id"], "shorts")
            self.assertEqual(plan2["output"]["max_bitrate_mbps"], 16.0)
            self.assertNotIn("_profile", json.loads((job2 / "plan" / "edit_plan.json").read_text()))

    def test_default_text_y_comes_from_profile(self):
        with tempfile.TemporaryDirectory() as td:
            job = write_job(Path(td), {"clips": [CLIP], "texts": [{"text": "Hi", "start": 0, "end": 1}]})
            plan = render_edl.load_plan(job, None)
            chain = render_edl.text_chain(job, plan)
            y = platforms.text_y(platforms.get("reels"))
            self.assertIn(f"y=h*{y:.3f}-text_h/2", chain[0])

    def test_layout_warnings(self):
        with tempfile.TemporaryDirectory() as td:
            plan = {"clips": [CLIP], "output": {"platform": "reels_ad"},
                    "texts": [{"text": "ok", "y": 0.3},
                              {"text": "this line is far too long to fit in the safe width of a frame", "y": 0.3},
                              {"text": "low", "y": 0.9}],
                    "captions": {"enabled": True, "style": {"y": 0.9}}}
            job = write_job(Path(td), plan)
            w = render_edl.layout_warnings(job, render_edl.load_plan(job, None))
            self.assertFalse(any(x.startswith("texts[0]") for x in w), w)
            self.assertTrue(any(x.startswith("texts[1]") for x in w), w)
            self.assertTrue(any(x.startswith("texts[2]") for x in w), w)
            self.assertTrue(any(x.startswith("captions.style.y 0.90") for x in w), w)
            plan["captions"]["style"] = {}  # profile default: no warning
            job = write_job(Path(td) / "b", plan)
            w = render_edl.layout_warnings(job, render_edl.load_plan(job, None))
            self.assertFalse(any(x.startswith("captions") for x in w), w)


class TemplateZoneTest(unittest.TestCase):
    def test_zone_check(self):
        with tempfile.TemporaryDirectory() as td:
            job = write_job(Path(td), {"clips": [CLIP]}, {"platform": "reels", "ad": True})
            r = render_template.zone_check({}, job, {"output": {}}, "9:16")
            self.assertEqual(r["platform"], "reels_ad")
            self.assertIn("declares no safe_zone", r["warning"])
            loose = {"top": 0.12, "bottom": 0.20, "left": 0.08, "right": 0.08}
            r = render_template.zone_check({"safe_zone": loose}, job, {"output": {}}, "9:16")
            self.assertIn("top 12%", r["warning"])
            self.assertIn("bottom 20%", r["warning"])
            self.assertNotIn("left", r["warning"])
            strict = {"top": 0.15, "bottom": 0.36, "left": 0.07, "right": 0.07}
            self.assertNotIn("warning", render_template.zone_check({"safe_zone": strict}, job, {"output": {}}, "9:16"))
            self.assertIn("note", render_template.zone_check({"safe_zone": strict}, job, {"output": {}}, "16:9"))


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class StillsGuidesTest(unittest.TestCase):
    def test_stills_draw_the_zone(self):
        import cv2
        W, H = 270, 480
        with tempfile.TemporaryDirectory() as td:
            job = write_job(Path(td), {"clips": [CLIP], "output": {"width": W, "height": H, "platform": "reels_ad"},
                                       "captions": {"enabled": False}})
            run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"color=c=0x404040:s={W}x{H}:r=30:d=2",
                    "-c:v", "libx264", "-preset", "ultrafast", str(job / "input" / "a.mp4")], check=True)
            for args in (["--stage", "assemble"], ["--stage", "stills", "--times", "1.0", "--guides"]):
                p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), *args],
                                   capture_output=True, text=True)
                self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
            res = json.loads(p.stdout)["stills"]
            self.assertEqual(res["platform"], "reels_ad")
            im = cv2.imread(res["stills"][0])
            r = platforms.safe_rect(platforms.get("reels_ad"), W, H)
            bgr = im[r["y0"] + 1, (r["x0"] + r["x1"]) // 2]  # on the top edge of the box: red
            self.assertGreater(int(bgr[2]), 150)
            self.assertLess(int(bgr[1]), 110)
            mid = im[H // 2, W // 2]  # inside the box: untouched grey
            self.assertLess(abs(int(mid[2]) - int(mid[1])), 20)


if __name__ == "__main__":
    unittest.main()
