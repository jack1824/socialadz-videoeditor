#!/usr/bin/env bash
# Run the repo's own fast checks (no Claude calls, no renders): node syntax, node unit tests, Python unit tests, doctor.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[ -x "$ROOT/bin/ffmpeg" ] && export PATH="$ROOT/bin:$PATH"
PY="${SF_PY:-$ROOT/.venv/bin/python}"
fail=0
echo "== node --check"
for f in orchestrator/*.mjs ui/*.js; do node --check "$f" || { echo "FAIL syntax $f"; fail=1; }; done
echo "== node tests"
for f in orchestrator/*.test.mjs orchestrator/tests/*.test.mjs; do
  [ -e "$f" ] || continue
  node --test "$f" >/tmp/sf_node_test.log 2>&1 && echo "ok $f" || { echo "FAIL $f"; tail -30 /tmp/sf_node_test.log; fail=1; }
done
echo "== python tests"
"$PY" -m unittest discover -s tests -p 'test_*.py' -q || fail=1
echo "== python compile"
"$PY" -m py_compile tools/*.py evals/*.py || fail=1
echo "== doctor"
(cd orchestrator && node doctor.mjs >/tmp/sf_doctor.log 2>&1) && echo "doctor ok" || { echo "doctor reported problems:"; tail -20 /tmp/sf_doctor.log; }
exit $fail
