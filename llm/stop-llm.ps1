# Stops the llama-server started by start-llm.ps1 (by its saved PID only).
$pidFile = Join-Path $PSScriptRoot 'llama-server.pid'
if (-not (Test-Path $pidFile)) { Write-Host 'Not running (no PID file).'; exit 0 }
$p = Get-Process -Id (Get-Content $pidFile) -ErrorAction SilentlyContinue
if ($p -and $p.ProcessName -eq 'llama-server') { Stop-Process -Id $p.Id -Force; Write-Host "Stopped PID $($p.Id)." }
else { Write-Host 'Not running.' }
Remove-Item $pidFile -ErrorAction SilentlyContinue
