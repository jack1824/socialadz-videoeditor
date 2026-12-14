# Installed add-ons

These third-party skills and tools are checked into this repo as plain files, with their own licences kept.
To update one, reinstall it from its source with the command shown.

## Project skills (`.claude/skills/`)

| Skills | Source | Version | Reinstall |
|---|---|---|---|
| ffmpeg-usage | ychoi-kr/claude-ffmpeg-skill | see `skills-lock.json` | `npx -y skills add ychoi-kr/claude-ffmpeg-skill -a claude-code --copy -y -s '*'` |
| hyperframes, hyperframes-cli, hyperframes-registry, media-use, reverse-any-video, style-sampling ("Core Skills") | heygen-com/hyperframes | see `skills-lock.json` | `npx -y skills add heygen-com/hyperframes -a claude-code --copy -y -s hyperframes -s hyperframes-cli -s hyperframes-registry -s media-use -s reverse-any-video -s style-sampling` |
| animated-infographic, animation-principles, chart-animation, explainer-video, javascript-animation, lower-thirds, motion-art-direction, remotion-video, repo-launch-video, talking-head-b-roll | iart-ai/motion-skills | see `skills-lock.json` | `npx -y skills add iart-ai/motion-skills -a claude-code --copy -y -s '*'` |
| explainer-default, explainer-engaging, explainer-high-energy, motion-broll, object-separation, sound-effects | Barty-Bart/motion-graphics | see `skills-lock.json` | `npx -y skills add Barty-Bart/motion-graphics -a claude-code --copy -y -s '*'` |
| threejs-* (13 skills) | cloudai-x/threejs-skills | see `skills-lock.json` | `npx -y skills add cloudai-x/threejs-skills -a claude-code --copy -y -s '*'` |
| ghost-editor | kurbaitaev/ghost-editor | `cfb2be63b92446987227d1c49fd9870b512335f4` | `git clone --depth 1 https://github.com/kurbaitaev/ghost-editor .claude/skills/ghost-editor` |

The ghost-editor media library (Mixkit music and sound effects, Fluent emoji) is not committed. Its own `.gitignore` leaves it out
because of the music licence. Download it again with:

```bash
PATH="$PWD/.venv/bin:$PATH" python3 .claude/skills/ghost-editor/scripts/library_restore.py --licensed-only
```

## Vendor (`vendor/`)

| Folder | Source | Version | Notes |
|---|---|---|---|
| claude-shorts | AgriciDaniel/claude-shorts | `a369fad9d84287edbb8fa3ab515f268e770f683b` | Run `bash setup.sh` (venv at `~/.shorts-skill`, Remotion `npm install`), then `bash install.sh` (copies the skill to `~/.claude/skills/shorts`). |
| awesome-claude-video-skills | zhuyansen/awesome-claude-video-skills | `478b123b2908d98086586feef6aaf72a75bbe355` | Reference list only, nothing to install. |
| user-skills/ffmpeg-skill | npm `ffmpeg-skill` (kajisho5/ffmpeg-skill) | 4.40.16 | A copy of `~/.claude/skills/ffmpeg-skill`. Reinstall with `npx -y ffmpeg-skill@4.40.16`. |
| user-skills/shorts | claude-shorts `install.sh` | same as claude-shorts | A copy of `~/.claude/skills/shorts`. |

`vendor/user-skills/` holds copies only. Claude Code loads these two skills from `~/.claude/skills`, not from here.

## Python packages added to `.venv` beyond `requirements.txt`

`google-genai` and `openai-whisper`, which ghost-editor needs. For ghost-editor's `python3` to find them, start StyleForge with the venv activated (see the start commands below).

## Start

```bash
cd ~/Desktop/videoedit/styleforge
source .venv/bin/activate
./scripts/start.sh            # http://127.0.0.1:4777
```
