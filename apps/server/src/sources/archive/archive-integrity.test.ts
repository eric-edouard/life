import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  backfilledTo,
  backfillRangeOf,
  readCopierCheckpoint,
  writeCopierCheckpoint,
} from "./archive-checkpoints";
import {
  openBridged,
  openNotes,
  openScreen,
  openWhatsapp,
  withBridgedArchive,
  withGmailArchive,
  withNotesArchive,
  withPhoneArchive,
  withScreenArchive,
  withScreenWordsArchive,
  withWhatsappArchive,
} from "./archive-store";
import type { BridgedVersion } from "./archive-store-bridged";
import {
  archiveCheckpointPath,
  archiveDb,
  archivedTitleReader,
  incomingArchived,
  LATEST_VERSIONS,
  openArchiveReadOnly,
  readArchived,
  readArchivedMessageAt,
  shownChatNameOf,
  wordsSqlOf,
} from "./archived";

const temps: string[] = [];
const makeTemp = (prefix = "life-arch-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const bridgedVersion = (
  patch: Partial<BridgedVersion> = {}
): BridgedVersion => ({
  at: "2026-12-20T10:00:00.000Z",
  chat: "!room-1:example.test",
  chatName: "Ada (LINE)",
  deleted: 0,
  eventId: "$evt-1",
  fromMe: 0,
  id: 1,
  seenAt: "2026-12-20T10:00:01.000Z",
  sender: "@ada:example.test",
  senderName: "Ada",
  text: "version A",
  type: "m.text",
  ...patch,
});

describe("append-only preservation and edit/delete invariants", () => {
  test("bridged archive preserves A -> B -> A edit reverts, idempotent deletes, and deleted view text", () => {
    const dir = makeTemp("life-arch-bridged-");
    const added = withBridgedArchive("line", dir, (a) => {
      const n1 = a.appendVersions([
        {
          files: [],
          versions: [
            bridgedVersion({ id: 1, text: "alpha" }),
            // Exact duplicate of current latest in same batch -> skipped.
            bridgedVersion({ id: 2, text: "alpha" }),
            bridgedVersion({ id: 3, text: "beta" }),
            // Revert A -> B -> A MUST append a 3rd row (#1928).
            bridgedVersion({ id: 4, text: "alpha" }),
            // Repeating latest "alpha" again is idempotent.
            bridgedVersion({ id: 5, text: "alpha" }),
          ],
        },
      ]);
      // Deletion tombstone preserves all earlier versions and is itself idempotent.
      const n2 = a.appendVersions([
        {
          files: [],
          versions: [
            bridgedVersion({
              deleted: 1,
              id: 6,
              seenAt: "2026-12-20T10:05:00.000Z",
              text: "",
            }),
            bridgedVersion({
              deleted: 1,
              id: 7,
              seenAt: "2026-12-20T10:06:00.000Z",
              text: "",
            }),
          ],
        },
      ]);
      return { n1, n2 };
    });

    expect(added).toEqual({ n1: 3, n2: 1 });

    const db = openArchiveReadOnly("line", dir);
    try {
      const rows = db
        .query<{ deleted: number; text: string }, []>(
          "select text, deleted from messages order by rowid"
        )
        .all();
      expect(rows).toEqual([
        { deleted: 0, text: "alpha" },
        { deleted: 0, text: "beta" },
        { deleted: 0, text: "alpha" },
        { deleted: 1, text: "" },
      ]);
      const deletedRows = db
        .query<{ deletedSeenAt: string; text: string }, []>(
          "select text, deletedSeenAt from deleted order by id"
        )
        .all();
      expect(deletedRows).toHaveLength(3);
      expect(
        deletedRows.every((r) => r.deletedSeenAt === "2026-12-20T10:05:00.000Z")
      ).toBe(true);

      // LATEST_VERSIONS surfaces the latest reverted version (id=4) with preserved text and deleted = 1.
      const shown = db
        .query<{ deleted: number; id: number; text: string }, [string]>(
          LATEST_VERSIONS
        )
        .all("2026-12-20T00:00:00.000Z");
      expect(
        shown.map(({ deleted, id, text }) => ({ deleted, id, text }))
      ).toEqual([{ deleted: 1, id: 4, text: "alpha" }]);
    } finally {
      db.close();
    }
  });

  test("bridged commitPass deduplicates across homeserver generations and rolls back atomically on error", () => {
    const dir = makeTemp("life-arch-crossgen-");
    withBridgedArchive("line", dir, (a) => {
      const first = a.commitPass(
        {
          chat: {
            details: [
              {
                chat: "!old-room:example.test",
                editedAt: null,
                key: "$old-1",
                kind: "image",
                preview: null,
                replyTo: null,
                seenAt: "2026-12-20T10:00:01.000Z",
                stream: 10,
                thumbnail: null,
              },
            ],
            reactions: [
              {
                at: "2026-12-20T10:01:00.000Z",
                chat: "!old-room:example.test",
                eventId: "$old-rx",
                fromMe: 0,
                key: "👍",
                onEventId: "$old-1",
                removed: 0,
                seenAt: "2026-12-20T10:01:01.000Z",
                sender: "@ada:example.test",
              },
            ],
            stickers: [],
          },
          files: [
            {
              chat: "!old-room:example.test",
              eventId: "$old-1",
              files: JSON.stringify([
                { fileName: "pic.jpg", path: "media/pic.jpg" },
              ]),
            },
          ],
          versions: [
            bridgedVersion({
              chat: "!old-room:example.test",
              eventId: "$old-1",
              id: 10,
              text: "see pic",
            }),
          ],
        },
        10
      );
      expect(first).toEqual({ chatRows: 2, messages: 2 });
      expect(a.copiedStream()).toBe(10);

      // New homeserver generation replays the exact same message under a new eventId/chat, plus one genuinely new message.
      const replay = a.commitPass(
        {
          chat: {
            details: [
              {
                chat: "!new-room:example.test",
                editedAt: null,
                key: "$new-1",
                kind: "image",
                preview: null,
                replyTo: null,
                seenAt: "2026-12-21T10:00:01.000Z",
                stream: 1,
                thumbnail: null,
              },
            ],
            reactions: [
              {
                at: "2026-12-20T10:01:00.000Z",
                chat: "!new-room:example.test",
                eventId: "$new-rx",
                fromMe: 0,
                key: "👍",
                onEventId: "$new-1",
                removed: 0,
                seenAt: "2026-12-21T10:01:01.000Z",
                sender: "@ada:example.test",
              },
            ],
            stickers: [],
          },
          files: [
            {
              chat: "!new-room:example.test",
              eventId: "$new-1",
              files: JSON.stringify([
                { fileName: "pic.jpg", path: "media/pic.jpg" },
              ]),
            },
          ],
          versions: [
            bridgedVersion({
              chat: "!new-room:example.test",
              eventId: "$new-1",
              id: 1,
              text: "see pic",
            }),
            bridgedVersion({
              at: "2026-12-21T11:00:00.000Z",
              chat: "!new-room:example.test",
              eventId: "$new-2",
              id: 2,
              text: "genuinely new",
            }),
          ],
        },
        2,
        { dedupeAcrossGenerations: true }
      );
      expect(replay).toEqual({ chatRows: 0, messages: 1 });
      expect(a.copiedStream()).toBe(2);
    });

    // Inject a temporary abort trigger on `message_details` to simulate a mid-pass write failure.
    const triggerDb = openBridged("line", dir);
    try {
      triggerDb.run(
        `create trigger abort_test_detail before insert on message_details
         when new.kind = 'abort-pass'
         begin select raise(abort, 'simulated mid-pass failure'); end`
      );
    } finally {
      triggerDb.close();
    }

    withBridgedArchive("line", dir, (a) => {
      // Mid-pass failure rolls back ALL versions, files, chat rows, and copied.stream atomically.
      expect(() =>
        a.commitPass(
          {
            chat: {
              details: [
                {
                  chat: "!new-room:example.test",
                  editedAt: null,
                  key: "$ok-before-boom",
                  kind: "abort-pass",
                  preview: null,
                  replyTo: null,
                  seenAt: "2026-12-21T12:00:01.000Z",
                  stream: 3,
                  thumbnail: null,
                },
              ],
              reactions: [],
              stickers: [],
            },
            files: [],
            versions: [
              bridgedVersion({
                at: "2026-12-21T12:00:00.000Z",
                eventId: "$ok-before-boom",
                id: 3,
                text: "must roll back",
              }),
            ],
          },
          99
        )
      ).toThrow("simulated mid-pass failure");
      expect(a.copiedStream()).toBe(2);
    });

    const db = openArchiveReadOnly("line", dir);
    try {
      expect(
        db
          .query<{ text: string }, []>(
            "select text from messages order by rowid"
          )
          .all()
      ).toEqual([{ text: "see pic" }, { text: "genuinely new" }]);
    } finally {
      db.close();
    }
  });

  test("WhatsApp archive deduplicates null-chat rows (#2671), preserves A -> B -> A edits, and surfaces both bridge and Desktop deletes", () => {
    const dir = makeTemp("life-arch-wa-");
    withWhatsappArchive(dir, (wa) => {
      const nullRow = {
        at: "2026-12-20T09:00:00.000Z",
        chat: null,
        chatName: null,
        fromMe: 0,
        id: "wa-null-1",
        media: "",
        seenAt: "2026-12-20T09:00:01.000Z",
        sender: null,
        senderName: null,
        shared: 0,
        text: "orphan",
        type: 0,
      };
      // Repeated null-chat row must insert ONCE (null-safe `is` comparison, #2671).
      expect(wa.appendMessages([nullRow, nullRow], false)).toBe(1);
      expect(wa.appendMessages([nullRow], false)).toBe(0);

      // Edit revert A -> B -> A in routine mode (`isFull = false`).
      const base = {
        ...nullRow,
        chat: "15550001111@s.whatsapp.net",
        chatName: "Sam",
        id: "wa-edit-1",
      };
      expect(
        wa.appendMessages(
          [
            { ...base, text: "A" },
            { ...base, text: "B" },
            { ...base, text: "A" },
            { ...base, text: "A" },
          ],
          false
        )
      ).toBe(3);

      // Bridge-style delete (`bridge-delete:<id>`, type 14) + Desktop-style delete (same chat/at/fromMe, type 14).
      const desktopMsg = {
        ...base,
        at: "2026-12-20T09:10:00.000Z",
        id: "wa-desk-1",
        text: "disappearing desktop text",
      };
      wa.appendMessages(
        [
          desktopMsg,
          {
            ...base,
            at: "2026-12-20T09:15:00.000Z",
            id: "bridge-delete:wa-edit-1",
            seenAt: "2026-12-20T09:15:05.000Z",
            text: "",
            type: 14,
          },
          {
            ...desktopMsg,
            id: "wa-desk-tombstone",
            seenAt: "2026-12-20T09:16:05.000Z",
            text: "",
            type: 14,
          },
        ],
        false
      );

      // appendBridge attaches details to min(rowid) and silently skips details for non-existent messages; insertDetails is null-safe.
      const detailAdded = wa.appendBridge(
        [
          {
            at: "2026-12-20T09:20:00.000Z",
            chat: "15550001111@s.whatsapp.net",
            chatName: "Sam",
            fromMe: 1,
            id: "wa-br-1",
            media: "",
            seenAt: "2026-12-20T09:20:01.000Z",
            sender: "me",
            senderName: null,
            text: "bridged",
            type: 0,
          },
        ],
        [
          {
            chat: "15550001111@s.whatsapp.net",
            editedAt: "2026-12-20T09:21:00.000Z",
            key: "wa-br-1",
            kind: null,
            preview: null,
            replyTo: null,
            seenAt: "2026-12-20T09:21:01.000Z",
            thumbnail: null,
          },
          {
            chat: "15550001111@s.whatsapp.net",
            editedAt: null,
            key: "missing-msg-id",
            kind: "gif",
            preview: null,
            replyTo: null,
            seenAt: "2026-12-20T09:21:01.000Z",
            thumbnail: null,
          },
        ]
      );
      expect(detailAdded).toBe(1);
      expect(
        wa.hasEdit(
          "15550001111@s.whatsapp.net",
          "wa-br-1",
          "2026-12-20T09:21:00.000Z"
        )
      ).toBe(true);
      const stream = wa.firstVersionStream(
        "15550001111@s.whatsapp.net",
        "wa-br-1"
      );
      expect(typeof stream).toBe("number");
      // Null-safe dedupe on identical detail row.
      expect(
        wa.appendDetails([
          {
            chat: "15550001111@s.whatsapp.net",
            editedAt: "2026-12-20T09:21:00.000Z",
            key: "wa-br-1",
            kind: null,
            preview: null,
            replyTo: null,
            seenAt: "2026-12-20T09:22:00.000Z",
            stream: stream ?? 0,
            thumbnail: null,
          },
        ])
      ).toBe(0);
    });

    const db = openArchiveReadOnly("whatsapp", dir);
    try {
      const deleted = db
        .query<{ id: string; text: string }, []>(
          "select id, text from deleted order by at, id, text"
        )
        .all();
      expect(deleted.map((r) => `${r.id}:${r.text}`)).toEqual([
        "wa-edit-1:A",
        "wa-edit-1:A",
        "wa-edit-1:B",
        "wa-desk-1:disappearing desktop text",
      ]);
    } finally {
      db.close();
    }
  });

  test("Notes archive preserves every old version and its deleted view surfaces only the latest pre-delete version", () => {
    const dir = makeTemp("life-arch-notes-");
    withNotesArchive(dir, (notes) => {
      expect(
        notes.appendVersions([
          {
            at: "2026-12-18T08:00:00.000Z",
            deleted: 0,
            files: "[]",
            folder: "Ideas",
            note: "note-1",
            seenAt: "2026-12-18T08:01:00.000Z",
            shared: 0,
            text: "draft one",
            title: "Trip",
          },
          {
            at: "2026-12-19T08:00:00.000Z",
            deleted: 0,
            files: "[]",
            folder: "Ideas",
            note: "note-1",
            seenAt: "2026-12-19T08:01:00.000Z",
            shared: 0,
            text: "draft two (final)",
            title: "Trip Final",
          },
          {
            at: "2026-12-20T08:00:00.000Z",
            deleted: 1,
            files: "[]",
            folder: "Ideas",
            note: "note-1",
            seenAt: "2026-12-20T08:01:00.000Z",
            shared: 0,
            text: "",
            title: "Trip Final",
          },
        ])
      ).toBe(3);

      const latest = notes.latestVersions();
      expect(latest).toHaveLength(1);
      expect(latest[0]?.deleted).toBe(1);
      expect(notes.versionBody(latest[0]?.rowid ?? 0)).toEqual({
        deleted: 1,
        files: "[]",
        text: "",
      });
    });

    const db = openNotes(dir);
    try {
      const deleted = db
        .query<{ chatName: string; deletedSeenAt: string; text: string }, []>(
          "select chatName, text, deletedSeenAt from deleted"
        )
        .all();
      // Only v2 ("draft two (final)") is returned by `deleted`, never v1 ("draft one").
      expect(deleted).toEqual([
        {
          chatName: "Trip Final",
          deletedSeenAt: "2026-12-20T08:01:00.000Z",
          text: "draft two (final)",
        },
      ]);
      // All 3 versions remain intact in `versions`.
      expect(
        db.query<{ n: number }, []>("select count(*) as n from versions").get()
          ?.n
      ).toBe(3);
    } finally {
      db.close();
    }
  });

  test("Phone, Screen, ScreenWords, and Gmail archives uphold dedupe, pre-migration backup, and cross-account isolation", async () => {
    const dir = makeTemp("life-arch-multi-");

    // Phone archive: A -> B -> A appends 3 rows; duplicate latest skipped.
    withPhoneArchive(dir, (p) => {
      expect(
        p.appendCalls([
          {
            at: "2026-12-20T08:00:00.000Z",
            id: "c1",
            payload: '{"dur":0}',
            seenAt: "2026-12-20T08:00:01.000Z",
          },
          {
            at: "2026-12-20T08:00:00.000Z",
            id: "c1",
            payload: '{"dur":0}',
            seenAt: "2026-12-20T08:00:02.000Z",
          },
          {
            at: "2026-12-20T08:00:00.000Z",
            id: "c1",
            payload: '{"dur":45}',
            seenAt: "2026-12-20T08:01:00.000Z",
          },
          {
            at: "2026-12-20T08:00:00.000Z",
            id: "c1",
            payload: '{"dur":0}',
            seenAt: "2026-12-20T08:02:00.000Z",
          },
        ])
      ).toBe(3);
    });

    // Screen archive + ScreenWords pre-migration backup without touching Screen Time rows.
    withScreenArchive(dir, (s) => {
      const ev = {
        at: "2026-12-20T08:00:00.000Z",
        bundle: "com.example.editor",
        device: "mac",
        domain: "",
        seenAt: "2026-12-20T08:00:01.000Z",
        starting: 1,
        stream: "app",
        visit: "",
      };
      expect(s.appendEvents([ev, ev])).toBe(1);
    });
    withScreenWordsArchive(dir, (sw) => {
      const id = sw.append({
        app: "com.example.editor",
        appName: "Editor",
        at: "2026-12-20T08:05:00.000Z",
        title: "Notes",
        words: "hello screen",
      });
      expect(id).toBeGreaterThan(0);
      expect(
        sw.wordsSince("com.example.editor", "2026-12-20T08:00:00.000Z")
      ).toEqual([{ title: "Notes", words: "hello screen" }]);
    });
    // Opening screen_words on an existing screen.sqlite created a backup copy and kept events intact.
    expect(
      readdirSync(dir).some((f) => f.startsWith("screen-before-words-"))
    ).toBe(true);
    const screenDb = openScreen(dir);
    try {
      expect(
        screenDb
          .query<{ n: number }, []>("select count(*) as n from events")
          .get()?.n
      ).toBe(1);
    } finally {
      screenDb.close();
    }

    // Gmail archive: account isolation, export vs live completion, cursor upsert.
    await withGmailArchive(dir, async (g) => {
      expect(g.hasCompletedPrior("ada@example.test")).toBe(false);
      g.save({
        files: [],
        message: {
          account: "ada@example.test",
          at: "2026-12-20T07:00:00.000Z",
          bulk: 0,
          chat: "thread-1",
          chatName: "Subject",
          eventId: "export:gmsg-1",
          fromMe: 0,
          id: "101",
          recipients: "ada@example.test",
          seenAt: "2026-12-20T07:00:01.000Z",
          sender: "sam@example.test",
          senderName: "Sam",
          text: "imported mail",
        },
      });
      expect(g.has("ada@example.test", "gmsg-1")).toBe(true);
      expect(g.has("other@example.test", "gmsg-1")).toBe(false);
      // Export-only rows do NOT count as a completed live pass.
      expect(g.hasCompletedPrior("ada@example.test")).toBe(false);
      expect(g.messageIdsForEvents("ada@example.test", ["gmsg-1"])).toEqual([
        "gmail:thread-1/101",
      ]);

      g.saveCursor("ada@example.test", "page-1", 0);
      expect(g.hasCompletedPrior("ada@example.test")).toBe(true);
      g.saveCursor("ada@example.test", "page-2", 1);
      expect(g.readCursor("ada@example.test")).toEqual({
        done: 1,
        page: "page-2",
      });
      await Promise.resolve();
    });
  });
});

describe("multi-writer WAL isolation, checkpoints, and corrupted/missing media refs", () => {
  test("interleaved openArchive and read-only readers never see a missing deleted view or half-committed pass", () => {
    const dir = makeTemp("life-arch-wal-");
    // Seed initial archive.
    withBridgedArchive("line", dir, (a) => {
      a.commitPass(
        {
          chat: { details: [], reactions: [], stickers: [] },
          files: [],
          versions: [
            bridgedVersion({ eventId: "$e1", id: 1, text: "initial" }),
            bridgedVersion({
              deleted: 1,
              eventId: "$e1",
              id: 2,
              seenAt: "2026-12-20T10:02:00.000Z",
              text: "",
            }),
          ],
        },
        2
      );
    });

    // Hold an active read-only handle while a second writer re-opens (drop/create view in immediate tx) and commits.
    const reader = openArchiveReadOnly("line", dir);
    try {
      const writerDb = openBridged("line", dir);
      try {
        // Reader's `deleted` view remains valid during and after writer's transactional DDL refresh.
        expect(
          reader.query<{ text: string }, []>("select text from deleted").all()
        ).toEqual([{ text: "initial" }]);
      } finally {
        writerDb.close();
      }
      withBridgedArchive("line", dir, (a) => {
        a.commitPass(
          {
            chat: { details: [], reactions: [], stickers: [] },
            files: [],
            versions: [
              bridgedVersion({
                at: "2026-12-20T11:00:00.000Z",
                eventId: "$e2",
                id: 3,
                text: "second",
              }),
            ],
          },
          3
        );
      });
      expect(
        reader
          .query<{ stream: number }, []>(
            "select max(stream) as stream from copied"
          )
          .get()?.stream
      ).toBe(3);
    } finally {
      reader.close();
    }
  });

  test("checkpoint paths isolate distinct archive directories and backfillRangeOf terminates cleanly", () => {
    const dirA = makeTemp("life-cp-a-");
    const dirB = makeTemp("life-cp-b-");
    const pathA = archiveCheckpointPath("whatsapp", dirA);
    const pathB = archiveCheckpointPath("whatsapp", dirB);
    expect(pathA).not.toBe(pathB);

    try {
      writeCopierCheckpoint("whatsapp", dirA, { fresh: 42, stamp: "s1" });
      expect(readCopierCheckpoint("whatsapp", dirA)).toEqual({
        fresh: 42,
        stamp: "s1",
      });
      expect(readCopierCheckpoint("whatsapp", dirB)).toEqual({ fresh: 0 });
    } finally {
      rmSync(pathA, { force: true });
      rmSync(pathB, { force: true });
    }

    const backfillFile = join(dirA, "backfill.json");
    expect(backfillRangeOf(backfillFile, 0)).toBeUndefined();
    rmSync(backfillFile, { force: true });
    expect(backfillRangeOf(backfillFile, 100)).toEqual({
      after: 0,
      through: 100,
    });
    backfilledTo(backfillFile, 50, 100);
    expect(backfillRangeOf(backfillFile, 999)).toEqual({
      after: 50,
      through: 100,
    });
    backfilledTo(backfillFile, 100, 100);
    expect(backfillRangeOf(backfillFile, 999)).toBeUndefined();
  });

  test("LATEST_VERSIONS and wordsSqlOf handle missing, empty, malformed, and deleted media refs without throwing", () => {
    const dir = makeTemp("life-arch-media-");
    withBridgedArchive("line", dir, (a) => {
      a.appendVersions([
        {
          files: [
            // Valid file JSON where message text duplicates fileName -> stripped to "".
            {
              chat: "!c:example.test",
              eventId: "$e-filename-only",
              files: JSON.stringify([
                { fileName: "IMG_001.jpg", path: "media/img1.jpg" },
              ]),
            },
            // Valid file JSON with distinct caption -> caption preserved.
            {
              chat: "!c:example.test",
              eventId: "$e-caption",
              files: JSON.stringify([
                { fileName: "IMG_002.jpg", path: "media/img2.jpg" },
              ]),
            },
            // Corrupted / truncated non-JSON files ref -> never throws, text preserved.
            {
              chat: "!c:example.test",
              eventId: "$e-corrupt-media",
              files: "{corrupt-not-json",
            },
            // Media-only message (empty text) later deleted -> still surfaces in deleted view.
            {
              chat: "!c:example.test",
              eventId: "$e-deleted-media-only",
              files: JSON.stringify([
                { fileName: "voice.ogg", path: "media/missing.ogg" },
              ]),
            },
          ],
          versions: [
            bridgedVersion({
              at: "2026-12-20T10:00:00.000Z",
              chat: "!c:example.test",
              eventId: "$e-no-files",
              id: 1,
              text: "plain text",
            }),
            bridgedVersion({
              at: "2026-12-20T10:01:00.000Z",
              chat: "!c:example.test",
              eventId: "$e-filename-only",
              id: 2,
              text: "IMG_001.jpg",
            }),
            bridgedVersion({
              at: "2026-12-20T10:02:00.000Z",
              chat: "!c:example.test",
              eventId: "$e-caption",
              id: 3,
              text: "Sunset at the pier",
            }),
            bridgedVersion({
              at: "2026-12-20T10:03:00.000Z",
              chat: "!c:example.test",
              eventId: "$e-corrupt-media",
              id: 4,
              text: "text beside corrupt media ref",
            }),
            bridgedVersion({
              at: "2026-12-20T10:04:00.000Z",
              chat: "!c:example.test",
              eventId: "$e-deleted-media-only",
              id: 5,
              text: "",
            }),
            bridgedVersion({
              at: "2026-12-20T10:04:00.000Z",
              chat: "!c:example.test",
              deleted: 1,
              eventId: "$e-deleted-media-only",
              id: 6,
              seenAt: "2026-12-20T10:05:00.000Z",
              text: "",
            }),
          ],
        },
      ]);
    });

    const events = readArchived(
      "line",
      LATEST_VERSIONS,
      new Date("2026-12-20T00:00:00.000Z"),
      {
        archive: dir,
        more: () => ({ files: [] }),
        sender: (s) => s,
      }
    );
    expect(
      events.map((e) => ({
        deleted: e.deleted ?? false,
        id: e.id,
        text: e.text,
      }))
    ).toEqual([
      { deleted: false, id: "line:!c:example.test/1", text: "plain text" },
      { deleted: false, id: "line:!c:example.test/2", text: "" },
      {
        deleted: false,
        id: "line:!c:example.test/3",
        text: "Sunset at the pier",
      },
      {
        deleted: false,
        id: "line:!c:example.test/4",
        text: "text beside corrupt media ref",
      },
      { deleted: true, id: "line:!c:example.test/5", text: "" },
    ]);

    // Sanity check wordsSqlOf compiles cleanly against NULL and non-JSON literals.
    const mem = new Database(":memory:");
    try {
      expect(
        mem
          .query<{ w: string }, []>(`select ${wordsSqlOf("'hi'", "null")} as w`)
          .get()?.w
      ).toBe("hi");
    } finally {
      mem.close();
    }
  });

  test("incomingArchived, archivedTitleReader, and readArchivedMessageAt enforce arrival, hidden-id, and missing-DB boundaries", () => {
    const dir = makeTemp("life-arch-readers-");
    const missingDir = makeTemp("life-arch-missing-");

    // Missing archive DB degrades gracefully.
    const missingTitle = archivedTitleReader({
      archive: missingDir,
      source: "line",
    });
    expect(
      missingTitle(
        "!c:example.test",
        new Date("2026-12-25T00:00:00Z"),
        () => false
      )
    ).toBeUndefined();
    expect(
      readArchivedMessageAt("line", "line:!c:example.test/1", missingDir)
    ).toBeUndefined();

    withBridgedArchive("line", dir, (a) => {
      a.commitPass(
        {
          chat: {
            details: [],
            reactions: [
              {
                at: "2026-12-20T12:00:00.000Z",
                chat: "!c:example.test",
                eventId: "$rx-1",
                fromMe: 0,
                key: "❤️",
                onEventId: "$m-1",
                removed: 0,
                seenAt: "2026-12-20T12:00:01.000Z",
                sender: "@ada:example.test",
              },
            ],
            stickers: [],
          },
          files: [],
          versions: [
            // Export row: must NEVER emit as an incoming arrival.
            bridgedVersion({
              at: "2026-12-19T10:00:00.000Z",
              chat: "!c:example.test",
              chatName: "+66800000000 (WA)",
              eventId: "export:old-1",
              id: 1,
              seenAt: "2026-12-19T10:00:01.000Z",
              text: "history",
            }),
            // First live arrival.
            bridgedVersion({
              at: "2026-12-20T10:00:00.000Z",
              chat: "!c:example.test",
              chatName: "Hidden Later Title",
              eventId: "$m-1",
              id: 2,
              seenAt: "2026-12-20T10:00:01.000Z",
              text: "first",
            }),
            // Edit of $m-1: must NOT re-emit as a new arrival.
            bridgedVersion({
              at: "2026-12-20T10:05:00.000Z",
              chat: "!c:example.test",
              chatName: "Future Seen Title",
              eventId: "$m-1",
              id: 2,
              seenAt: "2026-12-22T00:00:00.000Z",
              text: "edited",
            }),
          ],
        },
        3
      );
    });

    const arrivals = incomingArchived("line", "eventId", 1, dir);
    expect(arrivals.rows.map((r) => r.id)).toEqual(["line:!c:example.test/2"]);
    expect(arrivals.end).toBe(4);

    // Title lookup before 2026-12-21 excludes row with seenAt = 2026-12-22 AND skips hidden message id 2,
    // falling back to formatted phone number stripped of "(WA)" noise.
    const readTitle = archivedTitleReader({ archive: dir, source: "line" });
    expect(
      readTitle(
        "!c:example.test",
        new Date("2026-12-21T00:00:00.000Z"),
        (id) => id === "line:!c:example.test/2"
      )
    ).toBe("+66 80 000 0000");
    expect(shownChatNameOf("Ada (123@s.whatsapp.net)")).toBe("Ada");

    // readArchivedMessageAt spans first..last edited `at` and falls back to reactions table.
    expect(
      readArchivedMessageAt("line", "line:!c:example.test/2", dir)
    ).toEqual({
      first: "2026-12-20T10:00:00.000Z",
      last: "2026-12-20T10:05:00.000Z",
    });
    expect(
      readArchivedMessageAt("line", "line:!c:example.test/$rx-1", dir)
    ).toEqual({
      first: "2026-12-20T12:00:00.000Z",
      last: "2026-12-20T12:00:00.000Z",
    });
    expect(existsSync(archiveDb("line", dir))).toBe(true);
    // Cleanly open WhatsApp too to confirm archiveDb naming stays consistent.
    const waDb = openWhatsapp(dir);
    waDb.close();
    expect(existsSync(archiveDb("whatsapp", dir))).toBe(true);
  });
});
