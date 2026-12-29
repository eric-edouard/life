import { createWriteStream, lstatSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

import type { Entry, ZipFile } from "yauzl";
import { openPromise } from "yauzl";

import { cloneFileAtomically } from "../../core/files";
import type { SourceName } from "../../core/source-name";
import type { ZipArchive } from "../shared/contract";
import {
  ExportRefused,
  freeBytesAt,
  refuseIfTooLarge,
} from "../shared/contract";
import { exportFilesOf, firstFormat, isIoError } from "./assistants-exports";
import type { Assistant } from "./assistants-parse";
import { FORMATS } from "./assistants-parse";
import { PART } from "./assistants-records";

export { ExportRefused, refuseIfTooLarge } from "../shared/contract";

/** Opens a `.zip` archive with raw (un-normalized) entry names (`decodeStrings: false`) using statically bundled `yauzl`. */
export async function openZipArchive(path: string): Promise<ZipArchive> {
  const zip = await openPromise(path, {
    autoClose: false,
    decodeStrings: false,
  });
  return {
    close: () => zip.close(),
    async *eachEntry() {
      for await (const entry of zip.eachEntry()) {
        yield {
          compressedSize: entry.compressedSize,
          externalFileAttributes: entry.externalFileAttributes,
          fileName: entry.fileName,
          openReadStream: () => zip.openReadStreamPromise(entry),
          uncompressedSize: entry.uncompressedSize,
        };
      }
    },
  };
}

// An assistant's export as he has it (the .zip from the mail, or its folder) taken into a folder of Life's own: its
// conversation files alone, each written under its bare name. A file in it is a stranger's until proven otherwise.

/** What he calls the assistant. */
export const assistantLabelOf = (source: SourceName) =>
  (FORMATS as Partial<Record<SourceName, { label: string }>>)[source]?.label ??
  source;

export const UNREADABLE_EXPORT =
  "This isn’t an export Life can read. Choose the .zip you got by email.";

const TOO_LARGE = "This file is too large to be an export.";
/** Text packs about ten times smaller. A large file packed far tighter than this is made to fill the memory. */
const MOST_TIMES_PACKED = 100;
const LARGE_BYTES = 256 * 1024 ** 2;
const PRIVATE_MODE = 0o600;
/** A zip packs the file's Unix mode in the attributes' high half, its kind in the top four bits: this one is a link. */
const LINK = 0o12;
const KIND_AT = 2 ** 28;

const isLink = (entry: Entry) =>
  Math.floor(entry.externalFileAttributes / KIND_AT) === LINK;
const isConversations = (name: string) =>
  name === "conversations.json" || PART.test(name);

/** The zip's conversation files, nearest its top (a folder zipped again holds them one level down). */
async function conversationEntries(zip: ZipFile) {
  const found: Entry[] = [];
  // yauzl refuses a name that leaves the folder (`..`, an absolute path) as it reads it.
  for await (const entry of zip.eachEntry()) {
    if (isLink(entry)) {
      throw new ExportRefused(UNREADABLE_EXPORT);
    }
    if (isConversations(basename(entry.fileName))) {
      found.push(entry);
    }
  }
  const depthOf = (e: Entry) => e.fileName.split("/").length;
  const [top] = found.toSorted((a, b) => depthOf(a) - depthOf(b));
  return top
    ? found.filter((e) => dirname(e.fileName) === dirname(top.fileName))
    : [];
}

async function unpackZip(path: string, into: string) {
  const zip = await openPromise(path, { autoClose: false });
  try {
    const entries = await conversationEntries(zip);
    const bytes = entries.reduce((n, e) => n + e.uncompressedSize, 0);
    const packed = entries.reduce((n, e) => n + e.compressedSize, 0);
    if (bytes > LARGE_BYTES && bytes > packed * MOST_TIMES_PACKED) {
      throw new ExportRefused(TOO_LARGE);
    }
    refuseIfTooLarge(bytes, freeBytesAt(into));
    for (const entry of entries) {
      // Its bytes are held to the size it states (`validateEntrySizes`), so the total above holds.
      await pipeline(
        await zip.openReadStreamPromise(entry),
        // `wx`: a name held twice is refused, never overwritten.
        createWriteStream(join(into, basename(entry.fileName)), {
          flags: "wx",
          mode: PRIVATE_MODE,
        })
      );
    }
  } finally {
    zip.close();
  }
}

function copyFolder(path: string, into: string) {
  const files = exportFilesOf(path).map((name) => ({
    name,
    stat: lstatSync(join(path, name)),
  }));
  if (files.some(({ stat }) => !stat.isFile())) {
    throw new ExportRefused(UNREADABLE_EXPORT);
  }
  refuseIfTooLarge(
    files.reduce((n, { stat }) => n + stat.size, 0),
    freeBytesAt(into)
  );
  for (const { name } of files) {
    cloneFileAtomically(join(path, name), join(into, name));
  }
}

/** `error` in words for him when the file is at fault; a disk's own error (full, refused) is thrown as it is. */
export function exportRefusalOf(error: unknown): ExportRefused {
  if (error instanceof ExportRefused) {
    return error;
  }
  if (isIoError(error)) {
    throw error;
  }
  return new ExportRefused(UNREADABLE_EXPORT);
}

/**
 * Takes the conversation files of the export at `path` (a .zip or a folder) into the empty folder `into`, and says whose
 * export it is. Refused in words (`ExportRefused`): no export, a broken or hostile zip, or not `asked`'s.
 */
export async function unpackExport(
  path: string,
  into: string,
  asked?: SourceName
): Promise<Assistant> {
  let source: Assistant | undefined;
  try {
    if (statSync(path).isDirectory()) {
      copyFolder(path, into);
    } else {
      await unpackZip(path, into);
    }
    source = firstFormat(into);
  } catch (error) {
    throw exportRefusalOf(error);
  }
  if (!source) {
    throw new ExportRefused(UNREADABLE_EXPORT);
  }
  if (asked !== undefined && asked !== "" && source !== asked) {
    const label = assistantLabelOf(source);
    throw new ExportRefused(
      `This file is a ${label} export. Add it to ${label} instead.`
    );
  }
  return source;
}
