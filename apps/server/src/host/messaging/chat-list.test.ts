import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { openWritable } from "../../core/sqlite";
import type { StoredDraft } from "../../memory/asks/draft";
import type { Deletions } from "../../memory/corrections/deletions";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import { chatRefOf } from "../../memory/refs/refs";
import * as sourcesModule from "../../memory/units/sources";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import { fakeMessaging, fakePeople } from "../../test-data/messaging-fake";
import { OWNER_CHANGES } from "../health/owner-changes";
import type { ChatPeople, ChatReadDeps, MessagingSource } from "./chat-fold";
import { chatFoldReader } from "./chat-fold";
import type { ChatListAnswer, ChatListRequest } from "./chat-list";
import { chatListReader, chatRowsOf } from "./chat-list";
import type { MessagingOf } from "./chat-marks";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  changeLocalChatState,
} from "./chat-marks";
import type { NetworkReach } from "./network-reach";

// The chat list fold (host/messaging/chat-list.ts): made-up chats on made-up sources, made-up people.

const NOW = Date.UTC(2026, 11, 9, 12);
const ago = (days: number, minutes = 0) =>
  new Date(NOW - days * DAY + minutes * MIN).toISOString();

const BEN = "33600000001@s.whatsapp.net";
const ANA = "33600000002@s.whatsapp.net";
const CAI = "33600000003@s.whatsapp.net";
const OLD = "33600000004@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";
const BEN_IM = "+33600000001";

let wa: ReturnType<typeof fakeMessaging>;
let im: ReturnType<typeof fakeMessaging>;
let state: {
  cards: ReturnType<ChatReadDeps["cards"]>;
  requestsForOwner: string;
  deletions: Deletions;
  handlePictures: Record<string, Record<string, string>>;
  people: ChatPeople;
  peopleStamp: string;
  peopleReads: number;
  pictures: Record<string, string>;
  reach: Record<string, NetworkReach>;
  sources: MessagingSource[];
  sync: { moved: { chat: string; source: string }[]; seq: number };
};

const source = (
  name: "whatsapp" | "imessage",
  messaging: ReturnType<typeof fakeMessaging>
): MessagingSource => ({
  label: name === "whatsapp" ? "WhatsApp" : "Messages",
  messaging: messaging.reads,
  name,
});

const deps: ChatReadDeps = {
  cards: () => state.cards,
  chatPictures: () => state.pictures,
  ownerRequestsStamp: () => state.requestsForOwner,
  deletions: () => state.deletions,
  fileTexts: () => new Map(),
  handlePictures: () => state.handlePictures,
  now: () => new Date(NOW),
  people: () => {
    state.peopleReads += 1;
    return Promise.resolve(state.people);
  },
  peopleStamp: () => state.peopleStamp,
  sources: () => state.sources,
  sync: (after, names) => ({
    moved: after >= state.sync.seq ? [] : state.sync.moved,
    reach: new Map(
      names.map((n) => [n, state.reach[n] ?? { state: "unknown" }])
    ),
    seq: state.sync.seq,
  }),
};

const messagingOf: MessagingOf = (name) =>
  state.sources.find((s) => s.name === name)?.messaging;

beforeEach(() => {
  wa = fakeMessaging([
    { chat: BEN, members: ["+33600000001"] },
    { chat: ANA, members: ["+33600000002"] },
    { chat: CAI, members: ["+33600000003"] },
    { chat: OLD, members: ["+33600000004"] },
    {
      chat: GROUP,
      isGroup: true,
      members: ["+33600000001", "+33600000002", "+33600000005", "+33600000006"],
      name: "Climbing",
    },
  ]);
  im = fakeMessaging([{ chat: BEN_IM, members: [BEN_IM] }]);
  wa.add(BEN, { at: ago(0, -10), id: "b1", sender: "+33600000001" });
  wa.add(ANA, { at: ago(0, -20), id: "a1", sender: "+33600000002" });
  wa.add(CAI, { at: ago(0, -30), id: "c1", sender: "+33600000003" });
  wa.add(OLD, { at: ago(3 * 365), id: "o1", sender: "+33600000004" });
  wa.add(GROUP, { at: ago(0, -40), id: "g1", sender: "+33600000005" });
  im.add(BEN_IM, { at: ago(0, -5), id: "imessage:i1", sender: BEN_IM });
  state = {
    cards: [],
    requestsForOwner: "d0",
    deletions: NO_DELETIONS,
    handlePictures: {},
    people: fakePeople(
      {
        "+33600000001": "person:ben",
        "+33600000002": "person:ana",
        "+33600000005": "person:eve",
      },
      {
        "person:ana": { name: "Ana" },
        "person:ben": { name: "Ben", picture: "p_ben" },
        "person:eve": { name: "Eve", picture: "p_eve" },
      }
    ),
    peopleReads: 0,
    peopleStamp: "s0",
    pictures: {},
    reach: {},
    sources: [source("whatsapp", wa), source("imessage", im)],
    sync: { moved: [], seq: 0 },
  };
});
afterEach(() => {
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
});

const reader = () => {
  const fold = chatFoldReader(deps);
  const read = chatListReader(fold);
  return { fold, list: (r: ChatListRequest) => read(r, false) };
};
const mark = (c: Parameters<typeof changeLocalChatState>[0]) =>
  changeLocalChatState(c, { clientId: "phone" }, messagingOf);
const refsOf = (a: ChatListAnswer) =>
  ("chats" in a ? a.chats : []).map((r) => r.ref ?? r.person);

test("chats come newest first, a pinned chat in pin order first however old, archived ones apart and counted", async () => {
  await mark({ chats: [{ chat: chatRefOf("whatsapp", OLD) }], pinned: 1 });
  await mark({ chats: [{ chat: chatRefOf("whatsapp", CAI) }], pinned: 2 });
  await mark({ archived: true, chats: [{ chat: chatRefOf("whatsapp", ANA) }] });
  const { list } = reader();
  const answer = await list({});
  expect(refsOf(answer)).toEqual([
    chatRefOf("whatsapp", OLD),
    chatRefOf("whatsapp", CAI),
    chatRefOf("imessage", BEN_IM),
    chatRefOf("whatsapp", BEN),
    chatRefOf("whatsapp", GROUP),
  ]);
  expect("archivedCount" in answer && answer.archivedCount).toBe(1);
  expect(refsOf(await list({ archived: true }))).toEqual([
    chatRefOf("whatsapp", ANA),
  ]);
  const imessage = await list({ sources: ["imessage"] });
  expect(refsOf(imessage)).toEqual([chatRefOf("imessage", BEN_IM)]);
  // "Archived (N)" under a filter counts that filter's archived chats only.
  expect("archivedCount" in imessage && imessage.archivedCount).toBe(0);
  expect(refsOf(await list({ archived: true, sources: ["imessage"] }))).toEqual(
    []
  );
});

const openCard = (
  id: string,
  draft: StoredDraft
): SubmittedRequestForOwner => ({
  asker: "agent_service",
  at: ago(0, -1),
  context: "Reply",
  deadline: ago(-1),
  draft,
  id,
  kind: "asked",
  links: [],
  onSilence: "wait",
  options: [
    { id: "send", label: "Send", outgoing: true },
    { id: "drop", label: "Drop" },
  ],
  question: "Send this?",
  schemaVersion: OWNER_REQUESTS_VERSION,
  state: "open",
  title: "Reply",
});

test("notify-settings-scoped: each network says his notify mark on it, his signals switches and which it takes; the version moves with a switch", async () => {
  state.sources = [
    {
      ...source("whatsapp", wa),
      // Has typing's act, yet its chats take no typing: the network shows none.
      send: {
        block: () => Promise.resolve(undefined),
        holds: (chats) => chats,
        limitMs: () => 0,
        markRead: () => Promise.resolve(),
        refusal: () => Promise.resolve(undefined),
        send: () => Promise.resolve([]),
        takes: () => ({
          ...NO_MESSAGE_ACTS,
          file: false,
          mentions: false,
          reaction: false,
          readReceipts: true,
          reply: false,
          typing: false,
        }),
        typing: () => Promise.resolve(),
      },
    },
    source("imessage", im),
  ];
  await mark({ notify: "quiet", source: "whatsapp" });
  const { list } = reader();
  const networks = (a: ChatListAnswer) =>
    ("networkReach" in a ? a.networkReach : []).map((n) => [
      n.source,
      n.notify,
      n.signals,
      n.takes,
    ]);
  const before = await list({});
  expect(networks(before)).toEqual([
    [
      "whatsapp",
      "quiet",
      { readReceipts: false, typing: false },
      { readReceipts: true, typing: false },
    ],
    [
      "imessage",
      null,
      { readReceipts: false, typing: false },
      { readReceipts: false, typing: false },
    ],
  ]);
  setSettings({ messaging: { readReceipts: { whatsapp: true } } });
  const after = await list({ ifNot: before.version });
  expect(networks(after)[0]?.[2]).toEqual({
    readReceipts: true,
    typing: false,
  });
  setSettings({ messaging: null });
});

test("`before` pages the fold with no gap or duplicate", async () => {
  await mark({ chats: [{ chat: chatRefOf("whatsapp", OLD) }], pinned: 1 });
  const { list } = reader();
  const all = refsOf(await list({ limit: 100 }));
  const paged: (string | undefined)[] = [];
  let before: string | null = null;
  for (let i = 0; i < 10; i += 1) {
    const page = await list({ before, limit: 2 });
    if (!("chats" in page)) {
      throw new Error("unchanged");
    }
    paged.push(...refsOf(page));
    before = page.earlier;
    if (before === null || before === "") {
      break;
    }
  }
  expect(paged).toEqual(all);
});

test("unreadChats counts every chat past page one, skipping muted and archived ones, counting marked unread", async () => {
  wa.through(BEN, { unread: 2 });
  wa.through(ANA, { unread: 1 });
  wa.through(CAI, { unread: 3 });
  wa.through(GROUP, { unread: 0 });
  im.through(BEN_IM, { unread: 0 });
  await mark({ archived: true, chats: [{ chat: chatRefOf("whatsapp", ANA) }] });
  await mark({
    chats: [{ chat: chatRefOf("whatsapp", CAI) }],
    mutedUntil: "always",
  });
  await mark({
    chats: [{ chat: chatRefOf("whatsapp", GROUP) }],
    markedUnread: true,
  });
  const answer = await reader().list({ limit: 1 });
  // Ben (2 unread) and the group (marked unread); Ana archived, Cai muted.
  expect("unreadChats" in answer && answer.unreadChats).toBe(2);
  // The filter chip's number leaves out the same muted and archived chats: Ben's 2 alone.
  const whatsapp =
    "networkReach" in answer
      ? answer.networkReach.find((n) => n.source === "whatsapp")
      : undefined;
  expect(whatsapp?.unread).toBe(2);
});

test("a merged row sums its members' unread, names each member's own newest, and folds their marks", async () => {
  wa.through(BEN, { unread: 1 });
  im.through(BEN_IM, { unread: 2 });
  wa.add(BEN, { at: ago(0, -8), fromMe: true, id: "b2", sender: "me" });
  await mark({ chats: [{ chat: chatRefOf("whatsapp", BEN) }], pinned: 2 });
  await mark({ chats: [{ chat: chatRefOf("imessage", BEN_IM) }], pinned: 1 });
  await mark({ archived: true, chats: [{ chat: chatRefOf("whatsapp", BEN) }] });
  await mark({
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    mutedUntil: ago(-1),
  });
  await mark({
    chats: [{ chat: chatRefOf("imessage", BEN_IM) }],
    mutedUntil: ago(-2),
  });
  const answer = await reader().list({ merged: true });
  if (!("chats" in answer)) {
    throw new Error("unchanged");
  }
  const ben = answer.chats.find((r) => r.person === "person:ben");
  expect(ben?.ref).toBeNull();
  expect(ben?.name).toBe("Ben");
  expect(ben?.picture).toEqual({ id: "p_ben" });
  expect(ben?.unread).toBe(3);
  expect(ben?.merged).toMatchObject([
    {
      last: { at: ago(0, -5), id: "msg:imessage|imessage:i1" },
      lastIncoming: { at: ago(0, -5), id: "msg:imessage|imessage:i1" },
      ref: chatRefOf("imessage", BEN_IM),
      unread: 2,
    },
    {
      last: { at: ago(0, -8), id: "msg:whatsapp|b2" },
      lastIncoming: { at: ago(0, -10), id: "msg:whatsapp|b1" },
      ref: chatRefOf("whatsapp", BEN),
      unread: 1,
    },
  ]);
  // The smallest pin, the latest mute, archived only when every member is.
  expect(ben?.marks).toEqual({
    archived: false,
    markedUnread: false,
    mutedUntil: ago(-2),
    notify: null,
    pinned: 1,
  });
  // A network's filter keeps a person with a chat there, though their newest is on another.
  for (const network of ["imessage", "whatsapp"]) {
    const filtered = await reader().list({ merged: true, sources: [network] });
    expect(
      "chats" in filtered &&
        filtered.chats.some((r) => r.person === "person:ben")
    ).toBe(true);
  }
  // Groups and unresolved handles stay per chat.
  expect(answer.chats.some((r) => r.ref === chatRefOf("whatsapp", GROUP))).toBe(
    true
  );
  expect(answer.chats.some((r) => r.ref === chatRefOf("whatsapp", CAI))).toBe(
    true
  );
});

test("receipts from the list: lastIncoming is the newest from someone else, also when the last is his, null where only he wrote", async () => {
  wa.add(ANA, { at: ago(0, -1), fromMe: true, id: "a2", sender: "me" });
  const lonely = fakeMessaging([{ chat: "solo", members: ["+33600000009"] }]);
  lonely.add("solo", { at: ago(1), fromMe: true, id: "s1", sender: "me" });
  state.sources.push({ label: "LINE", messaging: lonely.reads, name: "line" });
  const answer = await reader().list({});
  if (!("chats" in answer)) {
    throw new Error("unchanged");
  }
  const ana = answer.chats.find((r) => r.ref === chatRefOf("whatsapp", ANA));
  expect(ana?.last.id).toBe("msg:whatsapp|a2");
  expect(ana?.lastIncoming).toEqual({ at: ago(0, -20), id: "msg:whatsapp|a1" });
  expect(
    answer.chats.find((r) => r.ref === chatRefOf("line", "solo"))?.lastIncoming
  ).toBeNull();
});

test("pictures: a group's own, else its members' stacked (at most 3, those with none skipped, then how many more); a 1:1 its person's", async () => {
  const { list } = reader();
  const first = await list({});
  if (!("chats" in first)) {
    throw new Error("unchanged");
  }
  const pictureOf = (a: typeof first, r: string) =>
    a.chats.find((c) => c.ref === r)?.picture;
  // Ben and Eve show one; Ana and the fourth member none.
  expect(pictureOf(first, chatRefOf("whatsapp", GROUP))).toEqual({
    more: 2,
    stack: ["p_ben", "p_eve"],
  });
  expect(pictureOf(first, chatRefOf("whatsapp", BEN))).toEqual({ id: "p_ben" });
  expect(pictureOf(first, chatRefOf("whatsapp", ANA))).toBeNull();
  state.pictures = { [chatRefOf("whatsapp", GROUP)]: "p_group" };
  state.peopleStamp = "s1";
  const second = await list({});
  if (!("chats" in second)) {
    throw new Error("unchanged");
  }
  expect(pictureOf(second, chatRefOf("whatsapp", GROUP))).toEqual({
    id: "p_group",
  });
});

test("organization-face-kind: a 1:1's row says whether its party is a person or an organization, merged or not; a group and an unknown sender say nothing", async () => {
  state.people = fakePeople(
    { "+33600000001": "person:shop", "+33600000002": "person:ana" },
    {
      "person:ana": { name: "Ana" },
      "person:shop": { isOrganization: true, name: "Test Bakery" },
    }
  );
  state.peopleStamp = "s1";
  const { list } = reader();
  for (const merged of [false, true]) {
    const a = await list({ merged });
    if (!("chats" in a)) {
      throw new Error("unchanged");
    }
    const kinds = Object.fromEntries(a.chats.map((c) => [c.name, c.partyKind]));
    expect(kinds).toMatchObject({
      Ana: "person",
      "Test Bakery": "organization",
    });
    expect(kinds.Climbing).toBeUndefined();
    expect(kinds["+33600000003"]).toBeUndefined();
  }
});

// Demo, 11 Dec 2026: a 1:1 chat with someone Life places nowhere showed no picture, though its network shows one.
describe("handle pictures", (): void => {
  it("unplaced-chat-shows-network-picture: a 1:1 whose member no one places shows that handle's picture, on a row already read too; a person's picture still wins", async (): Promise<void> => {
    const { list } = reader();
    const pictureOf = async (chat: string): Promise<unknown> => {
      const a = await list({});
      const ref = chatRefOf("whatsapp", chat);
      return "chats" in a ? a.chats.find((c) => c.ref === ref)?.picture : a;
    };
    expect(await pictureOf(CAI)).toBeNull();
    state.handlePictures = {
      whatsapp: { "+33600000001": "p_handle_ben", "+33600000003": "p_cai" },
    };
    expect(await pictureOf(CAI)).toStrictEqual({ id: "p_cai" });
    expect(await pictureOf(BEN)).toStrictEqual({ id: "p_ben" });
  });
});

test("chat-unread-bounds: network count lower, Life read further, an unjoined room with and without his reply, a room muted in his app", async () => {
  const room = fakeMessaging([
    { chat: "!a", members: ["@a"] },
    { chat: "!b", members: ["@b"] },
    { chat: "!c", members: ["@c"] },
    { chat: "!d", members: ["@d"] },
    { chat: "!e", members: ["@e"] },
  ]);
  for (const chat of ["!a", "!b", "!c", "!d", "!e"]) {
    for (const n of [1, 2, 3]) {
      room.add(chat, { at: ago(0, n - 60), id: `${chat}/${n}`, sender: "@x" });
    }
  }
  // !a: the network read up to 1 and counts 1 (its own count is lower than the 2 after its point).
  room.through("!a", { mine: { at: ago(0, -59), id: "!a/1" }, unread: 1 });
  // !b: the network read up to 1 and counts 2, Life read up to 2.
  room.through("!b", { mine: { at: ago(0, -59), id: "!b/1" }, unread: 2 });
  // !c: an unjoined room (the network keeps nothing), no reply of his: all 3.
  room.through("!c", {});
  // !d: unjoined, he replied after 2.
  room.through("!d", {});
  room.add("!d", {
    at: ago(0, -57.5),
    fromMe: true,
    id: "!d/2b",
    sender: "me",
  });
  // !e: muted in his app; the network's count still counts.
  room.through("!e", {
    network: {
      archived: null,
      markedUnread: null,
      mutedUntil: "always",
      pinned: null,
    },
    unread: 3,
  });
  state.sources = [{ label: "LINE", messaging: room.reads, name: "line" }];
  await mark({
    chats: [
      { chat: chatRefOf("line", "!b"), readInLifeThrough: "msg:line|!b/2" },
    ],
  });
  const answer = await reader().list({});
  if (!("chats" in answer)) {
    throw new Error("unchanged");
  }
  const of = (chat: string) => {
    const r = answer.chats.find((c) => c.ref === chatRefOf("line", chat));
    return [r?.unread, r?.unreadFrom];
  };
  expect(of("!a")).toEqual([1, "network"]);
  expect(of("!b")).toEqual([1, "life"]);
  expect(of("!c")).toEqual([3, "his reply"]);
  expect(of("!d")).toEqual([1, "his reply"]);
  expect(of("!e")).toEqual([3, "network"]);
});

test("chat-list-version-moves-in-place: on an in-place change, a card, the people stamp, a network reach and an archive copy; never on typing", async () => {
  const { list } = reader();
  const versionOf = async () => (await list({})).version;
  const v0 = await versionOf();
  expect(await versionOf()).toBe(v0);
  expect(await list({ ifNot: v0 })).toEqual({ unchanged: true, version: v0 });
  // Typing never reaches the fold (chat-sync's typing rows don't move its seq).
  expect(await versionOf()).toBe(v0);
  state.sync = {
    moved: [{ chat: chatRefOf("whatsapp", BEN), source: "whatsapp" }],
    seq: 1,
  };
  wa.through(BEN, { unread: 4 });
  const v1 = await versionOf();
  expect(v1).not.toBe(v0);
  const answer = await list({});
  expect(
    "chats" in answer &&
      answer.chats.find((r) => r.ref === chatRefOf("whatsapp", BEN))?.unread
  ).toBe(4);
  state.requestsForOwner = "d1";
  const v2 = await versionOf();
  expect(v2).not.toBe(v1);
  state.peopleStamp = "s1";
  const v3 = await versionOf();
  expect(v3).not.toBe(v2);
  state.reach = { whatsapp: { state: "down", why: "The bridge is down" } };
  const v4 = await versionOf();
  expect(v4).not.toBe(v3);
  // The archive copied a row while chat-sync is stopped: the gateway's own cursor sees it.
  wa.add(CAI, { at: ago(0, -1), id: "c2", sender: "+33600000003" });
  expect(await versionOf()).not.toBe(v4);
});

test("a miss after one arrival re-reads only that chat; a people change re-reads no source", async () => {
  const { list } = reader();
  await list({});
  wa.asked.length = 0;
  im.asked.length = 0;
  wa.add(ANA, { at: ago(0, -1), id: "a2", sender: "+33600000002" });
  await list({});
  expect(wa.asked).toEqual([[ANA]]);
  expect(im.asked).toEqual([]);
  const reads = state.peopleReads;
  state.peopleStamp = "s1";
  await list({});
  expect(state.peopleReads).toBe(reads + 1);
  expect(wa.asked).toEqual([[ANA]]);
});

test("chat-fold-rekeys-drifted-chat: a WhatsApp `@lid` chat whose phone JID the bridge learns stays one row", async () => {
  const Lid = "999@lid";
  const lid = fakeMessaging([{ chat: Lid, members: ["+33600000007"] }]);
  lid.add(Lid, { at: ago(0, -50), id: "l1", sender: "+33600000007" });
  const phoneOf: Record<string, string> = {};
  const keyOf = (k: string) => phoneOf[k] ?? k;
  const stored = (k: string) =>
    Object.keys(phoneOf).find((l) => phoneOf[l] === k) ?? k;
  const r = lid.reads;
  state.sources = [
    {
      ...source("whatsapp", wa),
      messaging: {
        ...r,
        changed: (from) => {
          const c = r.changed(from);
          return { ...c, chats: c.chats.map(keyOf) };
        },
        chatList: (since, before, options) =>
          r
            .chatList(since, before, {
              chats: options?.chats?.map(stored),
            })
            .map((x) => ({ ...x, chat: keyOf(x.chat) })),
        page: (chat, at, limit) => r.page(stored(chat), at, limit),
        readChatKeyOf: () => keyOf,
      },
    },
  ];
  const { list } = reader();
  expect(refsOf(await list({}))).toEqual([chatRefOf("whatsapp", Lid)]);
  phoneOf[Lid] = BEN;
  state.peopleStamp = "s1";
  lid.add(Lid, { at: ago(0, -1), id: "l2", sender: "+33600000007" });
  expect(refsOf(await list({}))).toEqual([chatRefOf("whatsapp", BEN)]);
});

test("chat-fold-rekeys-drifted-chat: a draft to a `@lid` chat moves to its phone-JID row when the bridge learns it", async () => {
  const Lid = "999@lid";
  const lid = fakeMessaging([{ chat: Lid, members: ["+33600000007"] }]);
  lid.add(Lid, { at: ago(0, -50), id: "l1", sender: "+33600000007" });
  const phoneOf: Record<string, string> = {};
  const keyOf = (k: string) => phoneOf[k] ?? k;
  const stored = (k: string) =>
    Object.keys(phoneOf).find((l) => phoneOf[l] === k) ?? k;
  const r = lid.reads;
  state.sources = [
    {
      ...source("whatsapp", wa),
      messaging: {
        ...r,
        chatList: (since, before, options) =>
          r
            .chatList(since, before, { chats: options?.chats?.map(stored) })
            .map((x) => ({ ...x, chat: keyOf(x.chat) })),
        page: (chat, at, limit) => r.page(stored(chat), at, limit),
        readChatKeyOf: () => keyOf,
      },
    },
  ];
  // A card's chat is folded where it is keyed (`chatKeyOf`), through the sources Life reads.
  const whatsappDescriptor = sourcesModule.SOURCES.find(
    (d) => d.name === "whatsapp"
  );
  if (!whatsappDescriptor) {
    throw new Error("missing whatsapp descriptor");
  }
  using _sources = spyOn(sourcesModule, "enabledSources").mockReturnValue(
    state.sources.map((s) => ({ ...whatsappDescriptor, ...s }))
  );
  state.cards = [
    openCard("dec_000000000009", {
      channel: "whatsapp",
      chat: Lid,
      text: "On my way",
      to: "Zoe",
    }),
  ];
  const { list } = reader();
  const drafts = (a: ChatListAnswer) =>
    ("chats" in a ? a.chats : []).map((x) => [
      x.ref,
      x.draft?.requestForOwner ?? null,
    ]);
  expect(drafts(await list({}))).toEqual([
    [chatRefOf("whatsapp", Lid), "dec_000000000009"],
  ]);
  phoneOf[Lid] = BEN;
  state.peopleStamp = "s1";
  expect(drafts(await list({}))).toEqual([
    [chatRefOf("whatsapp", BEN), "dec_000000000009"],
  ]);
});

test("chat-fold-deletion-recounts-unread: a message he deletes leaves a warm fold's unread, as a cold fold counts it", async () => {
  wa.through(BEN, {});
  wa.add(BEN, { at: ago(0, -9), id: "b2", sender: "+33600000001" });
  const { list } = reader();
  const unreadOf = (a: ChatListAnswer) =>
    "chats" in a
      ? a.chats.find((x) => x.ref === chatRefOf("whatsapp", BEN))?.unread
      : -1;
  expect(unreadOf(await list({}))).toBe(2);
  state.deletions = { ...NO_DELETIONS, refs: new Set(["msg:whatsapp|b2"]) };
  state.peopleStamp = "s-del";
  expect(unreadOf(await list({}))).toBe(1);
  expect(unreadOf(await reader().list({}))).toBe(1);
});

test("a read in Life writes chat-read-through.json only and moves that chat's unread alone", async () => {
  wa.through(BEN, {});
  wa.add(BEN, { at: ago(0, -9), id: "b2", sender: "+33600000001" });
  const { list } = reader();
  const before = await list({});
  const unreadOf = (a: typeof before) =>
    "chats" in a
      ? a.chats.find((r) => r.ref === chatRefOf("whatsapp", BEN))?.unread
      : -1;
  expect(unreadOf(before)).toBe(2);
  const marks = existsSync(CHAT_MARKS)
    ? readFileSync(CHAT_MARKS, "utf8")
    : null;
  wa.asked.length = 0;
  await mark({
    chats: [
      {
        chat: chatRefOf("whatsapp", BEN),
        readInLifeThrough: "msg:whatsapp|b1",
      },
    ],
  });
  expect(existsSync(CHAT_MARKS) ? readFileSync(CHAT_MARKS, "utf8") : null).toBe(
    marks
  );
  const after = await list({});
  expect(unreadOf(after)).toBe(1);
  expect(wa.asked).toEqual([[BEN]]);
});

test("a chat whose newest message he deleted shows the newest left", async () => {
  wa.add(BEN, {
    at: ago(0, -2),
    id: "b2",
    sender: "+33600000001",
    text: "secret",
  });
  state.deletions = { ...NO_DELETIONS, refs: new Set(["msg:whatsapp|b2"]) };
  const answer = await reader().list({});
  const ben =
    "chats" in answer
      ? answer.chats.find((r) => r.ref === chatRefOf("whatsapp", BEN))
      : undefined;
  expect(ben?.last.id).toBe("msg:whatsapp|b1");
  expect(ben?.last.preview).toBe("hello");
});

test("with no messaging source the list answers no chats and no network reach", async () => {
  state.sources = [];
  const answer = await reader().list({});
  expect(answer).toMatchObject({
    archivedCount: 0,
    chats: [],
    earlier: null,
    networkReach: [],
    unreadChats: 0,
  });
});

test("an open card shows as its chat's draft", async () => {
  state.cards = [
    openCard("dec_000000000001", {
      channel: "whatsapp",
      chat: ANA,
      text: "See you at 8",
      to: "Ana",
    }),
  ];
  const answer = await reader().list({});
  expect(
    "chats" in answer &&
      answer.chats.find((r) => r.ref === chatRefOf("whatsapp", ANA))?.draft
  ).toEqual({
    by: "agent",
    preview: "See you at 8",
    requestForOwner: "dec_000000000001",
  });
});

test("fold reads asked together run one at a time: one whole read, and the next sees a mark made while the first ran", async () => {
  const { promise: gate, resolve: open } = Promise.withResolvers<void>();
  const fold = chatFoldReader({
    ...deps,
    people: async () => {
      await gate;
      return await deps.people();
    },
  });
  const first = fold();
  const second = fold();
  await mark({ archived: true, chats: [{ chat: chatRefOf("whatsapp", ANA) }] });
  open();
  expect((await first).marks[chatRefOf("whatsapp", ANA)]).toBeUndefined();
  expect((await second).marks[chatRefOf("whatsapp", ANA)]?.archived).toBe(true);
  expect(state.peopleReads).toBe(1);
});

test("fold-stamp-deletions: a deletion alone moves the version", async () => {
  const { list } = reader();
  const v0 = (await list({})).version;
  state.deletions = { ...NO_DELETIONS, refs: new Set(["msg:whatsapp|b1"]) };
  expect(await list({ ifNot: v0 })).not.toEqual({
    unchanged: true,
    version: v0,
  });
});

test("fold-stamp-pictures: a new chat picture alone moves the version", async () => {
  const { list } = reader();
  const v0 = (await list({})).version;
  state.pictures = { [chatRefOf("whatsapp", GROUP)]: "p_group" };
  expect(await list({ ifNot: v0 })).not.toEqual({
    unchanged: true,
    version: v0,
  });
});

test("a source's changes are asked only once its change store moved: a commit by another connection is drained, none is not", async () => {
  const store = join(mkdtempSync(join(tmpdir(), "life-fold-")), "s.sqlite");
  const writer = openWritable(store);
  writer.run("create table m (x)");
  wa.reads.changeStores = [store];
  const changed = spyOn(wa.reads, "changed");
  const { list } = reader();
  await list({});
  changed.mockClear();
  await list({});
  expect(changed).not.toHaveBeenCalled();
  wa.add(ANA, { at: ago(0, -1), id: "a2", sender: "+33600000002" });
  writer.run("insert into m values (1)");
  const answer = await list({});
  expect(changed).toHaveBeenCalled();
  expect("chats" in answer && answer.chats[0]?.ref).toBe(
    chatRefOf("whatsapp", ANA)
  );
  writer.close();
});

test("a source turned on is folded alone, and turned off again the fold equals a cold one", async () => {
  const entriesOf = async (
    read: () => ReturnType<ReturnType<typeof chatFoldReader>>
  ) =>
    [...(await read()).entries.values()].sort((a, b) =>
      a.ref.localeCompare(b.ref)
    );
  state.sources = [source("whatsapp", wa)];
  const { fold } = reader();
  const before = await entriesOf(fold);
  wa.asked.length = 0;
  state.sources = [source("whatsapp", wa), source("imessage", im)];
  const turnedOn = await entriesOf(fold);
  expect(im.asked.length).toBeGreaterThan(0);
  expect(wa.asked).toEqual([]);
  expect(turnedOn).toEqual(await entriesOf(chatFoldReader(deps)));
  state.sources = [source("whatsapp", wa)];
  expect(await entriesOf(fold)).toEqual(before);
});

test("list-answer-reuse: unchanged input reuses its answer, different shapes do not", async () => {
  const { list } = reader();
  const first = await list({});
  expect(await list({})).toBe(first);
  const merged = await list({ merged: true });
  expect(merged).not.toBe(first);
  expect(await list({ merged: true })).toBe(merged);
  state.pictures = { [chatRefOf("whatsapp", GROUP)]: "p_new" };
  expect(await list({ merged: true })).not.toBe(merged);
});

test("row-reuse: a moved chat replaces only its own row", async () => {
  const { fold } = reader();
  const first = chatRowsOf(await fold(), false);
  wa.add(BEN, { at: ago(0), id: "b2", sender: "+33600000001" });
  const second = chatRowsOf(await fold(), false);
  expect(
    first.map((row) => [row.ref, second.find((r) => r.ref === row.ref) === row])
  ).toEqual(
    first.map((row) => [row.ref, row.ref !== chatRefOf("whatsapp", BEN)])
  );
});

describe("chat-row-reaction: the newest reaction to him since a chat's last message", () => {
  const reaction = (
    minutes: number,
    on: string,
    sender: string,
    key = "❤️"
  ) => ({
    at: ago(0, minutes),
    key,
    on,
    sender,
    senderName: null,
  });
  const rowOf = async (
    list: ReturnType<typeof reader>["list"],
    ref: string,
    request: ChatListRequest = {}
  ) => {
    const answer = await list(request);
    return "chats" in answer
      ? answer.chats.find((r) => (r.ref ?? r.person) === ref)
      : undefined;
  };
  const ana = chatRefOf("whatsapp", ANA);

  it("shows on its row and moves the version, never the order nor the unread; gone once taken back", async () => {
    wa.add(ANA, { at: ago(0, -15), fromMe: true, id: "a2", sender: "me" });
    const { list } = reader();
    const before = await list({});
    const was = await rowOf(list, ana);
    expect(was?.reaction).toBeNull();
    wa.react(ANA, [reaction(-1, "a2", "+33600000002")]);
    const after = await list({});
    expect(after.version).not.toBe(before.version);
    expect(refsOf(after)).toEqual(refsOf(before));
    expect("unreadChats" in after && after.unreadChats).toBe(
      "unreadChats" in before && before.unreadChats
    );
    expect(await rowOf(list, ana)).toMatchObject({
      ...was,
      reaction: {
        at: ago(0, -1),
        key: "❤️",
        onMessage: "msg:whatsapp|a2",
        senderName: "Ana",
      },
    });
    wa.react(ANA, []);
    expect((await rowOf(list, ana))?.reaction).toBeNull();
  });

  it("ends when a message comes after it", async () => {
    wa.react(ANA, [reaction(-10, "a0", "+33600000002")]);
    const { list } = reader();
    expect((await rowOf(list, ana))?.reaction?.key).toBe("❤️");
    wa.add(ANA, { at: ago(0, -5), id: "a3", sender: "+33600000002" });
    expect((await rowOf(list, ana))?.reaction).toBeNull();
  });

  it("names who reacted in a group: the person, else the network's name, else the handle", async () => {
    const group = chatRefOf("whatsapp", GROUP);
    const { list } = reader();
    for (const [sender, senderName, shown] of [
      ["+33600000005", "Evie", "Eve"],
      ["+33600000006", "Finn", "Finn"],
      ["+33600000006", null, "+33600000006"],
    ] as const) {
      wa.react(GROUP, [{ ...reaction(-1, "g0", sender), senderName }]);
      expect((await rowOf(list, group))?.reaction?.senderName).toBe(shown);
    }
  });

  it("skips one on a message he deleted for the next that stands", async () => {
    wa.react(ANA, [
      reaction(-1, "a8", "+33600000002", "😂"),
      reaction(-2, "a7", "+33600000002"),
    ]);
    const { list } = reader();
    expect((await rowOf(list, ana))?.reaction?.key).toBe("😂");
    state.deletions = { ...NO_DELETIONS, refs: new Set(["msg:whatsapp|a8"]) };
    expect((await rowOf(list, ana))?.reaction?.key).toBe("❤️");
    state.deletions = {
      ...NO_DELETIONS,
      refs: new Set(["msg:whatsapp|a8", "msg:whatsapp|a7"]),
    };
    expect((await rowOf(list, ana))?.reaction).toBeNull();
  });

  it("on a merged row is the newest across its chats, later than the row's last message", async () => {
    // iMessage holds Ben's newest message (5 minutes ago), WhatsApp's is 10 minutes old.
    state.people = fakePeople(
      { [BEN_IM]: "person:ben" },
      { "person:ben": { name: "Ben" } }
    );
    const { list } = reader();
    const merged = () => rowOf(list, "person:ben", { merged: true });
    wa.react(BEN, [reaction(-7, "b0", BEN_IM)]);
    expect((await merged())?.reaction).toBeNull();
    expect((await rowOf(list, chatRefOf("whatsapp", BEN)))?.reaction?.key).toBe(
      "❤️"
    );
    im.react(BEN_IM, [reaction(-3, "imessage:i0", BEN_IM, "👍")]);
    wa.react(BEN, [reaction(-2, "b0", BEN_IM, "🔥")]);
    expect((await merged())?.reaction).toEqual({
      at: ago(0, -2),
      key: "🔥",
      onMessage: "msg:whatsapp|b0",
      senderName: "Ben",
    });
  });
});
