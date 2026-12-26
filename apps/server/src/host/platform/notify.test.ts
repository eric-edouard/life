import { describe, expect, test } from "bun:test";

import {
  WINDOWS_MODULES_ONLY,
  WINDOWS_POWERSHELL,
} from "../../core/windows-powershell";
import { notifyArgs } from "./notify";

const B64_LITERAL = /FromBase64String\('([A-Za-z0-9+/=]*)'\)/gu;

describe("notifyArgs", () => {
  test("macOS passes title and body as osascript argv without embedding them in the script", () => {
    const title = 'Life · "night" $(whoami); rm -rf /';
    const body = 'line 1\nend run\ndisplay dialog "pwned"';
    const args = notifyArgs(title, body, { windows: false });

    expect(args[0]).toBe("osascript");
    expect(args.slice(-2)).toEqual([title, body]);
    const scriptText = args.slice(1, -2).join(" ");
    expect(scriptText).not.toContain("whoami");
    expect(scriptText).not.toContain("pwned");
    expect(scriptText).not.toContain("night");
  });

  test("Windows uses Base64-encoded UTF-8 literals inside PowerShell NotifyIcon with cleanup", () => {
    const title = "Life $(whoami); 'single' \"double\" `backtick`";
    const body = "Line 1\r\n$(calc.exe); & exit 1 — café";
    const args = notifyArgs(title, body, { windows: true });

    expect(args[0]).toBe(WINDOWS_POWERSHELL);
    expect(args).toContain("-NoProfile");
    expect(args).toContain("-NonInteractive");
    expect(args).toContain("-Command");

    const script = args.at(-1) ?? "";
    expect(script.startsWith(`${WINDOWS_MODULES_ONLY}; `)).toBe(true);
    expect(script).toContain("System.Windows.Forms.NotifyIcon");
    expect(script).toContain(
      "$n.Icon = [System.Drawing.SystemIcons]::Information"
    );
    expect(script).toContain("$n.Visible = $true");
    expect(script).toContain(
      "$n.ShowBalloonTip(5000, $t, $b, [System.Windows.Forms.ToolTipIcon]::None)"
    );
    expect(script).toContain("try {");
    expect(script).toContain("} finally { $n.Dispose() }");

    // No raw payload tokens or newlines leak into the PowerShell command text.
    expect(script).not.toContain("$(whoami)");
    expect(script).not.toContain("calc.exe");
    expect(script).not.toContain("backtick");
    expect(script).not.toContain("\n");
    expect(script).not.toContain("\r");

    // Decoding the two Base64 literals recovers the exact UTF-8 title and body.
    const decoded = [...script.matchAll(B64_LITERAL)].map((m) =>
      Buffer.from(m[1] ?? "", "base64").toString("utf8")
    );
    expect(decoded).toEqual([title, body]);
  });

  test("Windows falls back to non-empty balloon text when body is empty", () => {
    const script = notifyArgs("Life", "", { windows: true }).at(-1) ?? "";
    const decoded = [...script.matchAll(B64_LITERAL)].map((m) =>
      Buffer.from(m[1] ?? "", "base64").toString("utf8")
    );
    expect(decoded).toEqual(["Life", "Life"]);
  });
});
