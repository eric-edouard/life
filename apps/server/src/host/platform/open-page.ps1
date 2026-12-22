# Use the registered URL handler. Keep the fragment key out of PowerShell source, argv and diagnostics.
$ErrorActionPreference = 'Stop'
try {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = [Console]::In.ReadToEnd()
  $info.UseShellExecute = $true
  [void][System.Diagnostics.Process]::Start($info)
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show("Life couldn't open your browser. Choose a default browser in Windows Settings, then try again.", "Life")
  exit 1
}
