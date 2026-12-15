"""tools/jsonq.py: read-only JSON query helper (T02)."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import jsonq  # noqa: E402

PLAN = {
    "output": {"path": "output/final.mp4", "width": 1080},
    "clips": [{"src": "input/a.mp4", "in": 0, "out": 1.5}, {"src": "input/b.mp4", "in": 2, "out": 3}, {"src": "input/c.mp4", "in": 1, "out": 2}],
    "captions": {"enabled": True, "style": {"font": "Montserrat"}},
}


class JsonqTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.file = os.path.join(self.dir, "edit_plan.json")
        with open(self.file, "w") as f:
            json.dump(PLAN, f)
        self.before = os.listdir(self.dir)

    def tearDown(self):
        # read-only: nothing new appeared next to the file
        self.assertEqual(sorted(os.listdir(self.dir)), sorted(self.before))
        os.remove(self.file)
        os.rmdir(self.dir)

    def run_q(self, *args, stdin=None):
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "jsonq.py"), *args], capture_output=True, text=True, input=stdin)
        return r.returncode, r.stdout.strip()

    def test_paths(self):
        p = jsonq.parse_path
        self.assertEqual(p("clips[0].src"), ["clips", 0, "src"])
        self.assertEqual(p("clips.0.src"), ["clips", 0, "src"])
        self.assertEqual(p("clips[*].in"), ["clips", "*", "in"])
        self.assertEqual(p(""), [])
        self.assertEqual(jsonq.select(PLAN, p("clips[*].src")), ["input/a.mp4", "input/b.mp4", "input/c.mp4"])
        self.assertEqual(jsonq.select(PLAN, p("clips[-1].src")), "input/c.mp4")
        self.assertEqual(len(jsonq.select(PLAN, p("clips[1:3]"))), 2)

    def test_cli(self):
        self.assertEqual(self.run_q(self.file, "clips", "--len"), (0, "3"))
        self.assertEqual(self.run_q(self.file, "captions.style.font", "--raw"), (0, "Montserrat"))
        self.assertEqual(self.run_q(self.file, "clips[*].out", "--compact"), (0, "[1.5,3,2]"))
        code, out = self.run_q(self.file, "", "--keys", "--compact")
        self.assertEqual(json.loads(out), ["output", "clips", "captions"])
        self.assertEqual(self.run_q("-", "a", stdin='{"a": 1}'), (0, "1"))

    def test_errors(self):
        code, out = self.run_q(self.file, "clips[9]")
        self.assertEqual(code, 1)
        self.assertIn("out of range", json.loads(out)["error"])
        code, out = self.run_q(self.file, "nope")
        self.assertEqual(code, 1)
        self.assertIn("keys: output, clips, captions", json.loads(out)["error"])
        code, out = self.run_q(os.path.join(self.dir, "missing.json"))
        self.assertEqual(code, 1)


if __name__ == "__main__":
    unittest.main()
