"""T26: draft voice-over (tools/draft_vo.py). Unit tests run in the main venv; the speech test runs only when the
separate TTS venv (.venv-tts, or SF_TTS_PY) and the Kokoro model files (models/kokoro, or SF_KOKORO_DIR) exist."""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import draft_vo  # noqa: E402

TOOL = ROOT / "tools" / "draft_vo.py"
TTS_PY = Path(os.environ.get("SF_TTS_PY") or ROOT / ".venv-tts" / "bin" / "python")
MODELS = Path(os.environ.get("SF_KOKORO_DIR") or ROOT / "models" / "kokoro")
SCRIPT_60 = ("Five in the morning. The city is asleep, but the iron is cold and waiting.\n"
             "Chalk on the hands. Plates on the bar. One more rep when everything says stop.\n"
             "This is not about looking strong for a photo. It is about showing up, every day.\n"
             "Train with us this month and feel the difference. Book your first session today.")


def job_with_brief(td: Path, brief: dict) -> Path:
    job = td / "zz-test-vo"
    (job / "plan").mkdir(parents=True)
    (job / "plan" / "creative_brief.json").write_text(json.dumps(brief))
    return job


class ScriptTest(unittest.TestCase):
    def test_sixty_word_script(self):
        self.assertEqual(draft_vo.count_words(draft_vo.as_lines(SCRIPT_60)), 60)

    def test_as_lines_shapes(self):
        self.assertEqual(draft_vo.as_lines("a\n\n b \n"), ["a", "b"])
        self.assertEqual(draft_vo.as_lines(["one", {"text": "two"}, {"line": "three"}, None]), ["one", "two", "three"])
        self.assertEqual(draft_vo.as_lines({"script": "x\ny"}), ["x", "y"])
        self.assertEqual(draft_vo.as_lines(42), [])

    def test_brief_reading(self):
        with tempfile.TemporaryDirectory() as td:
            job = job_with_brief(Path(td), {"vo_script": ["Line one.", {"text": "Line two."}]})
            self.assertEqual(draft_vo.script_from_brief(job), (["Line one.", "Line two."], "plan/creative_brief.json:vo_script"))
        with tempfile.TemporaryDirectory() as td:
            job = job_with_brief(Path(td), {"script": "Only a script field."})
            self.assertEqual(draft_vo.script_from_brief(job)[0], ["Only a script field."])
        with tempfile.TemporaryDirectory() as td:
            job = job_with_brief(Path(td), {"goal": "no script here"})
            with self.assertRaises(SystemExit), contextlib.redirect_stdout(io.StringIO()) as out:
                draft_vo.script_from_brief(job)
            self.assertIn("vo_script", out.getvalue())


class AudioTest(unittest.TestCase):
    def test_resample_24k_to_48k_keeps_pitch_and_length(self):
        sr = 24000
        t = np.arange(sr) / sr
        y = draft_vo.resample(np.sin(2 * np.pi * 440 * t), sr, 48000)
        self.assertEqual(len(y), 48000)
        spec = np.abs(np.fft.rfft(y))
        self.assertAlmostEqual(np.argmax(spec) * 48000 / len(y), 440, delta=1.5)

    def test_write_wav_format_and_peak(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "a.wav"
            draft_vo.write_wav(p, np.sin(np.linspace(0, 100, 4800)) * 0.2)
            with wave.open(str(p)) as w:
                self.assertEqual((w.getframerate(), w.getnchannels(), w.getsampwidth(), w.getnframes()), (48000, 1, 2, 4800))
                pcm = np.frombuffer(w.readframes(4800), dtype="<i2")
            self.assertAlmostEqual(20 * np.log10(np.abs(pcm).max() / 32767), -3.0, delta=0.1)

    def test_missing_models_give_setup_instructions_not_a_download(self):
        with tempfile.TemporaryDirectory() as td:
            env = dict(os.environ, SF_KOKORO_DIR=str(Path(td) / "none"))
            p = subprocess.run([sys.executable, str(TOOL), "--text", "Hi.", "--out", str(Path(td) / "x.wav")],
                               capture_output=True, text=True, env=env)
            self.assertNotEqual(p.returncode, 0)
            err = json.loads(p.stdout)["error"]
            self.assertIn("--setup", err)
            self.assertFalse((Path(td) / "none").exists())


@unittest.skipUnless(TTS_PY.exists() and draft_vo.models_present(MODELS),
                     "TTS venv (.venv-tts) or Kokoro model files not present: speech test skipped")
class SpeechTest(unittest.TestCase):
    def run_tts(self, *args):
        env = dict(os.environ, SF_KOKORO_DIR=str(MODELS))
        p = subprocess.run([str(TTS_PY), str(TOOL), *args], capture_output=True, text=True, env=env)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        return json.loads(p.stdout)

    def test_sixty_words_from_a_brief_give_20_to_30_seconds(self):
        with tempfile.TemporaryDirectory() as td:
            job = job_with_brief(Path(td), {"vo_script": SCRIPT_60.splitlines()})
            res = self.run_tts("--brief", str(job))
            self.assertTrue(res["draft"])
            self.assertEqual(res["words"], 60)
            self.assertGreaterEqual(res["duration"], 20.0)
            self.assertLessEqual(res["duration"], 30.0)
            self.assertEqual(res["plan_patch"]["audio"]["voiceover"], {**res["plan_patch"]["audio"]["voiceover"],
                                                                       "src": "work/vo_draft.wav", "draft": True})
            self.assertEqual(len(res["lines"]), 4)
            wav = job / "work" / "vo_draft.wav"
            with wave.open(str(wav)) as w:
                self.assertEqual((w.getframerate(), w.getnchannels(), w.getsampwidth()), (48000, 1, 2))
                self.assertAlmostEqual(w.getnframes() / 48000, res["duration"], places=2)
            side = json.loads((job / "work" / "vo_draft.json").read_text())
            self.assertTrue(side["draft"])
            self.assertEqual(len(side["lines"]), 4)
            self.assertIn("Apache-2.0", side["licences"]["model"])

    def test_text_speed_and_unknown_voice(self):
        with tempfile.TemporaryDirectory() as td:
            slow = self.run_tts("--text", "Book your first session today.", "--out", str(Path(td) / "s.wav"), "--speed", "0.8")
            fast = self.run_tts("--text", "Book your first session today.", "--out", str(Path(td) / "f.wav"), "--speed", "1.3")
            self.assertGreater(slow["duration"], fast["duration"])
            env = dict(os.environ, SF_KOKORO_DIR=str(MODELS))
            p = subprocess.run([str(TTS_PY), str(TOOL), "--text", "Hi.", "--out", str(Path(td) / "v.wav"), "--voice", "zz_nobody"],
                               capture_output=True, text=True, env=env)
            self.assertNotEqual(p.returncode, 0)
            self.assertIn("unknown voice", json.loads(p.stdout)["error"])


if __name__ == "__main__":
    unittest.main()
