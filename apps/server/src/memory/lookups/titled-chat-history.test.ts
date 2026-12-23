import { describe, expect, it, setSystemTime } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { DAY } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import type { ChatTakes } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import { readChatUnits } from "../people/person-units";
import { readPeople } from "../people/read-people";
import type { TitledChat } from "../people/titled-chats";
import { readChatsTitled } from "../people/titled-chats";
import { reindex } from "../search/index-writer";
import { INDEX, UNITS } from "../store/memory-paths";
import { messageUnits } from "../units/build-units";
import { PAGE } from "./chat-events";
import { readChatsPage, readTitledChatLines } from "./words";

const NOW_ISO = "2026-12-07T12:00:00.000Z";
const HOUR_MS = 3_600_000;
const OLD_DAYS_AGO = 210;
const EXTRA_OVER_PAGE = 5;
const BEFORE_CURSOR_RE = /`before` (?<cursor>[^\s)]+)/u;

const msg = (o: {
  at: string;
  chat: string;
  chatName: string;
  id: string;
  source: "messenger" | "whatsapp";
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
  run: () => Promise<void>
): Promise<void> => {
  setSystemTime(new Date(NOW_ISO));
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
  name: "messenger" | "whatsapp",
  label: string,
  heldChats: readonly string[]
): Descriptor => ({
  kind: "chat",
  label,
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

describe("titled chat full-history reads (babysit-2026-12-09-titled-chat-history)", () => {
  it("finds older titled chats beyond 7 days without from and lists every matched chat in header", async () => {
    const now = Date.parse(NOW_ISO);
    const waEvent = msg({
      at: new Date(now - 2 * DAY).toISOString(),
      chat: "!wa-stable",
      chatName: "Harbor Stable",
      id: "wa-1",
      source: "whatsapp",
      text: "Recent update",
    });
    const msgrEvent = msg({
      at: new Date(now - OLD_DAYS_AGO * DAY).toISOString(),
      chat: "!msgr-stable",
      chatName: "Harbor Stable",
      id: "ms-1",
      source: "messenger",
      text: "Earlier booking",
    });
    const sources = {
      messenger: sourceOver([msgrEvent]),
      whatsapp: sourceOver([waEvent]),
    };
    await withIndexed([waEvent, msgrEvent], async () => {
      const page =
        (await readChatsPage({ who: "Harbor Stable" }, sources)) ?? "";
      expect(page).toContain("From the first to ");
      expect(page).not.toContain("no `from`");
      expect(page).toContain("[id wa-1]");
      expect(page).toContain("[id ms-1]");
      expect(page).toContain(
        '(matched chat: whatsapp !wa-stable "Harbor Stable"'
      );
      expect(page).toContain(
        '(matched chat: messenger !msgr-stable "Harbor Stable"'
      );
      const emptyRange =
        (await readChatsPage(
          { from: "2020-01-01", to: "2020-01-02", who: "Harbor Stable" },
          sources
        )) ?? "";
      expect(emptyRange).toContain("matched chat: messenger !msgr-stable");
      expect(emptyRange).not.toContain("don't know");
    });
  });
});

describe("titled chat pagination (babysit-2026-12-09-titled-chat-history)", () => {
  it("keeps older matched chat in header when a newer chat fills a page and pages back with before", async () => {
    const now = Date.parse(NOW_ISO);
    const oldEvent = msg({
      at: new Date(now - OLD_DAYS_AGO * DAY).toISOString(),
      chat: "!msgr-stable",
      chatName: "Harbor Stable",
      id: "ms-old",
      source: "messenger",
      text: "Sendable older thread",
    });
    const busyCount = PAGE + EXTRA_OVER_PAGE;
    const busyEvents = Array.from({ length: busyCount }, (_, i) =>
      msg({
        at: new Date(now - 2 * DAY - (busyCount - i) * HOUR_MS).toISOString(),
        chat: "!wa-stable",
        chatName: "Harbor Stable",
        id: `wa-${i}`,
        source: "whatsapp",
        text: `Note ${i}`,
      })
    );
    const sources = {
      messenger: sourceOver([oldEvent]),
      whatsapp: sourceOver(busyEvents),
    };
    await withIndexed([oldEvent, ...busyEvents], async () => {
      const firstPage =
        (await readChatsPage({ who: "Harbor Stable" }, sources)) ?? "";
      expect(firstPage).toContain("matched chat: messenger !msgr-stable");
      const cursor = BEFORE_CURSOR_RE.exec(firstPage)?.groups?.cursor;
      expect(cursor).toBeDefined();
      const secondPage =
        (await readChatsPage(
          { before: cursor, who: "Harbor Stable" },
          sources
        )) ?? "";
      expect(secondPage).toContain("[id ms-old]");
    });
  });
});

describe("titled chat sendability and source isolation (babysit-2026-12-09-titled-chat-history)", () => {
  it("shows sendability per matched chat source and isolates identical keys across sources", async () => {
    const now = Date.parse(NOW_ISO);
    const waEvent = msg({
      at: new Date(now - 2 * DAY).toISOString(),
      chat: "!shared-key",
      chatName: "Harbor Stable",
      id: "same-wa",
      source: "whatsapp",
      text: "WA side",
    });
    const msEvent = msg({
      at: new Date(now - OLD_DAYS_AGO * DAY).toISOString(),
      chat: "!shared-key",
      chatName: "Harbor Stable",
      id: "same-ms",
      source: "messenger",
      text: "Messenger side",
    });
    await withIndexed([waEvent, msEvent], () => {
      const titled: TitledChat[] = readChatsTitled("Harbor Stable", [
        "whatsapp",
        "messenger",
      ]);
      expect(titled).toHaveLength(2);
      const onlyMsgrUnits = readChatUnits(
        [{ key: "!shared-key", source: "messenger" }],
        { count: 10 }
      );
      expect(onlyMsgrUnits.map((u) => u.source)).toStrictEqual(["messenger"]);
      expect(readChatUnits([], { count: 10 })).toStrictEqual([]);
      expect(readChatUnits(titled, { count: 0 })).toStrictEqual([]);
      const lines = readTitledChatLines(titled, [
        sendableDescriptor("messenger", "Messenger", ["!shared-key"]),
        sendableDescriptor("whatsapp", "WhatsApp", []),
      ]);
      expect(lines.find((l) => l.includes("messenger !shared-key"))).toContain(
        "(Messenger:"
      );
      expect(
        lines.find((l) => l.includes("whatsapp !shared-key"))
      ).not.toContain("(WhatsApp:");
      return Promise.resolve();
    });
  });
});
