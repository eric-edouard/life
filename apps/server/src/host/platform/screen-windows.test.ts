import { expect, test } from "bun:test";

import {
  CLIPBOARD_MAX_BYTES,
  clipboardPreviewOf,
  isWindowsLockedOf,
  letGoOfScreenOnWindows,
  parseClipboardReadOutput,
  windowsClipboardReadCommand,
  windowsClipboardWriteCommand,
  writeClipboardOnWindows,
} from "./screen-windows";

test("a Windows session is unlocked only when the helper says so", () => {
  const said = (stdout: string, code = 0) =>
    isWindowsLockedOf({ code, stdout });
  expect(said("false\r\n")).toBe(false);
  expect(said("true\r\n")).toBe(true);
  expect(said("null\r\n")).toBeNull();
  expect(said("")).toBeNull();
  expect(said("false\r\n", 1)).toBeNull();
});

test("letting go never stops a start, a stop or an update: no helper, one that is gone, one that fails", () => {
  const letGoWith = (helper?: string) => () => letGoOfScreenOnWindows(helper);
  expect(letGoWith()).not.toThrow();
  expect(letGoWith("/no/such/life-screen.exe")).not.toThrow();
  // This runtime knows no `release`: it leaves with an error.
  expect(letGoWith(process.execPath)).not.toThrow();
});

test("Windows clipboard commands run STA PowerShell with Windows modules only and never put payload in argv", () => {
  const readCmd = windowsClipboardReadCommand();
  expect(readCmd).toContain("-STA");
  expect(readCmd.join(" ")).toContain("System.Windows.Forms");
  expect(readCmd.join(" ")).toContain(String(CLIPBOARD_MAX_BYTES));

  const writeCmd = windowsClipboardWriteCommand();
  expect(writeCmd).toContain("-STA");
  expect(writeCmd.join(" ")).toContain("[Console]::In.ReadToEnd()");
  expect(writeCmd.join(" ")).toContain("SetText");
});

test("clipboard read output parsing handles text, empty, image, oversized, and malformed responses", () => {
  expect(
    parseClipboardReadOutput({
      code: 0,
      stdout: JSON.stringify({ kind: "text", text: "  hello\n\tworld  " }),
    })
  ).toEqual({
    kind: "text",
    preview: "hello world",
    text: "  hello\n\tworld  ",
  });
  expect(
    parseClipboardReadOutput({
      code: 0,
      stdout: JSON.stringify({ kind: "text", text: "" }),
    })
  ).toEqual({ kind: "empty" });
  expect(
    parseClipboardReadOutput({
      code: 0,
      stdout: JSON.stringify({ kind: "image" }),
    })
  ).toEqual({ kind: "image" });
  expect(
    parseClipboardReadOutput({
      code: 0,
      stdout: JSON.stringify({ kind: "empty" }),
    })
  ).toEqual({ kind: "empty" });
  expect(
    parseClipboardReadOutput({
      code: 0,
      stdout: JSON.stringify({
        kind: "text",
        text: "a".repeat(CLIPBOARD_MAX_BYTES + 1),
      }),
    })
  ).toEqual({ kind: "too-large" });
  expect(parseClipboardReadOutput({ code: 1, stdout: "{}" })).toBe("failed");
  expect(parseClipboardReadOutput({ code: 0, stdout: "not json" })).toBe(
    "failed"
  );
  expect(
    parseClipboardReadOutput({
      code: 0,
      stdout: JSON.stringify({ kind: "other" }),
    })
  ).toBe("failed");
});

test("clipboardPreviewOf collapses whitespace and truncates cleanly", () => {
  expect(clipboardPreviewOf("line 1\r\n  line 2\t")).toBe("line 1 line 2");
  expect(clipboardPreviewOf("x".repeat(60), 10)).toBe("xxxxxxxxxx…");
});

test("writeClipboardOnWindows rejects empty and oversized payloads before spawning", async () => {
  expect(await writeClipboardOnWindows("")).toBe("empty");
  expect(
    await writeClipboardOnWindows("a".repeat(CLIPBOARD_MAX_BYTES + 1))
  ).toBe("too-large");
  // Multi-byte UTF-8: 22,000 3-byte chars = 66,000 bytes > 65,536.
  expect(await writeClipboardOnWindows("€".repeat(22_000))).toBe("too-large");
});
