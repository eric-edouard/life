import { describe, expect, it, onTestFinished, spyOn } from "bun:test";

import { MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import type { Deletions } from "../../memory/corrections/deletions";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import * as payments from "../../memory/lookups/payment-evidence";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import { chatRefOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { fakeMessaging, fakePeople } from "../../test-data/messaging-fake";
import type { ChatPeople, ChatReadDeps, MessagingSource } from "./chat-fold";
import { chatFoldReader } from "./chat-fold";
import type { ChatListAnswer, ChatRow } from "./chat-list";
import { chatListReader } from "./chat-list";
import type { CallSource } from "./chat-page";
import { chatPageReader } from "./chat-page";

const NOW: Date = new Date("2026-12-09T12:00:00.000Z");
const ELEVEN_MINUTES = 11;
const THIRTY_MINUTES = 30;
const ELEVEN_MIN: number = ELEVEN_MINUTES * MIN;
const THIRTY_MIN: number = THIRTY_MINUTES * MIN;
const CHAT = "33600000009@s.whatsapp.net";
const GROUP = "120363000000000009@g.us";
const REF: string = chatRefOf("whatsapp", CHAT);
const NO_VALUE: null = JSON.parse("null");

const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const ahead = (ms: number): string =>
  new Date(NOW.getTime() + ms).toISOString();

const makeCard = (
  more: Partial<SubmittedRequestForOwner> = {}
): SubmittedRequestForOwner => ({
  asker: "agent_service",
  at: ago(MIN),
  context: "Reply to Mali",
  deadline: ahead(THIRTY_MIN),
  draft: {
    channel: "whatsapp",
    chat: CHAT,
    text: "See you at 8",
    to: "Mali",
  },
  id: "dec_000000000010",
  kind: "asked",
  links: [],
  onSilence: "wait",
  options: [
    { id: "send", label: "Send", outgoing: true },
    { id: "skip", label: "Skip" },
  ],
  question: "Send this?",
  schemaVersion: OWNER_REQUESTS_VERSION,
  state: "open",
  title: "Reply to Mali",
  ...more,
});

const makeFoldFixture = (): {
  deps: ChatReadDeps;
  state: {
    cards: SubmittedRequestForOwner[];
    nowMs: number;
    stamp: string;
  };
} => {
  const wa = fakeMessaging([
    { chat: CHAT, members: ["+33600000009"] },
    {
      chat: GROUP,
      isGroup: true,
      members: ["+33600000009", "+33600000002"],
      name: "Crew",
    },
  ]);
  wa.add(CHAT, {
    at: ago(MIN),
    id: "m2",
    sender: "+33600000009",
    text: "Dinner?",
  });
  wa.add(GROUP, {
    at: ago(MIN),
    id: "g1",
    sender: "+33600000002",
    text: "Who is in?",
  });
  const state: {
    cards: SubmittedRequestForOwner[];
    nowMs: number;
    stamp: string;
  } = { cards: [], nowMs: NOW.getTime(), stamp: "d0" };
  const sources: MessagingSource[] = [
    { label: "WhatsApp", messaging: wa.reads, name: "whatsapp" },
  ];
  const deps: ChatReadDeps = {
    cards: (): SubmittedRequestForOwner[] => state.cards,
    chatPictures: (): Record<string, string> => ({}),
    deletions: (): Deletions => NO_DELETIONS,
    fileTexts: (): ReadonlyMap<
      string,
      { durationMs?: number; text?: string }
    > => new Map(),
    handlePictures: (): Record<string, Record<string, string>> => ({}),
    now: (): Date => new Date(state.nowMs),
    ownerRequestsStamp: (): string => state.stamp,
    people: (): Promise<ChatPeople> =>
      Promise.resolve(
        fakePeople(
          { "+33600000009": "person:mali" },
          { "person:mali": { name: "Mali" } }
        )
      ),
    peopleStamp: (): string => "p0",
    sources: (): MessagingSource[] => sources,
    sync: (_after: number, names: readonly string[]) => ({
      moved: [],
      reach: new Map(
        names.map((n: string): [string, { state: "unknown" }] => [
          n,
          { state: "unknown" },
        ])
      ),
      seq: 0,
    }),
  };
  return { deps, state };
};

const listRowsOf = (
  answer: ChatListAnswer
): Exclude<ChatListAnswer, { unchanged: true }> => {
  if ("unchanged" in answer) {
    throw new Error("expected changed chat list");
  }
  return answer;
};

const deliveredAndContestedCards = (): SubmittedRequestForOwner[] => [
  makeCard({
    agent: "agt_1",
    ask: "Reply",
    delivered: {
      at: ago(MIN),
      id: "dec_delivered",
      kind: "delivered",
      schemaVersion: OWNER_REQUESTS_VERSION,
      verdict: "deliver",
    },
    draft: {
      channel: "whatsapp",
      chat: CHAT,
      text: "Delivered reply",
      to: "Mali",
      translation: "Translated reply",
    },
    id: "dec_delivered",
    state: "open",
  }),
  makeCard({
    agent: "agt_2",
    ask: "Contest",
    contests: "dec_delivered",
    draft: {
      channel: "whatsapp",
      chat: CHAT,
      text: "Contested reply",
      to: "Mali",
    },
    id: "dec_waiting",
    state: "waiting",
  }),
];

const withdrawnAndTypedCards = (): SubmittedRequestForOwner[] => [
  makeCard({ id: "dec_delivered", state: "withdrawn" }),
  makeCard({ agent: "agt_1", ask: "Held", id: "dec_held", state: "held" }),
  makeCard({
    draft: {
      channel: "whatsapp",
      chat: CHAT,
      text: "Typed reply",
      to: "Mali",
    },
    id: "dec_typed",
    origin: "typed",
    state: "open",
  }),
];

const rowDraftByRef = (
  answer: ChatListAnswer,
  ref: string
): ChatRow["draft"] | undefined =>
  listRowsOf(answer).chats.find((r): boolean => r.ref === ref)?.draft;

describe("agent reply decisions in chat", () => {
  it("preserves a choice that needs a note on the real chat page", async () => {
    const { deps, state } = makeFoldFixture();
    state.cards = deliveredAndContestedCards();
    const note = { id: "note", label: "Explain", takes: "note" } as const;
    state.cards[0]?.options.push(note);
    const page = chatPageReader(chatFoldReader(deps), (): CallSource[] => []);
    expect((await page({ chat: REF })).drafts[0]?.options.at(-1)).toMatchObject(
      note
    );
  });
});

const laterFixture = (): ReturnType<typeof makeFoldFixture> & {
  list: ReturnType<typeof chatListReader>;
  page: ReturnType<typeof chatPageReader>;
  later: (until: string) => void;
} => {
  const { deps, state } = makeFoldFixture();
  const fold = chatFoldReader(deps);
  const list = chatListReader(fold);
  const page = chatPageReader(fold, (): CallSource[] => []);
  state.cards = deliveredAndContestedCards();
  const later = (until: string): void =>
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: NOW.toISOString(),
        kind: "deferred",
        ref: "dec_delivered",
        schemaVersion: 1,
        until,
      },
    ]);
  onTestFinished(() => later(NOW.toISOString()));
  return { deps, state, list, page, later };
};

describe("agent reply Later", () => {
  it("hides a deferred reply after restart and restores it on undo", async () => {
    const { deps, page, later } = laterFixture();
    later(ahead(MIN));
    const fresh = chatPageReader(chatFoldReader(deps), (): CallSource[] => []);
    expect((await fresh({ chat: REF })).drafts).toEqual([]);
    expect((await page({ chat: REF })).drafts).toEqual([]);
    later(NOW.toISOString());
    expect((await page({ chat: REF })).drafts).not.toEqual([]);
  });
  it("updates the list and page on defer and expiry with no request write", async () => {
    const { state, list, page, later } = laterFixture();
    const before = listRowsOf(await list({}, true));
    expect((await page({ chat: REF })).drafts).not.toEqual([]);
    later(ahead(MIN));
    const hidden = listRowsOf(await list({ ifNot: before.version }, true));
    expect(rowDraftByRef(hidden, REF)).toBeNull();
    expect((await page({ chat: REF })).drafts).toEqual([]);
    state.nowMs += MIN;
    expect((await page({ chat: REF })).drafts).not.toEqual([]);
    expect(
      rowDraftByRef(await list({ ifNot: hidden.version }, true), REF)
    ).not.toBeNull();
  });
});

describe("chat list and page pending draft timeout invalidation", () => {
  it("hides pending agent drafts until past PENDING_FOR, invalidating warm caches on clock transition", async () => {
    const { deps, state } = makeFoldFixture();
    const fold = chatFoldReader(deps);
    const list = chatListReader(fold);
    const page = chatPageReader(fold, (): CallSource[] => []);
    state.cards = [
      makeCard({ agent: "agt_1", ask: "Reply", id: "dec_pending" }),
    ];
    const pending = listRowsOf(await list({}, true));
    const pendingPage = await page({ chat: REF });
    state.nowMs = NOW.getTime() + ELEVEN_MIN;
    const timedOut = await list({ ifNot: pending.version }, true);
    expect([
      rowDraftByRef(pending, REF),
      pendingPage.drafts[0] ?? null,
      rowDraftByRef(timedOut, REF),
      (await page({ chat: REF })).drafts[0]?.requestForOwner,
    ]).toStrictEqual([
      NO_VALUE,
      NO_VALUE,
      { by: "agent", preview: "See you at 8", requestForOwner: "dec_pending" },
      "dec_pending",
    ]);
  });
});

describe("chat list and page held, contested and typed draft visibility", () => {
  it("hides contested and held agent drafts, keeps delivered drafts over contested ones, and preserves owner typed drafts", async () => {
    const { deps, state } = makeFoldFixture();
    const fold = chatFoldReader(deps);
    const list = chatListReader(fold);
    const page = chatPageReader(fold, (): CallSource[] => []);
    state.cards = deliveredAndContestedCards();
    const delivered = listRowsOf(await list({}, true));
    const deliveredPage = await page({ chat: REF });
    state.stamp = "d2";
    state.cards = withdrawnAndTypedCards();
    expect([
      rowDraftByRef(delivered, REF),
      deliveredPage.drafts[0]?.draft?.translation,
      rowDraftByRef(await list({ ifNot: delivered.version }, true), REF),
    ]).toStrictEqual([
      {
        by: "agent",
        preview: "Delivered reply",
        requestForOwner: "dec_delivered",
      },
      "Translated reply",
      { by: "agent", preview: "Typed reply", requestForOwner: "dec_typed" },
    ]);
  });
});

describe("unsafe payment draft", () => {
  it("warm-fold-unsafe-payment: a payment draft whose cited message its source deleted (no line of Life's) leaves a warm fold's page and list, and the stamp moves", async () => {
    const { deps, state } = makeFoldFixture();
    state.cards = deliveredAndContestedCards();
    const fold = chatFoldReader(deps);
    const page = chatPageReader(fold, (): CallSource[] => []);
    // The cards whose cited message is gone at its source.
    const gone = new Set<string>();
    const check = spyOn(
      payments,
      "readPaymentEvidenceProblem"
    ).mockImplementation((c) =>
      [...gone].some((id) => JSON.stringify(c).includes(id))
        ? "the cited message was deleted"
        : undefined
    );
    onTestFinished(() => check.mockRestore());
    const before = await fold();
    expect((await page({ chat: REF })).drafts).not.toEqual([]);
    // The message goes at its source: no request line, no correction, the same clock.
    gone.add("dec_delivered");
    const after = await fold();
    expect([...after.cards.values()].flat().map((c) => c.id)).not.toContain(
      "dec_delivered"
    );
    expect(after.stamp).not.toBe(before.stamp);
    expect((await page({ chat: REF })).drafts).toEqual([]);
  });
});
