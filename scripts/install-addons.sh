#!/usr/bin/env bash
# Install third-party Claude Code video skills/tools into this project.
#
#   ./scripts/install-addons.sh                 # interactive menu
#   ./scripts/install-addons.sh recommended     # core + hyperframes + motion + threejs
#   ./scripts/install-addons.sh all
#   ./scripts/install-addons.sh core motion ghost-editor   # pick groups
#
# Skills go to ./.claude/skills (project) so StyleForge's agents can use them; a few tools install globally
# (~/.claude/skills) because that's how their authors ship them: ffmpeg-skill, claude-shorts and ghost-editor
# (whose scripts only work from ~/.claude/skills/ghost-editor). Repos that are apps or research code are cloned
# into ./vendor/ and never run automatically beyond their documented setup.
# Third-party skills run code on your machine: skim each repo's SKILL.md / scripts before first use.
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
mkdir -p .claude/skills vendor

bold() { printf "\n\033[1m%s\033[0m\n" "$*"; }
warn() { printf "\033[33m! %s\033[0m\n" "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
VPY=".venv/bin/python"; [ -x "$VPY" ] || VPY=".venv/Scripts/python.exe"; [ -x "$VPY" ] || VPY="python3"
skills_add() { npx -y skills add "$1" -a claude-code "${@:2}" || warn "skills add $1 failed - see the repo README"; }
clone() { # clone URL DEST
  if [ -d "$2/.git" ]; then git -C "$2" pull --ff-only || true; else git clone --depth 1 "$1" "$2"; fi
}
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

g_core() {
  bold "core: yt-dlp, FFmpeg skills"
  "$VPY" -m pip install -U yt-dlp                                   # yt-dlp/yt-dlp (reference links)
  npx -y ffmpeg-skill || warn "ffmpeg-skill failed"                 # kajisho5/ffmpeg-skill -> ~/.claude/skills/ffmpeg-skill (41 self-checking tools + MCP)
  skills_add ychoi-kr/claude-ffmpeg-skill                           # 'ffmpeg-usage' recipes (post listed it as ychol-kr)
}
g_whisper() {
  bold "whisper: openai/whisper (optional - StyleForge already uses faster-whisper)"
  warn "openai-whisper pulls in PyTorch (~2 GB)."
  "$VPY" -m pip install -U openai-whisper
}
g_hyperframes() {
  bold "hyperframes: heygen-com/hyperframes (HTML/CSS/JS -> MP4 motion graphics)"
  [ "$(node_major)" -ge 22 ] || warn "HyperFrames needs Node.js 22.19+ (you have $(node -v 2>/dev/null))."
  skills_add heygen-com/hyperframes                                 # pick "Core Skills" in the picker
}
g_motion() {
  bold "motion: iart-ai/motion-skills, Barty-Bart/motion-graphics, Motion Video Director"
  skills_add iart-ai/motion-skills
  skills_add Barty-Bart/motion-graphics
  warn "Motion-graphics-skill (post: mattypark/…, now Miftahul-Islam-Efaz/…) states 'All rights reserved' - personal use only."
  skills_add Miftahul-Islam-Efaz/Motion-graphics-skill
}
g_threejs() {
  bold "threejs: cloudai-x/threejs-skills (13 three.js skills)"
  skills_add cloudai-x/threejs-skills
}
g_ghost() {
  bold "ghost-editor: kurbaitaev/ghost-editor (talking-head -> finished reel, 19 styles; Mac-first)"
  # Global on purpose: its SKILL.md and face-tracking scripts hardcode ~/.claude/skills/ghost-editor.
  local GE="$HOME/.claude/skills/ghost-editor"
  mkdir -p "$HOME/.claude/skills"
  if [ -e "$GE" ] && [ ! -d "$GE/.git" ]; then
    echo "  already installed at $GE (not a git checkout) - leaving it as is"
  else
    clone https://github.com/kurbaitaev/ghost-editor "$GE"
  fi
  [ -d "$ROOT/.claude/skills/ghost-editor" ] && warn "an older project copy exists at .claude/skills/ghost-editor - remove it so the skill isn't listed twice"
  [ -f "$GE/scripts/doctor.sh" ] && PATH="$ROOT/bin:$ROOT/.venv/bin:$PATH" bash "$GE/scripts/doctor.sh" || true
  echo "  Next: follow $GE/docs/INSTALL.md (media: library_restore.py --licensed-only; Gemini key optional)."
}
g_shorts() {
  bold "claude-shorts: AgriciDaniel/claude-shorts (long video -> shorts with animated captions)"
  clone https://github.com/AgriciDaniel/claude-shorts.git "$ROOT/vendor/claude-shorts"
  ( cd "$ROOT/vendor/claude-shorts" && bash setup.sh && bash install.sh ) || warn "claude-shorts setup failed (Windows: run inside WSL 2)"
}
g_awesome() {
  bold "awesome: zhuyansen/awesome-claude-video-skills (catalogue of ~300 video skills, for browsing)"
  clone https://github.com/zhuyansen/awesome-claude-video-skills.git "$ROOT/vendor/awesome-claude-video-skills"
}
g_motionclone() {
  bold "motionclone: Bujiazi/MotionClone (ICLR 2025 research code - motion transfer for video GENERATION)"
  warn "Needs an NVIDIA GPU, conda and ~10 GB of models (SD1.5, AnimateDiff, SparseCtrl). It does not edit footage."
  clone https://github.com/Bujiazi/MotionClone.git "$ROOT/vendor/MotionClone"
  echo "  Next: cd vendor/MotionClone && conda env create -f environment.yaml && conda activate motionclone, then download the models listed in its README."
}
g_openchatcut() {
  bold "openchatcut: 0xsline/OpenChatCut (separate local NLE app with multi-track timeline + agent; AGPL-3.0)"
  [ "$(node_major)" -ge 24 ] || warn "OpenChatCut expects Node.js 24.x."
  clone https://github.com/0xsline/OpenChatCut.git "$ROOT/vendor/OpenChatCut"
  echo "  Run: cd vendor/OpenChatCut && npm install && cp .env.example .env.local && npm run dev   (http://localhost:5199)"
}

GROUPS=(core hyperframes motion threejs ghost-editor claude-shorts awesome whisper motionclone openchatcut)
run_group() {
  case "$1" in
    core) g_core ;; whisper) g_whisper ;; hyperframes) g_hyperframes ;; motion) g_motion ;; threejs) g_threejs ;;
    ghost-editor) g_ghost ;; claude-shorts) g_shorts ;; awesome) g_awesome ;; motionclone) g_motionclone ;; openchatcut) g_openchatcut ;;
    recommended) g_core; g_hyperframes; g_motion; g_threejs ;;
    all) for g in "${GROUPS[@]}"; do run_group "$g"; done ;;
    *) warn "unknown group '$1' (choose: recommended all ${GROUPS[*]})" ;;
  esac
}

have npx || { echo "Node.js/npx is required (see scripts/setup.sh)."; exit 1; }
have git || { echo "git is required."; exit 1; }

if [ $# -eq 0 ]; then
  echo "Which add-ons? (space-separated; Enter = recommended)"
  echo "  recommended | all | ${GROUPS[*]}"
  read -r -p "> " choice
  set -- ${choice:-recommended}
fi
for g in "$@"; do run_group "$g"; done

bold "Installed project skills:"
ls -1 .claude/skills
echo
echo "Restart Claude Code (or the StyleForge server) so new skills load. The addon-router skill tells the agents when to use each one."
