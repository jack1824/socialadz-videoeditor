"""The FFmpeg guard (tools/common.py run_ff / popen_ff): argv rewriting, timeouts, output caps, and a lint that keeps
every ffmpeg/ffprobe call in tools/, tests/ and evals/ going through it. Background: on 2026-12-16 a test's graph
(amix -> apad -> atrim) never ended and wrote a 17.5 GB WAV until the disk was full."""
import ast
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
sys.path.insert(0, str(TOOLS))
import common  # noqa: E402
from common import FFmpegTimeout, check_ff_popen, ff_guard_args, ff_outputs, ff_timeout, popen_ff, run_ff  # noqa: E402

if (ROOT / "bin" / "ffmpeg").exists():
    os.environ["PATH"] = str(ROOT / "bin") + os.pathsep + os.environ.get("PATH", "")
HAVE_FFMPEG = shutil.which("ffmpeg") is not None
FS = str(common.FF_MAX_BYTES_DEFAULT)
CLEAN_ENV = {k: v for k, v in os.environ.items() if not k.startswith(("SF_FFMPEG_", "SF_FFPROBE_"))}


class ArgvRewriteTest(unittest.TestCase):
    def setUp(self):
        p = mock.patch.dict(os.environ, CLEAN_ENV, clear=True)
        p.start()
        self.addCleanup(p.stop)

    def g(self, *argv, **kw):
        return ff_guard_args(list(argv), **kw)

    def test_plain_output_gets_both_caps(self):
        self.assertEqual(self.g("ffmpeg", "-y", "-v", "error", "-i", "a.mp4", "-c:v", "libx264", "out.mp4"),
                         ["ffmpeg", "-y", "-v", "error", "-i", "a.mp4", "-c:v", "libx264", "-t", "3600", "-fs", FS,
                          "out.mp4"])

    def test_output_duration_is_kept(self):
        for opt in (["-t", "4.5"], ["-to", "9"], ["-frames:v", "1"], ["-vframes", "1"], ["-frames", "10"],
                    ["-aframes", "3"]):
            out = self.g("ffmpeg", "-i", "a.mp4", *opt, "o.mkv")
            self.assertEqual(out, ["ffmpeg", "-i", "a.mp4", *opt, "-fs", FS, "o.mkv"], opt)

    def test_input_duration_does_not_count(self):
        # -t before -i limits the input; the output still gets its own cap
        out = self.g("ffmpeg", "-f", "lavfi", "-t", "2", "-i", "anullsrc", "-c:a", "pcm_s16le", "o.wav")
        self.assertEqual(out[-6:], ["pcm_s16le", "-t", "3600", "-fs", FS, "o.wav"])

    def test_shortest_alone_is_not_a_limit(self):
        out = self.g("ffmpeg", "-i", "a", "-i", "b", "-shortest", "o.mp4")
        self.assertEqual(out, ["ffmpeg", "-i", "a", "-i", "b", "-shortest", "-t", "3600", "-fs", FS, "o.mp4"])

    def test_null_output(self):
        out = self.g("ffmpeg", "-hide_banner", "-nostats", "-i", "a", "-vn", "-af", "ebur128", "-f", "null", "-")
        self.assertEqual(out[-5:], ["-f", "null", "-t", "3600", "-"])  # time cap, no -fs: null writes nothing
        out = self.g("ffmpeg", "-i", "a", "-f", "null", "-t", "3", os.devnull)
        self.assertEqual(out[-1:], [os.devnull])
        self.assertNotIn("-fs", out)

    def test_pipe_output_is_capped(self):
        out = self.g("ffmpeg", "-v", "error", "-i", "a", "-ac", "1", "-f", "f32le", "-")
        self.assertEqual(out[-5:], ["-t", "3600", "-fs", FS, "-"])

    def test_image_outputs(self):
        out = self.g("ffmpeg", "-y", "-ss", "1", "-i", "v.mp4", "-frames:v", "1", "-q:v", "2", "cover.jpg")
        self.assertEqual(out[-3:], ["-fs", FS, "cover.jpg"])
        out = self.g("ffmpeg", "-y", "-i", "in.png", "-vf", "lut3d=file='x.cube'", "out.png")
        self.assertEqual(out[-5:], ["-t", "3600", "-fs", FS, "out.png"])
        out = self.g("ffmpeg", "-i", "v.mp4", "-vf", "fps=1", "f_%04d.jpg")
        self.assertEqual(out[-5:], ["-t", "3600", "-fs", FS, "f_%04d.jpg"])

    def test_multiple_outputs_each_capped(self):
        out = self.g("ffmpeg", "-y", "-i", "a", "-filter_complex", "[0:a]asplit[x][y]",
                     "-map", "[x]", "-t", "5", "-f", "f32le", "x.f32",
                     "-map", "[y]", "-f", "f32le", "y.f32")
        self.assertEqual(out, ["ffmpeg", "-y", "-i", "a", "-filter_complex", "[0:a]asplit[x][y]",
                               "-map", "[x]", "-t", "5", "-f", "f32le", "-fs", FS, "x.f32",
                               "-map", "[y]", "-f", "f32le", "-t", "3600", "-fs", FS, "y.f32"])
        self.assertEqual(len(ff_outputs(out)), 2)

    def test_existing_fs_and_negative_values(self):
        out = self.g("ffmpeg", "-i", "a", "-map_metadata", "-1", "-fs", "1000", "-itsoffset", "-0.5", "o.wav")
        self.assertEqual(out, ["ffmpeg", "-i", "a", "-map_metadata", "-1", "-fs", "1000", "-itsoffset", "-0.5",
                               "-t", "3600", "o.wav"])

    def test_flags_do_not_swallow_the_filename(self):
        out = self.g("ffmpeg", "-y", "-i", "a", "-an", "-copyts", "-noautorotate", "-vn", "o.mp4")
        self.assertEqual(out[-5:], ["-t", "3600", "-fs", FS, "o.mp4"])

    def test_caller_and_env_limits(self):
        out = self.g("ffmpeg", "-i", "a", "o.mp4", max_seconds=12.5, max_bytes=1000)
        self.assertEqual(out[-5:], ["-t", "12.5", "-fs", "1000", "o.mp4"])
        with mock.patch.dict(os.environ, {"SF_FFMPEG_MAX_SECONDS": "60", "SF_FFMPEG_MAX_BYTES": "5000"}):
            self.assertEqual(self.g("ffmpeg", "-i", "a", "o.mp4")[-5:], ["-t", "60", "-fs", "5000", "o.mp4"])

    def test_ffprobe_and_others_unchanged(self):
        argv = ["ffprobe", "-v", "error", "-show_format", "x.mp4"]
        self.assertEqual(ff_guard_args(argv), argv)
        self.assertEqual(ff_guard_args(["/opt/bin/ffprobe", "x"]), ["/opt/bin/ffprobe", "x"])
        self.assertEqual(ff_guard_args(["git", "status"]), ["git", "status"])
        self.assertEqual(self.g("/x/bin/ffmpeg", "-i", "a", "o.wav")[-5:], ["-t", "3600", "-fs", FS, "o.wav"])
        with self.assertRaises(ValueError):
            run_ff(["git", "status"])

    def test_no_output_no_change(self):
        self.assertEqual(self.g("ffmpeg", "-hide_banner", "-version"), ["ffmpeg", "-hide_banner", "-version"])

    def test_timeouts(self):
        self.assertEqual(ff_timeout(["ffmpeg"]), 1800)
        self.assertEqual(ff_timeout(["ffmpeg"], max_seconds=300), 6000)  # 20 x a known length when longer
        self.assertEqual(ff_timeout(["ffprobe"]), 120)
        self.assertEqual(ff_timeout(["ffmpeg"], timeout=7), 7)
        with mock.patch.dict(os.environ, {"SF_FFMPEG_TIMEOUT": "42", "SF_FFPROBE_TIMEOUT": "9"}):
            self.assertEqual(ff_timeout(["ffmpeg"], max_seconds=300), 42)
            self.assertEqual(ff_timeout(["ffprobe"]), 9)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class TimeoutTest(unittest.TestCase):
    ENDLESS = ["ffmpeg", "-v", "error", "-re", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-f", "null", "-"]

    def test_run_ff_kills_and_raises(self):
        t0 = time.time()
        with mock.patch.dict(os.environ, {"SF_FFMPEG_TIMEOUT": "1"}):
            with self.assertRaises(FFmpegTimeout) as cm:
                run_ff(self.ENDLESS, capture_output=True)
        self.assertLess(time.time() - t0, 10)
        self.assertIn("SF_FFMPEG_TIMEOUT", str(cm.exception))

    def test_run_dies_cleanly(self):
        buf = io.StringIO()
        with mock.patch.dict(os.environ, {"SF_FFMPEG_TIMEOUT": "1"}), contextlib.redirect_stdout(buf):
            with self.assertRaises(SystemExit):
                common.run(self.ENDLESS)
        msg = json.loads(buf.getvalue())
        self.assertFalse(msg["ok"])
        self.assertIn("limit", msg["error"])

    def test_popen_ff_timer(self):
        p = popen_ff(self.ENDLESS, timeout=1, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        p.wait(timeout=15)
        with self.assertRaises(FFmpegTimeout):
            check_ff_popen(p)
        q = popen_ff(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc", "-t", "0.1", "-f", "null", "-"],
                     timeout=30, stdout=subprocess.DEVNULL)
        q.wait(timeout=15)
        check_ff_popen(q)  # finished in time: no error, timer stopped
        self.assertFalse(q.ff_timed_out)

    def test_tool_reports_json_not_traceback(self):
        code = ("import sys; sys.path.insert(0, %r); from common import run_ff; run_ff(%r)" % (str(TOOLS), self.ENDLESS))
        p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=30,
                           env={**os.environ, "SF_FFMPEG_TIMEOUT": "1"})
        self.assertEqual(p.returncode, 1)
        self.assertFalse(json.loads(p.stdout)["ok"])
        self.assertNotIn("Traceback", p.stderr)


@unittest.skipUnless(HAVE_FFMPEG, "ffmpeg not on PATH")
class RunawayTest(unittest.TestCase):
    """Graphs with no end stop at the cap and leave a small file."""

    def setUp(self):
        self.td = Path(tempfile.mkdtemp(prefix="zz-test-ffguard-"))
        self.addCleanup(shutil.rmtree, self.td, True)

    def test_amix_apad_runaway_stops_at_time_cap(self):
        out = self.td / "runaway.wav"
        # amix (duration=longest, one input endless) -> apad: never ends; the old disk-filler had this shape
        graph = "[0:a][1:a]amix=inputs=2:normalize=0:duration=longest,apad[o]"
        with mock.patch.dict(os.environ, {"SF_FFMPEG_MAX_SECONDS": "2"}):
            p = run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=0.5:sample_rate=48000",
                        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-filter_complex", graph, "-map", "[o]",
                        "-c:a", "pcm_s16le", str(out)], capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        size = out.stat().st_size
        self.assertLess(size, 48000 * 2 * 2.5)  # about 2 s of 16-bit mono
        self.assertGreater(size, 48000 * 2 * 1.5)

    def test_apad_runaway_stops_at_size_cap(self):
        out = self.td / "runaway2.wav"
        p = run_ff(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "sine=d=0.2:sample_rate=48000", "-af", "apad",
                    "-ac", "2", "-c:a", "pcm_s16le", str(out)], max_seconds=100000, max_bytes=2_000_000,
                   capture_output=True, text=True, timeout=60)  # 100000 s of this would be 19 GB
        self.assertEqual(p.returncode, 0, p.stderr)
        # -fs stops within a few hundred KB of the cap (FFmpeg 9.1 overshoots by about 150-230 KB: queued packets)
        self.assertLess(out.stat().st_size, 2_600_000)
        self.assertGreater(out.stat().st_size, 1_900_000)

    def test_normal_output_unchanged(self):
        a, b = self.td / "a.mp4", self.td / "b.mp4"
        args = ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x120:r=30:d=1", "-f", "lavfi", "-i",
                "sine=d=1", "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"]
        subprocess.run(["ffmpeg", *args, str(a)], check=True)  # noqa: FFGUARD (the unguarded reference)
        run_ff(["ffmpeg", *args, str(b)], check=True)
        self.assertEqual(a.read_bytes(), b.read_bytes())


# ---------------------------------------------------------------- lint: no unguarded ffmpeg/ffprobe calls
SUBPROCESS_FUNCS = {"run", "Popen", "call", "check_call", "check_output", "getoutput", "getstatusoutput"}
OS_FUNCS = {"system", "popen", "execv", "execvp", "execl", "execlp", "spawnv", "spawnvp", "spawnl", "spawnlp"}
FF_TEXT = re.compile(r"ff(mpeg|probe)", re.I)
FF_SHELL = re.compile(r"^\s*(\S*/)?ff(mpeg|probe)(\.exe)?(\s|$)")


def _assignments(tree: ast.AST) -> dict:
    """{scope node: {name: [value exprs]}} for the module and every function (=, +=, annotated =)."""
    scopes: dict = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            table = scopes.setdefault(node, {})
            todo = list(node.body) if isinstance(node.body, list) else [node.body]
            while todo:  # this scope's own statements: not the bodies of functions defined inside it
                n = todo.pop()
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                    continue
                if isinstance(n, ast.Assign):
                    for t in n.targets:
                        if isinstance(t, ast.Name):
                            table.setdefault(t.id, []).append(n.value)
                elif isinstance(n, (ast.AugAssign, ast.AnnAssign)) and isinstance(n.target, ast.Name) and n.value:
                    table.setdefault(n.target.id, []).append(n.value)
                todo.extend(ast.iter_child_nodes(n))
    return scopes


def _ff_head(e: ast.AST) -> bool:
    """The first argv element names ffmpeg/ffprobe: "ffmpeg", FFMPEG, str(ROOT / "bin" / "ffprobe"), ..."""
    if isinstance(e, ast.Constant) and isinstance(e.value, str):
        return bool(FF_SHELL.match(e.value))
    return bool(FF_TEXT.search(ast.unparse(e)))


def _is_ff(e: ast.AST, names: list, depth: int = 0) -> bool:
    if depth > 6 or e is None:
        return False
    if isinstance(e, (ast.List, ast.Tuple)):
        if not e.elts:
            return False
        first = e.elts[0]
        if isinstance(first, ast.Starred):
            return _is_ff(first.value, names, depth + 1)
        return _ff_head(first) or (isinstance(first, ast.Name) and _name_is_ff(first.id, names, depth, head=True))
    if isinstance(e, ast.Constant) and isinstance(e.value, str):
        return bool(FF_SHELL.match(e.value))
    if isinstance(e, ast.JoinedStr):
        return bool(FF_SHELL.match(ast.unparse(e)[2:]))
    if isinstance(e, ast.BinOp):
        return _is_ff(e.left, names, depth + 1)
    if isinstance(e, ast.Name):
        return _name_is_ff(e.id, names, depth)
    return False


def _name_is_ff(name: str, names: list, depth: int, head: bool = False) -> bool:
    if head and FF_TEXT.search(name):
        return True
    for table in names:
        for v in table.get(name, []):
            if (_ff_head(v) if head else _is_ff(v, names, depth + 1)):
                return True
    return False


def unguarded_calls(source: str, filename: str = "<src>") -> list[str]:
    """file:line of subprocess/os calls whose argv starts with ffmpeg/ffprobe (literal, bin path, FFMPEG-style
    constant, or a local list built that way) instead of going through common.run/run_ff/popen_ff."""
    tree = ast.parse(source, filename)
    scopes = _assignments(tree)
    lines = source.splitlines()
    found = []

    def visit(node, chain):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            chain = [scopes.get(node, {})] + chain
        if isinstance(node, ast.Call):
            f = node.func
            mod = f.value.id if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) else None
            attr = f.attr if isinstance(f, ast.Attribute) else (f.id if isinstance(f, ast.Name) else None)
            hit = (mod == "subprocess" and attr in SUBPROCESS_FUNCS) or (mod == "os" and attr in OS_FUNCS) or \
                  (mod is None and attr == "Popen")
            if hit:
                arg = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg == "args"), None)
                if _is_ff(arg, chain) and "noqa: FFGUARD" not in lines[node.lineno - 1]:
                    found.append(f"{filename}:{node.lineno}")
        for child in ast.iter_child_nodes(node):
            visit(child, chain)

    visit(tree, [scopes.get(tree, {})])
    return found


PLANTED = '''
import os, subprocess
from subprocess import Popen
FFMPEG = "/x/bin/ffmpeg"
def a():
    subprocess.run(["ffmpeg", "-i", "a", "b.mp4"])
def b(x):
    cmd = [FFMPEG, "-i", x]
    cmd += ["out.mp4"]
    return subprocess.Popen(cmd, stdout=subprocess.PIPE)
def c():
    os.system("ffmpeg -i a b.mp4")
def d(root):
    return subprocess.check_output([str(root / "bin" / "ffprobe"), "x"])
def e():
    base = ["ffmpeg", "-y"]
    p = subprocess.run(base + ["-i", "a", "o.wav"], capture_output=True)
def f():
    Popen(args=["ffprobe", "x"])
def ok_calls(run_ff, sys):
    run_ff(["ffmpeg", "-i", "a", "o.mp4"])
    subprocess.run([sys.executable, "tools/render_edl.py", "--stage", "ffmpeg"])
    subprocess.run(["git", "status"])
    cmd = [sys.executable, "ffmpeg_helper.py"]
    subprocess.run(cmd)
'''


class LintTest(unittest.TestCase):
    def test_lint_catches_planted_calls(self):
        found = unguarded_calls(PLANTED, "planted.py")
        self.assertEqual([int(x.split(":")[1]) for x in found], [6, 10, 12, 14, 17, 19], found)

    def test_repo_has_no_unguarded_calls(self):
        files = sorted([*TOOLS.glob("*.py"), *(ROOT / "tests").glob("*.py"), *(ROOT / "evals").glob("*.py")])
        self.assertGreater(len(files), 40)
        bad = []
        for f in files:
            bad += unguarded_calls(f.read_text(), str(f.relative_to(ROOT)))
        self.assertEqual(bad, [], "ffmpeg/ffprobe calls that bypass the guard (use common.run, run_ff or popen_ff)")


if __name__ == "__main__":
    unittest.main()
