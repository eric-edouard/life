import { closeSync, openSync, readSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import { sha256Of } from "../../core/hash";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { oneLine } from "./draft";

// Review/proof files attached to an owner request so the owner can inspect the actual deliverable
// (images or PDFs) beside the decision. Stored in the existing private `ask-files/` directory by sha256,
// completely separate from outbound `draft.files`.

/** Private kept-files directory shared with Ask Life attachments and `keep_picture` (`<sha256>`, 0600). */
export const ASK_FILES_DIR = join(dirname(AGENT_SERVICE_STORE), "ask-files");

const ASK_FILE_ID = /^file_[0-9a-f]{64}$/;

/** Whether `id` is a private kept file id (`file_<64 lowercase hex>`). */
export const isAskFileId = (id: string) => ASK_FILE_ID.test(id);

/** Path of kept file `id`'s bytes in private storage (never checks existence). */
export const askFilePathOf = (id: string) =>
  join(ASK_FILES_DIR, id.slice("file_".length));

/** Supported proof file MIME types: images Life renders + PDF documents. */
export const REVIEW_FILE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/heic",
  "application/pdf",
] as const;
export type ReviewFileMime = (typeof REVIEW_FILE_MIMES)[number];

const HEIC_BRANDS = /^(?:heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/;

/** Image MIME detected from the first bytes of a file; undefined for anything else. */
function imageTypeOf(head: Buffer) {
  const text = head.toString("latin1");
  if (text.startsWith("\u0089PNG\r\n\u001A\n")) {
    return "image/png" as const;
  }
  if (text.startsWith("\u00FF\u00D8\u00FF")) {
    return "image/jpeg" as const;
  }
  if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) {
    return "image/gif" as const;
  }
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") {
    return "image/webp" as const;
  }
  return text.slice(4, 8) === "ftyp" && HEIC_BRANDS.test(text.slice(8, 12))
    ? ("image/heic" as const)
    : undefined;
}

/** Reads the first 12 bytes of a regular file (never opens directories or named pipes). */
function readMagicHead(path: string): Buffer | undefined {
  if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
    return undefined;
  }
  const head = Buffer.alloc(12);
  const fd = openSync(path, "r");
  try {
    return head.subarray(0, readSync(fd, head));
  } finally {
    closeSync(fd);
  }
}

/** Image MIME of the regular file at `path` by magic bytes; undefined for anything else. */
export function readImageType(path: string) {
  const head = readMagicHead(path);
  return head ? imageTypeOf(head) : undefined;
}

/** Image or PDF MIME of the regular file at `path` by magic bytes; undefined for anything else. */
export function readReviewFileType(path: string): ReviewFileMime | undefined {
  const head = readMagicHead(path);
  if (!head) {
    return undefined;
  }
  const img = imageTypeOf(head);
  if (img !== undefined) {
    return img;
  }
  return head.toString("latin1").startsWith("%PDF-")
    ? "application/pdf"
    : undefined;
}

const MIME_EXTENSIONS: Record<ReviewFileMime, string> = {
  "application/pdf": "pdf",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const LEADING_DOTS = /^\.+/;

const stripControlChars = (value: string) => {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) >= 0x20) {
      out += value[i];
    }
  }
  return out;
};

/** Safe display filename preserving extension (adds one from `mime` when absent so Quick Look recognizes PDFs/images). */
export function reviewFileNameOf(
  given: string | undefined,
  sourcePath: string | undefined,
  mime: ReviewFileMime
) {
  const fallback = mime === "application/pdf" ? "document.pdf" : "picture";
  const trimmedGiven = given?.trim() ?? "";
  const fromPath =
    sourcePath !== undefined && sourcePath !== ""
      ? basename(sourcePath)
      : undefined;
  const raw = trimmedGiven !== "" ? trimmedGiven : (fromPath ?? fallback);
  const cleaned = stripControlChars(basename(raw))
    .replace(LEADING_DOTS, "")
    .trim();
  const clean = cleaned !== "" ? cleaned : fallback;
  const ext = MIME_EXTENSIONS[mime];
  if (mime === "application/pdf" && !clean.toLowerCase().endsWith(".pdf")) {
    return `${clean}.pdf`;
  }
  return clean.includes(".") ? clean : `${clean}.${ext}`;
}

/** What an asker passes for each proof file on `submit_request_for_owner`: either a kept `file` id or an absolute local `path`. */
export const ReviewFileInput = z
  .object({
    changed: z.boolean().optional(),
    file: z.string().regex(ASK_FILE_ID).optional(),
    label: oneLine(80).optional(),
    name: oneLine(160).optional(),
    optionId: z.string().min(1).max(40).optional(),
    path: z.string().min(1).max(4000).optional(),
  })
  .strict()
  .refine((f) => (f.file !== undefined) !== (f.path !== undefined), {
    message: "each review file names exactly one of `file` or `path`",
  });
export type ReviewFileInput = z.infer<typeof ReviewFileInput>;

/** Stamped, immutable proof file stored on a submitted request (`requests-for-owner.jsonl`). */
export const StoredReviewFile = z
  .object({
    changed: z.boolean().optional(),
    id: z.string().regex(ASK_FILE_ID),
    label: oneLine(80).optional(),
    mime: z.enum(REVIEW_FILE_MIMES),
    name: oneLine(160),
    optionId: z.string().min(1).max(40).optional(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.int().positive(),
  })
  .strict();
export type StoredReviewFile = z.infer<typeof StoredReviewFile>;

/** Wire projection of one review file attached to an owner request. */
export interface ShownReviewFile {
  available: boolean;
  changed?: boolean;
  id: string;
  index: number;
  label?: string;
  mime: ReviewFileMime;
  name: string;
  optionId?: string;
  sha256: string;
  size: number;
}

/** Fast O(1) availability + type check used when projecting requests on the wire. */
export function isReviewFileReadableFast(f: StoredReviewFile): boolean {
  if (!isAskFileId(f.id)) {
    return false;
  }
  const path = askFilePathOf(f.id);
  const stat = statSync(path, { throwIfNoEntry: false });
  return (
    stat?.isFile() === true &&
    stat.size === f.size &&
    readReviewFileType(path) === f.mime
  );
}

/** Full cryptographic integrity + type check used before serving bytes or accepting a dependent approval. */
export async function isReviewFileIntact(
  f: StoredReviewFile
): Promise<boolean> {
  if (!isReviewFileReadableFast(f)) {
    return false;
  }
  return (await sha256Of(askFilePathOf(f.id))) === f.sha256;
}

/** Projects stored review files onto the wire with their stable index and live availability. */
export const shownReviewFilesOf = (
  files: readonly StoredReviewFile[] | undefined
): ShownReviewFile[] =>
  (files ?? []).map((f, index) => ({
    available: isReviewFileReadableFast(f),
    ...(f.changed === undefined ? {} : { changed: f.changed }),
    id: f.id,
    index,
    ...(f.label === undefined ? {} : { label: f.label }),
    mime: f.mime,
    name: f.name,
    ...(f.optionId === undefined ? {} : { optionId: f.optionId }),
    sha256: f.sha256,
    size: f.size,
  }));

/** Returns the first required review file whose bytes are missing, changed, or wrong type; undefined when all pass. */
export async function readBrokenReviewFile(
  files: readonly StoredReviewFile[]
): Promise<StoredReviewFile | undefined> {
  for (const f of files) {
    // biome-ignore lint/performance/noAwaitInLoops: stop at first missing/changed proof file.
    if (!(await isReviewFileIntact(f))) {
      return f;
    }
  }
  return undefined;
}
