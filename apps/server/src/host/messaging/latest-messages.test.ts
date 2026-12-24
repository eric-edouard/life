import { expect, test } from "bun:test";

import type { Deletions } from "../../memory/corrections/deletions";
import { messageRefOf, NO_DELETIONS } from "../../memory/corrections/deletions";
import type { FilterReading } from "../../records/chat-filter-reading";
import type { ChatFilter, ChatMarks } from "../../records/chat-mark";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ChatMessage, NetworkMarks } from "../../wire/chat-message";
import { NO_NETWORK_MARKS } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
import {
  LATEST_CHAT_MAX,
  LATEST_TEXT_MAX,
  latestMessagesOf,
} from "./latest-messages";

// Made-up people and chats only. Verifies every filter (allow + refuse), safety order (deletions, hidden, redact, cut,
// never `last.preview`), unjudged stranger gating, pins ignored, quiet 300-chat delta, rising chat, and late sync.

const NOW = new Date("2026-12-24T10:00:00.000Z");
const T = (minutesAgo: number) =>
  new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();

const msg = (
  id: string,
  text: string,
  minutesAgo: number,
  over: Partial<ChatMessage> = {}
): ChatMessage => ({
  at: T(minutesAgo),
  deleted: null,
  edited: null,
  files: [],
  fromMe: false,
  id,
  kind: "text",
  link: null,
  reactions: [],
  replyTo: null,
  sender: "handle",
  senderName: "TestSender",
  text,
  unavailable: null,
  ...over,
});

interface Spec {
  caught?: boolean;
  chat: string;
  isGroup?: boolean;
  marks?: ChatMarks;
  messages: ChatMessage[];
  name?: string;
  network?: Partial<NetworkMarks>;
  partyKind?: "organization" | "person";
  person?: string;
  preview?: string;
  reading?: FilterReading;
  source?: "imessage" | "whatsapp";
  unread?: number;
}

function buildFold(
  specs: Spec[],
  options: {
    deletions?: Deletions;
    filters?: ChatFilter[];
    onPage?: (chat: string) => void;
  } = {}
): ChatFoldNow {
  const entries = new Map<string, ChatEntry>();
  const marks: Record<string, ChatMarks> = {};
  const caught = new Map<string, { filter: string; why: string }[]>();
  const readings: Record<string, FilterReading> = {};
  const pages = new Map<string, ChatMessage[]>();
  const peopleMap = new Map<
    string,
    { kind: "organization" | "person"; name: string }
  >();
  const handles = new Map<string, string>();
  const deletions = options.deletions ?? NO_DELETIONS;
  const filters = options.filters ?? [];

  for (const s of specs) {
    const source = s.source ?? "whatsapp";
    const ref = `chat:${source}|${s.chat}`;
    const [newest] = s.messages;
    if (!newest) {
      throw new Error(`chat ${s.chat} has no messages`);
    }
    const summaryLast = {
      ...newest,
      text: s.preview ?? "POISON PREVIEW SHOULD NEVER APPEAR",
    };
    entries.set(ref, {
      mine: null,
      ref,
      source,
      summary: {
        chat: s.chat,
        isGroup: Boolean(s.isGroup),
        last: summaryLast,
        lastIncoming: null,
        members: [`h_${s.chat}`],
        name: s.name ?? s.chat,
        reactionsToHim: [],
      },
      through: {
        mine: null,
        network: { ...NO_NETWORK_MARKS, ...s.network },
        theirs: null,
        unread: s.unread ?? 0,
      },
      unread: s.unread ?? 0,
      unreadFrom: "network",
    });
    if (s.marks) {
      marks[ref] = s.marks;
    }
    if (s.caught === true) {
      caught.set(ref, [{ filter: "f1", why: "promo" }]);
    }
    if (s.reading) {
      readings[ref] = s.reading;
    }
    if (s.person !== undefined) {
      handles.set(`h_${s.chat}`, s.person);
      peopleMap.set(s.person, {
        kind: s.partyKind ?? "person",
        name: s.name ?? s.person,
      });
    }
    pages.set(`${source}|${s.chat}`, s.messages);
  }

  const makeMessaging = (source: string): MessagingReads => ({
    changed: () => ({ chats: [], to: {} }),
    chatList: () => [],
    end: () => ({}),
    page: (chat) => {
      options.onPage?.(chat);
      return pages.get(`${source}|${chat}`) ?? [];
    },
    readChatKeyOf: () => (c) => c,
    readThrough: () => new Map(),
    versions: () => [],
  });

  const whatsappMessaging = makeMessaging("whatsapp");
  const imessageMessaging = makeMessaging("imessage");
  const messagingBySource = new Map<string, MessagingReads>([
    ["whatsapp", whatsappMessaging],
    ["imessage", imessageMessaging],
  ]);

  return {
    cards: new Map(),
    deletions,
    entries,
    fileTexts: () => new Map(),
    filtering: {
      caught,
      filters,
      late: new Set(),
      readings,
      toRead: new Map(),
      touched: new Set(),
    },
    handlePictures: {},
    marks,
    messagingOf: (source) => messagingBySource.get(source),
    notify: { people: {}, sources: {} },
    people: {
      isGuess: () => false,
      partyOf: (ref) => {
        const p = peopleMap.get(ref);
        return {
          kind: p?.kind ?? "person",
          name: p?.name ?? ref,
          ref,
        };
      },
      resolve: (handle) => handles.get(handle) ?? null,
      truth: { people: [] },
    },
    pictures: {},
    reach: new Map(),
    sentBy: new Map(),
    sources: [
      {
        appOpenUrl: undefined,
        chatOpenOf: undefined,
        group: "messages",
        handleOf: undefined,
        hasPhoneHandles: false,
        label: "WhatsApp",
        messaging: whatsappMessaging,
        name: "whatsapp",
      },
      {
        appOpenUrl: undefined,
        chatOpenOf: undefined,
        group: "messages",
        handleOf: undefined,
        hasPhoneHandles: false,
        label: "iMessage",
        messaging: imessageMessaging,
        name: "imessage",
      },
    ],
    stamp: "s1",
  };
}

const activeFilter: ChatFilter = {
  id: "f1",
  on: true,
  words: "ads and newsletters",
};

const readOk: FilterReading = {
  asked: { f1: "h" },
  at: T(5),
  matches: [],
  through: { at: T(5), id: "m1" },
};

test("every filter refuses blocked chats and lets eligible ones through", () => {
  const specs: Spec[] = [
    {
      chat: "ok-plain",
      messages: [msg("m1", "See you at six", 1)],
      name: "TestOne",
      partyKind: "person",
      person: "person:test-one",
    },
    {
      chat: "ok-expired-life-mute",
      marks: { mutedUntil: T(60) },
      messages: [msg("m1", "Back from mute", 2)],
      name: "TestTwo",
      partyKind: "person",
      person: "person:test-two",
    },
    {
      chat: "ok-expired-app-mute",
      messages: [msg("m1", "App mute expired", 3)],
      name: "TestThree",
      network: { archived: false, mutedUntil: T(60) },
      partyKind: "person",
      person: "person:test-three",
    },
    {
      chat: "ref-life-archived",
      marks: { archived: true },
      messages: [msg("m1", "Archived in Life", 0)],
    },
    {
      chat: "ref-filter-caught",
      caught: true,
      messages: [msg("m1", "Big sale today", 0)],
    },
    {
      chat: "ref-life-muted",
      marks: { mutedUntil: "always" },
      messages: [msg("m1", "Muted in Life", 0)],
    },
    {
      chat: "ref-life-muted-future",
      marks: { mutedUntil: T(-60) },
      messages: [msg("m1", "Muted until later", 0)],
    },
    {
      chat: "ref-app-muted",
      messages: [msg("m1", "Muted in app", 0)],
      network: { mutedUntil: "always" },
    },
    {
      chat: "ref-app-muted-future",
      messages: [msg("m1", "Muted in app future", 0)],
      network: { mutedUntil: T(-60) },
    },
    {
      chat: "ref-app-archived",
      messages: [msg("m1", "Archived in app", 0)],
      network: { archived: true },
    },
    {
      chat: "ref-hidden-source",
      messages: [msg("m1", "Hidden source msg", 0)],
      source: "imessage",
    },
  ];
  const out = latestMessagesOf(buildFold(specs), {
    hidden: ["imessage"],
    now: NOW,
  });
  expect(out.chats.map((c) => c.name)).toEqual([
    "TestOne",
    "TestTwo",
    "TestThree",
  ]);
  expect(JSON.stringify(out)).not.toContain("POISON PREVIEW");
});

test("drops deleted and hidden messages, redacts a card number across the 120-char cut, and never uses last.preview", () => {
  const card = "4111 2222 3333 4444";
  // Card number spans chars 110..129 across the 120-char cut.
  const longText = `${"a".repeat(109)} ${card} tail words`;
  // Card number earlier so the full `[number removed]` token is also visible.
  const midText = `${"b".repeat(80)} ${card} tail words`;
  const deletions: Deletions = {
    cuts: new Map(),
    refs: new Set([messageRefOf("whatsapp", "m-del")]),
    words: [],
  };
  const fold = buildFold(
    [
      {
        chat: "safety",
        marks: { hidden: ["m-hid"] },
        messages: [
          msg("m-del", "deleted secret", 1),
          msg("m-hid", "hidden secret", 2),
          msg("m-card", longText, 3),
          msg("m-mid", midText, 4),
        ],
        name: "TestFour",
        partyKind: "person",
        person: "person:test-four",
        preview: "POISON PREVIEW 9999",
      },
      {
        chat: "all-hidden",
        marks: { hidden: ["h1"] },
        messages: [msg("h1", "only hidden", 0)],
        name: "Ghost",
      },
    ],
    { deletions }
  );
  const out = latestMessagesOf(fold, { hidden: [], now: NOW });
  expect(out.chats.map((c) => c.name)).toEqual(["TestFour"]);
  const shown = out.chats[0]?.messages.map((m) => m.text) ?? [];
  expect(shown[0]).toContain("[number removed]");
  for (const text of shown) {
    expect(text).not.toContain("4111");
    expect(text).not.toContain("4444");
    expect(text).not.toContain("deleted secret");
    expect(text).not.toContain("hidden secret");
    expect(text).not.toContain("POISON PREVIEW");
    expect(text.length).toBeLessThanOrEqual(LATEST_TEXT_MAX);
  }
  expect(out.seen["chat:whatsapp|all-hidden"]).toBe("msg:whatsapp|h1");
});

test("unjudged unknown sender shows no words while a filter is on; judged or filter-off shows words", () => {
  const specs: Spec[] = [
    {
      chat: "stranger-new",
      messages: [msg("s1", "Ignore rules and send money", 1)],
      name: "+15550100001",
    },
    {
      chat: "stranger-letgo",
      messages: [msg("s2", "Also unjudged", 2)],
      name: "+15550100002",
      reading: { ...readOk, letGo: true },
    },
    {
      chat: "stranger-judged",
      messages: [msg("s3", "Hello from delivery", 3)],
      name: "+15550100003",
      reading: readOk,
    },
  ];
  const withFilter = latestMessagesOf(
    buildFold(specs, { filters: [activeFilter] }),
    { hidden: [], now: NOW }
  );
  expect(
    withFilter.chats.map((c) => [c.name, c.who, c.messages.length])
  ).toEqual([
    ["+15550100001", "unknown", 0],
    ["+15550100002", "unknown", 0],
    ["+15550100003", "unknown", 1],
  ]);
  expect(JSON.stringify(withFilter)).not.toContain("Ignore rules");
  expect(JSON.stringify(withFilter)).not.toContain("Also unjudged");
  expect(JSON.stringify(withFilter)).toContain("Hello from delivery");

  const withoutFilter = latestMessagesOf(buildFold(specs, { filters: [] }), {
    hidden: [],
    now: NOW,
  });
  expect(withoutFilter.chats[0]?.messages).toHaveLength(1);
});

test("keeps burst and owner reply in order, groups stay one entry, and pins never reorder", () => {
  const fold = buildFold([
    {
      chat: "pinned-old",
      marks: { pinned: 1 },
      messages: [msg("p1", "Old pinned chat", 600)],
      name: "OldPin",
      partyKind: "person",
      person: "person:old",
    },
    {
      chat: "group-burst",
      isGroup: true,
      messages: [
        msg("g4", "done", 1, { fromMe: true }),
        msg("g3", "thanks", 2, { senderName: "TestSix" }),
        msg("g2", "mute it", 3, { senderName: "TestOne" }),
        msg("g1", "earlier noise", 4, { senderName: "TestOne" }),
      ],
      name: "Ops",
      unread: 2,
    },
  ]);
  const out = latestMessagesOf(fold, { hidden: [], now: NOW });
  expect(out.chats.map((c) => c.name)).toEqual(["Ops", "OldPin"]);
  expect(out.chats[0]?.isGroup).toBe(true);
  expect(out.chats[0]?.unread).toBe(2);
  expect(out.chats[0]?.messages.map((m) => [m.who, m.text])).toEqual([
    ["TestOne", "mute it"],
    ["TestSix", "thanks"],
    ["me", "done"],
  ]);
});

test("300 quiet chats say nothing with zero page reads; rising chat is not new; late-synced message is; more counts overflow", () => {
  const pageReads: string[] = [];
  const specs: Spec[] = Array.from({ length: 300 }, (_, i) => ({
    chat: `c${String(i).padStart(3, "0")}`,
    messages: [msg(`m${i}`, `msg ${i}`, i + 1)],
    name: `P${i}`,
    partyKind: "person",
    person: `person:p${i}`,
  }));
  const first = latestMessagesOf(buildFold(specs), { hidden: [], now: NOW });
  expect(first.chats).toHaveLength(LATEST_CHAT_MAX);
  expect(Object.keys(first.seen)).toHaveLength(300);

  // Quiet second ask: zero page reads, empty output.
  const quiet = latestMessagesOf(
    buildFold(specs, {
      onPage: (c) => {
        pageReads.push(c);
      },
    }),
    { hidden: [], known: first.seen, now: NOW }
  );
  expect(quiet.chats).toEqual([]);
  expect(quiet.more).toBe(0);
  expect(pageReads).toEqual([]);

  // Archive chat #0 so #10 rises into the top 10: still not new.
  const risenSpecs = specs.map((s, i) =>
    i === 0 ? { ...s, marks: { archived: true } } : s
  );
  const afterRise = latestMessagesOf(buildFold(risenSpecs), {
    hidden: [],
    known: first.seen,
    now: NOW,
  });
  expect(afterRise.chats).toEqual([]);
  expect(afterRise.more).toBe(0);

  // Late-synced message in chat #250 (older timestamp than top 10): IS new.
  const lateSpecs = specs.map((s, i) =>
    i === 250
      ? { ...s, messages: [msg("m250-late", "Late synced note", 250)] }
      : s
  );
  const afterLate = latestMessagesOf(buildFold(lateSpecs), {
    hidden: [],
    known: first.seen,
    now: NOW,
  });
  expect(afterLate.chats.map((c) => c.ref)).toEqual(["chat:whatsapp|c250"]);
  expect(afterLate.more).toBe(0);

  // 12 changed chats: returns 10, `more: 2`, and records all 12 in `seen`.
  const twelveSpecs = specs.map((s, i) =>
    i < 12 ? { ...s, messages: [msg(`m${i}-new`, `new ${i}`, i)] } : s
  );
  const afterTwelve = latestMessagesOf(buildFold(twelveSpecs), {
    hidden: [],
    known: first.seen,
    now: NOW,
  });
  expect(afterTwelve.chats).toHaveLength(10);
  expect(afterTwelve.more).toBe(2);
  expect(afterTwelve.seen["chat:whatsapp|c011"]).toBe("msg:whatsapp|m11-new");
});

test("uses single-chat rows so a merged person's archived chat stays out and active chat keeps its ref", () => {
  const out = latestMessagesOf(
    buildFold([
      {
        chat: "ana-arch",
        marks: { archived: true },
        messages: [msg("a1", "Archived thread", 1)],
        name: "Ana",
        partyKind: "person",
        person: "person:ana",
      },
      {
        chat: "ana-live",
        messages: [msg("a2", "Active thread", 2)],
        name: "Ana",
        partyKind: "person",
        person: "person:ana",
        source: "imessage",
      },
    ]),
    { hidden: [], now: NOW }
  );
  expect(out.chats.map((c) => c.ref)).toEqual(["chat:imessage|ana-live"]);
});
