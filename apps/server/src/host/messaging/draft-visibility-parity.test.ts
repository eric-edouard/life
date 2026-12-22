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
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import type { Card } from "./chat-draft-visibility";
import { cardsStampOf, readVisibleCards } from "./chat-draft-visibility";

// One visibility function (plan 2026-12-18-unified-draft, decision 4): each case's reasons, and the chat page shows
// exactly the cards the function's `chatPage` reasons leave. Made-up chats and cards throughout.

const NOW = new Date("2026-12-09T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const ahead = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
/** A good-moment hold the gate keeps visible: urgent, important, actionable, strong evidence. */
const VISIBLE_HOLD = {
  readings: {
    canActNow: true,
    evidence: "strong",
    importance: "high",
    urgency: "high",
  },
  rules: ["bad moment"],
};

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
): Card => {
  const id = `dec_${String(n).padStart(12, "0")}`;
  const card: Card = {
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
const CASES: { card: Card; hiddenBy: DraftHiddenBy["why"][]; name: string }[] =
  [
    { card: cardOf(1), hiddenBy: [], name: "delivered" },
    { card: PENDING, hiddenBy: ["pending"], name: "pending" },
    {
      card: cardOf(3, {
        delivered: delivered("dec_000000000003", {
          until: ahead(MIN),
          verdict: "hold",
        }),
        state: "held",
      }),
      hiddenBy: ["held"],
      name: "held",
    },
    {
      card: cardOf(4, {
        delivered: delivered("dec_000000000004", {
          ...VISIBLE_HOLD,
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
      hiddenBy: [],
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
});

it("draft-readers-table: every reader shows each case as the one rule says (one draft, shown wherever it should be)", () => {
  const all = [
    "chatPage",
    "readMatter",
    "matterRow",
    "inbox",
    "push",
    "lifeThread",
  ] as const;
  // Which readers show each case. Screens of the chat hide what he put off; the places that list what he owes keep
  // it; pushes stay quieter than any screen; his conversation keeps his history (an answered card).
  const Shown: Record<string, readonly (typeof all)[number][]> = {
    answered: ["lifeThread"],
    deleted: [],
    delivered: all,
    held: [],
    "his typed card": all,
    later: ["readMatter", "matterRow", "inbox", "lifeThread"],
    pending: ["readMatter", "matterRow", "inbox"],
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

it("chat-page-unsafe-payment: an agent's payment draft whose evidence no longer holds leaves the chat page; his own typed card is never checked", () => {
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
  expect(shown.toSorted()).toStrictEqual([safe.id, typed.id]);
  expect(check).not.toHaveBeenCalledWith(typed);
});
