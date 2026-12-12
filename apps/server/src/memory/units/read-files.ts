import { isSameStamp, readFileStamp } from "../../core/file-stamp";
import { FileEntry } from "../../records/file-entry";
import type { SourceEvent, SourceFile } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { fileRefOf, isGone } from "../corrections/deletions";
import { readAppendedLatest } from "../store/appended-reads";
import { FILES } from "../store/memory-paths";
import { isOnHand } from "./file-byte-readers";

// What Life read off a message's files (memory/files.jsonl), shown as lines of its message: every step, search and the
// connector read files only here. Writing those lines is `message-files.ts`'s.

/** What Messages leaves in a message's text where a file was: U+FFFC. */
const PLACEHOLDER = String.fromCharCode(0xff_fc);
const KINDS: [string, string][] = [
  ["image/", "photo"],
  ["video/", "video"],
  ["audio/", "audio"],
  ["application/pdf", "pdf"],
];

let shownFiles:
  | {
      all: ReadonlyMap<string, FileEntry>;
      d: Deletions;
      files: ReadonlyMap<string, FileEntry>;
      stamp: ReturnType<typeof readFileStamp>;
    }
  | undefined;

/** A file as a line of its message: `[photo IMG_2910.HEIC, described by Life: … | text: …]`, `[video …, not on this Mac]`. */
function fileLine(f: SourceFile, e: FileEntry | undefined): string {
  const kind = fileKindOf(f.mime);
  const read = `${e?.description ? `, described by Life: ${e.description}` : ""}${e?.text ? ` | text: ${e.text}` : ""}`;
  return `[${kind}${f.name ? ` ${f.name}` : ""}${read || (isOnHand(f) ? "" : ", not on this Mac")}]`;
}

/** What a file is, by its mime: photo, video, audio, pdf, else document. */
export const fileKindOf = (mime: string): string =>
  KINDS.find(([prefix]) => mime.startsWith(prefix))?.[1] ?? "document";

/** A message's own words: its text less the U+FFFC a file leaves in it. */
export const messageWordsOf = (text: string): string =>
  text.replaceAll(PLACEHOLDER, "").trim();

/**
 * Events with their files as lines of their text, in place of the U+FFFC a file leaves in it; an event with neither
 * text nor file is left out, but a phone call, whose line its readers write (`textOf`). Every reader of chats and
 * mail goes through it.
 */
export const showFiles = (
  events: SourceEvent[],
  known: ReadonlyMap<string, FileEntry>
) =>
  events.flatMap(({ files = [], ...e }) => {
    const text = [
      messageWordsOf(e.text),
      ...files.map((f) => fileLine(f, known.get(f.ref))),
    ]
      .filter(Boolean)
      .join("\n");
    return text || e.phoneCall || e.reaction ? [{ ...e, text }] : [];
  });

/** Every line the ledger read, the latest for each ref winning: what the description paths ask, so a file he deleted is never read again. */
export const keptFileLines = (): ReadonlyMap<string, FileEntry> =>
  readAppendedLatest(FILES, FileEntry, (e) => e.ref);

/**
 * What Life read off each file a message carried (`keptFileLines`), a file he deleted left out: what every reader shows.
 * Kept while both reads it joins are unchanged (`isSameStamp` on `FILES`, `deletionsNow`); shared.
 */
export const readFiles = (): ReadonlyMap<string, FileEntry> => {
  const stamp = readFileStamp(FILES);
  const all = keptFileLines();
  const d = deletionsNow();
  if (
    !shownFiles ||
    shownFiles.all !== all ||
    shownFiles.d !== d ||
    !isSameStamp(shownFiles.stamp, stamp)
  ) {
    const files =
      d.refs.size === 0
        ? all
        : new Map([...all].filter(([ref]) => !isGone(fileRefOf(ref), d)));
    shownFiles = { all, d, files, stamp };
  }
  return shownFiles.files;
};
