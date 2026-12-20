"""T22: platform versions (captions re-wrapped, inside each profile's safe zone), cover frame, one-change variants,
and the pre-publish checklist (rights block ads; consent is a reminder, never a block)."""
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

import export_versions as EV  # noqa: E402
import platforms  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
WORDS = [{"w": w, "s": 0.2 + k * 0.3, "e": 0.45 + k * 0.3, "conf": 0.9}
         for k, w in enumerate("here are three quick tips for your next edit today".split())]


def run(*args, env=None) -> dict:
    p = subprocess.run([sys.executable, str(TOOLS / "export_versions.py"), *map(str, args)], capture_output=True, text=True,
                       env={**os.environ, "SF_BRAND": "none", **(env or {})})
    r = json.loads(p.stdout or "{}")
    r["_code"] = p.returncode
    return r


def master_plan() -> dict:
    return {"output": {"width": 270, "height": 480, "fps": 30, "platform": "reels"}, "brand": False,
            "clips": [{"src": "input/a.mp4", "in": 0, "out": 3}],
            "audio": {"keep_clip_audio": True, "fade_out": 0},
            "captions": {"enabled": True, "style": {"max_words": 4}},
            "texts": [{"text": "Three tips", "start": 0.2, "end": 1.4, "size": 40},
                      {"text": "Follow for more", "start": 2.2, "end": 3.0, "size": 30, "role": "cta"}],
            "versions": [{"name": "square", "aspect": "1:1", "platform": "reels"},
                         {"name": "wide", "aspect": "16:9", "platform": "shorts"}]}


def make_job(td: Path, plan: dict) -> Path:
    job = td / "job"
    for d in ("input", "plan", "work"):
        (job / d).mkdir(parents=True)
    run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=3", "-f", "lavfi", "-i",
            "sine=d=3", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest",
            str(job / "input" / "a.mp4")], check=True)
    (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
    return job


class VariantTest(unittest.TestCase):
    def test_variants_change_exactly_one_group(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "plan").mkdir()
            plan = master_plan()
            (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
            for name, group, value in (("hook-b", "hook_text", "Stop scrolling"), ("cta-b", "cta", "Save this"),
                                       ("open-b", "first_clip", {"in": 0.5, "out": 3}), ("cover-b", "cover", 1.5)):
                r = run("--job", job, "--variant", name, "--change", group, "--value", json.dumps(value))
                self.assertEqual(r["_code"], 0, r)
                v = json.loads((job / "plan" / "variants" / f"{name}.json").read_text())
                self.assertEqual(EV.diff_groups(plan, v), [group])
            reg = json.loads((job / "plan" / "variants.json").read_text())
            self.assertEqual([(x["name"], x["changed"]) for x in reg["variants"]],
                             [("hook-b", "hook_text"), ("cta-b", "cta"), ("open-b", "first_clip"), ("cover-b", "cover")])
            self.assertEqual(reg["variants"][0]["from"], "Three tips")
            self.assertEqual(reg["variants"][0]["path"], "texts[0].text")
            self.assertEqual(json.loads((job / "plan" / "edit_plan.json").read_text()), plan)  # the master is untouched
            bad = run("--job", job, "--variant", "x", "--change", "first_clip", "--value", '"not an object"')
            self.assertNotEqual(bad["_code"], 0)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class VersionsTest(unittest.TestCase):
    def test_versions_rewrap_captions_inside_each_zone(self):
        import qc
        import render_edl as R
        with tempfile.TemporaryDirectory() as td:
            job = make_job(Path(td), master_plan())
            (job / "work" / "transcript.json").write_text(json.dumps({"timeline_sig": "x", "edited": True, "words": WORDS}))
            r = run("--job", job, "--versions", "all")
            self.assertEqual(r["_code"], 0, r)
            got = {v["name"]: v for v in r["versions"]}
            self.assertEqual(got["square"]["size"], "1080x1080")
            self.assertEqual(got["wide"]["size"], "1920x1080")
            for name, (W, H), pid in (("square", (1080, 1080), "reels"), ("wide", (1920, 1080), "shorts")):
                v = got[name]
                self.assertTrue(v["ok"], v)
                self.assertFalse(v["captions"]["transcribed"])  # re-wrapped from the master's words
                ass = (job / "work" / "versions" / name / "captions.ass").read_text()
                self.assertIn(f"PlayResX: {W}\nPlayResY: {H}", ass)
                self.assertTrue((job / "output" / "versions" / f"{name}_cover.jpg").exists())
                # caption + text ink of the version, measured, inside that profile's safe zone
                R.WORK = f"work/versions/{name}"
                try:
                    vp = R.load_plan(job, job / "plan" / "versions" / f"{name}.json")
                    prof = platforms.get(pid)
                    vp["_profile"] = prof
                    scan = qc.ink_scan(job, vp, platforms.safe_rect(prof, W, H), W, H, 3.0, "text")
                finally:
                    R.WORK = "work"
                self.assertGreater(scan["frames_with_ink"], 5)
                self.assertTrue(scan["passed"], scan["outside"][:2])

    def test_cover_matches_the_chosen_time(self):
        with tempfile.TemporaryDirectory() as td:
            plan = master_plan()
            plan["captions"] = {"enabled": False}
            job = make_job(Path(td), plan)
            subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(job), "--stage", "all"],
                           capture_output=True, check=True, env={**os.environ, "SF_BRAND": "none"})
            r = run("--job", job, "--cover", "1.7")
            self.assertEqual(r["cover"]["t"], 1.7)
            self.assertEqual(r["cover"]["size"], [270, 480])
            def px(p):
                q = run_ff(["ffmpeg", "-v", "error", "-i", str(p), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                           capture_output=True, check=True)
                return np.frombuffer(q.stdout, np.uint8).astype(float)
            def grab(t, name):
                f = job / name
                run_ff(["ffmpeg", "-y", "-v", "error", "-ss", str(t), "-i", str(job / "output" / "final.mp4"),
                        "-frames:v", "1", "-q:v", "2", str(f)], check=True)
                return px(f)
            c = px(job / "output" / "cover.jpg")
            self.assertLess(np.abs(c - grab(1.7, "ref.jpg")).mean(), 1)       # the frame at 1.7 s
            self.assertGreater(np.abs(c - grab(0.3, "other.jpg")).mean(), 3)  # not some other frame
            self.assertEqual(json.loads((job / "plan" / "edit_plan.json").read_text())["cover"]["t"], 1.7)
            r = run("--job", job, "--cover")
            self.assertEqual(r["cover"]["chosen_by"], "plan.cover.t")


class ChecklistTest(unittest.TestCase):
    def job(self, td: Path, options: dict, audio: dict) -> Path:
        (td / "plan").mkdir()
        (td / "job.json").write_text(json.dumps({"options": options}))
        (td / "plan" / "edit_plan.json").write_text(json.dumps({"clips": [], "audio": audio, "captions": {"enabled": False}}))
        return td

    def test_ad_with_unlicensed_music_is_blocked_consent_is_not(self):
        with tempfile.TemporaryDirectory() as td:
            job = self.job(Path(td), {"ad": True, "platform": "reels"}, {"music": "input/song.mp3"})
            r = run("--job", job, "--checklist")["checklist"]
            self.assertEqual(r["status"], "blocked")
            items = {i["id"]: i for i in r["items"]}
            self.assertEqual(items["rights"]["status"], "blocked")
            self.assertEqual(items["consent"]["status"], "todo")
            self.assertEqual(r["platform"], "reels_ad")
            self.assertIn("paid", items["commercial_label"]["text"].lower() + items["commercial_label"]["text"])
            md = (job / "output" / "publish_checklist.md").read_text()
            self.assertIn("[BLOCKED]", md)

    def test_normal_job_is_ready_with_reminders(self):
        with tempfile.TemporaryDirectory() as td:
            job = self.job(Path(td), {"platform": "tiktok"}, {"voiceover": {"src": "work/vo_draft.wav", "draft": True}})
            r = run("--job", job, "--checklist")["checklist"]
            self.assertEqual(r["status"], "ready")
            items = {i["id"]: i for i in r["items"]}
            self.assertEqual(items["consent"]["status"], "todo")
            self.assertEqual(items["ai_disclosure"]["status"], "warn")  # a generated draft voice
            self.assertIn(platforms.get("tiktok")["disclosure_notes"][:30], items["ai_disclosure"]["text"])
            self.assertEqual(items["rights"]["status"], "warn")


if __name__ == "__main__":
    unittest.main()
