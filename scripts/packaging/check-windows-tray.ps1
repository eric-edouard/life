param([Parameter(Mandatory = $true)][string]$Out)
# The tray's desktop probe, on a disposable Windows runner: a screenshot proves the interactive desktop; tray.ps1, fed one
# menu by a fake supervisor that then goes silent, must log `menu` then `frozen`; then UI Automation finds its icon in the
# notification area, a real click opens its menu, Active Accessibility clicks "AI accounts..." on the live menu (its click on stdout), then "Save diagnostics" (the fixed summary zipped in Downloads, no log) and "Restart Life" (the fake ends).
# Between them, the folder windows of "Voice recordings..." and "Export recordings..." on made-up folders: in front, cancelled
# without a word to the supervisor, the menu answering beside one, an accented folder handed over whole, and one picked
# while frozen refused.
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
  public delegate bool EachWindow(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int max);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  // A text field's words (WM_SETTEXT).
  public static void Write(IntPtr field, string words) { SendMessage(field, 0xC, IntPtr.Zero, words); }
  // Windows' own dialogs: button 1 is OK or Save, button 2 Cancel (BM_CLICK).
  public static bool Press(IntPtr dialog, int button) { var b = GetDlgItem(dialog, button); return b != IntPtr.Zero && PostMessage(b, 0xF5, IntPtr.Zero, IntPtr.Zero); }
  static bool IsDialog(IntPtr h) { var s = new System.Text.StringBuilder(64); GetClassName(h, s, 64); return s.ToString() == "#32770"; }
  public static System.Collections.Generic.List<IntPtr> DialogsOf(int process) { return Of(process, true); }
  // The visible top-level windows of one process but its dialogs: UIA's desktop children leave out a WinForms menu's popup.
  public static System.Collections.Generic.List<IntPtr> WindowsOf(int process) { return Of(process, false); }
  static System.Collections.Generic.List<IntPtr> Of(int process, bool dialogs) {
    var found = new System.Collections.Generic.List<IntPtr>();
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid); if (pid == process && IsWindowVisible(h) && IsDialog(h) == dialogs) found.Add(h); return true; }, IntPtr.Zero);
    return found;
  }
  public static void RightClick(int x, int y) { SetCursorPos(x, y); mouse_event(8, 0, 0, 0, UIntPtr.Zero); mouse_event(16, 0, 0, 0, UIntPtr.Zero); }
}
"@
# The menu's items through Active Accessibility, the API UIA bridges: the managed UIA client sees a WinForms menu's popup as
# an empty pane (its items are MSAA children only), so its items are named and clicked here.
Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Accessibility;
public static class ProbeAcc {
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, uint id, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible a, int start, int count, [Out] object[] kids, out int got);
  // The items of a window, each with what is done to it: its default action, or its selection.
  static IEnumerable<KeyValuePair<string, Action>> Items(IntPtr h, bool select = false) {
    var iid = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
    object o;
    if (AccessibleObjectFromWindow(h, 0xFFFFFFFC, ref iid, out o) != 0) yield break;
    var acc = (IAccessible)o;
    var kids = new object[acc.accChildCount];
    int got;
    AccessibleChildren(acc, 0, kids.Length, kids, out got);
    for (int i = 0; i < got; i++) {
      var child = kids[i] as IAccessible;
      if (child != null) { var c = child; yield return new KeyValuePair<string, Action>(c.get_accName(0), () => { if (select) c.accSelect(3, 0); else c.accDoDefaultAction(0); }); }
      else if (kids[i] is int) { var id = (int)kids[i]; yield return new KeyValuePair<string, Action>(acc.get_accName(id), () => { if (select) acc.accSelect(3, id); else acc.accDoDefaultAction(id); }); }
    }
  }
  public static string[] Names(IntPtr h) { var n = new List<string>(); foreach (var i in Items(h)) n.Add(i.Key); return n.ToArray(); }
  public static bool Select(IntPtr h, string name) { foreach (var i in Items(h, true)) if (i.Key == name) { i.Value(); return true; } return false; }
  public static bool Do(IntPtr h, string name) { foreach (var i in Items(h)) if (i.Key == name) { i.Value(); return true; } return false; }
}
"@
[void](New-Item -ItemType Directory -Force -Path $Out)
$logs = Join-Path $Out 'Logs'
[void](New-Item -ItemType Directory -Force -Path $logs)
$trayLog = Join-Path $logs 'tray.log'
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

# A child's log, which "Save diagnostics" must never take.
Set-Content -LiteralPath (Join-Path $logs 'life-gateway.log') -Value 'made-up gateway line'

$fake = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile -Command Start-Sleep -Seconds 900' -WindowStyle Hidden -PassThru
$dir = Join-Path $PWD 'apps\server\src\host\windows'
$psi = New-Object System.Diagnostics.ProcessStartInfo 'powershell.exe'
$psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$dir\tray.ps1`" -Icon `"$dir\tray.ico`" -BrokenIcon `"$dir\tray-broken.ico`" -SupervisorPid $($fake.Id) -Exe `"$env:SystemRoot\System32\whoami.exe`" -Logs `"$logs`" -FrozenAfterTicks 90"
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$tray = [System.Diagnostics.Process]::Start($psi)
$clicks = $tray.StandardOutput.ReadToEndAsync()
try {
  WaitFor 'the tray to start' 30 { (TrayStates) -contains 'started' } | Out-Null
  $menuLine = '{"broken":false,"showExportRecordings":true,"diagnostics":{"events":[{"at":"2026-01-01T00:00:00.000Z","operation":"minute","outcome":"failed","step":"supervisor"}],"summary":{"platform":"windows","schemaVersion":1}},"rows":[{"dot":"broken","failure":{"canRetry":true,"id":"nightly"},"text":"Example failure"},{"dot":"broken","opensLife":true,"text":"Example broken source"},{"dot":"ok","text":"Example source"}]}'
  function SendMenu { $tray.StandardInput.WriteLine($menuLine); $tray.StandardInput.Flush() }
  SendMenu
  WaitFor 'menu in tray.log' 30 { (TrayStates) -contains 'menu' } | Out-Null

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
  # The menu's item by its text, in a visible window of the tray's process (its menu's popup).
  function MenuItem([string]$name) {
    foreach ($h in [ProbeMouse]::WindowsOf($tray.Id)) {
      if ([ProbeAcc]::Names($h) -contains $name) { return @{ Handle = $h; Name = $name } }
    }
  }
  function TrayWindows {
    foreach ($h in [ProbeMouse]::WindowsOf($tray.Id)) {
      $w = $AE::FromHandle($h)
      Write-Host "tray window [$($w.Current.ClassName)] UIA $($w.Current.ControlType.ProgrammaticName), $($w.FindAll('Descendants', $all).Count) UIA descendants; MSAA items: $(([ProbeAcc]::Names($h)) -join ' | ')"
    }
  }
  # Its item clicked by its default action, as a screen reader would.
  function ClickItem($item) {
    if (-not [ProbeAcc]::Do($item.Handle, $item.Name)) { throw "The menu lost '$($item.Name)'" }
    Write-Host "Clicked '$($item.Name)' through accessibility"
  }
  function ShowOverflow {
    foreach ($e in $root.FindFirst('Children', (New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, 'Shell_TrayWnd'))).FindAll('Descendants', $all)) {
      if ($e.Current.Name -match 'hidden icons|Notification Chevron') {
        try { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { $r = $e.Current.BoundingRectangle; [ProbeMouse]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) }
        Start-Sleep -Seconds 1
        return
      }
    }
  }
  # Each way a person opens it, in turn, until the menu's item shows: a left click (the tray's own), UIA's Invoke, a right click.
  function OpenMenu([string]$item) {
    foreach ($how in @('left', 'invoke', 'right')) {
      $icon = LifeIcon
      if (-not $icon) { ShowOverflow; $icon = LifeIcon }
      if (-not $icon) { TreeNames; throw 'UI Automation found no Life icon in the notification area' }
      $r = $icon.Current.BoundingRectangle
      $x = [int]($r.X + $r.Width / 2); $y = [int]($r.Y + $r.Height / 2)
      Write-Host "Opening the menu by $how on '$($icon.Current.Name)' at $x,$y"
      switch ($how) {
        'invoke' { try { $icon.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { Write-Host "  no Invoke: $($_.Exception.Message)" } }
        'left' { [ProbeMouse]::Click($x, $y) }
        'right' { [ProbeMouse]::RightClick($x, $y) }
      }
      try {
        $found = WaitFor "the menu's '$item'" 5 { MenuItem $item }
        Write-Host "  menu opened by $how"
        TrayWindows
        return $found
      } catch {
        Shot "no-menu-$how"
        TrayWindows
        [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
      }
    }
    TreeNames
    foreach ($w in $root.FindAll('Children', $all)) { Write-Host "window [$($w.Current.ClassName)] '$($w.Current.Name)' $($w.Current.ControlType.ProgrammaticName)" }
    throw "No way opened the tray's menu to '$item'"
  }

  # The live menu, before it freezes: "AI accounts..." asks the supervisor for its page.
  $agents = OpenMenu "AI accounts$ellipsis"
  Shot 'menu-live'
  ClickItem $agents
  ClickItem (OpenMenu "Pair an app$ellipsis")

  # A row that needs him asks for Life's window; one that works asks for nothing (the clicks are read at the end).
  SendMenu
  Start-Sleep -Seconds 1
  $bullet = [char]0x25CF
  ClickItem (OpenMenu "$bullet Example broken source")
  ClickItem (OpenMenu "$bullet Example source")

  # The folder window one of the submenus opens, in front of everything.
  function OpenFolderWindow([string]$submenu, [string]$item) {
    # The supervisor's minute: without it the tray would call it frozen halfway.
    SendMenu
    Start-Sleep -Seconds 1
    ClickItem (OpenMenu $submenu)
    ClickItem (WaitFor "'$item' under '$submenu'" 5 { MenuItem $item })
    $h = WaitFor "the folder window of '$item'" 20 { [ProbeMouse]::DialogsOf($tray.Id) | Select-Object -First 1 }
    try { WaitFor "the folder window of '$item' in front" 5 { [ProbeMouse]::GetForegroundWindow() -eq $h } | Out-Null } finally { Shot "folder-$submenu" }
    Write-Host "'$item' opened '$($AE::FromHandle($h).Current.Name)' in front"
    return $h
  }
  function CloseFolderWindow($h, [int]$button) {
    if (-not [ProbeMouse]::Press($h, $button)) { throw "The folder window has no button $button" }
    WaitFor 'the folder window to close' 15 { [ProbeMouse]::DialogsOf($tray.Id).Count -eq 0 } | Out-Null
  }
  # One of the folder window's own controls, by its class and what it holds, or everything in the window, printed. UIA shows
  # Windows' own dialog controls as plain panes, so they are driven by their window's handle.
  function Control($h, [string]$class, [scriptblock]$is) {
    $where = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, $class)
    try {
      return WaitFor "the $class in the folder window" 15 {
        $AE::FromHandle($h).FindAll('Descendants', $where) | ForEach-Object { [IntPtr]$_.Current.NativeWindowHandle } | Where-Object $is | Select-Object -First 1
      }
    } catch {
      foreach ($e in $AE::FromHandle($h).FindAll('Descendants', $all)) { Write-Host "  $($e.Current.ControlType.ProgrammaticName) '$($e.Current.Name)' id=$($e.Current.AutomationId)" }
      throw
    }
  }
  $import = "Voice recordings$ellipsis"
  $export = "Export recordings$ellipsis"
  CloseFolderWindow (OpenFolderWindow 'Voice' $export) 2
  $window = OpenFolderWindow 'Imports' $import
  # The menu answers beside an open folder window: the small one, since "Save As" covers the tray's icon on this screen.
  ClickItem (OpenMenu "Set up Life$ellipsis")
  if ([ProbeMouse]::DialogsOf($tray.Id).Count -ne 1) { throw 'The menu closed the folder window' }
  CloseFolderWindow $window 2
  # Cafe with its accent, then a letter outside Windows' own code page.
  $accented = 'Caf' + [char]0xE9 + ' ' + [char]0x65E5 + ' sample'
  $folder = Join-Path ([Environment]::GetFolderPath('Desktop')) $accented
  [void](New-Item -ItemType Directory -Force -Path $folder)
  $exported = Join-Path $folder ('Copies d' + [char]0x2019 + [char]0xE9 + 't' + [char]0xE9)
  $window = OpenFolderWindow 'Voice' $export
  [ProbeMouse]::Write((Control $window 'Edit' { $AE::FromHandle($_).Current.Name -like 'Voice export*' }), $exported)
  CloseFolderWindow $window 1
  $window = OpenFolderWindow 'Imports' $import
  if (-not [ProbeAcc]::Select((Control $window 'SysTreeView32' { [ProbeAcc]::Names($_) -contains $accented }), $accented)) { throw "The folder window lost '$accented'" }
  Start-Sleep -Seconds 1
  Shot 'folder-picked'
  CloseFolderWindow $window 1

  # Under a failure, "Try again".
  SendMenu
  Start-Sleep -Seconds 1
  ClickItem (OpenMenu '      Try again')
  # A folder window still open when Life freezes.
  $window = OpenFolderWindow 'Voice' $export
  # Then silent: 90 ticks of 400 ms, so frozen within 40 s; 60 s is the bound.
  $states = WaitFor 'menu then frozen in tray.log' 60 {
    $s = TrayStates
    $m = [array]::LastIndexOf($s, 'menu')
    if ($m -ge 0 -and [array]::LastIndexOf($s, 'frozen') -gt $m) { $s }
  }
  Write-Host "tray.log states: $($states -join ', ')"
  Shot 'frozen'

  # Its folder, picked while nobody reads it: refused, and never handed over later.
  if ((TrayStates) -contains 'folder-window-failed') { throw 'A folder window failed before Life froze' }
  CloseFolderWindow $window 1
  WaitFor 'folder-window-failed in tray.log' 10 { (TrayStates) -contains 'folder-window-failed' } | Out-Null
  Write-Host 'Frozen: a folder picked in an open window is refused'

  # Frozen, the recordings are greyed out: clicked anyway, they open no folder window.
  foreach ($greyed in @(@('Imports', $import), @('Voice', $export))) {
    ClickItem (OpenMenu $greyed[0])
    $item = WaitFor "'$($greyed[1])' under '$($greyed[0])'" 5 { MenuItem $greyed[1] }
    Shot "frozen-$($greyed[0])"
    try { [void][ProbeAcc]::Do($item.Handle, $item.Name) } catch { Write-Host "  refused: $($_.Exception.Message)" }
    Start-Sleep -Seconds 3
    if ([ProbeMouse]::DialogsOf($tray.Id).Count -ne 0) { throw "'$($greyed[1])' opened a folder window while Life is frozen" }
    1..2 | ForEach-Object { [System.Windows.Forms.SendKeys]::SendWait('{ESC}') }
  }
  Write-Host 'Frozen: import and export are greyed out'

  $copy = OpenMenu "Save diagnostics"
  Shot 'menu-open'
  ClickItem $copy
  $downloads = Join-Path $env:USERPROFILE 'Downloads'
  $zip = WaitFor 'the diagnostics zip in Downloads' 30 { Get-ChildItem -LiteralPath $downloads -Filter 'Life diagnostics *.zip' -ErrorAction SilentlyContinue | Select-Object -First 1 }
  WaitFor 'diagnostics-copied in tray.log' 10 { (TrayStates) -contains 'diagnostics-copied' } | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zipped = [System.IO.Compression.ZipFile]::OpenRead($zip.FullName)
  $names = @($zipped.Entries | ForEach-Object Name)
  $reader = New-Object System.IO.StreamReader($zipped.GetEntry('setup-summary.json').Open())
  $summary = $reader.ReadToEnd() | ConvertFrom-Json
  $reader.Dispose()
  $zipped.Dispose()
  Write-Host "Zipped: $($names -join ', ')"
  if ((($names | Sort-Object) -join ',') -ne 'setup-events.json,setup-summary.json') { throw "The diagnostics zip holds something else than the fixed summary: $($names -join ', ')" }
  if ($summary.supervisorFrozen -ne $true) { throw 'The summary does not say the supervisor is frozen' }
  Copy-Item -LiteralPath $zip.FullName -Destination $Out

  $restart = OpenMenu 'Restart Life'
  ClickItem $restart
  WaitFor 'restart-clicked in tray.log' 10 { (TrayStates) -contains 'restart-clicked' } | Out-Null
  WaitFor 'the fake supervisor to end' 30 { $fake.Refresh(); $fake.HasExited } | Out-Null
  Write-Host 'Restart Life ended the frozen supervisor'
  Shot 'after-restart'
} finally {
  if (-not $tray.HasExited) { $tray.Kill() }
  if (-not $fake.HasExited) { $fake.Kill() }
  Write-Host "Tray stdout: $($clicks.Result)"
}
if ($clicks.Result -notmatch '\{"click":"agent-accounts"\}') { throw 'AI accounts wrote no click to the supervisor' }
if ($clicks.Result -notmatch '\{"click":"pair-an-app"\}') { throw 'Pair an app wrote no click to the supervisor' }
if ($clicks.Result -notmatch '\{"click":"failure-retry:nightly"\}') { throw 'Try again wrote no click to the supervisor' }
if ($clicks.Result -notmatch '\{"click":"set-up-life"\}') { throw 'The menu did not answer beside an open folder window' }
# Every click in its order, and no other: the healthy row's wrote none.
$said = @($clicks.Result -split "`r?`n" | Where-Object { $_ -like '{"click":*' } | ForEach-Object { ($_ | ConvertFrom-Json).click })
if (($said -join ' ') -cne 'agent-accounts pair-an-app open-life set-up-life failure-retry:nightly') { throw "The tray's clicks were: $($said -join ', ')" }
Write-Host 'Rows: the broken one asked for Life''s window, the healthy one for nothing'
# The two picks and nothing else: both cancelled windows said nothing, nor did the one picked while frozen.
$picks = @($clicks.Result -split "`r?`n" | Where-Object { $_ -like '{"recordings":*' } | ForEach-Object { ($_ | ConvertFrom-Json).recordings } | ForEach-Object { "$($_.action) $($_.path)" })
if (($picks -join "`n") -cne "export $exported`nimport $folder") { throw "The folder windows sent something else: $($picks -join ', ')" }
Write-Host 'Folder windows: two cancelled in silence, two accented folders handed over whole'
