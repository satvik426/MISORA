# One-time setup: Python environment, llama.cpp, the local model and the voice models.
#   .\setup.ps1          NVIDIA GPU (CUDA 12)
#   .\setup.ps1 -Cpu     no NVIDIA GPU (slower replies)
# Everything is downloaded into this folder. Files that are already there are skipped.
param([switch]$Cpu)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is much faster without the progress bar
$root = $PSScriptRoot

$llamaTag = 'b13171'
$llamaBase = "https://github.com/ggml-org/llama.cpp/releases/download/$llamaTag"
$gguf = 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf'
$kokoro = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0'

function Get-File($url, $dest) {
    if (Test-Path $dest) { Write-Host "  have $(Split-Path $dest -Leaf)"; return }
    New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
    Write-Host "  downloading $(Split-Path $dest -Leaf)"
    Invoke-WebRequest $url -OutFile "$dest.part" -UseBasicParsing
    Move-Item "$dest.part" $dest
}

Write-Host 'Python environment'
$py = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { python -m venv (Join-Path $root '.venv') }
& $py -m pip install --disable-pip-version-check -q -r (Join-Path $root 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'pip install failed' }

Write-Host 'llama.cpp'
$bin = Join-Path $root 'llm\bin'
$dl = Join-Path $root 'llm\downloads'
$zips = if ($Cpu) { @("llama-$llamaTag-bin-win-cpu-x64.zip") }
        else { @("llama-$llamaTag-bin-win-cuda-12.4-x64.zip", 'cudart-llama-bin-win-cuda-12.4-x64.zip') }
foreach ($z in $zips) { Get-File "$llamaBase/$z" (Join-Path $dl $z) }
if (-not (Test-Path (Join-Path $bin 'llama-server.exe'))) {
    foreach ($z in $zips) { Expand-Archive (Join-Path $dl $z) $bin -Force }
}

Write-Host 'Local model (Qwen3.5 4B, about 2.7 GB)'
Get-File $gguf (Join-Path $root 'llm\models\Qwen3.5-4B-Q4_K_M.gguf')

Write-Host 'Voice (Kokoro, about 120 MB; speech recognition downloads on first use)'
foreach ($f in 'kokoro-v1.0.int8.onnx', 'voices-v1.0.bin') { Get-File "$kokoro/$f" (Join-Path $root "voice\models\$f") }

if (Test-Path (Join-Path $root '.git')) { git -C $root config core.hooksPath .githooks }
Write-Host "`nDone. Start MISORA with .\run-misora.ps1"
