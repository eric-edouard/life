import { describe, expect, it, setSystemTime } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { SourceEvent } from "../../records/source";
import type { ChatTakes } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import { fakeMessaging } from "../../test-data/messaging-fake";
import { readPeople } from "../people/read-people";
import { reindex } from "../search/index-writer";
import { CORRECTIONS, INDEX, UNITS } from "../store/memory-paths";
import { messageUnits } from "../units/build-units";
import { PAGE } from "./chat-events";
import { readChatsPage } from "./words";

const NOW_ISO = "2026-12-07T12:00:00.000Z";
const HOUR_MS = 3_600_000;
const EXTRA_OVER_PAGE = 5;
const BEFORE_CURSOR_RE = /`before` (?<cursor>[^\s)]+)/u;

const msg = (o: {
  at: string;
  chat: string;
  chatName: string;
  id: string;
  source: "imessage" | "messenger" | "whatsapp";
  text: string;
}): SourceEvent => ({
  at: o.at,
  chat: o.chat,
  chatName: o.chatName,
  fromMe: false,
  id: o.id,
  sender: "Sam Porter",
  source: o.source,
  text: o.text,
});

const sourceOver =
  (events: SourceEvent[]) =>
  (from: Date, to?: Date): SourceEvent[] =>
    events.filter(
      (e) =>
        e.at >= from.toISOString() &&
        (to === undefined || e.at < to.toISOString())
    );

const writeIndexedUnits = async (events: SourceEvent[]): Promise<void> => {
  await rm(UNITS, { force: true, recursive: true });
  await rm(INDEX, { force: true });
  const units = messageUnits(events, (await readPeople()).resolve).map(
    (b) => b.unit
  );
  await mkdir(UNITS, { recursive: true });
  await mkdir(dirname(INDEX), { recursive: true });
  const byDay = Map.groupBy(units, (u) => u.date);
  await Promise.all(
    [...byDay].map(([day, list]) =>
      writeFile(
        join(UNITS, `${day}.jsonl`),
        list.map((u) => `${JSON.stringify(u)}\n`).join("")
      )
    )
  );
  await reindex();
};

const withIndexed = async (
  events: SourceEvent[],
  run: () => Promise<void>,
  nowIso = NOW_ISO
): Promise<void> => {
  setSystemTime(new Date(nowIso));
  try {
    await writeIndexedUnits(events);
    await run();
  } finally {
    setSystemTime();
    await rm(UNITS, { force: true, recursive: true });
    await rm(INDEX, { force: true });
  }
};

const SEND_LIMIT_MS = 1000;
const CHAT_TAKES: ChatTakes = {
  edit: false,
  file: true,
  mentions: false,
  reaction: false,
  readReceipts: false,
  reply: true,
  typing: false,
  unsend: false,
};

const sendableDescriptor = (
  name: "imessage" | "messenger" | "whatsapp",
  label: string,
  heldChats: readonly string[],
  messaging?: Descriptor["messaging"]
): Descriptor => ({
  kind: "chat",
  label,
  ...(messaging === undefined ? {} : { messaging }),
  name,
  send: {
    block: (): Promise<undefined> => Promise.resolve(undefined),
    holds: (ids: readonly string[]): string[] =>
      ids.filter((id) => heldChats.includes(id)),
    limitMs: (): number => SEND_LIMIT_MS,
    refusal: (): Promise<undefined> => Promise.resolve(undefined),
    send: (): Promise<string[]> => Promise.resolve(["sent_1"]),
    takes: (): ChatTakes => CHAT_TAKES,
  },
  onMap: false,
  silentAfter: 0,
});

const msgrDesc = (
  heldChats: readonly string[],
  reads: Descriptor["messaging"]
): Descriptor => sendableDescriptor("messenger", "Messenger", heldChats, reads);

const msgrMsg = (
  id: string,
  chat: string,
  chatName: string,
  at: string
): SourceEvent =>
  msg({ at, chat, chatName, id, source: "messenger", text: id });

const makeLiveStableFixture = (): {
  events: SourceEvent[];
  liveDesc: Descriptor;
} => {
  const oldAt = "2026-05-14T08:30:00.000Z";
  const afterAt = "2026-12-13T10:00:00.000Z";
  const events = [
    msgrMsg("ms-unindexed-1", "!msgr-unindexed", "Harbor Stable", oldAt),
    msgrMsg("ms-future-1", "!msgr-future", "Harbor Stable", afterAt),
  ];
  const liveMsgr = fakeMessaging([
    { chat: "!msgr-unindexed", members: ["u1"], name: "Harbor Stable" },
    { chat: "!msgr-future", members: ["u2"], name: "Harbor Stable" },
  ]);
  liveMsgr.add("!msgr-unindexed", { at: oldAt, id: "ms-unindexed-1" });
  liveMsgr.add("!msgr-unindexed", { at: afterAt, id: "ms-unindexed-2" });
  liveMsgr.add("!msgr-future", { at: afterAt, id: "ms-future-1" });
  return { events, liveDesc: msgrDesc(["!msgr-unindexed"], liveMsgr.reads) };
};

const makeMixedPaginationFixture = (): {
  indexed: SourceEvent[];
  liveDesc: Descriptor;
  newer: SourceEvent;
} => {
  const baseMs = Date.parse("2026-04-01T00:00:00.000Z");
  const indexed = Array.from({ length: PAGE + 1 }, (_, i) =>
    waMsg(
      `wa-old-${i}`,
      "!wa-older",
      "Harbor Stable",
      new Date(baseMs + i * HOUR_MS).toISOString()
    )
  );
  const newerAt = "2026-05-14T08:30:00.000Z";
  const newer = msgrMsg("ms-newer", "!msgr-newer", "Harbor Stable", newerAt);
  const liveMsgr = fakeMessaging([
    { chat: "!msgr-newer", members: ["u1"], name: "Harbor Stable" },
  ]);
  liveMsgr.add("!msgr-newer", { at: newerAt, id: "ms-newer" });
  return {
    indexed,
    liveDesc: msgrDesc(["!msgr-newer"], liveMsgr.reads),
    newer,
  };
};

const ID_PAD = 3;

const makeTiedUnindexedFixture = (): {
  events: SourceEvent[];
  liveDesc: Descriptor;
} => {
  const tiedAt = "2026-05-14T10:00:00.000Z";
  const olderAt = "2026-05-14T09:59:59.000Z";
  const tied = Array.from({ length: PAGE + EXTRA_OVER_PAGE }, (_, i) =>
    msgrMsg(
      `tie-${String(i).padStart(ID_PAD, "0")}`,
      "!msgr-tied",
      "Harbor Stable",
      tiedAt
    )
  );
  const older = msgrMsg("tie-older", "!msgr-tied", "Harbor Stable", olderAt);
  const liveMsgr = fakeMessaging([
    { chat: "!msgr-tied", members: ["u1"], name: "Harbor Stable" },
  ]);
  for (const e of [older, ...tied]) {
    liveMsgr.add("!msgr-tied", { at: e.at, id: e.id });
  }
  return {
    events: [older, ...tied],
    liveDesc: msgrDesc(["!msgr-tied"], liveMsgr.reads),
  };
};

describe("titled chat live discovery for unindexed bridge threads (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("discovers unindexed live-bridge chats, reads their messages, and enforces before cutoff without future leaks", async () => {
    const { events, liveDesc } = makeLiveStableFixture();
    await withIndexed([], async () => {
      const page =
        (await readChatsPage(
          { before: "2026-12-09T13:35:00.000Z", who: "Harbor Stable" },
          { messenger: sourceOver(events) },
          [liveDesc]
        )) ?? "";
      expect(page).toContain(
        '(matched chat: messenger !msgr-unindexed "Harbor Stable", last 2026-05-14 (Messenger:'
      );
      expect(page).toContain("[id ms-unindexed-1]");
      expect(page).not.toContain("!msgr-future");
      expect(page).not.toContain("ms-future-1");
    });
  });

  it("merges newer unindexed live messages before paging when indexed chats already hold a full page", async () => {
    const { indexed, liveDesc, newer } = makeMixedPaginationFixture();
    const sources = {
      messenger: sourceOver([newer]),
      whatsapp: sourceOver(indexed),
    };
    await withIndexed(indexed, async () => {
      const page =
        (await readChatsPage({ who: "Harbor Stable" }, sources, [liveDesc])) ??
        "";
      expect(page).toContain("[id ms-newer]");
      expect(page).toContain("matched chat: messenger !msgr-newer");
    });
  });
});

const AFTER_DEC9_ISO = "2026-12-10T12:00:00.000Z";
const MINUTE_MS = 60_000;

const waMsg = (
  id: string,
  chat: string,
  chatName: string,
  at: string
): SourceEvent => msg({ at, chat, chatName, id, source: "whatsapp", text: id });

const makeSameDayCutoffEvents = (): SourceEvent[] => [
  waMsg("wa-bef-1", "!wa-before", "Harbor Stable", "2026-12-09T11:59:59.000Z"),
  waMsg("wa-ex-1", "!wa-exact", "Harbor Stable", "2026-12-09T12:00:00.000Z"),
  waMsg(
    "wa-fut-1",
    "!wa-future-day",
    "Harbor Stable",
    "2026-12-09T15:00:00.000Z"
  ),
  waMsg(
    "wa-pri-1",
    "!wa-prior-day",
    "Harbor Stable",
    "2026-12-05T10:00:00.000Z"
  ),
  waMsg(
    "wa-pri-2",
    "!wa-prior-day",
    "Harbor Stable",
    "2026-12-09T15:00:00.000Z"
  ),
];

const makeRenamedCutoffEvents = (): SourceEvent[] => [
  waMsg(
    "wa-rb-1",
    "!wa-renamed-before",
    "Old Harbor",
    "2026-12-05T10:00:00.000Z"
  ),
  waMsg(
    "wa-rb-2",
    "!wa-renamed-before",
    "New Harbor",
    "2026-12-09T10:00:00.000Z"
  ),
  waMsg("wa-ra-1", "!wa-renamed-after", "Old Quay", "2026-12-05T10:00:00.000Z"),
  waMsg(
    "wa-ra-2",
    "!wa-renamed-after",
    "New Harbor",
    "2026-12-09T15:00:00.000Z"
  ),
];

const makeStickerGapFixture = (): {
  events: SourceEvent[];
  liveDesc: Descriptor;
} => {
  const olderAt = "2026-05-14T08:00:00.000Z";
  const baseMs = Date.parse("2026-05-14T09:00:00.000Z");
  const realMsg = msgrMsg(
    "ms-real-old",
    "!msgr-stickers",
    "Harbor Stable",
    olderAt
  );
  const liveMsgr = fakeMessaging([
    { chat: "!msgr-stickers", members: ["u1"], name: "Harbor Stable" },
  ]);
  liveMsgr.add("!msgr-stickers", { at: olderAt, id: "ms-real-old" });
  for (let i = 0; i < PAGE + EXTRA_OVER_PAGE; i += 1) {
    liveMsgr.add("!msgr-stickers", {
      at: new Date(baseMs + i * MINUTE_MS).toISOString(),
      id: `stk-${String(i).padStart(ID_PAD, "0")}`,
    });
  }
  liveMsgr.add("!msgr-stickers", {
    at: "2026-12-13T10:00:00.000Z",
    id: "ms-post-cutoff",
  });
  return {
    events: [realMsg],
    liveDesc: msgrDesc(["!msgr-stickers"], liveMsgr.reads),
  };
};

const makePartialProbeFailureFixture = (): {
  events: SourceEvent[];
  liveDesc: Descriptor;
} => {
  const oldAt = "2026-05-14T08:30:00.000Z";
  const afterAt = "2026-12-13T10:00:00.000Z";
  const okEvent = msgrMsg("ms-ok-1", "!msgr-ok", "Harbor Stable", oldAt);
  const liveMsgr = fakeMessaging([
    { chat: "!msgr-boom", members: ["u1"], name: "Harbor Stable" },
    { chat: "!msgr-ok", members: ["u2"], name: "Harbor Stable" },
  ]);
  liveMsgr.add("!msgr-boom", { at: afterAt, id: "ms-boom-1" });
  liveMsgr.add("!msgr-ok", { at: oldAt, id: "ms-ok-1" });
  const reads = {
    ...liveMsgr.reads,
    page: (
      chat: string,
      at: Parameters<NonNullable<Descriptor["messaging"]>["page"]>[1],
      limit: number
    ): ReturnType<NonNullable<Descriptor["messaging"]>["page"]> => {
      if (chat === "!msgr-boom") {
        throw new Error("boom");
      }
      return liveMsgr.reads.page(chat, at, limit);
    },
  };
  return {
    events: [okEvent],
    liveDesc: sendableDescriptor("messenger", "Messenger", ["!msgr-ok"], reads),
  };
};

const makeRenamedLiveDesc = (events: readonly SourceEvent[]): Descriptor => {
  const liveWa = fakeMessaging([
    { chat: "!wa-renamed-before", members: ["u1"], name: "New Harbor" },
    { chat: "!wa-renamed-after", members: ["u2"], name: "New Harbor" },
  ]);
  for (const e of events) {
    liveWa.add(e.chat, { at: e.at, id: e.id });
  }
  return sendableDescriptor(
    "whatsapp",
    "WhatsApp",
    ["!wa-renamed-before", "!wa-renamed-after"],
    liveWa.reads
  );
};

const makeDeletedLiveFixture = (): {
  events: SourceEvent[];
  liveDesc: Descriptor;
} => {
  const oldAt = "2026-05-14T08:30:00.000Z";
  const newerAt = "2026-12-05T10:00:00.000Z";
  const events = [
    msgrMsg("m-del-all", "!msgr-del-all", "Harbor Stable", oldAt),
    msgrMsg("m-surv-1", "!msgr-del-latest", "Harbor Stable", oldAt),
    msgrMsg("m-del-latest", "!msgr-del-latest", "Deleted Harbor", newerAt),
  ];
  const liveMsgr = fakeMessaging([
    { chat: "!msgr-del-all", members: ["u1"], name: "Harbor Stable" },
    { chat: "!msgr-del-latest", members: ["u2"], name: "Deleted Harbor" },
  ]);
  for (const e of events) {
    liveMsgr.add(e.chat, { at: e.at, id: e.id });
  }
  return {
    events,
    liveDesc: msgrDesc(["!msgr-del-all", "!msgr-del-latest"], liveMsgr.reads),
  };
};

const imsgMsg = (
  id: string,
  chat: string,
  chatName: string,
  at: string
): SourceEvent => msg({ at, chat, chatName, id, source: "imessage", text: id });

const makeImessageRenameFixture = (
  hasLaterMsg = true
): {
  indexed: SourceEvent[];
  liveDesc: Descriptor;
  liveEvents: SourceEvent[];
} => {
  const chat = hasLaterMsg ? "imsg-grp-1" : "imsg-quiet";
  const base = imsgMsg("im-1", chat, "Old iMsg", "2026-12-05T10:00:00.000Z");
  const liveEvents = [
    { ...base, chatName: "Future iMsg" },
    ...(hasLaterMsg
      ? [imsgMsg("im-2", chat, "Future iMsg", "2026-12-09T15:00:00.000Z")]
      : []),
  ];
  const liveImsg = fakeMessaging([
    { chat, members: ["u1"], name: "Future iMsg" },
  ]);
  for (const e of liveEvents) {
    liveImsg.add(e.chat, { at: e.at, id: e.id });
  }
  const liveDesc = sendableDescriptor("imessage", "iMessage", [chat], {
    ...liveImsg.reads,
    hasLiveOnlyChatName: true,
  });
  return { indexed: [base], liveDesc, liveEvents };
};

const withDeletions = async (
  refs: readonly string[],
  run: () => Promise<void>
): Promise<void> => {
  await mkdir(dirname(CORRECTIONS), { recursive: true });
  await writeFile(
    CORRECTIONS,
    `${JSON.stringify({
      at: "2026-12-06T00:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "remove messages",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    })}\n`
  );
  try {
    await run();
  } finally {
    await rm(CORRECTIONS, { force: true });
  }
};

describe("titled chat same-day indexed cutoff (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("enforces exclusive same-day before cutoff for before, exact, and after timestamps", async () => {
    const all = makeSameDayCutoffEvents();
    await withIndexed(
      all,
      async () => {
        const page =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Harbor Stable" },
            { whatsapp: sourceOver(all) },
            []
          )) ?? "";
        expect(page).toContain(
          '(matched chat: whatsapp !wa-before "Harbor Stable", last 2026-12-09)'
        );
        expect(page).toContain("[id wa-bef-1]");
        expect(page).not.toContain("!wa-exact");
        expect(page).not.toContain("!wa-future-day");
        expect(page).toContain(
          '(matched chat: whatsapp !wa-prior-day "Harbor Stable", last 2026-12-05)'
        );
        expect(page).toContain("[id wa-pri-1]");
        expect(page).not.toContain("[id wa-pri-2]");
      },
      AFTER_DEC9_ISO
    );
  });

  it("resolves historical titles across renames before and after cutoff with live messaging enabled", async () => {
    const all = makeRenamedCutoffEvents();
    const liveWa = makeRenamedLiveDesc(all);
    const sources = { whatsapp: sourceOver(all) };
    await withIndexed(
      all,
      async () => {
        const newPage =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "New Harbor" },
            sources,
            [liveWa]
          )) ?? "";
        expect(newPage).toContain(
          '(matched chat: whatsapp !wa-renamed-before "New Harbor", last 2026-12-09'
        );
        expect(newPage).not.toContain("!wa-renamed-after");
        const oldQuayPage =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Old Quay" },
            sources,
            [liveWa]
          )) ?? "";
        expect(oldQuayPage).toContain(
          '(matched chat: whatsapp !wa-renamed-after "Old Quay", last 2026-12-05'
        );
      },
      AFTER_DEC9_ISO
    );
  });
});

describe("titled chat live discovery honors owner deletions (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("hides fully deleted unindexed chats and walks back to the newest surviving message metadata", async () => {
    const { events, liveDesc } = makeDeletedLiveFixture();
    const sources = { messenger: sourceOver(events) };
    await withIndexed([], async () => {
      await withDeletions(
        ["msg:messenger|m-del-all", "msg:messenger|m-del-latest"],
        async () => {
          const stablePage =
            (await readChatsPage({ who: "Harbor Stable" }, sources, [
              liveDesc,
            ])) ?? "";
          expect(stablePage).not.toContain("!msgr-del-all");
          expect(stablePage).toContain(
            '(matched chat: messenger !msgr-del-latest "Harbor Stable", last 2026-05-14'
          );
          expect(stablePage).toContain("[id m-surv-1]");
          const deletedTitlePage =
            (await readChatsPage({ who: "Deleted Harbor" }, sources, [
              liveDesc,
            ])) ?? "";
          expect(deletedTitlePage).not.toContain("!msgr-del-latest");
        }
      );
    });
  });
});

describe("titled chat tied-timestamp and sticker-gap live pagination (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("pages past tied timestamps in unindexed live chats so older messages remain reachable", async () => {
    const { events, liveDesc } = makeTiedUnindexedFixture();
    const sources = { messenger: sourceOver(events) };
    await withIndexed([], async () => {
      const firstPage =
        (await readChatsPage({ who: "Harbor Stable" }, sources, [liveDesc])) ??
        "";
      const cursor = BEFORE_CURSOR_RE.exec(firstPage)?.groups?.cursor;
      expect(cursor).toBe("2026-05-14T10:00:00.000Z");
      const secondPage =
        (await readChatsPage(
          { before: cursor, who: "Harbor Stable" },
          sources,
          [liveDesc]
        )) ?? "";
      expect(secondPage).toContain("[id tie-older]");
    });
  });

  it("walks past stickers behind a post-cutoff message to recover title and real source events", async () => {
    const { events, liveDesc } = makeStickerGapFixture();
    await withIndexed(
      [],
      async () => {
        const page =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Harbor Stable" },
            { messenger: sourceOver(events) },
            [liveDesc]
          )) ?? "";
        expect(page).toContain("[id ms-real-old]");
      },
      AFTER_DEC9_ISO
    );
  });
});

describe("titled chat iMessage live-only cutoff titles (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("suppresses backfilled post-rename iMessage titles across cutoff and falls back to chat id on explicit chat reads", async () => {
    const { liveDesc, liveEvents } = makeImessageRenameFixture();
    const sources = { imessage: sourceOver(liveEvents) };
    await withIndexed(
      liveEvents.slice(0, 1),
      async () => {
        const futurePage =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Future iMsg" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(futurePage).not.toContain("imsg-grp-1");
        const byChat =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", chat: "imsg-grp-1" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(byChat).toContain("## imsg-grp-1 (imessage, chat imsg-grp-1)");
        expect(byChat).toContain("[id im-1]");
        expect(byChat).not.toContain("Future iMsg");
      },
      AFTER_DEC9_ISO
    );
  });
});

const makeImessageAdvancingFixture = (): {
  event: SourceEvent;
  liveDesc: Descriptor;
} => {
  const event = imsgMsg(
    "im-live-1",
    "imsg-live-only",
    "Harbor iMsg",
    "2026-05-14T10:00:00.000Z"
  );
  const liveImsg = fakeMessaging([
    { chat: "imsg-live-only", members: ["u1"], name: "Harbor iMsg" },
  ]);
  liveImsg.add("imsg-live-only", { at: event.at, id: event.id });
  const clockStepMs = 50;
  return {
    event,
    liveDesc: sendableDescriptor("imessage", "iMessage", ["imsg-live-only"], {
      ...liveImsg.reads,
      chatList: (
        since: Date,
        before?: Date,
        options?: { chats?: string[]; only?: true }
      ): ReturnType<NonNullable<Descriptor["messaging"]>["chatList"]> => {
        setSystemTime(new Date(Date.parse(NOW_ISO) + clockStepMs));
        return liveImsg.reads.chatList(since, before, options);
      },
      hasLiveOnlyChatName: true,
    }),
  };
};

describe("titled chat iMessage quiet rename and live advancing clock (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("suppresses future iMessage rename across cutoff even when no message arrived after the rename", async () => {
    const { indexed, liveDesc, liveEvents } = makeImessageRenameFixture(false);
    const sources = { imessage: sourceOver(liveEvents) };
    await withIndexed(
      indexed,
      async () => {
        const futurePage =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Future iMsg" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(futurePage).not.toContain("imsg-quiet");
        const byChat =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", chat: "imsg-quiet" },
            sources,
            [liveDesc]
          )) ?? "";
        expect(byChat).toContain("## imsg-quiet (imessage, chat imsg-quiet)");
        expect(byChat).not.toContain("Future iMsg");
      },
      AFTER_DEC9_ISO
    );
  });

  it("keeps live unindexed iMessage titles on ordinary searches when the clock advances during discovery", async () => {
    const { event, liveDesc } = makeImessageAdvancingFixture();
    await withIndexed([], async () => {
      const page =
        (await readChatsPage(
          { who: "Harbor iMsg" },
          { imessage: sourceOver([event]) },
          [liveDesc]
        )) ?? "";
      expect(page).toContain('imessage imsg-live-only "Harbor iMsg"');
      expect(page).toContain("[id im-live-1]");
    });
  });
});

describe("titled chat mixed indexed/live renames (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("supersedes a stale indexed title with a newer unindexed live rename", async () => {
    const indexedMsg = msgrMsg(
      "ms-rn-1",
      "!msgr-rn",
      "Old Harbor",
      "2026-05-14T10:00:00.000Z"
    );
    const liveRenamed = msgrMsg(
      "ms-rn-2",
      "!msgr-rn",
      "New Harbor",
      "2026-05-15T10:00:00.000Z"
    );
    const liveMsgr = fakeMessaging([
      { chat: "!msgr-rn", members: ["u1"], name: "New Harbor" },
    ]);
    liveMsgr.add("!msgr-rn", { at: indexedMsg.at, id: indexedMsg.id });
    liveMsgr.add("!msgr-rn", { at: liveRenamed.at, id: liveRenamed.id });
    const liveDesc = msgrDesc(["!msgr-rn"], liveMsgr.reads);
    const sources = { messenger: sourceOver([indexedMsg, liveRenamed]) };
    await withIndexed([indexedMsg], async () => {
      const oldPage =
        (await readChatsPage({ who: "Old Harbor" }, sources, [liveDesc])) ?? "";
      expect(oldPage).not.toContain("!msgr-rn");
      const newPage =
        (await readChatsPage({ who: "New Harbor" }, sources, [liveDesc])) ?? "";
      expect(newPage).toContain(
        'messenger !msgr-rn "New Harbor", last 2026-05-15'
      );
      expect(newPage).toContain("[id ms-rn-1]");
      expect(newPage).toContain("[id ms-rn-2]");
    });
  });
});

describe("titled chat partially indexed days (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("reads same-day unindexed live messages outside a partially indexed unit span", async () => {
    const indexedMsg = msgrMsg(
      "ms-idx-1",
      "!msgr-partial",
      "Harbor Stable",
      "2026-05-14T10:00:00.000Z"
    );
    const liveLateMsg = msgrMsg(
      "ms-late-1",
      "!msgr-partial",
      "Harbor Stable",
      "2026-05-14T14:00:00.000Z"
    );
    const liveMsgr = fakeMessaging([
      { chat: "!msgr-partial", members: ["u1"], name: "Harbor Stable" },
    ]);
    liveMsgr.add("!msgr-partial", { at: indexedMsg.at, id: indexedMsg.id });
    liveMsgr.add("!msgr-partial", { at: liveLateMsg.at, id: liveLateMsg.id });
    const liveDesc = msgrDesc(["!msgr-partial"], liveMsgr.reads);
    await withIndexed([indexedMsg], async () => {
      const page =
        (await readChatsPage(
          { who: "Harbor Stable" },
          { messenger: sourceOver([indexedMsg, liveLateMsg]) },
          [liveDesc]
        )) ?? "";
      expect(page).toContain("[id ms-idx-1]");
      expect(page).toContain("[id ms-late-1]");
    });
  });
});

describe("titled chat live discovery failure isolation (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("keeps healthy matches when one chat cutoff probe throws and reports the failed source", async () => {
    const { events, liveDesc } = makePartialProbeFailureFixture();
    await withIndexed(
      [],
      async () => {
        const page =
          (await readChatsPage(
            { before: "2026-12-09T12:00:00.000Z", who: "Harbor Stable" },
            { messenger: sourceOver(events) },
            [liveDesc]
          )) ?? "";
        expect(page).toContain("matched chat: messenger !msgr-ok");
        expect(page).toContain("[id ms-ok-1]");
        expect(page).toContain("(could not read: messenger)");
      },
      AFTER_DEC9_ISO
    );
  });

  it("reports unread source when live chatList throws instead of looking like an empty list", async () => {
    const liveMsgr = fakeMessaging([]);
    const failingDesc = sendableDescriptor("messenger", "Messenger", [], {
      ...liveMsgr.reads,
      chatList: (): ReturnType<
        NonNullable<Descriptor["messaging"]>["chatList"]
      > => {
        throw new Error("bridge offline");
      },
    });
    await withIndexed([], async () => {
      const page =
        (await readChatsPage(
          { who: "Harbor Stable" },
          { messenger: sourceOver([]) },
          [failingDesc]
        )) ?? "";
      expect(page).toContain("(could not read: messenger)");
    });
  });
});
