$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or (Test-Path "$env:LOCALAPPDATA\LifeApp")) {
  throw 'Only run on the clean disposable Windows update runner.'
}
$file = Join-Path $PSScriptRoot '../../apps/server/src/host/windows/windows-recovery.ts'
$text = Get-Content -Raw -LiteralPath $file
if (!$text.Contains('const recoveryProven = false;')) { throw 'Expected a gated production build' }
Set-Content -LiteralPath $file -Value $text.Replace('const recoveryProven = false;', 'const recoveryProven = true;') -Encoding utf8
