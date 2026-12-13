#!/usr/bin/env bash
# StyleForge setup for macOS, Linux, WSL and Git Bash on Windows.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

say() { printf "\n\033[1m%s\033[0m\n" "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

say "1/5  Checking system tools"
missing=()
have node    || missing+=("Node.js 18+ (https://nodejs.org or: brew install node / sudo apt install nodejs npm)")
have ffmpeg  || missing+=("FFmpeg 6+ (brew install ffmpeg / sudo apt install ffmpeg / winget install Gyan.FFmpeg)")
PY=""
for c in python3 python py; do
  if have "$c" && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' 2>/dev/null; then PY="$c"; break; fi
done
[ -n "$PY" ] || missing+=("Python 3.10+ (https://www.python.org/downloads/ or: brew install python@3.12)")
if [ ${#missing[@]} -gt 0 ]; then
  echo "Install these first, then run this script again:"; printf '  - %s\n' "${missing[@]}"; exit 1
fi
echo "node $(node -v), $($PY --version), $(ffmpeg -version | head -1 | cut -d' ' -f1-3)"

say "2/5  Python environment (.venv) + packages"
[ -d .venv ] || "$PY" -m venv .venv
if [ -x .venv/bin/python ]; then VPY=.venv/bin/python; else VPY=.venv/Scripts/python.exe; fi
"$VPY" -m pip install --upgrade pip -q
"$VPY" -m pip install -r requirements.txt

say "3/5  Orchestrator (Node) packages"
(cd orchestrator && npm install --no-fund --no-audit)

say "4/5  Claude Code"
if ! have claude; then
  echo "Installing Claude Code CLI (npm -g)…"
  npm install -g @anthropic-ai/claude-code || echo "Could not install globally - see https://docs.claude.com/en/docs/claude-code"
fi
echo "If you have never logged in: run 'claude' once in this folder and sign in with your Claude account (or set ANTHROPIC_API_KEY)."

say "5/5  Checking everything"
(cd orchestrator && node doctor.mjs) || true
mkdir -p workspace/jobs styles
echo
echo "Done. Start the app with:  ./scripts/start.sh   (then open http://127.0.0.1:4777)"
