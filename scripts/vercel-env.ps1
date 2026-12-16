# Pushes production environment variables to the linked Vercel project.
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

Write-Host "Copying settings from .env:"
foreach ($n in 'OPENROUTER_API_KEY', 'OPENROUTER_BASE_URL', 'OPENROUTER_MODEL', 'OPENROUTER_FALLBACK_MODELS', 'OPENROUTER_REASONING_TOKENS') {
  Set-VercelVar $n $envFile[$n]
}

Write-Host "Generating SESSION_SECRET:"
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
Set-VercelVar 'SESSION_SECRET' ([Convert]::ToBase64String($bytes))

Write-Host ""
$secure = Read-Host "Choose the sign-in password everyone will use (hidden as you type)" -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
if ($plain.Length -lt 6) { Write-Host "Password too short (min 6). Re-run this script." -ForegroundColor Red; return }
Set-VercelVar 'DEMO_PASSWORD' $plain
$plain = $null

Write-Host ""
Write-Host "Production variables now on Vercel:"
npx --yes vercel@latest env ls production
Write-Host "ENV-DONE"
