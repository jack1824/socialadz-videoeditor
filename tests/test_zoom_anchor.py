"""zoom.x / zoom.y anchor a punch-in: x=0 keeps the left edge, the default (0.5) keeps the centre."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import render_edl  # noqa: E402
from common import run_ff  # noqa: E402


class ZoomAnchorTest(unittest.TestCase):
    def test_default_is_centre_crop(self):
        vf = render_edl.segment_filters({"zoom": {"from": 1.5, "to": 1.5}}, False, 180, 320, 30, 1.0)
        self.assertIn("crop=180:320:'(iw-180)/2':'(ih-320)/2'", ",".join(vf))

    def test_anchor_left_keeps_left_edge(self):
        with tempfile.TemporaryDirectory() as td:
            src, out = Path(td) / "src.mp4", Path(td) / "f.png"
            # left half red, right half blue
            run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=red:s=90x320:d=1", "-f", "lavfi", "-i",
                    "color=blue:s=90x320:d=1", "-filter_complex", "hstack", "-pix_fmt", "yuv420p", "-t", "1", str(src)],
                   max_seconds=2)
            for x, expect_red in ((0.0, True), (1.0, False)):
                vf = render_edl.segment_filters({"zoom": {"from": 2.0, "to": 2.0, "x": x}}, False, 180, 320, 30, 1.0)
                run_ff(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vf", ",".join(vf), "-frames:v", "1", str(out)],
                       max_seconds=2)
                from PIL import Image
                r, g, b = Image.open(out).convert("RGB").getpixel((170, 160))  # right edge of the frame
                self.assertEqual(r > b, expect_red, (x, (r, g, b)))


if __name__ == "__main__":
    unittest.main()
