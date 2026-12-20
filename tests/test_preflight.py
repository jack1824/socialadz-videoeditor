"""T09: footage preflight (tools/preflight.py) and the colour facts in tools/index_footage.py."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import preflight as pf  # noqa: E402
from common import media_info, run_ff  # noqa: E402

FFMPEG = shutil.which("ffmpeg")


def ff(*args):
    run_ff([FFMPEG, "-y", "-v", "error", *map(str, args)], check=True)


def clip(path, size="320x568", r=30, d=2.0, vf=None, pix="yuv420p", audio=True):
    a = ["-f", "lavfi", "-i", f"testsrc2=s={size}:r={r}:d={d}"]
    if audio:
        a += ["-f", "lavfi", "-i", f"sine=f=440:d={d}", "-shortest", "-c:a", "aac"]
    ff(*a, *(["-vf", vf] if vf else []), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", pix, path)


def index(job: Path):
    """footage_index.json the way index_footage.py writes it (without the slow contact sheets)."""
    vids, imgs = [], []
    for p in sorted((job / "input").iterdir()):
        info = media_info(p)
        (imgs if info["kind"] == "image" else vids).append({"path": str(p), **info})
    (job / "analysis" / "footage").mkdir(parents=True, exist_ok=True)
    (job / "analysis" / "footage" / "footage_index.json").write_text(json.dumps({"videos": vids, "images": imgs, "audio": []}))


@unittest.skipUnless(FFMPEG, "ffmpeg not on PATH")
class PreflightTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        t = Path(cls.tmp.name)
        cls.job = t / "job"
        (cls.job / "input").mkdir(parents=True)
        i = cls.job / "input"
        clip(i / "hlg.mp4", vf="setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc", pix="yuv420p10le")
        clip(i / "pq.mp4", vf="setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc", pix="yuv420p10le", audio=False)
        clip(i / "sdr.mp4", size="1080x1920", d=1.0)
        # variable frame rate: 30 fps and 20 fps pieces joined without re-timing
        for n, r in (("p30.mp4", 30), ("p20.mp4", 20)):
            ff("-f", "lavfi", "-i", f"testsrc2=s=320x568:r={r}:d=1", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
               "-video_track_timescale", "15360", t / n)
        (t / "list.txt").write_text(f"file '{t / 'p30.mp4'}'\nfile '{t / 'p20.mp4'}'\nfile '{t / 'p30.mp4'}'\nfile '{t / 'p20.mp4'}'\n")
        ff("-f", "concat", "-safe", "0", "-i", t / "list.txt", "-c", "copy", i / "vfr.mp4")
        ff("-display_rotation:v:0", "90", "-i", i / "sdr.mp4", "-c", "copy", i / "rot.mp4")
        ff("-f", "lavfi", "-i", "testsrc2=s=600x800:d=1", "-frames:v", "1", i / "photo.jpg")
        index(cls.job)
        (cls.job / "job.json").write_text(json.dumps({"brief": "a 30-second promo", "options": {"aspect": "9:16"}}))
        cls.res = pf.preflight(cls.job)
        cls.by = {Path(c["path"]).name: c for c in cls.res["clips"]}
        cls.codes = {w["code"]: w for w in cls.res["warnings"]}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_hdr_and_log_are_flagged(self):
        self.assertEqual(self.by["hlg.mp4"]["transfer_class"], "hlg")
        self.assertEqual(self.by["pq.mp4"]["transfer_class"], "pq")
        self.assertEqual(self.by["sdr.mp4"]["transfer_class"], "sdr")
        self.assertEqual(self.codes["hdr_hlg"]["severity"], "info")  # converted automatically (T19); log stays "warn"
        self.assertEqual(self.codes["log"]["severity"], "warn") if "log" in self.codes else None
        self.assertIn("hlg.mp4", self.codes["hdr_hlg"]["clips"])
        self.assertIn("pq.mp4", self.codes["hdr_pq"]["clips"])
        self.assertEqual(sorted(self.res["flags"]["hdr_clips"]), ["hlg.mp4", "pq.mp4"])
        v = {"pix_fmt": "yuv420p10le", "color_primaries": "bt2020", "color_transfer": "unknown"}
        self.assertEqual(pf.transfer_class(v), "log")
        self.assertEqual(pf.transfer_class({"color_transfer": "bt709"}, '{"encoder": "S-Log3"}'), "log")

    def test_vfr_rotation_audio(self):
        self.assertTrue(self.by["vfr.mp4"]["vfr"])
        self.assertFalse(self.by["sdr.mp4"]["vfr"])
        self.assertIn("vfr.mp4", self.codes["vfr"]["clips"])
        self.assertIn(abs(self.by["rot.mp4"]["rotation"]), (90, 270))
        self.assertIn("rot.mp4", self.codes["rotation"]["clips"])
        self.assertIn("pq.mp4", self.codes["no_audio"]["clips"])

    def test_resolution_length_music_and_flags(self):
        self.assertEqual(self.by["hlg.mp4"]["upscale"], 3.38)  # 320x568 -> 1080x1920
        self.assertEqual(self.by["sdr.mp4"]["upscale"], 1.0)
        self.assertEqual(self.codes["low_res"]["severity"], "warn")
        self.assertIn("320/607 px wide after cropping to the frame; a 1080 px export will look soft", self.codes["low_res"]["text"])
        self.assertIn("rot.mp4", self.codes["low_res"]["clips"])  # 1920x1080 once upright: cropped to vertical
        self.assertEqual(self.codes["footage_short"]["severity"], "warn")
        self.assertRegex(self.codes["footage_short"]["text"], r"^Your clips total \d+ s but the edit is 30 s: shots will repeat")
        self.assertIn("no_music", self.codes)
        f = self.res["flags"]
        self.assertTrue(f["no_grain_sharpen"])
        self.assertTrue(f["prefer_shorter"])
        self.assertEqual(f["max_upscale"], 3.38)
        self.assertEqual(self.res["job"]["photos"], 1)
        self.assertTrue(all(c["sharpness"] > 0 and 0 <= c["luma_mean"] <= 255 for c in self.res["clips"]))

    def test_cli_writes_preflight_json(self):
        p = subprocess.run([sys.executable, str(ROOT / "tools" / "preflight.py"), "--job", str(self.job), "--target-seconds", "5"],
                           capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        out = json.loads(p.stdout)
        self.assertTrue(out["ok"])
        saved = json.loads((self.job / "analysis" / "preflight.json").read_text())
        self.assertEqual(saved["target_seconds"], 5)
        self.assertNotIn("footage_short", {w["code"] for w in saved["warnings"]})  # 11 s of clips for 5 s

    def test_music_option_silences_the_no_music_note(self):
        j = json.loads((self.job / "job.json").read_text())
        (self.job / "job.json").write_text(json.dumps({**j, "options": {**j["options"], "music": "input/song.mp3"}}))
        try:
            self.assertNotIn("no_music", {w["code"] for w in pf.preflight(self.job)["warnings"]})
        finally:
            (self.job / "job.json").write_text(json.dumps(j))


@unittest.skipUnless(FFMPEG, "ffmpeg not on PATH")
class IndexFootageColourTest(unittest.TestCase):
    def test_index_records_colour_and_rotation(self):
        with tempfile.TemporaryDirectory() as td:
            i = Path(td) / "input"
            i.mkdir()
            clip(i / "hlg.mp4", d=1.0, vf="setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc", pix="yuv420p10le")
            p = subprocess.run([sys.executable, str(ROOT / "tools" / "index_footage.py"), "--input", str(i), "--out", str(Path(td) / "fi")],
                               capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
            v = json.loads((Path(td) / "fi" / "footage_index.json").read_text())["videos"][0]
            self.assertEqual(v["color"]["transfer_class"], "hlg")
            self.assertEqual(v["color"]["bit_depth"], 10)
            self.assertEqual(v["rotation"], 0)


if __name__ == "__main__":
    unittest.main()
