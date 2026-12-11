import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "node:zlib";
import { clock } from "../../core/clock";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore, readStoreStamp } from "../../core/sqlite";
import {
  readCopierCheckpoint,
  writeCopierCheckpoint,
} from "../archive/archive-checkpoints";
import type {
  LatestNoteVersion,
  NotesArchive,
  NoteVersion,
} from "../archive/archive-store";
import { withNotesArchive } from "../archive/archive-store";
import { ARCHIVE, archiveDb } from "../archive/archived";
import { eachField, fieldsOf } from "../formats/protobuf";
import { PHONE_SLICE } from "../phone/phone-copy";
import { fromAppleS } from "../shared/normalize";

// Apple Notes' own store, opened read-only by `copyNotes`, which keeps every version of each note in the archive.
// Only the Notes app writes it, iCloud sync included, so an iPhone edit lands here while Notes runs on the Mac.

export const NOTES = join(
  HOME,
  "Library/Group Containers/group.com.apple.notes"
);
const CHECKBOX = 103;

/** A note as the store lists it. `unreadable`: locked (encrypted) or not downloaded yet. `deleted`: in Recently Deleted or marked. */
interface StoreNote {
  at: string;
  deleted: number;
  folder: string | null;
  id: string;
  pk: number;
  shared: number;
  title: string | null;
  unreadable: number;
}

const entity = (name: string) =>
  `(select Z_ENT from Z_PRIMARYKEY where Z_NAME = '${name}')`;

/** Listed notes one SQL batch reads (F6); `listNotes` never loads the whole store in one call. */
const NOTES_LIST_BATCH: typeof PHONE_SLICE = PHONE_SLICE;

const mapStoreNote = ({
  modified,
  ...n
}: StoreNote & { modified: number | null }): StoreNote => ({
  ...n,
  at: fromAppleS(modified ?? Number()).toISOString(),
});

export const listNotes = (
  db: Database,
  o: { afterPk?: number; limit?: number } = {}
): StoreNote[] => {
  const afterPk = o.afterPk ?? Number();
  const limit = o.limit ?? NOTES_LIST_BATCH;
  return db
    .query<StoreNote & { modified: number | null }, [number, number]>(
      `select o.Z_PK as pk, o.ZIDENTIFIER as id, o.ZTITLE1 as title, f.ZTITLE2 as folder,
              o.ZSERVERSHAREDATA is not null as shared, o.ZMODIFICATIONDATE1 as modified,
              coalesce(f.ZFOLDERTYPE = 1 or o.ZMARKEDFORDELETION = 1, 0) as deleted,
              coalesce(o.ZISPASSWORDPROTECTED = 1 or o.ZNEEDSINITIALFETCHFROMCLOUD = 1
                or o.ZMODIFICATIONDATE1 is null, 0) as unreadable
         from ZICCLOUDSYNCINGOBJECT o left join ZICCLOUDSYNCINGOBJECT f on f.Z_PK = o.ZFOLDER
        where o.Z_ENT = ${entity("ICNote")} and o.Z_PK > ?
        order by o.Z_PK limit ?`
    )
    .all(afterPk, limit)
    .map(mapStoreNote);
};

const allListedNotesOf = (store: Database): StoreNote[] => {
  const notes: StoreNote[] = [];
  for (let afterPk = Number(); ; ) {
    const batch = listNotes(store, { afterPk });
    if (batch.at(Number()) === undefined) {
      return notes;
    }
    notes.push(...batch);
    if (batch.length < NOTES_LIST_BATCH) {
      return notes;
    }
    for (const row of batch) {
      afterPk = row.pk;
    }
  }
};

const field = (buf: Uint8Array | undefined, n: number) =>
  buf ? fieldsOf(buf).get(n) : undefined;
const sub = (buf: Uint8Array | undefined, n: number) => {
  const v = field(buf, n);
  return v instanceof Uint8Array ? v : undefined;
};
const decode = (buf: Uint8Array | undefined) =>
  buf ? new TextDecoder().decode(buf) : "";

/**
 * A note body (gzip, or zlib before 2019): document (2) → note (3) → text (2), and its attribute runs (5), each covering
 * `length` (1) UTF-16 units of the text. A checklist run (style 103) marks its lines `[ ]` or `[x]` (done, 5 → 2), so a
 * tick is a change of text; an attachment run names the attachment (12 → 1), whose place in the text is U+FFFC.
 */
export function noteBody(data: Uint8Array) {
  const note = sub(sub(unzipSync(data), 2), 3);
  const text = decode(sub(note, 2));
  const marks: string[] = [];
  const attachments: string[] = [];
  let at = 0;
  let line = 0;
  for (const [num, run] of note ? eachField(note) : []) {
    if (num !== 5 || !(run instanceof Uint8Array)) {
      continue;
    }
    const length = field(run, 1);
    const span = text.slice(at, at + (typeof length === "number" ? length : 0));
    at += span.length;
    const style = sub(run, 2);
    const checklist = field(style, 1) === CHECKBOX && sub(style, 5);
    const last = line + span.slice(0, -1).split("\n").length - 1;
    for (let l = line; checklist && l <= last; l += 1) {
      marks[l] = field(checklist, 2) ? "[x] " : "[ ] ";
    }
    const attachment = decode(sub(sub(run, 12), 1));
    if (attachment) {
      attachments.push(attachment);
    }
    line += span.split("\n").length - 1;
  }
  return {
    attachments,
    text: text
      .split("\n")
      .map((l, i) => (marks[i] ?? "") + l)
      .join("\n")
      .replaceAll("￼", ""),
  };
}

/**
 * A readable note's text and its attachments as the body holds them now (a gallery's scans with it): type, file name
 * and path in Notes' Media folder, and Apple's own text of it (OCR of a photo or scan, a table's summary).
 */
export function noteVersion(db: Database, source: string, pk: number) {
  const row = db
    .query<{ data: Uint8Array | null }, [number]>(
      "select ZDATA as data from ZICNOTEDATA where ZNOTE = ?"
    )
    .get(pk);
  const { attachments, text } = row?.data
    ? noteBody(row.data)
    : { attachments: [], text: "" };
  const query = db.query<
    {
      account: string | null;
      generation: string | null;
      id: string;
      media: string | null;
      name: string | null;
      text: string | null;
      type: string | null;
    },
    [string]
  >(
    `select a.ZIDENTIFIER as id, a.ZTYPEUTI as type, m.ZFILENAME as name, m.ZIDENTIFIER as media,
            m.ZGENERATION1 as generation, acc.ZIDENTIFIER as account, coalesce(a.ZOCRSUMMARY, a.ZSUMMARY) as text
       from ZICCLOUDSYNCINGOBJECT a
       left join ZICCLOUDSYNCINGOBJECT p on p.Z_PK = a.ZPARENTATTACHMENT
       left join ZICCLOUDSYNCINGOBJECT m on m.Z_PK = a.ZMEDIA
       left join ZICCLOUDSYNCINGOBJECT acc on acc.Z_PK = m.ZACCOUNT6
      where a.Z_ENT = ${entity("ICAttachment")} and ? in (a.ZIDENTIFIER, p.ZIDENTIFIER)
      order by p.Z_PK is not null, a.Z_PK`
  );
  const files = attachments.flatMap((id) =>
    query.all(id).map(({ account, generation, media, ...f }) => ({
      ...f,
      path:
        account && media && f.name
          ? join(
              source,
              `Accounts/${account}/Media/${media}`,
              generation ?? "",
              f.name
            )
          : null,
    }))
  );
  return { files, text };
}

/** An attachment as the archive keeps it (as JSON). */
export type NoteFile = ReturnType<typeof noteVersion>["files"][number];

// A note edited in the last 2 minutes is still being typed: it is archived once quiet, so typing makes one version.
// ponytail: an edit purged ("Delete now") within those 2 minutes is lost; a shorter wait means more versions.
const QUIET_MS = 120_000;
// More notes than this gone at once is a sign-out or a rebuilt store, not deletions: none is marked.
const MASS_VANISH = 20;
/** Notes whose text a pass decodes at most (F6); the rest wait for the next pass. */
export const NOTES_SLICE = 100;
// `<dir>\n<note>` -> the state already compared with its latest version, since a pin or a move changes the edit time
// and not the text. Kept only for notes the store still lists.
const checked = new Map<string, string>();
// The archive whose mass vanishing was last logged: logged once while it lasts.
let refusedDir: string | undefined;

/** Deleted versions for the archived notes gone from the store; none when too many went at once (logged once). */
function goneVersions(
  latest: LatestNoteVersion[],
  present: Set<string>,
  dir: string,
  seenAt: string
): NoteVersion[] {
  const gone = latest.filter((v) => !(v.deleted || present.has(v.note)));
  if (gone.length > MASS_VANISH || (gone.length > 0 && present.size === 0)) {
    if (refusedDir !== dir) {
      console.error(
        `${seenAt} notes: ${gone.length} gone from the store at once, none marked deleted`
      );
    }
    refusedDir = dir;
    return [];
  }
  if (refusedDir === dir) {
    refusedDir = undefined;
  }
  return gone.map((v) => ({
    at: seenAt,
    deleted: 1,
    files: "[]",
    folder: v.folder,
    note: v.note,
    seenAt,
    shared: v.shared,
    text: "",
    title: v.title,
  }));
}

export const NOTES_STORE_SHAPE: StoreShape = {
  Z_PRIMARYKEY: ["Z_ENT", "Z_NAME"],
  ZICCLOUDSYNCINGOBJECT: [
    "Z_PK",
    "Z_ENT",
    "ZIDENTIFIER",
    "ZTITLE1",
    "ZFOLDER",
    "ZMODIFICATIONDATE1",
  ],
  ZICNOTEDATA: ["ZNOTE", "ZDATA"],
};

/** A listed note's new versions against its latest archived body: its edit, then its deletion. */
function changedVersionsOf(
  n: StoreNote,
  o: {
    body: Pick<NoteVersion, "deleted" | "files" | "text"> | null | undefined;
    seenAt: string;
    version: ReturnType<typeof noteVersion>;
  }
): NoteVersion[] {
  const version = (
    body: { files: string; text: string },
    deleted: number
  ): NoteVersion => ({
    at: n.at,
    deleted,
    files: body.files,
    folder: n.folder,
    note: n.id,
    seenAt: o.seenAt,
    shared: n.shared,
    text: body.text,
    title: n.title,
  });
  // A note in Recently Deleted still has its text: its last edit is kept before the deleted row.
  const v = { files: JSON.stringify(o.version.files), text: o.version.text };
  const p = o.body;
  return [
    ...(!p ||
    (p.deleted ? !n.deleted : p.text !== v.text || p.files !== v.files)
      ? [version(v, 0)]
      : []),
    ...(n.deleted && !p?.deleted
      ? [version({ files: "[]", text: "" }, 1)]
      : []),
  ];
}

function collectNoteVersions(
  store: Database,
  archive: NotesArchive,
  o: { dir: string; now: number; slice: number; source: string }
) {
  const latest = new Map(archive.latestVersions().map((v) => [v.note, v]));
  const seenAt = new Date(o.now).toISOString();
  const notes = allListedNotesOf(store);
  const present = new Set(notes.map((n) => n.id));
  for (const key of checked.keys()) {
    if (
      key.startsWith(`${o.dir}\n`) &&
      !present.has(key.slice(o.dir.length + 1))
    ) {
      checked.delete(key);
    }
  }
  const versions: NoteVersion[] = [];
  const nextChecked: [string, string][] = [];
  let isOpen = false;
  let decoded = 0;
  // ponytail: a note is compared again only when its edit time moves, so a change that leaves the time alone (Apple's
  // OCR of a photo finishing later) waits for the next edit.
  for (const n of notes) {
    const key = `${o.dir}\n${n.id}`;
    const last = latest.get(n.id);
    const stamp = `${last?.rowid} ${n.at} ${n.deleted}`;
    if (
      n.unreadable ||
      (last?.at === n.at && last.deleted === n.deleted) ||
      checked.get(key) === stamp
    ) {
      continue;
    }
    if (o.now - Date.parse(n.at) < QUIET_MS || decoded === o.slice) {
      isOpen = true;
      continue;
    }
    decoded += 1;
    versions.push(
      ...changedVersionsOf(n, {
        body: last && archive.versionBody(last.rowid),
        seenAt,
        version: noteVersion(store, o.source, n.pk),
      })
    );
    nextChecked.push([key, stamp]);
  }
  versions.push(...goneVersions([...latest.values()], present, o.dir, seenAt));
  return { isOpen, nextChecked, versions };
}

/**
 * Archives a new version of each note whose text, attachments or deleted state changed. Returns how many. The store's
 * listing is the change detector; at most `slice` notes are decoded a pass. Its stamp is kept (`archive-notes.json`)
 * only once nothing waits: no note still being typed, none left past the slice.
 */
export function copyNotes(
  source = NOTES,
  dir = ARCHIVE,
  now = clock().getTime(),
  slice = NOTES_SLICE
): number {
  const path = join(source, "NoteStore.sqlite");
  if (!existsSync(path)) {
    return 0;
  }
  const checkpoint = readCopierCheckpoint("notes", dir);
  const stamp = readStoreStamp(path);
  if (
    stamp &&
    existsSync(archiveDb("notes", dir)) &&
    checkpoint.stamp === stamp
  ) {
    return 0;
  }
  const store = openNativeStore(path, "notes", NOTES_STORE_SHAPE);
  try {
    return withNotesArchive(dir, (archive) => {
      const collected = collectNoteVersions(store, archive, {
        dir,
        now,
        slice,
        source,
      });
      const added = archive.appendVersions(collected.versions);
      // Recorded only after the insert commits, so a failed write retries on the next poll.
      for (const [key, seen] of collected.nextChecked) {
        checked.set(key, seen);
      }
      writeCopierCheckpoint("notes", dir, {
        fresh: 0,
        ...(!collected.isOpen && stamp ? { stamp } : {}),
      });
      return added;
    });
  } finally {
    store.close();
  }
}
