import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR, MIN } from "../../core/clock";
import { log, recentEvents } from "../../core/log";
import { MACHINE_DIR, WINDOWS } from "../../core/platform";
import type { CopyingStore } from "../../memory/units/sources";
import { ARCHIVED, keptStores } from "../../memory/units/sources";
import { withWhatsappArchive } from "../../sources/archive/archive-store";
import {
  ARCHIVE,
  CHATS_CHANGED,
  MESSAGES_ARRIVED,
} from "../../sources/archive/archived";
import type { Copied, Descriptor } from "../../sources/shared/contract";
import { toAppleS } from "../../sources/shared/normalize";
import {
  copyWhatsappFixture,
  whatsappFixture,
} from "../../test-data/store-fixtures";
import { buildArchiveCommand } from "../commands/archive-command";
import { runCommander } from "../commands/cli-output";
import { archiveLine } from "../night/nightly";
import { appsToOpen } from "../platform/archive-mac";
import {
  ARCHIVE_LOOKBACK,
  archiveFailing,
  copyAll,
  onCopyAsks,
  openIncidents,
  runArchiveLoop,
} from "./archive";

test("the archive opens each closed app, but not again within 10 minutes", (): void => {
  const now = Date.now();
  expect(
    appsToOpen(["Notes", "Finder"], now, new Map(), ARCHIVED)
  ).toStrictEqual([]);
  const opened = new Map([["Notes", now - MIN]]);
  expect(appsToOpen([], now, opened, ARCHIVED)).toStrictEqual([]);
  expect(appsToOpen([], now + 540_000, opened, ARCHIVED)).toStrictEqual([
    "Notes",
  ]);
});

const LINE =
  /^Archive: FAILED: line from [\d-]+ [\d:]+, still failing: no db$/u;

test("an archive incident lives in the log: open until its run.end, listed by the night and failing until then", async (): Promise<void> => {
  const step = "archive.line";
  log("run.error", { error: "no db", step });
  log("run.error", { error: "other", step: "memory.nightly" });
  await Bun.sleep(2);
  // The night after it started: still listed, as still failing.
  const since = new Date().toISOString();
  const later = Date.now() + HOUR;
  expect(await archiveLine(since)).toMatch(LINE);
  // One failed 5 s pass is no outage: failing only once the incident has been open an hour.
  expect(await archiveFailing()).toStrictEqual([]);
  expect((await archiveFailing(later)).map(([name]) => name)).toStrictEqual([
    "line",
  ]);
  log("run.end", { step });
  expect(await archiveLine(since)).toBe("Archive: no failure");
  expect(await archiveFailing(later)).toStrictEqual([]);
  const start = { at: "2026-10-18T10:00:00.000Z", kind: "run.error", step };
  expect(openIncidents([start]).get("line")).toBe(start);
});

test("a message deleted for everyone keeps its text and media in the archive", (): void => {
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

  expect(copyWhatsappFixture({ dir, now, source, wa }).messages).toBe(1);
  // Delete for everyone: WhatsApp removes the original and adds a placeholder with a new id at the same time.
  const at = new Date((date + 978_307_200) * 1000).toISOString();
  const deletion = {
    at,
    chat: "66@s.whatsapp.net",
    chatName: "Ana",
    fromMe: 0,
    id: "S2",
    media: "",
    seenAt: new Date(now + 5000).toISOString(),
    sender: "66@s.whatsapp.net",
    senderName: null,
    shared: 0,
    text: "",
    type: 14,
  };
  expect(
    withWhatsappArchive(dir, (a) => a.appendMessages([deletion], false))
  ).toBe(1);
  expect(
    withWhatsappArchive(dir, (a) =>
      a.appendMessages(
        [{ ...deletion, seenAt: new Date(now + 10_000).toISOString() }],
        false
      )
    )
  ).toBe(0);

  const deleted = new Database(join(dir, "whatsapp.sqlite"))
    .query<{ chatName: string; media: string; text: string }, []>(
      "select chatName, text, media from deleted"
    )
    .all();
  expect(deleted).toStrictEqual([
    { chatName: "Ana", media: "Media/a.jpg", text: "see you at 8" },
  ]);
  expect(readFileSync(join(dir, "media/Media/a.jpg"), "utf8")).toBe("photo");
});

test("only the stores of the sources he turned on are copied and kept open", (): void => {
  expect(keptStores(["notes", "imessage"]).map((s) => s.name)).toStrictEqual(
    WINDOWS ? [] : ["notes"]
  );
  // A Mac-only app is never opened elsewhere; the others are.
  expect(keptStores(["line", "notes"]).map((s) => s.name)).toStrictEqual(
    WINDOWS ? ["line"] : ["line", "notes"]
  );
  expect(keptStores([])).toStrictEqual([]);
  expect(keptStores(["github"])).toStrictEqual([]);
  expect(ARCHIVED.map((s) => s.name)).toContain("github");
  // A bridged network has no app to open.
  expect(appsToOpen([], 1e12, new Map(), keptStores(["line"]))).toStrictEqual(
    []
  );
});

test("WhatsApp history accepts no paths and never takes the archive lock from the worker", async () => {
  const run = (args: string[]) => runCommander(buildArchiveCommand, args);
  const { source, wa, dir } = whatsappFixture();
  try {
    expect(await run(["whatsapp-history"])).toBe(2);
    expect(await run(["whatsapp-history", source])).toBe(2);
    expect(await run(["whatsapp-history", "start", source])).toBe(2);
    expect(await run(["whatsapp-history", "status"])).toBe(0);
    expect(await run(["whatsapp-history", "start"])).toBe(0);
    expect(existsSync(join(MACHINE_DIR, "archive.lock"))).toBe(false);
    expect(existsSync(join(ARCHIVE, "whatsapp.sqlite"))).toBe(false);
  } finally {
    wa.close();
    rmSync(source, { force: true, recursive: true });
    rmSync(dir, { force: true, recursive: true });
  }
});

test("an incident opened 10 minutes before a restart is still open at startup, so its next good pass closes it", async (): Promise<void> => {
  const step = "archive.whatsapp";
  log("run.error", { error: "busy", step });
  expect([
    ...openIncidents(await recentEvents(ARCHIVE_LOOKBACK)).keys(),
  ]).toContain("whatsapp");
  expect(await archiveFailing(Date.now() + 10 * MIN)).toStrictEqual([]);
  log("run.end", { step });
});

/** A made-up kept store: `copy` is what the pass calls. */
/** What a store's copy says it wrote. */
const wrote = (messages: number, chatRows = 0): Copied => ({
  chatRows,
  messages,
});
/** A kept store whose copy runs `copy`: one that says nothing wrote nothing. */
const kept = (
  name: string,
  copy: () => Copied | Promise<Copied | undefined> | undefined,
  kind: Exclude<Descriptor["kind"], "voice"> = "chat"
): CopyingStore => ({
  kind,
  label: name,
  name,
  onMap: false,
  silentAfter: 0,
  store: {
    copies: "messages",
    copy: () => {
      const r = copy();
      return r instanceof Promise
        ? r.then((x) => x ?? wrote(0))
        : (r ?? wrote(0));
    },
  },
});

// messages-arrived-stamp (6 Dec 2026): a message archived wakes its readers (withdrawal, today's units, held polls) at
// once, instead of their 30 s and 5 min timers.
test("messages-arrived-stamp: a chat or mail copy that wrote something touches the stamp; nothing new, another kind, or a failure doesn't", async (): Promise<void> => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  mkdirSync(ARCHIVE, { recursive: true });
  rmSync(MESSAGES_ARRIVED, { force: true });
  const failing = new Set<string>();
  await copyAll(failing, [
    kept("quietchat", () => wrote(0)),
    kept("screen", () => wrote(3), "screen"),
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
  await copyAll(failing, [kept("chat", () => wrote(1))]);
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

test("chats-changed-stamp: a pass that wrote only chat rows touches CHATS_CHANGED and not MESSAGES_ARRIVED", async (): Promise<void> => {
  mkdirSync(ARCHIVE, { recursive: true });
  rmSync(MESSAGES_ARRIVED, { force: true });
  rmSync(CHATS_CHANGED, { force: true });
  await copyAll(new Set(), [kept("chat", () => wrote(0, 3))]);
  expect([
    existsSync(MESSAGES_ARRIVED),
    existsSync(CHATS_CHANGED),
  ]).toStrictEqual([false, true]);
  rmSync(CHATS_CHANGED);
  await copyAll(new Set(), [kept("chat", () => wrote(2))]);
  expect([
    existsSync(MESSAGES_ARRIVED),
    existsSync(CHATS_CHANGED),
  ]).toStrictEqual([true, false]);
});

test("copy asks: a store's stamp copies that store alone, and asks inside a second coalesce into one copy after it", async (): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), "copy-now-"));
  const copied: string[][] = [];
  let at = 10_000;
  let run!: () => unknown;
  onCopyAsks(
    (some) => {
      copied.push(some.map((s) => s.name));
      return Promise.resolve();
    },
    () => [kept("line", () => undefined), kept("whatsapp", () => undefined)],
    {
      dir,
      now: () => at,
      trigger: (t) => {
        run = () => t.run(false);
        return () => undefined;
      },
    }
  );
  let asks = 0;
  // Each ask a new size: a stamp that moved, whatever the mtime's resolution.
  const ask = (name: string) => {
    asks += 1;
    writeFileSync(join(dir, `${name}.stamp`), "x".repeat(asks));
  };
  try {
    expect(await run()).toBeUndefined();
    expect(copied).toStrictEqual([]);
    ask("line");
    expect(await run()).toBeUndefined();
    expect(copied).toStrictEqual([["line"]]);
    at += 100;
    ask("line");
    ask("line");
    ask("nosuchstore");
    expect(await run()).toStrictEqual({ againInMs: 900 });
    expect(copied).toStrictEqual([["line"]]);
    at += 900;
    expect(await run()).toBeUndefined();
    expect(await run()).toBeUndefined();
    expect(copied).toStrictEqual([["line"], ["line"]]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("copyAll: a copy that never ends holds no other store, and the next pass skips it while it runs", (): void => {
  let slow = 0;
  let fast = 0;
  const stores = [
    kept("slownet", () => {
      slow += 1;
      return new Promise<Copied | undefined>(() => {
        // Intentionally never settles.
      });
    }),
    kept("quick", () => {
      fast += 1;
      return undefined;
    }),
  ];
  const failing = new Set<string>();
  // Not awaited: the first never ends. The sync store was copied all the same.
  void copyAll(failing, stores);
  expect([slow, fast]).toStrictEqual([1, 1]);
  void copyAll(failing, stores);
  expect([slow, fast]).toStrictEqual([1, 2]);
});

test("copyAll: a rejecting async copy opens one incident, however many passes fail, and a later success closes it", async (): Promise<void> => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  let works = false as boolean;
  const net = kept("flaky", () =>
    works ? Promise.resolve(undefined) : Promise.reject(new Error("offline"))
  );
  const failing = new Set<string>();
  await copyAll(failing, [net]);
  await copyAll(failing, [net]);
  expect([...failing]).toStrictEqual(["flaky"]);
  const lines = (await recentEvents(ARCHIVE_LOOKBACK)).filter(
    (e) => e.step === "archive.flaky"
  );
  expect(lines.map((e) => e.kind)).toStrictEqual(["run.error"]);
  expect(openIncidents(lines).has("flaky")).toBe(true);
  works = true;
  await copyAll(failing, [net]);
  expect(failing.size).toBe(0);
  const after = (await recentEvents(ARCHIVE_LOOKBACK)).filter(
    (e) => e.step === "archive.flaky"
  );
  expect(after.map((e) => e.kind)).toStrictEqual(["run.error", "run.end"]);
  quiet.mockRestore();
});

test("runArchiveLoop: daemon mode polls local stores immediately while a slow remote startup copy is in flight and drains cleanly on stop", async (): Promise<void> => {
  let finishRemote!: () => void;
  const remoteDone = new Promise<undefined>((resolve) => {
    finishRemote = () => {
      resolve(undefined);
    };
  });
  const counts = { exportCalls: 0, localCalls: 0, remoteCalls: 0 };
  const stop = new AbortController();
  const stores = [
    kept("loop-remote", () => {
      counts.remoteCalls += 1;
      return remoteDone;
    }),
    kept("loop-local", () => {
      counts.localCalls += 1;
      if (counts.localCalls === 3) {
        stop.abort();
      }
      return undefined;
    }),
  ];
  let settled = false;
  const loop = runArchiveLoop({
    failing: new Set<string>(),
    keepOpen: () => Promise.resolve(),
    once: false,
    readExports: () => {
      counts.exportCalls += 1;
    },
    signal: stop.signal,
    sleep: () => Bun.sleep(1),
    stores: () => stores,
  }).then(() => {
    settled = true;
  });

  // Wait until local polling has executed multiple ticks while remote is still pending.
  for (let i = 0; i < 50 && counts.localCalls < 3; i += 1) {
    await Bun.sleep(2);
  }
  expect(counts.localCalls).toBe(3);
  expect(counts.exportCalls).toBe(3);
  expect(counts.remoteCalls).toBe(1);
  // Stop arrived while remote is still in flight: loop drains in-flight background copy before exiting.
  await Bun.sleep(5);
  expect(settled).toBe(false);
  finishRemote();
  await loop;
  expect(settled).toBe(true);
});

test("runArchiveLoop: --once awaits slow async remote copies before returning", async (): Promise<void> => {
  let finishRemote!: () => void;
  const remoteDone = new Promise<undefined>((resolve) => {
    finishRemote = () => {
      resolve(undefined);
    };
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

test("runArchiveLoop: a rejecting background remote copy records one incident cleanly with no unhandled rejection", async (): Promise<void> => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let rejectRemote!: (error: Error) => void;
    const remoteAttempt = new Promise<undefined>((_, reject) => {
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
    expect([...failing]).toStrictEqual(["bg-fail-remote"]);
  } finally {
    quiet.mockRestore();
  }
});
