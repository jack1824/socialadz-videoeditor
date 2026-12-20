"""T23: OpenTimelineIO hand-off export (tools/export_otio.py) on the frozen gym-01 plan with stand-in media."""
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
import export_otio  # noqa: E402

try:
    import opentimelineio as otio
except ImportError:  # pragma: no cover
    otio = None

GYM_PLAN = ROOT / "evals" / "cases" / "gym-01" / "plan" / "edit_plan.json"
FPS = 30


def expected_length(plan: dict) -> float:
    """Output length the way render_edl.assemble computes it from nominal clip lengths."""
    L = 0.0
    for i, c in enumerate(plan["clips"]):
        d = float(c["duration"]) if "in" not in c else (float(c["out"]) - float(c["in"])) / float(c.get("speed", 1) or 1)
        t = (c.get("transition_in") or {}) if i else {}
        if i and t.get("type", "cut") in export_otio.XFADES:
            T = max(0.04, min(float(t.get("dur", 0.3)), d / 2, L / 2))
            L += d - T
        else:
            L += d
    return L


def tone(path: Path, seconds: float):
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(48000)
        w.writeframes(b"\x10\x00\xf0\xff" * int(24000 * seconds))


@unittest.skipIf(otio is None or shutil.which("ffmpeg") is None, "needs opentimelineio and ffmpeg")
class GymExportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.td = tempfile.TemporaryDirectory()
        job = cls.job = Path(cls.td.name) / "zz-test-otio"
        (job / "plan").mkdir(parents=True)
        cls.plan = json.loads(GYM_PLAN.read_text())
        (job / "plan" / "edit_plan.json").write_text(json.dumps(cls.plan))
        made = set()
        for c in cls.plan["clips"]:
            src = job / c["src"]
            if c["src"] in made:
                continue
            made.add(c["src"])
            src.parent.mkdir(parents=True, exist_ok=True)
            if src.suffix.lower() in (".jpeg", ".jpg", ".png"):
                cmd = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x284", "-frames:v", "1", str(src)]
            else:
                cmd = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x284:r=30:d=10", "-f", "lavfi",
                       "-i", "sine=frequency=300:duration=10", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                       "-c:a", "aac", str(src)]
            run_ff(cmd, check=True)
        for s in cls.plan.get("sfx") or []:
            if not (job / s["src"]).exists():
                tone(job / s["src"], 0.4)
        p = subprocess.run([sys.executable, str(ROOT / "tools" / "export_otio.py"), "--job", str(job)], capture_output=True, text=True)
        if p.returncode != 0:
            raise AssertionError(p.stdout + p.stderr)
        cls.res = json.loads(p.stdout)
        cls.handoff = job / "output" / "handoff"

    @classmethod
    def tearDownClass(cls):
        cls.td.cleanup()

    def test_readback_clip_count_and_duration_match_the_plan(self):
        tl = otio.adapters.read_from_file(str(self.handoff / "timeline.otio"))
        v1 = tl.tracks[0]
        clips = [x for x in v1 if isinstance(x, otio.schema.Clip)]
        self.assertEqual(len(clips), len(self.plan["clips"]))
        self.assertEqual(self.res["readback"]["clips_v1"], len(self.plan["clips"]))
        want = expected_length(self.plan)
        self.assertLessEqual(abs(tl.duration().to_seconds() - want), 1.0 / FPS + 1e-9)
        self.assertEqual(self.res["timing_from"], "plan (computed)")
        # every audio/video track has the same length as the edit (gaps fill the rest)
        for t in tl.tracks:
            self.assertLessEqual(t.duration().value, tl.duration().value)

    def test_speed_and_transitions_carried(self):
        tl = otio.adapters.read_from_file(str(self.handoff / "timeline.otio"))
        clips = [x for x in tl.tracks[0] if isinstance(x, otio.schema.Clip)]
        for c, p in zip(clips, self.plan["clips"]):
            sp = float(p.get("speed", 1) or 1)
            warps = [e.time_scalar for e in c.effects if isinstance(e, otio.schema.LinearTimeWarp)]
            if abs(sp - 1) > 1e-6 and "in" in p:
                self.assertEqual(warps, [sp])
            else:
                self.assertEqual(warps, [])
            self.assertEqual(c.metadata["styleforge"]["plan_index"], clips.index(c))
        n_x = sum(1 for i, p in enumerate(self.plan["clips"]) if i and (p.get("transition_in") or {}).get("type", "cut") in export_otio.XFADES)
        self.assertEqual(sum(1 for x in tl.tracks[0] if isinstance(x, otio.schema.Transition)), n_x)
        names = [t.name for t in tl.tracks]
        self.assertTrue(any("Clip audio" in n for n in names))
        self.assertTrue(any("SFX" in n for n in names))
        sfx = sum(1 for t in tl.tracks if "SFX" in t.name for x in t if isinstance(x, otio.schema.Clip))
        self.assertEqual(sfx, len(self.plan["sfx"]))

    def test_media_folder_and_relative_links(self):
        tl = otio.adapters.read_from_file(str(self.handoff / "timeline.otio"))
        for c in tl.find_clips():
            url = c.media_reference.target_url
            self.assertTrue(url.startswith("media/"), url)
            self.assertTrue((self.handoff / url).exists(), url)
        self.assertEqual(self.res["missing_media"], [])
        self.assertTrue((self.handoff / "README.txt").read_text().count("does NOT transfer"))

    def test_edl_one_event_per_clip_with_source_in_out(self):
        edl = otio.adapters.read_from_file(str(self.handoff / "timeline.edl"), rate=FPS)
        e_clips = [x for x in edl.tracks[0] if isinstance(x, otio.schema.Clip)]
        self.assertEqual(len(e_clips), len(self.plan["clips"]))
        self.assertEqual(self.res["edl_events"], len(self.plan["clips"]))
        tl = otio.adapters.read_from_file(str(self.handoff / "timeline.otio"))
        o_clips = [x for x in tl.tracks[0] if isinstance(x, otio.schema.Clip)]
        self.assertEqual(edl.duration().value, tl.duration().value)
        clips = self.plan["clips"]
        for i, (e, o, p) in enumerate(zip(e_clips, o_clips, clips)):
            self.assertEqual(e.source_range.start_time.value, o.source_range.start_time.value, i)
            self.assertEqual(e.source_range.duration.value, o.source_range.duration.value, i)
            sp = float(p.get("speed", 1) or 1)
            warps = [x.time_scalar for x in e.effects if isinstance(x, otio.schema.LinearTimeWarp)]
            if abs(sp - 1) > 1e-6 and "in" in p:
                self.assertEqual(len(warps), 1, i)
                self.assertAlmostEqual(warps[0], sp, places=1)
            # clips with plain cuts on both sides start and end exactly where the plan says (within a frame)
            nxt = clips[i + 1].get("transition_in", {}).get("type", "cut") if i + 1 < len(clips) else "cut"
            cur = p.get("transition_in", {}).get("type", "cut") if i else "cut"
            if "in" in p and cur not in export_otio.XFADES and nxt not in export_otio.XFADES:
                s_in = e.source_range.start_time.value / FPS
                s_out = s_in + e.source_range.duration.value * sp / FPS
                self.assertAlmostEqual(s_in, float(p["in"]), delta=1.0 / FPS + 1e-6)
                self.assertAlmostEqual(s_out, float(p["out"]), delta=sp * 1.0 / FPS + 1e-6)

    def test_fcp_xml_reads_back(self):
        if "timeline.xml" not in self.res["files"]:
            self.skipTest(f"fcp_xml adapter unavailable: {self.res.get('xml_error')}")
        x = otio.adapters.read_from_file(str(self.handoff / "timeline.xml"))
        self.assertEqual(len([c for c in x.tracks[0] if isinstance(c, otio.schema.Clip)]), len(self.plan["clips"]))


class UnitTest(unittest.TestCase):
    def test_layout_uses_matching_timeline_json_only(self):
        plan = {"clips": [{"src": "a.mp4", "in": 0, "out": 2}, {"src": "b.mp4", "in": 0, "out": 2,
                                                                 "transition_in": {"type": "fade", "dur": 0.5}}]}
        lay, L, frm = export_otio.layout(plan, None)
        self.assertEqual(frm, "plan (computed)")
        self.assertAlmostEqual(L, 3.5)
        self.assertAlmostEqual(lay[1]["overlap"], 0.5)
        tl = {"duration": 3.52, "clips": [{"src": "a.mp4", "start": 0, "dur": 2.0}, {"src": "b.mp4", "start": 1.48, "dur": 2.04}]}
        lay, L, frm = export_otio.layout(plan, tl)
        self.assertEqual(frm, "work/timeline.json")
        self.assertAlmostEqual(L, 3.52)
        self.assertAlmostEqual(lay[1]["overlap"], 0.52)
        lay, L, frm = export_otio.layout(plan, {"duration": 9, "clips": [{"src": "x.mp4", "start": 0, "dur": 9}]})
        self.assertEqual(frm, "plan (computed)")
        cuts = export_otio.frame_cuts(export_otio.layout(plan, None)[0], 3.5, 30)
        self.assertEqual(cuts, [(0, 52), (52, 105)])  # cut in the middle of the 0.5 s fade: 1.75 s

    def test_unknown_transition_renders_as_cut(self):
        plan = {"clips": [{"src": "a.mp4", "in": 0, "out": 1}, {"src": "b.mp4", "in": 0, "out": 1, "transition_in": {"type": "whip"}}]}
        lay, L, _ = export_otio.layout(plan, None)
        self.assertAlmostEqual(L, 2.0)
        self.assertEqual(lay[1]["overlap"], 0.0)

    def test_ass_to_srt_strips_tags_and_merges_repeats(self):
        with tempfile.TemporaryDirectory() as td:
            ass, srt = Path(td) / "c.ass", Path(td) / "c.srt"
            ass.write_text("[Events]\nDialogue: 0,0:00:00.50,0:00:01.00,Cap,,0,0,0,,{\\pos(1,2)}HELLO {\\c&H00FFFF&}WORLD\n"
                           "Dialogue: 0,0:00:01.00,0:00:01.40,Cap,,0,0,0,,{\\pos(1,2)}HELLO WORLD\n"
                           "Dialogue: 0,0:00:02.00,0:00:02.50,Cap,,0,0,0,,NEXT\\NLINE\n")
            self.assertEqual(export_otio.ass_to_srt(ass, srt), 2)
            self.assertEqual(srt.read_text(), "1\n00:00:00,500 --> 00:00:01,400\nHELLO WORLD\n\n"
                                              "2\n00:00:02,000 --> 00:00:02,500\nNEXT\nLINE\n\n")

    def test_lanes_split_overlaps(self):
        lanes = export_otio.lanes([(0, 1, "a"), (0.5, 1.5, "b"), (1.2, 2, "c")], 10)
        self.assertEqual([[x[2] for x in ln] for ln in lanes], [["a", "c"], ["b"]])


if __name__ == "__main__":
    unittest.main()
