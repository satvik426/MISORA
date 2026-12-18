# Shared by start-llm.ps1 and run-misora.ps1: llm/config.json merged with the git-ignored
# llm/config.local.json, plus MISORA_PROVIDER from the environment or the repo's .env.
function Merge-MisoraObject($base, $extra) {
    foreach ($p in $extra.PSObject.Properties) {
        $cur = $base.PSObject.Properties[$p.Name]
        if ($cur -and $cur.Value -is [pscustomobject] -and $p.Value -is [pscustomobject]) {
            Merge-MisoraObject $cur.Value $p.Value
        } elseif ($cur) { $cur.Value = $p.Value }
        else { $base | Add-Member -NotePropertyName $p.Name -NotePropertyValue $p.Value }
    }
}

function Get-MisoraConfig {
    $llmDir = $PSScriptRoot
    $cfg = Get-Content (Join-Path $llmDir 'config.json') -Raw | ConvertFrom-Json
    $local = Join-Path $llmDir 'config.local.json'
    if (Test-Path $local) { Merge-MisoraObject $cfg (Get-Content $local -Raw | ConvertFrom-Json) }

    $provider = $env:MISORA_PROVIDER
    $dotenv = Join-Path (Split-Path $llmDir) '.env'
    if (-not $provider -and (Test-Path $dotenv)) {
        $line = Select-String -Path $dotenv -Pattern '^\s*MISORA_PROVIDER\s*=\s*"?([^"#\s]+)' | Select-Object -First 1
        if ($line) { $provider = $line.Matches[0].Groups[1].Value }
    }
    if (-not $provider) { $provider = $cfg.provider }
    if (-not $provider) { $provider = 'local' }
    $cfg | Add-Member -NotePropertyName effective_provider -NotePropertyValue $provider.ToLower() -Force
    return $cfg
}
