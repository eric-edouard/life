param([string]$Icon, [string]$BrokenIcon, [int]$SupervisorPid, [string]$Exe)

# Life's tray: the Windows supervisor's menu (the Mac's menu bar here). It reads the supervisor's menu on its stdin, one
# JSON line ("rows" of text, dot and line, and whether anything is broken), draws it, and writes its clicks on stdout, one
# JSON line each: {"click":"set-up-life"}, {"click":"pair-an-app"} or {"click":"quit"}. Run by the supervisor, never by hand.
# The supervisor writes its menu every minute; silent for three, it is frozen, and the menu offers "Restart Life" itself.

Add-Type -AssemblyName System.Windows.Forms, System.Drawing

# The stdin reader runs on its own thread: the menu's clicks must be handled while the host is silent.
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Threading;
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
"@
[LifeStdin]::Start()

# The brand's dots (assets/brand/tokens.css, the light theme): quiet, the AI's, and what needs him.
$dots = @{ ok = "#6c6964"; connecting = "#33468f"; broken = "#b3412b" }

function Click($what) {
  $json = (@{ click = $what } | ConvertTo-Json -Compress)
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = New-Object System.Drawing.Icon($Icon)
$notify.Text = "Life"
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$notify.ContextMenuStrip = $menu
$notify.add_MouseClick({ $notify.ContextMenuStrip.Show([System.Windows.Forms.Cursor]::Position) })
$notify.Visible = $true

# When the supervisor last wrote: a frozen one reads no clicks, so the tray must say so and restart it itself.
# Counted in the pump's own ticks (400 ms), not the clock: they stop while the PC sleeps, so a wake never looks frozen.
$script:silentTicks = 0
$script:frozen = $false
$FROZEN_AFTER_TICKS = 450

# Ends the frozen supervisor's tree and starts Life again. Started through WMI: a process of ours stays in the
# supervisor's job and would die with it; WMI's is outside it.
function RestartLife {
  $cmd = "cmd.exe /c taskkill /PID $SupervisorPid /T /F & timeout /t 3 /nobreak >nul & start `"`" `"$Exe`""
  $hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; ProcessStartupInformation = $hidden } | Out-Null
}

function ShowFrozen {
  $menu.Items.Clear()
  $item = New-Object System.Windows.Forms.ToolStripMenuItem
  $item.Text = [char]0x25CF + " Life isn" + [char]0x2019 + "t responding"
  $item.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots.broken)
  [void]$menu.Items.Add($item)
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  $restart = New-Object System.Windows.Forms.ToolStripMenuItem("Restart Life")
  $restart.add_Click({ RestartLife })
  [void]$menu.Items.Add($restart)
  $notify.Icon = New-Object System.Drawing.Icon($BrokenIcon)
  $notify.Text = "Life isn" + [char]0x2019 + "t responding"
}

function Show($line) {
  $menu.Items.Clear()
  $state = $line | ConvertFrom-Json
  $acked = @()
  foreach ($row in $state.rows) {
    $item = New-Object System.Windows.Forms.ToolStripMenuItem
    $item.Text = [char]0x25CF + " " + $row.text
    $item.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots[$row.dot])
    $item.Enabled = $true
    if ($row.handoffId) {
      $item.Tag = [string]$row.handoffId
      $item.add_Click({ param($sender, $e) Click ("handoff:" + $sender.Tag) })
      $acked += [string]$row.handoffId
    }
    [void]$menu.Items.Add($item)
    if ($row.line) {
      $under = New-Object System.Windows.Forms.ToolStripMenuItem
      $under.Text = "      " + $row.line
      $under.ForeColor = [System.Drawing.ColorTranslator]::FromHtml($dots[$row.dot])
      $under.Enabled = $false
      [void]$menu.Items.Add($under)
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
  if ($acked.Count -gt 0) {
    $ackJson = (@{ ack = $acked } | ConvertTo-Json -Compress)
    [Console]::Out.WriteLine($ackJson)
    [Console]::Out.Flush()
  }
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  $setup = New-Object System.Windows.Forms.ToolStripMenuItem("Set up Life" + [char]0x2026)
  $setup.add_Click({ Click "set-up-life" })
  [void]$menu.Items.Add($setup)
  $pair = New-Object System.Windows.Forms.ToolStripMenuItem("Pair an app" + [char]0x2026)
  $pair.add_Click({ Click "pair-an-app" })
  [void]$menu.Items.Add($pair)
  $quit = New-Object System.Windows.Forms.ToolStripMenuItem("Quit Life")
  $quit.add_Click({
    Click "quit"
    $notify.Visible = $false
    [System.Windows.Forms.Application]::Exit()
  })
  [void]$menu.Items.Add($quit)
  # The icon's own dot: the same L, with the flag while anything is broken.
  $wasBroken = $notify.Text -ne "Life"
  if ($state.broken -and -not $wasBroken) {
    $notify.Icon = New-Object System.Drawing.Icon($BrokenIcon)
  } elseif (-not $state.broken -and $wasBroken) {
    $notify.Icon = New-Object System.Drawing.Icon($Icon)
  }
  $notify.Text = if ($state.broken) { "Life: something needs you" } else { "Life" }
}

$pump = New-Object System.Windows.Forms.Timer
$pump.Interval = 400
$pump.add_Tick({
  if ([LifeStdin]::Line) {
    $line = [LifeStdin]::Line
    [LifeStdin]::Line = $null
    $script:silentTicks = 0
    $script:frozen = $false
    try { Show $line } catch { }
  } elseif (-not $script:frozen) {
    $script:silentTicks += 1
    if ($script:silentTicks -gt $FROZEN_AFTER_TICKS) {
      $script:frozen = $true
      ShowFrozen
    }
  }
})
$pump.Start()

# No window: the tray alone owns this process.
$context = New-Object System.Windows.Forms.ApplicationContext
[System.Windows.Forms.Application]::Run($context)
