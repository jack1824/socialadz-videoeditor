"""Brand templates (T10: end-card, lower-third) and the magic-school safe-zone follow-up.

Fast checks run render_template.py --prepare-only (no HyperFrames render). The layout checks open the prepared copies
in the headless Chrome HyperFrames installed (tests/template_layout.mjs) and are skipped when it is not there.
"""
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import platforms  # noqa: E402
import render_template  # noqa: E402

PY = sys.executable
BIN = ROOT / "bin"
WIDE = {"end-card": {"name": "WWWWWWWWW WWWWWWWWW WWWWWWWWWW", "tagline": ("WWWWWWW " * 6)[:48].strip(),
                     "cta": "W" * 32, "handle": "@" + "W" * 29},
        "lower-third": {"name": "W" * 32, "role": "W" * 48}}


def env(**kw):
    e = {**os.environ, **kw}
    if BIN.exists():
        e["PATH"] = f"{BIN}{os.pathsep}{e.get('PATH', '')}"
    return e


def make_job(root: Path, name: str, options: dict) -> Path:
    j = root / name
    j.mkdir(parents=True)
    (j / "job.json").write_text(json.dumps({"id": name, "type": "template", "options": options}))
    return j


def prepare(job: Path, template: str, props: dict, aspect=None, extra=(), **envkw):
    args = [PY, str(ROOT / "tools/render_template.py"), "--template", template, "--job", str(job),
            "--props", json.dumps(props), "--prepare-only", *extra]
    if aspect:
        args += ["--aspect", aspect]
    p = subprocess.run(args, cwd=str(ROOT), capture_output=True, text=True, env=env(**envkw))
    lines = [ln for ln in p.stdout.splitlines() if not ln.startswith('{"event"')]
    return p.returncode, json.loads("\n".join(lines) or "{}")


def find_chrome():
    """puppeteer-core next to the cached hyperframes package, and the headless Chrome HyperFrames downloaded."""
    pups = [os.environ["SF_PUPPETEER"]] if os.environ.get("SF_PUPPETEER") else sorted(
        str(Path(h).parent / "puppeteer-core") for h in glob.glob(os.path.expanduser("~/.npm/_npx/*/node_modules/hyperframes")))
    pup = next((x for x in pups if Path(x, "lib/puppeteer/puppeteer-core.js").exists()), None)
    chromes = [os.environ["SF_CHROME"]] if os.environ.get("SF_CHROME") else sorted(glob.glob(os.path.expanduser(
        "~/.cache/hyperframes/chrome/chrome-headless-shell/*/chrome-headless-shell-*/chrome-headless-shell")))
    chrome = next((x for x in chromes if os.access(x, os.X_OK)), None)
    return (pup, chrome) if pup and chrome and shutil.which("node") else (None, None)


class BrandPropsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_empty_props_come_from_the_brand(self):
        job = make_job(self.root, "ec", {"aspect": "9:16"})
        code, r = prepare(job, "end-card", {})
        self.assertEqual(code, 0, r)
        p = r["props"]
        self.assertEqual((p["name"], p["cta"], p["accent"], p["background"]), ("StyleForge", "Follow for more", "#E8B85A", "#0A1234"))
        self.assertEqual(p["safe_zone"], {"top": 0.1, "bottom": 0.22, "left": 0.1, "right": 0.1})
        self.assertEqual(p["platform"], "reels")
        for role in ("heading", "body"):
            self.assertTrue((job / "work/tpl" / p["fonts"][role]["url"]).is_file())
        self.assertEqual(p["logo"], "")
        self.assertIn("name", r["brand"]["filled"])
        js = (job / "work/tpl/props.js").read_text()
        self.assertTrue(js.startswith("window.__SF_PROPS = {") and '"safe_zone"' in js)

    def test_job_props_win_and_ad_jobs_get_the_ad_zone(self):
        job = make_job(self.root, "ad", {"aspect": "9:16", "platform": "reels", "ad": True})
        code, r = prepare(job, "end-card", {"name": "Ana's Gym", "cta": "Book a free class", "accent": "#ff0050"})
        self.assertEqual(code, 0, r)
        self.assertEqual((r["props"]["name"], r["props"]["cta"], r["props"]["accent"]), ("Ana's Gym", "Book a free class", "#FF0050"))
        self.assertEqual(r["props"]["safe_zone"], {"top": 0.14, "bottom": 0.35, "left": 0.06, "right": 0.06})
        self.assertEqual(r["props"]["platform"], "reels_ad")

    def test_no_brand_uses_template_fallbacks_and_placeholder_fonts(self):
        job = make_job(self.root, "nb", {"aspect": "9:16"})
        code, r = prepare(job, "lower-third", {}, SF_BRAND="none")
        self.assertEqual(code, 0, r)
        self.assertEqual((r["props"]["name"], r["props"]["accent"]), ("", ""))  # the composition's fallbacks
        self.assertIsNone(r["brand"]["file"])
        self.assertEqual(r["brand"]["fonts"], {"heading": "Cinzel", "body": "Montserrat"})

    def test_brand_length_applies_when_the_job_keeps_the_default(self):
        kit = json.loads((ROOT / "brand/brand.json").read_text())
        kit["end_card"]["seconds"] = 5
        f = self.root / "kit.json"
        f.write_text(json.dumps(kit))
        job = make_job(self.root, "kit5", {"aspect": "9:16"})
        code, r = prepare(job, "end-card", {"seconds": 4}, SF_BRAND=str(f))  # what the server stores: the default
        self.assertEqual((code, r["duration"]), (0, 5.0), r)
        code, r = prepare(job, "end-card", {"seconds": 3}, SF_BRAND=str(f))
        self.assertEqual(r["duration"], 3.0)

    def test_length_from_seconds(self):
        job = make_job(self.root, "len", {"aspect": "1:1"})
        code, r = prepare(job, "end-card", {"seconds": 3})
        self.assertEqual((code, r["duration"]), (0, 3.0))
        html = (job / "work/tpl/index.html").read_text()
        self.assertIn('data-duration="3"', html)
        self.assertNotIn('data-duration="4"', html)
        self.assertIn('data-width="1080" data-height="1080"', html)
        code, r = prepare(job, "lower-third", {"seconds": 9})
        self.assertEqual(code, 1)
        self.assertIn("between 2 and 6", r["error"])

    def test_overlay_and_clip_rules(self):
        job = make_job(self.root, "ov", {"aspect": "9:16"})
        for extra, needle in ((("--overlay", str(self.root / "x.webm")), "inside the job"),
                              (("--overlay", str(job / "output/x.webm")), "inside the job"),
                              (("--clip", str(job / "work/x.webm")), ".mp4"),
                              (("--overlay", str(job / "work/a.webm"), "--clip", str(job / "work/b.mp4")), "not both")):
            args = [PY, str(ROOT / "tools/render_template.py"), "--template", "lower-third", "--job", str(job),
                    "--props", "{}", *extra]
            p = subprocess.run(args, cwd=str(ROOT), capture_output=True, text=True, env=env())
            self.assertEqual(p.returncode, 1, extra)
            self.assertIn(needle, p.stdout, extra)
        p = subprocess.run([PY, str(ROOT / "tools/render_template.py"), "--template", "magic-school", "--job", str(job),
                            "--props", "{}", "--overlay", str(job / "work/m.webm")], cwd=str(ROOT), capture_output=True,
                           text=True, env=env())
        self.assertIn("brand templates", p.stdout)

    def test_magic_school_is_unchanged_by_the_brand(self):
        job = make_job(self.root, "ms", {"aspect": "9:16"})
        code, r = prepare(job, "magic-school", json.loads((ROOT / "templates/magic-school/props.default.json").read_text()))
        self.assertEqual(code, 0, r)
        self.assertIsNone(r["brand"])
        self.assertNotIn("fonts", r["props"])


class TemplateFilesTest(unittest.TestCase):
    def test_catalogue_entries(self):
        for tid in ("end-card", "lower-third"):
            d = ROOT / "templates" / tid
            tpl = json.loads((d / "template.json").read_text())
            schema = json.loads((d / "props.schema.json").read_text())
            defaults = json.loads((d / "props.default.json").read_text())
            self.assertEqual(tpl["id"], tid)
            self.assertTrue(tpl["brand"])
            self.assertEqual(tpl["safe_zone"], "profile")
            self.assertEqual(set(schema["properties"]), set(defaults))
            for f in tpl["fields"]:
                if f["type"] == "text":
                    self.assertIn("fit", f, f["key"])  # the app's live fit estimate reads it
                    self.assertEqual(f["max"], schema["properties"][f["key"]]["maxLength"])
            self.assertLessEqual(tpl["duration"], 5)
            self.assertTrue((d / "vendor/GSAP-LICENSE.txt").exists())
            html = (d / "index.html").read_text()
            self.assertEqual(html.count('data-duration="4"'), 1)  # only #root: the renderer rewrites it
            self.assertNotIn("Math.random", (d / "src" / f"{tid}.js").read_text())
            self.assertNotIn("Date.now", (d / "src" / f"{tid}.js").read_text())

    def test_zone_check(self):
        with tempfile.TemporaryDirectory() as d:
            for opts, want_warning in (({"platform": "reels"}, False), ({"platform": "reels", "ad": True}, True)):
                job = make_job(Path(d), f"z{int(want_warning)}", {"aspect": "9:16", **opts})
                ms = json.loads((ROOT / "templates/magic-school/template.json").read_text())
                self.assertEqual(ms["safe_zone"], {"top": 0.1, "bottom": 0.22, "left": 0.1, "right": 0.1})
                z = render_template.zone_check(ms, job, {}, "9:16")
                self.assertEqual("warning" in z, want_warning, z)
                ec = json.loads((ROOT / "templates/end-card/template.json").read_text())
                z = render_template.zone_check(ec, job, {}, "9:16")
                self.assertNotIn("warning", z)
                self.assertEqual(z["template_zone"]["follows"], "profile")


@unittest.skipUnless(find_chrome()[0], "headless Chrome / puppeteer-core from the HyperFrames cache not found")
class LayoutInZoneTest(unittest.TestCase):
    """Every laid-out box (text, button, logo ring, strap) sits inside the zone the job's profile gives."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        cls.cases = []
        for tid in ("end-card", "lower-third"):
            for aspect in ("9:16", "16:9", "1:1"):
                for ad in (False, True):
                    for wide in (False, True):
                        if not wide and aspect != "9:16":
                            continue
                        job = make_job(root, f"{tid}-{aspect.replace(':', 'x')}-{int(ad)}-{int(wide)}",
                                       {"aspect": aspect, "platform": "reels", "ad": ad})
                        code, r = prepare(job, tid, WIDE[tid] if wide else {})
                        assert code == 0, r
                        cls.cases.append({"tid": tid, "aspect": aspect, "ad": ad, "wide": wide, "dir": job / "work/tpl"})
        for aspect in ("9:16", "16:9", "1:1"):
            job = make_job(root, f"ms-{aspect.replace(':', 'x')}", {"aspect": aspect})
            code, r = prepare(job, "magic-school", json.loads((ROOT / "templates/magic-school/props.default.json").read_text()))
            assert code == 0, r
            cls.cases.append({"tid": "magic-school", "aspect": aspect, "ad": False, "wide": False, "dir": job / "work/tpl"})
        pup, chrome = find_chrome()
        p = subprocess.run(["node", str(ROOT / "tests/template_layout.mjs"), *[str(c["dir"]) for c in cls.cases]],
                           capture_output=True, text=True, env=env(SF_PUPPETEER=pup, SF_CHROME=chrome), timeout=300)
        assert p.returncode == 0, p.stderr[-2000:]
        for c, res in zip(cls.cases, json.loads(p.stdout)):
            c["res"] = res

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_brand_templates_inside_the_zone(self):
        for c in self.cases:
            if c["tid"] == "magic-school":
                continue
            lay = c["res"]["layout"]
            W, H = lay["size"]
            prof = platforms.get("reels_ad" if c["ad"] else "reels")
            z = prof["safe_zone"]
            self.assertAlmostEqual(lay["zone"]["y1"], H * (1 - z["bottom"]), places=3)
            for b in lay["boxes"]:
                where = f"{c['tid']} {c['aspect']} ad={c['ad']} wide={c['wide']} {b['name']}"
                self.assertGreaterEqual(b["x"], W * z["left"] - 1, where)
                self.assertLessEqual(b["x"] + b["w"], W * (1 - z["right"]) + 1, where)
                self.assertGreaterEqual(b["y"], H * z["top"] - 1, where)
                self.assertLessEqual(b["y"] + b["h"], H * (1 - z["bottom"]) + 1, where)
                if not c["wide"] and "shrunk" in b:
                    self.assertFalse(b["shrunk"], where)
            self.assertTrue(all(f["status"] == "loaded" for f in c["res"]["fonts"]), c["res"]["fonts"])

    def test_cta_is_the_brand_line(self):
        c = next(c for c in self.cases if c["tid"] == "end-card" and not c["wide"])
        cta = next(b for b in c["res"]["layout"]["boxes"] if b["name"] == "cta")
        self.assertEqual(cta["lines"], ["Follow for more"])

    def test_magic_school_text_inside_the_organic_zone(self):
        z = platforms.get("reels")["safe_zone"]
        for c in self.cases:
            if c["tid"] != "magic-school":
                continue
            m = c["res"]["magic"]
            W, H = m["size"]
            for k in ("title", "tagline", "end_line"):
                b = m[k]["box"]
                where = f"magic-school {c['aspect']} {k}"
                self.assertGreaterEqual(b["x"], W * z["left"] - 1, where)
                self.assertLessEqual(b["x"] + b["w"], W * (1 - z["right"]) + 1, where)
                self.assertGreaterEqual(b["y"], H * z["top"] - 1, where)
                self.assertLessEqual(b["y"] + b["h"], H * (1 - z["bottom"]) + 1, where)


if __name__ == "__main__":
    unittest.main()
