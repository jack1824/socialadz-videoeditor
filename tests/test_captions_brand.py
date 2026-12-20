"""Brand kit in renders: caption style under the plan's style, libass fontsdir, loudness default, logo bug in the
safe zone. With no brand (SF_BRAND=none) captions and renders are exactly as before."""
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
if (ROOT / "bin" / "ffmpeg").exists():
    os.environ["PATH"] = str(ROOT / "bin") + os.pathsep + os.environ.get("PATH", "")

import platforms  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
WORDS = [{"w": w, "s": 0.4 + k * 0.4, "e": 0.75 + k * 0.4} for k, w in enumerate("hello there my friend".split())]


def make_captions(td: Path, env: dict, *extra) -> tuple[dict, str]:
    (td / "w.json").write_text(json.dumps({"words": WORDS}))
    out = td / f"c{len(list(td.glob('c*.ass')))}.ass"
    p = subprocess.run([sys.executable, str(TOOLS / "make_captions.py"), "--words", str(td / "w.json"), "--out", str(out),
                        "--width", "540", "--height", "960", "--platform", "reels", *extra],
                       capture_output=True, text=True, env={**os.environ, **env})
    assert p.returncode == 0, p.stdout + p.stderr
    return json.loads(p.stdout), out.read_text()


def brand_file(td: Path, logo: str = "") -> Path:
    b = json.loads((ROOT / "brand" / "brand.json").read_text())
    b["logo"] = {**b.get("logo", {}), "file": logo, "placement": "top-right", "max_width": 0.2}
    b["loudness_lufs"] = -16
    f = td / "brand.json"
    f.write_text(json.dumps(b))
    return f


class CaptionBrandTest(unittest.TestCase):
    def test_no_brand_is_unchanged(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            r0, ass0 = make_captions(td, {"SF_BRAND": "none"})
            r1, ass1 = make_captions(td, {}, "--no-brand")
            self.assertEqual(ass0, ass1)
            self.assertIsNone(r0["brand"])
            self.assertIn("Style: Cap,Arial,52,&H00FFFFFF,&H004DE1FF,", ass0)  # the pre-brand defaults
            self.assertIn("}HELLO{", ass0)  # uppercase, the pre-brand default

    def test_brand_font_and_highlight_under_the_plan_style(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            env = {"SF_BRAND": str(brand_file(td))}
            r, ass = make_captions(td, env)
            self.assertEqual(r["brand"], "StyleForge")
            self.assertEqual(r["font"], "Montserrat ExtraBold")  # the name libass matches in the font file
            self.assertIn("Style: Cap,Montserrat ExtraBold,", ass)
            self.assertIn("&H005AB8E8", ass)  # brand caption_highlight #E8B85A in ASS BGR order
            self.assertIn("}hello{", ass)  # brand uppercase: false
            r, ass = make_captions(td, env, "--style", json.dumps({"highlight": "#00FF00", "uppercase": True}))
            self.assertIn("&H0000FF00", ass)  # the plan wins
            self.assertIn("}HELLO{", ass)
            self.assertIn("Style: Cap,Montserrat ExtraBold,", ass)  # brand still fills what the plan leaves out
            r, ass = make_captions(td, env, "--style", json.dumps({"font": "Arial"}))
            self.assertIn("Style: Cap,Arial,", ass)  # a plan font drops the brand font file


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class RenderBrandTest(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        td = Path(self.td.name)
        job = self.job = td / "job"
        for d in ("input", "plan", "work"):
            (job / d).mkdir(parents=True)
        run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x303030:s=270x480:r=30:d=2.5",
                "-f", "lavfi", "-i", "sine=f=330:d=2.5", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
                "-shortest", str(job / "input" / "a.mp4")], check=True)
        run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=200x100", "-frames:v", "1",
                str(td / "logo.png")], check=True)
        self.brand = brand_file(td, str(td / "logo.png"))
        plan = {"output": {"width": 270, "height": 480, "fps": 30}, "clips": [{"src": "input/a.mp4", "in": 0, "out": 2.5}],
                "audio": {"keep_clip_audio": True, "fade_out": 0}, "captions": {"enabled": True}}
        (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
        (job / "work").mkdir(exist_ok=True)

    def tearDown(self):
        self.td.cleanup()

    def render(self, env: dict) -> dict:
        args = [sys.executable, str(TOOLS / "render_edl.py"), "--job", str(self.job), "--stage"]
        e = {**os.environ, **env}
        for st in ("assemble", "captions", "finish"):
            if st == "captions":
                sys.path.insert(0, str(TOOLS))
                import render_edl
                (self.job / "work" / "transcript.json").write_text(json.dumps(
                    {"timeline_sig": render_edl.timeline_sig(self.job), "words": WORDS}))
            p = subprocess.run(args + [st], capture_output=True, text=True, env=e)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        return json.loads(p.stdout)["finish"]

    def frame(self) -> list:
        p = run_ff(["ffmpeg", "-v", "error", "-ss", "1.0", "-i", str(self.job / "output" / "final.mp4"), "-frames:v", "1",
                    "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
        return p.stdout

    def test_brand_render(self):
        fin = self.render({"SF_BRAND": str(self.brand)})
        self.assertEqual(fin["brand"]["name"], "StyleForge")
        self.assertTrue(fin["brand"]["logo"])
        self.assertEqual(fin["loudness"]["target_lufs"], -16.0)  # brand loudness when the plan sets none
        self.assertIn("Style: Cap,Montserrat ExtraBold,", (self.job / "work" / "captions.ass").read_text())
        # libass really uses the brand file (fontsdir), not a system fallback
        sys.path.insert(0, str(TOOLS))
        import render_edl
        saved = os.environ.get("SF_BRAND")
        os.environ["SF_BRAND"] = str(self.brand)
        try:
            plan = render_edl.load_plan(self.job, None)
            ass = [f for f in render_edl.text_chain(self.job, plan) if f.startswith("ass=")][0]
        finally:
            if saved is None:
                os.environ.pop("SF_BRAND", None)
            else:
                os.environ["SF_BRAND"] = saved
        self.assertIn(":fontsdir=", ass)
        p = run_ff(["ffmpeg", "-v", "verbose", "-f", "lavfi", "-i", "color=s=270x480:d=1", "-vf", ass, "-f", "null", "-"],
                   cwd=str(self.job), capture_output=True, text=True)
        self.assertIn("-> Montserrat-ExtraBold", p.stderr)
        import numpy as np
        f = np.frombuffer(self.frame(), np.uint8).reshape(480, 270, 3).astype(int)
        red = (f[:, :, 0] > 180) & (f[:, :, 1] < 80) & (f[:, :, 2] < 80)
        ys, xs = np.where(red)
        r = platforms.safe_rect(platforms.get("reels"), 270, 480)
        self.assertGreater(len(xs), 100)  # the logo bug is drawn ...
        self.assertTrue(xs.min() >= r["x0"] - 1 and xs.max() <= r["x1"] and ys.min() >= r["y0"] - 1 and ys.max() <= r["y1"])
        self.assertGreater(xs.mean(), 135)  # ... top-right, inside the profile's safe zone
        self.assertLess(ys.mean(), 240)

    def test_no_brand_render_is_brand_free(self):
        fin = self.render({"SF_BRAND": "none"})
        self.assertIsNone(fin["brand"])
        self.assertEqual(fin["loudness"]["target_lufs"], -14.0)
        self.assertIn("Style: Cap,Arial,", (self.job / "work" / "captions.ass").read_text())
        import numpy as np
        f = np.frombuffer(self.frame(), np.uint8).reshape(480, 270, 3).astype(int)
        self.assertEqual(int(((f[:, :, 0] > 180) & (f[:, :, 1] < 80) & (f[:, :, 2] < 80)).sum()), 0)


if __name__ == "__main__":
    unittest.main()
