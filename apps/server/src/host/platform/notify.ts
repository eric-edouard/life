import { TEST } from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import { execOk } from "../../core/proc";
import { powershellCommandOf } from "../../core/windows-powershell";

// Local desktop notification commands for macOS (`osascript`) and Windows (`System.Windows.Forms.NotifyIcon`).
// On macOS, title and body are passed as script arguments; on Windows, they are encoded as UTF-8 Base64 literals
// decoded inside PowerShell so no character in title or body can inject or break the script.

/** The command that shows a local desktop notification on macOS or Windows. */
export function notifyArgs(
  title: string,
  body: string,
  options?: { windows?: boolean }
): string[] {
  if (options?.windows ?? WINDOWS) {
    const titleB64 = Buffer.from(title, "utf8").toString("base64");
    const safeBody = body.length > 0 ? body : title || " ";
    const bodyB64 = Buffer.from(safeBody, "utf8").toString("base64");
    const script =
      "Add-Type -AssemblyName System.Windows.Forms, System.Drawing; " +
      `$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${titleB64}')); ` +
      `$b = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${bodyB64}')); ` +
      "$n = New-Object System.Windows.Forms.NotifyIcon; " +
      "try { " +
      "$n.Icon = [System.Drawing.SystemIcons]::Information; " +
      "$n.Visible = $true; " +
      "$n.ShowBalloonTip(5000, $t, $b, [System.Windows.Forms.ToolTipIcon]::None); " +
      "Start-Sleep -Milliseconds 100 " +
      "} finally { $n.Dispose() }";
    return powershellCommandOf(script);
  }
  return [
    "osascript",
    "-e",
    "on run argv",
    "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e",
    "end run",
    title,
    body,
  ];
}

/** Shows it on this computer. Never in a test run: it would reach his real notification centre (19 Dec 2026). */
export async function notifyHere(title: string, body: string) {
  if (!TEST) {
    await execOk(notifyArgs(title, body));
  }
}
