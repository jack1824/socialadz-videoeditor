"""T21: J/L cuts (audio edits off the picture cuts) and speed ramps (stepped pieces with matching atempo)."""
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

import render_edl as R  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
W, H, F = 160, 284, 30


def ff(*a):
    run_ff(["ffmpeg", "-y", "-v", "error", *map(str, a)], check=True)


def render(job: Path, plan: dict, stage: str = "assemble") -> dict:
    (job / "plan").mkdir(exist_ok=True)
    (job / "plan" / "edit_plan.json").write_text(json.dumps({"output": {"width": W, "height": H, "fps": F},
                                                             "captions": {"enabled": False}, "brand": False, **plan}))
    p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", stage],
                       capture_output=True, text=True)
    assert p.returncode == 0, p.stdout + p.stderr
    return json.loads(p.stdout)


def tone_energy(path: Path, freq: float, win: float = 0.02) -> tuple[np.ndarray, np.ndarray]:
    """Per-window energy of one frequency (Goertzel-style projection) in a file's audio."""
    p = run_ff(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
               capture_output=True, check=True)
    a = np.frombuffer(p.stdout, np.float32).astype(np.float64)
    n = int(win * 16000)
    k = len(a) // n
    t = np.arange(n) / 16000
    c, s = np.cos(2 * np.pi * freq * t), np.sin(2 * np.pi * freq * t)
    fr = a[: k * n].reshape(k, n)
    e = (fr @ c) ** 2 + (fr @ s) ** 2
    return (np.arange(k) + 0.5) * win, e / (e.max() + 1e-12)


class RampMathTest(unittest.TestCase):
    def test_steps_keep_the_exact_duration(self):
        c = {"in": 0, "out": 3, "speed_ramp": [{"t": 0, "speed": 1}, {"t": 1, "speed": 3}]}
        st = R.ramp_steps(c)
        self.assertEqual(len(st), 11)  # 10 pieces for the 1 -> 3 section, 1 for the held 3x
        speeds = [v for _, _, v in st]
        self.assertEqual(speeds, sorted(speeds))  # monotonic
        exact = np.log(3) / 2 + 2 / 3  # integral of ds / (1 + 2s) over [0, 1], then 2 s at 3x
        self.assertAlmostEqual(R.clip_duration(c), exact, places=6)
        self.assertAlmostEqual(R.src_to_out(c, 3.0), exact, places=6)
        self.assertAlmostEqual(R.src_to_out(c, 0.5), np.log(2) / 2, places=6)
        self.assertIsNone(R.ramp_steps({"in": 0, "out": 2, "speed": 2}))
        self.assertIn("__RAMP__", R.segment_filters(c, False, W, H, F, exact))

    def test_interpolate_only_short_slow_motion(self):
        c = {"in": 0, "out": 1, "speed": 0.5, "interpolate": True}
        self.assertTrue(any(f.startswith("minterpolate") for f in R.segment_filters(c, False, W, H, F, 2.0)))
        self.assertFalse(any(f.startswith("minterpolate") for f in R.segment_filters(c, False, W, H, F, 4.0)))
        self.assertFalse(any(f.startswith("minterpolate") for f in R.segment_filters({**c, "speed": 1.5}, False, W, H, F, 0.7)))


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class JCutTest(unittest.TestCase):
    def test_j_cut_hears_the_next_clip_early(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "input").mkdir()
            for name, col, f in (("a", "red", 440), ("b", "blue", 1800)):
                ff("-f", "lavfi", "-i", f"color=c={col}:s={W}x{H}:r={F}:d=4", "-f", "lavfi", "-i", f"sine=f={f}:d=4",
                   "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le", job / "input" / f"{name}.mov")
            clips = [{"src": "input/a.mov", "in": 0, "out": 2}, {"src": "input/b.mov", "in": 1, "out": 3}]
            r0 = render(job, {"clips": clips})["assemble"]
            r1 = render(job, {"clips": [clips[0], {**clips[1], "audio_lead": 0.4}]})["assemble"]
            self.assertAlmostEqual(r1["duration"], r0["duration"], places=3)  # total length unchanged
            self.assertEqual(r1["jl_cuts"]["audio_edits"][0]["audio_cut"], 1.6)
            t, e = tone_energy(job / "work" / "assembled.mp4", 1800)
            on = t[e > 0.3]
            self.assertAlmostEqual(on.min(), 1.6, delta=0.04)  # b's sound 0.4 s before its first frame at 2.0
            t, e = tone_energy(job / "work" / "assembled.mp4", 440)
            self.assertAlmostEqual(t[e > 0.3].max(), 1.6, delta=0.04)  # a's sound ends at the audio edit
            # the picture still cuts at 2.0 s: frame colour
            p = run_ff(["ffmpeg", "-v", "error", "-ss", "1.9", "-i", str(job / "work" / "assembled.mp4"),
                        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
            px = np.frombuffer(p.stdout, np.uint8).reshape(H, W, 3)[H // 2, W // 2]
            self.assertGreater(int(px[0]), 200)  # still red at 1.9 s
            # an L-cut the other way: a's sound runs 0.3 s into b's picture
            r2 = render(job, {"clips": [{**clips[0], "audio_tail": 0.3}, clips[1]]})["assemble"]
            self.assertEqual(r2["jl_cuts"]["audio_edits"][0]["audio_cut"], 2.3)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class RampRenderTest(unittest.TestCase):
    def test_ramp_is_monotonic_and_in_sync(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "input").mkdir()
            # picture: frame n has grey level n (frames 0..119 over 4 s); sound: a 30 ms click at source 2.9 s
            ff("-f", "lavfi", "-i", f"color=c=black:s={W}x{H}:r={F}:d=4", "-f", "lavfi", "-i",
               "aevalsrc='if(between(t,2.9,2.93),0.8*sin(2*PI*1000*t),0)':s=48000:d=4",
               "-vf", "geq=lum='N*2':cb=128:cr=128", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0",
               "-c:a", "pcm_s16le", job / "input" / "n.mov")
            c = {"src": "input/n.mov", "in": 0, "out": 3, "speed_ramp": [{"t": 0, "speed": 1}, {"t": 1, "speed": 3}]}
            r = render(job, {"clips": [c]})["assemble"]
            self.assertEqual(r["speed_ramps"], [0])
            seg = job / "work" / "seg_000.mp4"
            # read the Y plane as stored (a gray conversion would rescale the limited-range values)
            p = run_ff(["ffmpeg", "-v", "error", "-i", str(seg), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"],
                       capture_output=True, check=True)
            fsz = W * H * 3 // 2
            raw = np.frombuffer(p.stdout, np.uint8)
            lum = raw[: len(raw) // fsz * fsz].reshape(-1, fsz)[:, (H // 2) * W + W // 2].astype(float)
            src_frame = lum / 2  # which source frame each output frame shows
            step = np.diff(src_frame)
            self.assertGreaterEqual(step.min(), 0)               # never goes backwards
            self.assertAlmostEqual(step[-15:].mean(), 3.0, delta=0.4)  # ends at 3x
            # every output frame shows the source frame the ramp says (s(t) inverted from src_to_out), within 1.5 frames
            grid = np.linspace(0, 3, 3001)
            out_t = np.array([R.src_to_out(c, g) for g in grid])
            expect = np.interp(np.arange(len(src_frame)) / F, out_t, grid) * F
            self.assertLessEqual(float(np.max(np.abs(src_frame - expect))), 1.5)
            self.assertLess(step[:5].mean(), step[-5:].mean())  # speeds up
            # sync: the click (source 2.9 s) sounds when the picture shows source frame 87
            t, e = tone_energy(seg, 1000, win=0.005)
            click = t[int(np.argmax(e))]
            frame_t = (np.argmin(np.abs(src_frame - 2.9 * F))) / F
            self.assertLessEqual(abs(click - frame_t), 1 / F + 0.006)
            self.assertAlmostEqual(R.clip_duration(c), np.log(3) / 2 + 2 / 3, places=4)

    def test_plans_without_the_fields_keep_the_old_chain(self):
        c = {"src": "x.mp4", "in": 0, "out": 2, "speed": 1.5}
        vf = R.segment_filters(c, False, W, H, F, 2 / 1.5)
        self.assertEqual(vf[0], "setpts=(PTS-STARTPTS)/1.50000")
        self.assertNotIn("__RAMP__", vf)


if __name__ == "__main__":
    unittest.main()
