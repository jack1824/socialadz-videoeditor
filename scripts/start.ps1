# Start the local StyleForge UI + orchestrator (127.0.0.1 only).
Set-Location (Join-Path $PSScriptRoot "..\orchestrator")
$port = if ($env:SF_PORT) { $env:SF_PORT } else { 4777 }
Start-Job { Start-Sleep 2; Start-Process "http://127.0.0.1:$using:port" } | Out-Null
node server.mjs
