import { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";
import { allowlistEnv } from "../../core/proc";

/** Hard UTF-8 byte cap for clipboard payloads between iPhone and computer. */
export const CLIPBOARD_MAX_BYTES = 64 * 1024;
const CLIPBOARD_MAX_PREVIEW_CHARS = 48;
const CLIPBOARD_STDOUT_MAX_BYTES = 256 * 1024;

export type ComputerClipboardRead =
  | { kind: "empty" }
  | { kind: "image" }
  | { kind: "text"; preview: string; text: string }
  | { kind: "too-large" };

export type ComputerClipboardWrite = "empty" | "failed" | "ok" | "too-large";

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

/** Reads the clipboard via a bounded subprocess with an allowlisted environment and 256 KiB stdout cap. */
export const runClipboardRead = async (
  command: readonly string[],
  envKeys: readonly string[],
  timeoutMs: number
): Promise<ComputerClipboardRead | "failed"> => {
  try {
    const child = Bun.spawn([...command], {
      env: allowlistEnv(envKeys),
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

/** Writes UTF-8 text to the clipboard via stdin in a bounded subprocess; rejects empty/oversized payloads before spawning. */
export const runClipboardWrite = async (
  command: readonly string[],
  envKeys: readonly string[],
  text: string,
  timeoutMs: number
): Promise<ComputerClipboardWrite> => {
  if (text.length === 0) {
    return "empty";
  }
  if (Buffer.byteLength(text, "utf8") > CLIPBOARD_MAX_BYTES) {
    return "too-large";
  }
  try {
    const child = Bun.spawn([...command], {
      env: allowlistEnv(envKeys),
      killSignal: "SIGKILL",
      stderr: "ignore",
      stdin: Buffer.from(text, "utf8"),
      stdout: "ignore",
      timeout: timeoutMs,
      windowsHide: true,
    });
    const code = await child.exited;
    if (code === 0) {
      return "ok";
    }
    return code === 2 ? "too-large" : "failed";
  } catch {
    return "failed";
  }
};
