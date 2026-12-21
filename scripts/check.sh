#!/usr/bin/env bash
# Run the repo's own fast checks (no Claude calls, no renders): node syntax, node unit tests, Python unit tests, doctor.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[ -x "$ROOT/bin/ffmpeg" ] && export PATH="$ROOT/bin:$PATH"
PY="${SF_PY:-$ROOT/.venv/bin/python}"
fail=0

# Disk guard (after a runaway FFmpeg graph filled the disk on 2026-12-16): refuse to start below SF_MIN_FREE_GB
# (default 10) and abort the whole run if free space drops below it while tests render.
MIN_FREE_GB="${SF_MIN_FREE_GB:-10}"
free_gb() { df -Pk "$ROOT" | awk 'NR==2 {printf "%d", $4 / 1048576}'; }
if [ "$(free_gb)" -lt "$MIN_FREE_GB" ]; then
  echo "ABORT: only $(free_gb) GB free on the disk (need ${MIN_FREE_GB} GB). Free space first."; exit 3
fi
MAIN_PID=$$
(
  while sleep 2; do
    if [ "$(free_gb)" -lt "$MIN_FREE_GB" ]; then
      echo "ABORT: free disk space fell below ${MIN_FREE_GB} GB during the checks; stopping." >&2
      pkill -TERM -P "$MAIN_PID" 2>/dev/null; pkill -TERM -f "$ROOT/.venv/bin/python -m unittest" 2>/dev/null
      pkill -TERM -f "ffmpeg .*zz-test-" 2>/dev/null; kill -TERM "$MAIN_PID" 2>/dev/null; exit 0
    fi
    kill -0 "$MAIN_PID" 2>/dev/null || exit 0
  done
) &
WATCHDOG=$!
trap 'kill $WATCHDOG 2>/dev/null' EXIT
echo "== node --check"
for f in orchestrator/*.mjs ui/*.js; do node --check "$f" || { echo "FAIL syntax $f"; fail=1; }; done
echo "== node tests"
for f in orchestrator/*.test.mjs orchestrator/tests/*.test.mjs; do
  [ -e "$f" ] || continue
  log="${TMPDIR:-/tmp}/sf_check_$(basename "$f" .mjs).log"
  node --test "$f" >"$log" 2>&1 && echo "ok $f" || { echo "FAIL $f (full log: $log)"; grep -A25 "^not ok" "$log" | head -60; fail=1; }
done
echo "== python tests"
"$PY" -m unittest discover -s tests -p 'test_*.py' -q || fail=1
echo "== python compile"
"$PY" -m py_compile tools/*.py evals/*.py || fail=1
echo "== doctor"
(cd orchestrator && node doctor.mjs >/tmp/sf_doctor.log 2>&1) && echo "doctor ok" || { echo "doctor reported problems:"; tail -20 /tmp/sf_doctor.log; }
exit $fail
