import { createWriteStream, rmSync } from "node:fs";
import { join, posix } from "node:path";
import { pipeline } from "node:stream/promises";

import type { OpenZip, ZipArchive, ZipEntry } from "../shared/contract";
import {
  ExportRefused,
  freeBytesAt,
  refuseIfTooLarge,
} from "../shared/contract";
import { exportChatNameOf } from "./whatsapp-export-files";

// Untrusted WhatsApp .zip export reader (Mac and Windows): validates every entry path, rejects symlinks and zip bombs,
// and streams only the single chat text file into a private staging directory under a Windows-safe filename.

/** Hard ceiling for a single WhatsApp chat text file (256 MiB of plain text). */
export const MAX_CHAT_TXT_BYTES = 256 * 1024 * 1024;
/** Maximum central-directory entries scanned before refusing an archive. */
const MAX_ZIP_ENTRIES = 50_000;
/** Compression ratio guard for large text entries (matches assistants-unpack). */
const LARGE_RATIO_BYTES = 16 * 1024 * 1024;
const MAX_PACKED_RATIO = 100;
/** Allow root (`_chat.txt`) or one folder deep (`Folder/_chat.txt`); refuse deeper nesting. */
const MAX_DEPTH = 2;
const PRIVATE_MODE = 0o600;
/** Unix symlink mode in zip externalFileAttributes high 4 bits (`0o120000`). */
const LINK = 0o12;
const KIND_AT = 2 ** 28;

const CHAT_FILE = /^(?:_chat|WhatsApp Chat with .+)\.txt$/i;
const WINDOWS_DRIVE = /^[A-Za-z]:/;
const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*\p{Cc}\u2028\u2029]/gu;
const WINDOWS_DEVICE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/iu;
const MAX_SAFE_NAME = 120;

const UNREADABLE_ZIP = "This isn’t a valid WhatsApp .zip archive.";
const TOO_LARGE = "This WhatsApp chat file is too large to import.";

const isLink = (entry: ZipEntry) =>
  Math.floor(entry.externalFileAttributes / KIND_AT) === LINK;

/** Rejects path traversal, absolute paths, backslashes, Windows drive prefixes and NUL bytes. */
function assertSafeEntryPath(rawName: string | Buffer): string {
  const name = typeof rawName === "string" ? rawName : rawName.toString("utf8");
  if (
    name.includes("\0") ||
    name.includes("\\") ||
    name.startsWith("/") ||
    WINDOWS_DRIVE.test(name) ||
    name.split("/").includes("..")
  ) {
    throw new ExportRefused(UNREADABLE_ZIP);
  }
  return name;
}

/** Sanitizes an untrusted chat name for both macOS and Windows filesystems; undefined falls back to `_chat.txt`. */
export function sanitizeWhatsappChatName(
  raw: string | undefined
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const cleaned = raw
    .replace(ILLEGAL_FILENAME_CHARS, "")
    .replace(/[. ]+$/u, "")
    .trim()
    .slice(0, MAX_SAFE_NAME)
    .replace(/[. ]+$/u, "")
    .trim();
  if (cleaned === "" || WINDOWS_DEVICE.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

/** Scans `zip` as untrusted input and returns the single matching WhatsApp chat `.txt` entry, or `undefined` if none. */
async function findChatEntry(
  zip: ZipArchive
): Promise<{ entry: ZipEntry; fileName: string } | undefined> {
  const matches: { depth: number; entry: ZipEntry; fileName: string }[] = [];
  let count = 0;
  for await (const entry of zip.eachEntry()) {
    count += 1;
    if (count > MAX_ZIP_ENTRIES) {
      throw new ExportRefused(TOO_LARGE);
    }
    const fileName = assertSafeEntryPath(entry.fileName);
    if (isLink(entry)) {
      throw new ExportRefused(UNREADABLE_ZIP);
    }
    if (fileName.endsWith("/")) {
      continue;
    }
    const segments = fileName.split("/");
    const base = posix.basename(fileName);
    if (segments[0] === "__MACOSX" || base.startsWith("._")) {
      continue;
    }
    if (!CHAT_FILE.test(base)) {
      continue;
    }
    if (segments.length > MAX_DEPTH) {
      throw new ExportRefused(
        "This WhatsApp archive has nested folders Life won’t unpack."
      );
    }
    matches.push({ depth: segments.length, entry, fileName });
  }
  if (matches.length === 0) {
    return undefined;
  }
  const minDepth = Math.min(...matches.map((m) => m.depth));
  const top = matches.filter((m) => m.depth === minDepth);
  if (top.length > 1) {
    throw new ExportRefused(
      "This archive holds more than one WhatsApp chat file."
    );
  }
  return top[0];
}

async function* limitBytes(
  source: AsyncIterable<Uint8Array>,
  maxBytes: number
) {
  let streamed = 0;
  for await (const chunk of source) {
    streamed += chunk.byteLength;
    if (streamed > maxBytes) {
      throw new ExportRefused(TOO_LARGE);
    }
    yield chunk;
  }
}

/**
 * Extracts the single WhatsApp chat `.txt` from an untrusted `.zip` into `intoDir` under a Windows-safe filename.
 * Returns the extracted `.txt` path, or `null` if the `.zip` contains no WhatsApp chat file (e.g. an assistant export).
 * Throws `ExportRefused` on hostile, oversized, deeply nested, ambiguous or corrupt archives.
 */
export async function extractWhatsappZip(
  zipPath: string,
  intoDir: string,
  opts: { maxBytes?: number; openZip: OpenZip }
): Promise<string | null> {
  const maxBytes = opts.maxBytes ?? MAX_CHAT_TXT_BYTES;
  let zip: ZipArchive;
  try {
    // Caller passes `openZipArchive` (statically bundled `yauzl` with `decodeStrings: false`).
    zip = await opts.openZip(zipPath);
  } catch (error) {
    if (error instanceof ExportRefused) {
      throw error;
    }
    throw new ExportRefused(UNREADABLE_ZIP);
  }
  try {
    let found: { entry: ZipEntry; fileName: string } | undefined;
    try {
      found = await findChatEntry(zip);
    } catch (error) {
      if (error instanceof ExportRefused) {
        throw error;
      }
      throw new ExportRefused(UNREADABLE_ZIP);
    }
    if (!found) {
      return null;
    }
    const { entry, fileName } = found;
    if (entry.uncompressedSize > maxBytes) {
      throw new ExportRefused(TOO_LARGE);
    }
    if (
      entry.uncompressedSize > LARGE_RATIO_BYTES &&
      entry.uncompressedSize > entry.compressedSize * MAX_PACKED_RATIO
    ) {
      throw new ExportRefused(TOO_LARGE);
    }
    refuseIfTooLarge(entry.uncompressedSize, freeBytesAt(intoDir));

    const segments = fileName.split("/");
    const base = posix.basename(fileName);
    const parent = segments.length > 1 ? segments[0] : undefined;
    const safeName = sanitizeWhatsappChatName(
      exportChatNameOf(base) ??
        (parent !== undefined ? exportChatNameOf(parent) : undefined) ??
        exportChatNameOf(zipPath)
    );
    const outName =
      safeName !== undefined
        ? `WhatsApp Chat with ${safeName}.txt`
        : "_chat.txt";
    const outPath = join(intoDir, outName);

    try {
      await pipeline(
        limitBytes(await entry.openReadStream(), maxBytes),
        createWriteStream(outPath, { flags: "wx", mode: PRIVATE_MODE })
      );
    } catch (error) {
      rmSync(outPath, { force: true });
      if (error instanceof ExportRefused) {
        throw error;
      }
      throw new ExportRefused(UNREADABLE_ZIP);
    }
    return outPath;
  } finally {
    zip.close();
  }
}
