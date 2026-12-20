"""T26 follow-ups: the voice-over (draft or recorded) is mixed into the bed, music ducks under its lines, and an ad
with a DRAFT voice is blocked by the rights check unless the user allowed it."""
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
import sfx_library  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
LINES = [{"text": "First line.", "start": 0.0, "end": 1.2}, {"text": "Second line.", "start": 2.0, "end": 3.1}]


def ff(*a):
    run_ff(["ffmpeg", "-y", "-v", "error", *map(str, a)], check=True)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class VoiceoverMixTest(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        job = self.job = Path(self.td.name)
        for d in ("input", "plan", "work"):
            (job / d).mkdir()
        ff("-f", "lavfi", "-i", "color=c=gray:s=160x284:r=30:d=5", "-f", "lavfi", "-i", "anoisesrc=c=pink:a=0.01:d=5:seed=2",
           "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le", "-shortest", job / "input" / "a.mov")
        ff("-f", "lavfi", "-i", "aevalsrc='0.15*sin(2*PI*220*t)':s=48000:d=8", "-ac", "2", job / "input" / "music.wav")
        on = "+".join(f"between(t,{ln['start']},{ln['end']})" for ln in LINES)
        ff("-f", "lavfi", "-i", f"aevalsrc='({on})*0.3*sin(2*PI*700*t)':s=48000:d=3.2", "-ac", "1", job / "work" / "vo_draft.wav")
        (job / "work" / "vo_draft.json").write_text(json.dumps({"draft": True, "lines": LINES}))

    def tearDown(self):
        self.td.cleanup()

    def finish(self, audio: dict) -> dict:
        plan = {"output": {"width": 160, "height": 284, "fps": 30}, "brand": False, "captions": {"enabled": False},
                "clips": [{"src": "input/a.mov", "in": 0, "out": 5}], "audio": audio}
        (self.job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
        for st in ("assemble", "finish"):
            p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(self.job), "--stage", st],
                               capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        return json.loads(p.stdout)["finish"]

    def band(self, freq: float, t0: float, t1: float) -> float:
        p = run_ff(["ffmpeg", "-v", "error", "-i", str(self.job / "output" / "final.mp4"), "-vn", "-ac", "1",
                    "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True)
        a = np.frombuffer(p.stdout, np.float32).astype(np.float64)[int(t0 * 16000):int(t1 * 16000)]
        t = np.arange(len(a)) / 16000
        return float(np.hypot(a @ np.cos(2 * np.pi * freq * t), a @ np.sin(2 * np.pi * freq * t)) / len(a))

    def test_voiceover_is_mixed_and_ducks_the_music(self):
        vo = {"src": "work/vo_draft.wav", "draft": True, "start": 1.0, "gain_db": 0, "voice": "af_heart", "engine": "kokoro"}
        fin = self.finish({"music": "input/music.wav", "music_gain_db": -6, "keep_clip_audio": False, "fade_out": 0,
                           "voiceover": vo})
        a = fin["audio"]
        self.assertEqual(a["voiceover"], {"src": "work/vo_draft.wav", "draft": True, "lines": 2, "ducks_music": True})
        self.assertEqual(a["ducking"], "timeline")
        self.assertEqual(a["speech_source"], "voiceover")
        self.assertGreater(self.band(700, 1.2, 2.0), 5 * self.band(700, 4.3, 4.9))  # the VO is in the mix, at +1 s
        # the music bed goes down 10 dB under each line (VO start 1.0 + line times), back up between
        m = np.fromfile(self.job / "work" / "audio" / "music_ducked.f32", np.float32).reshape(-1, 2)[:, 0]
        def rms(t0, t1):
            x = m[int(t0 * 48000):int(t1 * 48000)].astype(np.float64)
            return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-12)
        self.assertAlmostEqual(rms(1.3, 2.0) - rms(0.1, 0.8), -10.0, delta=0.6)
        self.assertAlmostEqual(rms(3.2, 3.5) - rms(0.1, 0.8), -10.0, delta=0.6)  # inside line 2 (3.0-4.1 s)
        self.assertGreater(rms(0.1, 0.8), rms(1.3, 2.0) + 9)

    def test_no_voiceover_keeps_the_old_mix(self):
        fin = self.finish({"music": "input/music.wav", "music_gain_db": -6, "keep_clip_audio": True, "fade_out": 0})
        self.assertNotIn("voiceover", fin["audio"])

    def test_missing_voiceover_file_fails_clearly(self):
        plan = {"output": {"width": 160, "height": 284, "fps": 30}, "brand": False, "captions": {"enabled": False},
                "clips": [{"src": "input/a.mov", "in": 0, "out": 5}], "audio": {"voiceover": {"src": "work/nope.wav"}}}
        (self.job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
        subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(self.job), "--stage", "assemble"],
                       capture_output=True, check=True)
        p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(self.job), "--stage", "finish"],
                           capture_output=True, text=True)
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("voiceover: source not found", p.stdout)


class DraftVoiceRightsTest(unittest.TestCase):
    def rights(self, ad: bool, allow: bool | None = None, draft: bool = True) -> dict:
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "plan").mkdir()
            opts = {"ad": ad} | ({"allow_draft_voice": allow} if allow is not None else {})
            (job / "job.json").write_text(json.dumps({"options": opts}))
            (job / "plan" / "edit_plan.json").write_text(json.dumps(
                {"clips": [], "audio": {"voiceover": {"src": "work/vo_draft.wav", "draft": draft}}}))
            return sfx_library.check_rights(job)

    def test_ad_with_draft_voice_is_blocked(self):
        r = self.rights(ad=True)
        self.assertTrue(r["blocked"])
        self.assertIn("DRAFT voice", r["message"])
        self.assertEqual(r["voiceover"], {"src": "work/vo_draft.wav", "draft": True})

    def test_allowed_or_normal_job_only_warns(self):
        r = self.rights(ad=True, allow=True)
        self.assertFalse(r["blocked"])
        self.assertTrue(any("DRAFT voice" in w for w in r["warnings"]))
        r = self.rights(ad=False)
        self.assertFalse(r["blocked"])
        self.assertTrue(any("DRAFT voice" in w for w in r["warnings"]))

    def test_recorded_voice_is_fine(self):
        r = self.rights(ad=True, draft=False)
        self.assertFalse(r["blocked"])
        self.assertFalse(any("DRAFT" in w for w in r["warnings"]))


if __name__ == "__main__":
    unittest.main()
