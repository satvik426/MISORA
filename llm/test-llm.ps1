# Sends "hi" to the local llama-server and prints the reply and speed.
$cfg  = Get-Content (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
$body = @{ model = $cfg.model_alias; messages = @(@{ role = 'user'; content = 'hi' }); max_tokens = 128 } | ConvertTo-Json -Depth 5
$r = Invoke-RestMethod "$($cfg.base_url)/chat/completions" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 300
$m = $r.choices[0].message
Write-Host "Reply: $($m.content)"
if ($m.reasoning_content) { Write-Host "WARNING: reasoning_content present (thinking is ON)" } else { Write-Host 'Thinking: off (no reasoning_content)' }
if ($r.timings) {
    Write-Host ("Prompt: {0} tok @ {1:N1} tok/s | Gen: {2} tok @ {3:N1} tok/s" -f `
        $r.timings.prompt_n, $r.timings.prompt_per_second, $r.timings.predicted_n, $r.timings.predicted_per_second)
}
