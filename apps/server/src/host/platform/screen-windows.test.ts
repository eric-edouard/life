import { expect, test } from "bun:test";

import { isValidBcp47Tag } from "./bcp47";
import { clipboardTextOf } from "./host-platform-windows";
import { runClipboardRead, runClipboardWrite } from "./screen-clipboard";
import {
  CLIPBOARD_MAX_BYTES,
  clipboardPreviewOf,
  isWindowsLockedOf,
  letGoOfScreenOnWindows,
  parseClipboardReadOutput,
  parseWindowsOcrStatus,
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

test("Windows clipboard commands run STA PowerShell with valid newline-separated if/elseif/else and stdin-only writes", () => {
  const readCmd = windowsClipboardReadCommand();
  expect(readCmd).toContain("-STA");
  const readScript = readCmd.at(-1) ?? "";
  expect(readScript).toContain("System.Windows.Forms");
  expect(readScript).toContain(String(CLIPBOARD_MAX_BYTES));
  expect(readScript).toContain("\n  elseif ");
  expect(readScript).toContain("\n  else ");
  expect(readScript).not.toContain("; elseif");
  expect(readScript).not.toContain("; else");

  const writeCmd = windowsClipboardWriteCommand();
  expect(writeCmd).toContain("-STA");
  const writeScript = writeCmd.at(-1) ?? "";
  expect(writeScript).toContain("[Console]::In.ReadToEnd()");
  expect(writeScript).toContain("SetText");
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

test("clipboardTextOf unwraps text reads and returns empty string for non-text or failures", () => {
  expect(
    clipboardTextOf({ kind: "text", preview: "hello", text: "hello\nworld" })
  ).toBe("hello\nworld");
  expect(clipboardTextOf({ kind: "empty" })).toBe("");
  expect(clipboardTextOf({ kind: "image" })).toBe("");
  expect(clipboardTextOf({ kind: "too-large" })).toBe("");
  expect(clipboardTextOf("failed")).toBe("");
});

test("writeClipboardOnWindows rejects empty and oversized payloads before spawning", async () => {
  expect(await writeClipboardOnWindows("")).toBe("empty");
  expect(
    await writeClipboardOnWindows("a".repeat(CLIPBOARD_MAX_BYTES + 1))
  ).toBe("too-large");
  // Multi-byte UTF-8: 22,000 3-byte chars = 66,000 bytes > 65,536.
  expect(await writeClipboardOnWindows("€".repeat(22_000))).toBe("too-large");
});

test("runClipboardRead and runClipboardWrite enforce stdout/payload bounds and exit codes", async () => {
  const bunEnv = ["PATH", "HOME", "TMPDIR"];
  expect(
    await runClipboardRead(
      [
        process.execPath,
        "-e",
        'process.stdout.write(JSON.stringify({ kind: "text", text: "hi" }))',
      ],
      bunEnv,
      5000
    )
  ).toEqual({ kind: "text", preview: "hi", text: "hi" });
  expect(
    await runClipboardRead(
      [process.execPath, "-e", 'process.stdout.write("x".repeat(300_000))'],
      bunEnv,
      5000
    )
  ).toEqual({ kind: "too-large" });
  expect(
    await runClipboardRead(
      [process.execPath, "-e", "process.exit(1)"],
      bunEnv,
      5000
    )
  ).toBe("failed");

  expect(
    await runClipboardWrite(
      [process.execPath, "-e", "process.exit(0)"],
      bunEnv,
      "hello",
      5000
    )
  ).toBe("ok");
  expect(
    await runClipboardWrite(
      [process.execPath, "-e", "process.exit(2)"],
      bunEnv,
      "hello",
      5000
    )
  ).toBe("too-large");
  expect(
    await runClipboardWrite(
      [process.execPath, "-e", "process.exit(1)"],
      bunEnv,
      "hello",
      5000
    )
  ).toBe("failed");
});

test("Windows OCR status parsing and BCP-47 tag validation accept valid tags and reject injection", () => {
  expect(isValidBcp47Tag("fr-FR")).toBe(true);
  expect(isValidBcp47Tag("zh-Hans-CN")).toBe(true);
  expect(isValidBcp47Tag("en")).toBe(true);
  expect(isValidBcp47Tag("")).toBe(false);
  expect(isValidBcp47Tag("fr-FR'; calc.exe")).toBe(false);
  expect(isValidBcp47Tag("../en-US")).toBe(false);

  expect(parseWindowsOcrStatus({ code: 0, stdout: '{"ok":true}\n' })).toEqual({
    language: undefined,
    ok: true,
  });
  expect(
    parseWindowsOcrStatus({
      code: 0,
      stdout: '{"ok":false,"language":"fr-FR"}\n',
    })
  ).toEqual({ language: "fr-FR", ok: false });
  expect(
    parseWindowsOcrStatus({
      code: 0,
      stdout: '{"ok":false,"language":"bad;tag"}\n',
    })
  ).toEqual({ language: undefined, ok: false });
  expect(
    parseWindowsOcrStatus({ code: 0, stdout: '{"ok":false,"language":null}' })
  ).toEqual({ language: undefined, ok: false });
});

test("Windows OCR probe failure is neither readiness nor a missing pack", () => {
  for (const result of [
    { code: 1, stdout: "" },
    { code: 1, stdout: '{"ok":true}' },
    { code: 0, stdout: '{"ok":true}', timedOut: true },
    { code: 0, stdout: "not JSON" },
    { code: 0, stdout: "{}" },
    { code: 0, stdout: '{"ok":"false","language":"en-US"}' },
    { code: 0, stdout: '{"ok":false}' },
  ]) {
    expect(parseWindowsOcrStatus(result)).toBeUndefined();
  }
});
