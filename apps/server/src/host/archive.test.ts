import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOUR, MIN } from "../core/clock";
import { log, recentEvents } from "../core/log";
import { APP_MACHINE_DIR, MACHINE_DIR, WINDOWS } from "../core/platform";
import { ARCHIVED, keptStores } from "../memory/sources";
import {
  ARCHIVE,
  CHATS_CHANGED,
  COPY_NOW_DIR,
  MESSAGES_ARRIVED,
} from "../sources/archived";
import { insertVersions, openBridged, readBridged } from "../sources/bridged";
import { toAppleS } from "../sources/imessage";
import { NETWORKS } from "../sources/networks";
import { copyWhatsapp, readWhatsapp } from "../sources/whatsapp";
import { whatsappFixture } from "../test-data/store-fixtures";
import {
  ARCHIVE_LOOKBACK,
  appsToOpen,
  archiveCommand,
  archiveFailing,
  copyAll,
  migrateRevertFix,
  migrateRevertFixes,
  openIncidents,
  runArchiveLoop,
} from "./archive";
import { archiveLine } from "./nightly";

test("the archive opens each closed app, but not again within 10 minutes", () => {
  const now = Date.now();
  expect(appsToOpen(["Notes", "Finder"], now, new Map(), ARCHIVED)).toEqual([
    "WhatsApp",
  ]);
  const opened = new Map([["WhatsApp", now - MIN]]);
  expect(appsToOpen([], now, opened, ARCHIVED)).toEqual(["Notes"]);
  expect(appsToOpen([], now + 540_000, opened, ARCHIVED)).toEqual([
    "WhatsApp",
    "Notes",
  ]);
});

const LINE = /^Archive: FAILED: line from [\d-]+ [\d:]+, still failing: no db$/;

test("an archive incident lives in the log: open until its run.end, listed by the night and failing until then", async () => {
  const step = "archive.line";
  log("run.error", { error: "no db", step });
  log("run.error", { error: "other", step: "memory.nightly" });
  await Bun.sleep(2);
  // The night after it started: still listed, as still failing.
  const since = new Date().toISOString();
  const later = Date.now() + HOUR;
  expect(await archiveLine(since)).toMatch(LINE);
  // One failed 5 s pass is no outage: failing only once the incident has been open an hour.
  expect(await archiveFailing()).toEqual([]);
  expect((await archiveFailing(later)).map(([name]) => name)).toEqual(["line"]);
  log("run.end", { step });
  expect(await archiveLine(since)).toBe("Archive: no failure");
  expect(await archiveFailing(later)).toEqual([]);
  const start = { at: "2026-10-18T10:00:00.000Z", kind: "run.error", step };
  expect(openIncidents([start]).get("line")).toBe(start);
});

test("a message deleted for everyone keeps its text and media in the archive", () => {
  const source = mkdtempSync(join(tmpdir(), "wa-"));
  const dir = mkdtempSync(join(tmpdir(), "archive-"));
  const wa = new Database(join(source, "ChatStorage.sqlite"));
  wa.run(`create table ZWAMESSAGE (Z_PK integer, ZSTANZAID text, ZMESSAGETYPE integer, ZISFROMME integer,
    ZMESSAGEDATE real, ZTEXT text, ZMEDIAITEM integer, ZCHATSESSION integer, ZGROUPMEMBER integer,
    ZFROMJID text, ZPUSHNAME text)`);
  wa.run(
    "create table ZWACHATSESSION (Z_PK integer, ZCONTACTJID text, ZPARTNERNAME text)"
  );
  wa.run(
    "create table ZWAMEDIAITEM (Z_PK integer, ZMEDIALOCALPATH text, ZMETADATA blob, ZTITLE text, ZMEDIAURL text)"
  );
  wa.run(
    "create table ZWAGROUPMEMBER (Z_PK integer, ZMEMBERJID text, ZCONTACTNAME text)"
  );
  wa.run("insert into ZWACHATSESSION values (1, '66@s.whatsapp.net', 'Ana')");
  wa.run(
    "insert into ZWAMEDIAITEM (Z_PK, ZMEDIALOCALPATH) values (1, 'Media/a.jpg')"
  );
  const now = Date.now();
  const date = toAppleS(now) - 60;
  wa.run(
    "insert into ZWAMESSAGE values (1, 'S1', 1, 0, ?, 'see you at 8', 1, 1, null, '66@s.whatsapp.net', null)",
    [date]
  );
  mkdirSync(join(source, "Message/Media"), { recursive: true });
  writeFileSync(join(source, "Message/Media/a.jpg"), "photo");

  expect(copyWhatsapp(source, dir, now).messages).toBe(1);
  // Delete for everyone: WhatsApp removes the original and adds a placeholder with a new id at the same time.
  wa.run("delete from ZWAMESSAGE");
  wa.run("delete from ZWAMEDIAITEM");
  wa.run(
    "insert into ZWAMESSAGE values (2, 'S2', 14, 0, ?, null, null, 1, null, '66@s.whatsapp.net', null)",
    [date]
  );
  expect(copyWhatsapp(source, dir, now + 5000).messages).toBe(1);
  expect(copyWhatsapp(source, dir, now + 10_000).messages).toBe(0);

  const deleted = new Database(join(dir, "whatsapp.sqlite"))
    .query<{ chatName: string; media: string; text: string }, []>(
      "select chatName, text, media from deleted"
    )
    .all();
  expect(deleted).toEqual([
    { chatName: "Ana", media: "Media/a.jpg", text: "see you at 8" },
  ]);
  expect(readFileSync(join(dir, "media/Media/a.jpg"), "utf8")).toBe("photo");
});

test("only the stores of the sources he turned on are copied and kept open", () => {
  expect(keptStores(["notes", "imessage"]).map((s) => s.name)).toEqual(
    WINDOWS ? [] : ["notes"]
  );
  // A Mac-only app is never opened elsewhere; the others are.
  expect(keptStores(["line", "notes"]).map((s) => s.name)).toEqual(
    WINDOWS ? ["line"] : ["line", "notes"]
  );
  expect(keptStores([])).toEqual([]);
  expect(keptStores(["github"])).toEqual([]);
  expect(ARCHIVED.map((s) => s.name)).toContain("github");
  // A bridged network has no app to open.
  expect(appsToOpen([], 1e12, new Map(), keptStores(["line"]))).toEqual([]);
});

test("archive whatsapp validates its folder, holds the archive lock and copies once in full", async () => {
  expect(await archiveCommand(["whatsapp"])).toBe(2);
  const { add, now, source, wa } = whatsappFixture();
  expect(await archiveCommand(["whatsapp", source, "extra"])).toBe(2);
  expect(await archiveCommand(["whatsapp", join(source, "missing")])).toBe(2);
  expect(existsSync(join(MACHINE_DIR, "archive.lock"))).toBe(false);
  add(1, "seed", 0, "already archived");
  copyWhatsapp(source, ARCHIVE, now);
  add(2, "ancient", 0, "older history", 4000 * 86_400);
  try {
    expect(await archiveCommand(["whatsapp", source])).toBe(0);
    expect(
      readFileSync(join(MACHINE_DIR, "archive.lock"), "utf8").split("\n")[0]
    ).toBe(String(process.pid));
    const db = new Database(join(ARCHIVE, "whatsapp.sqlite"), {
      readonly: true,
    });
    try {
      expect(db.query("select id from messages order by id").all()).toEqual([
        { id: "ancient" },
        { id: "seed" },
      ]);
    } finally {
      db.close();
    }
  } finally {
    rmSync(join(MACHINE_DIR, "archive.lock"), { force: true });
    rmSync(ARCHIVE, { force: true, recursive: true });
    wa.close();
  }
});

test("an incident opened 10 minutes before a restart is still open at startup, so its next good pass closes it", async () => {
  const step = "archive.whatsapp";
  log("run.error", { error: "busy", step });
  expect([
    ...openIncidents(await recentEvents(ARCHIVE_LOOKBACK)).keys(),
  ]).toContain("whatsapp");
  expect(await archiveFailing(Date.now() + 10 * MIN)).toEqual([]);
  log("run.end", { step });
});

/** A made-up kept store: `copy` is what the pass calls. */
/** What a store's copy says it wrote. */
const wrote = (messages: number, chatRows = 0) => ({ chatRows, messages });
/** A kept store whose copy runs `copy`: one that says nothing wrote nothing. */
const kept = (name: string, copy: () => unknown, kind = "chat") =>
  ({
    kind,
    name,
    store: {
      copy: () => {
        const r = copy();
        return r instanceof Promise
          ? r.then((x) => x ?? wrote(0))
          : (r ?? wrote(0));
      },
    },
  }) as never;

// messages-arrived-stamp (6 Dec 2026): a message archived wakes its readers (withdrawal, today's units, held polls) at
// once, instead of their 30 s and 5 min timers.
test("messages-arrived-stamp: a chat or mail copy that wrote something touches the stamp; nothing new, another kind, or a failure doesn't", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  mkdirSync(ARCHIVE, { recursive: true });
  rmSync(MESSAGES_ARRIVED, { force: true });
  const failing = new Set<string>();
  await copyAll(failing, [
    kept("quietchat", () => wrote(0)),
    kept("screen", () => wrote(3), "activity"),
    kept("brokenchat", () => {
      throw new Error("no access");
    }),
    kept("slowmail", () => Promise.resolve(wrote(0)), "mail"),
  ]);
  expect(existsSync(MESSAGES_ARRIVED)).toBe(false);
  await copyAll(failing, [
    kept("netmail", () => Promise.resolve(wrote(2)), "mail"),
  ]);
  expect(existsSync(MESSAGES_ARRIVED)).toBe(true);
  rmSync(MESSAGES_ARRIVED);
  copyAll(failing, [kept("chat", () => wrote(1))]);
  expect(existsSync(MESSAGES_ARRIVED)).toBe(true);
  // A stamp that can't be written fails no copy.
  rmSync(MESSAGES_ARRIVED);
  mkdirSync(MESSAGES_ARRIVED);
  failing.clear();
  await copyAll(failing, [kept("chat", () => wrote(1))]);
  expect(failing.size).toBe(0);
  rmSync(MESSAGES_ARRIVED, { recursive: true });
  quiet.mockRestore();
});

test("chats-changed-stamp: a pass that wrote only chat rows touches CHATS_CHANGED and not MESSAGES_ARRIVED", async () => {
  mkdirSync(ARCHIVE, { recursive: true });
  rmSync(MESSAGES_ARRIVED, { force: true });
  rmSync(CHATS_CHANGED, { force: true });
  await copyAll(new Set(), [kept("chat", () => wrote(0, 3))]);
  expect([existsSync(MESSAGES_ARRIVED), existsSync(CHATS_CHANGED)]).toEqual([
    false,
    true,
  ]);
  rmSync(CHATS_CHANGED);
  await copyAll(new Set(), [kept("chat", () => wrote(2))]);
  expect([existsSync(MESSAGES_ARRIVED), existsSync(CHATS_CHANGED)]).toEqual([
    true,
    false,
  ]);
});

/** Waits until `ok`, 3 s at most. */
async function until(ok: () => boolean) {
  for (let i = 0; i < 300 && !ok(); i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: polling test condition
    await Bun.sleep(10);
  }
  return ok();
}

test("copy asks: a store's stamp copies that store alone, and asks inside a second coalesce into one copy after it", async () => {
  const copies = { line: 0, whatsapp: 0 };
  const stop = new AbortController();
  const loop = runArchiveLoop({
    failing: new Set<string>(),
    keepOpen: () => Promise.resolve(),
    signal: stop.signal,
    stores: () => [
      kept("line", () => {
        copies.line += 1;
      }),
      kept("whatsapp", () => {
        copies.whatsapp += 1;
      }),
    ],
  });
  const ask = (name: string) =>
    writeFileSync(join(COPY_NOW_DIR, `${name}.stamp`), "");
  try {
    expect(await until(() => copies.line === 1)).toBe(true);
    ask("line");
    expect(await until(() => copies.line === 2)).toBe(true);
    ask("line");
    ask("line");
    ask("nosuchstore");
    await Bun.sleep(300);
    expect(copies).toEqual({ line: 2, whatsapp: 1 });
    expect(await until(() => copies.line === 3)).toBe(true);
    await Bun.sleep(300);
    expect(copies).toEqual({ line: 3, whatsapp: 1 });
  } finally {
    stop.abort();
    await loop;
  }
});

test("copyAll: a copy that never ends holds no other store, and the next pass skips it while it runs", () => {
  let slow = 0;
  let fast = 0;
  const stores = [
    kept("slownet", () => {
      slow += 1;
      return new Promise(() => undefined);
    }),
    kept("quick", () => {
      fast += 1;
    }),
  ];
  const failing = new Set<string>();
  // Not awaited: the first never ends. The sync store was copied all the same.
  copyAll(failing, stores);
  expect([slow, fast]).toEqual([1, 1]);
  copyAll(failing, stores);
  expect([slow, fast]).toEqual([1, 2]);
});

test("copyAll: a rejecting async copy opens one incident, however many passes fail, and a later success closes it", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  let works = false as boolean;
  const net = kept("flaky", () =>
    works ? Promise.resolve() : Promise.reject(new Error("offline"))
  );
  const failing = new Set<string>();
  await copyAll(failing, [net]);
  await copyAll(failing, [net]);
  expect([...failing]).toEqual(["flaky"]);
  const lines = (await recentEvents(ARCHIVE_LOOKBACK)).filter(
    (e) => e.step === "archive.flaky"
  );
  expect(lines.map((e) => e.kind)).toEqual(["run.error"]);
  expect(openIncidents(lines).has("flaky")).toBe(true);
  works = true;
  await copyAll(failing, [net]);
  expect(failing.size).toBe(0);
  const after = (await recentEvents(ARCHIVE_LOOKBACK)).filter(
    (e) => e.step === "archive.flaky"
  );
  expect(after.map((e) => e.kind)).toEqual(["run.error", "run.end"]);
  quiet.mockRestore();
});

test("runArchiveLoop: daemon mode polls local stores immediately while a slow remote startup copy is in flight and drains cleanly on stop", async () => {
  let finishRemote!: () => void;
  const remoteDone = new Promise<void>((resolve) => {
    finishRemote = resolve;
  });
  let remoteCalls = 0;
  let localCalls = 0;
  let exportCalls = 0;
  const stop = new AbortController();
  const stores = [
    kept("loop-remote", () => {
      remoteCalls += 1;
      return remoteDone;
    }),
    kept("loop-local", () => {
      localCalls += 1;
      if (localCalls === 3) {
        stop.abort();
      }
    }),
  ];
  let settled = false;
  const loop = runArchiveLoop({
    failing: new Set<string>(),
    keepOpen: () => Promise.resolve(),
    once: false,
    readExports: () => {
      exportCalls += 1;
    },
    signal: stop.signal,
    sleep: () => Bun.sleep(1),
    stores: () => stores,
  }).then(() => {
    settled = true;
  });

  // Wait until local polling has executed multiple ticks while remote is still pending.
  for (let i = 0; i < 50 && localCalls < 3; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: polling test condition
    await Bun.sleep(2);
  }
  expect(localCalls).toBe(3);
  expect(exportCalls).toBe(3);
  expect(remoteCalls).toBe(1);
  // Stop arrived while remote is still in flight: loop drains in-flight background copy before exiting.
  await Bun.sleep(5);
  expect(settled).toBe(false);
  finishRemote();
  await loop;
  expect(settled).toBe(true);
});

test("runArchiveLoop: --once awaits slow async remote copies before returning", async () => {
  let finishRemote!: () => void;
  const remoteDone = new Promise<void>((resolve) => {
    finishRemote = resolve;
  });
  let exportsRun = 0;
  let done = false;
  const onceRun = runArchiveLoop({
    failing: new Set<string>(),
    keepOpen: () => Promise.resolve(),
    once: true,
    readExports: () => {
      exportsRun += 1;
    },
    stores: () => [kept("once-remote", () => remoteDone)],
  }).then(() => {
    done = true;
  });

  await Bun.sleep(10);
  expect(done).toBe(false);
  expect(exportsRun).toBe(0);
  finishRemote();
  await onceRun;
  expect(done).toBe(true);
  expect(exportsRun).toBe(1);
});

test("runArchiveLoop: a rejecting background remote copy records one incident cleanly with no unhandled rejection", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let rejectRemote!: (error: Error) => void;
    const remoteAttempt = new Promise<void>((_, reject) => {
      rejectRemote = reject;
    });
    const stop = new AbortController();
    const failing = new Set<string>();
    let ticks = 0;
    const loop = runArchiveLoop({
      failing,
      keepOpen: () => Promise.resolve(),
      once: false,
      signal: stop.signal,
      sleep: async () => {
        ticks += 1;
        if (ticks === 1) {
          rejectRemote(new Error("remote offline"));
          stop.abort();
        }
        await Bun.sleep(1);
      },
      stores: () => [kept("bg-fail-remote", () => remoteAttempt)],
    });
    await loop;
    expect([...failing]).toEqual(["bg-fail-remote"]);
  } finally {
    quiet.mockRestore();
  }
});

test("a WhatsApp A -> B -> A edit revert survives the migration: rows and rowids kept, the revert read back (#1928)", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  const backups = mkdtempSync(join(tmpdir(), "wa-migrations-"));
  const path = join(dir, "whatsapp.sqlite");
  const legacy = new Database(path);
  legacy.run(`create table messages (
    id text not null, chat text, chatName text, sender text, senderName text, fromMe integer,
    at text not null, type integer not null, text text not null, media text not null, seenAt text not null,
    unique (chat, id, type, text, media))`);
  legacy.close();
  add(1, "S1", 0, "OK");
  copyWhatsapp(source, dir, now);
  wa.run("update ZWAMESSAGE set ZTEXT = 'No' where ZSTANZAID = 'S1'");
  copyWhatsapp(source, dir, now + 5000);
  wa.run("update ZWAMESSAGE set ZTEXT = 'OK' where ZSTANZAID = 'S1'");
  // Before: the unique key drops the revert.
  expect(copyWhatsapp(source, dir, now + 10_000).messages).toBe(0);
  const rows = () => {
    const db = new Database(path, { readonly: true });
    try {
      return db
        .query<{ rowid: number; text: string }, []>(
          "select rowid, text from messages order by rowid"
        )
        .all();
    } finally {
      db.close();
    }
  };
  const before = rows();

  expect(migrateRevertFixes(dir, backups)).toEqual(["whatsapp"]);
  expect(rows()).toEqual(before);
  expect(migrateRevertFix("whatsapp", dir, backups)).toBe("in shape");
  expect(
    readdirSync(backups).filter((f) =>
      f.startsWith("whatsapp-before-revert-fix-")
    )
  ).toHaveLength(1);
  expect(copyWhatsapp(source, dir, now + 15_000).messages).toBe(1);
  expect(copyWhatsapp(source, dir, now + 20_000).messages).toBe(0);
  expect(
    readWhatsapp(new Date(now - HOUR), undefined, {
      archive: dir,
      whatsapp: source,
    }).map((e) => e.text)
  ).toEqual(["OK"]);
});

test("migrateRevertFix drops legacy unique constraint, preserves rowids and deleted view, backs up outside archive, and enables A -> B -> A reverts", () => {
  const root = mkdtempSync(join(tmpdir(), "archive-mig-"));
  const dir = join(root, "archive");
  const backups = join(root, "archive-migrations");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "line.sqlite");
  const legacy = new Database(path);
  legacy.run(`create table messages (
    id integer not null, eventId text not null, chat text not null, chatName text,
    sender text, senderName text, fromMe integer not null, at text not null, type text not null,
    text text not null, deleted integer not null, seenAt text not null,
    unique (chat, eventId, text, deleted));
    create table files (chat text not null, eventId text not null, files text not null, unique (chat, eventId, files));
    create table copied (stream integer not null);
    create table cutover (at text not null);
    create view deleted as
      select m.*, d.seenAt as deletedSeenAt from messages m
        join messages d on d.chat = m.chat and d.eventId = m.eventId and d.deleted = 1
       where m.deleted = 0
         and (m.text <> '' or exists (select 1 from files f where f.chat = m.chat and f.eventId = m.eventId))`);
  // Insert with a deliberate rowid gap (1 and 5) to verify exact rowid preservation for incoming cursors.
  legacy.run(
    `insert into messages (rowid, id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values
       (1, 10, '$e1', '!r', 'Ana', 'u1', 'Ana', 0, '2026-11-01T00:00:00.000Z', 'm.text', 'A', 0, '2026-11-01T00:00:01.000Z'),
       (5, 10, '$e1', '!r', 'Ana', 'u1', 'Ana', 0, '2026-11-01T00:00:00.000Z', 'm.text', 'B', 0, '2026-11-01T00:00:02.000Z'),
       (9, 11, '$e2', '!r', 'Ana', 'u1', 'Ana', 0, '2026-11-01T00:01:00.000Z', 'm.text', 'gone', 0, '2026-11-01T00:01:01.000Z'),
       (10, 11, '$e2', '!r', 'Ana', 'u1', 'Ana', 0, '2026-11-01T00:01:00.000Z', 'm.text', '', 1, '2026-11-01T00:01:02.000Z')`
  );
  legacy.close();

  // Simulate `openBridged` creating `messages_by_event` on the legacy table before migration runs.
  openBridged("line", dir).close();

  // First run migrates and writes one backup copy outside archive/.
  expect(migrateRevertFixes(dir, backups)).toEqual(["line"]);
  const backupFiles = readdirSync(backups).filter((f) =>
    f.startsWith("line-before-revert-fix-")
  );
  expect(backupFiles).toHaveLength(1);
  // Second run is a no-op and writes no second backup.
  expect(migrateRevertFix("line", dir, backups)).toBe("in shape");
  expect(readdirSync(backups)).toEqual(backupFiles);
  // Checkout guard skips live app archive.
  expect(
    migrateRevertFix("line", join(APP_MACHINE_DIR, "archive"), backups)
  ).toBe("skipped");

  // Verify the migrated DB itself has its indexes and no legacy unique autoindex before `openBridged` runs.
  const checkIdx = new Database(path, { readonly: true });
  try {
    expect(
      checkIdx
        .query<{ name: string; origin: string }, []>(
          "pragma index_list('messages')"
        )
        .all()
        .map(({ name, origin }) => ({ name, origin }))
    ).toEqual([
      { name: "messages_by_chat_at", origin: "c" },
      { name: "messages_by_event", origin: "c" },
    ]);
  } finally {
    checkIdx.close();
  }

  const migrated = openBridged("line", dir);
  try {
    expect(
      migrated
        .query<{ rowid: number; text: string }, []>(
          "select rowid, text from messages order by rowid"
        )
        .all()
    ).toEqual([
      { rowid: 1, text: "A" },
      { rowid: 5, text: "B" },
      { rowid: 9, text: "gone" },
      { rowid: 10, text: "" },
    ]);
    expect(
      migrated.query<{ text: string }, []>("select text from deleted").all()
    ).toEqual([{ text: "gone" }]);
    // Now A -> B -> A revert appends cleanly and reads back A.
    expect(
      insertVersions(
        migrated,
        [],
        [
          [
            10,
            "$e1",
            "!r",
            "Ana",
            "u1",
            "Ana",
            0,
            "2026-11-01T00:00:00.000Z",
            "m.text",
            "A",
            0,
            "2026-11-01T00:02:00.000Z",
          ],
        ]
      )
    ).toBe(1);
  } finally {
    migrated.close();
  }
  expect(
    readBridged(NETWORKS[0], new Date(0), undefined, {
      archive: dir,
      synapse: join(root, "no.db"),
    }).map((e) => [e.text, e.deleted ?? false])
  ).toEqual([
    ["A", false],
    ["gone", true],
  ]);

  // Unexpected schema refuses without modifying the DB.
  const weird = new Database(join(dir, "instagram.sqlite"));
  weird.run(
    "create table messages (id integer, extra text, unique (id, extra))"
  );
  weird.close();
  expect(() => migrateRevertFix("instagram", dir, backups)).toThrow(
    "unexpected messages columns"
  );
  rmSync(root, { force: true, recursive: true });
});
