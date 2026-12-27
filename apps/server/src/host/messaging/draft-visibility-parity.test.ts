import { expect, it, onTestFinished, spyOn } from "bun:test";
import { rmSync } from "node:fs";

import { MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import * as payments from "../../memory/lookups/payment-evidence";
import type { DraftHiddenBy } from "../../memory/owner-requests/draft-visibility";
import {
  draftVisibilityOf,
  isShownTo,
} from "../../memory/owner-requests/draft-visibility";
import { FACE_ID_INLINE } from "../../memory/owner-requests/owner-request-delivery";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import type { ChatDraftCard } from "./chat-draft-visibility";
import { cardsStampOf, readVisibleCards } from "./chat-draft-visibility";

// One visibility function (plan 2026-12-18-unified-draft, decision 4): each case's reasons, and the chat page shows
// exactly the cards the function's `chatPage` reasons leave. Made-up chats and cards throughout.

const NOW = new Date("2026-12-09T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const ahead = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

const delivered = (
  id: string,
  over: Partial<NonNullable<SubmittedRequestForOwner["delivered"]>> = {}
): NonNullable<SubmittedRequestForOwner["delivered"]> => ({
  at: ago(MIN),
  id,
  kind: "delivered",
  schemaVersion: OWNER_REQUESTS_VERSION,
  verdict: "deliver",
  ...over,
});

/** An agent's card with a draft into its own made-up chat, number `n`. */
const cardOf = (
  n: number,
  over: Partial<SubmittedRequestForOwner> = {}
): ChatDraftCard => {
  const id = `dec_${String(n).padStart(12, "0")}`;
  const card: ChatDraftCard = {
    agent: "agt_0b0b",
    ask: "Send Noa the reply.",
    asker: "agent_service",
    at: ago(MIN),
    context: "A made-up reason to ask.",
    deadline: ahead(30 * MIN),
    delivered: delivered(id),
    draft: {
      channel: "whatsapp",
      chat: `3360000010${n}@s.whatsapp.net`,
      text: "See you at eight",
      to: "Noa",
    },
    id,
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
    title: "Reply to Noa",
    ...over,
  };
  return card;
};

const PENDING = cardOf(2, { delivered: undefined });
const CASES: {
  card: ChatDraftCard;
  hiddenBy: DraftHiddenBy["why"][];
  name: string;
}[] = [
  { card: cardOf(1), hiddenBy: [], name: "delivered" },
  { card: PENDING, hiddenBy: ["pending"], name: "pending" },
  {
    card: cardOf(3, {
      delivered: delivered("dec_000000000003", {
        rules: [FACE_ID_INLINE],
        until: ahead(MIN),
        verdict: "hold",
      }),
      state: "held",
    }),
    hiddenBy: ["held"],
    name: "held unseen (an inline Face ID check)",
  },
  {
    card: cardOf(4, {
      delivered: delivered("dec_000000000004", {
        rules: ["quiet"],
        until: ahead(MIN),
        verdict: "hold",
      }),
    }),
    hiddenBy: [],
    name: "visible while held",
  },
  {
    card: cardOf(5, {
      delivered: delivered("dec_000000000005", { verdict: "send_back" }),
      state: "sent_back",
    }),
    hiddenBy: ["sent back"],
    name: "sent back",
  },
  { card: cardOf(6), hiddenBy: ["later"], name: "later" },
  {
    card: cardOf(7, { state: "waiting" }),
    hiddenBy: ["waiting"],
    name: "waiting",
  },
  { card: cardOf(8), hiddenBy: ["deleted"], name: "deleted" },
  {
    card: cardOf(9, {
      agent: undefined,
      ask: undefined,
      delivered: undefined,
      origin: "typed",
    }),
    hiddenBy: ["typed"],
    name: "his typed card",
  },
  {
    card: cardOf(10, { state: "answered" }),
    hiddenBy: ["not open"],
    name: "answered",
  },
];
const LATER = "dec_000000000006";
const DELETED = new Set(["dec_000000000008"]);

it("draft-visibility-parity: each case's reasons, and the chat page shows exactly the cards its reasons leave", () => {
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: NOW.toISOString(),
      kind: "deferred",
      ref: LATER,
      schemaVersion: 1,
      until: ahead(MIN),
    },
  ]);
  onTestFinished(() => rmSync(CORRECTIONS, { force: true }));
  const cards = CASES.map((c) => c.card);
  const shown = new Set(
    [...readVisibleCards(cards, NOW, DELETED).cards.values()].flatMap((list) =>
      list.map((c) => c.id)
    )
  );
  for (const { card, hiddenBy, name } of CASES) {
    const v = draftVisibilityOf(card, {
      deleted: DELETED,
      laterUntil: card.id === LATER ? ahead(MIN) : undefined,
      now: NOW,
    });
    expect(
      v.hiddenBy.map((h) => h.why),
      name
    ).toEqual(hiddenBy);
    expect(shown.has(card.id), name).toBe(isShownTo("chatPage", v));
  }
  // `read_matter` keeps a card the gate has not read yet and one he put off, unlike the chat page.
  const pending = draftVisibilityOf(PENDING, {
    deleted: DELETED,
    now: NOW,
  });
  expect([
    isShownTo("chatPage", pending),
    isShownTo("readMatter", pending),
  ]).toEqual([false, true]);
});

it("cards-stamp-moves-on-edit: his hand edit moves the chat's card stamp (open pages and the chat list redraw it), with the same card id", () => {
  const card = { id: "dec_0000000000e1" };
  const before = cardsStampOf({ cards: new Map([["chat:a", [card]]]) });
  const edited = { ...card, handEditedAt: NOW.toISOString() };
  const after = cardsStampOf({ cards: new Map([["chat:a", [edited]]]) });
  expect(after).not.toEqual(before);
  expect(JSON.stringify(after)).toContain("dec_0000000000e1");
  // So does a message that stopped its send: the version he answers with moved.
  const notSent: ChatDraftCard["notSent"] = {
    at: NOW.toISOString(),
    error: "not sent: someone wrote in Noa since this draft was written",
    id: card.id,
    kind: "send-failed",
    schemaVersion: OWNER_REQUESTS_VERSION,
    wrote: {
      at: NOW.toISOString(),
      by: "Noa",
      id: "whatsapp:1",
      sameSecond: [],
      text: "Where are you?",
    },
  };
  expect(
    cardsStampOf({ cards: new Map([["chat:a", [{ ...card, notSent }]]]) })
  ).not.toEqual(before);
});

it("draft-readers-table: every reader shows each case as the one rule says (one draft, shown wherever it should be)", () => {
  const all = [
    "chatPage",
    "readMatter",
    "matterRow",
    "openRequests",
    "push",
    "lifeThread",
  ] as const;
  // Which readers show each case. Screens of the chat hide what he put off; the places that list what he owes keep
  // it; pushes stay quieter than any screen; his conversation keeps his history (an answered card).
  const Shown: Record<string, readonly (typeof all)[number][]> = {
    answered: ["lifeThread"],
    deleted: [],
    delivered: all,
    "held unseen (an inline Face ID check)": [],
    // Its bubble stands in its own chat.
    "his typed card": all.filter((r) => r !== "chatPage"),
    later: ["readMatter", "matterRow", "openRequests", "lifeThread"],
    pending: ["readMatter", "matterRow", "openRequests"],
    "sent back": [],
    "visible while held": all,
    waiting: [],
  };
  for (const { card, name } of CASES) {
    const v = draftVisibilityOf(card, {
      deleted: DELETED,
      laterUntil: card.id === LATER ? ahead(MIN) : undefined,
      now: NOW,
    });
    expect(
      all.filter((r) => isShownTo(r, v)),
      name
    ).toEqual([...(Shown[name] ?? [])]);
  }
  // An agent's payment card whose evidence no longer holds (a message he deleted): no reader shows it.
  const unsafe = draftVisibilityOf(cardOf(1), {
    deleted: DELETED,
    isUnsafe: true,
    now: NOW,
  });
  expect(all.filter((r) => isShownTo(r, unsafe))).toEqual([]);
});

it("chat-page-unsafe-payment: an agent's payment draft whose evidence no longer holds leaves the chat page; his own typed card is never checked, nor a draft there", () => {
  const safe = cardOf(1);
  const unsafe = cardOf(2);
  const typed = cardOf(3, { origin: "typed" });
  const check = spyOn(
    payments,
    "readPaymentEvidenceProblem"
  ).mockImplementation((c) =>
    "id" in c && c.id === unsafe.id
      ? "the cited message was deleted"
      : undefined
  );
  onTestFinished(() => check.mockRestore());
  const shown = [
    ...readVisibleCards([safe, unsafe, typed], NOW, DELETED).cards.values(),
  ].flatMap((list) => list.map((c) => c.id));
  expect(shown.toSorted()).toStrictEqual([safe.id]);
  expect(check).not.toHaveBeenCalledWith(typed);
});
