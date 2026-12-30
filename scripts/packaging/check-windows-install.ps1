# A disposable Windows runner with a fresh Velopack install: setup, the phone link, then faults on the installed build
# (busy locks, a killed gateway, a killed supervisor). Never print the local key or pairing link.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This diagnostic requires a disposable Windows runner.'
}
$exe = Join-Path $env:LOCALAPPDATA 'LifeApp/current/life.exe'
$env:LOCALAPPDATA = Join-Path $env:RUNNER_TEMP 'Life Setup Proof'
$env:LIFE_OWNER_DATA_DIR = Join-Path $env:LOCALAPPDATA 'fixture-data'
$env:LIFE_STATE_DIR = Join-Path $env:LOCALAPPDATA 'fixture-state'
$env:LIFE_MACHINE_DIR = Join-Path $env:LOCALAPPDATA 'fixture-machine'
$env:LIFE_PORT = '46320'
$address = Join-Path $env:LOCALAPPDATA 'Life/setup.url'
$keyFile = Join-Path $env:LIFE_STATE_DIR 'mac-link.key'
if (Test-Path $env:LOCALAPPDATA) { throw 'Expected an empty first install' }
New-Item -ItemType Directory -Path $env:LOCALAPPDATA | Out-Null
$life = Start-Process -FilePath $exe -PassThru
try {
  $until = (Get-Date).AddSeconds(45)
  while (!(Test-Path $address) -and (Get-Date) -lt $until -and !$life.HasExited) { Start-Sleep -Milliseconds 250 }
  if (!(Test-Path $address)) { throw 'Life did not start setup' }
  $url = [uri]((Get-Content -LiteralPath $address -Raw).Trim())
  if ($url.Host -ne '127.0.0.1' -or !$url.Fragment) { throw 'Invalid setup address' }
  $base = $url.GetLeftPart([System.UriPartial]::Authority)
  $headers = @{ Authorization = 'Bearer ' + $url.Fragment.Substring(1); Origin = $base }
  $denied = Invoke-WebRequest "$base/app" -SkipHttpErrorCheck -TimeoutSec 10
  if ($denied.StatusCode -ne 401) { throw 'Unkeyed setup allowed' }
  $app = Invoke-RestMethod "$base/app" -Headers $headers -TimeoutSec 30
  if ($app.started -or $app.phonePairProblem -or (Test-Path $keyFile)) { throw 'Unexpected fresh setup state' }
  # Fault: a busy settings lock and handoffs lock, each naming a live process that could have written it (this one,
  # started before the file). The page's first step report writes setup reporting's ID under the settings lock: tried
  # once, so the page and the supervisor answer at once, never after the lock's wait.
  $locks = @((Join-Path $env:LIFE_STATE_DIR 'settings.lock'), (Join-Path $env:LIFE_STATE_DIR 'computer-handoffs.json.lock'))
  New-Item -ItemType Directory -Force -Path $env:LIFE_STATE_DIR | Out-Null
  foreach ($lock in $locks) { Set-Content -LiteralPath $lock -NoNewline -Value "$PID`nplanted by the install check`nplanted-$PID" }
  try {
    function Measure-Answer([scriptblock]$Request, [string]$What) {
      $watch = [Diagnostics.Stopwatch]::StartNew()
      $null = & $Request
      if ($watch.ElapsedMilliseconds -ge 1000) { throw "$What took $($watch.ElapsedMilliseconds) ms under a busy lock" }
    }
    $step = @{step='ai'} | ConvertTo-Json -Compress
    foreach ($i in 1..3) {
      Measure-Answer { Invoke-WebRequest "$base/event" -Method Post -Headers $headers -ContentType 'application/json' -Body $step -TimeoutSec 15 } 'A step report'
      Measure-Answer { Invoke-RestMethod "$base/app" -Headers $headers -TimeoutSec 15 } '/app'
    }
    # Still the planted holder's: the page answered by not waiting, never by taking the lock over.
    foreach ($lock in $locks) {
      if ((Get-Content -LiteralPath $lock -Raw) -notmatch "planted-$PID$") { throw "Life took over a live holder's lock: $lock" }
    }
  } finally {
    Remove-Item -LiteralPath $locks -Force -ErrorAction SilentlyContinue
  }
  Write-Host 'Setup page and supervisor answered within 1 s with the settings and handoffs locks held'
  function Invoke-SetupCommand([string[]]$Command) {
    $payload = @{args=$Command} | ConvertTo-Json -Compress
    $response = Invoke-RestMethod "$base/run" -Method Post -Headers $headers -ContentType 'application/json' -Body $payload -TimeoutSec 60
    if ($response -notmatch 'exit: 0\s*$') { throw 'Setup command failed' }
    return $response
  }
  $null = Invoke-SetupCommand @('init','--name','Sample','--engine','codex','--language','English')
  $reply = Invoke-SetupCommand @('pair','--link')
  if ($reply -match 'phoneProof=|activityProof=') {
    throw 'Setup /run leaked pairing proofs'
  }
  if ($reply -notmatch 'life://pair\?code=[^&\s]+&qr=([0-9a-fA-F-]+)') {
    throw 'Missing pairing code or QR handle'
  }
  $qrHeaders = @{ Authorization = $headers.Authorization; 'Life-QR' = $Matches[1] }
  $qrResponse = Invoke-WebRequest "$base/qr" -Headers $qrHeaders -TimeoutSec 15
  if ($qrResponse.StatusCode -ne 200 -or $qrResponse.Content -notmatch '<svg' -or $qrResponse.Content -match 'phoneProof|activityProof') {
    throw 'Missing or unsafe pairing QR SVG'
  }
  # The gateway's process once it listens and holds its UDP socket, other than `$Not`; none within `$Seconds`.
  function Wait-Gateway([int]$Seconds, [int]$Not = 0) {
    $until = (Get-Date).AddSeconds($Seconds)
    do {
      $gateway = Get-NetTCPConnection -LocalPort $env:LIFE_PORT -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -ne $Not } | Select-Object -First 1
      if ($gateway -and (Get-NetUDPEndpoint -OwningProcess $gateway.OwningProcess -ErrorAction SilentlyContinue)) { return $gateway.OwningProcess }
      Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $until)
    return $null
  }
  $gatewayPid = Wait-Gateway 60
  if (!$gatewayPid) { throw 'Gateway did not bind after pairing' }
  Write-Host 'Installed setup, authorization, synthetic init, phone link and gateway UDP bind passed'

  # Fault: the gateway killed outright, its `hold` lock left behind. The supervisor starts it again after its first
  # backoff (the answer's 5 s), and the new one takes the dead holder's lock and binds again.
  $killedAt = Get-Date
  taskkill /F /PID $gatewayPid | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not kill the gateway' }
  $again = Wait-Gateway 60 $gatewayPid
  if (!$again) { throw 'Gateway did not come back after it was killed' }
  Write-Host "Killed gateway came back and bound again in $([int]((Get-Date) - $killedAt).TotalSeconds) s"
  Measure-Answer { Invoke-RestMethod "$base/app" -Headers $headers -TimeoutSec 15 } '/app after the gateway crash'

  # Fault: the supervisor killed outright (#2460). Its job object ends every child and every grandchild with it. The
  # supervisor is the tray's parent: the life.exe this script started only launched it.
  $all = @(Get-CimInstance Win32_Process)
  $byPid = @{}
  foreach ($p in $all) { $byPid[[int]$p.ProcessId] = $p }
  $descendantsOf = {
    param([int]$Root)
    $found = @()
    $rootProc = $byPid[$Root]
    $rootStart = if ($rootProc -and $null -ne $rootProc.CreationDate) { $rootProc.CreationDate } else { $life.StartTime.AddSeconds(-1) }
    $parents = @(@{ Pid = $Root; Start = $rootStart })
    $seen = [Collections.Generic.HashSet[int]]::new()
    [void]$seen.Add($Root)
    while ($parents.Count -gt 0) {
      $next = @()
      foreach ($parent in $parents) {
        foreach ($proc in $all) {
          # A real child cannot predate its parent; guards against Windows reusing an exited process's PID (e.g. open-page.ps1 -> msedge.exe).
          if ($proc.ParentProcessId -eq $parent.Pid -and $null -ne $proc.CreationDate -and $proc.CreationDate -ge $parent.Start -and $seen.Add([int]$proc.ProcessId)) {
            $next += $proc
          }
        }
      }
      $found += $next
      $parents = @($next | ForEach-Object { @{ Pid = [int]$_.ProcessId; Start = $_.CreationDate } })
    }
    return $found
  }
  # The tray by its script: Life also starts short PowerShells of its own (a notification, the computer's name). This
  # check once found other than one PowerShell on a commit it had passed (1.6.0, 28 Dec 2026).
  $shells = @(& $descendantsOf $life.Id | Where-Object Name -eq 'powershell.exe')
  $tray = @($shells | Where-Object { $_.CommandLine -match 'tray\.ps1' })
  if ($tray.Count -ne 1) { throw "Expected one tray under the supervisor, found $($tray.Count) among $($shells.Count) PowerShells: $(($shells | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }) -join '; ')" }
  $supervisor = $tray[0].ParentProcessId
  $tree = @(& $descendantsOf $supervisor)
  $grandchildren = @($tree | Where-Object { $_.ParentProcessId -ne $supervisor })
  Write-Host "Supervisor $($supervisor) (started by $($life.Id)): $($tree.Count) processes under it, $($grandchildren.Count) below its children"
  $tree | ForEach-Object { Write-Host "  $($_.Name) $($_.ProcessId) <- $($_.ParentProcessId)" }
  # A fresh install's children start none of their own: `job-object.test.ts` proves a grandchild on the real kernel.
  if (@($tree | Where-Object Name -eq 'life.exe').Count -lt 3) { throw 'Expected the children under the supervisor' }
  Stop-Process -Id $supervisor -Force
  $until = (Get-Date).AddSeconds(15)
  do {
    # The same process: its pid and its start, as Windows reuses pids.
    $left = @($tree | Where-Object { $was = $_; @(Get-CimInstance Win32_Process -Filter "ProcessId=$($was.ProcessId)" | Where-Object { $_.CreationDate -eq $was.CreationDate }).Count -gt 0 })
    if ($left.Count -eq 0) { break }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $until)
  if ($left.Count -gt 0) { throw "Outlived the supervisor: $(($left | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')" }
  Write-Host 'Every child and grandchild ended with the killed supervisor'
} finally {
  if (!$life.HasExited) { $life.Kill($true); $life.WaitForExit(10000) | Out-Null }
}
