"""T19: HLG/PQ sources are tone-mapped to SDR BT.709 before grading; log is flagged, not guessed; SDR is untouched."""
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

import common  # noqa: E402
import render_edl as R  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
W, H = 192, 336


def ff(*a):
    run_ff(["ffmpeg", "-y", "-v", "error", *map(str, a)], check=True)


def to_hdr(sdr: Path, out: Path, trc: str):
    """BT.2408-style HDR copy of an SDR clip: SDR white at 203 cd/m2, BT.2020, 10-bit HEVC, tagged."""
    ff("-i", sdr, "-vf", f"zscale=tin=bt709:pin=bt709:min=bt709:t=linear:npl=203,format=gbrpf32le,"
       f"zscale=p=bt2020:t={trc}:m=bt2020nc:r=tv:npl=203,format=yuv420p10le", "-c:v", "libx265", "-preset", "ultrafast",
       "-x265-params", f"log-level=error:crf=12:colorprim=bt2020:transfer={trc}:colormatrix=bt2020nc",
       "-color_primaries", "bt2020", "-color_trc", trc, "-colorspace", "bt2020nc", "-tag:v", "hvc1", out)


def luma(path: Path) -> tuple[float, float]:
    p = run_ff(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "format=gray", "-f", "rawvideo", "-"],
               capture_output=True, check=True)
    a = np.frombuffer(p.stdout, np.uint8).astype(np.float64)
    return a.mean(), a.std()


def tags(path: Path) -> list[str]:
    p = run_ff(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                "stream=color_primaries,color_transfer,color_space", "-of", "csv=p=0", str(path)],
               capture_output=True, text=True, check=True)
    return p.stdout.strip().split(",")


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class HdrTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.td = tempfile.TemporaryDirectory()
        job = cls.job = Path(cls.td.name) / "job"
        for d in ("input", "plan"):
            (job / d).mkdir(parents=True)
        sdr = job / "input" / "sdr.mp4"
        ff("-f", "lavfi", "-i", f"testsrc2=s={W}x{H}:r=30:d=1.5", "-vf",
           # a photo-like level: testsrc2's full-saturation bars at full brightness are not what cameras record
           "eq=saturation=0.6:brightness=-0.08,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
           "-c:v", "libx264", "-preset",
           "ultrafast", "-crf", "8", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", sdr)
        to_hdr(sdr, job / "input" / "hlg.mov", "arib-std-b67")
        to_hdr(sdr, job / "input" / "pq.mov", "smpte2084")
        # "log": 10-bit BT.2020 with no HDR transfer and a log tag, as phones write it
        ff("-i", sdr, "-vf", "format=yuv420p10le", "-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error",
           "-color_primaries", "bt2020", "-colorspace", "bt2020nc", "-metadata:s:v", "handler_name=Apple Log", job / "input" / "log.mov")
        plan = {"output": {"width": W, "height": H, "fps": 30},
                "clips": [{"src": f"input/{n}", "in": 0, "out": 1.2} for n in ("sdr.mp4", "hlg.mov", "pq.mov", "log.mov")],
                "audio": {"keep_clip_audio": True, "fade_out": 0}, "captions": {"enabled": False}}
        (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
        p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", "all"],
                           capture_output=True, text=True)
        assert p.returncode == 0, p.stdout + p.stderr
        cls.res = json.loads(p.stdout)

    @classmethod
    def tearDownClass(cls):
        cls.td.cleanup()

    def test_detection(self):
        self.assertEqual(common.hdr_class(self.job / "input" / "hlg.mov"), "hlg")
        self.assertEqual(common.hdr_class(self.job / "input" / "pq.mov"), "pq")
        self.assertIsNone(common.hdr_class(self.job / "input" / "sdr.mp4"))
        self.assertEqual(common.tonemap_filters(self.job / "input" / "sdr.mp4"), [])
        a = self.res["assemble"]
        self.assertEqual(a["hdr_clips"], {"1": "hlg", "2": "pq"})
        self.assertEqual(a["log_clips"], [3])
        self.assertIn("input_lut", a["warnings"][0])

    def test_hdr_segments_match_sdr_contrast(self):
        ref = luma(self.job / "work" / "seg_000.mp4")
        for k in (1, 2):
            m, s = luma(self.job / "work" / f"seg_{k:03d}.mp4")
            print(f"\nseg {k}: luma mean {m / ref[0] - 1:+.1%}, std {s / ref[1] - 1:+.1%} vs SDR")
            self.assertLess(abs(m / ref[0] - 1), 0.15, (k, m, ref))
            self.assertLess(abs(s / ref[1] - 1), 0.15, (k, s, ref))

    def test_sdr_clips_keep_the_old_chain(self):
        # nothing is added for SDR (same filters, same encode args: byte-identical segments); converted ones are BT.709
        self.assertEqual(R.color_pre(self.job, {"src": "input/sdr.mp4"}, self.job / "input" / "sdr.mp4"), ([], None))
        self.assertEqual(sorted(set(tags(self.job / "work" / "seg_001.mp4"))), ["bt709"])

    def test_output_is_tagged_bt709(self):
        self.assertEqual(sorted(set(tags(Path(self.res["finish"]["output"])))), ["bt709"])

    def test_contact_frames_are_tonemapped(self):
        d = Path(self.td.name) / "frames"
        sdr = common.extract_frames(self.job / "input" / "sdr.mp4", d, [0.5], width=W, prefix="s")[0]
        hlg = common.extract_frames(self.job / "input" / "hlg.mov", d, [0.5], width=W, prefix="h")[0]
        a, b = luma(sdr), luma(hlg)
        self.assertLess(abs(b[0] / a[0] - 1), 0.15)

    def test_input_lut_wins(self):
        c = {"src": "input/log.mov", "input_lut": "lut.cube"}
        (self.job / "lut.cube").write_text("LUT_3D_SIZE 2\n" + "\n".join(f"{r} {g} {b}" for b in (0, 1) for g in (0, 1) for r in (0, 1)) + "\n")
        pre, info = R.color_pre(self.job, c, self.job / "input" / "log.mov")
        self.assertTrue(pre[0].startswith("lut3d=file='"))
        self.assertEqual(info, {"input_lut": "lut.cube"})


if __name__ == "__main__":
    unittest.main()
