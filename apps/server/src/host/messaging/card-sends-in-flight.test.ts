import {
  describe,
  expect,
  it,
  onTestFinished,
  setSystemTime,
  spyOn,
} from "bun:test";
import { rm } from "node:fs/promises";

import { LIFE_ASKER, OWNER_ASKER } from "../../core/life-names";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/submitted-request-version-reads";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { chatRefOf } from "../../memory/refs/refs";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  fakeMessaging,
  fakePeople,
  TAKES_ALL,
} from "../../test-data/messaging-fake";
import { answerWithResult } from "../owner-requests/answer-result";
import {
  cardSendsInFlight,
  endCardSendInFlight,
  noteCardPartSent,
} from "./card-sends-in-flight";
import type { ChatPeople, ChatReadDeps, MessagingSource } from "./chat-fold";
import { chatFoldReader } from "./chat-fold";
import type { ChatListAnswer } from "./chat-list";
import { chatListReader } from "./chat-list";
import type { CallSource } from "./chat-page";
import { chatPageReader } from "./chat-page";
import { pageTranslator } from "./message-translations";

// A card's send in flight on a chat page: each part his answer already sent names its card (`sentByCard`) as soon as
// it is confirmed, before the card's send line lands, so his phone hands each draft bubble over as its message arrives.
// Memory only: ending it leaves the page to the send line, and what is sent is the card's stored draft, untouched.
// Each step of the three-bubble send is a wire fixture the phone's E2E flow MS11 replays.

const CHAT = "33600000001@s.whatsapp.net";
const REF: string = chatRefOf("whatsapp", CHAT);
const CARD = "dec_000000000001";
/** His own typed card, and its words. */
const TYPED = "dec_000000000080";
const HIS_OWN = "Running ten minutes late";
const AT = "2026-12-09T11:59:00.000Z";
const WHERE = { channel: "whatsapp", chat: CHAT } as const;
const NONE: null = JSON.parse("null");
const BUBBLES = [
  "Perfect, see you there",
  "I'll bring the wine",
  "Table is at 8",
] as const;
/** A made-up reply in a language he doesn't read, and what each bubble says in his. */
const SPANISH = [
  "Perfecto, nos vemos allí a las ocho",
  "Yo llevo el vino y algo de postre para todos",
  "Guárdame un sitio, por favor",
] as const;
const IN_ENGLISH = [
  "Perfect, see you there at eight",
  "I'll bring the wine and some dessert for everyone",
  "Save me a seat, please",
] as const;
/** A made-up morning with Ben, his own message last. */
const HISTORY: readonly string[] = [
  "Are you up?",
  "Barely",
  "Coffee first",
  "The kitchen is full of boxes",
  "I can hardly reach the kettle",
  "That's what you get for buying a whole shop",
  "It was on sale",
  "It always is",
  "Fair enough",
  "Anna says hello, she's back from the coast",
  "She brought far too much cheese",
  "There's no such thing",
  "Morning! Did the new shelves arrive?",
  "The shop said before ten",
  "They did, all four of them",
  "Great, do they fit under the window?",
  "I measured it twice but I'm still not sure about the left side",
  "Just about, I had to move the lamp",
  "Send me a picture when they're up",
  "No rush",
  "Will do tonight",
  "Also, are we still on for the weekend?",
  "Anna wants to know how many of us there are",
  "Yes, four of us",
  "Perfect, I'll book the big table then",
  "They close early on Sundays, so let's not be late this time",
  "I'm never late",
  "Ha",
  "Sure",
  "Not now, I'm in a meeting",
];
/** What Life sends through, as a real WhatsApp chat takes it: its words are formatted. */
const WHATSAPP_SEND: NonNullable<MessagingSource["send"]> = {
  block: () => Promise.resolve(undefined),
  hasChatIndependentTakes: true,
  holds: (chats) => chats,
  limitMs: () => 0,
  markRead: () => Promise.resolve(),
  refusal: () => Promise.resolve(undefined),
  send: () => Promise.resolve([]),
  takes: () => ({
    ...TAKES_ALL,
    formatting: ["bold", "italic", "strikethrough", "unordered_list"],
  }),
};
/** A made-up photo, as a message carries it. */
const PHOTO = {
  kind: "photo",
  mime: "image/jpeg",
  name: "shelves.jpg",
  present: true,
  ref: "f-shelves",
} as const;
/** His three parts' ids, as the network gives them back. */
const PART_IDS: readonly string[] = ["out1", "out2", "out3"];

const ANSWERED: Partial<SubmittedRequestForOwner> = {
  answer: {
    at: AT,
    id: CARD,
    kind: "answered",
    options: ["send"],
    schemaVersion: OWNER_REQUESTS_VERSION,
    via: "connector",
  },
  state: "answered",
};

/** Ben's three-bubble draft card, open unless `more` says otherwise. */
const cardOf = (
  more: Partial<SubmittedRequestForOwner> = {}
): SubmittedRequestForOwner => ({
  asker: "agent_service",
  at: "2026-12-09T11:50:00.000Z",
  context: "Reply to Ben",
  deadline: "2026-12-10T09:00:00.000Z",
  draft: { bubbles: [...BUBBLES], ...WHERE, to: "Ben" },
  id: CARD,
  kind: "asked",
  links: [],
  matter: "mat_000000000001",
  onSilence: "wait",
  options: [
    { id: "send", label: "Send", outgoing: true },
    { id: "drop", label: "Don't send" },
  ],
  question: "Send this?",
  schemaVersion: OWNER_REQUESTS_VERSION,
  state: "open",
  title: "Reply to Ben",
  ...more,
});

/** The card while its send runs: every check passed at `at`, its draft being handed over. */
const startedCard = (
  at: string,
  more: Partial<SubmittedRequestForOwner> = {}
): SubmittedRequestForOwner =>
  cardOf({
    ...ANSWERED,
    sendStarted: {
      at,
      id: CARD,
      kind: "send-started",
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
    ...more,
  });

/** The card once its send line is written: every part sent. */
const sentCard = (): SubmittedRequestForOwner =>
  cardOf({
    ...ANSWERED,
    send: {
      at: "2026-12-09T12:00:03.000Z",
      eventId: "out1",
      id: CARD,
      kind: "sent",
      moreEventIds: ["out2", "out3"],
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  });

type Page = Awaited<ReturnType<ReturnType<typeof chatPageReader>>>;

interface PageFixture {
  /** His chat list as his phone reads it now (his phone's token: it may send from here). */
  chatsNow: () => Promise<ChatListAnswer>;
  /** His part `n` (from 1) lands in the chat, as the network gives it back, on a photo or not. */
  lands: (n: number, hasPhoto?: boolean) => void;
  /** Ben's chat page as his phone reads it now, as it goes on the wire. */
  pageNow: () => Promise<Page>;
  state: { cards: SubmittedRequestForOwner[]; stamp: string };
  /** His messages on the page, newest first, each with the card that sent it. */
  tagsOf: () => Promise<[string, string | null][]>;
}

const pageFixture = ({
  askedAt = "2026-12-09T11:40:00.000Z",
  bubbles = BUBBLES,
  hasHistory = false,
}: {
  askedAt?: string;
  bubbles?: readonly string[];
  /** More older messages than the page keeps drawn (24), read up to his own last one: what Ben asks is new to him. */
  hasHistory?: boolean;
} = {}): PageFixture => {
  const wa = fakeMessaging([{ chat: CHAT, members: ["+33600000001"] }]);
  if (hasHistory) {
    for (const [i, text] of HISTORY.entries()) {
      const fromMe = i % 3 === 2;
      wa.add(CHAT, {
        at: `2026-12-09T08:${String(i).padStart(2, "0")}:00.000Z`,
        fromMe,
        id: `old${i}`,
        sender: fromMe ? "me" : "+33600000001",
        text,
      });
    }
    const last = `old${HISTORY.length - 1}`;
    wa.through(CHAT, {
      delivered: last,
      mine: { at: "2026-12-09T08:29:00.000Z", id: last },
      theirs: last,
    });
  }
  wa.add(CHAT, {
    at: askedAt,
    id: "in1",
    sender: "+33600000001",
    text: "Dinner at 8 tonight?",
  });
  const state: PageFixture["state"] = {
    cards: [cardOf(ANSWERED)],
    stamp: "d0",
  };
  const fold = chatFoldReader(
    depsOf(state, [
      {
        label: "WhatsApp",
        messaging: wa.reads,
        name: "whatsapp",
        ...(hasHistory ? { send: WHATSAPP_SEND } : {}),
      },
    ])
  );
  // He reads English: only what he sent in another language keeps its translation.
  const translations = pageTranslator({
    now: (): Date => new Date("2026-12-09T12:00:00.000Z"),
    onAnswered: (): void => undefined,
    path: "/nonexistent/translations.sqlite",
    readability: () =>
      Promise.resolve((words: string) =>
        SPANISH.some((s): boolean => s === words) ? "foreign" : "reads"
      ),
    rule: () => ({ into: "en", languages: ["en"] }),
    stamp: "/nonexistent/stamp",
  });
  const page = chatPageReader(fold, (): CallSource[] => [], translations);
  const list = chatListReader(fold);
  const pageNow = async (): Promise<Page> =>
    JSON.parse(JSON.stringify(await page({ chat: REF })));
  onTestFinished((): void => endCardSendInFlight(CARD));
  return {
    chatsNow: async (): Promise<ChatListAnswer> =>
      JSON.parse(JSON.stringify(await list({}, true))),
    lands: (n: number, hasPhoto = false): void =>
      wa.add(CHAT, {
        at: `2026-12-09T12:00:0${n}.000Z`,
        files: hasPhoto ? [PHOTO] : [],
        fromMe: true,
        id: PART_IDS[n - 1] ?? "",
        sender: "me",
        text: bubbles[n - 1] ?? "",
      }),
    pageNow,
    state,
    tagsOf: async (): Promise<[string, string | null][]> =>
      (await pageNow()).messages
        .filter((m): boolean => m.fromMe)
        .map((m): [string, string | null] => [m.text, m.sentByCard]),
  };
};

/** The chat reads over `state`'s cards and `sources`. */
const depsOf = (
  state: PageFixture["state"],
  sources: MessagingSource[]
): ChatReadDeps => ({
  cards: (): SubmittedRequestForOwner[] => state.cards,
  chatPictures: (): Record<string, string> => ({}),
  deletions: (): typeof NO_DELETIONS => NO_DELETIONS,
  fileTexts: (): ReadonlyMap<string, { text?: string }> => new Map(),
  handlePictures: (): Record<string, Record<string, string>> => ({}),
  now: (): Date => new Date("2026-12-09T12:00:00.000Z"),
  ownerRequestsStamp: (): string => state.stamp,
  people: (): Promise<ChatPeople> =>
    Promise.resolve(
      fakePeople(
        { "+33600000001": "person:ben" },
        { "person:ben": { name: "Ben" } }
      )
    ),
  peopleStamp: (): string => "p0",
  sources: (): MessagingSource[] => sources,
  sync: (
    _after: number,
    names: readonly string[]
  ): ReturnType<ChatReadDeps["sync"]> => ({
    moved: [],
    // WhatsApp is up, so his phone may send the draft.
    reach: new Map(
      names.map((n: string): [string, { state: "ready" }] => [
        n,
        { state: "ready" },
      ])
    ),
    seq: 0,
  }),
});

describe("card-sends-in-flight on a chat page", () => {
  it("card-sends-in-flight-tags-each-part: a confirmed part's message names its card before the send line lands", async () => {
    const { lands, tagsOf } = pageFixture();
    noteCardPartSent(CARD, WHERE, ["out1"]);
    lands(1);
    expect(await tagsOf()).toStrictEqual([[BUBBLES[0], CARD]]);
    // Part 2 landed before its confirm reached Life: untagged until the confirm, then tagged.
    lands(2);
    expect(await tagsOf()).toStrictEqual([
      [BUBBLES[1], NONE],
      [BUBBLES[0], CARD],
    ]);
    noteCardPartSent(CARD, WHERE, ["out2"]);
    expect(await tagsOf()).toStrictEqual([
      [BUBBLES[1], CARD],
      [BUBBLES[0], CARD],
    ]);
    expect(cardSendsInFlight().get(CARD)?.ids).toStrictEqual(["out1", "out2"]);
  });

  // The owner, 31 Dec 2026: his answer over iMessage stood twice, then once. Messages shows a message while its send
  // still runs, before Life has its id.
  it("own-message-shown-before-its-id: a message its network shows first is its card's from the first read, never one of the same words he sent himself", async () => {
    // His network trims what he typed.
    const { lands, state, tagsOf } = pageFixture({
      bubbles: ["Ok :)", "Ok :)", "Ok :)"],
    });
    const draft = { ...WHERE, text: "Ok :) ", to: "Ben" };
    // The same words from another phone, after his tap and before Life hands anything over.
    state.cards = [cardOf({ ...ANSWERED, draft })];
    lands(1);
    expect(await tagsOf()).toStrictEqual([["Ok :)", NONE]]);
    // Handed over: only what shows from here on is the card's, and one message at most.
    state.cards = [startedCard("2026-12-09T12:00:02.400Z", { draft })];
    state.stamp = "d1";
    lands(2);
    lands(3);
    expect((await tagsOf()).map(([, by]) => by)).toStrictEqual([
      NONE,
      CARD,
      NONE,
    ]);
    // Another chat's send, or his edit of a sent message, takes nothing here.
    for (const other of [
      { ...draft, chat: "33600000009@s.whatsapp.net" },
      { ...draft, replacesMessage: "in1" },
    ]) {
      state.cards = [startedCard("2026-12-09T12:00:02.400Z", { draft: other })];
      state.stamp += "+";
      expect((await tagsOf()).map(([, by]) => by)).toStrictEqual([
        NONE,
        NONE,
        NONE,
      ]);
    }
  });

  it("own-bubbles-shown-before-their-ids: each bubble of a draft is taken once, one the network reworded too, and a third of the same words is not its own", async () => {
    for (const first of ["Ha", "Ha (reworded)"]) {
      const { lands, state, tagsOf } = pageFixture({
        bubbles: [first, "Ha", "Ha"],
      });
      const draft = { ...WHERE, bubbles: ["Ha", "Ha"], to: "Ben" };
      state.cards = [startedCard("2026-12-09T12:00:00.500Z", { draft })];
      noteCardPartSent(CARD, draft, ["out1"]);
      lands(1);
      lands(2);
      lands(3);
      expect((await tagsOf()).map(([, by]) => by)).toStrictEqual([
        NONE,
        CARD,
        CARD,
      ]);
      endCardSendInFlight(CARD);
    }
  });

  it("own-photo-shown-before-its-id: a draft's photo is its card's, with its caption or alone, and the next one is not", async () => {
    for (const text of ["All up!", undefined]) {
      const { lands, state, tagsOf } = pageFixture({
        bubbles: [text ?? "", ""],
      });
      const draft = {
        ...WHERE,
        files: [
          {
            mime: "image/jpeg",
            name: "shelves.jpg",
            path: "/made-up/shelves.jpg",
            sha256: "0".repeat(64),
            size: 1,
          },
        ],
        ...(text === undefined ? {} : { text }),
        to: "Ben",
      };
      state.cards = [startedCard("2026-12-09T12:00:00.500Z", { draft })];
      lands(1, true);
      lands(2, true);
      expect((await tagsOf()).map(([, by]) => by)).toStrictEqual([NONE, CARD]);
    }
  });

  it("own-message-of-a-send-that-may-have-gone: shown while it ran, it stays its card's once the send ends unknown; the same words after are not", async () => {
    const { lands, state, tagsOf } = pageFixture({
      bubbles: ["On my way", "On my way", "On my way"],
    });
    const draft = { ...WHERE, text: "On my way", to: "Ben" };
    lands(1);
    lands(3);
    state.cards = [
      startedCard("2026-12-09T12:00:00.500Z", {
        draft,
        send: {
          at: "2026-12-09T12:00:02.000Z",
          error: "may have gone: no confirmation",
          id: CARD,
          kind: "send-failed",
          schemaVersion: OWNER_REQUESTS_VERSION,
        },
      }),
    ];
    expect((await tagsOf()).map(([, by]) => by)).toStrictEqual([NONE, CARD]);
  });

  it("card-sends-in-flight-ends-on-the-send-line: once ended, the send line alone names the parts", async () => {
    const { lands, state, tagsOf } = pageFixture();
    noteCardPartSent(CARD, WHERE, ["out1"]);
    lands(1);
    lands(2);
    endCardSendInFlight(CARD);
    expect(cardSendsInFlight().has(CARD)).toBe(false);
    expect(await tagsOf()).toStrictEqual([
      [BUBBLES[1], NONE],
      [BUBBLES[0], NONE],
    ]);
    lands(BUBBLES.length);
    state.cards = [sentCard()];
    state.stamp = "d1";
    expect(await tagsOf()).toStrictEqual([
      [BUBBLES[2], CARD],
      [BUBBLES[1], CARD],
      [BUBBLES[0], CARD],
    ]);
  });

  it("draft-edited-in-place-wire: the card he edited by hand, as Ben's chat page reads it: the same card, his words in its last bubble", async () => {
    const { pageNow, state } = pageFixture();
    const edited = [BUBBLES[0], BUBBLES[1], `${BUBBLES[2]} Thanks!`];
    state.cards = [
      cardOf({
        bubblesByOwner: [2],
        draft: { bubbles: edited, ...WHERE, to: "Ben" },
        handEditedAt: "2026-12-09T11:55:00.000Z",
      }),
    ];
    const page = await pageNow();
    expect(page.drafts).toHaveLength(1);
    expect(page.drafts[0]).toMatchObject({
      bubblesByOwner: [2],
      handEditedAt: "2026-12-09T11:55:00.000Z",
      requestForOwner: CARD,
    });
    expectWire("read_messaging_chat_page_draft_edited", page);
  });

  it("draft-revised-from-chat-wire: Ben's chat page offers the draft's quick edits, shows his change redoing, then the card that revised it", async () => {
    const { pageNow, state } = pageFixture();
    setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
    onTestFinished((): void => {
      setSystemTime();
    });
    state.cards = [cardOf({ edits: ["Shorter", "Warmer"] })];
    const offered = await pageNow();
    expect(offered.drafts[0]).toMatchObject({
      edits: ["Shorter", "Warmer"],
      requestForOwner: CARD,
      revision: null,
    });
    expectWire("read_messaging_chat_page_draft_quick_edits", offered);
    expect(offered.drafts[0]?.isRevisable).toBe(true);
    // A draft Life or his own app made has no agent to change it: the page offers no change.
    for (const asker of [LIFE_ASKER, OWNER_ASKER]) {
      state.cards = [cardOf({ asker, edits: ["Shorter"] })];
      state.stamp = `own-${asker}`;
      expect((await pageNow()).drafts[0]?.isRevisable).toBe(false);
    }
    state.cards = [
      cardOf({
        edits: ["Shorter", "Warmer"],
        revision: {
          at: "2026-12-09T11:59:30.000Z",
          id: CARD,
          kind: "revision-asked",
          schemaVersion: OWNER_REQUESTS_VERSION,
          words: "Shorter",
        },
      }),
    ];
    state.stamp = "d1";
    const revising = await pageNow();
    expect(revising.drafts[0]?.revision).toStrictEqual({
      at: "2026-12-09T11:59:30.000Z",
      state: "redoing",
      words: "Shorter",
    });
    expectWire("read_messaging_chat_page_draft_revising", revising);
    state.cards = [
      cardOf({
        draft: { bubbles: ["See you at 8!"], ...WHERE, to: "Ben" },
        id: "dec_000000000002",
        revises: CARD,
      }),
    ];
    state.stamp = "d2";
    const revised = await pageNow();
    expect(revised.drafts).toHaveLength(1);
    expect(revised.drafts[0]).toMatchObject({
      requestForOwner: "dec_000000000002",
      revision: null,
    });
    expectWire("read_messaging_chat_page_draft_revised", revised);
  });

  it("card-sends-in-flight-ignores-a-draft-with-no-chat: nothing is kept for a part with no chat or no ids", () => {
    noteCardPartSent(CARD, { channel: "whatsapp" }, ["out1"]);
    noteCardPartSent(CARD, WHERE, []);
    expect(cardSendsInFlight().has(CARD)).toBe(false);
  });
});

describe("draft-send-in-place on the wire", () => {
  it("draft-send-in-place-wire: each step of a three-bubble send as Ben's chat page reads it", async () => {
    const { chatsNow, lands, pageNow, state } = pageFixture();
    state.cards = [cardOf()];
    expectWire("read_chat_list_draft_send", await chatsNow());
    const open = await pageNow();
    expect(open.drafts).toMatchObject([
      { draft: { bubbles: BUBBLES }, requestForOwner: CARD },
    ]);
    expectWire("read_messaging_chat_page_draft_bubbles", open);
    state.cards = [cardOf(ANSWERED)];
    state.stamp = "d1";
    const answered = await pageNow();
    expect(answered.drafts).toEqual([]);
    expectWire("read_messaging_chat_page_draft_answered", answered);
    noteCardPartSent(CARD, WHERE, ["out1"]);
    lands(1);
    expectWire("read_messaging_chat_page_draft_sending_1", await pageNow());
    noteCardPartSent(CARD, WHERE, ["out2"]);
    lands(2);
    expectWire("read_messaging_chat_page_draft_sending_2", await pageNow());
    noteCardPartSent(CARD, WHERE, ["out3"]);
    endCardSendInFlight(CARD);
    lands(BUBBLES.length);
    state.cards = [sentCard()];
    state.stamp = "d2";
    expectWire("read_messaging_chat_page_draft_sent", await pageNow());
  });

  // As his chats are: more messages than the page keeps drawn, one he hasn't read, words the network formats.
  it("draft-send-full-chat-wire: each step of a three-bubble send in a long chat with an unread message", async () => {
    const { chatsNow, lands, pageNow, state } = pageFixture({
      hasHistory: true,
    });
    state.cards = [cardOf()];
    expectWire("read_chat_list_draft_full", await chatsNow());
    const open = await pageNow();
    expectWire("read_messaging_chat_page_draft_full_open", open);
    expect(open.messages.length).toBe(HISTORY.length + 1);
    expect(open.readThrough.mine).toBe(`msg:whatsapp|old${HISTORY.length - 1}`);
    state.cards = [cardOf(ANSWERED)];
    state.stamp = "d1";
    expectWire("read_messaging_chat_page_draft_full_answered", await pageNow());
    noteCardPartSent(CARD, WHERE, ["out1"]);
    lands(1);
    expectWire(
      "read_messaging_chat_page_draft_full_sending_1",
      await pageNow()
    );
    noteCardPartSent(CARD, WHERE, ["out2"]);
    lands(2);
    expectWire(
      "read_messaging_chat_page_draft_full_sending_2",
      await pageNow()
    );
    noteCardPartSent(CARD, WHERE, ["out3"]);
    endCardSendInFlight(CARD);
    lands(BUBBLES.length);
    state.cards = [sentCard()];
    state.stamp = "d2";
    expectWire("read_messaging_chat_page_draft_full_sent", await pageNow());
  });

  // Regression case `own-message-over-draft`: his phone's E2E flow MS23 replays it.
  it.each([{ hasHistory: false }, { hasHistory: true }])(
    "own-message-over-draft-wire: his own message went, and the draft it took the place of is on no page (history: $hasHistory)",
    async ({ hasHistory }) => {
      const { chatsNow, lands, pageNow, state } = pageFixture({
        bubbles: [HIS_OWN],
        hasHistory,
      });
      lands(1);
      const typed = cardOf({
        ...ANSWERED,
        draft: { bubbles: [HIS_OWN], ...WHERE, to: "Ben" },
        id: TYPED,
        origin: "typed",
        send: {
          at: "2026-12-09T12:00:01.000Z",
          eventId: "out1",
          id: TYPED,
          kind: "sent",
          schemaVersion: OWNER_REQUESTS_VERSION,
        },
      });
      state.cards = [cardOf({ state: "withdrawn" }), typed];
      state.stamp = "d1";
      const page = await pageNow();
      expect(page.drafts).toEqual([]);
      expect(page.messages[0]).toMatchObject({
        sentByCard: TYPED,
        text: HIS_OWN,
      });
      if (hasHistory) {
        expectWire("read_messaging_chat_page_draft_full_own_message", page);
      } else {
        expectWire("read_messaging_chat_page_own_message", page);
        expectWire("read_chat_list_own_message", await chatsNow());
      }
    }
  );

  // The chat was quiet for more than an hour before it: its first message opens a date line.
  it("draft-send-keeps-translations-wire: each landed bubble carries the draft's own translation from its first read", async () => {
    const { lands, pageNow, state } = pageFixture({
      askedAt: "2026-12-09T10:20:00.000Z",
      bubbles: SPANISH,
    });
    const draft = {
      bubbles: [...SPANISH],
      ...WHERE,
      to: "Ben",
      translations: [...IN_ENGLISH],
    };
    // Newest first, as the page reads.
    const landsAs = async (words: readonly string[]): Promise<void> => {
      const { messages } = await pageNow();
      expect(messages.filter((m): boolean => m.fromMe)).toMatchObject(
        words.map((text) => ({ translation: { text } }))
      );
    };
    state.cards = [cardOf({ draft })];
    expectWire("read_messaging_chat_page_draft_translated", await pageNow());
    state.cards = [cardOf({ ...ANSWERED, draft })];
    state.stamp = "d1";
    expectWire(
      "read_messaging_chat_page_draft_translated_answered",
      await pageNow()
    );
    noteCardPartSent(CARD, draft, ["out1"]);
    lands(1);
    await landsAs([IN_ENGLISH[0]]);
    expectWire(
      "read_messaging_chat_page_draft_translated_sending_1",
      await pageNow()
    );
    noteCardPartSent(CARD, draft, ["out2"]);
    lands(2);
    await landsAs([IN_ENGLISH[1], IN_ENGLISH[0]]);
    expectWire(
      "read_messaging_chat_page_draft_translated_sending_2",
      await pageNow()
    );
    noteCardPartSent(CARD, draft, ["out3"]);
    endCardSendInFlight(CARD);
    lands(SPANISH.length);
    state.cards = [{ ...sentCard(), draft }];
    state.stamp = "d2";
    await landsAs(IN_ENGLISH.toReversed());
    expectWire(
      "read_messaging_chat_page_draft_translated_sent",
      await pageNow()
    );
  });
});

// The answer's own send: `answer-result.ts` notes each part as the network takes it (`handed`, with its id where the path
// knows it then) or confirms it, and ends the note once the send line is written.

/** A made-up two-option card into Ben's chat, asked as an agent would; its id. */
const askBen = async (): Promise<string> => {
  const draft = { channel: "whatsapp", text: "On my way", to: "Ben" };
  const { id } = await submitOwnerRequest(
    "planner",
    {
      context: "A made-up reason to ask.",
      deadline: "2026-06-03T09:00:00.000Z",
      draft: { ...draft, styleDigest: "none" },
      onSilence: "wait",
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Send Ben the message?",
      title: "Ask Ben",
    },
    undefined,
    (): Promise<typeof draft & { chat: string }> =>
      Promise.resolve({ ...draft, chat: CHAT })
  );
  return id;
};

/** The card's version as his app saw it. */
const versionOf = async (id: string): Promise<string> => {
  const card = agentQuestionsNow().find((c): boolean => c.id === id);
  return card === undefined ? "" : await readSubmittedRequestVersion(card);
};

describe("card-sends-in-flight from the answer", () => {
  it("card-sends-in-flight-from-the-answer: each part is noted as soon as it is handed, before its confirm, while the send runs; gone once the send line is written; the card's draft is what is sent", async () => {
    setSystemTime(new Date("2026-06-01T09:00:00.000Z"));
    onTestFinished((): void => {
      setSystemTime();
    });
    await rm(OWNER_REQUESTS, { force: true });
    onTestFinished((): Promise<void> => rm(OWNER_REQUESTS, { force: true }));
    const sends = spyOn(
      await import("../../memory/owner-requests/draft-send"),
      "sendDraft"
    );
    onTestFinished((): void => sends.mockRestore());
    const id = await askBen();
    const seen: unknown[] = [];
    sends.mockImplementation((_draft, _txn, { onStep }): Promise<string[]> => {
      // Regression `draft-shown-twice`: his message lands on the page as soon as the network took it, while the
      // bridge's confirm can take seconds more; it names its card from the handing, so his phone never shows it twice.
      onStep?.("handed", { eventId: "$ev1" });
      seen.push(structuredClone(cardSendsInFlight().get(id)));
      onStep?.("confirmed", { eventId: "$ev1", of: 2, part: 1 });
      seen.push(structuredClone(cardSendsInFlight().get(id)));
      // A path that knows the id only once confirmed: noted then.
      onStep?.("handed");
      seen.push(structuredClone(cardSendsInFlight().get(id)));
      onStep?.("confirmed", { eventId: "$ev2", of: 2, part: 2 });
      seen.push(structuredClone(cardSendsInFlight().get(id)));
      return Promise.resolve(["$ev1", "$ev2"]);
    });
    const result = await answerWithResult(
      id,
      { cardVersion: await versionOf(id), options: ["send"] },
      {
        answerKey: "tap-1",
        reader: { clientId: "test", kind: "app" },
        report: (): void => undefined,
      }
    );
    expect(seen).toMatchObject([
      { ...WHERE, ids: ["$ev1"] },
      { ...WHERE, ids: ["$ev1"] },
      { ...WHERE, ids: ["$ev1"] },
      { ...WHERE, ids: ["$ev1", "$ev2"] },
    ]);
    expect(cardSendsInFlight().has(id)).toBe(false);
    expect(result).toMatchObject({
      send: { eventId: "$ev1", moreEventIds: ["$ev2"], state: "sent" },
    });
    expect(sends.mock.calls.at(0)?.at(0)).toMatchObject({
      ...WHERE,
      text: "On my way",
    });
  });
});
