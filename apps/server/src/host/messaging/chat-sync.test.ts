import { Database } from "bun:sqlite";
import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { chatRefOf } from "../../memory/refs/refs";
import type { IndexedSource } from "../../memory/search/chat-search-index";
import { SOURCES } from "../../memory/units/sources";
import type { MatrixSyncAnswer as SyncAnswer } from "../../sources/matrix/matrix-service";
import { fakeMessaging } from "../../test-data/messaging-fake";
import * as bridges from "../bridges/bridges";
import {
  PORTAL_JOINS,
  portalJoinsAfter,
  readPortalJoins,
  recordPortalJoinProof,
} from "../bridges/portal-joins";
import { buildChatSyncCommand } from "../commands/chat-sync-command";
import { runCommander } from "../commands/cli-output";
import { hostPlatform } from "../platform/host-platform";
import type { ChatSyncDeps } from "./chat-sync";
import * as chatSync from "./chat-sync";
import {
  applySyncAnswer,
  changedPass,
  chatsOfFilesIn,
  expireTyping,
  filesPass,
  freshenChannel,
  IMESSAGE_TYPING_EVERY_MS,
  imessageTypingPass,
  inPlacePass,
  joinInvitedPortals,
  openChatChanges,
  recordChatChanges,
  startChatSync,
  TYPING_MS,
  translationsPass,
} from "./chat-sync";

const dirs: string[] = [];

const stops: (() => void)[] = [];

afterEach(() => {
  for (const s of stops.splice(0)) {
    s();
  }
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const OWNER = "@owner:life.local";

const MAI = "@line_mai:life.local";

function made(more: Partial<ChatSyncDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "chat-sync-"));
  dirs.push(dir);
  const asked: string[] = [];
  const line = fakeMessaging([{ chat: "!line-room", members: [MAI] }]);
  const wa = fakeMessaging([
    { chat: "66800000001@s.whatsapp.net", members: ["66800000001"] },
  ]);
  const claiming = (
    f: ReturnType<typeof fakeMessaging>,
    room: string,
    chat: string
  ) => ({
    ...f.reads,
    chatOfRoom: (r: string) => {
      asked.push(r);
      return r === room ? chat : undefined;
    },
  });
  const sources: ReturnType<ChatSyncDeps["sources"]> = [
    { messaging: claiming(line, "!line-room", "!line-room"), name: "line" },
    {
      messaging: claiming(wa, "!wa-room", "66800000001@s.whatsapp.net"),
      name: "whatsapp",
    },
  ];
  let now = Date.parse("2026-12-09T10:00:00.000Z");
  const joins: string[] = [];
  const deps: ChatSyncDeps = {
    chatsOfFiles: () => [],
    copyNowDir: join(dir, "copy-now"),
    elapsed: () => 0,
    files: () => new Map(),
    imessageTyping: () => Promise.resolve(undefined),
    index: () => ({ isDone: true }),
    invited: () => ["!line-room", "!bot-dm", "!wa-room"],
    join: (room) => {
      joins.push(room);
      return Promise.resolve();
    },
    leases: () => ({}),
    namesOf: (_room, users) => users.map((u) => (u === MAI ? "Mai" : u)),
    now: () => now,
    owner: OWNER,
    path: join(dir, "chat-changes.sqlite"),
    portalJoins: join(dir, "portal-joins.json"),
    reaches: () => Promise.resolve(new Map()),
    sources: () => sources,
    stamp: join(dir, "chat-changes.stamp"),
    sync: () =>
      new Promise(() => {
        // Stays pending until stopped.
      }),
    translations: () => ({ chats: [], to: 0 }),
    ...more,
  };
  return {
    asked,
    deps,
    dir,
    joins,
    later: (ms: number) => {
      now += ms;
    },
    line,
    wa,
  };
}

const rowsOf = (path: string) => {
  const db = new Database(path, { readonly: true });
  try {
    return db
      .query<
        {
          changes: string;
          chat: string | null;
          readThrough: string | null;
          typing: string | null;
        },
        []
      >("select chat, changes, typing, readThrough from changes order by seq")
      .all()
      .map((r) => ({
        changes: z.array(z.string()).parse(JSON.parse(r.changes)),
        chat: r.chat,
        ...(r.typing !== null && r.typing !== ""
          ? { typing: z.array(z.string()).parse(JSON.parse(r.typing)) }
          : {}),
        ...(r.readThrough !== null && r.readThrough !== ""
          ? {
              readThrough: z
                .object({
                  delivered: z.string().nullable(),
                  theirs: z.string().nullable(),
                })
                .parse(JSON.parse(r.readThrough)),
            }
          : {}),
      }));
  } finally {
    db.close();
  }
};

const typingIn = (room: string, users: string[]): SyncAnswer["rooms"] => ({
  join: {
    [room]: {
      ephemeral: {
        events: [{ content: { user_ids: users }, type: "m.typing" }],
      },
    },
  },
});

describe("chat sync 1", (): void => {
  test("chat-sync-never-copies: a /sync timeline event in a LINE portal asks LINE's copy alone, by its stamp", (): void => {
    const m = made();
    const db = openChatChanges(m.deps.path);
    applySyncAnswer(db, m.deps, {
      next_batch: "b1",
      rooms: {
        join: { "!line-room": { timeline: { events: [{ event_id: "$1" }] } } },
      },
    });
    db.close();
    expect(readdirSync(m.deps.copyNowDir)).toStrictEqual(["line.stamp"]);
  });

  test("rooms to chats: every source's chatOfRoom is asked; LINE's room gives its chat ref, WhatsApp's its JID ref, an unknown room nothing", (): void => {
    const m = made();
    const db = openChatChanges(m.deps.path);
    applySyncAnswer(db, m.deps, {
      next_batch: "b1",
      rooms: {
        join: {
          ...typingIn("!line-room", [MAI])?.join,
          ...typingIn("!wa-room", ["@whatsapp_66800000001:life.local"])?.join,
          ...typingIn("!unknown", [MAI])?.join,
        },
      },
    });
    db.close();
    expect(m.asked).toContain("!unknown");
    expect(rowsOf(m.deps.path).map((r) => r.chat)).toStrictEqual([
      "chat:line|!line-room",
      "chat:whatsapp|66800000001@s.whatsapp.net",
    ]);
    expect(existsSync(m.deps.stamp)).toBe(true);
  });
});

describe("chat sync 2", (): void => {
  test("typing: a ghost typing is one typing row and one fact naming them, never him; an empty list clears it; 15 s unrenewed it lapses by itself", (): void => {
    const m = made();
    const db = openChatChanges(m.deps.path);
    applySyncAnswer(db, m.deps, {
      next_batch: "b1",
      rooms: typingIn("!line-room", [MAI, OWNER]),
    });
    expect(db.query("select chat, names from typing").all()).toStrictEqual([
      { chat: "chat:line|!line-room", names: '["Mai"]' },
    ]);
    applySyncAnswer(db, m.deps, {
      next_batch: "b2",
      rooms: typingIn("!line-room", []),
    });
    expect(db.query("select * from typing").all()).toStrictEqual([]);
    applySyncAnswer(db, m.deps, {
      next_batch: "b3",
      rooms: typingIn("!line-room", [MAI]),
    });
    m.later(TYPING_MS - 1);
    expireTyping(db, m.deps);
    m.later(1);
    expireTyping(db, m.deps);
    db.close();
    expect(rowsOf(m.deps.path).map((r) => r.typing)).toStrictEqual([
      ["Mai"],
      [],
      ["Mai"],
      [],
    ]);
  });
});

describe("chat sync 3", (): void => {
  test("a receipt in a joined room is one receipt fact with its read points as message refs", (): void => {
    const m = made();
    m.line.through("!line-room", {
      delivered: "!line-room/7",
      theirs: "!line-room/6",
    });
    const db = openChatChanges(m.deps.path);
    applySyncAnswer(db, m.deps, {
      next_batch: "b1",
      rooms: {
        join: {
          "!line-room": {
            ephemeral: { events: [{ content: {}, type: "m.receipt" }] },
          },
        },
      },
    });
    db.close();
    expect(rowsOf(m.deps.path)).toStrictEqual([
      {
        changes: ["receipt"],
        chat: "chat:line|!line-room",
        readThrough: {
          delivered: "msg:line|!line-room/7",
          theirs: "msg:line|!line-room/6",
        },
      },
    ]);
  });

  test("whatsapp-delivered-tick: a send status in a claimed room gives its read points, as a receipt does", (): void => {
    const m = made();
    const chat = "66800000001@s.whatsapp.net";
    m.wa.through(chat, { delivered: `whatsapp:${chat}/A1` });
    const db = openChatChanges(m.deps.path);
    applySyncAnswer(db, m.deps, {
      next_batch: "b1",
      rooms: {
        join: {
          "!wa-room": {
            timeline: { events: [{ type: "com.beeper.message_send_status" }] },
          },
        },
      },
    });
    db.close();
    expect(rowsOf(m.deps.path)).toStrictEqual([
      {
        changes: ["receipt"],
        chat: `chat:whatsapp|${chat}`,
        readThrough: {
          delivered: `msg:whatsapp|whatsapp:${chat}/A1`,
          theirs: null,
        },
      },
    ]);
  });

  test("restart: next_batch is stored after each answer, and the next start's first /sync passes it", async (): Promise<void> => {
    const sinces: (string | undefined)[] = [];
    const secondSync = Promise.withResolvers<void>();
    const thirdSync = Promise.withResolvers<void>();
    let answered = false;
    const sync = (since: string | undefined) => {
      sinces.push(since);
      if (sinces.length === 2) secondSync.resolve();
      if (sinces.length === 3) thirdSync.resolve();
      if (answered) {
        return new Promise<undefined>(() => {
          // Stays pending until stopped.
        });
      }
      answered = true;
      return Promise.resolve({ next_batch: "batch-7" });
    };
    const m = made({ sync });
    stops.push(startChatSync(m.deps));
    await secondSync.promise;
    stops.pop()?.();
    stops.push(startChatSync(m.deps));
    await thirdSync.promise;
    expect(sinces).toStrictEqual([undefined, "batch-7", "batch-7"]);
  });
});

describe("chat sync 4", (): void => {
  test("timers: a network reach read that never ends and a long index build don't delay typing from a /sync answer", async (): Promise<void> => {
    let slices = 0;
    let answer: (a: SyncAnswer) => void = (): undefined => undefined;
    const first = new Promise<SyncAnswer>((resolve) => {
      answer = resolve;
    });
    let calls = 0;
    const m = made({
      index: () => {
        slices += 1;
        // 20,000 rows, 500 a slice.
        return { isDone: slices >= 40 };
      },
      reaches: () =>
        new Promise(() => {
          // Stays pending to verify non-blocking sync.
        }),
      sync: () => {
        calls += 1;
        return calls === 1
          ? first
          : new Promise(() => {
              // Stays pending after first answer.
            });
      },
    });
    stops.push(startChatSync(m.deps));
    const sent = performance.now();
    answer({ next_batch: "b1", rooms: typingIn("!line-room", [MAI]) });
    while (
      rowsOf(m.deps.path).length === 0 &&
      performance.now() - sent < 1000
    ) {
      await Bun.sleep(10);
    }
    expect(rowsOf(m.deps.path).map((r) => r.typing)).toStrictEqual([["Mai"]]);
    expect(performance.now() - sent).toBeLessThan(1000);
  });
});

describe("chat sync 5", (): void => {
  test("changed: a source's first pass only records where it ends; a message after it is one message fact with its newest", (): void => {
    const m = made();
    m.line.add("!line-room", {
      at: "2026-12-09T09:00:00.000Z",
      id: "!line-room/1",
    });
    const db = openChatChanges(m.deps.path);
    const [line] = m.deps.sources();
    if (!line) {
      throw new Error("missing line source");
    }
    // A cold pass reads where the source ends, never its rows (#2676).
    const changed = spyOn(line.messaging, "changed");
    expect(changedPass(db, m.deps, [line])).toStrictEqual([]);
    expect(changed).not.toHaveBeenCalled();
    changed.mockRestore();
    expect(rowsOf(m.deps.path)).toStrictEqual([]);
    m.line.add("!line-room", {
      at: "2026-12-09T10:00:00.000Z",
      id: "!line-room/2",
    });
    // Returns the chats that got messages.
    expect(changedPass(db, m.deps, [line])).toStrictEqual([
      "chat:line|!line-room",
    ]);
    expect(db.query("select newest from changes").all()).toStrictEqual([
      {
        newest: JSON.stringify({
          at: "2026-12-09T10:00:00.000Z",
          id: "msg:line|!line-room/2",
        }),
      },
    ]);
    db.close();
  });
});

describe("chat sync 6", (): void => {
  test("in place: a chat with no stored fingerprint only records; moved read points are a receipt with them; moved text alone an edit; nothing moved, nothing", (): void => {
    const m = made();
    const prints = new Map([["chat-a", "p1"]]);
    const f = fakeMessaging([{ chat: "chat-a", members: ["a"] }]);
    const s: IndexedSource = {
      messaging: { ...f.reads, inPlace: () => new Map(prints) },
      name: "imessage",
    };
    const db = openChatChanges(m.deps.path);
    inPlacePass(db, m.deps, s);
    expect(rowsOf(m.deps.path)).toStrictEqual([]);
    prints.set("chat-a", "p2");
    f.through("chat-a", { theirs: "g-5" });
    inPlacePass(db, m.deps, s);
    prints.set("chat-a", "p3");
    inPlacePass(db, m.deps, s);
    inPlacePass(db, m.deps, s);
    db.close();
    expect(rowsOf(m.deps.path)).toStrictEqual([
      {
        changes: ["receipt"],
        chat: "chat:imessage|chat-a",
        readThrough: { delivered: null, theirs: "msg:imessage|g-5" },
      },
      { changes: ["edit"], chat: "chat:imessage|chat-a" },
    ]);
  });
});

describe("chat sync 7", (): void => {
  test("imessage-stat-trigger: a row committed through a writer that holds its WAL open runs changed within the stat interval", async (): Promise<void> => {
    const m = made();
    const store = join(m.dir, "store", "chat.db");
    mkdirSync(join(m.dir, "store"));
    const writer = new Database(store);
    writer.run("pragma journal_mode = wal");
    writer.run("create table message (id integer primary key)");
    const f = fakeMessaging([{ chat: "chat-a", members: ["a"] }]);
    const s: ReturnType<ChatSyncDeps["sources"]>[number] = {
      messaging: {
        ...f.reads,
        inPlace: () => new Map(),
        inPlaceFiles: [store, `${store}-wal`],
      },
      name: "imessage",
    };
    stops.push(startChatSync({ ...m.deps, sources: () => [s] }));
    await Bun.sleep(100);
    f.add("chat-a", { at: "2026-12-09T10:00:00.000Z", id: "g-1" });
    writer.run("insert into message default values");
    const wrote = performance.now();
    while (
      rowsOf(m.deps.path).length === 0 &&
      performance.now() - wrote < 1500
    ) {
      await Bun.sleep(20);
    }
    writer.close();
    expect(rowsOf(m.deps.path)).toStrictEqual([
      { changes: ["message"], chat: "chat:imessage|chat-a" },
    ]);
  });
});

describe("chat sync 8", (): void => {
  test("portal-joins-auto-proof: fresh install runs one-room join proof automatically, opens gate on pass, joins remaining claimed portals and never unclaimed invites", async (): Promise<void> => {
    let heals = 0;
    const m = made({
      onProofChanged: () => {
        heals += 1;
      },
    });
    const joined = new Set<string>();
    // First call on fresh install: joins ONLY the first claimed portal (!line-room), never bot/unclaimed invites.
    joinInvitedPortals(m.deps, joined);
    // Concurrent call while proof is in flight does not start a second proof or join other rooms.
    joinInvitedPortals(m.deps, joined);
    await Bun.sleep(10);
    expect(m.joins).toStrictEqual(["!line-room"]);
    expect(heals).toBe(1);
    const gate = readPortalJoins(m.deps.portalJoins);
    expect(gate.proofRooms).toStrictEqual(["!line-room"]);
    expect(gate.passedAt).not.toBeNull();
    expect(gate.failedWhy).toBeNull();
    expect(gate.doublePuppet).toStrictEqual(["linkedin"]);
    // Next pass sees the open gate and joins the remaining claimed portal once.
    joinInvitedPortals(m.deps, joined);
    joinInvitedPortals(m.deps, joined);
    await Bun.sleep(10);
    expect(m.joins).toStrictEqual(["!line-room", "!wa-room"]);
  });

  test("portal-joins-auto-proof-fail: failed one-room proof switches gate off automatically and subsequent passes join nothing", async (): Promise<void> => {
    let heals = 0;
    const joins: string[] = [];
    const m = made({
      join: (room) => {
        joins.push(room);
        return Promise.reject(new Error("made-up bridge rejected join"));
      },
      onProofChanged: () => {
        heals += 1;
      },
    });
    const joined = new Set<string>();
    joinInvitedPortals(m.deps, joined);
    await Bun.sleep(10);
    expect(joins).toStrictEqual(["!line-room"]);
    expect(heals).toBe(1);
    const gate = readPortalJoins(m.deps.portalJoins);
    expect(gate.passedAt).toBeNull();
    expect(gate.failedWhy).toBe("made-up bridge rejected join");
    expect(gate.doublePuppet).toStrictEqual([]);
    // Subsequent passes stay closed and never retry the proof or join other rooms.
    joinInvitedPortals(m.deps, joined);
    await Bun.sleep(10);
    expect(joins).toStrictEqual(["!line-room"]);
  });

  test("portal-joins-manual-fail-wins-race-and-heal-error-isolated: concurrent manual --fail is never overwritten by in-flight proof; heal error does not corrupt passed proof", async (): Promise<void> => {
    let resolveJoin!: () => void;
    const m = made({
      join: () =>
        new Promise<void>((resolve) => {
          resolveJoin = resolve;
        }),
    });
    const joined = new Set<string>();
    joinInvitedPortals(m.deps, joined);
    // Manual --fail lands while join is in flight.
    recordPortalJoinProof(
      { kind: "fail", why: "owner stopped joins" },
      m.deps.portalJoins
    );
    resolveJoin();
    await Bun.sleep(10);
    const gate = readPortalJoins(m.deps.portalJoins);
    expect(gate.failedWhy).toBe("owner stopped joins");
    expect(gate.passedAt).toBeNull();

    // Isolated heal error: proof still records pass and clears proofInFlight.
    const m2 = made({
      onProofChanged: () => Promise.reject(new Error("heal failed")),
    });
    const joined2 = new Set<string>();
    joinInvitedPortals(m2.deps, joined2);
    await Bun.sleep(10);
    const gate2 = readPortalJoins(m2.deps.portalJoins);
    expect(gate2.passedAt).not.toBeNull();
    expect(gate2.failedWhy).toBeNull();
  });
});

describe("chat sync 9", (): void => {
  // A failed join was first tried again on every /sync answer, forever; then (#3603) it closed the whole gate, so one
  // stale invite stopped joins on every network and the next heal turned double puppeting off. Now only that room is skipped.
  test("portal-joins-skip-failed-room: an invite older than the stored next_batch is joined once the gate opens; a failed room is not retried while invited, other invites still join, and the heal keeps double puppeting on", async (): Promise<void> => {
    const answers: ((a: SyncAnswer) => void)[] = [];
    const invited = ["!line-room"];
    const joins: string[] = [];
    let at = 0;
    const m = made({
      elapsed: () => (at += 60_000),
      invited: () => invited,
      join: (room) => {
        joins.push(room);
        return room === "!line-room"
          ? Promise.reject(new Error("made-up refusal"))
          : Promise.resolve();
      },
      sync: () =>
        new Promise<SyncAnswer>((resolve) => {
          answers.push(resolve);
        }),
    });
    stops.push(startChatSync(m.deps));
    const answer = async (nextBatch: string): Promise<void> => {
      while (answers.length === 0) {
        await Bun.sleep(5);
      }
      answers.shift()?.({ next_batch: nextBatch });
      await Bun.sleep(10);
    };
    // Gate closed by prior failure: invite before b1 is not joined until pass opens the gate.
    recordPortalJoinProof(
      { kind: "fail", why: "closed for skip-failed-room setup" },
      m.deps.portalJoins
    );
    await answer("b1");
    expect(joins).toStrictEqual([]);
    const passed = recordPortalJoinProof(
      { at: "2026-12-09T10:00:00.000Z", kind: "pass" },
      m.deps.portalJoins
    );
    await answer("b2");
    await answer("b3");
    expect(joins).toStrictEqual(["!line-room"]);
    invited.push("!wa-room");
    await answer("b4");
    await answer("b5");
    expect(joins).toStrictEqual(["!line-room", "!wa-room"]);
    const gate = readPortalJoins(m.deps.portalJoins);
    expect(gate).toStrictEqual(passed);
    // The daily heal rebuilds each bridge's config from this gate: double puppeting stays on.
    const cfg = bridges.bridgeConfigOf(
      {},
      { asToken: "made-up", gate, network: "linkedin" }
    );
    expect(cfg).toMatchObject({
      bridge: { mute_only_on_create: false, tag_only_on_create: false },
    });
    expect(
      typeof (cfg as { double_puppet?: { secrets?: unknown } }).double_puppet
        ?.secrets
    ).toBe("object");
  });
});

describe("chat sync 10", (): void => {
  test("host-portal-join-state-bounded: only current invites stay remembered and a persistent invite never joins twice", (): void => {
    const invited = ["!first"];
    const m = made({ invited: () => invited });
    const deps = {
      ...m.deps,
      sources: () =>
        m.deps.sources().map((source) => ({
          ...source,
          messaging: {
            ...source.messaging,
            chatOfRoom: (room: string) => room,
          },
        })),
    };
    recordPortalJoinProof(
      { at: "2026-12-09T10:00:00.000Z", kind: "pass" },
      deps.portalJoins
    );
    const joined = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      invited[0] = `!portal-${i}`;
      joinInvitedPortals(deps, joined);
      joinInvitedPortals(deps, joined);
      expect([...joined]).toStrictEqual(invited);
    }
    expect(m.joins).toHaveLength(1000);
    invited.length = 0;
    joinInvitedPortals(deps, joined);
    expect(joined.size).toBe(0);
    recordPortalJoinProof(
      { kind: "fail", why: "proof closed" },
      deps.portalJoins
    );
    invited.push("!not-allowed");
    joinInvitedPortals(deps, joined);
    expect(m.joins).toHaveLength(1000);
  });
});

describe("chat sync joins, paced", (): void => {
  // 1.7.0's first start sent 174 joins at once into a restarting homeserver: all were refused, and none tried again.
  test("portal-joins-one-at-a-time: rooms waiting for the gate join one by one, never faster than the homeserver takes them", async (): Promise<void> => {
    const answers: ((a: SyncAnswer) => void)[] = [];
    const invited = Array.from({ length: 20 }, (_, i) => `!portal-${i}`);
    let at = 0;
    const joinedAt: number[] = [];
    const joins: string[] = [];
    const m = made({
      elapsed: () => at,
      invited: () => invited,
      join: (room) => {
        joins.push(room);
        joinedAt.push(at);
        return Promise.resolve();
      },
      sync: () =>
        new Promise<SyncAnswer>((resolve) => {
          answers.push(resolve);
        }),
    });
    const deps = {
      ...m.deps,
      sources: () =>
        m.deps.sources().map((source) => ({
          ...source,
          messaging: {
            ...source.messaging,
            chatOfRoom: (room: string) => room,
          },
        })),
    };
    recordPortalJoinProof(
      { at: "2026-12-09T10:00:00.000Z", kind: "pass" },
      deps.portalJoins
    );
    stops.push(startChatSync(deps));
    const answer = async (): Promise<void> => {
      while (answers.length === 0) {
        await Bun.sleep(1);
      }
      answers.shift()?.({ next_batch: "made-up" });
      await Bun.sleep(1);
    };
    // Every second an answer, as in a busy minute.
    for (let second = 0; second < 60; second += 1) {
      await answer();
      at += 1000;
    }
    expect(joinedAt).toStrictEqual([0, 12_000, 24_000, 36_000, 48_000]);
    for (let i = 0; i < 20; i += 1) {
      at += 30_000;
      await answer();
    }
    expect(joins).toStrictEqual(invited);
    for (const [i, joined] of joinedAt.entries()) {
      expect(joined - (joinedAt[i - 1] ?? -12_000)).toBeGreaterThanOrEqual(
        12_000
      );
    }
  });
});

describe("chat sync 11", (): void => {
  test("the gate's one writer: a first pass turns double puppeting on LinkedIn alone, a pass again keeps the networks listed, a network is widened or narrowed one at a time, a failure turns it all off", (): void => {
    const m = made();
    expect(readPortalJoins(m.deps.portalJoins)).toStrictEqual({
      doublePuppet: [],
      failedWhy: null,
      passedAt: null,
      proofRooms: [],
    });
    const passed = recordPortalJoinProof(
      { at: "2026-12-09T10:00:00.000Z", kind: "pass" },
      m.deps.portalJoins
    );
    expect(passed.doublePuppet).toStrictEqual(["linkedin"]);
    const wider = portalJoinsAfter(passed, {
      kind: "double-puppet",
      network: "messenger",
      on: true,
    });
    expect(wider.doublePuppet).toStrictEqual(["linkedin", "messenger"]);
    expect(
      portalJoinsAfter(wider, {
        kind: "double-puppet",
        network: "messenger",
        on: false,
      }).doublePuppet
    ).toStrictEqual(["linkedin"]);
    // Audit 07 #8: passing again keeps the networks he widened by hand.
    expect(
      portalJoinsAfter(wider, { at: "2026-12-10T10:00:00.000Z", kind: "pass" })
        .doublePuppet
    ).toStrictEqual(["linkedin", "messenger"]);
    expect(portalJoinsAfter(wider, { kind: "fail", why: "x" })).toMatchObject({
      doublePuppet: [],
      failedWhy: "x",
      passedAt: null,
    });
  });
});

describe("chat sync 12", (): void => {
  test("join-proof's arguments: the room first or after --pass, --fail's why never taken for the room", async (): Promise<void> => {
    const joined: string[] = [];
    let healed = 0;
    const run = (args: string[]): Promise<number> =>
      runCommander(buildChatSyncCommand, args);
    const logSpy = spyOn(console, "log").mockImplementation(() => undefined);
    const errSpy = spyOn(console, "error").mockImplementation(() => undefined);
    const outSpy = spyOn(process.stdout, "write").mockReturnValue(true);
    const writeSpy = spyOn(process.stderr, "write").mockImplementation(
      () => true
    );
    const accSpy = spyOn(chatSync, "account").mockReturnValue({
      homeserver: "http://127.0.0.1:8008",
      token: "tok",
    });
    const depsSpy = spyOn(chatSync, "chatSyncDepsNow").mockReturnValue({
      ...made().deps,
      join: (room: string) => {
        joined.push(room);
        return Promise.resolve();
      },
    });
    const healSpy = spyOn(bridges, "healBridges").mockImplementation(() => {
      healed += 1;
      return Promise.resolve();
    });
    const wasKeepsVoice = hostPlatform.keepsVoice;
    // The Mac/launchd path refuses non-app state and defers healing to Life.app (covered by chat-sync-command.test.ts).
    hostPlatform.keepsVoice = "supervisor";
    rmSync(PORTAL_JOINS, { force: true });
    try {
      expect(await run(["join-proof"])).toBe(2);
      expect(await run(["join-proof", "--fail"])).toBe(2);
      expect(await run(["join-proof", "!proof:life.local"])).toBe(0);
      expect(joined).toStrictEqual(["!proof:life.local"]);
      expect(readPortalJoins()).toMatchObject({
        failedWhy: null,
        passedAt: null,
        proofRooms: ["!proof:life.local"],
      });
      expect(await run(["join-proof", "!proof:life.local", "--pass"])).toBe(0);
      expect(joined).toStrictEqual(["!proof:life.local", "!proof:life.local"]);
      expect(readPortalJoins().passedAt).toBeTruthy();
      expect(healed).toBe(1);
      expect(await run(["join-proof", "--fail", "made-up why"])).toBe(0);
      expect(joined).toStrictEqual(["!proof:life.local", "!proof:life.local"]);
      expect(readPortalJoins()).toMatchObject({
        failedWhy: "made-up why",
        passedAt: null,
      });
      expect(healed).toBe(2);
    } finally {
      hostPlatform.keepsVoice = wasKeepsVoice;
      rmSync(PORTAL_JOINS, { force: true });
      healSpy.mockRestore();
      depsSpy.mockRestore();
      accSpy.mockRestore();
      writeSpy.mockRestore();
      outSpy.mockRestore();
      errSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});

describe("chat sync 13", (): void => {
  test("a bubble's freshen asks the channel's copy and ends once messages arrived; a source read live is not waited for", async (): Promise<void> => {
    const dir = mkdtempSync(join(tmpdir(), "freshen-"));
    dirs.push(dir);
    const arrived = join(dir, "arrived");
    const sources = SOURCES.filter(
      (d) => d.name === "whatsapp" || d.name === "imessage"
    );
    await freshenChannel("imessage", sources, dir, arrived);
    expect(readdirSync(dir)).toStrictEqual([]);
    // On the fake clock: the freshen waits until messages arrive, then ends at its next look, long before its limit.
    jest.useFakeTimers();
    try {
      let isDone = false;
      const freshen = freshenChannel("whatsapp", sources, dir, arrived).then(
        () => {
          isDone = true;
        }
      );
      jest.advanceTimersByTime(100);
      await Promise.resolve();
      expect(isDone).toBe(false);
      writeFileSync(arrived, "1");
      jest.advanceTimersByTime(100);
      await freshen;
      expect(isDone).toBe(true);
    } finally {
      jest.useRealTimers();
    }
    expect(readdirSync(dir).sort()).toStrictEqual([
      "arrived",
      "whatsapp.stamp",
    ]);
  });
});

describe("chat sync 14", (): void => {
  test("imessage-typing-gated: only an iMessage chat with a live watch lease is read, one read a pass every 5 s, its moves emit typing, and reads stop once the lease lapses", async (): Promise<void> => {
    const ana = "chat:imessage|+15550100";
    const reads: string[] = [];
    let isTyping: boolean | undefined = true;
    const leases: Record<string, number> = {};
    const m = made({
      imessageTyping: (chat) => {
        reads.push(chat);
        return Promise.resolve(isTyping);
      },
      leases: () => leases,
    });
    const db = openChatChanges(m.deps.path);
    const last = new Map<string, boolean>();
    expect(IMESSAGE_TYPING_EVERY_MS).toBe(5000);
    // No lease, or one on another network's chat: nothing is read.
    leases["chat:line|!line-room"] = m.deps.now() + 60_000;
    await imessageTypingPass(db, m.deps, last);
    expect(reads).toStrictEqual([]);
    // His page open: read once a pass; a move is a fact, the same answer again is none.
    leases[ana] = m.deps.now() + 60_000;
    await imessageTypingPass(db, m.deps, last);
    // Still typing past `TYPING_MS`: each read renews its row, so the lapse check clears nothing.
    m.later(10_000);
    await imessageTypingPass(db, m.deps, last);
    m.later(10_000);
    expireTyping(db, m.deps);
    // Unreadable (Messages in front) past `TYPING_MS`: the row lapses; typing read again is a move, shown again.
    isTyping = undefined;
    await imessageTypingPass(db, m.deps, last);
    m.later(10_000);
    expireTyping(db, m.deps);
    isTyping = true;
    await imessageTypingPass(db, m.deps, last);
    expect(reads).toStrictEqual([
      "+15550100",
      "+15550100",
      "+15550100",
      "+15550100",
    ]);
    // The lease lapses: no more reads, and the typing it showed is cleared.
    m.later(31_000);
    await imessageTypingPass(db, m.deps, last);
    expect(reads.length).toBe(4);
    expect(rowsOf(m.deps.path).map((r) => [r.chat, r.typing])).toStrictEqual([
      [ana, ["+15550100"]],
      [ana, []],
      [ana, ["+15550100"]],
      [ana, []],
    ]);
    db.close();
  });
});

test("voice-note-heard-tells-the-page: a file Life read since moves the chat that holds it alone, never every page; a photo described, one in no chat or nothing new does not", () => {
  const files = new Map<string, { madeBy?: unknown }>([["old", {}]]);
  const m = made({
    chatsOfFiles: (refs) =>
      refs.has("note") ? [{ chat: "ben", source: "whatsapp" }] : [],
    files: () => files,
  });
  const db = openChatChanges(m.deps.path);
  try {
    const seen = new Set(["old"]);
    expect(filesPass(db, m.deps, seen)).toEqual(seen);
    files.set("photo", { madeBy: { prompt: "p" } });
    expect(filesPass(db, m.deps, seen)).toEqual(seen);
    files.set("mail", {});
    const mailed = filesPass(db, m.deps, seen);
    expect(rowsOf(m.deps.path)).toEqual([]);
    files.set("note", {});
    const now = filesPass(db, m.deps, mailed);
    expect(rowsOf(m.deps.path)).toEqual([
      { changes: ["message"], chat: chatRefOf("whatsapp", "ben") },
    ]);
    filesPass(db, m.deps, now);
    expect(rowsOf(m.deps.path)).toHaveLength(1);
  } finally {
    db.close();
  }
});

test("chats-of-files: a file is found in its own source's messages, its chat under the canonical key, once", () => {
  const event = (chat: string, ref: string) => ({
    chat,
    files: [{ mime: "audio/ogg", ref }],
  });
  const messaging = {
    ...fakeMessaging([]).reads,
    readChatKeyOf: () => (key: string) => key.replace("lid", "phone"),
  };
  const asked: string[] = [];
  expect(
    chatsOfFilesIn(
      [
        { messaging, name: "whatsapp" },
        { messaging, name: "line" },
        { name: "mail" },
      ],
      new Set(["whatsapp:a", "mail:b"]),
      ({ name }) => {
        asked.push(name);
        return [
          event("ben-lid", "whatsapp:a"),
          event("ben-phone", "whatsapp:a"),
          event("ana", "whatsapp:c"),
        ];
      }
    )
  ).toEqual([{ chat: "ben-phone", source: "whatsapp" }]);
  expect(asked).toEqual(["whatsapp"]);
});

test("a translation that landed is one `edit` fact for its chat, told once, a restart included", (): void => {
  const chat = "chat:line|!line-room";
  let news = { chats: [chat], to: 3 };
  const asked: number[] = [];
  const m = made({
    translations: (after) => {
      asked.push(after);
      return after === news.to ? { chats: [], to: news.to } : news;
    },
  });
  const pass = () => {
    const db = openChatChanges(m.deps.path);
    translationsPass(db, m.deps);
    db.close();
  };
  pass();
  pass();
  expect(asked).toStrictEqual([0, 3]);
  expect(rowsOf(m.deps.path)).toStrictEqual([{ changes: ["edit"], chat }]);
  // The store was made again, so its count starts over: what is new is told still.
  news = { chats: [chat], to: 1 };
  pass();
  expect(rowsOf(m.deps.path)).toHaveLength(2);
});

test("openChatChanges upgrades existing chat-changes.sqlite in place with notify column and round-trips notify level", (): void => {
  const m = made();
  // Create a legacy changes table without the `notify` column.
  const legacy = new Database(m.deps.path);
  legacy.run(`create table changes (seq integer primary key autoincrement,
    at text not null, chat text, source text, changes text not null, typing text, newest text, readThrough text)`);
  legacy.close();

  const db = openChatChanges(m.deps.path);
  recordChatChanges(db, m.deps, [
    {
      changes: ["message"],
      chat: "chat:whatsapp|ben",
      notify: "active",
      source: "whatsapp",
    },
  ]);
  db.close();

  const read = new Database(m.deps.path, { readonly: true });
  const row = read
    .query<{ notify: string | null }, []>("select notify from changes limit 1")
    .get();
  read.close();
  expect(row?.notify).toBe("active");
});

test("inPlacePass returns edited chats for reactions and receipts for dismissals", (): void => {
  const m = made();
  const prints = new Map([["chat-a", "p1"]]);
  const f = fakeMessaging([{ chat: "chat-a", members: ["a"] }]);
  const s: IndexedSource = {
    messaging: { ...f.reads, inPlace: () => new Map(prints) },
    name: "imessage",
  };
  const db = openChatChanges(m.deps.path);
  expect(inPlacePass(db, m.deps, s)).toEqual({
    arrived: [],
    edited: [],
    receipts: [],
  });
  prints.set("chat-a", "p2");
  f.through("chat-a", { theirs: "g-5" });
  expect(inPlacePass(db, m.deps, s)).toEqual({
    arrived: [],
    edited: [],
    receipts: ["chat:imessage|chat-a"],
  });
  prints.set("chat-a", "p3");
  expect(inPlacePass(db, m.deps, s)).toEqual({
    arrived: [],
    edited: ["chat:imessage|chat-a"],
    receipts: [],
  });
  db.close();
});
