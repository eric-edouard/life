import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { allowlistEnv, exec } from "../../core/proc";
import { powershellCommandOf } from "../../core/windows-powershell";

/** Hard UTF-8 byte cap for clipboard payloads between iPhone and computer. */
export const CLIPBOARD_MAX_BYTES = 64 * 1024;
const CLIPBOARD_MAX_PREVIEW_CHARS = 48;
const CLIPBOARD_STDOUT_MAX_BYTES = 256 * 1024;
const CLIPBOARD_TIMEOUT_MS = 5000;

export type ComputerClipboardRead =
  | { kind: "empty" }
  | { kind: "image" }
  | { kind: "text"; preview: string; text: string }
  | { kind: "too-large" };

/** Single-line collapsed preview for the iOS clipboard menu header. Pure. */
export const clipboardPreviewOf = (
  text: string,
  maxChars = CLIPBOARD_MAX_PREVIEW_CHARS
): string => {
  const collapsed = text.trim().replaceAll(/\s+/gu, " ");
  return collapsed.length > maxChars
    ? `${sliceWellFormedOf(collapsed, maxChars)}…`
    : collapsed;
};

const RawClipboardRead = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("empty") }).strict(),
  z.object({ kind: z.literal("image") }).strict(),
  z.object({ kind: z.literal("too-large") }).strict(),
  z
    .object({
      kind: z.literal("text"),
      preview: z.string().optional(),
      text: z.string(),
    })
    .strict(),
]);

/** Parses JSON from either Mac `life-screen clipboard-read` or Windows PowerShell clipboard read. Pure. */
export const parseClipboardReadOutput = ({
  code,
  stdout,
}: {
  code: number;
  stdout: string;
}): ComputerClipboardRead | "failed" => {
  if (code !== 0) {
    return "failed";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return "failed";
  }
  const result = RawClipboardRead.safeParse(parsed);
  if (!result.success) {
    return "failed";
  }
  if (result.data.kind !== "text") {
    return { kind: result.data.kind };
  }
  if (result.data.text.length === 0) {
    return { kind: "empty" };
  }
  if (Buffer.byteLength(result.data.text, "utf8") > CLIPBOARD_MAX_BYTES) {
    return { kind: "too-large" };
  }
  return {
    kind: "text",
    preview: clipboardPreviewOf(result.data.text),
    text: result.data.text,
  };
};

/** PowerShell command to read the Windows clipboard in an STA thread as UTF-8 JSON. Pure. */
export const windowsClipboardReadCommand = (): string[] =>
  powershellCommandOf(
    [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "if ([System.Windows.Forms.Clipboard]::ContainsText()) {",
      "  $t = [System.Windows.Forms.Clipboard]::GetText()",
      `  if ([System.Text.Encoding]::UTF8.GetByteCount($t) -gt ${CLIPBOARD_MAX_BYTES}) { '{"kind":"too-large"}' }`,
      '  elseif ($t.Length -eq 0) { \'{"kind":"empty"}\' }',
      "  else { @{ kind = 'text'; text = $t } | ConvertTo-Json -Compress }",
      "} elseif ([System.Windows.Forms.Clipboard]::ContainsImage()) {",
      '  \'{"kind":"image"}\'',
      "} else {",
      '  \'{"kind":"empty"}\'',
      "}",
    ].join("; "),
    ["-STA"]
  );

/** PowerShell command to write UTF-8 text from stdin to the Windows clipboard in an STA thread. Pure. */
export const windowsClipboardWriteCommand = (): string[] =>
  powershellCommandOf(
    [
      "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$t = [Console]::In.ReadToEnd()",
      "if ($t.Length -gt 0) { [System.Windows.Forms.Clipboard]::SetText($t) }",
    ].join("; "),
    ["-STA"]
  );

/** Reads the Windows clipboard within a bounded timeout; never logs clipboard contents. */
export const readClipboardOnWindows = async (
  timeoutMs = CLIPBOARD_TIMEOUT_MS
): Promise<ComputerClipboardRead | "failed"> => {
  try {
    const child = Bun.spawn(windowsClipboardReadCommand(), {
      env: allowlistEnv(["PATH", "SystemRoot", "TMPDIR", "TEMP", "USER"]),
      killSignal: "SIGKILL",
      stderr: "ignore",
      stdin: "ignore",
      stdout: "pipe",
      timeout: timeoutMs,
      windowsHide: true,
    });
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of child.stdout) {
      total += chunk.length;
      if (total > CLIPBOARD_STDOUT_MAX_BYTES) {
        child.kill("SIGKILL");
        return { kind: "too-large" };
      }
      chunks.push(chunk);
    }
    const code = await child.exited;
    return parseClipboardReadOutput({
      code,
      stdout: Buffer.concat(chunks).toString("utf8"),
    });
  } catch {
    return "failed";
  }
};

/** Writes UTF-8 text to the Windows clipboard via stdin within a bounded timeout; never logs contents. */
export const writeClipboardOnWindows = async (
  text: string,
  timeoutMs = CLIPBOARD_TIMEOUT_MS
): Promise<"ok" | "empty" | "too-large" | "failed"> => {
  if (text.length === 0) {
    return "empty";
  }
  if (Buffer.byteLength(text, "utf8") > CLIPBOARD_MAX_BYTES) {
    return "too-large";
  }
  try {
    const child = Bun.spawn(windowsClipboardWriteCommand(), {
      env: allowlistEnv(["PATH", "SystemRoot", "TMPDIR", "TEMP", "USER"]),
      killSignal: "SIGKILL",
      stderr: "ignore",
      stdin: Buffer.from(text, "utf8"),
      stdout: "ignore",
      timeout: timeoutMs,
      windowsHide: true,
    });
    const code = await child.exited;
    return code === 0 ? "ok" : "failed";
  } catch {
    return "failed";
  }
};

/** A helper of apps/windows-screen beside `life.exe`; none in a checkout, nor in a package built off Windows. */
export const helperBesideLife = (
  name: "life-listen.exe" | "life-screen.exe"
) => {
  const helper = join(dirname(process.execPath), name);
  return existsSync(helper) ? helper : undefined;
};

export const screenHelperOnWindows = () => helperBesideLife("life-screen.exe");

/**
 * Lifts what a view ended with the whole service left down: stopping the service kills its helper with it, so nothing
 * else would. Bounded and never thrown: a start, a stop and an update go on without it.
 */
export function letGoOfScreenOnWindows(helper = screenHelperOnWindows()) {
  if (helper === undefined) {
    return;
  }
  try {
    const { exitCode } = Bun.spawnSync([helper, "release"], {
      stderr: "ignore",
      stdout: "ignore",
      timeout: 2000,
      windowsHide: true,
    });
    if (exitCode !== 0) {
      throw new Error(`life-screen release: ${exitCode ?? "timeout"}`);
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "windows.screen-release" });
  }
}

/** What `life-screen lock` said (pure): anything but its plain yes or no is no answer. */
export const isWindowsLockedOf = ({
  code,
  stdout,
}: {
  code: number;
  stdout: string;
}) =>
  code === 0 && /^(?:true|false)$/u.test(stdout.trim())
    ? stdout.trim() === "true"
    : null;

/** Whether the session is locked now, or null when Windows gives no answer (never taken for unlocked). */
export const readIsLockedOnWindows = async () => {
  const helper = screenHelperOnWindows();
  return helper === undefined
    ? null
    : isWindowsLockedOf(await exec([helper, "lock"], { timeout: 5000 }));
};
