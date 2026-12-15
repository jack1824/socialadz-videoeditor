"""photo_style.py remove_bg (T12): an explicit, permissively licensed rembg model, never rembg's default.

rembg is optional and not installed in the project venv, so a stand-in `rembg` package (new_session + remove) is put
on PYTHONPATH; it records which model the tool asked for.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import photo_style  # noqa: E402

FAKE_REMBG = '''
import json, os
from PIL import Image
CALLS = os.environ.get("FAKE_REMBG_LOG")

def _log(entry):
    if CALLS:
        with open(CALLS, "a") as f:
            f.write(json.dumps(entry) + "\\n")

class Session:
    def __init__(self, name):
        self.model_name = name

def new_session(model_name="u2net", *a, **k):
    _log({"new_session": model_name})
    return Session(model_name)

def remove(data, session=None, **k):
    _log({"remove": getattr(session, "model_name", None)})
    if session is None:
        raise RuntimeError("remove() called without an explicit session (rembg would use its default model)")
    return data.convert("RGBA")
'''


class PhotoBgTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        pkg = os.path.join(self.tmp, "fake", "rembg")
        os.makedirs(pkg)
        with open(os.path.join(pkg, "__init__.py"), "w") as f:
            f.write(FAKE_REMBG)
        self.log = os.path.join(self.tmp, "rembg_calls.jsonl")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
        sys.modules.pop("rembg", None)
        photo_style._bg_sessions.clear()

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log) as f:
            return [json.loads(line) for line in f]

    def test_model_choice(self):
        self.assertEqual(photo_style.bg_model_name({}), "isnet-general-use")
        self.assertEqual(photo_style.bg_model_name({"remove_bg_model": "birefnet-general-lite"}), "birefnet-general-lite")
        for bad in ("bria-rmbg", "birefnet-general", "anything"):
            with self.assertRaises(ValueError):
                photo_style.bg_model_name({"remove_bg_model": bad})
        self.assertNotIn("bria-rmbg", photo_style.BG_MODELS)

    def test_remove_background_uses_an_explicit_session(self):
        sys.path.insert(0, os.path.join(self.tmp, "fake"))
        os.environ["FAKE_REMBG_LOG"] = self.log
        try:
            sys.modules.pop("rembg", None)
            img = np.zeros((8, 8, 3), np.uint8)
            out = photo_style.remove_background(img, "isnet-general-use")
            photo_style.remove_background(img, "isnet-general-use")  # session is reused
            self.assertEqual(out.mode, "RGBA")
            self.assertEqual(self.calls(), [{"new_session": "isnet-general-use"}, {"remove": "isnet-general-use"}, {"remove": "isnet-general-use"}])
        finally:
            sys.path.remove(os.path.join(self.tmp, "fake"))
            os.environ.pop("FAKE_REMBG_LOG", None)

    def test_photo_job_with_remove_bg_names_the_model(self):
        env = dict(os.environ, PYTHONPATH=os.path.join(self.tmp, "fake"), FAKE_REMBG_LOG=self.log)
        if shutil.which("ffmpeg") is None and os.path.exists(os.path.join(ROOT, "bin", "ffmpeg")):
            env["PATH"] = os.path.join(ROOT, "bin") + os.pathsep + env.get("PATH", "")
        if shutil.which("ffmpeg", path=env.get("PATH")) is None:
            self.skipTest("ffmpeg not on PATH (photo_style.py checks for it)")
        job = os.path.join(self.tmp, "zz-test-photo")
        os.makedirs(os.path.join(job, "input"))
        os.makedirs(os.path.join(job, "plan"))
        import cv2

        cv2.imwrite(os.path.join(job, "input", "a.jpg"), np.full((40, 30, 3), 128, np.uint8))
        with open(os.path.join(job, "plan", "photo_plan.json"), "w") as f:
            json.dump({"global": {"remove_bg": True, "crop": "original"}}, f)
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "photo_style.py"), "--job", job], capture_output=True, text=True, env=env)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        res = json.loads(r.stdout[r.stdout.index("{"):])
        self.assertEqual(res["remove_bg_model"], "isnet-general-use")
        self.assertIn("remove_bg: rembg model isnet-general-use", r.stderr)
        self.assertTrue(os.path.exists(os.path.join(job, "output", "a_styled.png")))
        self.assertEqual(self.calls()[0], {"new_session": "isnet-general-use"})
        self.assertTrue(all(c.get("remove", "isnet-general-use") == "isnet-general-use" for c in self.calls()))

        # a non-permissive model is refused before anything runs
        with open(os.path.join(job, "plan", "photo_plan.json"), "w") as f:
            json.dump({"global": {"remove_bg": True, "remove_bg_model": "bria-rmbg"}}, f)
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "photo_style.py"), "--job", job], capture_output=True, text=True, env=env)
        self.assertEqual(r.returncode, 1)
        self.assertIn("not allowed", json.loads(r.stdout)["error"])


if __name__ == "__main__":
    unittest.main()
