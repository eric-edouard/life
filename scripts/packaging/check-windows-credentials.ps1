# Disposable Windows runner only. No Life settings, existing credentials or user interaction.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This trial requires a disposable hosted runner.'
}
Add-Type -AssemblyName System.Security
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$root = Join-Path $env:RUNNER_TEMP ([Guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory -Path $root
$active = Join-Path $root 'active'
$next = Join-Path $root 'next'
$prior = Join-Path $root 'prior'
$reader = Join-Path $root 'read.ps1'
try {
    # Give the fresh process a synthetic digest, never the clear bytes or a fallback.
    @'
param($Root)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
try {
    $cipher = [IO.File]::ReadAllBytes((Join-Path $Root 'active'))
    $clear = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, 'CurrentUser')
    $actual = [Security.Cryptography.SHA256]::Create().ComputeHash($clear)
    if ([Convert]::ToBase64String($actual) -ne [IO.File]::ReadAllText((Join-Path $Root 'digest'))) { exit 2 }
} catch { exit 3 }
exit 0
'@ | Set-Content -LiteralPath $reader
    function Assert-Restart([byte[]]$Expected, [int]$ExitCode = 0) {
        $digest = [Security.Cryptography.SHA256]::Create().ComputeHash($Expected)
        [IO.File]::WriteAllText((Join-Path $root 'digest'), [Convert]::ToBase64String($digest))
        & "$PSHOME\powershell.exe" -NoProfile -NonInteractive -File $reader $root
        if ($LASTEXITCODE -ne $ExitCode) { throw "Unexpected restart result $LASTEXITCODE" }
    }
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $first = New-Object byte[] 32
    $second = New-Object byte[] 32
    $rng.GetBytes($first)
    $rng.GetBytes($second)
    [IO.File]::WriteAllBytes($active, [Security.Cryptography.ProtectedData]::Protect($first, $null, $scope))
    Assert-Restart $first
    [IO.File]::WriteAllBytes($next, [Security.Cryptography.ProtectedData]::Protect($second, $null, $scope))
    Assert-Restart $first # interruption before commit
    [IO.File]::Replace($next, $active, $prior)
    Assert-Restart $second
    [IO.File]::WriteAllBytes($active, [byte[]](1, 2, 3))
    Assert-Restart $second 3
    [IO.File]::Delete($active)
    Assert-Restart $second 3
    if ([IO.File]::Exists($active)) { throw 'A missing value was regenerated' }
    [IO.File]::Move($prior, $active)
    Assert-Restart $first
    Write-Output 'CurrentUser restart, interrupted rotation, replacement, corruption, missing value and rollback passed.'
} finally {
    Remove-Item -LiteralPath $root -Force -Recurse
}
