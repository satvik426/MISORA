# Builds dist\MISORA\MISORA.exe: the code with PyInstaller, then copies the local model,
# llama.cpp, the voice models and the web files next to it. Run .\setup.ps1 first.
# Your .env, config.local.json, persona.local.md and chat memory are never copied in.
#   .\packaging\build.ps1            everything, ready to run offline
#   .\packaging\build.ps1 -Release   no model inside (MISORA.exe downloads it on first run),
#                                     zipped into dist\MISORA-windows-x64.zip for a GitHub release
param([switch]$Release)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$py   = Join-Path $root '.venv\Scripts\python.exe'
$dist = Join-Path $root 'dist'
$app  = Join-Path $dist 'MISORA'
$int  = Join-Path $app '_internal'

Push-Location $PSScriptRoot
try {
    # PyInstaller logs to stderr; Windows PowerShell would treat that as an error under 'Stop'.
    $ErrorActionPreference = 'Continue'
    & $py -m PyInstaller misora.spec --noconfirm --log-level WARN --distpath $dist --workpath (Join-Path $root '.cache\pyi-build') 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($code -ne 0) { throw "PyInstaller failed ($code)" }
} finally { Pop-Location }

function Copy-Tree($from, $to) {
    robocopy (Join-Path $root $from) (Join-Path $int $to) /E /NFL /NDL /NJH /NJS /NP /XD __pycache__ | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copy failed: $from" }
}
Copy-Tree 'web' 'web'
Copy-Tree 'static' 'static'
Copy-Tree 'voice\models' 'voice\models'
Copy-Tree 'llm\bin' 'llm\bin'
if (-not $Release) { Copy-Tree 'llm\models' 'llm\models' }
foreach ($f in 'llm\config.json', 'persona.md', 'LICENSE', 'README.md') {
    Copy-Item (Join-Path $root $f) (Join-Path $int $f) -Force
}
Copy-Item (Join-Path $root 'LICENSE') (Join-Path $app 'LICENSE.txt') -Force
& $py (Join-Path $PSScriptRoot 'notices.py') $app
if ($LASTEXITCODE -ne 0) { throw 'Collecting licence notices failed' }
$size = (Get-ChildItem $app -Recurse | Measure-Object Length -Sum).Sum / 1GB
Write-Host ("Built {0}\MISORA.exe ({1:N1} GB)" -f $app, $size)
if ($Release) {
    $zip = Join-Path $dist 'MISORA-windows-x64.zip'
    if (Test-Path $zip) { Remove-Item $zip }
    tar -a -c -f $zip -C $dist MISORA
    if ($LASTEXITCODE -ne 0) { throw 'zip failed' }
    Write-Host ("Zipped {0} ({1:N2} GB)" -f $zip, ((Get-Item $zip).Length / 1GB))
}
exit 0
