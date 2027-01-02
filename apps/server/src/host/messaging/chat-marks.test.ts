import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import { rowsOf } from "../../core/jsonl";
import { listNotificationSounds } from "../../core/notification-sounds";
import { SECRETS, writeSecret } from "../../core/secret";
import { ChatMarksFile, HIDDEN_MAX } from "../../records/chat-mark";
import { OwnerChange } from "../../records/owner-change";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import { fakeMessaging } from "../../test-data/messaging-fake";
import type { ChatCursor, ReadThrough } from "../../wire/chat-message";
import { NO_NETWORK_MARKS } from "../../wire/chat-message";
import { OWNER_CHANGES } from "../health/owner-changes";
import { chatFiltersOf } from "./chat-filter-change";
import type { ChatMarksBy } from "./chat-marks";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  ChatMarksChange,
  changeLocalChatState,
  chatNotifyOf,
  chatSoundOf,
  foldedMarksOf,
  MARKED_CHATS_MAX,
  messageNotifyOf,
  readChatMarks,
  readChatReadThrough,
} from "./chat-marks";

// chat-marks-one-writer (D8): Life-only chat marks, one writer under one lock. Made-up chats and people.

const BEN = "chat:whatsapp|33600000001@s.whatsapp.net";
const ANA = "chat:whatsapp|33600000002@s.whatsapp.net";
const MAI = "chat:line|!mai:life.local";
const CAI = "chat:whatsapp|33600000003@s.whatsapp.net";
const LID = "chat:whatsapp|9000@lid";
const PHONE = { clientId: "phone-client" };
const CLAUDE = { clientId: "claude-client" };

/** The network's own read through per chat key, set by each test. */
let network = new Map<string, ChatCursor>();
/** A fake source: every message `m<n>` exists at minute n; a `@lid` folds to Ben's phone JID. */
/** How many times a source read its chat key rule (its lid map), counted per test. */
let keyRuleReads = 0;
const baseReads = fakeMessaging([]).reads;
const fake: MessagingReads = {
  ...baseReads,
  page: (_chat: string, at: { around?: string }) => {
    const id = at.around;
    const n = id === undefined ? Number.NaN : Number(id.slice(1));
    return id !== undefined && Number.isFinite(n)
      ? [
          {
            at: atMinute(n),
            call: null,
            chat: _chat,
            deleted: null,
            delivery: null,
            edited: null,
            files: [],
            fromMe: false,
            id,
            kind: "text",
            link: null,
            reactions: [],
            replyTo: null,
            sender: "other",
            senderName: null,
            sticker: null,
            text: "",
          },
        ]
      : [];
  },
  readChatKeyOf: () => {
    keyRuleReads += 1;
    return (key: string) =>
      key === "9000@lid" ? "33600000001@s.whatsapp.net" : key;
  },
  readThrough: (chats: string[]) =>
    new Map(
      chats.flatMap((c): [string, ReadThrough][] => {
        const mine = network.get(c);
        return mine
          ? [
              [
                c,
                {
                  delivered: null,
                  mine,
                  network: NO_NETWORK_MARKS,
                  theirs: null,
                  unread: 0,
                },
              ],
            ]
          : [];
      })
    ),
};
const messagingOf = () => fake;
const atMinute = (n: number) =>
  new Date(Date.UTC(2026, 11, 9, 10, n)).toISOString();

const change = (
  c: Parameters<typeof changeLocalChatState>[0],
  by: ChatMarksBy = PHONE
) => changeLocalChatState(c, by, messagingOf);
const marksFile = (): ChatMarksFile =>
  ChatMarksFile.parse(JSON.parse(readFileSync(CHAT_MARKS, "utf8")));

let keptOauth: Buffer | null = null;
beforeEach(() => {
  network = new Map();
  keyRuleReads = 0;
  keptOauth = existsSync(SECRETS.oauth) ? readFileSync(SECRETS.oauth) : null;
  writeSecret(
    "oauth",
    JSON.stringify({
      clients: {
        "claude-client": { name: "Claude", redirects: [] },
        "phone-client": { name: "Life for iPhone", redirects: [] },
      },
      refresh: {},
    })
  );
});
afterEach(() => {
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
  if (keptOauth) {
    writeSecret("oauth", keptOauth.toString());
  } else {
    rmSync(SECRETS.oauth, { force: true });
  }
});

test("exactly one scope; hide and unhide take one chat; a person or a network takes only notify", async () => {
  await expect(change({ notify: "off" })).rejects.toThrow("exactly one");
  await expect(
    change({ chats: [{ chat: BEN }], notify: "off", person: "person:ben" })
  ).rejects.toThrow("exactly one");
  await expect(
    change({
      chats: [{ chat: BEN }, { chat: ANA }],
      hide: ["msg:whatsapp|m1"],
    })
  ).rejects.toThrow("exactly one chat");
  await expect(
    change({ archived: true, person: "person:ben-carter" })
  ).rejects.toThrow("Marks are per chat");
  await change({ notify: "off", person: "person:ben-carter" });
  await change({ notify: "quiet", source: "line" });
  expect(readChatMarks().people).toEqual({
    "person:ben-carter": { notify: "off" },
  });
  expect(readChatMarks().sources).toEqual({ line: { notify: "quiet" } });
});

test("notify-settings-scoped: notify null puts a chat, a person or a network back on the default, one log line each", async () => {
  await change({ chats: [{ chat: BEN }], notify: "off" });
  await change({ notify: "off", person: "person:ben-carter" });
  await change({ notify: "quiet", source: "line" });
  await change({ chats: [{ chat: BEN }], notify: null });
  await change({ notify: null, person: "person:ben-carter" });
  await change({ notify: null, source: "line" });
  const now = readChatMarks();
  expect([now.chats[BEN], now.people, now.sources]).toEqual([
    undefined,
    {},
    {},
  ]);
  expect(chatNotifyOf(now, BEN, "person:ben-carter", "whatsapp")).toBe("on");
  expect(
    rowsOf(OWNER_CHANGES, OwnerChange)
      .slice(-3)
      .map((c) => [c.ref, c.what])
  ).toEqual([
    [BEN, "notify set to default"],
    ["person:ben-carter", "notify set to default"],
    ["line", "notify set to default"],
  ]);
});

test("several chats are one write: one seq, one changed entry each; pinned 1 over three pins 1, 2, 3 and moves the old first to 4", async () => {
  await change({ chats: [{ chat: MAI }], pinned: 1 });
  const answer = await change({
    chats: [{ chat: BEN }, { chat: ANA }, { chat: CAI }],
    pinned: 1,
  });
  const file = marksFile();
  expect(file.seq).toBe(2);
  expect(file.changed).toEqual([
    { scope: MAI, seq: 1 },
    { scope: BEN, seq: 2 },
    { scope: ANA, seq: 2 },
    { scope: CAI, seq: 2 },
  ]);
  expect(answer.marks.map((m) => [m.scope, m.pinned])).toEqual([
    [BEN, 1],
    [ANA, 2],
    [CAI, 3],
  ]);
  expect(file.chats[MAI]?.pinned).toBe(4);
  // A refusal of any chat writes nothing.
  await expect(
    change({ archived: true, chats: [{ chat: ANA }, { chat: "chat:nope" }] })
  ).rejects.toThrow();
  expect(marksFile().seq).toBe(2);
});

test("pinned is an order: a third pinned at 1 moves the others down, unpinning closes the gap", async () => {
  await change({ chats: [{ chat: BEN }], pinned: 1 });
  await change({ chats: [{ chat: ANA }], pinned: 1 });
  await change({ chats: [{ chat: MAI }], pinned: 1 });
  const order = () =>
    Object.entries(marksFile().chats)
      .flatMap(([ref, m]) =>
        m.pinned === undefined ? [] : ([[ref, m.pinned]] as const)
      )
      .sort((a, b) => a[1] - b[1])
      .map(([ref, pinned]) => `${pinned} ${ref}`);
  expect(order()).toEqual([`1 ${MAI}`, `2 ${ANA}`, `3 ${BEN}`]);
  await change({ chats: [{ chat: ANA }], pinned: null });
  expect(order()).toEqual([`1 ${MAI}`, `2 ${BEN}`]);
});

test("mutedUntil: a past instant reads as unmuted, always never lapses, null unmutes", async () => {
  await change({
    chats: [{ chat: BEN }],
    mutedUntil: "2020-01-01T00:00:00.000Z",
    notify: "quiet",
  });
  await change({ chats: [{ chat: ANA }], mutedUntil: "always" });
  const now = readChatMarks();
  expect(now.chats[BEN]).toEqual({ notify: "quiet" });
  expect(now.chats[ANA]).toEqual({ mutedUntil: "always" });
  await change({ chats: [{ chat: ANA }], mutedUntil: null });
  expect(readChatMarks().chats[ANA]).toBeUndefined();
});

test("hide past 500 in one chat is refused with words; unhide removes, with no owner change", async () => {
  const ids = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => `msg:whatsapp|m${from + i}`);
  await change({ chats: [{ chat: BEN }], hide: ids(0, 500) });
  await expect(
    change({ chats: [{ chat: BEN }], hide: ids(500, 1) })
  ).rejects.toThrow("at most 500");
  await change({ chats: [{ chat: BEN }], unhide: ids(0, 2) });
  expect(marksFile().chats[BEN]?.hidden).toHaveLength(498);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).map((c) => c.what)).toEqual([
    "hid 500 message(s)",
  ]);
});

test("a 4,001st marked chat is refused and nothing is written; read on open there still works", async () => {
  const chats = Object.fromEntries(
    Array.from({ length: MARKED_CHATS_MAX }, (_, i) => [
      `chat:line|!r${i}:life.local`,
      { archived: true },
    ])
  );
  await Bun.write(
    CHAT_MARKS,
    JSON.stringify({ changed: [], chats, people: {}, seq: 7, sources: {} })
  );
  await expect(
    change({ archived: true, chats: [{ chat: MAI }] })
  ).rejects.toThrow("too many chats marked");
  expect(marksFile().seq).toBe(7);
  // An already marked chat still changes.
  await change({ chats: [{ chat: "chat:line|!r0:life.local" }], pinned: 1 });
  await change({
    chats: [{ chat: MAI, readInLifeThrough: "msg:line|m3" }],
  });
  expect(readChatReadThrough(messagingOf).chats[MAI]).toEqual({
    at: atMinute(3),
    id: "m3",
  });
});

test("read-through: at or behind the network's own drops the entry, past it keeps it; it never touches chat-marks.json", async () => {
  network.set("!mai:life.local", { at: atMinute(5), id: "m5" });
  await change({ chats: [{ chat: MAI, readInLifeThrough: "msg:line|m4" }] });
  expect(readChatReadThrough(messagingOf).chats).toEqual({});
  await change({ chats: [{ chat: MAI, readInLifeThrough: "msg:line|m9" }] });
  expect(readChatReadThrough(messagingOf).chats[MAI]?.id).toBe("m9");
  expect(existsSync(CHAT_MARKS)).toBe(false);
  // The network catches up: another source leaves it alone, a write in its own source prunes it.
  network.set("!mai:life.local", { at: atMinute(9), id: "m9" });
  await change({
    chats: [{ chat: BEN, readInLifeThrough: "msg:whatsapp|m2" }],
  });
  expect(Object.keys(readChatReadThrough(messagingOf).chats).sort()).toEqual(
    [BEN, MAI].sort()
  );
  await change({ chats: [{ chat: MAI, readInLifeThrough: "msg:line|m9" }] });
  expect(Object.keys(readChatReadThrough(messagingOf).chats)).toEqual([BEN]);
  expect(rowsOf(OWNER_CHANGES, OwnerChange)).toEqual([]);
});

test("an unreadable network keeps its read-through entries and blocks no read elsewhere; both files land together", async () => {
  await change({
    chats: [{ chat: MAI, readInLifeThrough: "msg:line|m1" }],
    markedUnread: true,
  });
  const lineDown = (source: string) =>
    source === "line"
      ? ({
          ...fake,
          readThrough: () => {
            throw new Error("line store unreadable");
          },
        } as MessagingReads)
      : fake;
  await changeLocalChatState(
    {
      chats: [{ chat: MAI, readInLifeThrough: "msg:line|m2" }],
      markedUnread: false,
    },
    PHONE,
    lineDown
  );
  expect(marksFile().chats[MAI]).toBeUndefined();
  expect(readChatReadThrough(lineDown).chats[MAI]?.id).toBe("m2");
  await changeLocalChatState(
    { chats: [{ chat: BEN, readInLifeThrough: "msg:whatsapp|m3" }] },
    PHONE,
    lineDown
  );
  expect(Object.keys(readChatReadThrough(lineDown).chats).sort()).toEqual(
    [BEN, MAI].sort()
  );
});

test("each mark is one owner change naming the app's OAuth client; a read clearing marked unread is none", async () => {
  await change({ chats: [{ chat: BEN }], pinned: 1 }, CLAUDE);
  await change({ chats: [{ chat: BEN }], mutedUntil: "always" });
  await change({ archived: true, chats: [{ chat: BEN }] });
  await change({ chats: [{ chat: BEN }], markedUnread: true });
  await change({ chats: [{ chat: BEN }], hide: ["msg:whatsapp|m1"] });
  await change({ chats: [{ chat: BEN }], notify: "off" });
  await change(
    { chats: [{ chat: ANA }], pinned: 2 },
    { clientId: "forgotten-client" }
  );
  await change({
    chats: [{ chat: BEN, readInLifeThrough: "msg:whatsapp|m3" }],
    markedUnread: false,
  });
  expect(
    rowsOf(OWNER_CHANGES, OwnerChange).map((c) => [
      c.act,
      c.allowedBy,
      c.ref,
      c.what,
    ])
  ).toEqual([
    ["chat-marks", "his tap in Claude", BEN, "pinned at 1"],
    ["chat-marks", "his tap in Life for iPhone", BEN, "muted until unmuted"],
    ["chat-marks", "his tap in Life for iPhone", BEN, "archived"],
    ["chat-marks", "his tap in Life for iPhone", BEN, "marked unread"],
    ["chat-marks", "his tap in Life for iPhone", BEN, "hid 1 message(s)"],
    ["chat-marks", "his tap in Life for iPhone", BEN, "notify set to off"],
    ["chat-marks", "his tap in the app forgotten-client", ANA, "pinned at 2"],
  ]);
  expect(marksFile().chats[BEN]?.markedUnread).toBeUndefined();
  expect(marksFile().seq).toBe(8);
});

// chat-marks-his-words (owner, 9 Dec 2026): Ask Life's and the terminal's doors write through the same writer, his
// words the line's `allowedBy`, the door its `from`; his tap's line names its app as before.
test("chat-marks-his-words: a change on his words records them and its door; his tap records the app", async () => {
  await change(
    { notify: "quiet", person: "person:ana" },
    {
      from: "typed",
      said: "Make Ana quiet in Life",
    }
  );
  await change({ notify: "off", source: "line" });
  expect(
    rowsOf(OWNER_CHANGES, OwnerChange).map((c) => [
      c.allowedBy,
      c.from,
      c.ref,
      c.what,
    ])
  ).toEqual([
    ["Make Ana quiet in Life", "typed", "person:ana", "notify set to quiet"],
    ["his tap in Life for iPhone", "tap", "line", "notify set to off"],
  ]);
  expect(readChatMarks(new Date(), messagingOf).people["person:ana"]).toEqual({
    notify: "quiet",
  });
});

test("each write raises seq and keeps at most 200 changed entries", async () => {
  for (const i of Array.from({ length: 205 }, (_, n) => n)) {
    await change({ chats: [{ chat: BEN }], notify: i % 2 ? "on" : "off" });
  }
  const file = marksFile();
  expect(file.seq).toBe(205);
  expect(file.changed).toHaveLength(200);
  expect(file.changed[0]).toEqual({ scope: BEN, seq: 6 });
});

/** The same source before its @lid map knew Ben's phone JID: the @lid is its own key. */
const beforeLidMap = () => ({
  ...fake,
  readChatKeyOf: () => (key: string) => key,
});

test("stored keys fold through readChatKeyOf at read: marks under a @lid apply to its phone-JID chat", async () => {
  await changeLocalChatState(
    { chats: [{ chat: LID }], markedUnread: true, pinned: 2 },
    PHONE,
    beforeLidMap
  );
  await change({ chats: [{ chat: BEN }], pinned: 1 });
  expect(readChatMarks(new Date(), messagingOf).chats).toEqual({
    [BEN]: { markedUnread: true, pinned: 1 },
  });
});

test("whatsapp-lid-key-drift: marks stored under a @lid are undone through the phone-JID ref", async () => {
  await changeLocalChatState(
    {
      archived: true,
      chats: [{ chat: LID }],
      markedUnread: true,
      mutedUntil: "always",
      pinned: 1,
    },
    PHONE,
    beforeLidMap
  );
  await changeLocalChatState(
    { chats: [{ chat: LID }], hide: ["msg:whatsapp|m1"] },
    PHONE,
    beforeLidMap
  );
  await change({ chats: [{ chat: ANA }], pinned: 1 });
  await change({
    archived: false,
    chats: [{ chat: BEN }],
    markedUnread: false,
    mutedUntil: null,
    pinned: null,
  });
  await change({ chats: [{ chat: BEN }], unhide: ["msg:whatsapp|m1"] });
  // Unarchived stays as his word (it beats the kinds archived automatically), on the phone-JID key alone.
  expect(readChatMarks(new Date(), messagingOf).chats).toEqual({
    [ANA]: { pinned: 1 },
    [BEN]: { archived: false },
  });
  expect(new Set(Object.keys(marksFile().chats))).toStrictEqual(
    new Set([ANA, BEN])
  );
});

test("two concurrent changes both land", async () => {
  await Promise.all([
    change({ archived: true, chats: [{ chat: BEN }] }),
    change({ chats: [{ chat: ANA }], notify: "quiet" }),
  ]);
  expect(marksFile().seq).toBe(2);
  expect(Object.keys(marksFile().chats).sort()).toEqual([BEN, ANA].sort());
});

// Regression case chat-marks-fold-hidden-max: two stored keys of one chat, each near the ceiling, never fold past it.
test("stored keys that fold to one chat keep its hidden messages within HIDDEN_MAX, so the file stays readable and unhide works", async () => {
  const ids = (from: number) =>
    Array.from({ length: 300 }, (_, i) => `msg:whatsapp|h${from + i}`);
  await changeLocalChatState(
    { chats: [{ chat: LID }], hide: ids(0) },
    PHONE,
    beforeLidMap
  );
  await changeLocalChatState(
    { chats: [{ chat: BEN }], hide: ids(300) },
    PHONE,
    beforeLidMap
  );
  await change({ chats: [{ chat: BEN }], pinned: 1 });
  expect(marksFile().chats[BEN]?.hidden).toHaveLength(HIDDEN_MAX);
  expect(
    readChatMarks(new Date(), messagingOf).chats[BEN]?.hidden
  ).toHaveLength(HIDDEN_MAX);
  await change({ chats: [{ chat: BEN }], unhide: ids(300) });
  expect(marksFile().chats[BEN]?.hidden).toHaveLength(HIDDEN_MAX - 300);
});

test("a read or a change reads each source's chat key rule once, however many chats are marked", async () => {
  const chats = Array.from({ length: 50 }, (_, i) => ({
    chat: `chat:whatsapp|3361000${String(i).padStart(4, "0")}@s.whatsapp.net`,
  }));
  await change({ archived: true, chats });
  keyRuleReads = 0;
  readChatMarks(new Date(), messagingOf);
  expect(keyRuleReads).toBe(1);
  keyRuleReads = 0;
  await change({
    chats: [{ chat: LID, readInLifeThrough: "msg:whatsapp|m3" }, ...chats],
    markedUnread: true,
  });
  expect(keyRuleReads).toBe(1);
});

// chat-filters: his filters are one more Life-only change, at list scope, in the same file and through the same writer.
describe("chat-filters: his changes", (): void => {
  const linesOf = (): string[][] =>
    rowsOf(OWNER_CHANGES, OwnerChange).map((c) => [c.ref, c.what]);

  test("a fresh Life has the ads filter on; he adds, rewords, turns off and removes, one line each", async (): Promise<void> => {
    expect(chatFiltersOf(readChatMarks(new Date(), messagingOf))).toEqual([
      { id: "cf_ads", on: true, words: "Ads, promotions and marketing" },
    ]);
    const added = await change({ filter: { words: "Football groups" } });
    expect(added.marks[0]).toMatchObject({
      filters: [
        { id: "cf_ads", on: true },
        { on: true, words: "Football groups" },
      ],
      scope: "list",
    });
    expect(marksFile().changed).toStrictEqual([{ scope: "list", seq: 1 }]);
    const id = marksFile().filters?.[1]?.id;
    await change({ filter: { id, words: "Football and padel groups" } });
    await change({ filter: { id: "cf_ads", on: false } });
    // The same again changes nothing: no write, no line.
    await change({ filter: { id: "cf_ads", on: false } });
    expect(marksFile().seq).toBe(3);
    await change({ filter: { id, remove: true } });
    await change({ filter: { id: "cf_ads", remove: true } });
    // Removed all: none, never the default again.
    expect(chatFiltersOf(marksFile())).toStrictEqual([]);
    expect(linesOf()).toStrictEqual([
      ["list", 'added the chat filter "Football groups"'],
      [
        "list",
        'chat filter "Football groups" reworded to "Football and padel groups"',
      ],
      ["list", 'chat filter "Ads, promotions and marketing" turned off'],
      ["list", 'removed the chat filter "Football and padel groups"'],
      ["list", 'removed the chat filter "Ads, promotions and marketing"'],
    ]);
  });

  test.each([
    [{ filter: { words: "x" }, source: "whatsapp" as const }, "exactly one"],
    [{ chats: [{ chat: BEN }], filter: { words: "x" } }, "exactly one"],
    [{ archived: true, filter: { words: "x" } }, "filter takes no other"],
    [{ filter: {} }, "needs its words"],
    [{ filter: { on: false } }, "needs its words"],
    [{ filter: { id: "cf_none", on: false } }, 'no chat filter "cf_none"'],
    [{ filter: { id: "cf_ads" } }, "say the filter's words, on or remove"],
    [
      { filter: { id: "cf_ads", on: false, remove: true as const } },
      "remove takes no other field",
    ],
    [
      { filter: { words: "ads, PROMOTIONS and marketing" } },
      "another filter already says that",
    ],
  ])("%j is refused, nothing written", async (c, why): Promise<void> => {
    await expect(change(c)).rejects.toThrow(why);
    expect(await Bun.file(CHAT_MARKS).exists()).toBe(false);
  });

  test("an eleventh filter, empty words and words past the cap are refused", async (): Promise<void> => {
    for (let i = 0; i < 9; i += 1) {
      await change({ filter: { words: `Kind ${i}` } });
    }
    await expect(change({ filter: { words: "One more" } })).rejects.toThrow(
      "10 filters at most"
    );
    const parses = (words: string): boolean =>
      ChatMarksChange.safeParse({ filter: { words } }).success;
    expect(parses("   ")).toBe(false);
    expect(parses("x".repeat(301))).toBe(false);
    expect(parses("x".repeat(300))).toBe(true);
  });
});

describe("chat-filters: his own mark", (): void => {
  test("unarchive keeps archived false, and several chats fold to archived only when every one is", async (): Promise<void> => {
    await change({ archived: true, chats: [{ chat: BEN }] });
    await change({ archived: false, chats: [{ chat: BEN }] });
    expect(marksFile().chats[BEN]).toStrictEqual({ archived: false });
    expect(
      foldedMarksOf([{ archived: true }, { archived: true }])
    ).toStrictEqual({ archived: true });
    expect(
      foldedMarksOf([{ archived: true }, { archived: false }])
    ).toStrictEqual({ archived: false });
    expect(foldedMarksOf([{ archived: true }, {}])).toStrictEqual({});
  });
});

test("a change that leaves every mark as it was says so: no write receipt for it", async () => {
  expect((await change({ chats: [{ chat: MAI }], pinned: 1 })).changed).toBe(
    true
  );
  expect((await change({ chats: [{ chat: MAI }], pinned: 1 })).changed).toBe(
    false
  );
});

test("messageNotifyOf: mute > chat > 1:1 person > groupDefault > on, and network draft level never silences messages", () => {
  const marks = {
    chats: {
      [BEN]: { notify: "quiet" as const },
      [MAI]: { mutedUntil: "always" as const, notify: "on" as const },
    },
    people: {
      "person:ana": { notify: "off" as const },
      "person:ben-carter": { notify: "on" as const },
    },
    sources: { whatsapp: { notify: "off" as const } },
  };
  // Mute beats explicit chat notify.
  expect(messageNotifyOf(marks, MAI, "person:mai", false, "all")).toBe("off");
  // Explicit chat notify beats person notify.
  expect(messageNotifyOf(marks, BEN, "person:ben-carter", false, "all")).toBe(
    "quiet"
  );
  // 1:1 person notify applies when chat has no override.
  expect(messageNotifyOf(marks, ANA, "person:ana", false, "all")).toBe("off");
  // Unset 1:1 defaults to "on" even though `sources.whatsapp.notify` (drafts) is "off".
  expect(messageNotifyOf(marks, CAI, null, false, "all")).toBe("on");
  expect(chatNotifyOf(marks, CAI, null, "whatsapp")).toBe("off");
  // Group chats ignore person notify and follow `groupDefault` unless overridden per chat.
  expect(messageNotifyOf(marks, CAI, "person:ana", true, "all")).toBe("on");
  expect(messageNotifyOf(marks, CAI, "person:ana", true, "quiet")).toBe(
    "quiet"
  );
  expect(messageNotifyOf(marks, CAI, "person:ana", true, "off")).toBe("off");
  expect(messageNotifyOf(marks, BEN, null, true, "off")).toBe("quiet");
});

describe("sounds", () => {
  const idOf = (name: string) =>
    listNotificationSounds().find((s) => s.name === name)?.id;
  const soundOf = (person: string | null = "person:ben") =>
    chatSoundOf(readChatMarks(), BEN, person, "whatsapp");

  test("the chat's own plays before its person's, before its network's", async () => {
    await change({ sound: "Drop", source: "whatsapp" });
    expect(soundOf()).toBe(idOf("Drop"));
    await change({ person: "person:ben", sound: "Glass" });
    expect(soundOf()).toBe(idOf("Glass"));
    // A group has no one person.
    expect(soundOf(null)).toBe(idOf("Drop"));
    await change({ chats: [{ chat: BEN }], sound: "default" });
    expect(soundOf()).toBe("default");
    await change({ chats: [{ chat: BEN }], sound: null });
    await change({ person: "person:ben", sound: null });
    await change({ sound: null, source: "whatsapp" });
    expect(soundOf()).toBeUndefined();
    expect(marksFile()).toMatchObject({ chats: {}, people: {}, sources: {} });
  });

  test("a sound and a level are set and cleared apart, on a network and a person", async () => {
    await change({ sound: "Drop", source: "whatsapp" });
    expect(chatNotifyOf(readChatMarks(), BEN, null, "whatsapp")).toBe("on");
    await change({ notify: "quiet", source: "whatsapp" });
    await change({ notify: null, source: "whatsapp" });
    expect(readChatMarks().sources).toEqual({
      whatsapp: { sound: idOf("Drop") },
    });
    await change({ notify: "off", source: "whatsapp" });
    await change({ sound: null, source: "whatsapp" });
    expect(readChatMarks().sources).toEqual({ whatsapp: { notify: "off" } });

    await change({ notify: "quiet", person: "person:ben" });
    await change({ person: "person:ben", sound: "Knock" });
    await change({ notify: null, person: "person:ben" });
    expect(readChatMarks().people).toEqual({
      "person:ben": { sound: idOf("Knock") },
    });
  });

  test("his words may bring a file, an app's tap may not; the action log names the sound", async () => {
    const path = `${import.meta.dir}/../../../../../assets/notification-sounds/Marimba.wav`;
    await change(
      { person: "person:ben", sound: path },
      { from: "spoken", said: "make Ben sound like a marimba" }
    );
    expect(readChatMarks().people["person:ben"]?.sound).toBe(idOf("Marimba"));
    expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)?.what).toBe(
      "sound set to Marimba"
    );
    const before = readChatMarks();
    for (const [sound, by] of [
      [path, PHONE],
      ["Trumpet", { from: "spoken", said: "a trumpet" }],
    ] as const) {
      await change({ person: "person:ben", sound }, by).then(
        () => expect.unreachable(),
        (error: unknown) => expect(String(error)).toContain("no sound")
      );
    }
    expect(marksFile()).toEqual(before);
  });

  test("a sound is no mark of a filter or a Matter", async () => {
    for (const scope of [
      { filter: { words: "ads" } },
      { hiddenInLife: true, matter: "matter_made_up" },
    ]) {
      await change({ ...scope, sound: "Drop" }).then(
        () => expect.unreachable(),
        (error: unknown) => expect(String(error)).toContain("takes")
      );
    }
  });
});
