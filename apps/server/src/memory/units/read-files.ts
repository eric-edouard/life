import { daysBefore } from "../../core/clock";
import { isSameStamp, readFileStamp } from "../../core/file-stamp";
import { FileEntry } from "../../records/file-entry";
import type { SourceEvent, SourceFile } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { fileRefOf, isGone } from "../corrections/deletions";
import { runAt } from "../runs/run-ids";
import { readAppendedLatest } from "../store/appended-reads";
import { FILES } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { isOnHand } from "./file-byte-readers";

// What Life read off a message's files (memory/files.jsonl), shown as lines of its message: every step, search and the
// connector read files only here. Writing those lines is `message-files.ts`'s.

/** What Messages leaves in a message's text where a file was: U+FFFC. */
const PLACEHOLDER = String.fromCharCode(0xff_fc);
/** What a file is, by its mime (`fileKindOf`). */
export type FileKind = "audio" | "document" | "pdf" | "photo" | "video";
const KINDS: [string, FileKind][] = [
  ["image/", "photo"],
  ["video/", "video"],
  ["audio/", "audio"],
  ["application/pdf", "pdf"],
];

interface FileView {
  describedOn: (day: string) => number;
  files: ReadonlyMap<string, FileEntry>;
}
let shownFiles:
  | {
      all: ReadonlyMap<string, FileEntry>;
      d: Deletions;
      stamp: ReturnType<typeof readFileStamp>;
      view: FileView;
    }
  | undefined;

/**
 * How many contents the model described on `day`, by their hash (one content met under several refs counts once). Only
 * lines whose run id starts within a day of `day` reach `localDate` (a zone can shift the day by one), so a long ledger costs a prefix check each.
 * The night's runs count too (a 3am night describing yesterday's files spends today's): the limit is a ceiling on a
 * day's spend, whoever spent it, and the night's leftovers are few.
 */
const describedOn = (
  known: ReadonlyMap<string, FileEntry>,
  day: string
): number => {
  const near = new Set([daysBefore(day, 1), day, daysBefore(day, -1)]);
  return new Set(
    [...known.values()].flatMap((e) =>
      e.madeBy &&
      near.has(e.madeBy.run.slice(0, 10)) &&
      localDate(runAt(e.madeBy.run)) === day
        ? [e.hash]
        : []
    )
  ).size;
};

/** A file as a line of its message: `[photo IMG_2910.HEIC, described by Life: … | text: …]`, `[video …, not on this Mac]`. */
function fileLine(f: SourceFile, e: FileEntry | undefined): string {
  const kind = fileKindOf(f.mime);
  const desc = e?.description;
  const text = e?.text;
  const read = `${typeof desc === "string" && desc !== "" ? `, described by Life: ${desc}` : ""}${typeof text === "string" && text !== "" ? ` | text: ${text}` : ""}`;
  return `[${kind}${typeof f.name === "string" && f.name !== "" ? ` ${f.name}` : ""}${read || (isOnHand(f) ? "" : ", not on this Mac")}]`;
}

/** What a file is, by its mime: photo, video, audio, pdf, else document. */
export const fileKindOf = (mime: string): FileKind =>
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
) => {
  const d = deletionsNow();
  return events.flatMap(({ files = [], ...e }) => {
    const text = [
      messageWordsOf(e.text),
      ...files.map((f) =>
        isFileDeleted(f.ref, d)
          ? `[${fileKindOf(f.mime)}]`
          : fileLine(f, known.get(f.ref))
      ),
    ]
      .filter(Boolean)
      .join("\n");
    return text || e.phoneCall || e.reaction ? [{ ...e, text }] : [];
  });
};
export const isFileDeleted = (ref: string, d = deletionsNow()): boolean =>
  isGone(fileRefOf(ref), d);

/** Only the spend count includes deleted lines. Deleting a description cannot refund the call. */
export const fileViewOf = (
  all: ReadonlyMap<string, FileEntry>,
  d: Deletions
): FileView => ({
  describedOn: (day: string): number => describedOn(all, day),
  files:
    d.refs.size === 0
      ? all
      : new Map([...all].filter(([ref]) => !isFileDeleted(ref, d))),
});

/** Shared until either the append-only ledger or his deletions change. */
export const readFileView = (): FileView => {
  const stamp = readFileStamp(FILES);
  const all = readAppendedLatest(FILES, FileEntry, (e) => e.ref);
  const d = deletionsNow();
  if (
    !shownFiles ||
    shownFiles.all !== all ||
    shownFiles.d !== d ||
    !isSameStamp(shownFiles.stamp, stamp)
  ) {
    shownFiles = { all, d, stamp, view: fileViewOf(all, d) };
  }
  return shownFiles.view;
};

export const readFiles = (): ReadonlyMap<string, FileEntry> =>
  readFileView().files;
