import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { extname, join } from "node:path";

import { asDataOf } from "../../core/data-tag";
import { resolveBinary } from "../../core/proc";
import { readPdfText } from "../../memory/units/message-files";
import { chatTmpDir } from "../runtimes/plugin-chat-home";
import type { ChatThread } from "../runtimes/plugin-chat-runtime";
import type { ChatRecord } from "./plugin-chat-record";

export function chatFailureOf(why: string) {
  if (/\b402\b|insufficient (funds|credits)/iu.test(why))
    return "The chat account needs more credit. Try again.";
  if (/\b429\b|rate limit/iu.test(why))
    return "The chat provider is busy. Try again shortly.";
  if (/\b404\b|no matching|no endpoints/iu.test(why))
    return "No host accepted this model and its settings. Try again.";
  return "The reply was interrupted. Try again.";
}

export const MAX_PLUGIN_CHAT_FILES = 10;
export const MAX_PLUGIN_CHAT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_PLUGIN_CHAT_TOTAL_BYTES = 40 * 1024 * 1024;
export const MAX_PLUGIN_CHAT_MESSAGE_CHARS = 120_000;

// The UTF-16 length keeps the phone's text separate even if its words or attached files contain context delimiters.
export const chatText = (prefix: string, text: string) =>
  `[Life context ${prefix.length}]\n${prefix}${text}`;
const ownerText = (text: string) => {
  const marker = /^\[Life context (\d+)\]\n/u.exec(text);
  return marker ? text.slice(marker[0].length + Number(marker[1])) : text;
};

export interface IncomingChatFile {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
}

export interface PreparedChatFile {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
  text?: string;
  type: "image" | "file";
}

export type PreparedChatFilesResult =
  | { files: PreparedChatFile[]; ok: true; prefix: string }
  | { ok: false; status: number; why: string };

const imageMimeOf = (b: Uint8Array): string | undefined => {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return "image/jpeg";
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  )
    return "image/png";
  if (
    b.length >= 6 &&
    b[0] === 0x47 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x38 &&
    (b[4] === 0x37 || b[4] === 0x39) &&
    b[5] === 0x61
  )
    return "image/gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return "image/webp";
  return undefined;
};

const isPdfBytes = (b: Uint8Array) =>
  b.length >= 5 &&
  b[0] === 0x25 &&
  b[1] === 0x50 &&
  b[2] === 0x44 &&
  b[3] === 0x46 &&
  b[4] === 0x2d;

const hasBinaryControlBytes = (b: Uint8Array) => {
  for (const byte of b) {
    if (byte === 0x00 || byte < 0x09 || (byte > 0x0d && byte < 0x20))
      return true;
  }
  return false;
};

const isSvgFile = (name: string, mimeType: string, decoded: string) => {
  if (
    extname(name).toLowerCase() === ".svg" ||
    mimeType.toLowerCase().startsWith("image/svg")
  )
    return true;
  const head = decoded.trimStart().slice(0, 512).toLowerCase();
  return (
    head.startsWith("<svg") ||
    (head.startsWith("<?xml") && head.includes("<svg"))
  );
};

const safeTextMimeOf = (mimeType: string) => {
  const clean = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    clean.startsWith("text/") &&
    !clean.startsWith("text/html") &&
    !clean.startsWith("text/xml")
  )
    return clean;
  if (clean === "application/json") return clean;
  return "text/plain";
};

const cleanFileName = (raw: string) => {
  const trimmed = raw.trim().replaceAll(/[\r\n\0/\\]+/gu, "_");
  return trimmed.length > 0 ? trimmed.slice(0, 255) : "file";
};

const PDF_READ_TIMEOUT_MS = 15_000;

export interface PdfReadDeps {
  hasPdfReader: () => boolean;
  readPdf: (path: string, signal?: AbortSignal) => Promise<string | undefined>;
}

const defaultPdfDeps: PdfReadDeps = {
  hasPdfReader: () =>
    resolveBinary("pdftotext") !== null || resolveBinary("osascript") !== null,
  readPdf: (path, signal) =>
    readPdfText(path, { signal, timeoutMs: PDF_READ_TIMEOUT_MS }),
};

export async function prepareChatFiles(
  incoming: readonly IncomingChatFile[],
  takesPictures: boolean,
  pdfDeps: PdfReadDeps = defaultPdfDeps,
  signal?: AbortSignal
): Promise<PreparedChatFilesResult> {
  if (incoming.length > MAX_PLUGIN_CHAT_FILES)
    return {
      ok: false,
      status: 400,
      why: `You can attach up to ${MAX_PLUGIN_CHAT_FILES} files at once.`,
    };
  let total = 0;
  for (const file of incoming) {
    if (file.bytes.byteLength === 0)
      return { ok: false, status: 400, why: "Empty files can’t be sent." };
    if (file.bytes.byteLength > MAX_PLUGIN_CHAT_FILE_BYTES)
      return {
        ok: false,
        status: 413,
        why: "Each file must be 10 MB or smaller.",
      };
    total += file.bytes.byteLength;
    if (total > MAX_PLUGIN_CHAT_TOTAL_BYTES)
      return {
        ok: false,
        status: 413,
        why: "Files together must be 40 MB or smaller.",
      };
  }

  const prepared: PreparedChatFile[] = [];
  const textBlocks: string[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (const file of incoming) {
    const name = cleanFileName(file.name);
    const imageMime = imageMimeOf(file.bytes);
    if (imageMime !== undefined) {
      if (!takesPictures)
        return {
          ok: false,
          status: 422,
          why: "This model can’t read pictures.",
        };
      prepared.push({
        bytes: file.bytes,
        mimeType: imageMime,
        name,
        type: "image",
      });
      continue;
    }
    if (isPdfBytes(file.bytes)) {
      if (!pdfDeps.hasPdfReader())
        return {
          ok: false,
          status: 422,
          why: "This computer can’t read PDF files yet.",
        };
      signal?.throwIfAborted();
      mkdirSync(chatTmpDir, { mode: 0o700, recursive: true });
      const dir = mkdtempSync(join(chatTmpDir, "pdf-"));
      let extracted: string | undefined;
      try {
        const src = join(dir, "file.pdf");
        await Bun.write(src, file.bytes);
        extracted = await pdfDeps.readPdf(src, signal);
      } finally {
        rmSync(dir, { force: true, recursive: true });
      }
      signal?.throwIfAborted();
      if (extracted === undefined || extracted.trim().length === 0)
        return {
          ok: false,
          status: 422,
          why: "This PDF has no readable text.",
        };
      prepared.push({
        bytes: file.bytes,
        mimeType: "application/pdf",
        name,
        text: extracted,
        type: "file",
      });
      textBlocks.push(asDataOf("attached_file", `File: ${name}\n${extracted}`));
      continue;
    }
    if (hasBinaryControlBytes(file.bytes))
      return {
        ok: false,
        status: 415,
        why: "This chat can’t read that kind of file.",
      };
    let decoded: string;
    try {
      decoded = decoder.decode(file.bytes);
    } catch {
      return {
        ok: false,
        status: 415,
        why: "This chat can’t read that kind of file.",
      };
    }
    if (isSvgFile(name, file.mimeType, decoded))
      return {
        ok: false,
        status: 415,
        why: "This chat can’t read that kind of file.",
      };
    prepared.push({
      bytes: file.bytes,
      mimeType: safeTextMimeOf(file.mimeType),
      name,
      text: decoded,
      type: "file",
    });
    textBlocks.push(asDataOf("attached_file", `File: ${name}\n${decoded}`));
  }

  return {
    files: prepared,
    ok: true,
    prefix: textBlocks.length > 0 ? `${textBlocks.join("\n\n")}\n\n` : "",
  };
}

export interface ChatMessageView {
  at: string;
  by: "owner" | "model";
  ended: "done" | "failed" | "stopped";
  files?: { id: string; name: string; size: number; type: string }[];
  id: string;
  text: string;
  why?: string;
}

export function messagesOf(
  record: Pick<ChatRecord, "ids" | "failure" | "finished">,
  { runs, messages: rows }: ChatThread,
  running?: string
): ChatMessageView[] {
  const messages: ChatMessageView[] = [];
  for (const run of runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
    if (!record.ids.includes(run.userMessageId)) continue;
    const owner = rows.find((m) => m.id === run.userMessageId);
    if (!owner) continue;
    messages.push({
      id: owner.id,
      by: "owner",
      text: ownerText(owner.text),
      ...(owner.attachments !== undefined && owner.attachments.length > 0
        ? {
            files: owner.attachments.map((a) => ({
              id: a.id,
              name: a.name,
              type: a.mimeType,
              size: a.sizeBytes,
            })),
          }
        : {}),
      at: owner.createdAt,
      ended: "done",
    });
    if (running === owner.id) continue;
    const replies = rows.filter(
      (m) => m.runId === run.id && m.role === "assistant"
    );
    const last = replies.at(-1);
    const failure =
      record.failure?.id === owner.id ? record.failure.why : undefined;
    const isFinished =
      run.status === "completed" ||
      record.finished?.includes(owner.id) === true;
    const ended =
      failure !== undefined || run.status === "failed"
        ? "failed"
        : isFinished && last
          ? "done"
          : "stopped";
    messages.push({
      id: last?.id ?? run.id,
      by: "model",
      text: replies.map((m) => m.text).join("\n\n"),
      at: last?.createdAt ?? run.completedAt ?? owner.createdAt,
      ended,
      ...(ended === "failed" ? { why: failure ?? chatFailureOf("") } : {}),
    });
  }
  return messages;
}
