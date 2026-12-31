# Windows PowerShell 5.1. Independent of current, including after logout or interrupted replacement.
param([string]$Attempt, [string]$Old, [string]$Target, [string]$PackageName,
      [string]$Digest, [long]$Bytes, [string]$Shape, [int]$ParentId,
      [string]$TargetShape = '', [int]$RecoveryProtocol = 1)
# Windows' own modules alone (core/windows-powershell.ts).
$env:PSModulePath = $PSHOME + '\Modules'
$ErrorActionPreference = 'Stop'
$local = [Environment]::GetFolderPath('LocalApplicationData')
$root = Join-Path $local 'LifeApp'
$current = Join-Path $root 'current'
$exe = Join-Path $current 'life.exe'
$dir = Join-Path $local 'Life\state\host-update'
$journal = Join-Path $dir 'transaction.json'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$settled = @('updated','failed','rolledBack','manual','repairNeeded')
$versionPattern = '^\d{1,9}\.\d{1,9}\.\d{1,9}$'

# Life starts with the module path Windows gives every program, never this script's own.
function Start-Life {
  $env:PSModulePath = [Environment]::GetEnvironmentVariable('PSModulePath', 'Machine')
  try { Start-Process -FilePath $exe -WorkingDirectory $current }
  finally { $env:PSModulePath = $PSHOME + '\Modules' }
}

function Write-RecoveryError($err) {
  $line = "$((Get-Date).ToUniversalTime().ToString('o')) line=$($err.InvocationInfo.ScriptLineNumber) $($err.Exception.Message)"
  if ([Console]::IsErrorRedirected) {
    try { [Console]::Error.WriteLine($line) } catch { }
    return
  }
  try {
    $logs = Join-Path $local 'Life\Logs'
    $null = New-Item -ItemType Directory -Force -Path $logs
    $stream = [IO.File]::Open((Join-Path $logs 'life-recovery.log'), 'Append', 'Write', 'ReadWrite')
    try {
      $bytes = [Text.Encoding]::UTF8.GetBytes("$line`n")
      $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
  } catch { }
}

function Sha256-File($path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
    try { [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose() }
  } finally { $sha.Dispose() }
}

function NowMs { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
function Read-State($path) {
  if ((Get-Item -LiteralPath $path).Length -gt 4096) { throw 'Invalid state size' }
  Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
}
function Set-Prop($obj, $name, $value) {
  if ($obj.PSObject.Properties[$name]) { $obj.$name = $value }
  else { $obj | Add-Member -NotePropertyName $name -NotePropertyValue $value }
}
function Save-Phase($phase) {
  $now = NowMs
  $changed = $t.phase -ne $phase
  $t.phase = $phase
  if ($changed -or !$t.PSObject.Properties['since'] -or !$t.since) { Set-Prop $t 'since' $now }
  $t.watcher = $PID
  $tmp = "$journal.$PID.tmp"
  # On disk before it replaces the last one: a power cut must not leave an empty journal.
  $body = [Text.Encoding]::UTF8.GetBytes(($t | ConvertTo-Json -Compress))
  $stream = [IO.File]::Open($tmp, 'Create', 'Write', 'None')
  try { $stream.Write($body, 0, $body.Length); $stream.Flush($true) } finally { $stream.Dispose() }
  for ($i = 0; $i -lt 6; $i++) {
    try {
      if ([IO.File]::Exists($journal)) { [IO.File]::Replace($tmp, $journal, "$journal.previous") }
      else { [IO.File]::Move($tmp, $journal) }
      return
    } catch [IO.IOException] {
      if ($i -eq 5) { throw }
      Start-Sleep -Milliseconds (50 * ($i + 1))
    }
  }
}
# The journal, or nothing when there is none. One that was read but makes no sense is moved aside, only while an app is
# installed. A file that can't be read now, or a missing app, throws: the journal and the login key stay for a next try.
function Read-Journal {
  if (!(Test-Path -LiteralPath $journal)) { return $null }
  $bytes = [IO.File]::ReadAllBytes($journal)
  $read = $null
  if ($bytes.Length -le 4096) {
    try { $read = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json } catch { }
  }
  if ($read -and $read.phase -in $settled) { return $read }
  if ($read -and $read.phase -and $read.id -match '^[a-f0-9-]{36}$' -and $read.old -match $versionPattern -and
      $read.target -match $versionPattern -and (Test-Path -LiteralPath (Join-Path $dir $read.id))) { return $read }
  if (!(Test-Path -LiteralPath $exe)) { throw 'Unreadable recovery journal and no installed app' }
  $aside = "$journal.unreadable"
  if (Test-Path -LiteralPath $aside) { [IO.File]::Delete($aside) }
  [IO.File]::Move($journal, $aside)
  try { throw 'Unreadable recovery journal moved aside' } catch { Write-RecoveryError $_ }
  return $null
}
# Each attempt keeps a whole copy of the app. Settled ones need only their small records.
function Remove-OldCopies {
  foreach ($old in Get-ChildItem -LiteralPath $dir -Directory) {
    if ($old.Name -notmatch '^[a-f0-9-]{36}$') { continue }
    try {
      Assert-Plain $old.FullName
      foreach ($copy in Get-ChildItem -LiteralPath $old.FullName -Directory) { [IO.Directory]::Delete($copy.FullName, $true) }
    } catch { Write-RecoveryError $_ }
  }
}
function Assert-Plain($path) {
  if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected path' }
}
function Files-Under($path) {
  Assert-Plain $path
  foreach ($item in Get-ChildItem -LiteralPath $path -Force) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected app entry' }
    if ($item.PSIsContainer) { Files-Under $item.FullName }
    else { $item }
  }
}
function Fingerprint($path) {
  $lines = foreach ($item in (Files-Under $path | Sort-Object FullName)) {
    $item.FullName.Substring($path.Length) + ':' + (Sha256-File $item.FullName)
  }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($lines -join "`n")))) }
  finally { $sha.Dispose() }
}
function Copy-Verified($source, $dest, $hash) {
  if (Test-Path -LiteralPath $dest) { throw 'Recovery destination occupied' }
  & "$env:SystemRoot\System32\robocopy.exe" $source $dest /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS | Out-Null
  if ($LASTEXITCODE -ge 8 -or (Fingerprint $dest) -ne $hash) { throw 'App copy mismatch' }
}
function Assert-Package {
  if ($Old -notmatch $versionPattern -or $Target -notmatch $versionPattern -or [version]$Target -le [version]$Old -or
      $PackageName -notin @("LifeApp-$Target-full.nupkg","LifeApp-$Target-win-full.nupkg") -or
      $Shape -cnotmatch '^[0-9a-f]{64}$' -or $Digest -notmatch '^[0-9a-f]{64}$') { throw 'Invalid offer' }
  $pkg = Join-Path $root "packages\$PackageName"
  Assert-Plain "$root\packages"
  Assert-Plain $pkg
  Assert-Plain "$root\Update.exe"
  if ((Get-Item -LiteralPath $pkg).Length -ne $Bytes -or (Sha256-File $pkg) -ne $Digest -or
      (Get-Item -LiteralPath $exe).VersionInfo.FileVersion -ne "$Old.0" -or
      ([IO.File]::ReadAllText("$current\resources\rollback-shape.txt")).Trim() -cne $Shape) { throw 'Invalid install or package' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($pkg)
  try {
    $entries = @($zip.Entries | Where-Object { ($_.FullName -replace '\\', '/') -match '^lib/[^/]+/resources/rollback-shape\.txt$' })
    if ($entries.Count -ne 1 -or $entries[0].Length -gt 128) { throw 'Missing staged shape' }
    $expectedTargetShape = if ($TargetShape) { $TargetShape } else { $Shape }
    if ($expectedTargetShape -cnotmatch '^[0-9a-f]{64}$') { throw 'Invalid target shape' }
    $reader = [IO.StreamReader]::new($entries[0].Open())
    try { if ($reader.ReadToEnd().Trim() -cne $expectedTargetShape) { throw 'Incompatible store' } }
    finally { $reader.Dispose() }
    $apps = @($zip.Entries | Where-Object { ($_.FullName -replace '\\', '/') -match '^lib/[^/]+/life\.exe$' })
    if ($apps.Count -ne 1) { throw 'Invalid staged executable' }
    $probe = Join-Path $work 'staged.bin'
    [IO.Compression.ZipFileExtensions]::ExtractToFile($apps[0],$probe)
    if ([Diagnostics.FileVersionInfo]::GetVersionInfo($probe).FileVersion -ne "$Target.0") { throw 'Wrong staged version' }
    Sha256-File $probe
  } finally { $zip.Dispose() }
}
function Installer-Active {
  # An inaccessible Update process cannot be ruled out. Never kill or race it.
  foreach ($p in [Diagnostics.Process]::GetProcessesByName('Update')) {
    if (!$p.HasExited -and (!$p.Path -or $p.Path -eq "$root\Update.exe")) { return $true }
  }
  return $false
}
function App-Processes {
  Get-Process -Name life -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
}
function Live-App($number, $since) {
  $p = [Diagnostics.Process]::GetProcessById([int]$number)
  if ($p.Path -ne $exe -or $p.HasExited -or ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() -lt $since) { throw 'Wrong process' }
  $p
}
function Healthy($version) {
  $h = Read-State "$dir\helpers.json"
  $s = Read-State "$dir\serving.json"
  $now = NowMs
  if (!$h.complete -or $h.id -ne $t.id -or $h.version -ne $version -or $h.at -lt ($now - 15000) -or $h.at -gt ($now + 1000) -or
      $s.at -lt ($now - 25000) -or $s.at -gt ($now + 1000) -or $s.pid -ne $h.helpers.gateway -or
      !$h.helpers.archive -or !$h.helpers.watch -or !$h.helpers.gateway) { throw 'Helpers not ready' }
  $supervisor = Live-App $h.pid $t.start
  $ids = @($supervisor.Id)
  foreach ($prop in $h.helpers.PSObject.Properties) {
    $child = Live-App $prop.Value $t.start
    if ($child.StartTime -lt $supervisor.StartTime -or $child.Id -in $ids) { throw 'Wrong helper' }
    if ($prop.Name -eq 'gateway' -and $s.at -lt ([DateTimeOffset]$child.StartTime).ToUnixTimeMilliseconds()) { throw 'Stale connector' }
    $ids += $child.Id
  }
  $ids -join ','
}
function Wait-Healthy($version) {
  $until = (NowMs) + 600000
  $stable = $null
  $last = 0
  $since = 0
  while ((NowMs) -lt $until) {
    try { $sample = Healthy $version } catch { $sample = $null }
    if ($stable -and !$sample -and !(App-Processes)) { return $false }
    if (!$sample -or $sample -ne $stable -or ((NowMs) - $last) -gt 15000) { $since = NowMs }
    $last = NowMs
    $stable = $sample
    if ($stable -and ($last - $since) -ge 90000) { return $true }
    Start-Sleep -Seconds 3
  }
  return $false
}
function Identity {
  if (!(Test-Path -LiteralPath $current)) { return 'missing' }
  Assert-Plain $current
  if (!(Test-Path -LiteralPath $exe)) { return 'missing' }
  Assert-Plain $exe
  $hash = Sha256-File $exe
  if ($hash -eq $t.oldHash) { return 'old' }
  if ($hash -eq $t.newHash) { return 'new' }
  throw 'Unrelated installed app'
}
# A scanner may hold a file of a fresh copy for a moment, and Windows then refuses to move its folder.
function Move-Folder($from, $to) {
  for ($i = 0; ; $i++) {
    try { [IO.Directory]::Move($from, $to); return }
    catch {
      if ($i -eq 30) { throw }
      Start-Sleep -Seconds 2
    }
  }
}
function Stop-Replacement {
  if (App-Processes) {
    $h = Read-State "$dir\helpers.json"
    if ($h.id -ne $t.id -or $h.nightly -or $h.at -lt ((NowMs) - 15000)) { throw 'Unsafe to stop' }
    $p = Live-App $h.pid $t.start
    $null = $p.Handle
    if (([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() -gt $h.at -or $p.Path -ne $exe -or (Identity) -ne 'new') { throw 'Replacement changed' }
    # The supervisor job closes all of its children when the supervisor exits.
    $p.Kill()
    if (!$p.WaitForExit(15000)) { throw 'Supervisor did not stop' }
    Start-Sleep -Seconds 3
  }
  if ((App-Processes) -or (Installer-Active)) { throw 'Install still active' }
}
function Wait-Migration {
  $migFile = Join-Path $work 'migration.json'
  $ackFile = Join-Path $work 'write-boundary.ack'
  $stallMs = 120000
  $preflightUntil = (NowMs) + 600000
  while ($true) {
    $mig = $null
    if (Test-Path -LiteralPath $migFile) {
      try { $mig = Read-State $migFile } catch { $mig = $null }
      if ($mig -and ($mig.attempt -ne $t.id -or $mig.version -ne $t.target)) { $mig = $null }
    }
    $now = NowMs
    if ($t.phase -eq 'preflight') {
      if ($mig -and $mig.stage -eq 'failed') { return 'rollback' }
      if ($mig -and $mig.requestWriteBoundary) {
        $t.writeBoundaryAt = $now
        $t.migrationHeartbeatAt = $now
        Save-Phase 'migrating'
        [IO.File]::WriteAllText($ackFile, ('"' + $t.id + '"'))
        continue
      }
      if ($mig -and $mig.stage -eq 'verifying') { return 'validate' }
      try {
        if ((!$t.targetShape -or $t.targetShape -ceq $t.shape) -and (Healthy $t.target) -and !$mig) { return 'validate' }
      } catch { }
      if ($now -ge $preflightUntil) { return 'rollback' }
    } elseif ($t.phase -eq 'migrating') {
      if ((Identity) -ne 'new') { return 'repairNeeded' }
      if ($mig -and $mig.stage -eq 'failed') { return 'repairNeeded' }
      if ($mig -and $mig.stage -eq 'verifying') { return 'validate' }
      if ($mig -and $mig.at -gt $t.migrationHeartbeatAt) {
        $t.migrationHeartbeatAt = $mig.at
        Save-Phase 'migrating'
      }
      if (($now + 1000) -lt $t.migrationHeartbeatAt -or ($now - $t.migrationHeartbeatAt) -ge $stallMs) { return 'repairNeeded' }
    } else {
      return 'validate'
    }
    Start-Sleep -Milliseconds 500
  }
}
function Recover {
  $until = (NowMs) + 600000
  while (Installer-Active) {
    if ((NowMs) -ge $until) { throw 'Installer still active' }
    Start-Sleep -Milliseconds 500
  }
  $installed = Identity
  if ($installed -eq 'new' -and $t.phase -in @('installing','preflight','migrating','validating')) {
    if ($t.phase -eq 'installing' -and $t.recoveryProtocol -ge 2) { Save-Phase 'preflight' }
    if ($t.phase -in @('preflight','migrating')) {
      $migOutcome = Wait-Migration
      if ($migOutcome -eq 'repairNeeded') { return 'repairNeeded' }
      if ($migOutcome -eq 'validate') { Save-Phase 'validating' }
    } else {
      Save-Phase 'validating'
    }
    if ($t.phase -eq 'validating') {
      if ((Wait-Healthy $t.target) -and (Identity) -eq 'new') { return 'updated' }
      # Never roll back an older executable over data after the write boundary or a shape change.
      if ($t.writeBoundaryAt -or ($t.targetShape -and $t.targetShape -cne $t.shape)) { return 'repairNeeded' }
      Save-Phase 'restoring'
    }
  }
  if ($t.writeBoundaryAt) { return 'repairNeeded' }
  if ((Identity) -ne 'old') {
    if ($t.phase -eq 'restarting' -and (Identity) -ne 'missing') { throw 'Restore already attempted' }
    $t.restored = $true
    Save-Phase 'restoring'
    if ((Fingerprint $backup) -ne $t.tree) { throw 'Last good copy changed' }
    $ready = Join-Path $work 'ready'
    if (!(Test-Path -LiteralPath $ready)) {
      $copy = Join-Path $work ([Guid]::NewGuid().ToString())
      Copy-Verified $backup $copy $t.tree
      [IO.Directory]::Move($copy,$ready)
    } elseif ((Fingerprint $ready) -ne $t.tree) { throw 'Incomplete restore' }
    Stop-Replacement
    if ((Identity) -eq 'old') { throw 'Install changed during restore' }
    if (Test-Path -LiteralPath $current) { Move-Folder $current "$work\failed" }
    try { Move-Folder $ready $current }
    catch {
      # Any app beats none: put the replaced one back.
      if (!(Test-Path -LiteralPath $current) -and (Test-Path -LiteralPath "$work\failed")) { Move-Folder "$work\failed" $current }
      throw
    }
    if ((Identity) -ne 'old' -or (Fingerprint $current) -ne $t.tree) { throw 'Restored copy mismatch' }
  }
  if (!(App-Processes)) {
    if ($t.phase -eq 'restarting') { throw 'Previous launch failed' }
    Save-Phase 'restarting'
    Start-Life
  }
  if (!(Wait-Healthy $t.old) -or (Identity) -ne 'old') { throw 'Previous app unhealthy' }
  if ($t.restored -or (Test-Path -LiteralPath "$work\failed")) { return 'rolledBack' }
  return 'failed'
}

if ($MyInvocation.InvocationName -ne '.') {
  try {
    if ($PSScriptRoot -ne $dir) { throw 'Unexpected recovery directory' }
    foreach ($path in @($root,"$local\Life","$local\Life\state",$dir)) { Assert-Plain $path }
    $lock = [IO.File]::Open("$dir\recovery.lock",'OpenOrCreate','ReadWrite','None')
    try {
      $t = Read-Journal
      if ($Attempt) {
        if ($t -and $t.phase -notin $settled) { throw 'Recovery pending' }
        if ($Attempt -notmatch '^[a-f0-9-]{36}$' -or (Installer-Active)) { throw 'Unsafe preparation' }
        $parent = [Diagnostics.Process]::GetProcessById($ParentId)
        if ($parent.Path -ne $exe) { throw 'Invalid supervisor' }
        Remove-OldCopies
        $work = Join-Path $dir $Attempt
        $null = New-Item -ItemType Directory -Path $work
        $backup = Join-Path $work 'previous'
        $newHash = Assert-Package
        [IO.File]::Delete("$work\staged.bin")
        $size = (Files-Under $current | Measure-Object Length -Sum).Sum
        if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($root)).AvailableFreeSpace -lt (3 * $size + $Bytes)) { throw 'Insufficient space' }
        $tree = Fingerprint $current
        Copy-Verified $current $backup $tree
        if ((Sha256-File "$root\packages\$PackageName") -ne $Digest -or (Installer-Active)) { throw 'Package or installer changed' }
        $effectiveTargetShape = if ($TargetShape) { $TargetShape } else { $Shape }
        $started = NowMs
        $t = [pscustomobject]@{id=$Attempt; old=$Old; target=$Target; shape=$Shape; targetShape=$effectiveTargetShape;
          recoveryProtocol=$RecoveryProtocol; writeBoundaryAt=$null; migrationHeartbeatAt=$null;
          oldHash=(Sha256-File $exe); newHash=$newHash; restored=$false; tree=$tree; start=$started; since=$started; watcher=$PID; phase='prepared'}
        $command = '"' + $PSHOME + '\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
        if ($command.Length -gt 259) { throw 'Login command too long' }
        if (!(Test-Path -LiteralPath $run)) { $null = New-Item -Path $run }
        Set-ItemProperty -LiteralPath $run -Name LifeRecovery -Value $command
        if ((Get-ItemProperty -LiteralPath $run).LifeRecovery -ne $command) { throw 'Login recovery unavailable' }
        Save-Phase 'prepared'
        Save-Phase 'installing'
        if (!$parent.WaitForExit(60000)) { Save-Phase 'manual'; throw 'Supervisor still running' }
      } else {
        if (!$t -or $t.phase -in $settled) {
          Remove-ItemProperty -LiteralPath $run -Name LifeRecovery -ErrorAction SilentlyContinue
          return
        }
        $work = Join-Path $dir $t.id
        Assert-Plain $work
        $backup = Join-Path $work 'previous'
      }
      try { $result = Recover }
      catch {
        # With no app installed, nothing else can finish this: stay unsettled, so the next login tries again.
        if (!(Test-Path -LiteralPath $exe)) { throw }
        if ($t -and $t.writeBoundaryAt) { Save-Phase 'repairNeeded' }
        else { Save-Phase 'manual' }
        # Whatever is installed serves, and tells the phone.
        if (!(App-Processes)) { Start-Life }
        throw
      }
      Save-Phase $result
      Remove-ItemProperty -LiteralPath $run -Name LifeRecovery -ErrorAction SilentlyContinue
    } finally { $lock.Dispose() }
  } catch {
    Write-RecoveryError $_
    throw
  }
}
