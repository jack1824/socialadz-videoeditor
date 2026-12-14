#!/usr/bin/env bash
# Start the local StyleForge UI + orchestrator (binds to 127.0.0.1 only).
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# Prefer the bundled FFmpeg (with drawtext/ass) in ./bin over any system ffmpeg.
[ -x "$ROOT/bin/ffmpeg" ] && export PATH="$ROOT/bin:$PATH"
cd "$ROOT/orchestrator"
URL="http://127.0.0.1:${SF_PORT:-4777}"
(
  sleep 2
  case "$(uname -s)" in
    Darwin) open "$URL" ;;
    Linux) command -v xdg-open >/dev/null && xdg-open "$URL" ;;
    MINGW*|MSYS*|CYGWIN*) start "$URL" ;;
  esac
) >/dev/null 2>&1 &
exec node server.mjs
