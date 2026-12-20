"""T27: texts and overlays marked behind_subject go under the person (mask from Apple Vision, cached per cut)."""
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

import subject_mask as SM  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
W, H = 270, 480


def ff(*a):
    run_ff(["ffmpeg", "-y", "-v", "error", *map(str, a)], check=True)


def frame(path: Path, t: float) -> np.ndarray:
    p = run_ff(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1", "-vf", f"scale={W}:{H}",
                "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
    return np.frombuffer(p.stdout, np.uint8).reshape(H, W, 3).astype(int)


def yellow(f):
    return (f[:, :, 0] > 200) & (f[:, :, 1] > 200) & (f[:, :, 2] < 90)


class RangeTest(unittest.TestCase):
    def test_ranges(self):
        self.assertEqual(SM.parse_ranges("1-2.5, 4-6"), [(1.0, 2.5), (4.0, 6.0)])
        with self.assertRaises(ValueError):
            SM.parse_ranges("0-6")  # over 5 s
        with self.assertRaises(ValueError):
            SM.parse_ranges("3-2")


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class CompositeTest(unittest.TestCase):
    """The compositing, with a known mask (a white block where 'the person' is) put in the renderer's cache."""

    def test_title_hidden_only_where_the_mask_is(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            for d in ("input", "plan"):
                (job / d).mkdir()
            ff("-f", "lavfi", "-i", f"color=c=0x303030:s={W}x{H}:r=30:d=3", "-c:v", "libx264", "-preset", "ultrafast",
               job / "input" / "a.mp4")
            text = {"text": "BEHIND", "start": 0.3, "end": 2.5, "y": 0.4, "size": 70, "color": "yellow", "stroke": 0,
                    "behind_subject": True}
            plan = {"output": {"width": W, "height": H, "fps": 30}, "clips": [{"src": "input/a.mp4", "in": 0, "out": 3}],
                    "captions": {"enabled": False}, "brand": False, "audio": {"fade_out": 0}, "texts": [text]}
            (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
            run = lambda st: subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", st],  # noqa: E731
                                            capture_output=True, text=True)
            self.assertEqual(run("assemble").returncode, 0)
            asm = job / "work" / "assembled.mp4"
            (job / "work" / "masks").mkdir()
            ff("-f", "lavfi", "-i", f"color=c=black:s={W // 2}x{H // 2}:r=30:d=3", "-vf",
               f"drawbox=x={W // 4 - 20}:y=0:w=40:h={H // 2}:color=white:t=fill,format=gray", "-c:v", "ffv1",
               job / "work" / "masks" / "subject.mkv")
            st = asm.stat()
            key = {"ranges": [[0.3, 2.5]], "assembled": [st.st_size, st.st_mtime_ns], "scale": 0.5, "quality": "balanced"}
            (job / "work" / "masks" / "subject.json").write_text(json.dumps({"key": key, "frames": 90}))
            r = run("finish")
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            fin = json.loads(r.stdout)["finish"]
            self.assertTrue(fin["behind_subject"]["cached"])
            f = frame(job / "output" / "final.mp4", 1.0)
            y = yellow(f)
            block = np.zeros((H, W), bool)
            block[:, W // 2 - 38:W // 2 + 38] = True  # the 40 px mask column, scaled 2x, minus the soft edge
            self.assertEqual(int((y & block).sum()), 0)       # hidden behind "the person"
            self.assertGreater(int((y & ~block).sum()), 200)  # visible elsewhere
            # stills seek the mask with the picture
            s = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", "stills",
                                "--times", "1.0"], capture_output=True, text=True)
            self.assertEqual(s.returncode, 0, s.stdout + s.stderr)

    def test_long_range_is_drawn_on_top_with_a_note(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            for d in ("input", "plan"):
                (job / d).mkdir()
            ff("-f", "lavfi", "-i", f"color=c=0x303030:s={W}x{H}:r=30:d=7", "-c:v", "libx264", "-preset", "ultrafast",
               job / "input" / "a.mp4")
            plan = {"output": {"width": W, "height": H, "fps": 30}, "clips": [{"src": "input/a.mp4", "in": 0, "out": 7}],
                    "captions": {"enabled": False}, "brand": False, "audio": {"fade_out": 0},
                    "texts": [{"text": "LONG", "start": 0, "end": 6.5, "color": "yellow", "behind_subject": True}]}
            (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
            for st in ("assemble", "finish"):
                r = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", st],
                                   capture_output=True, text=True)
                self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            fin = json.loads(r.stdout)["finish"]
            self.assertIn("longer than 5 s", fin["behind_subject"])
            self.assertGreater(int(yellow(frame(job / "output" / "final.mp4", 1.0)).sum()), 100)  # still drawn


@unittest.skipUnless(HAVE_FFMPEG and SM.vision_available() and os.environ.get("SF_TEST_PERSON_CLIP"),
                     "set SF_TEST_PERSON_CLIP to a clip with one person (not committed) to run the Vision mask test")
class VisionMaskTest(unittest.TestCase):
    def test_person_mask(self):
        with tempfile.TemporaryDirectory() as td:
            r = SM.make_mask(Path(os.environ["SF_TEST_PERSON_CLIP"]), [(0.5, 1.5)], Path(td) / "m.mkv")
            self.assertGreater(r["segmented_frames"], 0)
            m = frame(Path(td) / "m.mkv", 1.0)
            self.assertGreater((m[:, :, 0] > 128).mean(), 0.02)


if __name__ == "__main__":
    unittest.main()
