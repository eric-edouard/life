# FrozenAfterTicks: the shipped bound is its default; only the tray's own CI probe passes a shorter one.
param([string]$Icon, [string]$BrokenIcon, [int]$SupervisorPid, [string]$Exe, [string]$Logs, [int]$FrozenAfterTicks = 450)
# Windows' own modules alone (core/windows-powershell.ts).
$env:PSModulePath = $PSHOME + '\Modules'

# Life's tray: the Windows supervisor's menu (the Mac's menu bar here). It reads the supervisor's menu on its stdin, one
# JSON line ("rows" of text, dot and line, whether anything is broken, and any pending "update" offer), draws it, shows
# a nonblocking native update prompt when offered or reopened from the menu, and writes its clicks/decisions on stdout,
# one JSON line each: {"click":"open-life"}, {"click":"messaging-sign-in"}, {"click":"agent-accounts"}, {"click":"connect-google"}, {"click":"set-up-life"}, {"click":"pair-an-app"}, {"click":"quit"},
# {"click":"teach-your-voice"}, {"click":"failure-retry:<id>"}, {"click":"failure-dismiss:<id>"},
# {"recordings":{"action":"export"|"import","path":"..."}} or {"update":{"action":"accept"|"later","version":"..."}}. Run by the supervisor, never by hand.
# The supervisor writes its menu every minute; silent for three, it is frozen, and the menu offers "Restart Life" itself.
# Its state goes to Logs\tray.log (started, menu, frozen, restart-clicked, diagnostics-copied or -failed, update-*), so
# a frozen supervisor is seen even once it is gone; "Save diagnostics" zips the supervisor's last fixed summary to Downloads itself. Nothing is uploaded.

Add-Type -AssemblyName System.Windows.Forms, System.Drawing

# The stdin reader runs on its own thread: the menu's clicks must be handled while the host is silent.
# The supervisor spawns tray.ps1 hidden (STARTF_USESHOWWINDOW + SW_HIDE), so Windows overrides the process's first
# ShowWindow call with SW_HIDE; LifeWin.EnsureVisible follows up when the HWND is still hidden.
# LifeFolder shows Windows' own folder window on a thread of its own, so the menu and its frozen check never wait on it.
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
public static class LifeFolder {
  // "<action>|<folder>" once he picked one, "<action>|" when the window couldn't open.
  public static volatile string Picked;
  static int open;
  public static void Pick(string action) {
    if (Interlocked.Exchange(ref open, 1) == 1) return;
    var t = new Thread(delegate() {
      try {
        using (var owner = new Form()) {
          owner.FormBorderStyle = FormBorderStyle.None;
          owner.Opacity = 0;
          owner.ShowInTaskbar = false;
          owner.StartPosition = FormStartPosition.CenterScreen;
          owner.TopMost = true;
          owner.Show();
          owner.Activate();
          string path = null;
          if (action == "export") {
            using (var d = new SaveFileDialog()) {
              d.AddExtension = false;
              d.FileName = "Voice export " + DateTime.Now.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
              d.OverwritePrompt = false;
              d.RestoreDirectory = true;
              if (d.ShowDialog(owner) == DialogResult.OK) path = d.FileName;
            }
          } else {
            using (var d = new FolderBrowserDialog()) {
              d.Description = "Choose a folder made by Export recordings\u2026";
              d.ShowNewFolderButton = false;
              if (d.ShowDialog(owner) == DialogResult.OK) path = d.SelectedPath;
            }
          }
          if (path != null) Picked = action + "|" + path;
        }
      } catch (Exception) {
        Picked = action + "|";
      } finally {
        Interlocked.Exchange(ref open, 0);
      }
    });
    t.SetApartmentState(ApartmentState.STA);
    t.IsBackground = true;
    t.Start();
  }
}
public static class LifeStdin {
  public static volatile string Line;
  public static void Start() {
    var t = new Thread(delegate() {
      var r = new StreamReader(Console.OpenStandardInput());
      string s;
      while ((s = r.ReadLine()) != null) { Line = s; }
    });
    t.IsBackground = true;
    t.Start();
  }
}
public static class LifeWin {
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  public static bool EnsureVisible(IntPtr hWnd, bool activate) {
    if (hWnd == IntPtr.Zero) return false;
    int cmd = activate ? 1 : 4;
    if (!IsWindowVisible(hWnd)) {
      ShowWindow(hWnd, cmd);
      if (!IsWindowVisible(hWnd)) {
        ShowWindow(hWnd, cmd);
      }
    }
    if (activate) { SetForegroundWindow(hWnd); }
    return IsWindowVisible(hWnd);
  }
}
"@
[LifeStdin]::Start()

# The brand's dots (assets/brand/tokens.css, the light theme): quiet, the AI's, and what needs him.
$dots = @{ ok = "#6c6964"; connecting = "#33468f"; broken = "#b3412b" }

# One line of the tray's state in tray.log; past 1 MB it moves to tray.old.log, the one kept. Never fails the tray.
function Note($state) {
  if (-not $Logs) { return }
  $file = Join-Path $Logs 'tray.log'
  $bytes = [System.Text.Encoding]::UTF8.GetBytes((Get-Date).ToString('o') + " " + $state + "`r`n")
  for ($attempt = 0; $attempt -lt 10; $attempt++) {
    try {
      if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -gt 1MB) {
        Move-Item -LiteralPath $file -Destination (Join-Path $Logs 'tray.old.log') -Force -ErrorAction SilentlyContinue
      }
      $fs = [System.IO.File]::Open($file, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
      try { $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
      return
    } catch {
      # PowerShell 5.1 wraps .NET static method exceptions in MethodInvocationException, so unwrap InnerException.
      $ex = $_.Exception
      $inner = if ($null -ne $ex) { $ex.InnerException } else { $null }
      $transient = ($ex -is [System.IO.IOException]) -or ($inner -is [System.IO.IOException]) -or ($ex -is [System.UnauthorizedAccessException]) -or ($inner -is [System.UnauthorizedAccessException])
      if ($transient -and $attempt -lt 9) {
        [System.Threading.Thread]::Sleep(100)
        continue
      }
      return
    }
  }
}

# The supervisor's last fixed summary (diagnostics.ts), zipped to Downloads and shown in Explorer: done by the tray itself,
# so it works while the supervisor is frozen. Never a log. Downloads, not the Desktop: OneDrive backs the Desktop up by default.
function CopyDiagnostics {
  $stage = Join-Path ([System.IO.Path]::GetTempPath()) ("life-diagnostics-" + [guid]::NewGuid().ToString('N'))
  try {
    if ($null -eq $script:diagnostics) { throw "the supervisor has sent no summary" }
    [void][System.IO.Directory]::CreateDirectory($stage)
    $summary = $script:diagnostics.summary
    $summary | Add-Member -NotePropertyName supervisorFrozen -NotePropertyValue $script:frozen -Force
    [System.IO.File]::WriteAllText((Join-Path $stage 'setup-summary.json'), (ConvertTo-Json -InputObject $summary -Depth 5))
    [System.IO.File]::WriteAllText((Join-Path $stage 'setup-events.json'), (ConvertTo-Json -InputObject @($script:diagnostics.events) -Depth 5))
    $downloads = Join-Path $env:USERPROFILE 'Downloads'
    [void][System.IO.Directory]::CreateDirectory($downloads)
    $zip = Join-Path $downloads ("Life diagnostics " + (Get-Date -Format 'yyyy-MM-dd HH.mm.ss') + ".zip")
    Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force -ErrorAction Stop
    Note "diagnostics-copied"
    try { Start-Process explorer.exe -ArgumentList "/select,`"$zip`"" } catch { }
  } catch {
    Note "diagnostics-failed"
    $script:activeBalloonHandoffId = $null
    $notify.ShowBalloonTip(8000, "Life", ("Life couldn" + [char]0x2019 + "t save diagnostics."), [System.Windows.Forms.ToolTipIcon]::Warning)
  } finally {
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function AddDiagnostics {
  $item = New-Object System.Windows.Forms.ToolStripMenuItem("Save diagnostics")
  $item.add_Click({ CopyDiagnostics })
  [void]$menu.Items.Add($item)
}

function Click($what) {
  $json = (@{ click = $what } | ConvertTo-Json -Compress)
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

# The folder he picked, handed to the supervisor. Its letters go as \u escapes: this pipe is not UTF-8.
function SendRecordings($picked) {
  $action, $path = $picked -split '\|', 2
  # Picked while Life is frozen: nobody reads it, and it must not start by itself later.
  if (-not $path -or $script:frozen) {
    Note "folder-window-failed"
    $script:activeBalloonHandoffId = $null
    $notify.ShowBalloonTip(8000, "Life", ("Life couldn" + [char]0x2019 + "t " + $action + " these recordings."), [System.Windows.Forms.ToolTipIcon]::Warning)
    return
  }
  $json = (@{ recordings = @{ action = $action; path = $path } } | ConvertTo-Json -Compress)
  $json = [regex]::Replace($json, '[^\x00-\x7f]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

# The Mac's Imports and Voice menus. Recordings under way: neither starts again until they end.
function AddRecordings($running, $showExport = $false) {
  $imports = New-Object System.Windows.Forms.ToolStripMenuItem("Imports")
  $import = New-Object System.Windows.Forms.ToolStripMenuItem("Voice recordings" + [char]0x2026)
  $import.Enabled = -not $running
  $import.add_Click({ [LifeFolder]::Pick("import") })
  [void]$imports.DropDownItems.Add($import)
  [void]$menu.Items.Add($imports)
  if ($showExport) {
    $voice = New-Object System.Windows.Forms.ToolStripMenuItem("Voice")
    $export = New-Object System.Windows.Forms.ToolStripMenuItem("Export recordings" + [char]0x2026)
    $export.Enabled = -not $running
    $export.add_Click({ [LifeFolder]::Pick("export") })
    [void]$voice.DropDownItems.Add($export)
    [void]$menu.Items.Add($voice)
  }
}

# "Try again" or "Dismiss" under one of Life's own failures.
function AddFailureAction($text, $action, $id) {
  $item = New-Object System.Windows.Forms.ToolStripMenuItem("      " + $text)
  $item.Tag = "failure-" + $action + ":" + $id
  $item.add_Click({ param($sender, $e) Click $sender.Tag })
  [void]$menu.Items.Add($item)
}

function UpdateAction($action, $version) {
  $json = (@{ update = @{ action = [string]$action; prompt = [int]$script:shownUpdatePrompt; deferred = [bool](Prop $script:currentUpdate 'deferred'); version = [string]$version } } | ConvertTo-Json -Depth 4 -Compress)
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

function Prop($obj, $name) {
  if ($null -ne $obj -and $obj.PSObject.Properties[$name]) { return $obj.$name }
  return $null
}

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Text = "Life"
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.add_Opened({
  if ($menu.IsHandleCreated -and -not [LifeWin]::IsWindowVisible($menu.Handle)) {
    [void][LifeWin]::EnsureVisible($menu.Handle, $false)
  }
})
$notify.ContextMenuStrip = $menu
$notify.add_MouseClick({ $notify.ContextMenuStrip.Show([System.Windows.Forms.Cursor]::Position) })
$notify.add_BalloonTipClicked({
  if ($script:activeBalloonHandoffId) {
    $hid = $script:activeBalloonHandoffId
    $script:activeBalloonHandoffId = $null
    Note ("handoff-balloon-clicked " + $hid)
    Click ("handoff:" + $hid)
  }
  FlushNextHandoffBalloon
})
$notify.add_BalloonTipClosed({
  $script:activeBalloonHandoffId = $null
  FlushNextHandoffBalloon
})

function ClearMenu {
  $old = @($menu.Items)
  $menu.Items.Clear()
  foreach ($item in $old) {
    $item.Dispose()
  }
}

function SetIcon($path) {
  $prev = $notify.Icon
  $notify.Icon = New-Object System.Drawing.Icon($path)
  if ($prev) { $prev.Dispose() }
}

SetIcon $Icon
$notify.Visible = $true

# When the supervisor last wrote: a frozen one reads no clicks, so the tray must say so and restart it itself.
# Counted in the pump's own ticks (400 ms), not the clock: they stop while the PC sleeps, so a wake never looks frozen.
$script:silentTicks = 0
$script:frozen = $false
$script:diagnostics = $null
$script:currentUpdate = $null
$script:shownUpdatePrompt = 0
$script:updateForm = $null
$script:updateHeading = $null
$script:updateNotes = $null
$script:updateStatus = $null
$script:updateNowButton = $null
$script:updateLaterButton = $null
$script:promptVersion = $null
$script:promptState = $null
$script:closingPromptInternally = $false
$script:notifiedHandoffs = @{}
$script:activeHandoffIds = @{}
$script:pendingHandoffBalloons = New-Object System.Collections.ArrayList
$script:activeBalloonHandoffId = $null
if ($Logs) { try { [void][System.IO.Directory]::CreateDirectory($Logs) } catch { } }

function TruncateText([string]$text, [int]$maxLen) {
  if ([string]::IsNullOrEmpty($text) -or $text.Length -le $maxLen) { return $text }
  return $text.Substring(0, $maxLen - 3) + "..."
}

# Narrowly scoped actionable notification for computer setup handoffs only: clicking it opens that handoff's setup step.
function ShowHandoffBalloon([string]$hid, [string]$title, [string]$detail) {
  if ([string]::IsNullOrEmpty($hid)) { return }
  $tipTitle = TruncateText ("Life: " + $title) 63
  $tipBody = if ([string]::IsNullOrWhiteSpace($detail)) {
    "Click to open Life setup."
  } else {
    TruncateText ($detail + " Click to open.") 255
  }
  $script:notifiedHandoffs[$hid] = $true
  $script:activeBalloonHandoffId = $hid
  $notify.ShowBalloonTip(8000, $tipTitle, $tipBody, [System.Windows.Forms.ToolTipIcon]::Info)
  Note ("handoff-notified " + $hid)
}

# Serializes queued handoff notifications one at a time so simultaneous handoffs are never silently dropped or overwritten.
function FlushNextHandoffBalloon {
  if ($null -ne $script:activeBalloonHandoffId) { return }
  while ($script:pendingHandoffBalloons.Count -gt 0) {
    $next = $script:pendingHandoffBalloons[0]
    $script:pendingHandoffBalloons.RemoveAt(0)
    $hid = [string]$next.id
    if ($script:activeHandoffIds.ContainsKey($hid) -and -not $script:notifiedHandoffs.ContainsKey($hid)) {
      ShowHandoffBalloon $hid ([string]$next.title) ([string]$next.detail)
      return
    }
  }
}

function CloseUpdatePromptSilently {
  $f = $script:updateForm
  $script:updateForm = $null
  if ($f -and -not $f.IsDisposed) {
    $script:closingPromptInternally = $true
    try {
      $f.Close()
      if (-not $f.IsDisposed) { $f.Dispose() }
    } finally {
      $script:closingPromptInternally = $false
    }
  }
}

# Untrusted plain text from releases.win.json is bound solely to WinForms .Text properties, never command-interpolated.
function ApplyUpdatePromptContent($u) {
  if ($null -eq $script:updateForm -or $script:updateForm.IsDisposed) { return }
  $version = [string](Prop $u 'version')
  $notes = Prop $u 'notes'
  $state = [string](Prop $u 'state')
  $err = Prop $u 'error'
  $script:promptVersion = $version
  $script:promptState = $state
  $script:updateHeading.Text = "Life " + $version + " is available"
  $notesText = if ($notes) { ([string]$notes) -replace "`r?`n", "`r`n" } else { "A new version of Life is ready to install." }
  if ($script:updateNotes.Text -cne $notesText) {
    $script:updateNotes.Text = $notesText
    $script:updateNotes.SelectionStart = 0
    $script:updateNotes.SelectionLength = 0
  }
  if ($state -eq "downloading") {
    $script:updateStatus.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.connecting)
    $script:updateStatus.Text = "Downloading and checking the update" + [char]0x2026
    $script:updateNowButton.Enabled = $false
  } elseif ($state -eq "waiting_idle") {
    $script:updateStatus.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.connecting)
    $script:updateStatus.Text = "Ready to install once Life finishes its current task" + [char]0x2026
    $script:updateNowButton.Enabled = $false
  } elseif ($state -eq "error") {
    $script:updateStatus.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.broken)
    $script:updateStatus.Text = if ($err) { [string]$err } else { "The update failed. Try again later." }
    $script:updateNowButton.Enabled = $true
  } else {
    $script:updateStatus.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.ok)
    $script:updateStatus.Text = ""
    $script:updateNowButton.Enabled = $true
  }
  $script:updateLaterButton.Enabled = $true
}

# Nonblocking modeless WinForms prompt so the tray icon, menu and supervisor heartbeats keep running while it is open.
function ShowUpdatePrompt($u, [bool]$activate) {
  if ($null -eq $u -or -not (Prop $u 'version')) { return }
  if ($null -eq $script:updateForm -or $script:updateForm.IsDisposed) {
    $form = New-Object System.Windows.Forms.Form
    $form.Name = "LifeUpdatePrompt"
    $form.Text = "Update Life"
    $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
    $form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.ShowInTaskbar = $true
    $form.ClientSize = New-Object System.Drawing.Size(440, 308)
    $form.Font = New-Object System.Drawing.Font("Segoe UI", 9)
    if ($notify.Icon) { $form.Icon = [System.Drawing.Icon]$notify.Icon.Clone() }

    $heading = New-Object System.Windows.Forms.Label
    $heading.Name = "UpdateHeading"
    $heading.Location = New-Object System.Drawing.Point(16, 16)
    $heading.Size = New-Object System.Drawing.Size(408, 28)
    $heading.Font = New-Object System.Drawing.Font("Segoe UI", 11, [System.Drawing.FontStyle]::Bold)
    [void]$form.Controls.Add($heading)

    $notesBox = New-Object System.Windows.Forms.TextBox
    $notesBox.Name = "UpdateNotes"
    $notesBox.Location = New-Object System.Drawing.Point(16, 52)
    $notesBox.Size = New-Object System.Drawing.Size(408, 164)
    $notesBox.Multiline = $true
    $notesBox.ReadOnly = $true
    $notesBox.ScrollBars = [System.Windows.Forms.ScrollBars]::Vertical
    $notesBox.WordWrap = $true
    $notesBox.TabStop = $false
    $notesBox.BackColor = [System.Drawing.SystemColors]::Window
    [void]$form.Controls.Add($notesBox)

    $status = New-Object System.Windows.Forms.Label
    $status.Name = "UpdateStatus"
    $status.Location = New-Object System.Drawing.Point(16, 224)
    $status.Size = New-Object System.Drawing.Size(408, 32)
    [void]$form.Controls.Add($status)

    $later = New-Object System.Windows.Forms.Button
    $later.Name = "UpdateLaterButton"
    $later.Text = "Later"
    $later.Location = New-Object System.Drawing.Point(246, 264)
    $later.Size = New-Object System.Drawing.Size(84, 28)
    $later.add_Click({
      $v = $script:promptVersion
      $s = $script:promptState
      CloseUpdatePromptSilently
      if ($v -and ($s -eq "available" -or $s -eq "error")) {
        UpdateAction "later" $v
      }
      Note "update-later"
    })
    [void]$form.Controls.Add($later)

    $updateBtn = New-Object System.Windows.Forms.Button
    $updateBtn.Name = "UpdateNowButton"
    $updateBtn.Text = "Update"
    $updateBtn.Location = New-Object System.Drawing.Point(340, 264)
    $updateBtn.Size = New-Object System.Drawing.Size(84, 28)
    $updateBtn.add_Click({
      if (-not $script:updateNowButton.Enabled) { return }
      $v = $script:promptVersion
      if (-not $v) { return }
      $script:updateNowButton.Enabled = $false
      $script:updateStatus.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.connecting)
      $script:updateStatus.Text = "Downloading and checking the update" + [char]0x2026
      $script:promptState = "downloading"
      UpdateAction "accept" $v
      Note "update-accept"
    })
    [void]$form.Controls.Add($updateBtn)

    $form.CancelButton = $later
    $form.add_FormClosing({
      param($sender, $e)
      if (-not $script:closingPromptInternally) {
        $v = $script:promptVersion
        $s = $script:promptState
        if ($v -and ($s -eq "available" -or $s -eq "error")) {
          UpdateAction "later" $v
          Note "update-later"
        }
      }
      $script:updateForm = $null
    })

    $script:updateForm = $form
    $script:updateHeading = $heading
    $script:updateNotes = $notesBox
    $script:updateStatus = $status
    $script:updateNowButton = $updateBtn
    $script:updateLaterButton = $later
    ApplyUpdatePromptContent $u
    $form.Show()
    $shown = $false
    if (-not $form.IsDisposed) {
      $shown = [LifeWin]::EnsureVisible($form.Handle, $activate)
      if ($activate) {
        $form.BringToFront()
        $form.Activate()
      }
    }
    if ($shown) { Note "update-prompt" } else { Note "update-prompt-hidden" }
    return
  }
  ApplyUpdatePromptContent $u
  if ($activate) {
    if ($script:updateForm.WindowState -eq [System.Windows.Forms.FormWindowState]::Minimized) {
      $script:updateForm.WindowState = [System.Windows.Forms.FormWindowState]::Normal
    }
    $script:updateForm.Show()
    if (-not $script:updateForm.IsDisposed) {
      [void][LifeWin]::EnsureVisible($script:updateForm.Handle, $true)
      $script:updateForm.BringToFront()
      $script:updateForm.Activate()
    }
  }
}

# Ends the frozen supervisor's tree and starts Life again. Started through WMI: a process of ours stays in the
# supervisor's job and would die with it; WMI's is outside it.
function RestartLife {
  $cmd = "cmd.exe /c taskkill /PID $SupervisorPid /T /F & timeout /t 3 /nobreak >nul & start `"`" `"$Exe`""
  $hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; ProcessStartupInformation = $hidden } | Out-Null
}

function ShowFrozen {
  $script:activeBalloonHandoffId = $null
  $script:pendingHandoffBalloons.Clear()
  CloseUpdatePromptSilently
  ClearMenu
  $item = New-Object System.Windows.Forms.ToolStripMenuItem
  $item.Text = [char]0x25CF + " Life isn" + [char]0x2019 + "t responding"
  $item.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.broken)
  [void]$menu.Items.Add($item)
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  $restart = New-Object System.Windows.Forms.ToolStripMenuItem("Restart Life")
  $restart.add_Click({ Note "restart-clicked"; RestartLife })
  [void]$menu.Items.Add($restart)
  # Greyed out: nobody would read the click.
  AddRecordings $true ([bool]$script:lastShowExportRecordings)
  AddDiagnostics
  SetIcon $BrokenIcon
  $notify.Text = "Life isn" + [char]0x2019 + "t responding"
}

function Show($line) {
  ClearMenu
  $state = $line | ConvertFrom-Json
  $script:diagnostics = Prop $state 'diagnostics'
  $update = Prop $state 'update'
  $script:wasDeferred = $script:currentUpdate -and (Prop $script:currentUpdate 'deferred')
  $script:currentUpdate = $update
  $acked = @()
  $activeHandoffIds = @{}
  $incomingHandoffs = @()
  foreach ($row in $state.rows) {
    $failure = Prop $row 'failure'
    # A failure's own line does nothing: what is under it does. A label, since Windows greys a menu item that is off.
    $item = if ($failure) { New-Object System.Windows.Forms.ToolStripLabel } else { New-Object System.Windows.Forms.ToolStripMenuItem }
    if ($failure) { $item.TextAlign = [System.Drawing.ContentAlignment]::MiddleLeft }
    $item.Text = [char]0x25CF + " " + $row.text
    $item.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots[$row.dot])
    if ($row.handoffId) {
      $hid = [string]$row.handoffId
      $item.Tag = $hid
      $item.add_Click({ param($sender, $e) Click ("handoff:" + $sender.Tag) })
      $acked += $hid
      $activeHandoffIds[$hid] = $true
      $incomingHandoffs += $row
    } elseif (Prop $row 'signIn') {
      $item.add_Click({ Click 'messaging-sign-in' })
    } elseif (Prop $row 'connectsGoogle') {
      $item.add_Click({ Click 'connect-google' })
    } elseif (Prop $row 'opensLife') {
      $item.add_Click({ Click 'open-life' })
    }
    [void]$menu.Items.Add($item)
    if ($row.line) {
      $under = New-Object System.Windows.Forms.ToolStripMenuItem
      $under.Text = "      " + $row.line
      $under.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots[$row.dot])
      $under.Enabled = $false
      [void]$menu.Items.Add($under)
    }
    if (Prop $row 'signIn') {
      $signIn = New-Object System.Windows.Forms.ToolStripMenuItem("      Sign back in")
      $signIn.add_Click({ Click 'messaging-sign-in' })
      [void]$menu.Items.Add($signIn)
    }
    if ($failure) {
      if (Prop $failure 'canRetry') { AddFailureAction "Try again" "retry" $failure.id }
      if (Prop $failure 'canDismiss') { AddFailureAction "Dismiss" "dismiss" $failure.id }
    }
    if ($row.handoffId) {
      $dismiss = New-Object System.Windows.Forms.ToolStripMenuItem
      $dismiss.Text = "      Dismiss"
      $dismiss.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.ok)
      $dismiss.Tag = [string]$row.handoffId
      $dismiss.add_Click({ param($sender, $e) Click ("handoff-dismiss:" + $sender.Tag) })
      [void]$menu.Items.Add($dismiss)
    }
  }
  $script:activeHandoffIds = $activeHandoffIds
  foreach ($knownId in @($script:notifiedHandoffs.Keys)) {
    if (-not $activeHandoffIds.ContainsKey($knownId)) {
      $script:notifiedHandoffs.Remove($knownId)
    }
  }
  $keptPending = New-Object System.Collections.ArrayList
  $queuedIds = @{}
  foreach ($queued in $script:pendingHandoffBalloons) {
    $qid = [string]$queued.id
    if ($activeHandoffIds.ContainsKey($qid) -and -not $script:notifiedHandoffs.ContainsKey($qid)) {
      [void]$keptPending.Add($queued)
      $queuedIds[$qid] = $true
    }
  }
  $script:pendingHandoffBalloons = $keptPending
  foreach ($row in $incomingHandoffs) {
    $hid = [string]$row.handoffId
    if (-not $script:notifiedHandoffs.ContainsKey($hid) -and -not $queuedIds.ContainsKey($hid)) {
      $detail = if ($row.line) { [string]$row.line } else { "" }
      [void]$script:pendingHandoffBalloons.Add(@{ detail = $detail; id = $hid; title = [string]$row.text })
      $queuedIds[$hid] = $true
    }
  }
  if ($script:activeBalloonHandoffId -and -not $activeHandoffIds.ContainsKey($script:activeBalloonHandoffId)) {
    $script:activeBalloonHandoffId = $null
  }
  FlushNextHandoffBalloon
  if ($acked.Count -gt 0) {
    $ackJson = (@{ ack = $acked } | ConvertTo-Json -Compress)
    [Console]::Out.WriteLine($ackJson)
    [Console]::Out.Flush()
  }
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  $open = New-Object System.Windows.Forms.ToolStripMenuItem("Open Life")
  $open.add_Click({ Click "open-life" })
  [void]$menu.Items.Add($open)
  $script:lastShowExportRecordings = [bool](Prop $state 'showExportRecordings')
  AddRecordings ([bool](Prop $state 'recordingsRunning')) $script:lastShowExportRecordings
  $agents = New-Object System.Windows.Forms.ToolStripMenuItem("AI accounts" + [char]0x2026)
  $agents.add_Click({ Click "agent-accounts" })
  [void]$menu.Items.Add($agents)
  $setup = New-Object System.Windows.Forms.ToolStripMenuItem("Set up Life" + [char]0x2026)
  $setup.add_Click({ Click "set-up-life" })
  [void]$menu.Items.Add($setup)
  $isMoveParked = [bool](Prop $state 'moveParked')
  $isStarted = [bool](Prop $state 'started')
  if ($isStarted -or $isMoveParked) {
    $moveLabel = if ($isMoveParked) { "Life is ready to move" + [char]0x2026 } else { "Move to another computer" + [char]0x2026 }
    $move = New-Object System.Windows.Forms.ToolStripMenuItem($moveLabel)
    $move.add_Click({ Click "move-life" })
    [void]$menu.Items.Add($move)
  }
  $pair = New-Object System.Windows.Forms.ToolStripMenuItem("Pair an app" + [char]0x2026)
  $pair.add_Click({ Click "pair-an-app" })
  [void]$menu.Items.Add($pair)
  if ([bool](Prop $state 'showTeachVoice')) {
    $voice = New-Object System.Windows.Forms.ToolStripMenuItem("Teach Life your voice" + [char]0x2026)
    $voice.add_Click({ Click "teach-your-voice" })
    [void]$menu.Items.Add($voice)
  }
  AddDiagnostics
  if ($update -and (Prop $update 'version')) {
    $updateItem = New-Object System.Windows.Forms.ToolStripMenuItem("Update Life to " + [string]$update.version + [char]0x2026)
    $updateItem.add_Click({
      if ($script:currentUpdate) {
        Note "update-opened"
        ShowUpdatePrompt $script:currentUpdate $true
      }
    })
    [void]$menu.Items.Add($updateItem)
  }
  $quit = New-Object System.Windows.Forms.ToolStripMenuItem("Quit Life")
  $quit.ToolTipText = "Messages and voice stop until Life is open again."
  $quit.add_Click({
    CloseUpdatePromptSilently
    Click "quit"
    $notify.Visible = $false
    [System.Windows.Forms.Application]::Exit()
  })
  [void]$menu.Items.Add($quit)
  # The icon's own dot: the same L, with the flag while anything is broken.
  $wasBroken = $notify.Text -ne "Life"
  if ($state.broken -and -not $wasBroken) {
    SetIcon $BrokenIcon
  } elseif (-not $state.broken -and $wasBroken) {
    SetIcon $Icon
  }
  $notify.Text = if ($state.broken) { "Life: something needs you" } else { "Life" }
  if ($null -eq $update) {
    CloseUpdatePromptSilently
  } else {
    $promptNum = 0
    $rawPrompt = Prop $update 'prompt'
    if ($null -ne $rawPrompt) { $promptNum = [int]$rawPrompt }
    if ((Prop $update 'deferred') -and (!$script:wasDeferred -or $promptNum -gt $script:shownUpdatePrompt)) {
      $script:shownUpdatePrompt = $promptNum
      CloseUpdatePromptSilently
    } elseif ($promptNum -gt $script:shownUpdatePrompt) {
      $script:shownUpdatePrompt = $promptNum
      ShowUpdatePrompt $update $true
    } elseif ($script:updateForm -and -not $script:updateForm.IsDisposed) {
      ApplyUpdatePromptContent $update
    }
  }
}

$pump = New-Object System.Windows.Forms.Timer
$pump.Interval = 400
$pump.add_Tick({
  if ([LifeFolder]::Picked) {
    $picked = [LifeFolder]::Picked
    [LifeFolder]::Picked = $null
    SendRecordings $picked
  }
  if ([LifeStdin]::Line) {
    $line = [LifeStdin]::Line
    [LifeStdin]::Line = $null
    $script:silentTicks = 0
    $script:frozen = $false
    try { Show $line; Note "menu" } catch { Note "menu-unreadable" }
  } elseif (-not $script:frozen) {
    $script:silentTicks += 1
    if ($script:silentTicks -gt $FrozenAfterTicks) {
      $script:frozen = $true
      ShowFrozen
      Note "frozen"
    }
  }
})
$pump.Start()
Note "started"

# No window: the tray alone owns this process.
$context = New-Object System.Windows.Forms.ApplicationContext
[System.Windows.Forms.Application]::Run($context)
