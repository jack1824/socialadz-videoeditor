"""T07: QC v2 takes shots from the timeline and checks the platform profile, captions, safe zone and reference leaks."""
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

import platforms  # noqa: E402
import qc  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
W, H = 270, 480

ASS_HEAD = ("[Script Info]\nScriptType: v4.00+\nWrapStyle: 2\nScaledBorderAndShadow: yes\nPlayResX: {W}\nPlayResY: {H}\n\n"
            "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
            "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
            "Alignment, MarginL, MarginR, MarginV, Encoding\n"
            "Style: Cap,Arial,{size},&H00FFFFFF,&H004DE1FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,0,5,10,10,10,1\n\n"
            "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")


def ts(t: float) -> str:
    return f"0:{int(t // 60):02d}:{t % 60:05.2f}"


def write_ass(path: Path, events: list[tuple], size: int = 14):
    """events: (start, end, y fraction, text)."""
    lines = [f"Dialogue: 0,{ts(s)},{ts(e)},Cap,,0,0,0,,{{\\an5\\pos({W // 2},{int(H * y)})}}{text}"
             for s, e, y, text in events]
    path.write_text(ASS_HEAD.format(W=W, H=H, size=size) + "\n".join(lines) + "\n", encoding="utf-8")


def ffmpeg(*args):
    run_ff(["ffmpeg", "-y", "-v", "error", *map(str, args)], check=True)


def run_tool(script, *args, env=None):
    p = subprocess.run([sys.executable, str(TOOLS / script), *map(str, args)], capture_output=True, text=True,
                       env={**os.environ, **(env or {})})
    if p.returncode != 0:
        raise AssertionError(f"{script} failed: {p.stdout[-1500:]} {p.stderr[-1500:]}")
    return json.loads(p.stdout)


def make_job(root: Path, captions_events: list[tuple], platform: str = "reels_ad") -> Path:
    job = root / "job"
    for d in ("input", "plan", "work", "output"):
        (job / d).mkdir(parents=True, exist_ok=True)
    ffmpeg("-f", "lavfi", "-i", f"testsrc2=s={W}x{H}:r=30:d=6", "-f", "lavfi", "-i",
           "anoisesrc=d=6:c=pink:a=0.2:seed=3", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest",
           job / "input" / "a.mp4")
    write_ass(job / "work" / "cap.ass", captions_events)
    plan = {"output": {"width": W, "height": H, "fps": 30, "platform": platform},
            "clips": [{"src": "input/a.mp4", "in": 0, "out": 1.2}, {"src": "input/a.mp4", "in": 2, "out": 3.2},
                      {"src": "input/a.mp4", "in": 4, "out": 5.2}],
            "audio": {"keep_clip_audio": True, "target_lufs": -14, "fade_out": 0},
            "captions": {"enabled": True, "file": "work/cap.ass"}}
    (job / "plan" / "edit_plan.json").write_text(json.dumps(plan))
    run_tool("render_edl.py", "--job", job, "--stage", "all")
    return job


class CaptionParseTest(unittest.TestCase):
    def test_karaoke_events_merge_into_chunks(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "c.ass"
            write_ass(p, [(0.0, 0.4, 0.5, "{\\c&H00FFFF&}ONE{\\c&HFFFFFF&} TWO"), (0.4, 1.0, 0.5, "ONE {\\c&H00FFFF&}TWO"),
                          (1.0, 2.0, 0.5, "A\\NB\\NC")])
            ev = qc.caption_events(p)
            self.assertEqual([e["text"] for e in ev], ["ONE TWO", "ONE TWO", "A B C"])
            r = qc.caption_check(ev)
            self.assertEqual(r["chunks"], 2)
            self.assertEqual(r["lines_max"], 3)
            self.assertEqual(r["cps_max"], 7.0)  # "ONE TWO" = 7 characters over 1.0 s

    def test_30_cps_is_too_fast(self):
        r = qc.caption_check([{"start": 0.0, "end": 1.0, "text": "ABCDEFGHIJKLMN OPQRSTUVWXYZABC", "lines": 2}])
        self.assertEqual(r["cps_p90"], 30.0)
        self.assertGreater(r["cps_p90"], qc.CPS_MAX)

    def test_srt(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "c.srt"
            p.write_text("1\n00:00:01,000 --> 00:00:02,500\nHello there\nfriend\n\n2\n00:00:03,000 --> 00:00:04,000\nBye\n")
            ev = qc.caption_events(p)
            self.assertEqual(ev[0], {"start": 1.0, "end": 2.5, "text": "Hello there friend", "lines": 2})


class FootageUseTest(unittest.TestCase):
    def test_reuse_and_cut_agreement(self):
        plan = {"clips": [{"src": "a", "in": 0, "out": 2}, {"src": "a", "in": 1, "out": 3}, {"src": "a", "in": 5, "out": 6},
                          {"src": "p.jpg", "duration": 1}, {"src": "p.jpg", "duration": 1}]}
        r = qc.reuse_stats(plan, None)
        self.assertEqual(r["clips_reusing_footage"], 4)
        self.assertEqual(r["max_uses"], 2)
        self.assertEqual(r["unique_source_seconds"], 4.0)
        self.assertEqual(r["source_seconds_used"], 5.0)
        clips = [{}, {"transition_in": {"type": "cut"}}, {"transition_in": {"type": "dissolve", "dur": 0.3}}]
        self.assertEqual(qc.cut_agreement([1.0, 2.0], [1.05, 2.3], clips), 2)
        self.assertEqual(qc.cut_agreement([1.0, 2.0], [1.3], clips), 0)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class QcRenderTest(unittest.TestCase):
    """Acceptance 2 and 3 of T07, plus shots from the timeline and the size cap."""

    @classmethod
    def setUpClass(cls):
        cls.td = tempfile.TemporaryDirectory()
        root = Path(cls.td.name)
        y_ok = platforms.caption_y(platforms.get("reels_ad"))
        # A: a slow caption at y 0.90 (inside Meta's bottom 35% ad zone)
        cls.low = make_job(root / "low", [(0.5, 2.5, 0.90, "HELLO THERE")])
        cls.low_r = run_tool("qc.py", "--job", cls.low)
        # B: a 30-characters-per-second caption at the profile default position (two short lines)
        cls.fast = make_job(root / "fast", [(0.5, 1.5, y_ok, "ABCDEFGHIJKLMN\\NOPQRSTUVWXYZABC")])
        cls.fast_r = run_tool("qc.py", "--job", cls.fast)

    @classmethod
    def tearDownClass(cls):
        cls.td.cleanup()

    def report(self, job):
        return json.loads((job / "qc" / "qc_report.json").read_text())

    def test_shots_come_from_the_timeline(self):
        r = self.report(self.fast)
        self.assertEqual(r["qc_version"], 2)
        self.assertEqual(r["shots"]["shot_count"], 3)
        self.assertEqual(r["timeline"]["source"], "work/timeline.json")
        self.assertEqual(r["timeline"]["planned_shots"], 3)
        self.assertIn("detected_cuts", r["timeline"])

    def test_caption_at_y_090_fails_safe_zone_for_reels_ad(self):
        r = self.report(self.low)
        self.assertEqual(r["platform"]["id"], "reels_ad")
        self.assertIs(r["checks"]["safe_zone_text"]["passed"], False)
        self.assertIs(r["checks"]["caption_speed"]["passed"], True)
        self.assertFalse(self.low_r["passed"])
        self.assertTrue(any("safe zone" in i for i in r["issues"]), r["issues"])
        out = r["safe_zone"]["text"]["outside"][0]
        self.assertGreater(out["ink_y"][1], 0.65)

    def test_30_cps_caption_fails_reading_speed(self):
        r = self.report(self.fast)
        self.assertIs(r["checks"]["caption_speed"]["passed"], False)
        self.assertIs(r["checks"]["safe_zone_text"]["passed"], True)
        self.assertGreaterEqual(r["captions"]["cps_p90"], 29)
        self.assertFalse(self.fast_r["passed"])

    def test_legacy_fields_and_frames(self):
        r = self.report(self.fast)
        for k in ("output", "media", "loudness_lufs", "shots", "color", "compare_to_reference", "black_segments",
                  "long_silences_s", "issues", "notes", "passed", "output_contact_sheet"):
            self.assertIn(k, r)
        self.assertTrue(Path(r["output_contact_sheet"]).exists())
        self.assertTrue(1 <= len(r["critic_frames"]) <= 16)
        self.assertEqual(len(r["hook_frames"]), 7)
        self.assertTrue(all(Path(p).exists() for p in r["critic_frames"] + r["hook_frames"]))
        self.assertLessEqual(r["audio"]["true_peak_dbtp"], -1.0)
        self.assertAlmostEqual(r["loudness_lufs"], -14, delta=1)

    def test_stale_timeline_fails(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td) / "job"
            shutil.copytree(self.fast, job)
            pp = job / "plan" / "edit_plan.json"
            plan = json.loads(pp.read_text())
            plan["clips"][1]["out"] = 2.6  # edited after the render
            pp.write_text(json.dumps(plan))
            r = run_tool("qc.py", "--job", job, "--no-detect")
            rep = json.loads((job / "qc" / "qc_report.json").read_text())
        self.assertFalse(r["passed"])
        self.assertIs(rep["checks"]["timeline_current"]["passed"], False)
        self.assertEqual(rep["checks"]["timeline_current"]["detail"]["changed_clips"], [1])

    def test_size_cap_breaks_the_profile(self):
        data = json.loads((ROOT / "data" / "platforms.json").read_text())
        data["profiles"]["reels_ad"]["max_file_mb"] = 0.01  # 10 kB: every render is over it
        with tempfile.TemporaryDirectory() as td:
            pf = Path(td) / "platforms.json"
            pf.write_text(json.dumps(data))
            r = run_tool("qc.py", "--job", self.fast, "--no-detect", env={"SF_PLATFORMS": str(pf)})
        self.assertFalse(r["passed"])
        self.assertTrue(any("0.01 MB limit" in i for i in r["issues"]), r["issues"])


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class ReferenceLeakTest(unittest.TestCase):
    def test_leak_and_no_leak(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            (job / "reference").mkdir()
            ref = job / "reference" / "ref.mp4"
            ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x240:r=30:d=6", "-f", "lavfi", "-i", "anoisesrc=d=6:c=pink:seed=1",
                   "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", ref)
            leak = job / "leak.mp4"  # graded, reframed, other audio mixed in
            ffmpeg("-i", ref, "-f", "lavfi", "-i", "anoisesrc=d=6:c=white:a=0.1:seed=9", "-filter_complex",
                   "[0:v]eq=contrast=1.2:brightness=0.04,scale=270:480[v];[0:a][1:a]amix=inputs=2:normalize=0[a]",
                   "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", leak)
            clean = job / "clean.mp4"
            ffmpeg("-f", "lavfi", "-i", "mandelbrot=s=270x480:r=30", "-f", "lavfi", "-i", "anoisesrc=d=6:c=pink:seed=2",
                   "-t", "6", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", clean)
            bad = qc.reference_leak(job, leak, 6.0)
            self.assertTrue(bad["checked"])
            self.assertTrue(bad["frame_leak"], bad)
            self.assertTrue(bad["audio_leak"], bad)
            self.assertFalse(bad["passed"])
            good = qc.reference_leak(job, clean, 6.0)
            self.assertFalse(good["frame_leak"], good)
            self.assertFalse(good["audio_leak"], good)
            self.assertTrue(good["passed"])
            self.assertEqual(qc.reference_leak(job / "none", clean, 6.0)["checked"], False)


if __name__ == "__main__":
    unittest.main()
