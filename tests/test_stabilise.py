"""T25: opt-in per-clip stabilisation with deshake; clips without the flag keep exactly the old filter chain."""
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

import render_edl  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None

# The chain render_edl built before T25 for this clip (copied from the old render_segment), so "no flag = as before".
OLD_CHAIN = [
    "setpts=(PTS-STARTPTS)/1.00000",
    "scale='if(gt(a,540/960),-2,540)':'if(gt(a,540/960),960,-2)'",
    "crop=540:960:'(iw-540)*0.4000':'(ih-960)*0.5000'",
    "scale=w='trunc(540*(1.0000+(0.1000)*min(t/2.0000,1))/2)*2':h='trunc(960*(1.0000+(0.1000)*min(t/2.0000,1))/2)*2':eval=frame",
    "crop=540:960:'(iw-540)/2':'(ih-960)/2'",
    "fps=30", "setsar=1", "format=yuv420p",
]
CLIP = {"src": "input/a.mp4", "in": 0, "out": 2, "focus_x": 0.4, "zoom": {"from": 1.0, "to": 1.1}}


def mean_shift(video: Path, w: int = 270, h: int = 480) -> float:
    """Mean frame-to-frame translation (pixels at w x h) from phase correlation."""
    import cv2
    p = run_ff(["ffmpeg", "-v", "error", "-i", str(video), "-vf", f"scale={w}:{h},format=gray",
                "-f", "rawvideo", "-"], capture_output=True, check=True)
    n = len(p.stdout) // (w * h)
    fr = np.frombuffer(p.stdout[: n * w * h], np.uint8).reshape(n, h, w).astype(np.float64)
    win = cv2.createHanningWindow((w, h), cv2.CV_64F)
    shifts = [np.hypot(*cv2.phaseCorrelate(fr[k], fr[k + 1], win)[0]) for k in range(n - 1)]
    return float(np.mean(shifts))


class ChainTest(unittest.TestCase):
    def test_no_flag_is_the_old_chain(self):
        self.assertEqual(render_edl.segment_filters(CLIP, False, 540, 960, 30, 2.0, 478, 850), OLD_CHAIN)
        self.assertEqual(render_edl.segment_filters({**CLIP, "stabilise": False}, False, 540, 960, 30, 2.0), OLD_CHAIN)

    def test_flag_adds_deshake_and_crop_first(self):
        vf = render_edl.segment_filters({**CLIP, "stabilise": True}, False, 540, 960, 30, 2.0, 478, 850)
        self.assertEqual(vf[0], "deshake=rx=32:ry=32:edge=mirror")
        self.assertEqual(vf[1], "crop=trunc(iw*0.9700/2)*2:trunc(ih*0.9700/2)*2")
        self.assertEqual(vf[2:], OLD_CHAIN)
        us = render_edl.segment_filters({**CLIP, "stabilize": {"shift": 99, "crop": 0.5}}, False, 540, 960, 30, 2.0)
        self.assertEqual(us[0], "deshake=rx=64:ry=64:edge=mirror")  # clamped, US spelling accepted
        self.assertIn("0.8000", us[1])

    def test_big_sources_are_scaled_before_deshake(self):
        vf = render_edl.segment_filters({**CLIP, "stabilise": True}, False, 540, 960, 30, 2.0, 2160, 3840)
        self.assertEqual(vf[0], "scale=-2:1920")
        self.assertTrue(vf[1].startswith("deshake"))

    def test_images_are_not_stabilised(self):
        vf = render_edl.segment_filters({"src": "p.jpg", "duration": 1, "stabilise": True}, True, 540, 960, 30, 1.0)
        self.assertFalse(any("deshake" in f for f in vf))


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class ShakyClipTest(unittest.TestCase):
    def test_deshake_cuts_frame_to_frame_motion(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            still = td / "still.png"
            run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "mandelbrot=s=520x894",
                    "-frames:v", "1", str(still)], check=True)
            jobs = {}
            for name, stab in (("plain", False), ("stab", True)):
                job = td / name
                (job / "input").mkdir(parents=True)
                (job / "plan").mkdir()
                # hand-held shake: two sines per axis, up to about +-14 px a frame at 480x854
                run_ff(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-framerate", "30", "-t", "3", "-i", str(still),
                        "-vf", "crop=480:854:x='20+12*sin(n*1.9)+7*sin(n*0.7)':y='20+12*cos(n*1.3)+7*sin(n*2.3)'",
                        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", str(job / "input" / "a.mp4")],
                       check=True)
                plan = {"output": {"width": 270, "height": 480, "fps": 30},
                        "clips": [{"src": "input/a.mp4", "in": 0, "out": 3, "stabilise": stab}]}
                (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
                p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", "assemble"],
                                   capture_output=True, text=True)
                self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
                jobs[name] = (job, json.loads(p.stdout)["assemble"])
            self.assertEqual(jobs["stab"][1]["stabilised_clips"], [0])
            self.assertEqual(jobs["plain"][1]["stabilised_clips"], [])
            before = mean_shift(jobs["plain"][0] / "work" / "assembled.mp4")
            after = mean_shift(jobs["stab"][0] / "work" / "assembled.mp4")
            print(f"\nmean frame-to-frame shift: {before:.2f} px -> {after:.2f} px ({1 - after / before:.0%} less)")
            self.assertGreater(before, 3.0)
            self.assertLessEqual(after, 0.6 * before)


if __name__ == "__main__":
    unittest.main()
