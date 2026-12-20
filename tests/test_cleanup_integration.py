"""render-media follow-ups: starter_plan --use-cleanup, preflight's voice_chain suggestion."""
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

HAVE_FFMPEG = shutil.which("ffmpeg") is not None


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class StarterCleanupTest(unittest.TestCase):
    def test_use_cleanup_takes_the_kept_ranges(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "input").mkdir()
            (job / "analysis").mkdir()
            run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=160x284:r=30:d=8", "-f", "lavfi",
                    "-i", "sine=d=8", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest",
                    str(job / "input" / "talk.mp4")], check=True)
            keep = [{"src": "input/talk.mp4", "in": 0.4, "out": 2.1}, {"src": "input/talk.mp4", "in": 4.0, "out": 7.5}]
            (job / "analysis" / "cleanup.json").write_text(json.dumps({"clips": [
                {"src": "input/talk.mp4", "if_all_accepted": {"clips": keep, "cut_s": 2.8}}]}))
            run = lambda *extra: json.loads(subprocess.run(  # noqa: E731
                [sys.executable, str(TOOLS / "starter_plan.py"), "--job", str(job), "--no-render", *extra],
                capture_output=True, text=True, check=True).stdout)
            r = run()
            self.assertEqual(r["clips"], 1)  # default: one window, clean-up ignored
            r = run("--use-cleanup")
            plan = json.loads((job / "plan" / "edit_plan.json").read_text())
            self.assertEqual([(c["in"], c["out"]) for c in plan["clips"]], [(0.4, 2.1), (4.0, 7.5)])
            self.assertTrue(any("clean-up applied" in n for n in r["notes"]))


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class PreflightVoiceTest(unittest.TestCase):
    def test_voice_chain_suggested_when_speech(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "input").mkdir()
            (job / "analysis" / "footage").mkdir(parents=True)
            vid = job / "input" / "talk.mp4"
            run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x284:r=30:d=2", "-f", "lavfi",
                    "-i", "sine=d=2", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", str(vid)],
                   check=True)
            entry = {"id": "clip00", "path": str(vid), "width": 160, "height": 284, "duration": 2.0, "fps": 30,
                     "has_audio": True, "transcript_words": 25}
            idx = job / "analysis" / "footage" / "footage_index.json"
            flags = lambda: json.loads(subprocess.run(  # noqa: E731
                [sys.executable, str(TOOLS / "preflight.py"), "--job", str(job)], capture_output=True, text=True,
                check=True).stdout)["flags"]
            idx.write_text(json.dumps({"videos": [entry], "images": [], "audio": []}))
            f = flags()
            self.assertEqual(f["voice_chain"], "light")
            self.assertEqual(f["speech_clips"], ["talk.mp4"])
            idx.write_text(json.dumps({"videos": [{**entry, "transcript_words": 0}], "images": [], "audio": []}))
            self.assertIsNone(flags()["voice_chain"])


if __name__ == "__main__":
    unittest.main()
