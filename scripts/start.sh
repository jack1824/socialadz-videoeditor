#!/usr/bin/env bash
# Start the local StyleForge UI + orchestrator (binds to 127.0.0.1 only).
cd "$(dirname "$0")/../orchestrator"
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
