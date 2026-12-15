# Installed add-ons

These third-party skills and tools are checked into this repo as plain files, with their own licences kept.
To update one, reinstall it from its source with the command shown.

## Project skills (`.claude/skills/`)

All of these stay on disk for interactive sessions. Job sessions load only the few their stage needs
(`orchestrator/stages.mjs`; HyperFrames, lower-thirds and animation-principles are the add-ons among them).

| Skills | Source | Version | Reinstall |
|---|---|---|---|
| ffmpeg-usage | ychoi-kr/claude-ffmpeg-skill | see `skills-lock.json` | `npx -y skills add ychoi-kr/claude-ffmpeg-skill -a claude-code --copy -y -s '*'` |
| hyperframes, hyperframes-cli, hyperframes-registry, media-use, reverse-any-video, style-sampling ("Core Skills") | heygen-com/hyperframes | see `skills-lock.json` | `npx -y skills add heygen-com/hyperframes -a claude-code --copy -y -s hyperframes -s hyperframes-cli -s hyperframes-registry -s media-use -s reverse-any-video -s style-sampling` |
| animated-infographic, animation-principles, chart-animation, explainer-video, javascript-animation, lower-thirds, motion-art-direction, remotion-video (Remotion needs macOS 15: kept on disk, unusable on this Mac, never loaded in job sessions), repo-launch-video, talking-head-b-roll | iart-ai/motion-skills | see `skills-lock.json` | `npx -y skills add iart-ai/motion-skills -a claude-code --copy -y -s '*'` |
| explainer-default, explainer-engaging, explainer-high-energy, motion-broll, object-separation, sound-effects | Barty-Bart/motion-graphics | see `skills-lock.json` | `npx -y skills add Barty-Bart/motion-graphics -a claude-code --copy -y -s '*'` |
| threejs-* (13 skills) | cloudai-x/threejs-skills | see `skills-lock.json` | `npx -y skills add cloudai-x/threejs-skills -a claude-code --copy -y -s '*'` |

## ghost-editor (`~/.claude/skills/ghost-editor`, repo copy in `vendor/ghost-editor`)

Source: kurbaitaev/ghost-editor, commit `cfb2be63b92446987227d1c49fd9870b512335f4`.

It has to live in `~/.claude/skills/ghost-editor`: its `SKILL.md` and its face-tracking scripts hardcode that path.
`vendor/ghost-editor` is a copy for this repo only, and Claude Code does not load it. To install it on another Mac:

```bash
cp -R vendor/ghost-editor ~/.claude/skills/ghost-editor      # or: git clone --depth 1 https://github.com/kurbaitaev/ghost-editor ~/.claude/skills/ghost-editor
PATH="$PWD/bin:$PWD/.venv/bin:$PATH" python3 ~/.claude/skills/ghost-editor/scripts/library_restore.py --licensed-only
PATH="$PWD/bin:$PWD/.venv/bin:$PATH" bash ~/.claude/skills/ghost-editor/scripts/doctor.sh
```

The media library (Mixkit music and sound effects, Fluent emoji) is not committed. ghost-editor's own `.gitignore` leaves it
out because of the music licence, and `library_restore.py --licensed-only` downloads it again. The optional
`GEMINI_API_KEY` goes in `~/.claude/skills/ghost-editor/.env`.

## FFmpeg (`bin/`, not committed)

Homebrew's `ffmpeg` has no `drawtext` or `ass`, and `ffmpeg-full` must be compiled, which needs newer Command Line Tools than this
Mac has. StyleForge therefore uses Martin Riedl's prebuilt static macOS arm64 **release** build (FFmpeg 9.1, needs macOS 12+,
links only system libraries). It has all of xfade, lut3d, ass, drawtext, sidechaincompress, loudnorm, libx264, libvpx-vp9 and aac.

1. Open https://ffmpeg.martin-riedl.de and find **macOS (Apple Silicon/arm64) → Release** (not Snapshot). The build used here is
   `https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/` (`ffmpeg.zip`, `ffprobe.zip` and their `.sha256` files).
2. Download and verify:
   ```bash
   B=https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1
   for f in ffmpeg.zip ffmpeg.zip.sha256 ffprobe.zip ffprobe.zip.sha256; do curl -fLO "$B/$f"; done
   shasum -a 256 ffmpeg.zip ffprobe.zip     # must match the .sha256 files
   # ffmpeg.zip   1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1
   # ffprobe.zip  6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd
   ```
3. Install into `bin/`:
   ```bash
   mkdir -p bin && unzip -o ffmpeg.zip -d bin && unzip -o ffprobe.zip -d bin
   chmod +x bin/ffmpeg bin/ffprobe && xattr -d com.apple.quarantine bin/ffmpeg bin/ffprobe 2>/dev/null
   ```
4. Put it first on PATH. `scripts/start.sh` already prepends `bin/`; for terminals, `~/.zshrc` has:
   `export PATH="$HOME/Desktop/videoedit/styleforge/bin:$PATH"`. Homebrew's ffmpeg stays installed behind it.
5. Check: `ffmpeg -hide_banner -filters | grep -E " (xfade|lut3d|ass|drawtext|sidechaincompress|loudnorm) "` lists all 6.

Fallback without compiling: `brew install micromamba && micromamba create -y -p ./.ffmpeg-env -c conda-forge ffmpeg`, then symlink
`.ffmpeg-env/bin/ffmpeg` and `ffprobe` into `bin/`.

## Vendor (`vendor/`)

| Folder | Source | Version | Notes |
|---|---|---|---|
| claude-shorts | AgriciDaniel/claude-shorts | `a369fad9d84287edbb8fa3ab515f268e770f683b` | Run `bash setup.sh` (venv at `~/.shorts-skill`, Remotion `npm install`), then `bash install.sh` (copies the skill to `~/.claude/skills/shorts`). |
| awesome-claude-video-skills | zhuyansen/awesome-claude-video-skills | `478b123b2908d98086586feef6aaf72a75bbe355` | Reference list only, nothing to install. |
| user-skills/ffmpeg-skill | npm `ffmpeg-skill` (kajisho5/ffmpeg-skill) | 4.40.16 | A copy of `~/.claude/skills/ffmpeg-skill`. Reinstall with `npx -y ffmpeg-skill@4.40.16`. |
| user-skills/shorts | claude-shorts `install.sh` | same as claude-shorts | A copy of `~/.claude/skills/shorts`. |
| ghost-editor | kurbaitaev/ghost-editor | `cfb2be6` | A copy of `~/.claude/skills/ghost-editor` without media (see above). |

`vendor/user-skills/` and `vendor/ghost-editor/` hold copies only. Claude Code loads those skills from `~/.claude/skills`, not from here.

## Python pins

This Mac runs macOS 14.0 and cannot compile, so `requirements.txt` keeps every package on versions with macOS 14.0
arm64 wheels: upper bounds on numpy, opencv (5.1+ wheels need macOS 15), pillow, librosa, soundfile, scenedetect, and exact
pins for faster-whisper 1.2.1, ctranslate2 4.9.3 and onnxruntime 1.32.0 (the tested set; torch 2.15.0 is noted as optional).
`av<19`: PyAV 19 removed the `metadata_errors` argument of `av.open()`, which faster-whisper 1.2.1 still passes, so
automatic captions failed with a `TypeError`. Check a fresh install without installing anything:
`.venv/bin/python -m pip install -r requirements.txt --dry-run --ignore-installed --only-binary=:all: --platform macosx_14_0_arm64 --python-version 3.12 --target /tmp/sf-dry`.

rembg (optional, photo background removal) is not in `requirements.txt`. `tools/photo_style.py` always passes an explicit
model with a commercial-use licence (default `isnet-general-use`, Apache-2.0; `remove_bg_model` in the photo plan picks
another from its `BG_MODELS` list) and never rembg's default model, which needs a paid licence for commercial use.

## Python packages added to `.venv` beyond `requirements.txt`

`google-genai` and `openai-whisper`, which ghost-editor needs. For ghost-editor's `python3` to find them, start StyleForge with the venv activated (see the start commands below).

## Start

```bash
cd ~/Desktop/videoedit/styleforge
source .venv/bin/activate
./scripts/start.sh            # http://127.0.0.1:4777
```
