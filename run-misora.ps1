# Starts the local LLM (if needed) and the MISORA app, then opens the chat page.
$ErrorActionPreference = 'Stop'
if (-not $env:DO_NOT_TRACK) { $env:DO_NOT_TRACK = '1' }
. (Join-Path $PSScriptRoot 'llm\config.ps1')
$cfg = Get-MisoraConfig
if ($cfg.effective_provider -eq 'local') { & (Join-Path $PSScriptRoot 'llm\start-llm.ps1') }
else { Write-Host "Provider '$($cfg.effective_provider)': not starting the local model." }
$port = if ($env:MISORA_PORT) { $env:MISORA_PORT } else { '8765' }
Start-Process "http://127.0.0.1:$port/"
& (Join-Path $PSScriptRoot '.venv\Scripts\python.exe') -m misora
