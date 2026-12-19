param(
  [Parameter(Mandatory = $true)][string]$Old,
  [Parameter(Mandatory = $true)][string]$Feed,
  [Parameter(Mandatory = $true)][string]$NewExe
)
# The update from N to N+1 on a disposable Windows runner, with no network feed (G3): install N from $Old, set it up
# with synthetic data and pair an app, then run its supervisor with LIFE_UPDATE_FEED (update.ts) at a folder holding
# N+1. First a copy of that feed with a wrong package hash must change nothing; then the real feed must be applied at
# the idle minute: N quits, Update.exe installs N+1 and starts it, and the paired app and settings survive.
# Never print the local key, the pairing code or a token.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This check requires a disposable Windows runner.'
}
$root = Join-Path $env:LOCALAPPDATA 'LifeApp'
$exe = Join-Path $root 'current/life.exe'
$life = Join-Path $env:LOCALAPPDATA 'Life'
$settingsFile = Join-Path $life 'state/settings.json'
$origin = 'http://127.0.0.1:46200'
$newHash = (Get-FileHash -LiteralPath $NewExe).Hash
$newPackage = Get-ChildItem -LiteralPath $Feed -File -Filter '*-full.nupkg' | Select-Object -First 1
if (!$newPackage) { throw 'The feed holds no full package' }
if (Test-Path $root) { throw 'Expected a PC without Life' }

# One life.exe command, its output returned; a hidden-console exe, so its streams go through files.
function Invoke-Life([string[]]$Arguments) {
  $out = Join-Path $env:RUNNER_TEMP 'life-update-cmd.out'
  $err = Join-Path $env:RUNNER_TEMP 'life-update-cmd.err'
  $run = Start-Process -FilePath $exe -ArgumentList $Arguments -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
  $null = $run.Handle
  if (!$run.WaitForExit(120000)) { $run.Kill($true); throw "life $($Arguments[0]) timed out" }
  if ($run.ExitCode -ne 0) { throw "life $($Arguments[0]) failed ($($run.ExitCode)): $(Get-Content -LiteralPath $err -Raw)" }
  return (Get-Content -LiteralPath $out -Raw)
}
function Wait-Until([scriptblock]$Done, [int]$Seconds, [string]$What) {
  $until = (Get-Date).AddSeconds($Seconds)
  while (!(& $Done)) {
    if ((Get-Date) -gt $until) { throw "Timed out after ${Seconds}s: $What" }
    Start-Sleep -Seconds 2
  }
}
function Test-Gateway { [bool](Get-NetTCPConnection -LocalPort 46200 -State Listen -ErrorAction SilentlyContinue) }
# The supervisor and everything it started, from a clean slate.
function Stop-Life {
  Get-Process -Name life -ErrorAction SilentlyContinue | ForEach-Object { taskkill /F /T /PID $_.Id 2>&1 | Out-Null }
  Wait-Until { !(Get-Process -Name life -ErrorAction SilentlyContinue) -and !(Test-Gateway) } 60 'Life to stop'
}
function Start-Life([string]$From) {
  $env:LIFE_UPDATE_FEED = $From
  try { $null = Start-Process -FilePath $exe -PassThru } finally { Remove-Item Env:LIFE_UPDATE_FEED }
  Wait-Until { Test-Gateway } 120 'the gateway to bind'
}
function ConvertTo-Base64Url([byte[]]$Bytes) { [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_') }
function Get-Refreshed([string]$ClientId, [string]$Refresh) {
  $answer = Invoke-RestMethod "$origin/auth/oauth2/token" -Method Post -TimeoutSec 30 -Body @{
    grant_type = 'refresh_token'; client_id = $ClientId; refresh_token = $Refresh
  }
  if (!$answer.access_token -or !$answer.refresh_token) { throw 'The refresh gave no tokens' }
  return $answer.refresh_token
}

# N, installed and set up with synthetic data.
$setup = @(Get-ChildItem -LiteralPath $Old -File -Filter '*Setup.exe')
if ($setup.Count -ne 1) { throw 'Expected one Setup.exe for N' }
$install = Start-Process -FilePath $setup[0].FullName -ArgumentList '--silent' -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "Setup failed ($($install.ExitCode))" }
Stop-Life
$oldHash = (Get-FileHash -LiteralPath $exe).Hash
if ($oldHash -eq $newHash) { throw 'N and N+1 are the same life.exe' }
$null = Invoke-Life @('init', '--name', 'Sample', '--engine', 'codex', '--language', 'English')

# The wrong feed: the same package under a hash it does not have. N must look, refuse it and keep running.
$bad = Join-Path $env:RUNNER_TEMP 'feed-wrong-hash'
Copy-Item -LiteralPath $Feed -Destination $bad -Recurse
$feedFile = Join-Path $bad 'releases.win.json'
$feedText = Get-Content -LiteralPath $feedFile -Raw
$wrongText = $feedText -replace '"SHA256":\s*"[0-9A-Fa-f]{64}"', ('"SHA256": "' + ('0' * 64) + '"')
if ($wrongText -eq $feedText) { throw 'The feed names no SHA256 to make wrong' }
Set-Content -LiteralPath $feedFile -Value $wrongText -NoNewline
Start-Life $bad

# An app paired with N: register, a pairing code, the sign-in, its tokens.
$redirect = 'http://localhost/callback'
$client = (Invoke-RestMethod "$origin/auth/oauth2/register" -Method Post -ContentType 'application/json' -TimeoutSec 30 `
    -Body (@{ client_name = 'Update proof'; redirect_uris = @($redirect) } | ConvertTo-Json -Compress)).client_id
$code = (Invoke-Life @('pair')) -split "`n" | Where-Object { $_ -match '^[A-Z0-9]{6}\s*$' } | Select-Object -First 1
if (!$code) { throw 'No pairing code' }
$code = $code.Trim()
$verifier = ConvertTo-Base64Url ([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$challenge = ConvertTo-Base64Url ([Security.Cryptography.SHA256]::HashData([Text.Encoding]::ASCII.GetBytes($verifier)))
# The answer is a redirect to the app with its code, read rather than followed.
$fields = [Collections.Generic.Dictionary[string, string]]::new()
@{
  client_id = $client; code_challenge = $challenge; code_challenge_method = 'S256'; redirect_uri = $redirect
  resource = "$origin/mcp"; response_type = 'code'; state = 's1'; pairing = $code
}.GetEnumerator() | ForEach-Object { $fields[$_.Key] = $_.Value }
$http = [Net.Http.HttpClient]::new([Net.Http.HttpClientHandler]@{ AllowAutoRedirect = $false })
$back = $http.PostAsync("$origin/auth/oauth2/authorize", [Net.Http.FormUrlEncodedContent]::new($fields)).GetAwaiter().GetResult()
if ([int]$back.StatusCode -ne 302) { throw "The sign-in was refused ($([int]$back.StatusCode))" }
$signInCode = [Web.HttpUtility]::ParseQueryString($back.Headers.Location.Query)['code']
$tokens = Invoke-RestMethod "$origin/auth/oauth2/token" -Method Post -TimeoutSec 30 -Body @{
  grant_type = 'authorization_code'; client_id = $client; code = $signInCode; code_verifier = $verifier
  redirect_uri = $redirect; resource = "$origin/mcp"
}
$refresh = Get-Refreshed $client $tokens.refresh_token
$settingsBefore = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
Write-Host 'Paired an app with N'

# The look runs at start and the tick each minute: a few ticks with nothing applied.
Start-Sleep -Seconds 120
if ((Get-FileHash -LiteralPath $exe).Hash -ne $oldHash) { throw 'A package with the wrong hash was installed' }
if (Test-Path (Join-Path $root "packages/$($newPackage.Name)")) { throw 'A package with the wrong hash was kept' }
if (!(Test-Gateway)) { throw 'N stopped on a wrong feed' }
Write-Host 'Refused N+1 under a wrong hash and kept N running'
Stop-Life

# The real feed: applied at an idle minute, N quits, Update.exe installs N+1 and starts it.
Start-Life $Feed
Wait-Until { (Test-Path $exe) -and (Get-FileHash -LiteralPath $exe -ErrorAction SilentlyContinue).Hash -eq $newHash } 600 'N+1 to be installed'
Write-Host 'Update.exe installed N+1'
# Nothing of N ran while its files changed: Update.exe waited for the supervisor to exit, and before replacing the
# folder it found nothing running from it but itself (N's children stopped before the hand-off).
$apply = (Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'velopack/velopack_LifeApp.log') -Raw) -split 'Command: Apply' | Select-Object -Last 1
if (Get-ChildItem (Join-Path $life 'state/log/*.jsonl') | Select-String -Pattern '"supervise","crash".*EPIPE') {
  throw 'N crashed writing to the closed tray pipe during the update'
}
# Velopack 1.2.161 opens the waited PID with SYNCHRONIZE only, waits until it exits, and then logs `Access is denied`
# when calling GetExitCodeProcess; accept that post-wait warning only when it actually waited and found 0 Life processes
# running from the folder below. Reject any other wait failure (timeout, invalid handle, etc.).
if ($apply -match 'Failed to wait for process' -and $apply -notmatch 'Failed to wait for process \(\d+\) to exit \(Access is denied') {
  throw 'Update.exe could not wait for N to exit'
}
if ($apply -notmatch 'Waiting \d+ms for process handle to exit') { throw 'Update.exe did not wait for N' }
$matched = [regex]::Matches($apply, '(\d+) matched directory') | ForEach-Object { [int]$_.Groups[1].Value }
if (!$matched -or ($matched | Where-Object { $_ -ne 1 })) { throw "Update.exe found N still running from its folder ($($matched -join ', '))" }
# Verify the pre-apply wait itself (before hook waits) so --wait never silently fails or skips.
if ($apply -notmatch 'Getting ready to apply package') { throw 'Update.exe log has no apply section' }
$beforeApply = ($apply -split 'Getting ready to apply package')[0]
if ($beforeApply -match 'Failed to wait for (?:parent )?process') { throw 'Update.exe could not wait for N to exit' }
if ($beforeApply -notmatch 'Waiting for (?:parent )?process' -or $beforeApply -notmatch 'Waiting \d+ms for process handle to exit') { throw 'Update.exe did not wait for N' }
Write-Host 'Update.exe waited for N to exit and found nothing of it running'
Wait-Until { (Test-Gateway) -and (Get-Process -Name life -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Resolve-Path $exe).Path }) } 180 'N+1 to start by itself'
$version = (Get-Item -LiteralPath $exe).VersionInfo.FileVersion
# The version the feed offers, as Bun stamps it on the exe (`--windows-version`).
$offered = (Get-Content -LiteralPath (Join-Path $Feed 'releases.win.json') -Raw | ConvertFrom-Json).Assets | Where-Object Type -eq 'Full'
$expected = "$($offered.Version).0"
if ($version -ne $expected) { throw "life.exe reports $version, not $expected" }
Write-Host "N+1 runs and reports $version"

# What N had survives: the paired app's grant, the settings and the data.
$null = Get-Refreshed $client $refresh
$settingsAfter = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
foreach ($name in $settingsBefore.PSObject.Properties.Name) {
  if (($settingsBefore.$name | ConvertTo-Json -Depth 20 -Compress) -ne ($settingsAfter.$name | ConvertTo-Json -Depth 20 -Compress)) {
    throw "The setting $name changed across the update"
  }
}
if (!(Test-Path (Join-Path $life 'data/truth/people.yaml'))) { throw 'The data is gone' }
Write-Host 'The paired app, the settings and the data survived the update from N to N+1'
Stop-Life
# taskkill leaves its own exit code behind for a process already gone: the checks above decide.
exit 0
