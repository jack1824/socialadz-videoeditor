"""T20: subject-aware reframing: Apple Vision finds the subject, render_edl's crop follows clips[].focus_path."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)
if (ROOT / "bin" / "ffmpeg").exists():
    os.environ["PATH"] = str(ROOT / "bin") + os.pathsep + os.environ.get("PATH", "")

import find_subject as FS  # noqa: E402
import render_edl as R  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
HAVE_VISION = FS.vision_available()


def ball_clip(path: Path, x_expr: str, seconds: float = 4.0):
    """A white disc on a dark 16:9 canvas, its left edge at x_expr (pixels, may use t)."""
    run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"color=c=0x181818:s=640x360:r=30:d={seconds}",
            "-f", "lavfi", "-i", "color=c=white:s=90x90:r=30,format=rgba,geq=lum='p(X,Y)':a='if(lte(hypot(X-45,Y-45),44),255,0)'",
            "-filter_complex", f"[0:v][1:v]overlay=x='{x_expr}':y=135:shortest=1,format=yuv420p",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", str(path)], check=True)


def centroids(video: Path, w: int, h: int) -> list[float]:
    p = run_ff(["ffmpeg", "-v", "error", "-i", str(video), "-vf", "format=gray", "-f", "rawvideo", "-"],
               capture_output=True, check=True)
    fr = np.frombuffer(p.stdout, np.uint8).reshape(-1, h, w)
    out = []
    for f in fr[::3]:
        xs = np.where(f > 128)[1]
        if xs.size:
            out.append(float(xs.mean()) / w)
    return out


class MathTest(unittest.TestCase):
    def test_path_expr_and_crop(self):
        pts = [{"t": 1.0, "x": 0.2, "y": 0.5}, {"t": 3.0, "x": 0.8, "y": 0.5}]
        e = R.path_expr(pts, "x", 1.0, 1.0)
        self.assertEqual(e, "if(lt(t,0.0000),0.2000,if(lt(t,2.0000),0.2000+(0.6000)*(t-0.0000)/2.0000,0.8000))")
        crop = R.reframe_crop({"in": 1.0, "focus_path": pts}, 540, 960, 1.0)
        self.assertTrue(crop.startswith("crop=540:960:'clip((if("))
        self.assertIn("*iw-540/2,0,iw-540)", crop)
        self.assertEqual(R.reframe_crop({"focus_x": 0.3}, 540, 960, 1.0), "crop=540:960:'(iw-540)*0.3000':'(ih-960)*0.5000'")
        self.assertEqual(R.reframe_crop({"focus_path": [{"t": 0}]}, 540, 960, 1.0)[:20], "crop=540:960:'(iw-54")  # bad path ignored

    def test_focus_for_and_simplify(self):
        self.assertEqual(FS.focus_for(0.5, 0.5, 1920, 1080, 1080, 1920), (0.5, 0.5))
        fx, _ = FS.focus_for(0.9, 0.5, 1920, 1080, 1080, 1920)
        self.assertEqual(fx, 1.0)  # the window stops at the edge
        line = [(t / 10, t / 100, 0.5) for t in range(50)]
        self.assertEqual(len(FS.simplify(line, 0.01)), 2)


@unittest.skipUnless(HAVE_FFMPEG and HAVE_VISION, "needs ffmpeg and Apple Vision (pyobjc-framework-Vision)")
class VisionTest(unittest.TestCase):
    def test_static_and_moving_subject(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "input").mkdir()
            (job / "plan").mkdir()
            ball_clip(job / "input" / "static.mp4", "470")
            ball_clip(job / "input" / "moving.mp4", "40+120*t")
            st = FS.analyse(job / "input" / "static.mp4", 0, None, 270, 480)
            self.assertTrue(st["static"])
            self.assertAlmostEqual(st["subject"]["x"], (470 + 45) / 640, delta=0.03)
            self.assertNotIn("focus_path", st)
            mv = FS.analyse(job / "input" / "moving.mp4", 0, None, 270, 480)
            self.assertFalse(mv["static"])
            xs = [p["x"] for p in mv["focus_path"]]
            self.assertEqual(xs, sorted(xs))  # follows the subject left to right
            plan = {"output": {"width": 270, "height": 480, "fps": 30},
                    "clips": [{"src": "input/moving.mp4", "in": 0, "out": 4}, {"src": "input/static.mp4", "in": 0, "out": 2}],
                    "captions": {"enabled": False}}
            (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
            r = subprocess.run([sys.executable, str(TOOLS / "find_subject.py"), "--job", str(job), "--write-plan"],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            p = json.loads((job / "plan" / "edit_plan.json").read_text())
            self.assertIn("focus_path", p["clips"][0])
            self.assertIn("focus_x", p["clips"][1])
            self.assertTrue((job / "plan" / "edit_plan.before_subjects.json").exists())
            a = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", "assemble"],
                               capture_output=True, text=True)
            self.assertEqual(a.returncode, 0, a.stdout + a.stderr)
            moving = centroids(job / "work" / "seg_000.mp4", 270, 480)
            static = centroids(job / "work" / "seg_001.mp4", 270, 480)
            self.assertGreater(len(moving), 20)
            self.assertTrue(all(0.3 <= x <= 0.7 for x in moving), (min(moving), max(moving)))
            self.assertTrue(all(0.3 <= x <= 0.7 for x in static))
            self.assertLess(max(static) - min(static), 0.02)  # one focus point: no drift


if __name__ == "__main__":
    unittest.main()
