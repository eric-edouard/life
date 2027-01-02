import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { exec } from "../../core/proc";
import { powershellCommandOf } from "../../core/windows-powershell";
import { isValidBcp47Tag } from "./bcp47";
import type {
  ComputerClipboardRead,
  ComputerClipboardWrite,
} from "./screen-clipboard";
import {
  CLIPBOARD_MAX_BYTES,
  runClipboardRead,
  runClipboardWrite,
} from "./screen-clipboard";

export {
  CLIPBOARD_MAX_BYTES,
  clipboardPreviewOf,
  parseClipboardReadOutput,
} from "./screen-clipboard";

const CLIPBOARD_TIMEOUT_MS = 5000;
const WINDOWS_CLIPBOARD_ENV = ["PATH", "SystemRoot", "TMPDIR", "TEMP", "USER"];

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
    ].join("\n"),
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
    ].join("\n"),
    ["-STA"]
  );

/** Reads the Windows clipboard within a bounded timeout; never logs clipboard contents. */
export const readClipboardOnWindows = (
  timeoutMs = CLIPBOARD_TIMEOUT_MS
): Promise<ComputerClipboardRead | "failed"> =>
  runClipboardRead(
    windowsClipboardReadCommand(),
    WINDOWS_CLIPBOARD_ENV,
    timeoutMs
  );

/** Writes UTF-8 text to the Windows clipboard via stdin within a bounded timeout; never logs contents. */
export const writeClipboardOnWindows = (
  text: string,
  timeoutMs = CLIPBOARD_TIMEOUT_MS
): Promise<ComputerClipboardWrite> =>
  runClipboardWrite(
    windowsClipboardWriteCommand(),
    WINDOWS_CLIPBOARD_ENV,
    text,
    timeoutMs
  );

/** A helper of apps/windows-screen beside `life.exe`; none in a checkout, nor in a package built off Windows. */
export const helperBesideLife = (
  name: "life-screen.exe" | "life-window.exe"
) => {
  const helper = join(dirname(process.execPath), name);
  return existsSync(helper) ? helper : undefined;
};

export const screenHelperOnWindows = () => helperBesideLife("life-screen.exe");
export const windowHelperOnWindows = () => helperBesideLife("life-window.exe");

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

// The helper sends a language (possibly null) only for a missing pack. A bare false is an engine error.
const OcrStatusOutput = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ language: z.string().nullable(), ok: z.literal(false) }),
]);

/** An unavailable check proves neither a working engine nor a missing language pack. */
export function parseWindowsOcrStatus({
  code,
  stdout,
  timedOut,
}: {
  code: number;
  stdout: string;
  timedOut?: boolean;
}): { language?: string; ok: boolean } | undefined {
  if (code !== 0 || timedOut === true) return undefined;
  try {
    const parsed = OcrStatusOutput.parse(JSON.parse(stdout.trim()));
    const language =
      !parsed.ok && parsed.language !== null && isValidBcp47Tag(parsed.language)
        ? parsed.language
        : undefined;
    return { language, ok: parsed.ok };
  } catch {
    return undefined;
  }
}

/** Failed probes take the same error path as other unavailable screen checks. */
export const readOcrStatusOnWindows = async () => {
  const helper = screenHelperOnWindows();
  const status =
    helper === undefined
      ? undefined
      : parseWindowsOcrStatus(
          await exec([helper, "ocr-status"], { timeout: 3000 })
        );
  if (!status) throw new Error("Windows OCR status unavailable");
  return status;
};

/**
 * Asks Windows to install the missing OCR language capability on the owner's tap (owner ruling, 25 Dec 2026),
 * falling back to Windows' Language & region settings pane if the capability command fails.
 */
export async function installOcrOnWindows(
  language: string
): Promise<"installed" | "opened-settings"> {
  if (!isValidBcp47Tag(language)) {
    throw new Error(`invalid language tag: ${language}`);
  }
  const capability = `Language.OCR~~~${language}~0.0.1.0`;
  const result = await exec(
    powershellCommandOf(
      `Add-WindowsCapability -Online -Name '${capability}'`,
      []
    ),
    { timeout: 60_000 }
  );
  if (result.code === 0) {
    return "installed";
  }
  const opened = await exec(
    powershellCommandOf("Start-Process 'ms-settings:regionlanguage'", []),
    { timeout: 5000 }
  );
  if (opened.code !== 0) {
    throw new Error("Life could not open Windows Language settings.");
  }
  return "opened-settings";
}
