"""T06: tools/validate_plan.py - strict, read-only plan check before any render."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)
import validate_plan as vp  # noqa: E402

FFMPEG = shutil.which("ffmpeg")
GYM = ROOT / "evals" / "cases" / "gym-01"


def make_clip(path: Path, w=270, h=480, d=3.0):
    run_ff([FFMPEG, "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s={w}x{h}:r=30:d={d}", "-f", "lavfi", "-i",
            f"sine=f=330:d={d}", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", str(path)], check=True)


@unittest.skipUnless(FFMPEG, "ffmpeg not on PATH")
class ValidatePlanTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.job = Path(cls.tmp.name) / "job"
        for s in ("input", "plan", "work/sfx", "analysis"):
            (cls.job / s).mkdir(parents=True)
        make_clip(cls.job / "input" / "a.mp4")  # 270x480, 3 s: 4x upscale to 1080x1920
        (cls.job / "work" / "sfx" / "pop.wav").write_bytes(b"RIFF")  # existence only
        (cls.job / "job.json").write_text(json.dumps({"brief": "a punchy 30-second reel", "options": {"aspect": "9:16"}}))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def plan(self, **over):
        p = {"output": {"width": 1080, "height": 1920, "fps": 30, "path": "output/final.mp4"},
             "clips": [{"src": "input/a.mp4", "in": 0, "out": 1.5},
                       {"src": "input/a.mp4", "in": 1.5, "out": 3.0, "transition_in": {"type": "fade", "dur": 0.3}}],
             "look": {"grain": 0, "sharpen": 0}, "texts": [], "overlays": [], "sfx": []}
        p.update(over)
        return p

    def run_plan(self, plan, raw=None, **kw):
        f = self.job / "plan" / "edit_plan.json"
        f.write_text(raw if raw is not None else json.dumps(plan))
        return vp.validate(self.job, **kw)

    def test_valid_plan_and_timeline_like_assemble(self):
        r = self.run_plan(self.plan())
        self.assertTrue(r["valid"], r["errors"])
        tl = r["timeline"]
        self.assertAlmostEqual(tl["duration"], 2.7, places=3)  # 1.5 + 1.5 - 0.3 fade overlap
        self.assertEqual([c["start"] for c in tl["clips"]], [0.0, 1.2])
        self.assertEqual(r["stats"]["max_upscale"], 4.0)

    def test_out_past_source_end_is_rejected(self):
        p = self.plan()
        p["clips"][1]["out"] = 4.2
        r = self.run_plan(p)
        self.assertFalse(r["valid"])
        self.assertTrue(any("out 4.2 is past the end of the source (3.00 s)" in e for e in r["errors"]), r["errors"])

    def test_missing_src_lists_what_is_there(self):
        p = self.plan()
        p["clips"][0]["src"] = "input/A_missing.mp4"
        r = self.run_plan(p)
        self.assertTrue(any("source not found: input/A_missing.mp4" in e and "a.mp4" in e for e in r["errors"]), r["errors"])

    def test_strict_json_and_structure(self):
        self.assertIn("not valid strict JSON", self.run_plan(None, raw='{"clips": [{"src": "input/a.mp4", "in": NaN, "out": 1}]}')["errors"][0])
        self.assertIn("plan has no clips", " ".join(self.run_plan(self.plan(clips=[]))["errors"]))
        bad = self.plan(output={"width": 1081, "height": 1920, "fps": 30})
        bad["clips"][0]["zoom"] = {"from": 0.8, "to": 1.0}
        bad["clips"][1]["focus_x"] = 1.4
        bad["clips"].append({"src": "input/a.mp4", "in": 1.0, "out": 1.03})
        errs = " | ".join(self.run_plan(bad)["errors"])
        for want in ("output.width 1081 must be even", "zoom.from must be 1.0-4.0", "focus_x must be 0-1", "a clip must last more than 0.04 s"):
            self.assertIn(want, errs)

    def test_tracks_safe_zone_reuse_and_upscale_warnings(self):
        p = self.plan(look={"grain": 8, "sharpen": 0.4},
                      texts=[{"text": "HOOK", "start": 0, "end": 1, "y": 0.95, "size": 80}],
                      sfx=[{"src": "work/sfx/pop.wav", "start": 9.0}, {"src": "work/sfx/nope.wav", "start": 0.5}],
                      overlays=[{"src": "work/graphics/none.webm", "start": 0, "end": 1}])
        p["clips"] += [{"src": "input/a.mp4", "in": 0.5, "out": 1.0}, {"src": "input/a.mp4", "in": 0.5, "out": 1.0, "transition_in": {"type": "fdae"}}]
        r = self.run_plan(p)
        errs, warns = " | ".join(r["errors"]), " | ".join(r["warnings"])
        self.assertIn("sfx[1] (work/sfx/nope.wav): source not found", errs)
        self.assertIn("overlays[0] (work/graphics/none.webm): source not found", errs)
        self.assertIn("texts[0] at y 0.95 is outside the safe zone", warns)
        self.assertIn("sfx[0] (work/sfx/pop.wav) starts at 9.00 s, outside", warns)
        self.assertIn("upscaled 4.00x", warns)
        self.assertIn("used 3 times", warns)
        self.assertIn("did you mean 'fade'", warns)

    def test_look_preset_and_missing_lut(self):
        r = self.run_plan(self.plan(grade={"lut": "analysis/grade.cube", "preset": "cool steel", "strength": 0.8}))
        self.assertTrue(r["valid"], r["errors"])
        self.assertIn("the orchestrator builds it from look 'cool steel'", " ".join(r["warnings"]))
        r = self.run_plan(self.plan(grade={"lut": "analysis/grade.cube", "preset": "neon-dream"}))
        self.assertIn("unknown look 'neon-dream'", " ".join(r["errors"]))

    def test_music_must_exist(self):
        r = self.run_plan(self.plan(audio={"music": "input/song.mp3"}))
        self.assertIn("audio.music not found: input/song.mp3", " ".join(r["errors"]))

    def test_target_from_options_or_brief(self):
        self.assertEqual(vp.target_seconds({"brief": "high-contrast, 30-second cinematic gym edit"}), 30)
        self.assertEqual(vp.target_seconds({"brief": "about 45 s long"}), 45)
        self.assertEqual(vp.target_seconds({"brief": "30-second", "options": {"target_seconds": 20}}), 20)
        self.assertIsNone(vp.target_seconds({"brief": "make it pop"}))
        r = self.run_plan(self.plan())  # 2.7 s vs the brief's 30 s
        self.assertIn("the edit is 2.7 s; the target is 30 s", " ".join(r["warnings"]))

    def test_cli_exit_codes_and_json(self):
        (self.job / "plan" / "edit_plan.json").write_text(json.dumps(self.plan()))
        ok = subprocess.run([sys.executable, str(ROOT / "tools" / "validate_plan.py"), "--job", str(self.job)], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout)
        self.assertTrue(json.loads(ok.stdout)["ok"])
        bad = self.plan()
        bad["clips"][0]["out"] = 9
        (self.job / "plan" / "edit_plan.json").write_text(json.dumps(bad))
        no = subprocess.run([sys.executable, str(ROOT / "tools" / "validate_plan.py"), "--job", str(self.job)], capture_output=True, text=True)
        self.assertEqual(no.returncode, 1)
        out = json.loads(no.stdout)
        self.assertFalse(out["ok"])
        self.assertFalse(out["valid"])
        self.assertTrue(out["error"].startswith("1 error: clips[0]"), out["error"])


@unittest.skipUnless(FFMPEG and (GYM / "input").is_dir(), "gym-01 inputs not present (git-ignored; only in the main checkout)")
class GymPlanTest(unittest.TestCase):
    def test_gym01_plan_is_accepted_and_out_past_source_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            shutil.copytree(GYM / "input", job / "input")
            (job / "plan").mkdir()
            (job / "work" / "sfx").mkdir(parents=True)
            plan = json.loads((GYM / "plan" / "edit_plan.json").read_text())
            for s in plan.get("sfx", []):  # the case keeps no sound files: stand-ins with the same names
                (job / s["src"]).write_bytes(b"RIFF")
            shutil.copy(GYM / "job.json", job / "job.json")
            (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
            r = vp.validate(job)
            self.assertTrue(r["valid"], r["errors"])
            self.assertAlmostEqual(r["timeline"]["duration"], 29.6, delta=0.3)
            plan["clips"][0]["out"] = 99
            (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
            self.assertFalse(vp.validate(job)["valid"])


if __name__ == "__main__":
    unittest.main()
