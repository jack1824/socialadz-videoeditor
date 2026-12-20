"""T15: voice chain (FFmpeg filters only) and ducking keyed by speech regions."""
import json
import os
import re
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
WORDS = [(1.0, 1.3), (1.4, 1.8), (1.9, 2.3), (2.35, 2.9), (4.6, 5.0), (5.1, 5.6), (5.7, 6.2)]  # two "sentences"


def ffmpeg(*a):
    run_ff(["ffmpeg", "-y", "-v", "error", *map(str, a)], check=True)


def loudness(path: Path) -> tuple[float, float]:
    e = run_ff(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-vn", "-af",
                "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], capture_output=True, text=True).stderr
    return float(re.findall(r"I:\s+(-?[\d.]+) LUFS", e)[-1]), float(re.findall(r"Peak:\s+(-?[\d.]+)", e)[-1])


class EnvelopeTest(unittest.TestCase):
    def test_merge_holds_short_gaps(self):
        self.assertEqual(R.merge_segments([(1, 2), (2.3, 3), (4, 5)], 0.4), [(1, 3), (4, 5)])

    def test_duck_gain_shape(self):
        t = np.arange(0, 8, 0.001)
        g = 20 * np.log10(R.duck_gain(t, [(2.0, 3.0), (3.3, 4.0)], 10.0))
        at = lambda x: g[int(round(x * 1000))]  # noqa: E731
        self.assertAlmostEqual(at(1.0), 0.0, places=3)
        self.assertAlmostEqual(at(1.925), -5.0, places=1)    # halfway through the 150 ms attack
        self.assertAlmostEqual(at(2.0), -10.0, places=3)     # fully down at the first word
        self.assertAlmostEqual(at(3.15), -10.0, places=3)    # 0.3 s gap is held: no pumping
        self.assertAlmostEqual(at(4.3), -5.0, places=1)      # halfway through the 600 ms release
        self.assertAlmostEqual(at(4.7), 0.0, places=3)

    def test_noise_window(self):
        self.assertEqual(R.noise_window([(1.0, 2.0), (4.0, 5.0)], 6.0), (2.1, 3.9))
        self.assertIsNone(R.noise_window([(0.1, 5.8)], 6.0))
        self.assertEqual(R.noise_window([(0.5, 1.0)], 9.0), (1.1, 3.1))  # capped at 2 s

    def test_voice_graph(self):
        expr, info = R.voice_graph("light", [(1.0, 2.0), (4.0, 5.0)], -20.0, 6.0, -3)
        self.assertTrue(expr.startswith("[0:a]volume=-3dB,highpass=f=80"))
        self.assertIn("atrim=start=2.100:end=3.900", expr)
        self.assertIn("afftdn@dn sample_noise start;1.800 afftdn@dn sample_noise stop", expr)
        self.assertIn("atrim=start=1.800,asetpts", expr)
        self.assertEqual(info["compressor_threshold_dbfs"], -18.0)
        tracked, info = R.voice_graph("strong", None, None, 6.0, 0)
        self.assertIn("afftdn=nr=30:nf=-50:rf=-60:tn=1", tracked)
        self.assertEqual(info["noise_profile_from"], "tracked")
        self.assertEqual(R.voice_graph("off", None, None, 6.0, 2)[0], "[0:a]volume=2dB")


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class VoiceRenderTest(unittest.TestCase):
    """A clip with voice-like bursts over steady noise, a music bed, and a transcript for the speech regions."""

    @classmethod
    def setUpClass(cls):
        cls.td = tempfile.TemporaryDirectory()
        job = cls.job = Path(cls.td.name) / "job"
        for d in ("input", "plan", "work"):
            (job / d).mkdir(parents=True)
        on = "+".join(f"between(t,{a},{b})" for a, b in WORDS)
        # "voice": 180 Hz buzz with harmonics, syllable-rate wobble, only while words are spoken; plus pink noise
        voice = (f"aevalsrc='({on})*0.25*(sin(2*PI*180*t)+0.5*sin(2*PI*360*t)+0.3*sin(2*PI*900*t))"
                 f"*(0.6+0.4*sin(2*PI*5*t))':s=48000:d=7")
        ffmpeg("-f", "lavfi", "-i", "color=c=gray:s=160x284:r=30:d=7", "-f", "lavfi", "-i", voice, "-f", "lavfi", "-i",
               "anoisesrc=c=pink:a=0.02:d=7:seed=5", "-filter_complex", "[1:a][2:a]amix=inputs=2:normalize=0,pan=stereo|c0=c0|c1=c0[a]",
               "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le",
               job / "input" / "talk.mov")
        ffmpeg("-f", "lavfi", "-i", "aevalsrc='0.1*sin(2*PI*220*t)+0.08*sin(2*PI*330*t)':s=48000:d=10", "-ac", "2",
               job / "input" / "music.wav")
        cls.plan = {"output": {"width": 160, "height": 284, "fps": 30},
                    "clips": [{"src": "input/talk.mov", "in": 0, "out": 7}],
                    "audio": {"music": "input/music.wav", "music_gain_db": -6, "voice_chain": "light", "fade_out": 0,
                              "target_lufs": -14}, "captions": {"enabled": False}}
        cls.write_plan(cls.plan)
        cls.run_stage("assemble")
        words = [{"w": f"w{k}", "s": a, "e": b, "conf": 0.9} for k, (a, b) in enumerate(WORDS)]
        (job / "work" / "transcript.json").write_text(json.dumps({"version": 1, "timeline_sig": R.timeline_sig(job),
                                                                  "words": words}))
        cls.fin = cls.run_stage("finish")["finish"]

    @classmethod
    def tearDownClass(cls):
        cls.td.cleanup()

    @classmethod
    def write_plan(cls, plan):
        (cls.job / "plan" / "edit_plan.json").write_text(json.dumps(plan))

    @classmethod
    def run_stage(cls, stage):
        p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(cls.job), "--stage", stage],
                           capture_output=True, text=True)
        assert p.returncode == 0, p.stdout + p.stderr
        return json.loads(p.stdout)

    def test_timeline_ducking_from_transcript(self):
        a = self.fin["audio"]
        self.assertEqual(a["speech_source"], "transcript")
        self.assertEqual(a["ducking"], "timeline")
        self.assertEqual(a["speech_segments"], 2)
        self.assertGreater(a["music_drop_in_speech_db"], 7.5)
        self.assertGreater(a["voice_to_music_db"], 0)
        self.assertEqual(a["voice_chain"], "light")
        self.assertEqual(a["voice_chain_detail"]["noise_profile_from"], [3.0, 4.5])

    def test_loudness_last(self):
        lufs, tp = loudness(Path(self.fin["output"]))
        self.assertAlmostEqual(lufs, -14, delta=1)
        self.assertLessEqual(tp, -1.0)

    def test_noise_floor_drops_in_pauses(self):
        segs = R.merge_segments(WORDS, R.DUCK_HOLD)
        asm = self.job / "work" / "assembled.mp4"
        expr, _ = R.voice_graph("light", segs, R.speech_level(self.job, segs, 0), 7.0, 0)
        p = run_ff(["ffmpeg", "-v", "error", "-i", str(asm), "-filter_complex", expr + "[o]", "-map", "[o]",
                    "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True)
        raw = R.decode_audio(asm, 16000, 1).astype(np.float64)
        out = np.frombuffer(p.stdout, np.float32).astype(np.float64)[: len(raw)]
        t = np.arange(len(raw)) / 16000
        sp = np.zeros(len(raw), bool)
        pause = (t > 0.3) & (t < 6.9)
        for a, b in segs:
            sp |= (t >= a) & (t < b)
            pause &= ~((t >= a - 0.3) & (t < b + 0.3))
        db = lambda x: 10 * np.log10(np.mean(x ** 2) + 1e-12)  # noqa: E731
        drop = (db(out[sp]) - db(out[pause])) - (db(raw[sp]) - db(raw[pause]))
        self.assertGreaterEqual(drop, 6.0, f"noise floor dropped only {drop:.1f} dB")

    def test_sidechain_and_no_speech(self):
        try:
            self.write_plan({**self.plan, "audio": {**self.plan["audio"], "ducking": "sidechain", "voice_chain": "off"}})
            a = self.run_stage("finish")["finish"]["audio"]
            self.assertEqual(a["ducking"], "sidechain")
            self.assertEqual(a["speech_source"], "transcript")  # still used for the voice-to-music ratio
            self.assertIn("voice_to_music_db", a)
            tr = self.job / "work" / "transcript.json"
            saved = tr.read_text()
            tr.write_text(json.dumps({"timeline_sig": R.timeline_sig(self.job), "words": []}))
            self.write_plan(self.plan)
            a = self.run_stage("finish")["finish"]["audio"]
            tr.write_text(saved)
            self.assertEqual(a["ducking"], "none")
            self.assertIn("skipped: no speech", a["voice_chain"])
        finally:
            self.write_plan(self.plan)


if __name__ == "__main__":
    unittest.main()
