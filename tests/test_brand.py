"""Brand kit (T10): brand/brand.json + tools/brand.py, and make_title.py's brand defaults."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import brand  # noqa: E402

PY = sys.executable
BIN = ROOT / "bin"


def env(**kw):
    e = {**os.environ, **kw}
    if BIN.exists():
        e["PATH"] = f"{BIN}{os.pathsep}{e.get('PATH', '')}"
    return e


def tool(args, **kw):
    p = subprocess.run([PY, *args], cwd=str(ROOT), capture_output=True, text=True, env=env(**kw))
    i = p.stdout.find("{")
    return p.returncode, json.loads(p.stdout[i:]) if i >= 0 else {"raw": p.stdout + p.stderr}


class ShippedKitTest(unittest.TestCase):
    def setUp(self):
        self.raw = json.loads((ROOT / "brand/brand.json").read_text())
        self.b = brand.load(ROOT / "brand/brand.json")

    def test_placeholder_values_are_the_users_magic_intro(self):
        self.assertEqual(self.raw["name"], "StyleForge")
        self.assertEqual(self.raw["tagline"], "Where every edit casts a spell")
        self.assertEqual(self.raw["end_line"], "Follow for more")
        self.assertEqual(self.raw["logo"]["file"], "")
        self.assertEqual(self.raw["intro_max_seconds"], 3)
        self.assertEqual(self.b["colors"]["accent"], "#E8B85A")  # magic-school's accent
        self.assertEqual(self.b["_errors"], [])

    def test_fonts_exist_with_licence_files(self):
        for role in ("heading", "body", "caption"):
            f = self.b["fonts"][role]
            self.assertTrue(Path(f["file"]).is_file(), role)
            lic = Path(f["licence"])
            self.assertTrue(lic.is_file(), role)
            self.assertIn("SIL Open Font License", lic.read_text())

    def test_readme_documents_every_field(self):
        """Every key path in brand.json appears in the README's field table (first column)."""
        readme = (ROOT / "brand/README.md").read_text()
        documented = set()
        for row in re.findall(r"^\| (.+?) \|", readme, re.M):
            toks = re.findall(r"`([^`]+)`", row)
            if not toks:
                continue
            parent = toks[0].rsplit(".", 1)[0] if "." in toks[0] else ""
            documented.add(toks[0])
            for t in toks[1:]:  # "`lower_third.bar` / `accent` / ..." -> lower_third.accent
                documented.add(f"{parent}.{t}" if parent and "." not in t else t)

        def paths(obj, pre=""):  # leaf fields; objects are documented through their fields
            for k, v in obj.items():
                if isinstance(v, dict) and k != "platforms":
                    yield from paths(v, f"{pre}{k}.")
                else:
                    yield f"{pre}{k}"

        documented |= {d.split(".<")[0] for d in documented if ".<" in d}  # platforms.<id> -> platforms
        missing = [p for p in paths(self.raw)
                   if p not in documented and re.sub(r"^fonts\.\w+\.", "fonts.<role>.", p) not in documented]
        self.assertEqual(missing, [], "fields not documented in brand/README.md")

    def test_summary_is_short(self):
        s = brand.summary({**self.b, "placeholder": False})
        self.assertLessEqual(len(s.splitlines()), 10)
        self.assertIn("StyleForge", s)
        self.assertIn("Follow for more", s)

    def test_placeholder_kit_does_not_brand_jobs(self):
        """The shipped kit is a placeholder (Q4): prompts get neutral colours only, no name/CTA/end card."""
        self.assertTrue(self.raw.get("placeholder"), "the committed brand/brand.json is the placeholder kit")
        s = brand.summary(self.b)
        self.assertIn("PLACEHOLDER", s)
        self.assertNotIn("StyleForge", s)
        self.assertNotIn("Follow for more", s)
        self.assertLessEqual(len(s.splitlines()), 10)

    def test_template_props(self):
        ec = brand.template_props(self.b, "end-card")
        self.assertEqual((ec["name"], ec["cta"], ec["accent"], ec["seconds"]), ("StyleForge", "Follow for more", "#E8B85A", 4.0))
        lt = brand.template_props(self.b, "lower-third")
        self.assertEqual(lt["role"], "Where every edit casts a spell")  # no handle yet: the tagline
        self.assertEqual(brand.template_props(None, "end-card"), {})
        ms = brand.template_props(self.b, "magic-school")
        self.assertEqual(ms, {"title": "StyleForge", "tagline": "Where every edit casts a spell",
                              "end_line": "Follow for more", "accent": "#E8B85A"})

    def test_cli(self):
        code, r = tool(["tools/brand.py", "--check"])
        self.assertEqual((code, r["ok"], r["errors"]), (0, True, []))
        code, r = tool(["tools/brand.py"], SF_BRAND="none")
        self.assertEqual((code, r["brand"]), (0, None))
        code, r = tool(["tools/brand.py", "--summary"])
        self.assertIn("PLACEHOLDER", r["summary"])  # the shipped kit is a placeholder (Q4)


class ValidationTest(unittest.TestCase):
    def check(self, patch, platform=None):
        raw = json.loads((ROOT / "brand/brand.json").read_text())
        for k, v in patch.items():
            cur = raw
            keys = k.split(".")
            for kk in keys[:-1]:
                cur = cur[kk]
            cur[keys[-1]] = v
        return brand.validate(raw, platform)

    def test_errors_name_the_field(self):
        cases = {
            "colors.accent": ("gold", "colors.accent"),
            "name": ("", "name is required"),
            "tagline": ("x" * 60, "tagline is 60"),
            "cta.lines": (["y" * 40], "keep CTA lines to 32"),
            "text_style.color": ("nope", "text_style.color"),
            "logo.file": ("brand/logo/missing.png", "logo.file not found"),
            "fonts.body.file": ("brand/fonts/montserrat/OFL.txt", "must be a .ttf or .otf"),
            "end_card.seconds": (9, "end_card.seconds"),
            "intro_max_seconds": ("long", "intro_max_seconds"),
        }
        for field, (value, needle) in cases.items():
            _, errors, _ = self.check({field: value})
            self.assertTrue(any(needle in e for e in errors), f"{field}: {errors}")

    def test_font_without_licence_is_refused(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "workspace" if (ROOT / "workspace").exists() else None) as d:
            f = Path(d) / "Some.ttf"
            shutil.copyfile(ROOT / "brand/fonts/montserrat/Montserrat-Bold.ttf", f)
            _, errors, _ = self.check({"fonts.body": {"family": "X", "file": str(f), "weight": 700}})
            self.assertTrue(any("no licence file" in e for e in errors), errors)
            (Path(d) / "OFL.txt").write_text("SIL Open Font License")
            _, errors, _ = self.check({"fonts.body": {"family": "X", "file": str(f), "weight": 700}})
            self.assertEqual(errors, [])

    def test_colour_roles_and_platform_overrides(self):
        b, errors, _ = self.check({"colors.caption_highlight": "primary",
                                   "platforms": {"tiktok": {"cta": {"default": "Follow for part 2"}, "colors": {"accent": "#FF0050"}}}},
                                  platform="tiktok_ad")
        self.assertEqual(errors, [])
        self.assertEqual(b["colors"]["caption_highlight"], "#13235A")
        self.assertEqual(b["cta"]["resolved"], "Follow for part 2")
        self.assertEqual(b["colors"]["accent"], "#FF0050")
        self.assertEqual(b["end_card"]["cta_text"], "Follow for part 2")
        b2, _, _ = self.check({"platforms": {"tiktok": {"cta": {"default": "x"}}}}, platform="reels")
        self.assertEqual(b2["cta"]["resolved"], "Follow for more")

    def test_no_brand_means_none(self):
        old = os.environ.get("SF_BRAND")
        os.environ["SF_BRAND"] = "none"
        try:
            self.assertIsNone(brand.load())
            self.assertEqual(brand.title_defaults(None), {})
            self.assertEqual(brand.caption_defaults(None), {})
            self.assertEqual(brand.summary(None), "")
        finally:
            if old is None:
                os.environ.pop("SF_BRAND")
            else:
                os.environ["SF_BRAND"] = old

    def test_defaults_for_tools(self):
        b = brand.load(ROOT / "brand/brand.json")
        t = brand.title_defaults(b)
        self.assertEqual((t["color"], t["stroke"], t["box"]), ("#F6E7C6", 6, ""))
        self.assertTrue(t["fontfile"].endswith("Cinzel-VariableFont_wght.ttf"))
        c = brand.caption_defaults(b)
        self.assertEqual((c["font"], c["highlight"], c["primary"], c["uppercase"]), ("Montserrat", "#E8B85A", "#FFFFFF", False))
        self.assertAlmostEqual(c["size"], 64 / 1920, places=4)  # make_captions: fraction of the frame height
        self.assertTrue(c["fontfile"].endswith("Montserrat-Bold.ttf"))


class MakeTitleBrandTest(unittest.TestCase):
    def run_title(self, *extra, **envkw):
        with tempfile.TemporaryDirectory() as d:
            return tool(["tools/make_title.py", "--text", "Hi", "--out", str(Path(d) / "t.webm"), "--width", "200",
                         "--height", "80", "--size", "40", "--duration", "0.4", *extra], **envkw)

    def test_brand_style_by_default(self):
        code, r = self.run_title()
        self.assertEqual(code, 0, r)
        self.assertEqual(r["style"]["color"], "#F6E7C6")
        self.assertEqual(r["style_from"]["fontfile"], "brand")
        self.assertEqual(r["brand"], "StyleForge")

    def test_no_brand_keeps_the_old_defaults(self):
        for kw, extra in (({"SF_BRAND": "none"}, ()), ({}, ("--no-brand",))):
            code, r = self.run_title(*extra, **kw)
            self.assertEqual(code, 0, r)
            self.assertEqual(r["style"], {"color": "#FFFFFF", "stroke": 6, "stroke_color": "#000000", "box": "",
                                          "font": "Sans", "fontfile": ""})

    def test_arguments_win(self):
        code, r = self.run_title("--color", "#FF0000", "--box", "#000000")
        self.assertEqual((r["style"]["color"], r["style"]["box"]), ("#FF0000", "#000000"))
        self.assertEqual(r["style_from"]["color"], "argument")
        self.assertEqual(r["style_from"]["stroke"], "brand")


if __name__ == "__main__":
    unittest.main()
