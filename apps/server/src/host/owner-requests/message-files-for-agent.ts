import { sliceWellFormedOf } from "../../core/clip-words";
import { redact } from "../../core/redact";
import { shownRecentFileNameOf } from "../../memory/asks/draft";
import { parseRef } from "../../memory/refs/refs";
import { isReadOnDemand } from "../../memory/units/file-byte-readers";
import { readMessageById } from "../../memory/units/message-by-id";
import {
  readDocumentText,
  readFileBytes,
} from "../../memory/units/message-files";
import { fileKindOf, isFileDeleted } from "../../memory/units/read-files";
import type { SourceFile } from "../../records/source";
import { keepDraftFile } from "./draft-files";

// A message's files as an agent gets them when it opens the message (`fetch`): each a private copy on this computer, its
// path for the agent to read, save or put in a draft's `files`, and, for an agent on this computer, a document's words. Life holds the sign-ins the bytes
// need, and an agent has none of them, so without this an agent could name a mail's PDF and never read or attach it.

/** The characters of its files' words one message gives: a contract of some pages; the whole file is at its path. */
const WORDS_MAX = 20_000;
/** The most a draft's files take together: a larger one is never read whole into the server's memory to copy it. */
const COPY_MAX_BYTES = 100_000_000;
/** What a file's name, path and notes take of the room, beside its words. */
const FRAME = 600;
/** How long one document's reader may take. */
const READ_MS = 30_000;

const whyNoBytesOf = (f: SourceFile) =>
  isReadOnDemand(f)
    ? "its mail service did not give it just now: open this message again to retry"
    : "not downloaded on this computer: opening it in its own app there downloads it";

/** One file: its name, type, path and up to `room` characters of its words (undefined: none). */
async function fileLinesOf(
  f: SourceFile,
  room: number | undefined,
  signal?: AbortSignal
) {
  const name = shownRecentFileNameOf(f.name, fileKindOf(f.mime));
  const label = `[${redact(name)}] ${f.mime}`;
  if (f.path !== undefined && Bun.file(f.path).size > COPY_MAX_BYTES) {
    return [`${label}: over 100 MB, more than a draft can carry`];
  }
  const bytes = await readFileBytes(f);
  // Deleted, or its caller gone, while its bytes came: never kept.
  if (isFileDeleted(f.ref) || signal?.aborted === true) {
    return [];
  }
  if (!bytes) {
    return [`${label}: ${whyNoBytesOf(f)}`];
  }
  const path = await keepDraftFile(bytes, {
    name: f.name ?? "",
    type: f.mime,
  });
  if (room === undefined || room <= 0) {
    return [`${label}: ${path}`];
  }
  const text = redact(
    (await readDocumentText(path, f.mime, { signal, timeoutMs: READ_MS })) ?? ""
  ).trim();
  const words = sliceWellFormedOf(text, room);
  return [
    `${label}: ${path}`,
    ...(words ? [words] : []),
    ...(words.length < text.length
      ? ["(its words are cut here: the whole file is at its path)"]
      : []),
  ];
}

/**
 * The files of message `ref` (`msg:<source>|<id>`) for an agent, as lines to follow the message's own; none for any
 * other ref, a message with no files, or what the owner or its sender deleted. `room`, the characters they may take; `withWords`, a document's words too.
 */
export async function messageFilesForAgent(
  ref: string,
  {
    room = Number.POSITIVE_INFINITY,
    signal,
    withWords,
  }: { room?: number; signal?: AbortSignal; withWords: boolean }
): Promise<string[]> {
  const r = parseRef(ref.startsWith("life:") ? ref.slice(5) : ref);
  if ("error" in r || r.kind !== "message") {
    return [];
  }
  const found = readMessageById(r);
  if (!found.found || found.event.deleted === true) {
    return [];
  }
  const files = found.event.files ?? [];
  const lines: string[] = [];
  let left = Math.min(WORDS_MAX, room - FRAME * files.length);
  // One at a time: a mail's files share one download.
  for (const f of files) {
    if (signal?.aborted === true || isFileDeleted(f.ref)) {
      continue;
    }
    const its = await fileLinesOf(f, withWords ? left : undefined, signal);
    lines.push(...its);
    left -= its.slice(1).join("\n").length;
  }
  return lines.length > 0
    ? [
        "Its files, copied to this computer (a draft's `files` takes these paths; a copy no draft names lasts an hour):",
        ...lines,
      ]
    : [];
}
