"""T04: the delivered file has a bitrate cap, H.264 High, a closed 2 s GOP, AAC 48 kHz and the moov atom up front."""
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)
if (ROOT / "bin" / "ffmpeg").exists():
    os.environ["PATH"] = str(ROOT / "bin") + os.pathsep + os.environ.get("PATH", "")

import render_edl  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def top_level_boxes(path: Path) -> list[str]:
    """MP4 top-level box types in file order."""
    out = []
    with open(path, "rb") as f:
        while True:
            head = f.read(8)
            if len(head) < 8:
                break
            size, typ = struct.unpack(">I4s", head)
            hdr = 8
            if size == 1:
                size = struct.unpack(">Q", f.read(8))[0]
                hdr = 16
            elif size == 0:
                out.append(typ.decode("latin-1"))
                break
            out.append(typ.decode("latin-1"))
            f.seek(size - hdr, 1)
    return out


def make_noise_clip(path: Path, seconds: float, w: int = 270, h: int = 480, fps: int = 30):
    """A clip that x264 cannot compress (heavy temporal noise) with a tone, so a bitrate cap is always hit."""
    run_ff(["ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", f"testsrc2=s={w}x{h}:r={fps}:d={seconds}",
            "-f", "lavfi", "-i", f"sine=frequency=330:sample_rate=48000:duration={seconds}",
            "-vf", "noise=alls=60:allf=t", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0",
            "-c:a", "aac", "-shortest", str(path)], check=True)


def make_job(root: Path, plan: dict, seconds: float = 8.0) -> Path:
    job = root / "job"
    for d in ("input", "plan", "work", "output"):
        (job / d).mkdir(parents=True, exist_ok=True)
    make_noise_clip(job / "input" / "noise.mp4", seconds)
    (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
    return job


def run_tool(*args) -> dict:
    p = subprocess.run([sys.executable, *map(str, args)], capture_output=True, text=True)
    if p.returncode != 0:
        raise AssertionError(f"{args[0]} failed: {p.stdout[-1500:]} {p.stderr[-1500:]}")
    return json.loads(p.stdout)


class CapMathTest(unittest.TestCase):
    def test_default_cap_by_fps(self):
        self.assertEqual(render_edl.default_bitrate_cap(30), 12.0)
        self.assertEqual(render_edl.default_bitrate_cap(25), 12.0)
        self.assertEqual(render_edl.default_bitrate_cap(60), 16.0)

    def test_vbv_keeps_average_under_cap(self):
        # worst case: the encoder sits at maxrate the whole time and also spends the initial buffer
        for cap in (8.0, 12.0, 16.0):
            for dur in (6.7, 10, 15, 29.8, 60, 90, 600):
                v = render_edl.vbv_settings(cap, dur)
                m = v["maxrate_kbps"] / 1000
                self.assertAlmostEqual(v["bufsize_kbps"], 2 * v["maxrate_kbps"], delta=1)
                worst = m + v["vbv_init"] * (v["bufsize_kbps"] / 1000) / dur
                self.assertLessEqual(worst, cap, f"cap {cap} dur {dur}")

    def test_final_args(self):
        o = {"fps": 30, "crf": 18, "preset": "veryfast", "max_bitrate_mbps": 12}
        a = render_edl.final_video_args(o, 30.0)
        self.assertIn("-maxrate", a)
        self.assertEqual(a[a.index("-maxrate") + 1], "11640k")
        self.assertEqual(a[a.index("-bufsize") + 1], "23280k")
        self.assertEqual(a[a.index("-profile:v") + 1], "high")
        self.assertEqual(a[a.index("-g") + 1], "60")
        self.assertEqual(a[a.index("-flags") + 1], "+cgop")
        self.assertEqual(a[a.index("-crf") + 1], "18")
        self.assertNotIn("-maxrate", render_edl.final_video_args({**o, "max_bitrate_mbps": 0}, 30.0))

    def test_load_plan_sets_cap(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "plan").mkdir()
            (job / "plan" / "edit_plan.json").write_text(json.dumps({"clips": [{"src": "a.mp4", "in": 0, "out": 1}],
                                                                     "output": {"fps": 60}}))
            self.assertEqual(render_edl.load_plan(job, None)["output"]["max_bitrate_mbps"], 16.0)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class CappedRenderTest(unittest.TestCase):
    def test_capped_export(self):
        plan = {"output": {"width": 270, "height": 480, "fps": 30, "max_bitrate_mbps": 1.0},
                "clips": [{"src": "input/noise.mp4", "in": 0, "out": 8.0}],
                "audio": {"keep_clip_audio": True, "target_lufs": -14, "fade_out": 0},
                "captions": {"enabled": False}}
        with tempfile.TemporaryDirectory() as td:
            job = make_job(Path(td), plan)
            res = run_tool(TOOLS / "render_edl.py", "--job", job, "--stage", "all")
            fin = res["finish"]
            out = Path(fin["output"])
            st = fin["file"]
            self.assertLessEqual(st["video_mbps"], 1.0)
            self.assertEqual(st["video_codec"], "h264")
            self.assertEqual(st["video_profile"], "High")
            self.assertEqual(st["pix_fmt"], "yuv420p")
            self.assertEqual(st["audio_codec"], "aac")
            self.assertEqual(st["audio_rate"], 48000)
            self.assertEqual(st["bytes"], out.stat().st_size)
            self.assertEqual(fin["warnings"], [])
            boxes = top_level_boxes(out)
            self.assertLess(boxes.index("moov"), boxes.index("mdat"), boxes)
            # keyframes every 2 s (60 frames at 30 fps), scene cuts aside: the first two are 0 and <= 2 s
            p = run_ff(["ffprobe", "-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey",
                        "-show_entries", "frame=pts_time", "-of", "csv=p=0", str(out)],
                       capture_output=True, text=True, check=True)
            keys = [float(x) for x in p.stdout.split() if x.strip()]
            self.assertGreaterEqual(len(keys), 4)
            self.assertTrue(all(b - a <= 2.01 for a, b in zip(keys, keys[1:])), keys)


if __name__ == "__main__":
    unittest.main()
