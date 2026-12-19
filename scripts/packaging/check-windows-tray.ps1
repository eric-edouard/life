param([Parameter(Mandatory = $true)][string]$Out)
# The tray's desktop probe, on a disposable Windows runner: a screenshot proves the interactive desktop; tray.ps1, fed one
# menu by a fake supervisor that then goes silent, must log `menu` then `frozen`; then UI Automation opens its menu from the
# notification area and clicks "Copy diagnostics..." (a zip of Logs on the Desktop) and "Restart Life" (the fake ends).
# Synthetic only: made-up rows, a sleeping process for the supervisor, a temporary Logs folder.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This probe requires a disposable Windows runner.'
}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ProbeMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  public static void Click(int x, int y) { SetCursorPos(x, y); mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
}
"@
[void](New-Item -ItemType Directory -Force -Path $Out)
$logs = Join-Path $Out 'Logs'
[void](New-Item -ItemType Directory -Force -Path $logs)
$trayLog = Join-Path $logs 'tray.log'
$checkLog = Join-Path $Out 'check.log'
Set-Content -LiteralPath $checkLog -Value 'made-up speech check'
$ellipsis = [char]0x2026

function Shot([string]$name) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
    $bmp.Save((Join-Path $Out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  } finally { $g.Dispose(); $bmp.Dispose() }
  Write-Host "Screenshot $name ($($b.Width)x$($b.Height))"
}

function WaitFor([string]$what, [int]$seconds, [scriptblock]$done) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) {
    $r = & $done
    if ($r) { return $r }
    Start-Sleep -Milliseconds 250
  }
  throw "Timed out after ${seconds}s waiting for $what"
}

function TrayStates { if (Test-Path -LiteralPath $trayLog) { @(Get-Content -LiteralPath $trayLog | ForEach-Object { ($_ -split ' ', 2)[1] }) } else { @() } }

Shot 'desktop'

# A child's log held open for writing, as Life's children keep theirs: "Copy diagnostics..." must still read it.
$held = [System.IO.File]::Open((Join-Path $logs 'life-gateway.log'), 'Append', 'Write', 'ReadWrite')
$heldBytes = [System.Text.Encoding]::UTF8.GetBytes("made-up gateway line`r`n")
$held.Write($heldBytes, 0, $heldBytes.Length); $held.Flush()

$fake = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile -Command Start-Sleep -Seconds 900' -WindowStyle Hidden -PassThru
$dir = Join-Path $PWD 'apps\server\src\host\windows'
$psi = New-Object System.Diagnostics.ProcessStartInfo 'powershell.exe'
$psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$dir\tray.ps1`" -Icon `"$dir\tray.ico`" -BrokenIcon `"$dir\tray-broken.ico`" -SupervisorPid $($fake.Id) -Exe `"$env:SystemRoot\System32\whoami.exe`" -Logs `"$logs`" -CheckLog `"$checkLog`" -FrozenAfterTicks 10"
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$tray = [System.Diagnostics.Process]::Start($psi)
$clicks = $tray.StandardOutput.ReadToEndAsync()
try {
  WaitFor 'the tray to start' 30 { (TrayStates) -contains 'started' } | Out-Null
  $tray.StandardInput.WriteLine('{"broken":false,"rows":[{"dot":"ok","text":"Example source"}]}')
  $tray.StandardInput.Flush()
  # Then silent: 10 ticks of 400 ms, so frozen within seconds; 30 s is the bound.
  $states = WaitFor 'menu then frozen in tray.log' 30 {
    $s = TrayStates
    $m = [array]::IndexOf($s, 'menu')
    if ($m -ge 0 -and [array]::LastIndexOf($s, 'frozen') -gt $m) { $s }
  }
  Write-Host "tray.log states: $($states -join ', ')"
  Shot 'frozen'

  # UI Automation: the tray's icon in the notification area, or behind its chevron.
  $AE = [System.Windows.Automation.AutomationElement]
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $root = $AE::RootElement
  function LifeIcon {
    foreach ($w in $root.FindAll('Children', $all)) {
      if ($w.Current.ClassName -notin @('Shell_TrayWnd', 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland')) { continue }
      foreach ($e in $w.FindAll('Descendants', $all)) { if ($e.Current.Name -like 'Life*') { return $e } }
    }
  }
  function TreeNames {
    foreach ($w in $root.FindAll('Children', $all)) {
      if ($w.Current.ClassName -notin @('Shell_TrayWnd', 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland')) { continue }
      Write-Host "[$($w.Current.ClassName)]"
      foreach ($e in $w.FindAll('Descendants', $all)) { Write-Host "  $($e.Current.ControlType.ProgrammaticName) '$($e.Current.Name)' id=$($e.Current.AutomationId)" }
    }
  }
  function MenuItem([string]$name) {
    foreach ($w in $root.FindAll('Children', $all)) {
      foreach ($e in $w.FindAll('Descendants', (New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)))) {
        if ($e.Current.Name -eq $name) { return $e }
      }
    }
  }
  function OpenMenu([string]$item) {
    $icon = LifeIcon
    if (-not $icon) {
      foreach ($e in $root.FindFirst('Children', (New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, 'Shell_TrayWnd'))).FindAll('Descendants', $all)) {
        if ($e.Current.Name -match 'hidden icons|Notification Chevron') {
          Write-Host "Opening the overflow: '$($e.Current.Name)'"
          try { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { $r = $e.Current.BoundingRectangle; [ProbeMouse]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) }
          Start-Sleep -Seconds 1
          break
        }
      }
      $icon = LifeIcon
    }
    if (-not $icon) { TreeNames; throw 'UI Automation found no Life icon in the notification area' }
    Write-Host "Found the icon: '$($icon.Current.Name)' ($($icon.Current.ControlType.ProgrammaticName))"
    $r = $icon.Current.BoundingRectangle
    [ProbeMouse]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
    try { return (WaitFor "the menu's '$item'" 10 { MenuItem $item }) } catch { TreeNames; throw }
  }

  $copy = OpenMenu "Copy diagnostics$ellipsis"
  Shot 'menu-open'
  $copy.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  $desktop = [Environment]::GetFolderPath('Desktop')
  $zip = WaitFor 'the diagnostics zip on the Desktop' 30 { Get-ChildItem -LiteralPath $desktop -Filter 'Life diagnostics *.zip' | Select-Object -First 1 }
  WaitFor 'diagnostics-copied in tray.log' 10 { (TrayStates) -contains 'diagnostics-copied' } | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zipped = [System.IO.Compression.ZipFile]::OpenRead($zip.FullName)
  $names = @($zipped.Entries | ForEach-Object Name)
  $zipped.Dispose()
  Write-Host "Zipped: $($names -join ', ')"
  foreach ($want in @('tray.log', 'life-gateway.log', 'check.log')) { if ($names -notcontains $want) { throw "The diagnostics zip has no $want" } }
  Copy-Item -LiteralPath $zip.FullName -Destination $Out

  $restart = OpenMenu 'Restart Life'
  $restart.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  WaitFor 'restart-clicked in tray.log' 10 { (TrayStates) -contains 'restart-clicked' } | Out-Null
  WaitFor 'the fake supervisor to end' 30 { $fake.Refresh(); $fake.HasExited } | Out-Null
  Write-Host 'Restart Life ended the frozen supervisor'
  Shot 'after-restart'
} finally {
  $held.Dispose()
  if (-not $tray.HasExited) { $tray.Kill() }
  if (-not $fake.HasExited) { $fake.Kill() }
  Write-Host "Tray stdout: $($clicks.Result)"
}
