import { randomUUID } from "node:crypto";
import {
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { copyFile, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import { z } from "zod";

import { askFilePathOf } from "../../agent-service-reads/ask-files";
import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, DAY, HOUR } from "../../core/clock";
import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { MessageDraft } from "../../memory/asks/draft";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { isSendingOf } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";

// Draft files: the files his phone uploads (`POST /files`, the agent service's ask-files) that his card's draft names as
// `{upload, name, type}`. Host copies each to `draft-files/<sha256>/<name>` before the card is asked, so `memory/`
// gets an absolute path like any draft's and never reads the agent service's store. A message's file an agent opens is
// kept the same way (`keepDraftFile`, `message-files-for-agent.ts`), so its draft can name it. The sweep removes a copy
// once no card names it and it is over an hour old.
// Privacy: they stay on this Mac, and leave only as a card's draft he sends (SECURITY.md, "What leaves the Mac").

/** Where the copies are: `<sha256>/<name>`. */
export const DRAFT_FILES_DIR = join(LIFE_STATE_DIR, "draft-files");

/** A copy kept with no card naming it: it is made before its card's `asked` line exists. */
const UNNAMED_FOR = HOUR;
/** How long a card whose send voided (`not sent`) keeps its files for a retry. */
const NOT_SENT_FOR = 7 * DAY;

/** A file his phone uploaded, as his draft names it: the upload's id, and the name and type it was uploaded with. */
export const DraftUpload = z
  .object({
    name: z.string().min(1).max(255),
    type: z
      .string()
      .max(100)
      .regex(/^[a-z]+\/[a-z0-9.+-]+$/),
    upload: z.string().regex(/^file_[0-9a-f]{64}$/),
  })
  .strict();
type DraftUpload = z.infer<typeof DraftUpload>;

/** A draft as the connector takes it: each file an absolute path, or one his phone uploaded (`DraftUpload`). */
export const ConnectorDraft = MessageDraft.extend({
  files: z
    .array(z.union([MessageDraft.shape.files.unwrap().element, DraftUpload]))
    .min(1)
    .optional(),
});

/** The extensions a type's subtype doesn't give. ponytail: the common ones; the subtype otherwise. */
const EXTENSIONS: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "image/jpeg": "jpg",
  "text/plain": "txt",
  "video/quicktime": "mov",
};

const stripControl = (s: string): string => {
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    if (s.charCodeAt(i) >= 0x20) {
      out += s[i];
    }
  }
  return out;
};
const LEADING_DOTS = /^\.+/;
/** What a Windows file name never holds, and DEL: a mail names its files as it likes, and they go to any computer. */
const REFUSED = /[<>:"|?*\u007F]/g;
/** The bytes a disk takes in one name. */
const NAME_BYTES = 255;

/** `name` within `NAME_BYTES`, its extension kept. */
function shortNameOf(name: string) {
  const extension = extname(name);
  let stem = name.slice(0, name.length - extension.length);
  while (stem.length > 1 && Buffer.byteLength(stem + extension) > NAME_BYTES) {
    stem = sliceWellFormedOf(stem, stem.length - 1);
  }
  return stem + extension;
}

/** A name safe on disk that keeps his file's own: its last part, no control character, no leading dot, short enough, an extension from `type` when it has none (the send reads the type from it). */
function safeNameOf(name: string, type: string) {
  const base =
    stripControl(basename(name.replaceAll("\\", "/")))
      .replace(REFUSED, "_")
      .replace(LEADING_DOTS, "")
      .trim() || "file";
  return shortNameOf(
    base.includes(".")
      ? base
      : `${base}.${EXTENSIONS[type] ?? type.split("/")[1]}`
  );
}

/** A draft file named by its bytes' `sha256`, whole or not at all, `write` making it: its path. */
async function keptAt(
  sha256: string,
  { name, type }: { name: string; type: string },
  write: (part: string) => Promise<void>
) {
  const dir = join(DRAFT_FILES_DIR, sha256);
  const path = join(dir, safeNameOf(name, type));
  mkdirSync(dir, { mode: 0o700, recursive: true });
  // Its hour starts at the copy, whatever the copy kept of the original's times.
  const touch = (file: string) => {
    const now = clock();
    utimesSync(file, now, now);
  };
  // Named by its bytes: one already there, which another card may be sending, is this one.
  if (existsSync(path)) {
    touch(path);
    return path;
  }
  const part = join(dir, `${randomUUID()}.part`);
  try {
    await write(part);
    touch(part);
    renameSync(part, path);
  } finally {
    rmSync(part, { force: true });
  }
  return path;
}

/** `bytes` kept as a draft file, for a draft to name by its path. */
export const keepDraftFile = (
  bytes: Uint8Array,
  file: { name: string; type: string }
): Promise<string> =>
  keptAt(digest("sha256", bytes, 64), file, (part) =>
    writeFile(part, bytes, { mode: 0o600 })
  );

/** Upload `f` copied to its draft file, now (a clone where the disk can, and never holding the server): its path. Throws `Not asked: …` when its bytes are gone. */
async function draftFileOf(f: DraftUpload) {
  const from = askFilePathOf(f.upload);
  if (!existsSync(from)) {
    throw new Error(
      `Not asked: ${f.name} is no longer on the Mac; attach it again.`
    );
  }
  return await keptAt(f.upload.slice("file_".length), f, (part) =>
    copyFile(from, part, constants.COPYFILE_FICLONE)
  );
}

/**
 * A draft as `submitOwnerRequest` takes it: each upload copied to its draft file (`draftFileOf`). Only his own app
 * uploads: an agent naming one is refused.
 */
export async function withDraftFilesOf(
  draft: z.infer<typeof ConnectorDraft> | undefined,
  agent: string | undefined
): Promise<MessageDraft | undefined> {
  if (!draft) {
    return undefined;
  }
  const { files, ...rest } = draft;
  if (!files) {
    return rest;
  }
  if (
    agent !== undefined &&
    agent !== "" &&
    files.some((f) => typeof f !== "string")
  ) {
    throw new Error("Not asked: an uploaded file is his own app's to send.");
  }
  return {
    ...rest,
    files: await Promise.all(
      files.map(async (f) => (typeof f === "string" ? f : await draftFileOf(f)))
    ),
  };
}

/**
 * Whether a card still needs its draft's files: pending (open, held, waiting; one a `not sent` voided only for 7
 * days), or answered and its send not ended. Answered any other way, sent back, lapsed, seen or withdrawn, it doesn't.
 */
function isHoldingFiles(d: SubmittedRequestForOwner, now: Date) {
  if (d.state === "answered") {
    return isSendingOf(d);
  }
  if (d.state === "scheduled") {
    return true;
  }
  if (!(d.state === "open" || d.state === "held" || d.state === "waiting")) {
    return false;
  }
  return !d.notSent || now.getTime() - Date.parse(d.notSent.at) < NOT_SENT_FOR;
}

/**
 * Removes the draft files no card holds (`isHoldingFiles`) once over an hour old, and the folders left empty; the
 * cards are read only when one is that old. The watcher's, hourly. Returns how many it removed.
 */
export function sweepDraftFiles(
  cards = () =>
    agentQuestionsNow(clock(), { includeOwnerComposedMessages: true })
) {
  if (!existsSync(DRAFT_FILES_DIR)) {
    return 0;
  }
  const now = clock();
  const before = now.getTime() - UNNAMED_FOR;
  const old = readdirSync(DRAFT_FILES_DIR).flatMap((dir) =>
    readdirSync(join(DRAFT_FILES_DIR, dir))
      .map((name) => join(DRAFT_FILES_DIR, dir, name))
      .filter((path) => statSync(path).mtimeMs < before)
  );
  if (old.length === 0) {
    return 0;
  }
  const held = new Set(
    cards()
      .filter((d) => isHoldingFiles(d, now))
      .flatMap((d) => d.draft?.files?.map((f) => f.path) ?? [])
  );
  const gone = old.filter((path) => !held.has(path));
  for (const path of gone) {
    rmSync(path, { force: true });
  }
  for (const dir of readdirSync(DRAFT_FILES_DIR)) {
    const path = join(DRAFT_FILES_DIR, dir);
    if (readdirSync(path).length === 0) {
      rmdirSync(path);
    }
  }
  return gone.length;
}
