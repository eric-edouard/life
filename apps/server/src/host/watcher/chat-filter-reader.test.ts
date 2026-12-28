import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { readJson } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import { CHAT_FILTER_READINGS } from "../../core/paths";
import type { Deletions } from "../../memory/corrections/deletions";
import { messageRefOf, NO_DELETIONS } from "../../memory/corrections/deletions";
import { chatRefOf } from "../../memory/refs/refs";
import { FilterReadingsFile } from "../../records/chat-filter-reading";
import { OwnerChange } from "../../records/owner-change";
import { fakeMessaging, fakePeople } from "../../test-data/messaging-fake";
import { OWNER_CHANGES } from "../health/owner-changes";
import { readFilterReadings } from "../messaging/chat-filters";
import type { ChatReadDeps } from "../messaging/chat-fold";
import { chatFoldReader } from "../messaging/chat-fold";
import type { ChatListRequest } from "../messaging/chat-list";
import { chatListReader } from "../messaging/chat-list";
import type { ChatMarksChange } from "../messaging/chat-marks";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  changeLocalChatState,
  readMarksFile,
} from "../messaging/chat-marks";
import { chatPageReader } from "../messaging/chat-page";
import type { ChatFilterDeps, filterInputOf } from "./chat-filter-reader";
import { chatFilterReader } from "./chat-filter-reader";

// chat-filters: each class of chat that reaches the filters, with what his list shows. The model is a stand-in that
// answers as told; what it answers on real calls is `prompts/rechecks/messaging-chat-filters.json`. Made-up chats and people.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const START = Date.parse("2026-12-09T11:00:00.000Z");
const SHOP = "33600000003@s.whatsapp.net";
const ANA = "33600000002@s.whatsapp.net";
const GARAGE_WA = "33600000009@s.whatsapp.net";
const GARAGE_IM = "+33600000009";
const wref = (key: string) => chatRefOf("whatsapp", key);
const SHOP_REF = wref(SHOP);

type Input = ReturnType<typeof filterInputOf>;
interface Matched {
  filter: string;
  why?: string;
}

let wa: ReturnType<typeof fakeMessaging>;
let im: ReturnType<typeof fakeMessaging>;
let t: number;
let deletions: Deletions;
let asked: Input[];
/** What the model says of a chat, by its name. */
let says: Record<string, Matched[]>;
/** Run inside the next call. */
let during: (() => unknown) | undefined;
let fails: string | undefined;
let isSpent: boolean;

const at = (ms = t) => new Date(ms).toISOString();
const people = fakePeople(
  {
    "+33600000002": "person:ana",
    "+33600000003": "person:shop",
    "+33600000009": "person:garage",
  },
  {
    "person:ana": { name: "Ana" },
    "person:garage": { isOrganization: true, name: "Garage" },
    "person:shop": { isOrganization: true, name: "Toy Shop" },
  }
);
const foldDeps: ChatReadDeps = {
  cards: () => [],
  chatPictures: () => ({}),
  deletions: () => deletions,
  fileTexts: () => new Map(),
  handlePictures: () => ({}),
  now: () => new Date(t),
  ownerRequestsStamp: () => "d0",
  people: () => Promise.resolve(people),
  peopleStamp: () => "s0",
  sources: () => [
    { label: "WhatsApp", messaging: wa.reads, name: "whatsapp" },
    { label: "Messages", messaging: im.reads, name: "imessage" },
  ],
  sync: (_after, names) => ({
    moved: [],
    reach: new Map(names.map((n) => [n, { state: "unknown" as const }])),
    seq: 0,
  }),
};
const messaging = (name: string) =>
  foldDeps.sources().find((s) => s.name === name)?.messaging;
const jobDeps = (): ChatFilterDeps => ({
  ask: async (input) => {
    asked.push(input);
    const now = during;
    during = undefined;
    await now?.();
    if (fails !== undefined) {
      throw Object.assign(new Error("failed"), { name: fails });
    }
    return {
      chats: input.chats.map((c) => ({
        holds: "",
        id: c.id,
        matches: (says[c.name] ?? []).map((m) => ({
          filter: m.filter,
          why: m.why ?? "Only sales",
        })),
      })),
    };
  },
  fold: chatFoldReader(foldDeps),
  guard: () =>
    isSpent ? Promise.reject(new Error("quota")) : Promise.resolve(),
  messaging,
  now: () => new Date(t),
});
let job: () => Promise<void>;
const restart = () => {
  job = chatFilterReader(jobDeps());
};
let read: ReturnType<typeof chatListReader>;
let page: ReturnType<typeof chatPageReader>;

const mark = (c: ChatMarksChange) =>
  changeLocalChatState(c, { clientId: "phone" }, messaging);
async function list(r: ChatListRequest = {}) {
  const a = await read(r, false);
  if (!("chats" in a)) {
    throw new Error("unchanged");
  }
  return a;
}
const inOrder = (names: (string | null | undefined)[]) =>
  names.toSorted((a, b) => `${a}`.localeCompare(`${b}`));
const refs = async (r: ChatListRequest = {}) =>
  inOrder((await list(r)).chats.map((c) => c.ref ?? c.person));
const askedNames = () => asked.map((i) => i.chats.map((c) => c.name));
const lines = () =>
  rowsOf(OWNER_CHANGES, OwnerChange)
    .filter((c) => c.from === "filter")
    .map((c) => [c.ref, c.what, c.allowedBy]);
const clean = () =>
  Promise.all(
    [CHAT_MARKS, CHAT_READ_THROUGH, CHAT_FILTER_READINGS, OWNER_CHANGES].map(
      (f) => rm(f, { force: true })
    )
  );

beforeEach(async () => {
  await clean();
  t = START;
  deletions = NO_DELETIONS;
  asked = [];
  says = { "Toy Shop": [{ filter: "f1" }] };
  during = undefined;
  fails = undefined;
  isSpent = false;
  wa = fakeMessaging([
    { chat: SHOP, members: ["+33600000003"] },
    { chat: ANA, members: ["+33600000002"] },
    { chat: GARAGE_WA, members: ["+33600000009"] },
  ]);
  im = fakeMessaging([{ chat: GARAGE_IM, members: [GARAGE_IM] }]);
  wa.add(SHOP, { at: at(t - 3 * MIN), id: "s1", text: "Sale!" });
  wa.add(ANA, { at: at(t - 4 * MIN), id: "a1", text: "Lunch?" });
  job = chatFilterReader(jobDeps());
  const fold = chatFoldReader(foldDeps);
  read = chatListReader(fold);
  page = chatPageReader(fold, () => []);
});
afterEach(clean);

describe("chat-filters: what a filter keeps out", () => {
  test("a chat the model matches leaves the list, the badge and its page's head say so, with the reason, one log line and one poll fact", async () => {
    wa.through(SHOP, { unread: 2 });
    wa.through(ANA, { unread: 1 });
    const before = await list();
    expect(before.filters).toMatchObject([
      { caught: 0, id: "cf_ads", toRead: 2 },
    ]);
    expect(before.unreadChats).toBe(2);
    await job();
    const after = await list();
    expect(after.version).not.toBe(before.version);
    expect(after.chats.map((c) => c.ref)).toEqual([wref(ANA)]);
    expect(after.unreadChats).toBe(1);
    expect(after.filters).toMatchObject([{ caught: 1, toRead: 0 }]);
    const out = await list({ filter: "cf_ads" });
    expect(out.chats.map((c) => [c.ref, c.caught])).toEqual([
      [SHOP_REF, [{ filter: "cf_ads", why: "Only sales" }]],
    ]);
    expect((await page({ chat: SHOP_REF })).chat.marks.archived).toBe(true);
    expect(lines()).toEqual([
      [SHOP_REF, "kept out of the chat list", "Ads, promotions and marketing"],
    ]);
    // Two chats asked, one caught: one fact for his phone's poll.
    expect(readMarksFile()).toMatchObject({
      changed: [{ scope: SHOP_REF, seq: 1 }],
      chats: {},
      seq: 1,
    });
  });

  test("a call shows the last 12 messages oldest first, without what he deleted or hid, secrets cut", async () => {
    for (let i = 2; i <= 16; i += 1) {
      wa.add(SHOP, { at: at(t - 3 * MIN + i), id: `s${i}`, text: `m${i}` });
    }
    wa.add(SHOP, { at: at(t), id: "s99", text: "card 4111 1111 1111 1111" });
    deletions = {
      ...NO_DELETIONS,
      refs: new Set([messageRefOf("whatsapp", "s16")]),
    };
    await mark({
      chats: [{ chat: SHOP_REF }],
      hide: [messageRefOf("whatsapp", "s15")],
    });
    await job();
    const shop = asked[0]?.chats.find((c) => c.name === "Toy Shop");
    expect(shop).toMatchObject({
      app: "WhatsApp",
      isGroup: false,
      knownAs: "organization",
      people: 1,
    });
    expect(shop?.messages.map((m) => m.text)).toEqual([
      ...Array.from({ length: 11 }, (_, i) => `m${i + 4}`),
      "card [number removed]",
    ]);
  });

  test("an answer naming no chat or filter of the call, or with no reason, catches nothing; a chat it leaves out is read", async () => {
    says = { "Toy Shop": [{ filter: "f9" }, { filter: "f1", why: " " }] };
    await job();
    expect(await refs()).toEqual(inOrder([wref(ANA), SHOP_REF]));
    await job();
    expect(asked).toHaveLength(1);
    expect(lines()).toEqual([]);
    expect(readMarksFile().seq).toBe(0);
  });

  test("of a person's two chats, one caught leaves the merged row listed; both take it out, with the reason once", async () => {
    wa.add(GARAGE_WA, { at: at(), id: "g1" });
    im.add(GARAGE_IM, { at: at(t - DAY * 40), id: "g2" });
    says = { Garage: [{ filter: "f1" }] };
    await job();
    expect(await refs({ merged: true })).toContain("person:garage");
    // Counted as his filter's page lists it: by chat, whatever the list's rows.
    expect((await list({ merged: true })).filters[0]?.caught).toBe(1);
    // Quiet for 40 days, the other chat was never shown.
    expect(askedNames().flat()).toHaveLength(3);
    im.add(GARAGE_IM, { at: at(), id: "g3" });
    await job();
    const out = await list({ filter: "cf_ads", merged: true });
    expect(out.chats.map((c) => [c.person, c.caught.length])).toEqual([
      ["person:garage", 1],
    ]);
    expect(out.filters[0]?.caught).toBe(2);
  });
});

describe("chat-filters: his word beats the model's", () => {
  test.each([
    ["unarchived", { archived: false }],
    ["pinned", { pinned: 1 }],
  ])(
    "a chat he %s is back, and never shown to the model again",
    async (_, c) => {
      await job();
      await mark({ chats: [{ chat: SHOP_REF }], ...c });
      expect(await refs()).toContain(SHOP_REF);
      wa.add(SHOP, { at: at(), id: "s2", text: "More sales!" });
      t += DAY;
      await mark({ filter: { words: "Toys" } });
      await job();
      expect(askedNames().slice(1)).toEqual([["Ana"]]);
      expect(await refs()).toContain(SHOP_REF);
    }
  );

  test("other words, off or removed: the chat is back at once; the same words on again keep it out with no new call", async () => {
    await job();
    await mark({ filter: { id: "cf_ads", on: false } });
    expect(await refs()).toContain(SHOP_REF);
    await job();
    await mark({ filter: { id: "cf_ads", on: true } });
    expect(await refs()).not.toContain(SHOP_REF);
    await job();
    expect(asked).toHaveLength(1);
    await mark({ filter: { id: "cf_ads", words: "Crypto" } });
    expect(await refs()).toContain(SHOP_REF);
    await job();
    expect(asked).toHaveLength(2);
    await mark({ filter: { id: "cf_ads", remove: true } });
    await job();
    expect(asked).toHaveLength(2);
    expect((await list()).filters).toEqual([]);
  });

  test("a message deleted or hidden since takes the reading with it, and the chat is asked again without it", async () => {
    wa.add(SHOP, { at: at(), id: "s2", text: "Sale again" });
    await job();
    await mark({
      chats: [{ chat: SHOP_REF }],
      hide: [messageRefOf("whatsapp", "s1")],
    });
    expect(await refs()).toContain(SHOP_REF);
    await job();
    expect(await refs()).not.toContain(SHOP_REF);
    deletions = {
      ...NO_DELETIONS,
      refs: new Set([messageRefOf("whatsapp", "s2")]),
    };
    expect(await refs()).toContain(SHOP_REF);
    // Nothing is left to show: no call, and the chat matches nothing.
    await job();
    expect(asked).toHaveLength(2);
  });

  test("his change while a call runs wins over its answer", async () => {
    during = () => mark({ archived: false, chats: [{ chat: SHOP_REF }] });
    await job();
    expect(await refs()).toContain(SHOP_REF);
    expect(lines()).toEqual([]);
    await mark({ archived: true, chats: [{ chat: SHOP_REF }] });
    during = () => mark({ filter: { id: "cf_ads", words: "Crypto" } });
    says = { Ana: [{ filter: "f1" }] };
    wa.add(ANA, { at: at(), id: "a2" });
    t += DAY;
    await job();
    expect(await refs()).toEqual([wref(ANA)]);
  });
});

describe("chat-filters: news", () => {
  test("news in a caught chat waits 15 minutes at most: then the list answers anew, and the poll hears it", async () => {
    await job();
    t += 20 * MIN;
    wa.add(SHOP, { at: at(), id: "s2", text: "Your parcel code is here" });
    isSpent = true;
    await job();
    const { version } = await list();
    expect(await refs()).not.toContain(SHOP_REF);
    t += 14 * MIN;
    expect(await read({ ifNot: (await list()).version }, false)).toMatchObject({
      unchanged: true,
    });
    t += MIN;
    const answer = await read({ ifNot: version }, false);
    expect("chats" in answer && answer.chats.map((c) => c.ref)).toContain(
      SHOP_REF
    );
    const { seq } = readMarksFile();
    await job();
    expect(readMarksFile().seq).toBe(seq + 1);
    expect(lines().at(-1)?.[1]).toBe("back in the chat list");
    // Once the model is back it is asked again, and the chat kept out again.
    isSpent = false;
    t += 10 * MIN;
    await job();
    expect(await refs()).not.toContain(SHOP_REF);
  });

  test("a caught chat with news is asked within the minute, once per 10 minutes; a listed one once a day", async () => {
    await job();
    t += 11 * MIN;
    wa.add(SHOP, { at: at(), id: "s2" });
    wa.add(ANA, { at: at(), id: "a2" });
    says = {};
    await job();
    expect(askedNames().slice(1)).toEqual([["Toy Shop"]]);
    expect(await refs()).toContain(SHOP_REF);
    t += DAY;
    await job();
    expect(askedNames().slice(2)).toEqual([["Ana"]]);
  });

  test("a message arriving while a call runs is still news", async () => {
    during = () => wa.add(SHOP, { at: at(), id: "s2", text: "Your code" });
    await job();
    t += 15 * MIN;
    expect(await refs()).toContain(SHOP_REF);
    await job();
    expect(asked[1]?.chats[0]?.messages.map((m) => m.text)).toEqual([
      "Sale!",
      "Your code",
    ]);
  });
});

describe("chat-filters: what it may cost", () => {
  /** `n` more chats, newest first by number. */
  const addChats = (n: number) => {
    const keys = Array.from({ length: n }, (_, i) => `4470000${1000 + i}@s`);
    wa = fakeMessaging(keys.map((chat) => ({ chat, members: [chat] })));
    for (const [i, chat] of keys.entries()) {
      wa.add(chat, { at: at(t - i * 1000), id: `x${i}` });
    }
  };

  test("15 chats a call, 4 calls a pass, 20 an hour even across a restart", async () => {
    addChats(400);
    await job();
    expect(asked.map((i) => i.chats.length)).toEqual([15, 15, 15, 15]);
    for (let i = 0; i < 6; i += 1) {
      restart();
      await job();
    }
    expect(asked).toHaveLength(20);
    t += 60 * MIN;
    await job();
    expect(asked).toHaveLength(24);
  });

  test("a reply that fails for its content is asked again in smaller calls, later each time; other chats go on", async () => {
    addChats(15);
    fails = "refused";
    const sizes = async (wait: number) => {
      t += wait;
      asked = [];
      await job();
      return asked.map((i) => i.chats.length);
    };
    expect(await sizes(0)).toEqual([15]);
    expect(await sizes(9 * MIN)).toEqual([]);
    // The job stops at each failure, so the others of the batch follow 10 minutes on.
    expect(await sizes(MIN)).toEqual([7]);
    expect(await sizes(10 * MIN)).toEqual([7]);
    fails = undefined;
    expect(await sizes(10 * MIN)).toEqual([1]);
    expect(await sizes(60 * MIN)).toEqual([3, 3, 3, 3]);
    expect(await sizes(MIN)).toEqual([2]);
    expect(await sizes(MIN)).toEqual([]);
  });

  test("a pause spends no hourly call and leaves every chat due", async () => {
    fails = "model_paused";
    await job();
    expect(readFilterReadings().calls).toHaveLength(0);
    fails = undefined;
    t += 10 * MIN;
    await job();
    expect(asked[1]?.chats).toHaveLength(2);
    expect(readFilterReadings().calls).toHaveLength(1);
  });
  test("a provider that is away, or a spent quota, pauses the job and blames no chat", async () => {
    fails = "http_500";
    await job();
    await job();
    expect(asked).toHaveLength(1);
    t += 10 * MIN;
    fails = undefined;
    isSpent = true;
    await job();
    expect(asked).toHaveLength(1);
    isSpent = false;
    t += 10 * MIN;
    await job();
    expect(asked[1]?.chats).toHaveLength(2);
    expect(await refs()).toEqual([wref(ANA)]);
  });

  test("a reading of a chat quiet for 30 days goes, unless it caught the chat", async () => {
    await job();
    t += 31 * DAY;
    wa.add(GARAGE_WA, { at: at(), id: "g1" });
    await job();
    const kept = FilterReadingsFile.parse(readJson(CHAT_FILTER_READINGS));
    expect(inOrder(Object.keys(kept.chats))).toEqual(
      inOrder([SHOP_REF, wref(GARAGE_WA)])
    );
    expect(askedNames().slice(1)).toEqual([["Garage"]]);
    expect(await refs()).not.toContain(SHOP_REF);
  });

  test("a readings file that doesn't read lists every chat", async () => {
    await job();
    await Bun.write(CHAT_FILTER_READINGS, '{"chats":{"x":1}}');
    expect(await refs()).toContain(SHOP_REF);
  });
});
