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
$app = Invoke-RestMethod "$base/app" -Headers @{ Authorization = 'Bearer ' + $url.Fragment.Substring(1) } -TimeoutSec 30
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
$spaceJunction = Join-Path $env:RUNNER_TEMP 'Life Space Check'
if (Test-Path -LiteralPath $spaceJunction) { Remove-Item -LiteralPath $spaceJunction -Force }
New-Item -ItemType Junction -Path $spaceJunction -Target $installDir | Out-Null
try {
  $prevPath = $env:PATH
  $prevGitBash = $env:CLAUDE_CODE_GIT_BASH_PATH
  try {
    # Strip any runner-installed Git from PATH so only Life's bundled Git + Bash can answer.
    $cleanPath = ($prevPath -split ';' | Where-Object { $_ -and $_ -notmatch '(?i)\\git(\\|$)' }) -join ';'
    $env:PATH = $cleanPath
    Remove-Item Env:CLAUDE_CODE_GIT_BASH_PATH -ErrorAction SilentlyContinue
    $bundledBash = Join-Path $spaceJunction 'tools\git\bin\bash.exe'
    $bundledGitCmd = Join-Path $spaceJunction 'tools\git\cmd'
    $env:PATH = "$bundledGitCmd;$cleanPath"
    $bashOut = & $bundledBash -lc 'cygpath -u "C:\Program Files\Life Test" && git --version'
    if ($LASTEXITCODE -ne 0) { throw "Bundled Git Bash failed (exit $LASTEXITCODE)" }
    $bashText = ($bashOut | Out-String)
    if ($bashText -notmatch '/c/Program Files/Life Test' -or $bashText -notmatch 'git version') {
      throw "Unexpected bundled Git Bash output: $bashText"
    }
    Write-Host "Bundled Git Bash verified from space-containing path ($bundledBash)"
  } finally {
    $env:PATH = $prevPath
    if ($null -eq $prevGitBash) {
      Remove-Item Env:CLAUDE_CODE_GIT_BASH_PATH -ErrorAction SilentlyContinue
    } else {
      $env:CLAUDE_CODE_GIT_BASH_PATH = $prevGitBash
    }
  }
} finally {
  Remove-Item -LiteralPath $spaceJunction -Force -ErrorAction SilentlyContinue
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
