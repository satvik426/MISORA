# Starts llama-server for MISORA using settings from config.json (same folder).
$ErrorActionPreference = 'Stop'
if (-not $env:DO_NOT_TRACK) { $env:DO_NOT_TRACK = '1' }  # privacy default, inherited by llama-server
$here = $PSScriptRoot
. (Join-Path $here 'config.ps1')
$cfg  = Get-MisoraConfig
$exe  = Join-Path $here $cfg.server_exe
$gguf = Join-Path $here $cfg.model_path
$pidFile = Join-Path $here 'llama-server.pid'
$log  = Join-Path $here 'logs\llama-server.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null

if (Test-Path $pidFile) {
    $old = Get-Process -Id (Get-Content $pidFile) -ErrorAction SilentlyContinue
    if ($old -and $old.ProcessName -eq 'llama-server') { Write-Host "Already running (PID $($old.Id))."; exit 0 }
}
foreach ($p in @($exe, $gguf)) { if (-not (Test-Path $p)) { throw "Missing: $p" } }

$thinking = if ($cfg.thinking) { 'true' } else { 'false' }
# Quotes are escaped for the Windows command-line parser so llama-server receives valid JSON.
$argLine = @(
    "-m `"$gguf`"", "--alias $($cfg.model_alias)",
    "-ngl $($cfg.n_gpu_layers)", "-c $($cfg.ctx)", "-fa on", "--jinja",
    "--cache-type-k q8_0", "--cache-type-v q8_0",
    "--host $($cfg.host)", "--port $($cfg.port)",
    "--chat-template-kwargs `"{\`"enable_thinking\`":$thinking}`""
) -join ' '

$proc = Start-Process -FilePath $exe -ArgumentList $argLine -WindowStyle Hidden -PassThru `
    -RedirectStandardError $log -RedirectStandardOutput "$log.out"
$proc.Id | Set-Content $pidFile

$url = "http://$($cfg.host):$($cfg.port)/health"
for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 500
    if ($proc.HasExited) { throw "llama-server exited (code $($proc.ExitCode)). See $log" }
    try { if ((Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) {
        Write-Host "llama-server ready on port $($cfg.port) (PID $($proc.Id), ctx $($cfg.ctx))."; exit 0 } } catch {}
}
throw "llama-server did not become ready in 60 s. See $log"
