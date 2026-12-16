# Copies the Gemini settings from .env to the linked Vercel project (production).
# Values are piped to the CLI and never printed.
$ErrorActionPreference = 'Continue'
$project = 'C:\Users\User\Downloads\Profile Agent'
Set-Location $project

function Set-VercelVar([string]$name, [string]$value) {
  if ([string]::IsNullOrEmpty($value)) { Write-Host "  skip $name (empty)"; return }
  npx --yes vercel@latest env rm $name production --yes *> $null
  $value | npx --yes vercel@latest env add $name production *> $null
  if ($LASTEXITCODE -eq 0) { Write-Host "  set  $name" } else { Write-Host "  FAILED $name" -ForegroundColor Red }
}

$envFile = @{}
Get-Content (Join-Path $project '.env') | ForEach-Object {
  if ($_ -match '^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$') { $envFile[$matches[1]] = $matches[2].Trim().Trim('"') }
}

Write-Host "Copying Gemini settings from .env:"
foreach ($n in 'GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_FALLBACK_MODELS', 'GEMINI_REASONING') {
  Set-VercelVar $n $envFile[$n]
}
Write-Host "GEMINI-DONE"
