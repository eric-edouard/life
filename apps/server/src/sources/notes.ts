import { HOUR } from "../core/clock";
import type { SourceEvent } from "../records/source";
import { ARCHIVE, newestArchived, type Row, readArchived } from "./archived";
import { type Descriptor, sourceFile } from "./contract";
import { copyNotes, type NoteFile } from "./notes-copy";

// Apple Notes' archived versions read back for memory: notes are memory only, never his words for actions.

// Each version in the window, with the base of what it changed: the last live version before it (from before the
// window too). A deletion, and a restore after it, are dated when Life saw them: Notes keeps no time for either. A shared
// note's lines may be a co-editor's: they are never his.
const SQL = `select v.rowid as id, v.note as chat, v.title || iif(v.shared, ' (shared)', '') as chatName,
    iif(v.shared, 'shared note', null) as sender, not v.shared as fromMe, iif(v.deleted or p.deleted, v.seenAt, v.at) as at,
    v.text, v.files, v.deleted, p.deleted as restored, l.text as before, l.files as filesBefore
  from versions v
  left join versions p on p.rowid = (select max(x.rowid) from versions x where x.note = v.note and x.rowid < v.rowid)
  left join versions l on l.rowid =
    (select max(x.rowid) from versions x where x.note = v.note and x.rowid < v.rowid and not x.deleted)
  where iif(v.deleted or p.deleted, v.seenAt, v.at) >= ?`;

/** A version's lines: its text, and Apple's text of each attachment that has no file to read (a table, a scan). */
const linesOf = (text: string, files: NoteFile[]) =>
  [
    ...text.split("\n"),
    ...files.flatMap((f) =>
      f.text && !f.path ? [`[attachment: ${f.text}]`] : []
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
      const files: NoteFile[] = JSON.parse(r.files);
      const had: NoteFile[] = JSON.parse(r.filesBefore ?? "[]");
      const ids = new Set(had.map((f) => f.id));
      return {
        files: files
          .filter((f) => f.path && !ids.has(f.id))
          .map((f) =>
            sourceFile({ name: f.name, path: f.path, ref: `notes:${f.id}` })
          ),
        text: r.deleted
          ? `[deleted the note ${r.chatName ?? r.chat}]`
          : [
              ...(r.restored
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
export const newestNote = () =>
  newestArchived("notes", "select at from versions order by at desc limit 1");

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
  },
};
