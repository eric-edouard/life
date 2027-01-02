param(
  [ValidateSet('desktop','recovery','recovery-rollback','recovery-repair')][string]$Mode = 'desktop',
  [Parameter(Mandatory = $true)][string]$Old,
  [Parameter(Mandatory = $true)][string]$Feed,
  [Parameter(Mandatory = $true)][string]$NewExe
)
# The update from N to N+1 on a disposable Windows runner, with no network feed (G3): install N from $Old, set it up
# with synthetic data and pair an app, then run its supervisor with LIFE_UPDATE_FEED (update.ts) at local feeds holding
# N+1 with ReleaseNotes. Without any auto-accept bypass, drive the native tray and update prompt through Windows UI
# Automation and Active Accessibility: verify no download before acceptance, choose Later, reopen from the tray menu,
# accept a bad-hash package and assert verification fails and recovers cleanly, then repeat Later + tray reopen + Update
# against the valid feed and assert safe idle handoff and survival of the paired app, settings and data.
# Never print the local key, the pairing code or a token.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'This check requires a disposable Windows runner.'
}
$root = Join-Path $env:LOCALAPPDATA 'LifeApp'
$exe = Join-Path $root 'current/life.exe'
$life = Join-Path $env:LOCALAPPDATA 'Life'
$settingsFile = Join-Path $life 'state/settings.json'
$origin = 'http://127.0.0.1:46200'
$ps5 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$newHash = (Get-FileHash -LiteralPath $NewExe).Hash
$newPackage = Get-ChildItem -LiteralPath $Feed -File -Filter '*-full.nupkg' | Select-Object -First 1
if (!$newPackage) { throw 'The feed holds no full package' }
if ((Test-Path $root) -or (Test-Path $life)) { throw 'Expected a PC without Life' }
$offered = (Get-Content -LiteralPath (Join-Path $Feed 'releases.win.json') -Raw | ConvertFrom-Json).Assets | Where-Object Type -eq 'Full' | Select-Object -First 1
if (!$offered -or !$offered.Version) { throw 'The feed names no Full release version' }
$offeredVersion = [string]$offered.Version
$releaseNotes = "Faster startup`nSafer update prompt"
$verifyError = 'The update package failed verification. Nothing was installed.'

# Windows PowerShell 5.1 helper for UI Automation + Active Accessibility (same runtime proven by check-windows-tray.ps1),
# so this script works identically when invoked from pwsh 7 on windows-latest.
$uiaHelper = Join-Path $env:RUNNER_TEMP 'life-update-uia.ps1'
$uiaScript = @'
param(
  [Parameter(Mandatory = $true)][string]$Action,
  [Parameter(Mandatory = $true)][int]$TrayPid,
  [string]$Target = '',
  [switch]$WithEllipsis,
  [int]$TimeoutSeconds = 60
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class UpdateProbeWin {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  public static void Click(int x, int y) { SetCursorPos(x, y); mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
  public static void RightClick(int x, int y) { SetCursorPos(x, y); mouse_event(8, 0, 0, 0, UIntPtr.Zero); mouse_event(16, 0, 0, 0, UIntPtr.Zero); }
  public delegate bool EachWindow(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EachWindow f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, UIntPtr n, StringBuilder buffer, uint flags, uint ms, out UIntPtr result);
  public sealed class Control {
    public IntPtr Handle;
    public string Caption, Kind;
    public bool Enabled;
  }
  // Foreign WinForms children: GetWindowText only reads top-level captions across processes.
  public static Control[] VisibleChildren(IntPtr parent, int process) {
    var found = new List<Control>();
    EnumChildWindows(parent, (h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid != process || !IsWindowVisible(h)) return true;
      var cls = new StringBuilder(128);
      GetClassName(h, cls, cls.Capacity);
      var text = new StringBuilder(4096);
      UIntPtr result;
      if (SendMessageTimeout(h, 0x000D, (UIntPtr)4096u, text, 2, 1000, out result) != IntPtr.Zero)
        found.Add(new Control { Handle = h, Caption = text.ToString(), Kind = cls.ToString(), Enabled = IsWindowEnabled(h) });
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  public static List<IntPtr> WindowsOf(int process) {
    var found = new List<IntPtr>();
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid); if (pid == process && IsWindowVisible(h)) found.Add(h); return true; }, IntPtr.Zero);
    return found;
  }
  public static string[] AllWindowsOf(int process) {
    var found = new List<string>();
    EnumWindows((h, l) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (pid == process) {
        var cls = new StringBuilder(128);
        var txt = new StringBuilder(128);
        GetClassName(h, cls, cls.Capacity);
        GetWindowText(h, txt, txt.Capacity);
        found.Add(string.Format("hwnd=0x{0:X} visible={1} class={2} title={3}", h.ToInt64(), IsWindowVisible(h), cls, txt));
      }
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
"@
Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Accessibility;
public static class UpdateProbeAcc {
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr h, uint id, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible a, int start, int count, [Out] object[] kids, out int got);
  static IEnumerable<KeyValuePair<string, Action>> Items(IntPtr h) {
    var iid = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
    object o;
    if (AccessibleObjectFromWindow(h, 0xFFFFFFFC, ref iid, out o) != 0) yield break;
    var acc = (IAccessible)o;
    var kids = new object[acc.accChildCount];
    int got;
    AccessibleChildren(acc, 0, kids.Length, kids, out got);
    for (int i = 0; i < got; i++) {
      var child = kids[i] as IAccessible;
      if (child != null) { var c = child; yield return new KeyValuePair<string, Action>(c.get_accName(0), () => c.accDoDefaultAction(0)); }
      else if (kids[i] is int) { var id = (int)kids[i]; yield return new KeyValuePair<string, Action>(acc.get_accName(id), () => acc.accDoDefaultAction(id)); }
    }
  }
  public static string[] Names(IntPtr h) { var n = new List<string>(); foreach (var i in Items(h)) n.Add(i.Key); return n.ToArray(); }
  public static bool Do(IntPtr h, string name) { foreach (var i in Items(h)) if (i.Key == name) { i.Value(); return true; } return false; }
}
"@

$AE = [System.Windows.Automation.AutomationElement]
$all = [System.Windows.Automation.Condition]::TrueCondition
$rootEl = $AE::RootElement

function DiagnoseTray {
  $alive = [bool](Get-Process -Id $TrayPid -ErrorAction SilentlyContinue)
  $wins = @([UpdateProbeWin]::AllWindowsOf($TrayPid))
  $winText = if ($wins.Count -gt 0) { $wins -join '; ' } else { '<none>' }
  return "trayPid=$TrayPid alive=$alive windows=[$winText] children=[$script:observed]"
}

function WaitFor([string]$what, [int]$seconds, [scriptblock]$done) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) {
    $r = & $done
    if ($r) { return $r }
    Start-Sleep -Milliseconds 250
  }
  throw "Timed out after ${seconds}s waiting for $what ($(DiagnoseTray))"
}

function FindPromptWindow {
  foreach ($w in $rootEl.FindAll('Children', $all)) {
    try {
      if ($w.Current.ProcessId -eq $TrayPid -and ($w.Current.AutomationId -eq 'LifeUpdatePrompt' -or $w.Current.Name -eq 'Update Life')) {
        return $w
      }
    } catch { }
  }
  foreach ($h in [UpdateProbeWin]::WindowsOf($TrayPid)) {
    try {
      $w = $AE::FromHandle($h)
      if ($w.Current.AutomationId -eq 'LifeUpdatePrompt' -or $w.Current.Name -eq 'Update Life') {
        return $w
      }
    } catch { }
  }
  return $null
}

# Inspect the actual child HWNDs. Control.Name is not a stable AutomationId on .NET Framework.
function ReadPromptState($win) {
  $controls = [UpdateProbeWin]::VisibleChildren([IntPtr]$win.Current.NativeWindowHandle, $TrayPid)
  $state = @{ heading = ''; notes = ''; status = ''; updateEnabled = $false; laterEnabled = $false }
  foreach ($control in $controls) {
    $caption = $control.Caption
    if ($control.Kind -like '*EDIT*') { $state.notes = $caption }
    elseif ($caption -eq 'Update') { $state.updateEnabled = $control.Enabled; $state.UpdateNowButton = $control.Handle.ToInt64() }
    elseif ($caption -eq 'Later') { $state.laterEnabled = $control.Enabled; $state.UpdateLaterButton = $control.Handle.ToInt64() }
    elseif ($caption -like 'Life * is available') { $state.heading = $caption }
    elseif ($caption) { $state.status = $caption }
  }
  $script:observed = ($controls | ForEach-Object { "$($_.Kind) enabled=$($_.Enabled) chars=$($_.Caption.Length)" }) -join '; '
  return $state
}

function LifeIcon {
  foreach ($w in $rootEl.FindAll('Children', $all)) {
    if ($w.Current.ClassName -notin @('Shell_TrayWnd', 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland')) { continue }
    foreach ($e in $w.FindAll('Descendants', $all)) {
      try { if ($e.Current.Name -like 'Life*') { return $e } } catch { }
    }
  }
  return $null
}

function ShowOverflow {
  $trayWnd = $rootEl.FindFirst('Children', (New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, 'Shell_TrayWnd')))
  if (-not $trayWnd) { return }
  foreach ($e in $trayWnd.FindAll('Descendants', $all)) {
    if ($e.Current.Name -match 'hidden icons|Notification Chevron') {
      try { $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch {
        $r = $e.Current.BoundingRectangle
        [UpdateProbeWin]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
      }
      Start-Sleep -Seconds 1
      return
    }
  }
}

function MenuItem([string]$name) {
  foreach ($h in [UpdateProbeWin]::WindowsOf($TrayPid)) {
    if ([UpdateProbeAcc]::Names($h) -contains $name) { return @{ Handle = $h; Name = $name } }
  }
  return $null
}

switch ($Action) {
  'read-prompt' {
    $state = WaitFor 'the populated Update Life prompt' $TimeoutSeconds {
      $win = FindPromptWindow
      if (-not $win) { return $null }
      $s = ReadPromptState $win
      if ($s.heading -and $s.notes -and $s.updateEnabled -and $s.laterEnabled) { return $s }
      return $null
    }
    $state | ConvertTo-Json -Compress
  }
  'wait-status' {
    $state = WaitFor "prompt status containing '$Target'" $TimeoutSeconds {
      $win = FindPromptWindow
      if (-not $win) { return $null }
      $s = ReadPromptState $win
      if ($s.status -like "*$Target*" -and $s.updateEnabled) { return $s }
      return $null
    }
    $state | ConvertTo-Json -Compress
  }
  'click-prompt' {
    $win = WaitFor 'the Update Life prompt' $TimeoutSeconds { FindPromptWindow }
    $btn = WaitFor "prompt button '$Target'" $TimeoutSeconds {
      $state = ReadPromptState $win
      if (!$state[$Target]) { return $null }
      $b = $AE::FromHandle([IntPtr]$state[$Target])
      if ($b -and $b.Current.IsEnabled) { return $b }
      return $null
    }
    try {
      $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    } catch {
      try { [void][UpdateProbeWin]::SetForegroundWindow([IntPtr]$win.Current.NativeWindowHandle) } catch { }
      Start-Sleep -Milliseconds 150
      $r = $btn.Current.BoundingRectangle
      [UpdateProbeWin]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
    }
    Write-Output "clicked:$Target"
  }
  'wait-prompt-closed' {
    WaitFor 'the Update Life prompt to close' $TimeoutSeconds {
      if ($null -eq (FindPromptWindow)) { return $true }
      return $null
    } | Out-Null
    Write-Output 'closed'
  }
  'open-tray-item' {
    $itemName = if ($WithEllipsis) { $Target + [char]0x2026 } else { $Target }
    $found = $null
    foreach ($how in @('left', 'invoke', 'right')) {
      $icon = LifeIcon
      if (-not $icon) { ShowOverflow; $icon = LifeIcon }
      if (-not $icon) { throw 'UI Automation found no Life icon in the notification area' }
      $r = $icon.Current.BoundingRectangle
      $x = [int]($r.X + $r.Width / 2); $y = [int]($r.Y + $r.Height / 2)
      switch ($how) {
        'invoke' { try { $icon.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { } }
        'left' { [UpdateProbeWin]::Click($x, $y) }
        'right' { [UpdateProbeWin]::RightClick($x, $y) }
      }
      try {
        $found = WaitFor "tray menu item '$itemName'" 5 { MenuItem $itemName }
        break
      } catch {
        [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
        Start-Sleep -Milliseconds 250
      }
    }
    if (-not $found) { throw "No way opened the tray menu to '$itemName' ($(DiagnoseTray))" }
    if (-not [UpdateProbeAcc]::Do($found.Handle, $found.Name)) { throw "Tray menu lost '$itemName'" }
    Write-Output "opened:$Target"
  }
  default {
    throw "Unknown action: $Action"
  }
}
'@
Set-Content -LiteralPath $uiaHelper -Value $uiaScript -Encoding Ascii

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
function Get-TrayPid {
  $p = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*tray.ps1*' } |
    Select-Object -First 1
  if ($p) { return [int]$p.ProcessId }
  return $null
}
# The supervisor and everything it started, from a clean slate.
function Stop-Life {
  Get-Process -Name life -ErrorAction SilentlyContinue | ForEach-Object { taskkill /F /T /PID $_.Id 2>&1 | Out-Null }
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*tray.ps1*' } |
    ForEach-Object { taskkill /F /T /PID $_.ProcessId 2>&1 | Out-Null }
  Wait-Until { !(Get-Process -Name life -ErrorAction SilentlyContinue) -and !(Test-Gateway) -and !(Get-TrayPid) } 60 'Life and tray to stop'
}
function Start-Life([string]$From) {
  $env:LIFE_UPDATE_FEED = $From
  try { $null = Start-Process -FilePath $exe -PassThru } finally { Remove-Item Env:LIFE_UPDATE_FEED }
  Wait-Until { (Test-Gateway) -and (Get-TrayPid) } 120 'the gateway and tray to start'
  return (Get-TrayPid)
}
function Read-LogTail([string]$Path, [int]$Lines = 12) {
  if (!(Test-Path -LiteralPath $Path)) { return '<missing>' }
  return ((Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue) -join ' | ')
}
function Invoke-Uia([string]$Action, [int]$TrayPid, [string]$Target = '', [switch]$WithEllipsis, [int]$Timeout = 60) {
  $argsList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $uiaHelper, '-Action', $Action, '-TrayPid', $TrayPid, '-TimeoutSeconds', $Timeout)
  if ($Target) { $argsList += @('-Target', $Target) }
  if ($WithEllipsis) { $argsList += '-WithEllipsis' }
  $output = & $ps5 @argsList 2>&1
  if ($LASTEXITCODE -ne 0) {
    $trayTail = Read-LogTail (Join-Path $life 'Logs/tray.log')
    $supTail = Read-LogTail (Join-Path $life 'Logs/life-supervisor.log')
    throw "UI automation '$Action' failed ($LASTEXITCODE): $($output -join "`n")`ntray.log: $trayTail`nsupervisor.log: $supTail"
  }
  return ($output -join "`n").Trim()
}
function Assert-PromptShown([int]$TrayPid) {
  $raw = Invoke-Uia -Action 'read-prompt' -TrayPid $TrayPid -Timeout 120
  $state = $raw | ConvertFrom-Json
  $wantHeading = "Life $offeredVersion is available"
  if ($state.heading -ne $wantHeading) { throw "Prompt heading was '$($state.heading)', expected '$wantHeading'" }
  if ($state.notes -notlike '*Faster startup*' -or $state.notes -notlike '*Safer update prompt*') {
    throw "Prompt notes did not show ReleaseNotes: '$($state.notes)'"
  }
  if (!$state.updateEnabled -or !$state.laterEnabled) {
    throw "Expected Update and Later buttons enabled (update=$($state.updateEnabled), later=$($state.laterEnabled))"
  }
  return $state
}
function New-FeedCopy([string]$Name, [bool]$CorruptHash) {
  $dir = Join-Path $env:RUNNER_TEMP $Name
  if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
  Copy-Item -LiteralPath $Feed -Destination $dir -Recurse
  $feedFile = Join-Path $dir 'releases.win.json'
  $doc = Get-Content -LiteralPath $feedFile -Raw | ConvertFrom-Json
  $full = @($doc.Assets | Where-Object { $_.Type -eq 'Full' })
  if ($full.Count -lt 1) { throw 'The feed names no Full asset' }
  foreach ($a in $full) {
    $a | Add-Member -NotePropertyName ReleaseNotes -NotePropertyValue $releaseNotes -Force
    # Without a store shape, recovery can't cover the update: the tray alone offers it.
    if ($Mode -eq 'desktop') { $a.PSObject.Properties.Remove('RollbackShape') }
    if ($CorruptHash) { $a.SHA256 = '0' * 64 }
  }
  Set-Content -LiteralPath $feedFile -Value ($doc | ConvertTo-Json -Depth 10) -NoNewline
  return $dir
}
function ConvertTo-Base64Url([byte[]]$Bytes) { [Convert]::ToBase64String($Bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_') }
function New-PairingCode {
  $code = (Invoke-Life @('pair')) -split "`n" | Where-Object { $_ -match '^[A-Z0-9]{6}\s*$' } | Select-Object -First 1
  if (!$code) { throw 'No pairing code' }
  return $code.Trim()
}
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

# Keep a local key without configuring a scheduled backup. A missing consent also reads as false in the UI.
$null = Invoke-Life @('settings', 'set', 'voice.speechModelsConsent', 'false', '--said', 'rehearsal')
$keyFile = Join-Path $life 'state/backup.key'
$syntheticKey = [Text.Encoding]::ASCII.GetBytes([Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
$stream = [IO.File]::Open($keyFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
try { $stream.Write($syntheticKey, 0, $syntheticKey.Length) } finally { $stream.Dispose() }
function Assert-RecoveryState {
  $consent = (Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json).voice.speechModelsConsent
  if ($consent -isnot [bool] -or $consent) { throw 'Explicit speech model refusal was lost' }
  if ([Convert]::ToHexString([IO.File]::ReadAllBytes($keyFile)) -cne [Convert]::ToHexString($syntheticKey)) { throw 'Local backup key changed' }
}
Assert-RecoveryState

# Two local feed copies with ReleaseNotes: one with a wrong SHA256, one valid.
$isRecovery = $Mode -in @('recovery', 'recovery-rollback', 'recovery-repair')
$runBadFeed = $Mode -ne 'recovery-rollback'
$runRollback = $Mode -in @('recovery', 'recovery-rollback')
$runRepairAndApply = $Mode -ne 'recovery-rollback'
$bad = New-FeedCopy 'feed-wrong-hash' $true
$good = New-FeedCopy 'feed-valid' $false
$trayPid = Start-Life $(if ($runBadFeed) { $bad } else { $good })

# An app paired with N: register, a pairing code, the sign-in, its tokens.
$redirect = 'http://localhost/callback'
$client = (Invoke-RestMethod "$origin/auth/oauth2/register" -Method Post -ContentType 'application/json' -TimeoutSec 30 `
    -Body (@{ client_name = 'Update proof'; redirect_uris = @($redirect) } | ConvertTo-Json -Compress)).client_id
$verifier = ConvertTo-Base64Url ([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$challenge = ConvertTo-Base64Url ([Security.Cryptography.SHA256]::HashData([Text.Encoding]::ASCII.GetBytes($verifier)))
# The answer is a redirect to the app with its code, read rather than followed.
$fields = [Collections.Generic.Dictionary[string, string]]::new()
@{
  client_id = $client; code_challenge = $challenge; code_challenge_method = 'S256'; redirect_uri = $redirect
  resource = "$origin/mcp"; response_type = 'code'; state = 's1'; pairing = New-PairingCode
}.GetEnumerator() | ForEach-Object { $fields[$_.Key] = $_.Value }
$http = [Net.Http.HttpClient]::new([Net.Http.HttpClientHandler]@{ AllowAutoRedirect = $false })
function Send-SignIn { $http.PostAsync("$origin/auth/oauth2/authorize", [Net.Http.FormUrlEncodedContent]::new($fields)).GetAwaiter().GetResult() }
$back = Send-SignIn
# 200 is the pairing page again. The setup page Life opens at its start makes a code of its own, and one alone is live.
if ([int]$back.StatusCode -eq 200) {
  Write-Host '::warning::The first pairing code was refused; trying once more with a new one'
  $fields['pairing'] = New-PairingCode
  $back = Send-SignIn
}
if ([int]$back.StatusCode -ne 302) { throw "The sign-in was refused ($([int]$back.StatusCode))" }
$signInCode = [Web.HttpUtility]::ParseQueryString($back.Headers.Location.Query)['code']
$tokens = Invoke-RestMethod "$origin/auth/oauth2/token" -Method Post -TimeoutSec 30 -Body @{
  grant_type = 'authorization_code'; client_id = $client; code = $signInCode; code_verifier = $verifier
  redirect_uri = $redirect; resource = "$origin/mcp"
}
$refresh = Get-Refreshed $client $tokens.refresh_token
$settingsBefore = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
Write-Host 'Paired an app with N'

# 1) Bad feed: prompt appears with ReleaseNotes and no package downloaded; Later dismisses without downloading;
#    reopening via the real tray menu and clicking Update checks the bad package, rejects it, logs the failure and recovers.
if ($runBadFeed) {
  $null = Assert-PromptShown $trayPid
  if (Test-Path (Join-Path $root "packages/$($newPackage.Name)")) { throw 'A package was downloaded before user acceptance' }
  Write-Host "Prompt opened for $offeredVersion with ReleaseNotes and no premature download"

  $null = Invoke-Uia -Action 'click-prompt' -TrayPid $trayPid -Target 'UpdateLaterButton'
  $null = Invoke-Uia -Action 'wait-prompt-closed' -TrayPid $trayPid -Timeout 30
  Start-Sleep -Seconds 5
  $null = Invoke-Uia -Action 'wait-prompt-closed' -TrayPid $trayPid -Timeout 10
  if (Test-Path (Join-Path $root "packages/$($newPackage.Name)")) { throw 'Choosing Later still downloaded a package' }
  if ((Get-FileHash -LiteralPath $exe).Hash -ne $oldHash) { throw 'Choosing Later still installed an update' }
  Write-Host 'Later dismissed the prompt without downloading or installing'

  $null = Invoke-Uia -Action 'open-tray-item' -TrayPid $trayPid -Target "Update Life to $offeredVersion" -WithEllipsis
  $null = Assert-PromptShown $trayPid
  Write-Host 'Reopened update prompt from the native tray menu'

  $null = Invoke-Uia -Action 'click-prompt' -TrayPid $trayPid -Target 'UpdateNowButton'
  $null = Invoke-Uia -Action 'wait-status' -TrayPid $trayPid -Target $verifyError -Timeout 90
  if ((Get-FileHash -LiteralPath $exe).Hash -ne $oldHash) { throw 'A package with the wrong hash was installed' }
  if (Test-Path (Join-Path $root "packages/$($newPackage.Name)")) { throw 'A package with the wrong hash was kept' }
  if (!(Test-Gateway)) { throw 'N stopped on a wrong feed' }
  $badLog = Get-ChildItem (Join-Path $life 'state/log/*.jsonl') -ErrorAction SilentlyContinue |
    Select-String -Pattern '"windows-update".*is not the file the feed names|is not the file the feed names.*"windows-update"'
  if (!$badLog) { throw 'Expected windows-update log proving the bad package hash was checked and refused' }
  Write-Host 'Accepted bad package via UI, verified rejection and recovery, and kept N running'
  Stop-Life
}

# The paired gateway's local decision contract. Only the disposable build has an actionable offer.
$updateDir = Join-Path $life 'state\host-update'
function Read-Update([string]$Name = 'status') {
  $file = Join-Path $updateDir "$Name.json"
  if (Test-Path -LiteralPath $file) { Get-Content -LiteralPath $file -Raw | ConvertFrom-Json }
}
function Choose-Offer($Offer, [string]$Action) {
  if ($Offer.phase -ne 'available' -or $Offer.target -ne $offeredVersion -or !$Offer.offerId) { throw 'No actionable offer' }
  $decision = @{action=$Action;offerId=$Offer.offerId;at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
  $temp = Join-Path $updateDir 'proof.tmp'
  [IO.File]::WriteAllText($temp,($decision | ConvertTo-Json -Compress))
  [IO.File]::Move($temp,(Join-Path $updateDir "decision-$($Offer.offerId).json"))
}
if ($isRecovery) {
  $scriptPath = Join-Path $updateDir 'recover-update.ps1'
  # N+1's store is swapped between N's exit and N+1's start, so only N+1 meets it: polled fast, Update.exe is already
  # waiting on N.
  $store = Join-Path $life 'state/agent-service/agent-service.sqlite'
  $kept = Join-Path $env:RUNNER_TEMP 'agent-service-kept'
  $null = New-Item -ItemType Directory -Force -Path (Split-Path $store), $kept
  # What N left on disk, but the swapped store: settings, his data and the voice database.
  function Read-Durable {
    @(Get-ChildItem -LiteralPath $life -Recurse -File -Force -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -eq (Resolve-Path $settingsFile).Path -or $_.Name -like 'voice*.sqlite*' -or
        ($_.FullName -like (Join-Path $life 'data\*') -and $_.FullName -notlike '*\.git\*') } |
      Sort-Object FullName | ForEach-Object { "$($_.FullName) $((Get-FileHash -LiteralPath $_.FullName).Hash)" }) -join "`n"
  }
  function Swap-Store([byte[]]$Bytes) {
    Wait-Until { (Read-Update 'transaction').phase -eq 'installing' } 300 'the handoff to N+1'
    $until = (Get-Date).AddSeconds(60)
    while (Get-Process -Name life -ErrorAction SilentlyContinue) {
      if ((Get-Date) -gt $until) { throw 'N did not exit for the handoff' }
      Start-Sleep -Milliseconds 50
    }
    $script:durable = Read-Durable
    Move-Item -Path "$store*" -Destination $kept -Force
    [IO.File]::WriteAllBytes($store, $Bytes)
    if ((Get-FileHash -LiteralPath $exe -ErrorAction SilentlyContinue).Hash -eq $newHash) { throw 'N+1 was installed before the store was swapped' }
  }
  function Restore-Store {
    # A process may hold the broken file for the moment it reads it.
    Wait-Until { Remove-Item -Path "$store*" -Force -ErrorAction SilentlyContinue; !(Test-Path "$store*") } 30 'the broken store to go'
    Move-Item -Path "$kept/*" -Destination (Split-Path $store) -Force
  }

  if ($runRollback) {
    if ($runBadFeed) { $trayPid = Start-Life $good }
    $null = Assert-PromptShown $trayPid
    $offer = Read-Update
    Choose-Offer $offer 'later'
    Wait-Until { $s = Read-Update; $s.deferred -and $s.offerId -and $s.offerId -ne $offer.offerId } 30 'Later to rotate the offer'
    $null = Invoke-Uia -Action 'wait-prompt-closed' -TrayPid $trayPid -Timeout 30

    # Before the write boundary: N+1 starts but can't read its store, so it never asks to convert. N must come back.
    Choose-Offer (Read-Update) 'update'
    Swap-Store ([Text.Encoding]::ASCII.GetBytes('not a database ' * 512))
    Wait-Until { (Read-Update 'transaction').phase -eq 'preflight' -and (Read-Update 'helpers').version -eq $offeredVersion } 300 'the supervisor of N+1 to start under recovery'
    $txn = Read-Update 'transaction'
    if ($txn.shape -eq $txn.targetShape) { throw 'N and N+1 store data the same way: this rehearses nothing' }
    $login = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run').LifeRecovery
    if (!$login -or !$login.EndsWith('"' + $scriptPath + '"')) { throw 'Recovery missing at login' }
    $watcher = Get-Process -Id $txn.watcher
    if ($watcher.Path -ne $ps5) { throw 'Wrong recovery process' }
    $early = Start-Process -FilePath $exe -ArgumentList 'validate' -PassThru
    $null = $early.Handle
    if (!$early.WaitForExit(60000) -or $early.ExitCode -ne 2) { throw "A command ran before the write boundary ($($early.ExitCode))" }
    $watcher.Kill()
    if (!$watcher.WaitForExit(15000)) { throw 'Could not interrupt recovery' }
    # Life's own start picks the abandoned update up again, without a login.
    Stop-Life
    $null = Start-Process -FilePath $exe
    Wait-Until { (Read-Update 'transaction').phase -in @('restoring', 'restarting', 'manual', 'repairNeeded', 'updated') } 720 'recovery to give up on N+1'
    if ((Read-Update 'transaction').phase -notin @('restoring', 'restarting')) { throw "Recovery ended as '$((Read-Update 'transaction').phase)' before the write boundary" }
    if (!$durable -or (Read-Durable) -ne $durable) { throw 'N+1 changed stored data before the write boundary' }
    Restore-Store
    Wait-Until { (Read-Update).phase -eq 'rolledBack' -and (Test-Gateway) } 850 'verified rollback'
    if (Test-Path (Join-Path $updateDir "$($txn.id)/write-boundary.ack")) { throw 'Rolled back after the write boundary' }
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $oldHash -or (Read-Update).offerId) { throw 'Rollback or suppression failed' }
    $refresh = Get-Refreshed $client $refresh
    if (!(Test-Path (Join-Path $life 'data/truth/people.yaml'))) { throw 'Data missing after rollback' }
    Assert-RecoveryState
    Write-Host 'Abandoned recovery resumed at start, restored N before the write boundary, verified health and pairing'
    Stop-Life
    if (!$runRepairAndApply) { exit 0 }
    # Reset just the disposable proof's failed-release suppression for a separate acceptance of the same N+1.
    Move-Item "$updateDir/transaction.json" "$updateDir/rollback-proof.json"
    Remove-Item -LiteralPath (Join-Path $root "packages/$($newPackage.Name)") -Force -ErrorAction SilentlyContinue
  }

  # Past the write boundary: N+1's own conversion fails on a store no step can convert. The old app must never come
  # back over data a conversion touched: recovery parks, N+1 stays installed and its gateway still answers the phone.
  $null = Start-Life $good
  Wait-Until { $s = Read-Update; $s.phase -eq 'available' -and $s.offerId } 120 'the offer to return'
  Choose-Offer (Read-Update) 'update'
  Swap-Store ([byte[]]@())
  Wait-Until { (Read-Update 'transaction').phase -in @('repairNeeded', 'manual', 'failed', 'rolledBack', 'updated') } 900 'the failed conversion to settle'
  $parked = Read-Update 'transaction'
  if ($parked.phase -ne 'repairNeeded') { throw "A failed conversion ended as '$($parked.phase)'" }
  $attempt = Join-Path $updateDir $parked.id
  if (!$parked.writeBoundaryAt -or !(Test-Path (Join-Path $attempt 'write-boundary.ack'))) { throw 'The conversion never crossed the write boundary' }
  if ((Get-Content -LiteralPath (Join-Path $attempt 'migration.json') -Raw | ConvertFrom-Json).stage -ne 'failed') { throw 'The conversion did not fail' }
  Wait-Until { !(Get-Process -Id $parked.watcher -ErrorAction SilentlyContinue) } 60 'recovery to stop'
  Start-Sleep -Seconds 30
  if ((Get-FileHash -LiteralPath $exe).Hash -ne $newHash -or (Read-Update 'transaction').phase -ne 'repairNeeded') { throw 'The old app came back over converted data' }
  # What an unpaired caller of the phone's own update route is told: the gateway answers, not just listens.
  $answer = Invoke-WebRequest 'http://127.0.0.1:46200/host-update' -SkipHttpErrorCheck -TimeoutSec 10
  if ($answer.StatusCode -ne 401 -or "$($answer.Content)" -ne 'unauthorized') { throw "The gateway stopped answering after a failed conversion ($($answer.StatusCode))" }
  if (!(Test-Path (Join-Path $life 'data/truth/people.yaml'))) { throw 'Data missing after a failed conversion' }
  Assert-RecoveryState
  Write-Host 'A conversion that failed past the write boundary parked for repair without a rollback'
  # With a store it can read again, the running N+1 finishes by itself and is ready for the next update.
  Restore-Store
  Wait-Until { !(Test-Path "$updateDir/transaction.json") -and (Read-Update).phase -eq 'current' -and (Test-Gateway) } 420 'the parked update to clear without a restart'
  if (!(Test-Path (Join-Path $attempt 'transaction.json'))) { throw 'The parked update left no record' }
  $refresh = Get-Refreshed $client $refresh
  Assert-RecoveryState
  Write-Host 'The parked update cleared by itself once its store could be read'
  # Put N back by hand for the acceptance below.
  Stop-Life
  Move-Item -LiteralPath (Join-Path $root 'current') -Destination (Join-Path $attempt 'parked')
  Copy-Item -LiteralPath (Join-Path $attempt 'previous') -Destination (Join-Path $root 'current') -Recurse
  if ((Get-FileHash -LiteralPath $exe).Hash -ne $oldHash) { throw 'N was not put back' }
  Remove-Item -LiteralPath (Join-Path $root "packages/$($newPackage.Name)") -Force -ErrorAction SilentlyContinue
}

# 2) Valid feed: prompt appears without downloading, Later dismisses, tray menu reopens, Update accepts and triggers
#    safe idle handoff: N quits, Update.exe installs N+1 and starts it.
$trayPid = Start-Life $good
$null = Assert-PromptShown $trayPid
if ($Mode -eq 'desktop') {
  Wait-Until { (Read-Update).phase -eq 'desktop' } 30 'the tray-only update'
  if ((Read-Update).offerId) { throw 'Unexpected phone approval without recovery' }
}
if (Test-Path (Join-Path $root "packages/$($newPackage.Name)")) { throw 'Valid feed downloaded before user acceptance' }

$null = Invoke-Uia -Action 'click-prompt' -TrayPid $trayPid -Target 'UpdateLaterButton'
$null = Invoke-Uia -Action 'wait-prompt-closed' -TrayPid $trayPid -Timeout 30
if (Test-Path (Join-Path $root "packages/$($newPackage.Name)")) { throw 'Choosing Later on valid feed downloaded a package' }

if ($Mode -eq 'desktop') {
  # "Download updates ahead": the package comes by itself and nothing installs. The feed then loses it, so the accept
  # below can only use the one already there.
  $null = Invoke-Life @('settings', 'set', 'updateDownloads', 'true', '--said', 'rehearsal')
  $ready = Join-Path $root "packages/$($newPackage.Name)"
  $wantPackage = (Get-FileHash -LiteralPath $newPackage.FullName).Hash
  Wait-Until { (Test-Path -LiteralPath $ready) -and (Get-FileHash -LiteralPath $ready -ErrorAction SilentlyContinue).Hash -eq $wantPackage } 180 'the package to be downloaded ahead'
  Start-Sleep -Seconds 75
  if ((Get-FileHash -LiteralPath $exe).Hash -ne $oldHash -or !(Test-Gateway)) { throw 'A package downloaded ahead was installed without his choice' }
  Remove-Item -LiteralPath (Join-Path $good $newPackage.Name)
  Write-Host 'Downloaded ahead, and nothing installed'
}

$velopackLog = Join-Path $env:LOCALAPPDATA 'velopack/velopack_LifeApp.log'
$priorApplies = if (Test-Path -LiteralPath $velopackLog) {
  ([regex]::Matches([string](Get-Content -LiteralPath $velopackLog -Raw), 'Command: Apply')).Count
} else { 0 }

$null = Invoke-Uia -Action 'open-tray-item' -TrayPid $trayPid -Target "Update Life to $offeredVersion" -WithEllipsis
$null = Assert-PromptShown $trayPid
$null = Invoke-Uia -Action 'click-prompt' -TrayPid $trayPid -Target 'UpdateNowButton'
Write-Host 'Accepted valid package via real tray and prompt UI'
$acceptedAt = Get-Date

Wait-Until { (Test-Path $exe) -and (Get-FileHash -LiteralPath $exe -ErrorAction SilentlyContinue).Hash -eq $newHash } 600 'N+1 to be installed'
Write-Host 'Update.exe installed N+1'
# Update.exe buffers velopack_LifeApp.log until it finishes post-replace hooks, shortcuts, stub extraction and exits.
$updater = (Resolve-Path (Join-Path $root 'Update.exe')).Path
Wait-Until {
  !(Get-CimInstance Win32_Process -Filter "Name='Update.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -eq $updater })
} 120 'Update.exe to exit and flush its log'
# Nothing of N ran while its files changed: Update.exe waited for the supervisor to exit, and before replacing the
# folder it found nothing running from it but itself (N's children stopped before the hand-off).
$velopackText = if (Test-Path -LiteralPath $velopackLog) { [string](Get-Content -LiteralPath $velopackLog -Raw) } else { '' }
if (([regex]::Matches($velopackText, 'Command: Apply')).Count -le $priorApplies) {
  throw 'Update.exe exited without recording a new Command: Apply in velopack_LifeApp.log'
}
$apply = $velopackText -split 'Command: Apply' | Select-Object -Last 1
if (Get-ChildItem (Join-Path $life 'state/log/*.jsonl') | Select-String -Pattern '"supervise","crash".*EPIPE') {
  throw 'N crashed writing to the closed tray pipe during the update'
}
# Any wait failure, before or after the apply (Access is denied, timeout, invalid handle), fails the update.
if ($apply -match 'Failed to wait for (?:parent )?process') { throw 'Update.exe could not wait for N to exit' }
$matched = [regex]::Matches($apply, '(\d+) matched directory') | ForEach-Object { [int]$_.Groups[1].Value }
if (!$matched -or ($matched | Where-Object { $_ -ne 1 })) { throw "Update.exe found N still running from its folder ($($matched -join ', '))" }
# Verify the pre-apply wait itself (before hook waits) so --wait never silently fails or skips.
if ($apply -notmatch 'Getting ready to apply package') { throw 'Update.exe log has no apply section' }
$beforeApply = ($apply -split 'Getting ready to apply package')[0]
if ($beforeApply -notmatch 'Waiting for (?:parent )?process' -or $beforeApply -notmatch 'Waiting \d+ms for process handle to exit') { throw 'Update.exe did not wait for N' }
Write-Host 'Update.exe waited for N to exit and found nothing of it running'
Wait-Until { (Test-Gateway) -and (Get-Process -Name life -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Resolve-Path $exe).Path }) } 180 'N+1 to start by itself'
$version = (Get-Item -LiteralPath $exe).VersionInfo.FileVersion
# The version the feed offers, as Bun stamps it on the exe (`--windows-version`).
$expected = "$offeredVersion.0"
if ($version -ne $expected) { throw "life.exe reports $version, not $expected" }
Write-Host "N+1 runs and reports $version, $([int]((Get-Date) - $acceptedAt).TotalSeconds) s after the accept"

if ($isRecovery) {
  # The phone reads `updated` once N+1 works. The watch and its way back go on until the journal says so too.
  $backAt = Get-Date
  Wait-Until { (Read-Update).phase -eq 'updated' -and (Read-Update).current -eq $offeredVersion } 620 'the phone to read updated'
  Write-Host "The phone read updated $([int]((Get-Date) - $backAt).TotalSeconds) s after N+1 answered"
  Wait-Until { (Read-Update 'transaction').phase -eq 'updated' } 620 '90 seconds of stable replacement health'
  Write-Host "The health watch ended $([int]((Get-Date) - $backAt).TotalSeconds) s after N+1 answered"
  if (@(Get-ChildItem -Path "$updateDir/*/previous" -Directory).Count -ne 1) { throw 'Old copies of the app were left behind' }
}
# What N had survives: the paired app's grant, the settings and the data.
$null = Get-Refreshed $client $refresh
$settingsAfter = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
foreach ($name in $settingsBefore.PSObject.Properties.Name) {
  if (($settingsBefore.$name | ConvertTo-Json -Depth 20 -Compress) -ne ($settingsAfter.$name | ConvertTo-Json -Depth 20 -Compress)) {
    throw "The setting $name changed across the update"
  }
}
if (!(Test-Path (Join-Path $life 'data/truth/people.yaml'))) { throw 'The data is gone' }
Assert-RecoveryState
Write-Host 'The paired app, the settings and the data survived the update from N to N+1'
Stop-Life
if ($Mode -eq 'desktop') { exit 0 }
# Rehearse a failed restore on this disposable machine. A corrupt backup must leave the working install alone.
$failed = Read-Update 'transaction'
$failed.phase = 'restoring'
# The update above converted data, which rules a restore out: this one failed before that.
$failed.writeBoundaryAt = $null
$backupExe = Join-Path $updateDir "$($failed.id)/previous/life.exe"
[IO.File]::WriteAllText($backupExe,'corrupt synthetic backup')
[IO.File]::WriteAllText("$updateDir/transaction.json",($failed | ConvertTo-Json -Compress))
# With no app installed either, recovery must stay unfinished and keep its login entry for the next try.
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
Set-ItemProperty $runKey -Name LifeRecovery -Value 'kept'
Move-Item -LiteralPath (Join-Path $root 'current') -Destination (Join-Path $root 'current-aside')
$stuck = Start-Process -FilePath $ps5 -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$scriptPath`"" -PassThru
if (!$stuck.WaitForExit(120000) -or (Read-Update 'transaction').phase -ne 'restoring' -or (Get-ItemProperty $runKey).LifeRecovery -ne 'kept') { throw 'Recovery gave up with no app installed' }
Move-Item -LiteralPath (Join-Path $root 'current-aside') -Destination (Join-Path $root 'current')
$refusal = Start-Process -FilePath $ps5 -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$scriptPath`"" -PassThru
if (!$refusal.WaitForExit(120000) -or (Read-Update 'transaction').phase -ne 'manual' -or (Get-FileHash -LiteralPath $exe).Hash -ne $newHash) { throw 'Failed restore was not contained' }
Wait-Until { Get-Process -Name life -ErrorAction SilentlyContinue } 30 'the installed app to be started again'
Stop-Life
# An unreadable journal is moved aside, and the login entry goes with it.
[IO.File]::WriteAllBytes("$updateDir/transaction.json",[byte[]]@())
$aside = Start-Process -FilePath $ps5 -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$scriptPath`"" -PassThru
if (!$aside.WaitForExit(120000) -or (Test-Path "$updateDir/transaction.json") -or !(Test-Path "$updateDir/transaction.json.unreadable")) { throw 'An unreadable journal was left in place' }
if ((Get-ItemProperty $runKey).LifeRecovery) { throw 'The login entry outlived its journal' }
# taskkill leaves its own exit code behind for a process already gone: the checks above decide.
exit 0
