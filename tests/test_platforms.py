"""T08: data/platforms.json is the one source of truth for safe zones, caps and limits; captions default inside it."""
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

import platforms  # noqa: E402

HAVE_FFMPEG = shutil.which("ffmpeg") is not None
SOURCES_MD = (ROOT / "docs" / "research" / "sources.md").read_text(encoding="utf-8") \
    if (ROOT / "docs" / "research" / "sources.md").exists() else ""


def ink_rows_cols(frame: np.ndarray, bg: int = 128, thr: int = 24):
    """Rows and columns that hold any pixel clearly different from the plain background."""
    m = np.abs(frame.astype(np.int16) - bg) > thr
    rows, cols = np.where(m.any(1))[0], np.where(m.any(0))[0]
    return rows, cols


def render_ass_frames(ass: Path, W: int, H: int, times: list[float]) -> list[np.ndarray]:
    """Draw an .ass file on a plain mid-grey frame at the given times; returns grey frames."""
    frames = []
    for t in times:
        p = run_ff(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"color=c=0x808080:s={W}x{H}:r=30:d={t + 0.1:.3f}",
                    "-vf", f"ass={ass.name},format=gray", "-ss", f"{t:.3f}", "-frames:v", "1",
                    "-f", "rawvideo", "-"], cwd=str(ass.parent), capture_output=True, check=True)
        frames.append(np.frombuffer(p.stdout[: W * H], np.uint8).reshape(H, W))
    return frames


class DataTest(unittest.TestCase):
    def setUp(self):
        self.d = platforms.load()

    def test_profiles_present_and_default_is_reels(self):
        self.assertEqual(self.d["default"], "reels")
        for pid in ("reels", "reels_ad", "shorts", "shorts_ad", "tiktok", "tiktok_ad", "generic"):
            self.assertIn(pid, self.d["profiles"])

    def test_every_profile_cites_url_and_date(self):
        for pid, p in self.d["profiles"].items():
            self.assertTrue(p.get("sources"), pid)
            for s in p["sources"]:
                self.assertTrue(s.get("url", "").startswith("https://"), (pid, s))
                self.assertTrue(s.get("date") and s.get("accessed"), (pid, s))
                if SOURCES_MD:  # the id and URL must be the ones in docs/research/sources.md
                    self.assertIn(f"[{s['id']}]", SOURCES_MD, (pid, s["id"]))
                    line = next(ln for ln in SOURCES_MD.splitlines() if f"[{s['id']}]" in ln)
                    self.assertIn(s["url"], line, (pid, s["id"]))
            for k in ("safe_zone", "max_bitrate_mbps", "max_file_mb", "length_notes", "cta_notes", "music_rule",
                      "disclosure_notes"):
                self.assertIn(k, p, (pid, k))
            z = p["safe_zone"]
            self.assertIn(z["basis"], ("published", "derived", "house"), pid)
            for k in ("top", "bottom", "left", "right"):
                self.assertTrue(0 <= z[k] < 0.5, (pid, k))
            cited = set(re.findall(r"\[(S\d+)\]", json.dumps(p)))
            listed = {s["id"] for s in p["sources"]}
            self.assertLessEqual(cited - listed, set(), f"{pid}: cites sources it does not list")

    def test_organic_zone_looser_than_ad_zone(self):
        """User decision Q3: the Meta ads zone applies only to ad profiles; organic profiles use the looser house zone."""
        for pid in ("reels", "shorts", "tiktok"):
            org, ad = self.d["profiles"][pid]["safe_zone"], self.d["profiles"][pid + "_ad"]["safe_zone"]
            self.assertEqual(org["basis"], "house", pid)
            for k in ("top", "bottom"):
                self.assertLessEqual(org[k], ad[k], (pid, k))
            self.assertLess(org["bottom"], ad["bottom"], pid)

    def test_published_numbers(self):
        ad = self.d["profiles"]["reels_ad"]
        self.assertEqual(ad["safe_zone"]["basis"], "published")
        self.assertEqual([ad["safe_zone"][k] for k in ("top", "bottom", "left", "right")], [0.14, 0.35, 0.06, 0.06])
        self.assertEqual(self.d["profiles"]["reels"]["max_file_mb"], 300)
        self.assertEqual(self.d["profiles"]["reels"]["platform_max_bitrate_mbps"], 25)
        self.assertEqual(self.d["profiles"]["tiktok_ad"]["max_file_mb"], 500)
        self.assertEqual(self.d["profiles"]["shorts"]["recommended_bitrate_mbps"]["24-30"], 8)
        self.assertEqual(self.d["profiles"]["shorts"]["max_duration_s"], 180)


class HelperTest(unittest.TestCase):
    def test_profile_id_and_ad(self):
        self.assertEqual(platforms.profile_id(None), "reels")
        self.assertEqual(platforms.profile_id("reels", True), "reels_ad")
        self.assertEqual(platforms.profile_id("TikTok", "true"), "tiktok_ad")
        self.assertEqual(platforms.profile_id("generic", True), "generic")  # no generic_ad: stays generic
        self.assertIsNone(platforms.profile_id("myspace"))

    def test_resolve_precedence(self):
        with tempfile.TemporaryDirectory() as td:
            job = Path(td)
            self.assertEqual(platforms.resolve(job)["id"], "reels")
            (job / "job.json").write_text(json.dumps({"options": {"platform": "shorts", "ad": True}}))
            self.assertEqual(platforms.resolve(job)["id"], "shorts_ad")
            self.assertEqual(platforms.resolve(job, {"output": {"platform": "tiktok"}})["id"], "tiktok_ad")
            self.assertEqual(platforms.resolve(job, {"output": {"platform": "tiktok", "ad": False}})["id"], "tiktok")
            self.assertEqual(platforms.resolve(job, {}, platform="generic")["id"], "generic")
            (job / "job.json").write_text(json.dumps({"options": {"ad": True}}))
            self.assertEqual(platforms.resolve(job)["id"], "reels_ad")
            (job / "job.json").write_text(json.dumps({"options": {"platform": "myspace"}}))
            r = platforms.resolve(job)
            self.assertEqual(r["id"], "reels")
            self.assertIn("unknown", r["resolved_from"])

    def test_geometry(self):
        p = platforms.get("reels_ad")
        self.assertEqual(platforms.safe_rect(p, 1080, 1920), {"x0": 65, "y0": 269, "x1": 1015, "y1": 1248, "w": 950, "h": 979})
        y = platforms.caption_y(p)
        self.assertAlmostEqual(y, 0.65 - 0.51 / 6, places=4)
        self.assertTrue(0.14 < platforms.text_y(p) < y < 0.65)
        self.assertEqual(platforms.caption_max_width(p, 1080), 950)

    def test_caps_and_limits(self):
        p = platforms.get("reels")
        self.assertEqual(platforms.bitrate_cap(p, 30), 12)
        self.assertEqual(platforms.bitrate_cap(p, 60), 16)
        self.assertEqual(platforms.max_file_bytes(p), 300_000_000)
        self.assertIsNone(platforms.max_file_bytes(platforms.get("tiktok")))

    def test_check_output(self):
        p = platforms.get("reels")
        old = {"bytes": 340_864_247, "duration": 29.782, "video_mbps": 91.45, "video_codec": "h264",
               "audio_codec": "aac", "audio_rate": 48000}
        issues, _ = platforms.check_output(p, old, 1080, 1920, 30)
        text = " ".join(issues)
        self.assertIn("300 MB limit", text)
        self.assertIn("25 Mbps limit", text)
        self.assertIn("12 Mbps export cap", text)
        new = {**old, "bytes": 45_000_000, "video_mbps": 11.9}
        self.assertEqual(platforms.check_output(p, new, 1080, 1920, 30)[0], [])
        short = {**new, "duration": 2.0}
        self.assertTrue(any("minimum" in i for i in platforms.check_output(p, short, 1080, 1920, 30)[0]))
        self.assertTrue(any("1080p" in i for i in platforms.check_output(platforms.get("shorts"), new, 2160, 3840, 30)[0]))

    def test_cli(self):
        p = subprocess.run([sys.executable, str(TOOLS / "platforms.py"), "--profile", "reels_ad"], capture_output=True,
                           text=True, check=True)
        r = json.loads(p.stdout)["profile"]
        self.assertEqual(r["safe_rect_px"]["y1"], 1248)
        self.assertEqual(r["caption_y"], platforms.caption_y(platforms.get("reels_ad")))


class NoStraySafeZoneNumbersTest(unittest.TestCase):
    """T08 acceptance 1: the skills this lane owns state no safe-zone numbers of their own."""

    def test_skills_have_no_safe_zone_numbers(self):
        pat = re.compile(r"(0\.12|0\.15|0\.80|0\.72|18%)")
        for name in ("social-captions", "video-templates", "plan-edit", "platform-profiles", "render-edit", "qc-check"):
            f = ROOT / ".claude" / "skills" / name / "SKILL.md"
            for ln in f.read_text(encoding="utf-8").splitlines():
                if pat.search(ln):
                    self.assertNotRegex(ln.lower(), r"safe|margin|keep .*inside|zone|top|bottom", f"{name}: {ln}")


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class CaptionPlacementTest(unittest.TestCase):
    """T08 acceptance 2: with reels_ad, default captions put every caption pixel between y 0.14 and 0.65."""

    def test_default_caption_ink_inside_reels_ad_zone(self):
        W, H = 1080, 1920
        words = [{"w": w, "s": 0.2 + i * 0.35, "e": 0.5 + i * 0.35} for i, w in
                 enumerate("Strongest WIDEST wordings MMMMMMMMMMMM everywhere quickly".split())]
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            (td / "words.json").write_text(json.dumps({"words": words}))
            ass = td / "cap.ass"
            p = subprocess.run([sys.executable, str(TOOLS / "make_captions.py"), "--words", str(td / "words.json"),
                                "--out", str(ass), "--width", str(W), "--height", str(H), "--platform", "reels_ad"],
                               capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
            res = json.loads(p.stdout)
            self.assertEqual(res["platform"], "reels_ad")
            self.assertEqual(res["y_from"], "platform profile")
            times = [w["s"] + 0.2 for w in words]
            rect = platforms.safe_rect(platforms.get("reels_ad"), W, H)
            seen = 0
            for fr in render_ass_frames(ass, W, H, times):
                rows, cols = ink_rows_cols(fr)
                if not len(rows):
                    continue
                seen += 1
                self.assertGreaterEqual(rows.min(), round(0.14 * H))
                self.assertLessEqual(rows.max(), round(0.65 * H))
                self.assertGreaterEqual(cols.min(), rect["x0"] - 1)
                self.assertLessEqual(cols.max(), rect["x1"] + 1)
            self.assertGreaterEqual(seen, len(times) - 1)


if __name__ == "__main__":
    unittest.main()
