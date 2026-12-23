import { Database } from "bun:sqlite";
import { describe, expect, it, setSystemTime } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SourceEvent } from "../../records/source";
import { openBridged, openWhatsapp } from "../../sources/archive/archive-store";
import { bridgedMessaging } from "../../sources/bridges/bridged-chats";
import { readBridged } from "../../sources/bridges/bridged-reads";
import { toAppleNs } from "../../sources/imessage/imessage";
import { imessageMessaging } from "../../sources/imessage/imessage-chats";
import type { Descriptor } from "../../sources/shared/contract";
import { networkNamed } from "../../sources/shared/networks";
import { whatsappMessaging } from "../../sources/whatsapp/whatsapp-chats";
import { fakeMessaging, TAKES_ALL } from "../../test-data/messaging-fake";
import { explainedOf } from "../../test-data/query-plan-fixture";
import { IMESSAGE_STORE_SCHEMA } from "../../test-data/store-fixtures";
import { readPeople } from "../people/read-people";
import { reindex } from "../search/index-writer";
import { CORRECTIONS, INDEX, UNITS } from "../store/memory-paths";
import { messageUnits } from "../units/build-units";
import { tablesOf } from "../units/sources";
import { PAGE } from "./chat-events";
import { readChatsPage } from "./words";

const NOW_ISO = "2026-12-07T12:00:00.000Z";
const MINUTE_MS = 60_000;
const EXTRA = 5;
const PAD = 3;
const CURSOR_RE = /`chat` (?<chat>[^\s]+) with `before` (?<cursor>[^\s)]+)/u;

const chatEvent = (
  source: "imessage" | "messenger" | "whatsapp",
  o: {
    at: string;
    chat: string;
    chatName?: string;
    id: string;
    isReaction?: boolean;
    text: string;
  }
): SourceEvent => ({
  at: o.at,
  chat: o.chat,
  ...(o.chatName === undefined ? {} : { chatName: o.chatName }),
  fromMe: false,
  id: o.id,
  ...(o.isReaction === true ? { isReaction: true } : {}),
  sender: "Sam Porter",
  source,
  text: o.text,
});

const LABELS: Record<"imessage" | "messenger" | "whatsapp", string> = {
  imessage: "iMessage",
  messenger: "Messenger",
  whatsapp: "WhatsApp",
};

const liveSourceDesc = (
  name: "imessage" | "messenger" | "whatsapp",
  held: readonly string[],
  messaging: Descriptor["messaging"],
  read?: (since: Date, before?: Date) => SourceEvent[]
): Descriptor => ({
  kind: "chat",
  label: LABELS[name],
  messaging,
  name,
  ...(read === undefined ? {} : { read }),
  send: {
    block: (): Promise<undefined> => Promise.resolve(undefined),
    holds: (ids: readonly string[]): string[] =>
      ids.filter((id) => held.includes(id)),
    limitMs: (): number => MINUTE_MS,
    refusal: (): Promise<undefined> => Promise.resolve(undefined),
    send: (): Promise<string[]> => Promise.resolve(["sent_edge"]),
    takes: (): typeof TAKES_ALL => TAKES_ALL,
  },
  onMap: false,
  silentAfter: 0,
});

const filterByWindow =
  (events: readonly SourceEvent[]) =>
  (from: Date, to?: Date): SourceEvent[] =>
    events.filter(
      (e) =>
        e.at >= from.toISOString() &&
        (to === undefined || e.at < to.toISOString())
    );

const writeDeletedRefs = async (refs: readonly string[]): Promise<void> => {
  if (refs.length === 0) {
    return;
  }
  await mkdir(dirname(CORRECTIONS), { recursive: true });
  await writeFile(
    CORRECTIONS,
    `${JSON.stringify({
      at: "2026-12-06T00:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "drop message",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    })}\n`
  );
};

const withCleanStore = async (
  run: () => Promise<void>,
  deletedRefs: readonly string[] = []
): Promise<void> => {
  setSystemTime(new Date(NOW_ISO));
  await rm(UNITS, { force: true, recursive: true });
  await rm(INDEX, { force: true });
  await writeDeletedRefs(deletedRefs);
  try {
    await run();
  } finally {
    setSystemTime();
    await rm(CORRECTIONS, { force: true });
    await rm(UNITS, { force: true, recursive: true });
    await rm(INDEX, { force: true });
  }
};

const makeDeletedStickerFixture = (): {
  events: SourceEvent[];
  liveDesc: Descriptor;
} => {
  const events = [
    chatEvent("messenger", {
      at: "2026-05-14T09:00:00.000Z",
      chat: "!msgr-stk-surv",
      chatName: "Harbor Stable",
      id: "m-surv",
      text: "Surviving message",
    }),
    chatEvent("messenger", {
      at: "2026-05-14T10:00:00.000Z",
      chat: "!msgr-stk-surv",
      chatName: "Deleted Title",
      id: "m-del",
      text: "Deleted message",
    }),
    chatEvent("messenger", {
      at: "2026-05-14T10:00:00.000Z",
      chat: "!msgr-stk-only",
      chatName: "Deleted Title",
      id: "m-del-only",
      text: "Deleted only message",
    }),
  ];
  const live = fakeMessaging([
    { chat: "!msgr-stk-surv", members: ["u1"], name: "Deleted Title" },
    { chat: "!msgr-stk-only", members: ["u2"], name: "Deleted Title" },
  ]);
  live.add("!msgr-stk-surv", { at: "2026-05-14T09:00:00.000Z", id: "m-surv" });
  live.add("!msgr-stk-surv", { at: "2026-05-14T10:00:00.000Z", id: "m-del" });
  live.add("!msgr-stk-surv", {
    at: "2026-05-14T10:05:00.000Z",
    id: "stk-1",
    kind: "sticker",
  });
  live.add("!msgr-stk-only", {
    at: "2026-05-14T10:00:00.000Z",
    id: "m-del-only",
  });
  live.add("!msgr-stk-only", {
    at: "2026-05-14T10:05:00.000Z",
    id: "stk-2",
    kind: "sticker",
  });
  return {
    events,
    liveDesc: liveSourceDesc(
      "messenger",
      ["!msgr-stk-surv", "!msgr-stk-only"],
      live.reads
    ),
  };
};

describe("titled chat deleted title behind sticker (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("never exposes a deleted message's title through a newer surviving sticker", async () => {
    const { events, liveDesc } = makeDeletedStickerFixture();
    const sources = { messenger: filterByWindow(events) };
    await withCleanStore(async () => {
      const deletedPage =
        (await readChatsPage({ who: "Deleted Title" }, sources, [liveDesc])) ??
        "";
      expect(deletedPage).not.toContain("!msgr-stk-surv");
      expect(deletedPage).not.toContain("!msgr-stk-only");
      const survivingPage =
        (await readChatsPage({ who: "Harbor Stable" }, sources, [liveDesc])) ??
        "";
      expect(survivingPage).toContain(
        'messenger !msgr-stk-surv "Harbor Stable"'
      );
      expect(survivingPage).toContain("[id m-surv]");
    }, ["msg:messenger|m-del", "msg:messenger|m-del-only"]);
  });
});

describe("titled chat two-page unindexed iMessage pagination (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("paginates an unindexed iMessage chat by stable chat id without exposing live-only historical titles", async () => {
    const baseMs = Date.parse("2026-05-14T08:00:00.000Z");
    const events = Array.from({ length: PAGE + EXTRA }, (_, i) =>
      chatEvent("imessage", {
        at: new Date(baseMs + i * MINUTE_MS).toISOString(),
        chat: "imsg-big",
        chatName: "Harbor iMsg",
        id: `im-${String(i).padStart(PAD, "0")}`,
        text: `Line ${i}`,
      })
    );
    const live = fakeMessaging([
      { chat: "imsg-big", members: ["u1"], name: "Harbor iMsg" },
    ]);
    for (const e of events) {
      live.add("imsg-big", { at: e.at, id: e.id });
    }
    const liveDesc = liveSourceDesc("imessage", ["imsg-big"], {
      ...live.reads,
      hasLiveOnlyChatName: true,
    });
    const sources = { imessage: filterByWindow(events) };
    await withCleanStore(async () => {
      const firstPage =
        (await readChatsPage({ who: "Harbor iMsg" }, sources, [liveDesc])) ??
        "";
      const match = CURSOR_RE.exec(firstPage)?.groups;
      expect(match?.chat).toBe("imessage:imsg-big");
      expect(match?.cursor).toBeDefined();
      const secondPage =
        (await readChatsPage(
          { before: match?.cursor, chat: match?.chat },
          sources,
          [liveDesc]
        )) ?? "";
      expect(secondPage).toContain("[id im-000]");
      expect(secondPage).toContain("## imsg-big (imessage, chat imsg-big)");
      expect(secondPage).not.toContain("Harbor iMsg");
      const historicalWho =
        (await readChatsPage(
          { before: match?.cursor, who: "Harbor iMsg" },
          sources,
          [liveDesc]
        )) ?? "";
      expect(historicalWho).not.toContain("imsg-big");
    });
  });
});

describe("titled chat unindexed bridge reactions (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("reads reactions after the day's last message and on reaction-only days", async () => {
    const events = [
      chatEvent("messenger", {
        at: "2026-05-14T10:00:00.000Z",
        chat: "!msgr-rx",
        chatName: "Harbor Stable",
        id: "m-base",
        text: "Original booking",
      }),
      chatEvent("messenger", {
        at: "2026-05-14T11:30:00.000Z",
        chat: "!msgr-rx",
        chatName: "Harbor Stable",
        id: "rx-same-day",
        isReaction: true,
        text: "reacted 👍",
      }),
      chatEvent("messenger", {
        at: "2026-05-15T09:00:00.000Z",
        chat: "!msgr-rx",
        chatName: "Harbor Stable",
        id: "rx-next-day",
        isReaction: true,
        text: "reacted ❤️",
      }),
    ];
    const live = fakeMessaging([
      { chat: "!msgr-rx", members: ["u1"], name: "Harbor Stable" },
    ]);
    live.add("!msgr-rx", { at: "2026-05-14T10:00:00.000Z", id: "m-base" });
    const liveDesc = liveSourceDesc("messenger", ["!msgr-rx"], live.reads);
    await withCleanStore(async () => {
      const page =
        (await readChatsPage(
          { who: "Harbor Stable" },
          { messenger: filterByWindow(events) },
          [liveDesc]
        )) ?? "";
      expect(page).toContain("[id m-base]");
      expect(page).toContain("[id rx-same-day]");
      expect(page).toContain("[id rx-next-day]");
    });
  });
});

const makeWhatsappSummaryDivergenceFixture = (): {
  events: SourceEvent[];
  liveDesc: Descriptor;
} => {
  const events = [
    chatEvent("whatsapp", {
      at: "2026-05-14T09:00:00.000Z",
      chat: "!wa-rename-evt",
      chatName: "Old Group",
      id: "wa-1",
      text: "Pre-cutoff message",
    }),
    chatEvent("whatsapp", {
      at: "2026-05-14T09:00:00.000Z",
      chat: "!wa-del-named",
      chatName: "Deleted Group",
      id: "wa-del",
      text: "Named row deleted by owner",
    }),
    chatEvent("whatsapp", {
      at: "2026-05-14T10:00:00.000Z",
      chat: "!wa-del-named",
      id: "wa-unnamed",
      text: "Unnamed message after deleted named row",
    }),
  ];
  const live = fakeMessaging([
    { chat: "!wa-rename-evt", members: ["u1"], name: "Future Group" },
    { chat: "!wa-del-named", members: ["u2"], name: "Deleted Group" },
  ]);
  for (const e of events) {
    live.add(e.chat, { at: e.at, id: e.id });
  }
  return {
    events,
    liveDesc: liveSourceDesc(
      "whatsapp",
      ["!wa-rename-evt", "!wa-del-named"],
      live.reads
    ),
  };
};

describe("titled chat summary-name divergence across cutoff and deletions (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("resolves surviving source titles instead of trusting summary names from post-cutoff or deleted rows", async () => {
    const { events, liveDesc } = makeWhatsappSummaryDivergenceFixture();
    const sources = { whatsapp: filterByWindow(events) };
    await withCleanStore(async () => {
      const futurePage =
        (await readChatsPage(
          { before: "2026-12-06T00:00:00.000Z", who: "Future Group" },
          sources,
          [liveDesc]
        )) ?? "";
      expect(futurePage).not.toContain("!wa-rename-evt");
      const oldPage =
        (await readChatsPage(
          { before: "2026-12-06T00:00:00.000Z", who: "Old Group" },
          sources,
          [liveDesc]
        )) ?? "";
      expect(oldPage).toContain('whatsapp !wa-rename-evt "Old Group"');
      const deletedPage =
        (await readChatsPage({ who: "Deleted Group" }, sources, [liveDesc])) ??
        "";
      expect(deletedPage).not.toContain("!wa-del-named");
    }, ["msg:whatsapp|wa-del"]);
  });
});

const insertBridgeRow = (
  db: ReturnType<typeof openBridged>,
  o: { at: string; chat: string; chatName: string; id: number; seenAt: string }
): void => {
  db.run(
    `insert into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values (?, ?, ?, ?, 'u1', 'Sam', 0, ?, 'm.room.message', 'hello', 0, ?)`,
    [o.id, `$ev-${o.id}`, o.chat, o.chatName, o.at, o.seenAt]
  );
};

const makeBackfilledBridgeFixture = (
  dir: string
): {
  liveDesc: Descriptor;
  messaging: NonNullable<Descriptor["messaging"]>;
  sources: { messenger: (from: Date, to?: Date) => SourceEvent[] };
} => {
  const network = networkNamed("messenger");
  const db = openBridged("messenger", dir);
  insertBridgeRow(db, {
    at: "2026-05-14T08:30:00.000Z",
    chat: "!msgr-backfilled",
    chatName: "Future Bridge",
    id: 1,
    seenAt: "2026-12-12T10:00:00.000Z",
  });
  insertBridgeRow(db, {
    at: "2026-05-14T08:30:00.000Z",
    chat: "!msgr-proven",
    chatName: "Brave Stable",
    id: 2,
    seenAt: "2026-11-27T03:08:10.000Z",
  });
  insertBridgeRow(db, {
    at: "2026-05-14T08:30:00.000Z",
    chat: "!msgr-mixed",
    chatName: "Future Bridge",
    id: 3,
    seenAt: "2026-12-12T10:00:00.000Z",
  });
  insertBridgeRow(db, {
    at: "2026-05-15T08:30:00.000Z",
    chat: "!msgr-mixed",
    chatName: "Brave Stable",
    id: 4,
    seenAt: "2026-11-27T03:08:10.000Z",
  });
  db.close();
  const opts = { archive: dir, synapse: join(dir, "missing-synapse.db") };
  const messaging = bridgedMessaging(network, opts);
  return {
    liveDesc: liveSourceDesc(
      "messenger",
      ["!msgr-backfilled", "!msgr-proven", "!msgr-mixed"],
      messaging
    ),
    messaging,
    sources: {
      messenger: (from: Date, to?: Date): SourceEvent[] =>
        readBridged(network, from, to, opts),
    },
  };
};

const indexUnitEvents = async (events: SourceEvent[]): Promise<void> => {
  const units = messageUnits(events, (await readPeople()).resolve).map(
    (b) => b.unit
  );
  await mkdir(UNITS, { recursive: true });
  await mkdir(dirname(INDEX), { recursive: true });
  const grouped = Map.groupBy(units, (u) => u.date);
  await Promise.all(
    [...grouped].map(([day, list]) =>
      writeFile(
        join(UNITS, `${day}.jsonl`),
        list.map((u) => `${JSON.stringify(u)}\n`).join("")
      )
    )
  );
  await reindex();
};

describe("titled chat backfilled bridge title provenance (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("suppresses bridge titles only observed after cutoff in discovery and who headings", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-bridge-title-"));
    const { liveDesc, sources } = makeBackfilledBridgeFixture(dir);
    try {
      await withCleanStore(async () => {
        setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
        const backfilledPage =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Future Bridge" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(backfilledPage).not.toContain("!msgr-backfilled");
        expect(backfilledPage).not.toContain("!msgr-mixed");
        const provenPage =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Brave Stable" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(provenPage).toContain('messenger !msgr-proven "Brave Stable"');
        expect(provenPage).toContain(
          "## Brave Stable (messenger, chat !msgr-mixed)"
        );
        expect(provenPage).not.toContain("Future Bridge");
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("uses proven historical headings or chat ids on explicit chat reads with mixed provenance", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-bridge-chat-"));
    const { liveDesc, sources } = makeBackfilledBridgeFixture(dir);
    try {
      await withCleanStore(async () => {
        setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
        const mixedByChat =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", chat: "!msgr-mixed" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(mixedByChat).toContain(
          "## Brave Stable (messenger, chat !msgr-mixed)"
        );
        expect(mixedByChat).not.toContain("Future Bridge");
        const backfilledByChat =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", chat: "!msgr-backfilled" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(backfilledByChat).toContain(
          "## !msgr-backfilled (messenger, chat !msgr-backfilled)"
        );
        expect(backfilledByChat).not.toContain("Future Bridge");
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe("titled chat indexed backfill verification on discovery failure (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("never restores an unproven backfilled indexed title when live chatList throws", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-bridge-fail-"));
    const { messaging, sources } = makeBackfilledBridgeFixture(dir);
    const failingDesc = liveSourceDesc("messenger", ["!msgr-backfilled"], {
      ...messaging,
      chatList: (): ReturnType<
        NonNullable<Descriptor["messaging"]>["chatList"]
      > => {
        throw new Error("bridge offline");
      },
    });
    try {
      await withCleanStore(async () => {
        setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
        await indexUnitEvents([
          chatEvent("messenger", {
            at: "2026-05-14T08:30:00.000Z",
            chat: "!msgr-backfilled",
            chatName: "Future Bridge",
            id: "messenger:!msgr-backfilled/1",
            text: "hello",
          }),
        ]);
        const page =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Future Bridge" },
            sources,
            [failingDesc]
          )) ?? "";
        expect(page).toContain("(could not read: messenger)");
        expect(page).not.toContain("!msgr-backfilled");
        expect(page).not.toContain("matched chat:");
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe("titled chat renamed bridge pagination (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("paginates a renamed bridge chat by stable chat id so older messages under the old title remain reachable", async () => {
    const baseMs = Date.parse("2026-05-15T08:00:00.000Z");
    const older = chatEvent("messenger", {
      at: "2026-05-14T08:00:00.000Z",
      chat: "!msgr-rn-page",
      chatName: "Old Bridge",
      id: "ms-old-title",
      text: "Before rename",
    });
    const newer = Array.from({ length: PAGE + EXTRA }, (_, i) =>
      chatEvent("messenger", {
        at: new Date(baseMs + i * MINUTE_MS).toISOString(),
        chat: "!msgr-rn-page",
        chatName: "New Bridge",
        id: `ms-new-${String(i).padStart(PAD, "0")}`,
        text: `After rename ${i}`,
      })
    );
    const all = [older, ...newer];
    const live = fakeMessaging([
      { chat: "!msgr-rn-page", members: ["u1"], name: "New Bridge" },
    ]);
    for (const e of all) {
      live.add("!msgr-rn-page", { at: e.at, id: e.id });
    }
    const liveDesc = liveSourceDesc("messenger", ["!msgr-rn-page"], live.reads);
    const sources = { messenger: filterByWindow(all) };
    await withCleanStore(async () => {
      const firstPage =
        (await readChatsPage({ who: "New Bridge" }, sources, [liveDesc])) ?? "";
      const match = CURSOR_RE.exec(firstPage)?.groups;
      expect(match?.chat).toBe("messenger:!msgr-rn-page");
      expect(match?.cursor).toBeDefined();
      const secondPage =
        (await readChatsPage(
          { before: match?.cursor, chat: match?.chat },
          sources,
          [liveDesc]
        )) ?? "";
      expect(secondPage).toContain("[id ms-old-title]");
    });
  });
});

const insertSparseBridgeArchive = (dir: string): void => {
  const db = openBridged("messenger", dir);
  insertBridgeRow(db, {
    at: "2018-05-14T08:30:00.000Z",
    chat: "!msgr-sparse",
    chatName: "Sparse Harbor",
    id: 1,
    seenAt: "2018-05-14T08:30:00.000Z",
  });
  db.run(
    `insert into reactions (chat, eventId, onEventId, sender, fromMe, key, at, removed, seenAt)
     values ('!msgr-sparse', '$rx-1', '$ev-1', 'u1', 0, '👍', '2018-05-15T09:00:00.000Z', 0, '2018-05-15T09:00:00.000Z')`
  );
  insertBridgeRow(db, {
    at: "2022-06-01T10:00:00.000Z",
    chat: "!msgr-noise",
    chatName: "Unrelated Noise",
    id: 102,
    seenAt: "2022-06-01T10:00:00.000Z",
  });
  insertBridgeRow(db, {
    at: "2026-05-14T09:00:00.000Z",
    chat: "!msgr-noise",
    chatName: "Unrelated Noise",
    id: 103,
    seenAt: "2026-05-14T09:00:00.000Z",
  });
  db.run(
    "insert into files (chat, eventId, files) values ('!msgr-noise', '$ev-102', 'not-valid-json')"
  );
  db.close();
};

const makeSparseWhatsappArchive = (dir: string): void => {
  const db = openWhatsapp(dir);
  db.run(
    `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
     values ('w1', 'sparse@g.us', 'Sparse WA', 'u1', 'Sam', 0, '2018-05-14T08:30:00.000Z', 0, 'Old WA note', '', '2018-05-14T08:30:00.000Z'),
            ('w2', 'noise@g.us', 'Noise WA', 'u2', 'Pat', 0, '2024-06-01T10:00:00.000Z', 0, 'Unrelated WA', '', '2024-06-01T10:00:00.000Z')`
  );
  db.close();
};

const makeSparseImessageDb = (path: string): void => {
  const db = new Database(path);
  db.run(IMESSAGE_STORE_SCHEMA);
  db.run("insert into handle (ROWID, id) values (1, '+15550001111')");
  db.run(
    "insert into chat (ROWID, chat_identifier, display_name) values (1, 'chat-sparse', 'Sparse iMsg'), (2, 'chat-noise', 'Noise iMsg')"
  );
  const t1 = toAppleNs(new Date("2018-05-14T08:30:00.000Z"));
  const tRx = toAppleNs(new Date("2018-05-15T09:00:00.000Z"));
  const tNoise = toAppleNs(new Date("2024-06-01T10:00:00.000Z"));
  db.run(
    `insert into message (ROWID, guid, text, handle_id, is_from_me, date, item_type, associated_message_type, associated_message_guid)
     values (1, 'g-sparse', 'Old iMsg note', 1, 0, ?, 0, 0, null),
            (2, 'g-rx', 'Liked "Old iMsg note"', 1, 0, ?, 0, 2001, 'p:0/g-sparse'),
            (3, 'g-noise', 'Unrelated iMsg', 1, 0, ?, 0, 0, null)`,
    [t1, tRx, tNoise]
  );
  db.run(
    "insert into chat_message_join (chat_id, message_id, message_date) values (1, 1, ?), (1, 2, ?), (2, 3, ?)",
    [t1, tRx, tNoise]
  );
  db.close();
};

const SPARSE_SINCE = new Date("2018-05-14T00:00:00.000Z");
const SPARSE_BEFORE = new Date("2026-05-14T00:00:00.000Z");

const readPlansOf = (read: () => unknown): string[] =>
  explainedOf(read).flatMap((q) => q.plan);

const readWhatsappScopedFixture = (
  dir: string,
  since: Date,
  before: Date
): { plans: string[]; texts: string[] } => {
  const wa = whatsappMessaging({
    archive: dir,
    bridges: join(dir, "missing-bridges"),
    whatsapp: join(dir, "missing-wa"),
  });
  return {
    plans: readPlansOf(() => wa.readEvents?.("sparse@g.us", since, before)),
    texts: (wa.readEvents?.("sparse@g.us", since, before) ?? []).map(
      (e) => e.text
    ),
  };
};

const readImessageScopedFixture = (
  imPath: string,
  since: Date,
  before: Date
): { ids: string[]; plans: string[] } => {
  const im = imessageMessaging({ path: imPath });
  return {
    ids: (im.readEvents?.("chat-sparse", since, before) ?? []).map((e) => e.id),
    plans: readPlansOf(() => im.readEvents?.("chat-sparse", since, before)),
  };
};

const runSparseBridgeRead = async (
  dir: string
): Promise<{ page: string; plans: string[] }> => {
  insertSparseBridgeArchive(dir);
  const opts = { archive: dir, synapse: join(dir, "missing-synapse.db") };
  const messaging = bridgedMessaging(networkNamed("messenger"), opts);
  const liveDesc = liveSourceDesc(
    "messenger",
    ["!msgr-sparse"],
    messaging,
    (): SourceEvent[] => {
      throw new Error("full-source read must not run for sparse titled chat");
    }
  );
  let page = "";
  await withCleanStore(async () => {
    setSystemTime(new Date("2026-05-14T12:00:00.000Z"));
    page =
      (await readChatsPage(
        { who: "Sparse Harbor" },
        tablesOf([liveDesc]).CHATS,
        [liveDesc]
      )) ?? "";
  });
  return {
    page,
    plans: readPlansOf(() =>
      messaging.readEvents?.("!msgr-sparse", SPARSE_SINCE, SPARSE_BEFORE)
    ),
  };
};

describe("titled chat sparse bridge reads (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("reads a sparse 8-year-old bridge chat and its reaction-only day without materializing unrelated chats", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-sparse-bridge-"));
    try {
      const { page, plans } = await runSparseBridgeRead(dir);
      expect(page).toContain('messenger !msgr-sparse "Sparse Harbor"');
      expect(page).toContain("hello");
      expect(page).toContain("👍");
      expect(page).not.toContain("Unrelated Noise");
      expect(
        plans.some((l) => l.includes("messages_by_chat_at")) &&
          plans.some((l) => l.includes("reactions_on")) &&
          plans.every((l) => !l.includes("SCAN messages"))
      ).toBe(true);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe("titled chat sparse native reads (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("scopes WhatsApp readEvents to the matched chat via the chat-at index", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-sparse-wa-"));
    try {
      makeSparseWhatsappArchive(dir);
      const wa = readWhatsappScopedFixture(dir, SPARSE_SINCE, SPARSE_BEFORE);
      expect(wa.texts).toStrictEqual(["Old WA note"]);
      expect(wa.plans.some((l) => l.includes("messages_by_chat_at"))).toBe(
        true
      );
      expect(wa.plans.some((l) => l.includes("SCAN messages"))).toBe(false);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("scopes iMessage readEvents to the matched chat and preserves reaction-only days", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-sparse-im-"));
    try {
      const imPath = join(dir, "chat.db");
      makeSparseImessageDb(imPath);
      const im = readImessageScopedFixture(imPath, SPARSE_SINCE, SPARSE_BEFORE);
      expect(im.ids).toStrictEqual(["imessage:g-sparse", "imessage:g-rx"]);
      expect(
        im.plans.some((l) =>
          l.includes("chat_message_join_idx_message_date_id_chat_id")
        )
      ).toBe(true);
      expect(im.plans.some((l) => l.includes("SCAN message"))).toBe(false);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
