"""T14: CC0 SFX library (library/sfx), music sidecars and the job rights record (tools/sfx_library.py)."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from common import run_ff  # noqa: E402  (the FFmpeg guard: timeouts and output caps)
import sfx_library as lib  # noqa: E402

TOOL = ROOT / "tools" / "sfx_library.py"
INDEX = json.loads((ROOT / "library" / "sfx" / "index.json").read_text())


def run_tool(*args, check=True):
    p = subprocess.run([sys.executable, str(TOOL), *args], capture_output=True, text=True)
    res = json.loads(p.stdout) if p.stdout.strip().startswith("{") else {"raw": p.stdout + p.stderr}
    if check and p.returncode != 0:
        raise AssertionError(f"sfx_library {args} failed: {p.stdout}{p.stderr}")
    return p.returncode, res


def make_job(td: Path, ad: bool = False, plan: dict | None = None) -> Path:
    job = td / "zz-test-job"
    (job / "plan").mkdir(parents=True)
    (job / "job.json").write_text(json.dumps({"id": job.name, "options": {"ad": ad}}))
    (job / "plan" / "edit_plan.json").write_text(json.dumps(plan or {"clips": [], "audio": {}}))
    return job


class LibraryIndexTest(unittest.TestCase):
    def test_categories_and_variants(self):
        cats = {}
        for s in INDEX["sounds"]:
            cats.setdefault(s["category"], []).append(s)
        self.assertLessEqual(set(cats), set(lib.CATEGORIES))
        self.assertGreaterEqual(len(cats), 6)
        for c in lib.MAIN_CATEGORIES:
            self.assertGreaterEqual(len(cats.get(c, [])), 3, c)
        for c, name in INDEX["defaults"].items():
            self.assertIn(name, {s["name"] for s in cats[c]})

    def test_every_sound_is_cc0_from_an_allowed_source(self):
        for s in INDEX["sounds"]:
            self.assertEqual(s["licence"], "CC0", s["name"])
            self.assertIn("publicdomain/zero", s["licence_url"])
            self.assertTrue(s["source"].startswith(("https://freesound.org/", "https://kenney.nl/")), s["source"])
            blob = json.dumps(s).lower()
            for bad in lib.FORBIDDEN_SOURCES:
                self.assertNotIn(bad, blob, s["name"])
            self.assertTrue(s.get("author"), s["name"])
            self.assertTrue(s["origin"].startswith((".claude/skills/sound-effects/sfx/", "vendor/ghost-editor/library/sfx/cc0-")))

    def test_files_match_index(self):
        names, total = set(), 0
        for s in INDEX["sounds"]:
            self.assertNotIn(s["name"], names)
            names.add(s["name"])
            p = ROOT / "library" / "sfx" / s["file"]
            self.assertTrue(p.exists(), p)
            with wave.open(str(p)) as w:
                self.assertEqual(w.getframerate(), 48000, s["name"])
                self.assertEqual(w.getsampwidth(), 2, s["name"])
                self.assertEqual(w.getnchannels(), s["channels"], s["name"])
                self.assertAlmostEqual(w.getnframes() / 48000, s["duration"], places=2)
            for k in ("peak_dbfs", "lufs_m_max"):
                self.assertIsInstance(s["loudness"][k], float, f"{s['name']} {k}")
            total += p.stat().st_size
        on_disk = {p.relative_to(ROOT / "library" / "sfx").as_posix() for p in (ROOT / "library" / "sfx").rglob("*.wav")}
        self.assertEqual(on_disk, {s["file"] for s in INDEX["sounds"]})
        self.assertLess(total, 25_000_000)

    def test_licences_file_lists_every_sound(self):
        text = (ROOT / "library" / "sfx" / "LICENSES.md").read_text()
        for s in INDEX["sounds"]:
            self.assertIn(s["file"], text)
            self.assertIn(s["source"], text)

    def test_every_source_page_was_checked_cc0(self):
        check = json.loads((ROOT / "library" / "sfx" / "licence_check.json").read_text())
        for s in INDEX["sounds"]:
            self.assertIn(check["pages"].get(s["source"]), ("Creative Commons 0", "CC0"), s["source"])

    def test_selection_matches_index(self):
        self.assertEqual([x[3] for x in lib.SELECTION], [s["name"] for s in INDEX["sounds"]])


class CliTest(unittest.TestCase):
    def test_list_and_category_filter(self):
        _, res = run_tool("--list")
        self.assertEqual(len(res["sounds"]), len(INDEX["sounds"]))
        self.assertTrue(all(s["licence"] == "CC0" for s in res["sounds"]))
        _, res = run_tool("--list", "--category", "whoosh")
        self.assertTrue(res["sounds"])
        self.assertEqual({s["category"] for s in res["sounds"]}, {"whoosh"})
        self.assertEqual(list(res["categories"]), ["whoosh"])
        code, res = run_tool("--list", "--category", "nope", check=False)
        self.assertNotEqual(code, 0)

    def test_copy_writes_files_and_rights_and_rotates(self):
        with tempfile.TemporaryDirectory() as td:
            job = make_job(Path(td))
            _, res = run_tool("--copy", "whoosh:2,hit-metal-clang", "--job", str(job), "--bed-lufs", "-20")
            names = [c["name"] for c in res["copied"]]
            self.assertEqual(names[0], INDEX["defaults"]["whoosh"])
            self.assertEqual(len(names), 3)
            for c in res["copied"]:
                self.assertTrue((job / c["src"]).exists())
                self.assertTrue(c["src"].startswith("work/sfx/"))
                self.assertLessEqual(c["suggested_gain_db"], 6)
                self.assertGreaterEqual(c["suggested_gain_db"], -30)
            rights = json.loads((job / "rights.json").read_text())
            self.assertEqual([i["name"] for i in rights["items"]], names)
            self.assertTrue(all(i["licence"] == "CC0" and i["ads"] for i in rights["items"]))
            # rotation: the next whoosh is one the job has not used; re-copying does not duplicate entries
            _, res2 = run_tool("--copy", "whoosh,hit-metal-clang", "--job", str(job), "--bed-lufs", "-20")
            self.assertNotIn(res2["copied"][0]["name"], names)
            rights = json.loads((job / "rights.json").read_text())
            self.assertEqual(len(rights["items"]), 4)

    def test_suggested_gain_sits_under_the_bed_and_never_clips(self):
        s = {"loudness": {"lufs_m_max": -20.0, "peak_dbfs": -1.0}}
        self.assertEqual(lib.suggested_gain(s, -16, 9), -5.0)       # -16 - 9 - (-20)
        loud_peak = {"loudness": {"lufs_m_max": -30.0, "peak_dbfs": -0.5}}
        self.assertEqual(lib.suggested_gain(loud_peak, -10, 6), -0.5)  # capped by its own peak
        self.assertEqual(lib.suggested_gain({"loudness": {"lufs_m_max": 0, "peak_dbfs": -1}}, -40, 12), -30.0)

    def test_unknown_sound_fails_with_hint(self):
        with tempfile.TemporaryDirectory() as td:
            job = make_job(Path(td))
            code, res = run_tool("--copy", "whoosh-nope", "--job", str(job), check=False)
            self.assertNotEqual(code, 0)
            self.assertIn("unknown sound", res["error"])


class MusicRightsTest(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.tmp = Path(self.td.name)

    def tearDown(self):
        self.td.cleanup()

    def track(self, where: Path, name="song.wav", seconds=1.0) -> Path:
        where.mkdir(parents=True, exist_ok=True)
        p = where / name
        with wave.open(str(p), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(48000)
            w.writeframes(b"\x00\x00" * int(48000 * seconds))
        return p

    def sidecar(self, track: Path, ads: bool, **extra) -> Path:
        sc = {"title": "Song", "source": "composed by me", "licence": "Own work", "allowed_uses": {"ads": ads},
              "proof": "self-made", **extra}
        p = track.with_name(track.stem + ".licence.json")
        p.write_text(json.dumps(sc))
        return p

    def test_example_sidecar_is_valid(self):
        sc = json.loads((ROOT / "library" / "music" / "_example.licence.json").read_text())
        self.assertEqual(lib.check_sidecar(sc), [])

    def test_sidecar_validation(self):
        self.assertTrue(any("allowed_uses.ads" in e for e in lib.check_sidecar(
            {"source": "x", "licence": "y", "allowed_uses": {}, "proof": "p"})))
        self.assertIn("missing 'proof'", lib.check_sidecar({"source": "x", "licence": "y", "allowed_uses": {"ads": True}}))

    def test_ad_job_blocked_without_licence_then_unblocked_by_sidecar(self):
        job = make_job(self.tmp, ad=True, plan={"clips": [], "audio": {"music": "input/song.wav"}})
        t = self.track(job / "input")
        code, res = run_tool("--check-rights", "--job", str(job), "--strict", check=False)
        self.assertNotEqual(code, 0)
        self.assertIn("ad", res["error"])
        self.assertIn("no licence record", res["error"])
        _, res = run_tool("--check-rights", "--job", str(job))
        self.assertTrue(res["blocked"])
        self.sidecar(t, ads=True)
        _, res = run_tool("--music", "input/song.wav", "--job", str(job))
        self.assertEqual(res["music"], "input/song.wav")
        self.assertTrue(res["ads"])
        code, res = run_tool("--check-rights", "--job", str(job), "--strict")
        self.assertEqual(code, 0)
        self.assertFalse(res["blocked"])
        self.assertTrue(res["music"]["recorded"])

    def test_ad_job_blocked_when_licence_excludes_ads(self):
        job = make_job(self.tmp, ad=True, plan={"clips": [], "audio": {"music": "input/song.wav"}})
        self.sidecar(self.track(job / "input"), ads=False)
        _, res = run_tool("--music", "input/song.wav", "--job", str(job))
        _, res = run_tool("--check-rights", "--job", str(job))
        self.assertTrue(res["blocked"])
        self.assertIn("does not allow ads", res["message"])

    def test_normal_job_only_warns(self):
        job = make_job(self.tmp, ad=False, plan={"clips": [], "audio": {"music": "input/song.wav"},
                                                 "sfx": [{"src": "work/sfx/mine.wav", "start": 1}]})
        self.track(job / "input")
        _, res = run_tool("--check-rights", "--job", str(job), "--strict")
        self.assertFalse(res["blocked"])
        self.assertTrue(any("no licence record" in w for w in res["warnings"]))
        self.assertTrue(any("not from the library" in w for w in res["warnings"]))

    def test_music_from_outside_the_job_is_copied_with_its_sidecar(self):
        job = make_job(self.tmp)
        t = self.track(self.tmp / "mymusic", "beat.wav")
        code, res = run_tool("--music", str(t), "--job", str(job), check=False)
        self.assertNotEqual(code, 0)
        self.assertIn("no licence sidecar", res["error"])
        self.sidecar(t, ads=False, expires="2001-01-01")
        _, res = run_tool("--music", str(t), "--job", str(job))
        self.assertEqual(res["music"], "work/music/beat.wav")
        self.assertTrue((job / "work" / "music" / "beat.licence.json").exists())
        plan = {"clips": [], "audio": {"music": res["music"]}}
        (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
        _, res = run_tool("--check-rights", "--job", str(job))
        self.assertFalse(res["blocked"])
        self.assertTrue(any("expired" in w for w in res["warnings"]))


@unittest.skipIf(shutil.which("ffmpeg") is None, "ffmpeg not on PATH")
class RenderWithLibraryTest(unittest.TestCase):
    """Library sounds go through render_edl's SFX mix unchanged."""

    def test_finish_mixes_library_sfx(self):
        with tempfile.TemporaryDirectory() as td:
            job = make_job(Path(td))
            (job / "input").mkdir()
            run_ff(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=180x320:r=30:d=1.5",
                    "-f", "lavfi", "-i", "sine=frequency=220:duration=1.5", "-shortest",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(job / "input" / "a.mp4")], check=True)
            _, res = run_tool("--copy", "whoosh-classic,hit-metal-clang", "--job", str(job))
            plan = {"output": {"width": 180, "height": 320, "fps": 30, "path": "output/t.mp4", "crf": 28},
                    "clips": [{"src": "input/a.mp4", "in": 0, "out": 1.5}],
                    "audio": {"keep_clip_audio": True, "fade_out": 0.2},
                    "sfx": [{"src": c["src"], "start": 0.3 + 0.6 * i, "gain_db": c["suggested_gain_db"]}
                            for i, c in enumerate(res["copied"])]}
            (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
            p = subprocess.run([sys.executable, str(ROOT / "tools" / "render_edl.py"), "--job", str(job), "--stage", "all"],
                               capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
            self.assertTrue((job / "output" / "t.mp4").exists())
            _, rights = run_tool("--check-rights", "--job", str(job))
            self.assertEqual(rights["warnings"], [])


if __name__ == "__main__":
    unittest.main()
