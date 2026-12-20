"""T16: editable captions from work/transcript.json: word fixes, re-timing, reading speed, .srt sidecar."""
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

import make_captions as M  # noqa: E402
import platforms  # noqa: E402
import render_edl as R  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
PROF = platforms.get("reels")


def words_of(text: str, start: float, span: float) -> list[dict]:
    toks = text.split()
    d = span / len(toks)
    return [{"w": t, "s": round(start + k * d, 3), "e": round(start + k * d + d * 0.9, 3), "conf": 0.9}
            for k, t in enumerate(toks)]


class LayoutTest(unittest.TestCase):
    def test_fast_sentence_is_split_under_20_cps(self):
        # acceptance: a 14-word sentence spoken in 2 s
        words = words_of("So today I want to show you exactly how we built this whole thing.", 0.5, 2.0)
        self.assertEqual(len(words), 14)
        for mode in ("highlight", "plain"):
            lay = M.Layout(words, {"mode": mode}, 1080, 1920, PROF, end_limit=6.0)
            self.assertGreaterEqual(len(lay.chunks), 2)
            for c in lay.chunks:
                self.assertLessEqual(c["cps"], M.MAX_CPS, c)
                self.assertLessEqual(c["lines"], 2)
                self.assertGreaterEqual(c["end"] - c["start"], M.MIN_DISPLAY - 1e-6)
                self.assertLessEqual(c["lag"], M.MAX_LAG + 1e-6)
            self.assertEqual(lay.report()["too_fast"], [])
            self.assertEqual([c["from"] for c in lay.chunks][0], 0)
            self.assertEqual(lay.chunks[-1]["to"], 14)  # every word is captioned once, in order
            self.assertEqual(sum(c["to"] - c["from"] for c in lay.chunks), 14)

    def test_normal_speech_keeps_max_words_and_no_lag(self):
        words = words_of("this is a normal pace sentence that people can read", 0.0, 4.0)
        lay = M.Layout(words, {"max_words": 3}, 1080, 1920, PROF, end_limit=5.0)
        self.assertTrue(all(c["to"] - c["from"] <= 3 for c in lay.chunks))
        self.assertEqual(lay.report()["max_lag_s"], 0)

    def test_chunk_that_needs_a_smaller_font_is_split(self):
        words = words_of("INTERNATIONALISATION ELECTROENCEPHALOGRAPHY TELECOMMUNICATIONS", 0.0, 3.0)
        lay = M.Layout(words, {"max_words": 3}, 1080, 1920, PROF, end_limit=4.0)
        self.assertGreaterEqual(lay.split, 1)
        self.assertTrue(all(c["lines"] <= 2 for c in lay.chunks))

    def test_flags(self):
        words = words_of("we grew 300% in 2026", 0.0, 2.0)
        words[1]["conf"] = 0.2
        lay = M.Layout(words, {"max_words": 2}, 1080, 1920, PROF, end_limit=3.0)
        rep = lay.report()
        self.assertTrue(rep["review"])          # numbers and symbols
        self.assertEqual(rep["low_confidence"], [0])


class EditTest(unittest.TestCase):
    def setUp(self):
        self.words = words_of("the quick brown fox jumps over the lazy dog", 1.0, 4.5)

    def test_one_word_keeps_neighbours(self):
        new, info = M.edit_words(self.words, 2, 3, "brown")  # unchanged
        self.assertEqual(new, self.words)
        new, info = M.edit_words(self.words, 0, 9, "the quick red fox jumps over the lazy dog")
        self.assertEqual(info["timing"], "kept + spread")
        self.assertEqual([w["w"] for w in new][2], "red")
        self.assertEqual((new[2]["s"], new[2]["e"]), (self.words[2]["s"], round(self.words[2]["s"] + (self.words[2]["e"] - self.words[2]["s"]) * 0.92, 3)))
        for k in (0, 1, 3, 8):
            self.assertEqual((new[k]["s"], new[k]["e"]), (self.words[k]["s"], self.words[k]["e"]))
        self.assertTrue(new[2]["edited"])
        self.assertEqual(new[2]["conf"], 1.0)

    def test_big_change_is_retimed_proportionally(self):
        new, info = M.edit_words(self.words, 3, 6, "leaps above every")
        self.assertIn("proportional", info["timing"])
        self.assertEqual(new[3]["s"], self.words[3]["s"])
        self.assertLessEqual(new[5]["e"], self.words[5]["e"] + 1e-6)
        self.assertTrue(all(new[k]["s"] < new[k + 1]["s"] for k in range(len(new) - 1)))

    def test_insert_and_delete(self):
        new, info = M.edit_words(self.words, 0, 9, "the quick brown fox jumps over the very lazy dog")
        self.assertEqual(len(new), 10)
        self.assertTrue(all(new[k]["s"] <= new[k + 1]["s"] for k in range(9)))
        new, info = M.edit_words(self.words, 7, 8, "")
        self.assertEqual([w["w"] for w in new][-2:], ["the", "dog"])
        with self.assertRaises(ValueError):
            M.edit_words(self.words, 5, 99, "x")


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class CaptionRenderTest(unittest.TestCase):
    """Render with a transcript (no Whisper), fix one word, 'Render final' again: the burned caption changes."""

    def setUp(self):
        # these tests pin the brand-free caption defaults (tests/test_captions_brand.py covers the brand)
        self._brand_env = os.environ.get("SF_BRAND")
        os.environ["SF_BRAND"] = "none"
        self.td = tempfile.TemporaryDirectory()
        job = self.job = Path(self.td.name) / "job"
        for d in ("input", "plan", "work"):
            (job / d).mkdir(parents=True)
        run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x303030:s=270x480:r=30:d=4",
                "-f", "lavfi", "-i", "sine=f=220:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
                "-shortest", str(job / "input" / "a.mp4")], check=True)
        plan = {"output": {"width": 270, "height": 480, "fps": 30},
                "clips": [{"src": "input/a.mp4", "in": 0, "out": 4}],
                "audio": {"keep_clip_audio": True, "fade_out": 0},
                "captions": {"enabled": True, "style": {"max_words": 3, "size": 0.06}}}
        (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
        self.stage("assemble")
        words = words_of("hello there my friend welcome back", 0.5, 3.0)
        M.save_transcript(job / "work" / "transcript.json", words,
                          {"source": "work/assembled.mp4", "timeline_sig": R.timeline_sig(job), "edited": False})

    def tearDown(self):
        self.td.cleanup()
        if self._brand_env is None:
            os.environ.pop("SF_BRAND", None)
        else:
            os.environ["SF_BRAND"] = self._brand_env

    def stage(self, *args):
        p = subprocess.run([sys.executable, str(TOOLS / "render_edl.py"), "--job", str(self.job), "--stage", *args],
                           capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        return json.loads(p.stdout)

    def frame(self, t: float) -> np.ndarray:
        p = run_ff(["ffmpeg", "-v", "error", "-ss", f"{t}", "-i", str(self.job / "output" / "final.mp4"),
                    "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"], capture_output=True, check=True)
        return np.frombuffer(p.stdout, np.uint8).reshape(480, 270).astype(np.int16)

    def srt_texts(self) -> list[str]:
        raw = (self.job / "output" / "captions.srt").read_text()
        return [" ".join(b.strip().split("\n")[2:]) for b in raw.strip().split("\n\n")]

    def test_fix_one_word_then_render_final(self):
        r = self.stage("all")
        self.assertFalse(r["captions"]["transcribed"])
        self.assertEqual(Path(r["finish"]["captions_srt"]).resolve(), (self.job / "output" / "captions.srt").resolve())
        before = self.frame(1.3)
        self.assertEqual(self.srt_texts()[0], "HELLO THERE MY")
        self.assertEqual(" ".join(self.srt_texts()), "HELLO THERE MY FRIEND WELCOME BACK")
        # the srt is a valid subtitle file for players (FFmpeg reads it as SubRip)
        pr = run_ff(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0",
                     str(self.job / "output" / "captions.srt")], capture_output=True, text=True)
        self.assertEqual(pr.stdout.strip(), "subrip")
        # what the studio will call: fix "my" -> "dear"
        lst = json.loads(subprocess.run([sys.executable, str(TOOLS / "make_captions.py"), "--transcript",
                                         str(self.job / "work" / "transcript.json"), "--list", "--width", "270",
                                         "--height", "480", "--style", '{"max_words": 3, "size": 0.06}'],
                                        capture_output=True, text=True, check=True).stdout)
        first = lst["chunks"][0]
        self.assertEqual((first["from"], first["to"], first["text"]), (0, 3, "hello there my"))
        ed = subprocess.run([sys.executable, str(TOOLS / "make_captions.py"), "--transcript",
                             str(self.job / "work" / "transcript.json"), "--edit",
                             json.dumps({"from": 0, "to": 3, "text": "hello there dear"})], capture_output=True, text=True)
        self.assertEqual(ed.returncode, 0, ed.stdout + ed.stderr)
        r2 = self.stage("all")  # "Render final" = assemble + captions + finish
        self.assertFalse(r2["captions"]["transcribed"])  # no new transcription
        self.assertIn("DEAR", (self.job / "work" / "captions.ass").read_text())
        self.assertEqual(" ".join(self.srt_texts()), "HELLO THERE DEAR FRIEND WELCOME BACK")
        after = self.frame(1.3)
        self.assertGreater(int(np.abs(after - before).max()), 60)  # the burned caption changed
        t = json.loads((self.job / "work" / "transcript.json").read_text())
        self.assertTrue(t["edited"])
        self.assertEqual(t["edits"][0]["old"], "hello there my")

    def test_burned_text_matches_srt(self):
        self.stage("all")
        ass = (self.job / "work" / "captions.ass").read_text()
        chunks = []
        for ln in ass.splitlines():
            if ln.startswith("Dialogue:"):
                txt = re.sub(r"\{[^}]*\}", "", ln.split(",", 9)[9]).replace("\\N", " ")
                if not chunks or chunks[-1] != txt:
                    chunks.append(txt)
        self.assertEqual(chunks, self.srt_texts())

    def test_edited_transcript_survives_a_new_cut(self):
        tr = self.job / "work" / "transcript.json"
        t = json.loads(tr.read_text())
        t.update(edited=True, timeline_sig="older-cut")
        tr.write_text(json.dumps(t))
        r = self.stage("captions")
        self.assertFalse(r["captions"]["transcribed"])
        self.assertIn("earlier cut", r["captions"]["note"])


if __name__ == "__main__":
    unittest.main()
