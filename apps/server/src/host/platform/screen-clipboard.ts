import { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";

/** Hard UTF-8 byte cap for clipboard payloads between iPhone and computer. */
export const CLIPBOARD_MAX_BYTES = 64 * 1024;
const CLIPBOARD_MAX_PREVIEW_CHARS = 48;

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
