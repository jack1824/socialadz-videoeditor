"""T17 (tool): clean-up proposals for silences, fillers and retakes; never applied, never cutting into a word."""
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

import cleanup_speech as C  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None


def say(text: str, start: float, per_word: float = 0.25) -> list[dict]:
    out = []
    for k, w in enumerate(text.split()):
        s = start + k * per_word
        out.append({"w": w, "s": round(s, 3), "e": round(s + per_word * 0.85, 3)})
    return out


# two 2 s pauses, an "um" and one repeated sentence
WORDS = (say("So here is the plan.", 0.5)            # 0.50-1.71
         + say("Um,", 3.7)                            # 2 s pause before it
         + say("we start with the intro.", 4.1)       # 4.10-5.31
         + say("So here is the plan.", 5.6)           # the retake that is kept: 5.60-6.81
         + say("Then we cut to the product.", 8.85))  # 2 s pause before it; ends 10.31
DURATION = 10.5


class ProposalTest(unittest.TestCase):
    def test_lists_all_four(self):
        sil = C.silences(WORDS, None, DURATION, 0.6, 0.12)
        fil = C.fillers(WORDS, "en", DURATION, 0.12)
        ret = C.retakes(WORDS, DURATION, 0.12, C.FILLERS["en"]["high"])
        self.assertEqual([(s["pause"] >= 1.9) for s in sil], [True, True], sil)
        self.assertEqual([f["word"] for f in fil], ["Um,"])
        self.assertEqual(fil[0]["confidence"], "high")
        self.assertEqual(len(ret), 1)
        self.assertEqual(ret[0]["text"], "So here is the plan.")
        self.assertEqual(ret[0]["kept_take"]["start"], 5.6)

    def test_padding_and_no_word_touched(self):
        sil = C.silences(WORDS, None, DURATION, 0.6, 0.12)
        first = sil[0]
        self.assertAlmostEqual(first["start"], WORDS[4]["e"] + 0.12, places=3)  # 120 ms kept after "plan."
        self.assertAlmostEqual(first["end"], WORDS[5]["s"] - 0.12, places=3)    # and before "Um,"
        fil = C.fillers(WORDS, "en", DURATION, 0.12)[0]
        self.assertLessEqual(fil["start"], WORDS[5]["s"])
        self.assertGreaterEqual(fil["start"], WORDS[4]["e"])                     # never into the previous word
        self.assertGreaterEqual(fil["end"], WORDS[5]["e"])
        self.assertAlmostEqual(fil["end"], WORDS[6]["s"] - 0.12, places=3)

    def test_low_confidence_and_hindi(self):
        w = say("I mean it is like really good", 0.0)
        f = C.fillers(w, "en", 3.0, 0.12)
        self.assertEqual([(x["word"], x["confidence"]) for x in f], [("I mean", "low"), ("like", "low")])
        h = C.fillers(say("matlab yeh accha hai", 0.0), "hi", 2.0, 0.12)
        self.assertEqual([x["word"] for x in h], ["matlab"])

    def test_false_start(self):
        w = say("So the thing", 0.0) + say("So the thing I want to say is simple.", 1.5)
        r = C.retakes(w, 5.0, 0.12, C.FILLERS["en"]["high"])
        self.assertEqual(len(r), 1)
        self.assertEqual(r[0]["kind"], "false start")

    def test_accepting_all_shortens_and_cuts_no_word_midway(self):
        cuts = (C.silences(WORDS, None, DURATION, 0.6, 0.12) + C.fillers(WORDS, "en", DURATION, 0.12)
                + C.retakes(WORDS, DURATION, 0.12, C.FILLERS["en"]["high"]))
        acc = C.if_all_accepted("input/talk.mp4", cuts, WORDS, DURATION)
        self.assertLess(acc["new_duration"], DURATION - 4.0)
        self.assertEqual(acc["check"]["words_cut_midway"], [])
        kept_words = [w for w in WORDS if any(a <= w["s"] and w["e"] <= b for a, b in acc["keep"])]
        self.assertEqual(" ".join(w["w"] for w in kept_words),
                         "we start with the intro. So here is the plan. Then we cut to the product.")
        for a, b in acc["keep"]:  # every boundary lies in a pause, never inside a word
            for w in WORDS:
                self.assertFalse(w["s"] < a < w["e"] or w["s"] < b < w["e"], (a, b, w))
        self.assertEqual(acc["clips"][0]["src"], "input/talk.mp4")


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class JobTest(unittest.TestCase):
    def test_job_mode_writes_cleanup_json(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "input").mkdir()
            (job / "analysis" / "footage").mkdir(parents=True)
            run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"color=c=gray:s=160x284:r=30:d={DURATION}",
                    "-f", "lavfi", "-i", f"sine=f=200:d={DURATION}", "-c:v", "libx264", "-preset", "ultrafast",
                    "-c:a", "aac", "-shortest", str(job / "input" / "talk.mp4")], check=True)
            (job / "analysis" / "footage" / "footage_index.json").write_text(json.dumps(
                {"videos": [{"id": "clip00", "path": str(job / "input" / "talk.mp4")}]}))
            (job / "analysis" / "footage" / "clip00_transcript.json").write_text(json.dumps({"words": WORDS}))
            p = subprocess.run([sys.executable, str(TOOLS / "cleanup_speech.py"), "--job", str(job), "--no-vad"],
                               capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
            r = json.loads(p.stdout)
            self.assertEqual(r["proposals"]["input/talk.mp4"]["silences"], 2)
            doc = json.loads((job / "analysis" / "cleanup.json").read_text())
            clip = doc["clips"][0]
            self.assertEqual(clip["transcript"], "analysis/footage/clip00_transcript.json")
            self.assertEqual([x["id"] for x in clip["silences"] + clip["fillers"] + clip["retakes"]], ["s1", "s2", "f1", "r1"])
            self.assertIn("Whisper often leaves filler words out", doc["note"])
            self.assertTrue((job / "input" / "talk.mp4").exists())  # nothing is cut or rewritten


if __name__ == "__main__":
    unittest.main()
