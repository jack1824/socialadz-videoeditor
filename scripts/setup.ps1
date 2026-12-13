# StyleForge setup for Windows (PowerShell). Run:  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

function Have($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Step($t) { Write-Host "`n$t" -ForegroundColor Cyan }

Step "1/5  Checking system tools"
$winget = Have "winget"
if (-not (Have "node")) {
  if ($winget) { winget install -e --id OpenJS.NodeJS.LTS } else { throw "Install Node.js 18+ from https://nodejs.org" }
}
if (-not (Have "ffmpeg")) {
  if ($winget) { winget install -e --id Gyan.FFmpeg } else { throw "Install FFmpeg (full build) from https://www.gyan.dev/ffmpeg/builds/" }
}
$py = $null
foreach ($c in @("py", "python", "python3")) {
  if (Have $c) { & $c -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" 2>$null; if ($LASTEXITCODE -eq 0) { $py = $c; break } }
}
if (-not $py) {
  if ($winget) { winget install -e --id Python.Python.3.12; $py = "py" } else { throw "Install Python 3.10+ from https://www.python.org/downloads/" }
}
Write-Host "If winget just installed something, close and reopen PowerShell, then run this script again." -ForegroundColor Yellow

Step "2/5  Python environment (.venv) + packages"
if (-not (Test-Path ".venv")) { & $py -m venv .venv }
& .\.venv\Scripts\python.exe -m pip install --upgrade pip -q
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt

Step "3/5  Orchestrator (Node) packages"
Push-Location orchestrator; npm install --no-fund --no-audit; Pop-Location

Step "4/5  Claude Code"
if (-not (Have "claude")) { npm install -g @anthropic-ai/claude-code }
Write-Host "If you have never logged in: run 'claude' once in this folder and sign in (or set ANTHROPIC_API_KEY)."

Step "5/5  Checking everything"
Push-Location orchestrator; node doctor.mjs; Pop-Location
New-Item -ItemType Directory -Force -Path workspace\jobs, styles | Out-Null
Write-Host "`nDone. Start with:  powershell -File scripts\start.ps1   then open http://127.0.0.1:4777" -ForegroundColor Green
