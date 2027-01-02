# The installed tier's start (plan 2026-12-19-windows-device-free, M3, G14), on a disposable Windows runner: the
# runner-built Setup.exe, run as the pilot ran it (no --silent), installs Life, and Velopack starts it by itself, this
# script starting nothing; the supervisor's setup page answers; life.exe carries Life's icon and version. Synthetic only.
# Usage: windows-install.ps1 -Releases <dist/windows/releases> -Version <x.y.z> -Icon <tray.ico>
param(
  [Parameter(Mandatory)][string]$Releases,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$Icon
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This installs Life: run it on a disposable Windows runner only.'
}
$machine = Join-Path $env:LOCALAPPDATA 'Life'
$address = Join-Path $machine 'setup.url'
$exe = Join-Path $env:LOCALAPPDATA 'LifeApp\current\life.exe'
if ((Test-Path $machine) -or (Test-Path $exe)) { throw 'Expected a runner Life never ran on' }
$setup = @(Get-ChildItem $Releases -File -Filter '*Setup.exe')
if ($setup.Count -ne 1) { throw "Expected one Setup.exe in $Releases" }

$install = Start-Process -FilePath $setup[0].FullName -PassThru
$null = $install.Handle
if (-not $install.WaitForExit(300000)) { throw 'Setup.exe did not finish within 5 minutes' }
if ($install.ExitCode -ne 0) { throw "Setup.exe failed ($($install.ExitCode))" }
Write-Host "Setup.exe finished (exit 0)"

# Velopack's launch after install: a life.exe from the install, no parent of its own kind (the supervisor, not a child).
$until = (Get-Date).AddSeconds(90)
do {
  $lives = @(Get-CimInstance Win32_Process -Filter "Name = 'life.exe'" | Where-Object { $_.ExecutablePath -eq $exe })
  $ids = $lives.ProcessId
  $supervisor = $lives | Where-Object { $ids -notcontains $_.ParentProcessId } | Select-Object -First 1
  if ($supervisor -and (Test-Path $address)) { break }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $until)
if (!$supervisor) { throw 'G14: Velopack did not start Life after the install' }
$parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($supervisor.ParentProcessId)" -ErrorAction SilentlyContinue
Write-Host "Velopack started Life: pid $($supervisor.ProcessId), command line '$($supervisor.CommandLine)', parent $(if ($parent) { $parent.Name } else { 'exited' })"
if (!(Test-Path $address)) { throw 'Life started but its setup page wrote no address' }

$url = [uri]((Get-Content -LiteralPath $address -Raw).Trim())
if ($url.Host -ne '127.0.0.1' -or !$url.Fragment) { throw 'Invalid setup address' }
$base = $url.GetLeftPart([System.UriPartial]::Authority)
$started = Get-Date
# A first start answers 503 while it prepares its data, and asks to be tried again: only that answer is waited on.
do {
  $app = $null
  try {
    $app = Invoke-RestMethod "$base/app" -Headers @{ Authorization = 'Bearer ' + $url.Fragment.Substring(1) } -TimeoutSec 30
  } catch {
    if ([int]$_.Exception.Response.StatusCode -ne 503 -or ((Get-Date) - $started).TotalSeconds -ge 90) { throw }
    Start-Sleep -Milliseconds 500
  }
} while ($null -eq $app)
Write-Host "The setup page answered /app in $([int]((Get-Date) - $started).TotalMilliseconds) ms (started: $($app.started))"
if ($app.started) { throw 'A fresh install says Life already started' }

# Bundled Git for Windows + Git Bash (`tools\git`): must execute offline with zero system Git on PATH and from a path
# containing spaces, without mutating global User/Machine `CLAUDE_CODE_GIT_BASH_PATH`.
$installDir = Split-Path -Parent $exe
foreach ($rel in @('tools\git\cmd\git.exe', 'tools\git\bin\bash.exe', 'tools\git\usr\bin\bash.exe', 'tools\git\usr\bin\cygpath.exe', 'tools\git\usr\bin\msys-2.0.dll')) {
  $full = Join-Path $installDir $rel
  if (!(Test-Path -LiteralPath $full)) { throw "Packaged Windows install is missing $rel" }
}
foreach ($scope in @('User', 'Machine')) {
  if ([Environment]::GetEnvironmentVariable('CLAUDE_CODE_GIT_BASH_PATH', $scope)) {
    throw "Life must not write CLAUDE_CODE_GIT_BASH_PATH into $scope environment variables"
  }
}
# Real directory with spaces holding a copy of `life.exe` and junctions for its sibling folders (`tools`, `resources`,
# `t3`): Bun's `process.execPath` resolves a top-level directory junction via `GetFinalPathNameByHandleW` back to
# `$installDir`, which neither tests a real space-containing install path nor matches `$bundledBash`.
$spaceDir = Join-Path $env:RUNNER_TEMP 'Life Space Check'
$spaceSubdirs = @('tools', 'resources', 't3')
if (Test-Path -LiteralPath $spaceDir) {
  $spaceItem = Get-Item -LiteralPath $spaceDir -Force
  if ($spaceItem.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    [System.IO.Directory]::Delete($spaceDir)
  } else {
    foreach ($sub in $spaceSubdirs) {
      $link = Join-Path $spaceDir $sub
      if (Test-Path -LiteralPath $link) { [System.IO.Directory]::Delete($link) }
    }
    Remove-Item -LiteralPath $spaceDir -Recurse -Force
  }
}
New-Item -ItemType Directory -Force -Path $spaceDir | Out-Null
Copy-Item -LiteralPath $exe -Destination (Join-Path $spaceDir 'life.exe') -Force
foreach ($sub in $spaceSubdirs) {
  $srcSub = Join-Path $installDir $sub
  if (Test-Path -LiteralPath $srcSub) {
    New-Item -ItemType Junction -Path (Join-Path $spaceDir $sub) -Target $srcSub | Out-Null
  }
}
try {
  $prevPath = $env:PATH
  $prevGitBash = $env:CLAUDE_CODE_GIT_BASH_PATH
  try {
    # Strip any runner-installed Git from PATH so only Life's bundled Git + Bash can answer.
    $cleanPath = ($prevPath -split ';' | Where-Object { $_ -and $_ -notmatch '(?i)\\git(\\|$)' }) -join ';'
    $env:PATH = $cleanPath
    Remove-Item Env:CLAUDE_CODE_GIT_BASH_PATH -ErrorAction SilentlyContinue
    $bundledBash = Join-Path $spaceDir 'tools\git\bin\bash.exe'
    $bundledGitCmd = Join-Path $spaceDir 'tools\git\cmd'
    $env:PATH = "$bundledGitCmd;$cleanPath"
    $bashOut = & $bundledBash -lc 'cygpath -u "C:\Program Files\Life Test" && git --version'
    if ($LASTEXITCODE -ne 0) { throw "Bundled Git Bash failed (exit $LASTEXITCODE)" }
    $bashText = ($bashOut | Out-String)
    if ($bashText -notmatch '/c/Program Files/Life Test' -or $bashText -notmatch 'git version') {
      throw "Unexpected bundled Git Bash output: $bashText"
    }
    Write-Host "Bundled Git Bash verified from space-containing path ($bundledBash)"

    # Verify embedded T3 resolves `CLAUDE_CODE_GIT_BASH_PATH` from the space-containing install dir with no system Git.
    $t3Dir = Join-Path $spaceDir 't3'
    $prevNodeEnv = $env:NODE_ENV
    try {
      $env:NODE_ENV = 'test'
      $t3Check = bun -e "import { embeddedT3FilesOf, t3LaunchOf } from './apps/server/src/agent-service/runtimes/t3/t3-server'; const launch = t3LaunchOf({ base: 'C:\\\\Life data\\\\t3', files: embeddedT3FilesOf(process.argv[1], true), now: 0, port: 46204, secrets: { bootstrapSecret: 'b'.repeat(64), readinessSecret: 'r'.repeat(64) } }, true); console.log(launch.env.CLAUDE_CODE_GIT_BASH_PATH ?? '');" $t3Dir
    } finally {
      if ($null -eq $prevNodeEnv) { Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue } else { $env:NODE_ENV = $prevNodeEnv }
    }
    if ($LASTEXITCODE -ne 0) { throw "Embedded T3 Git Bash resolution check failed (exit $LASTEXITCODE)" }
    $resolvedT3Bash = ($t3Check | Out-String).Trim()
    if ($resolvedT3Bash -ne $bundledBash) {
      throw "Embedded T3 resolved '$resolvedT3Bash' instead of '$bundledBash'"
    }
    Write-Host "Embedded T3 resolved bundled Git Bash: $resolvedT3Bash"

    # Verify compiled `life.exe` itself wires `CLAUDE_CODE_GIT_BASH_PATH` into `sign-in claude` from a path with spaces
    # without system Git on PATH and reaches Claude authentication cleanly (synthetic local stub, zero network).
    $probeRoot = Join-Path $env:RUNNER_TEMP 'life-claude-bash-probe'
    if (Test-Path -LiteralPath $probeRoot) { Remove-Item -LiteralPath $probeRoot -Recurse -Force }
    $probeHome = Join-Path $probeRoot 'home'
    $probeBin = Join-Path $probeHome '.local\bin'
    New-Item -ItemType Directory -Force -Path $probeBin | Out-Null
    $stubSrc = Join-Path $probeRoot 'claude-stub.ts'
    $stubExe = Join-Path $probeBin 'claude.exe'
    $markerFile = Join-Path $probeRoot 'logged-in.flag'
    $stubLogFile = Join-Path $probeRoot 'stub.log'
    $expectedBashJson = $bundledBash | ConvertTo-Json -Compress
    $markerFileJson = $markerFile | ConvertTo-Json -Compress
    $stubLogFileJson = $stubLogFile | ConvertTo-Json -Compress
    $stubCode = @"
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const expectedBash = $expectedBashJson;
const actualBash = process.env.CLAUDE_CODE_GIT_BASH_PATH ?? "";
const marker = $markerFileJson;
const stubLog = $stubLogFileJson;
if (!actualBash || actualBash.toLowerCase() !== expectedBash.toLowerCase()) {
  const msg = "unexpected CLAUDE_CODE_GIT_BASH_PATH: actual=" + actualBash + " expected=" + expectedBash;
  appendFileSync(stubLog, msg + "\n");
  console.error(msg);
  process.exit(9);
}
const probe = Bun.spawnSync([actualBash, "-lc", 'cygpath -u "C:\\Program Files\\Life Test"'], { stdout: "pipe", stderr: "pipe" });
if (probe.exitCode !== 0 || !probe.stdout.toString().includes("/c/Program Files/Life Test")) {
  const msg = "bundled bash failed inside claude stub (exit " + probe.exitCode + "): " + probe.stderr.toString();
  appendFileSync(stubLog, msg + "\n");
  console.error(msg);
  process.exit(10);
}
if (args[0] === "auth" && args[1] === "status") {
  const loggedIn = existsSync(marker);
  console.log(JSON.stringify(loggedIn ? { loggedIn: true, authMethod: "claude.ai" } : { loggedIn: false }));
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "login") {
  console.log("https://claude.ai/oauth/authorize?" + "a".repeat(48));
  writeFileSync(marker, "ok");
  process.exit(0);
}
process.exit(0);
"@
    Set-Content -LiteralPath $stubSrc -Value $stubCode -Encoding UTF8
    bun build --compile $stubSrc --outfile $stubExe
    if ($LASTEXITCODE -ne 0) { throw "Could not compile synthetic claude.exe probe" }
    $prevUserProfile = $env:USERPROFILE
    $prevHome = $env:HOME
    $prevDataDir = $env:LIFE_OWNER_DATA_DIR
    $prevStateDir = $env:LIFE_STATE_DIR
    $prevMachineDir = $env:LIFE_MACHINE_DIR
    try {
      $env:USERPROFILE = $probeHome
      $env:HOME = $probeHome
      $env:LIFE_OWNER_DATA_DIR = Join-Path $probeRoot 'data'
      $env:LIFE_STATE_DIR = Join-Path $probeRoot 'state'
      $env:LIFE_MACHINE_DIR = Join-Path $probeRoot 'machine'
      # Strip bundledGitCmd back out so `life.exe` itself (not this script) must supply Git + CLAUDE_CODE_GIT_BASH_PATH.
      $env:PATH = $cleanPath
      Remove-Item Env:CLAUDE_CODE_GIT_BASH_PATH -ErrorAction SilentlyContinue
      # life.exe is compiled with --windows-hide-console (GUI subsystem), so its streams go through files and wait explicitly.
      $lifeInSpaces = Join-Path $spaceDir 'life.exe'
      $signInOutFile = Join-Path $probeRoot 'sign-in.out'
      $signInErrFile = Join-Path $probeRoot 'sign-in.err'
      $signInRun = Start-Process -FilePath $lifeInSpaces -ArgumentList @('sign-in', 'claude') -RedirectStandardOutput $signInOutFile -RedirectStandardError $signInErrFile -PassThru
      $null = $signInRun.Handle
      if (-not $signInRun.WaitForExit(120000)) {
        $signInRun.Kill($true)
        throw 'Compiled life.exe sign-in claude timed out'
      }
      $signInCode = $signInRun.ExitCode
      $signInStdout = if (Test-Path -LiteralPath $signInOutFile) { Get-Content -LiteralPath $signInOutFile -Raw } else { '' }
      $signInStderr = if (Test-Path -LiteralPath $signInErrFile) { Get-Content -LiteralPath $signInErrFile -Raw } else { '' }
      $stubDiag = if (Test-Path -LiteralPath $stubLogFile) { Get-Content -LiteralPath $stubLogFile -Raw } else { '' }
      if ($signInCode -ne 0 -or $signInStdout -notmatch 'open: https://claude\.ai/oauth/authorize\?a{48}') {
        throw "Compiled life.exe sign-in claude failed (exit $signInCode): stdout=[$signInStdout] stderr=[$signInStderr] stub=[$stubDiag]"
      }
      Write-Host "Compiled life.exe sign-in claude reached authentication with bundled Git Bash from space-containing path"
    } finally {
      $env:USERPROFILE = $prevUserProfile
      if ($null -eq $prevHome) { Remove-Item Env:HOME -ErrorAction SilentlyContinue } else { $env:HOME = $prevHome }
      if ($null -eq $prevDataDir) { Remove-Item Env:LIFE_OWNER_DATA_DIR -ErrorAction SilentlyContinue } else { $env:LIFE_OWNER_DATA_DIR = $prevDataDir }
      if ($null -eq $prevStateDir) { Remove-Item Env:LIFE_STATE_DIR -ErrorAction SilentlyContinue } else { $env:LIFE_STATE_DIR = $prevStateDir }
      if ($null -eq $prevMachineDir) { Remove-Item Env:LIFE_MACHINE_DIR -ErrorAction SilentlyContinue } else { $env:LIFE_MACHINE_DIR = $prevMachineDir }
      Remove-Item -LiteralPath $probeRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
    foreach ($scope in @('User', 'Machine')) {
      if ([Environment]::GetEnvironmentVariable('CLAUDE_CODE_GIT_BASH_PATH', $scope)) {
        throw "Life mutated $scope CLAUDE_CODE_GIT_BASH_PATH during sign-in claude"
      }
    }
  } finally {
    $env:PATH = $prevPath
    if ($null -eq $prevGitBash) {
      Remove-Item Env:CLAUDE_CODE_GIT_BASH_PATH -ErrorAction SilentlyContinue
    } else {
      $env:CLAUDE_CODE_GIT_BASH_PATH = $prevGitBash
    }
  }
} finally {
  foreach ($sub in $spaceSubdirs) {
    $link = Join-Path $spaceDir $sub
    if (Test-Path -LiteralPath $link) {
      try { [System.IO.Directory]::Delete($link) } catch {}
    }
  }
  Remove-Item -LiteralPath $spaceDir -Recurse -Force -ErrorAction SilentlyContinue
}

# The version and names Bun compiled in on Windows (`--windows-*`), and the icon: every image of tray.ico among the exe's
# RT_ICON resources, byte for byte.
$info = (Get-Item -LiteralPath $exe).VersionInfo
Write-Host "life.exe: FileVersion $($info.FileVersion), ProductVersion $($info.ProductVersion), FileDescription '$($info.FileDescription)', ProductName '$($info.ProductName)'"
if ($info.FileVersion -notlike "$Version*" -or $info.ProductVersion -notlike "$Version*") { throw "life.exe does not carry version $Version" }
if ($info.FileDescription -ne 'Life' -or $info.ProductName -ne 'Life') { throw 'life.exe is not named Life (Task Manager shows its description)' }
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class IconResources {
  delegate bool EnumName(IntPtr module, IntPtr type, IntPtr name, IntPtr param);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
  [DllImport("kernel32")] static extern bool FreeLibrary(IntPtr module);
  [DllImport("kernel32")] static extern bool EnumResourceNames(IntPtr module, IntPtr type, EnumName callback, IntPtr param);
  [DllImport("kernel32")] static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);
  [DllImport("kernel32")] static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
  [DllImport("kernel32")] static extern IntPtr LockResource(IntPtr data);
  [DllImport("kernel32")] static extern uint SizeofResource(IntPtr module, IntPtr resource);
  public static List<string> Of(string file) {
    // LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE: read, never run.
    IntPtr module = LoadLibraryEx(file, IntPtr.Zero, 0x22);
    if (module == IntPtr.Zero) { throw new System.ComponentModel.Win32Exception(); }
    var found = new List<string>();
    try {
      // RT_ICON = 3.
      EnumResourceNames(module, (IntPtr)3, (m, type, name, param) => {
        IntPtr resource = FindResource(m, name, type);
        uint size = SizeofResource(m, resource);
        var bytes = new byte[size];
        Marshal.Copy(LockResource(LoadResource(m, resource)), bytes, 0, (int)size);
        found.Add(Convert.ToBase64String(bytes));
        return true;
      }, IntPtr.Zero);
    } finally { FreeLibrary(module); }
    return found;
  }
}
'@
$inExe = [IconResources]::Of($exe)
$ico = [IO.File]::ReadAllBytes($Icon)
$images = [BitConverter]::ToUInt16($ico, 4)
for ($i = 0; $i -lt $images; $i++) {
  $entry = 6 + 16 * $i
  $size = [BitConverter]::ToUInt32($ico, $entry + 8)
  $offset = [BitConverter]::ToUInt32($ico, $entry + 12)
  $image = [Convert]::ToBase64String($ico, $offset, $size)
  if ($inExe -notcontains $image) { throw "life.exe lacks image $($i + 1) of Life's icon ($($inExe.Count) icon images in the exe)" }
}
Write-Host "life.exe carries version $Version and all $images images of Life's icon"
