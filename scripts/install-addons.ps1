# Install third-party Claude Code video skills/tools (Windows PowerShell).
#   powershell -ExecutionPolicy Bypass -File scripts\install-addons.ps1 recommended
#   powershell -ExecutionPolicy Bypass -File scripts\install-addons.ps1 core motion ghost-editor
# Groups: recommended all core hyperframes motion threejs ghost-editor claude-shorts awesome whisper motionclone openchatcut
param([string[]]$Groups)
Set-Location (Join-Path $PSScriptRoot "..")
$Root = (Get-Location).Path
New-Item -ItemType Directory -Force -Path .claude\skills, vendor | Out-Null
$py = if (Test-Path .venv\Scripts\python.exe) { ".venv\Scripts\python.exe" } else { "py" }
function Warn($m) { Write-Host "! $m" -ForegroundColor Yellow }
function Title($m) { Write-Host "`n$m" -ForegroundColor Cyan }
function SkillsAdd($repo) { npx -y skills add $repo -a claude-code; if ($LASTEXITCODE) { Warn "skills add $repo failed" } }
function Clone($url, $dest) { if (Test-Path "$dest\.git") { git -C $dest pull --ff-only } else { git clone --depth 1 $url $dest } }
function NodeMajor { try { [int](node -p "process.versions.node.split('.')[0]") } catch { 0 } }

$all = "core","hyperframes","motion","threejs","ghost-editor","claude-shorts","awesome","whisper","motionclone","openchatcut"
function Run($g) {
  switch ($g) {
    "core" { Title "core"; & $py -m pip install -U yt-dlp; npx -y ffmpeg-skill; SkillsAdd "ychoi-kr/claude-ffmpeg-skill" }
    "whisper" { Title "whisper (pulls PyTorch ~2 GB)"; & $py -m pip install -U openai-whisper }
    "hyperframes" { Title "hyperframes"; if ((NodeMajor) -lt 22) { Warn "HyperFrames needs Node 22.19+" }; SkillsAdd "heygen-com/hyperframes" }
    "motion" { Title "motion"; SkillsAdd "iart-ai/motion-skills"; SkillsAdd "Barty-Bart/motion-graphics"; Warn "Motion-graphics-skill is 'All rights reserved' - personal use"; SkillsAdd "Miftahul-Islam-Efaz/Motion-graphics-skill" }
    "threejs" { Title "threejs"; SkillsAdd "cloudai-x/threejs-skills" }
    "ghost-editor" {
      # Global on purpose: its SKILL.md and face-tracking scripts hardcode ~/.claude/skills/ghost-editor.
      Title "ghost-editor (Mac-first; Windows is a community port)"
      $ge = Join-Path $HOME ".claude\skills\ghost-editor"
      New-Item -ItemType Directory -Force -Path (Join-Path $HOME ".claude\skills") | Out-Null
      if ((Test-Path $ge) -and -not (Test-Path "$ge\.git")) { Write-Host "  already installed at $ge (not a git checkout) - leaving it as is" }
      else { Clone "https://github.com/kurbaitaev/ghost-editor" $ge }
      if (Test-Path "$Root\.claude\skills\ghost-editor") { Warn "an older project copy exists at .claude\skills\ghost-editor - remove it so the skill isn't listed twice" }
      Write-Host "Next: follow $ge\docs\INSTALL.md (run its scripts from Git Bash)."
    }
    "claude-shorts" { Title "claude-shorts"; Warn "claude-shorts needs bash/FFmpeg - on Windows run it inside WSL 2:"; Write-Host "  wsl git clone https://github.com/AgriciDaniel/claude-shorts.git; cd claude-shorts; bash setup.sh; bash install.sh" }
    "awesome" { Title "awesome list"; Clone "https://github.com/zhuyansen/awesome-claude-video-skills.git" "$Root\vendor\awesome-claude-video-skills" }
    "motionclone" { Title "MotionClone (GPU research code)"; Warn "Needs NVIDIA GPU + conda + ~10 GB models"; Clone "https://github.com/Bujiazi/MotionClone.git" "$Root\vendor\MotionClone" }
    "openchatcut" { Title "OpenChatCut (AGPL-3.0, Node 24)"; Clone "https://github.com/0xsline/OpenChatCut.git" "$Root\vendor\OpenChatCut"; Write-Host "Run: cd vendor\OpenChatCut; npm install; copy .env.example .env.local; npm run dev" }
    "recommended" { Run "core"; Run "hyperframes"; Run "motion"; Run "threejs" }
    "all" { $all | ForEach-Object { Run $_ } }
    default { Warn "unknown group $g" }
  }
}
if (-not $Groups -or $Groups.Count -eq 0) {
  Write-Host "Groups: recommended all $($all -join ' ')"
  $c = Read-Host "Which add-ons? (Enter = recommended)"
  $Groups = if ($c) { $c -split '\s+' } else { @("recommended") }
}
$Groups | ForEach-Object { Run $_ }
Write-Host "`nRestart Claude Code / StyleForge so new skills load." -ForegroundColor Green
