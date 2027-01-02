import { z } from "zod";

import { HOUR } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import type { SourceEvent } from "../../records/source";
import type { Row } from "../archive/archived";
import { ARCHIVE, newestArchived, readArchived } from "../archive/archived";
import type { Descriptor, Newest } from "../shared/contract";
import { sourceFile } from "../shared/normalize";
import type { NoteFile } from "./notes-copy";
import { copyNotes, hasCopiedNotes } from "./notes-copy";

// Apple Notes' archived versions read back for memory: notes are memory only, never his words for actions.

// Each version in the window, with the base of what it changed: the last live version before it (from before the
// window too). A deletion, and a restore after it, are dated when Life saw them: Notes keeps no time for either. A shared
// note's lines may be a co-editor's: they are never his.
const SQL = `with candidates as materialized (
    select +rowid as rowid from versions where at >= ?1
    union
    select +rowid as rowid from versions where seenAt >= ?1
  ),
  touched_notes as materialized (
    select distinct +v.note as note from candidates c join versions v on v.rowid = c.rowid
  ),
  timeline as (
    select v.rowid, v.note, v.title, v.shared, v.at, v.seenAt, v.text, v.files, v.deleted,
      lag(v.deleted) over (partition by v.note order by v.rowid) as restored,
      max(case when not v.deleted then v.rowid end) over (
        partition by v.note order by v.rowid rows between unbounded preceding and 1 preceding
      ) as liveRowid
    from touched_notes tn cross join versions v on v.note = tn.note
  )
  select t.rowid as id, t.note as chat, t.title || iif(t.shared, ' (shared)', '') as chatName,
      iif(t.shared, 'shared note', null) as sender, not t.shared as fromMe,
      iif(t.deleted or t.restored, t.seenAt, t.at) as at,
      t.text, t.files, t.deleted, t.restored, l.text as before, l.files as filesBefore
    from timeline t
    join candidates c on c.rowid = t.rowid
    left join versions l on l.rowid = t.liveRowid
   where iif(t.deleted or t.restored, t.seenAt, t.at) >= ?1`;

const noteFilesSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string().nullable(),
    path: z.string().nullable(),
    text: z.string().nullable(),
    type: z.string().nullable(),
  })
);

/** A version's lines: its text, and Apple's text of each attachment that has no file to read (a table, a scan). */
const linesOf = (text: string, files: NoteFile[]) =>
  [
    ...text.split("\n"),
    ...files.flatMap((f) =>
      f.text !== null && f.text !== "" && (f.path === null || f.path === "")
        ? [`[attachment: ${f.text}]`]
        : []
    ),
  ].filter((l) => l.trim());

/** What a version changed, line by line: removed (`− `), then added (`+ `). A first version is its whole text. */
function changes(after: string[], before?: string[]) {
  if (!before) {
    return after;
  }
  const [was, now] = [new Set(before), new Set(after)];
  return [
    ...before.filter((l) => !now.has(l)).map((l) => `− ${l}`),
    ...after.filter((l) => !was.has(l)).map((l) => `+ ${l}`),
  ];
}

/**
 * The note versions the archive saw since `since`, as messages in one chat per note (its title, "(shared)" when
 * shared), his own unless shared: each shows what it changed, a deletion "[deleted the note <title>]", and carries the
 * attachments it added. Two days with the same change (a tick undone and redone) hash the same: the second is a
 * duplicate.
 */
export function readAppleNotes(
  since: Date,
  before?: Date,
  { archive = ARCHIVE } = {}
): SourceEvent[] {
  return readArchived<
    Row & {
      before: string | null;
      files: string;
      filesBefore: string | null;
      restored: number | null;
    }
  >("notes", SQL, since, {
    archive,
    before,
    more: (r) => {
      const files: NoteFile[] = parseJsonWith(
        r.files,
        noteFilesSchema,
        "notes files"
      );
      const had: NoteFile[] = parseJsonWith(
        r.filesBefore ?? "[]",
        noteFilesSchema,
        "notes previous files"
      );
      const ids = new Set(had.map((f) => f.id));
      return {
        files: files
          .filter((f) => f.path !== null && f.path !== "" && !ids.has(f.id))
          .map((f) =>
            sourceFile({ name: f.name, path: f.path, ref: `notes:${f.id}` })
          ),
        text: r.deleted
          ? `[deleted the note ${r.chatName ?? r.chat}]`
          : [
              ...(r.restored !== null && r.restored !== 0
                ? [`[restored the note ${r.chatName ?? r.chat}]`]
                : []),
              ...changes(
                linesOf(r.text, files),
                r.before === null ? undefined : linesOf(r.before, had)
              ),
            ].join("\n"),
      };
    },
    sender: String,
  });
}

/** The newest note version the archive kept (the status snapshot). */
export const newestNote = (dir = ARCHIVE): Newest =>
  newestArchived("notes", "select max(at) as at from versions", dir);

export const notesSource: Descriptor = {
  integration: {
    privacy:
      "Read on this computer from the Notes app's store; what Life reads goes to the AI you chose, and turning the source off stops it.",
    requirements: [{ check: "full_disk_access", kind: "permission" }],
    value: {
      answer:
        "Your note from 4 October: the order for Sam's birthday, to collect at 10.",
      ask: "What did I write down about the bakery?",
    },
  },
  kind: "own_writing",
  label: "Notes",
  onMap: {
    about: "Your Apple Notes.",
    group: 2,
    noun: "note",
    order: 5,
  },
  settingsLabel: "Apple Notes",
  activity: { saved: "note" },
  macOnly: true,
  name: "notes",
  newest: newestNote,
  read: readAppleNotes,
  silentAfter: 7 * 24 * HOUR,
  store: {
    app: "Notes",
    copies: "versions",
    copy: () => ({ chatRows: 0, messages: copyNotes() }),
    deleted: {},
    hasFirstCopy: () => hasCopiedNotes(),
  },
};
