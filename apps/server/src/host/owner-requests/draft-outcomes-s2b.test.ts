import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";

import { DAY, HOUR } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_REQUEST_ANSWERED, pollOwnerRequests } from "../../events/events";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import {
  readSubmittedRequestVersion,
  readSubmittedRequestVersionAndClosures,
} from "../../memory/needs-owner/submitted-request-version-reads";
import { agentRequestOf } from "../../memory/owner-requests/owner-request-problems";
import { STALE_OWNER_REQUEST } from "../../memory/owner-requests/owner-request-version";
import {
  OWNER_REQUESTS,
  SubmittedRequestDetails,
} from "../../memory/owner-requests/submitted-request-events";
import {
  draftReplyOutcomeOf,
  isDroppedOf,
  isTakenOverOf,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readPendingOwnerRequests } from "../inbox/inbox";
import { readVisibleCards } from "../messaging/chat-draft-visibility";
import { answerWithResult } from "./answer-result";
import { undoOf } from "./answer-undo";

const must = <T>(value: T | undefined): T => {
  if (value === undefined) {
    throw new Error("expected defined value");
  }
  return value;
};

// Consumer-level tests for vertical 1 S2b:
// 1. Draft cards expose distinct non-outgoing options for "I'll handle it" (role: "take-over") and "No reply needed"
//    (closes: action "drop") without relying on labels, both bound into cardVersion.
// 2. "I'll handle it" sends nothing, keeps obligation and linked to-dos open, moves matter to owner control (`take`),
//    stops re-drafting until a source changes or hand-back, and reports outcome "take_over".
// 3. "No reply needed" sends nothing, closes linked step/to-do/matter as dropped (`remove`), and reports outcome
//    "no_reply_needed".
// 4. Stale cardVersion is refused with zero side effects for both options.
// 5. `readVisibleCards` caps a draft card's Later hold by its deadline.

const NOW = new Date("2026-12-18T10:00:00.000Z");

const clean = () => {
  setSystemTime();
  rmSync(CORRECTIONS, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(`${MATTER_LOG}.sqlite`, { force: true });
  rmSync(LEDGER, { force: true });
  rmSync(deliveriesFileOf(MATTER_LOG), { force: true });
};

beforeEach(() => {
  clean();
  setSystemTime(NOW);
});
afterEach(clean);

const call = (
  ref: string,
  answer: Parameters<typeof answerWithResult>[1],
  answerKey?: string
) =>
  answerWithResult(ref, answer, {
    ...(answerKey === undefined ? {} : { answerKey }),
    isHisPhone: true,
    reader: { clientId: "phone", kind: "app" as const },
    report: () => undefined,
  });

const readInboxCards = async () => {
  const res = await readPendingOwnerRequests(20, { his: true });
  if ("unchanged" in res) {
    throw new Error("expected full inbox response");
  }
  return res.requestsForOwner;
};

const seedDraftCard = (opts: {
  deadline?: string;
  id: string;
  matter?: string;
  options?: {
    icon?: "drop" | "no";
    id: string;
    label: string;
    outgoing?: true;
  }[];
  origin?: "typed";
  subject?: string;
}) => {
  const line = {
    ask: "Send reply to Nora",
    asker: opts.origin === "typed" ? "owner" : "agent_reply",
    at: NOW.toISOString(),
    context: "Nora asked whether dinner is still on at six.",
    deadline: opts.deadline ?? new Date(NOW.getTime() + 6 * HOUR).toISOString(),
    draft: {
      channel: "whatsapp" as const,
      chat: "whatsapp:nora@s.whatsapp.net",
      text: "Yes, see you at six.",
      to: "Nora",
    },
    id: opts.id,
    kind: "asked" as const,
    links: [],
    ...(opts.matter === undefined ? {} : { matter: opts.matter }),
    onSilence: null,
    options: opts.options ?? [
      { id: "send", label: "Send", outgoing: true as const },
      { icon: "drop" as const, id: "drop", label: "Don't send" },
    ],
    ...(opts.origin === undefined ? {} : { origin: opts.origin }),
    question: "Send this reply to Nora?",
    recommended: "send",
    schemaVersion: 3 as const,
    ...(opts.subject === undefined ? {} : { subject: opts.subject }),
    title: "Reply to Nora",
  };
  appendJsonl(OWNER_REQUESTS, SubmittedRequestDetails, [line]);
};

test("S2b take-over ('I'll handle it'): sends nothing, keeps obligation open, takes matter control, blocks re-drafting until hand-back", async () => {
  const matterId = "matter_2b0000000001";
  const todo1 = "entry_2b0000000001";
  const cardId = "dec_2b0000000001";

  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Reply to Nora about dinner" },
      at: "2026-12-18T09:00:00.000Z",
      id: todo1,
      target: "reminder:nora01",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      deadline: "2026-12-18T18:00:00.000Z",
      goal: "Confirm dinner time with Nora",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: todo1 },
      steps: [
        { kind: "todo_item", ref: todo1, text: "Reply to Nora about dinner" },
      ],
      title: "Dinner with Nora",
    },
  ]);
  seedDraftCard({ id: cardId, matter: matterId, subject: todo1 });

  const todoSpy = spyOn(
    await import("../acts/change-todo-item"),
    "changeMatterTodoItems"
  ).mockResolvedValue([]);

  try {
    const cards = await readInboxCards();
    const card = must(cards.find((c) => c.ref === cardId));
    expect(card).toBeDefined();

    // Wire options: DraftAnswerBar picks by role ("take-over") and `closes` ("No reply needed"), never by label.
    const takeOver = must(card.options.find((o) => o.role === "take-over"));
    const noReply = must(card.options.find((o) => o.closes !== undefined));
    expect(takeOver).toBeDefined();
    expect(takeOver.outgoing).toBeUndefined();
    expect(takeOver.closes).toBeUndefined();
    expect(takeOver.takesOver).toBe(true);
    expect(noReply).toBeDefined();
    expect(noReply.outgoing).toBeUndefined();
    expect(noReply.closes).toMatchObject({
      action: "drop",
      matter: { id: matterId },
      matterOutcome: "closes_matter",
      remainingSteps: 0,
      todoItems: [{ ref: todo1, text: "Reply to Nora about dinner" }],
    });

    // `readSubmittedRequestVersionAndClosures` (used by chat-page) matches inbox `cardVersion` and `closes`.
    const storedBefore = must(readAll().get(cardId));
    expect(storedBefore).toBeDefined();
    const versionAndClosures =
      await readSubmittedRequestVersionAndClosures(storedBefore);
    expect(versionAndClosures.cardVersion).toBe(card.cardVersion);
    expect(versionAndClosures.closures?.get(noReply.id)).toEqual(
      noReply.closes
    );

    // Stale cardVersion is refused with zero side effects.
    await expect(
      call(cardId, {
        cardVersion: "0000000000000000",
        options: [takeOver.id],
      })
    ).rejects.toThrow(STALE_OWNER_REQUEST);
    expect(readMatterById(matterId)?.control).toBe("life");
    expect(readMatterById(matterId)?.lifecycle).toBe("open");
    expect(todoSpy).not.toHaveBeenCalled();

    // Answering "I'll handle it" with matching cardVersion.
    const beforeCursor = Buffer.from(
      JSON.stringify({ at: NOW.getTime() - 1000 })
    ).toString("base64url");
    setSystemTime(new Date(NOW.getTime() + 1000));
    const result = await call(cardId, {
      cardVersion: card.cardVersion,
      options: [takeOver.id],
    });
    expect(result).toMatchObject({
      changed: {
        ended: undefined,
        options: [takeOver.id],
        outcome: "take_over",
        state: "answered",
      },
      send: null,
    });

    // Obligation stays open and linked to-do untouched, while matter moves to owner control (`take`).
    expect(todoSpy).not.toHaveBeenCalled();
    const matterAfter = readMatterById(matterId);
    expect(matterAfter?.lifecycle).toBe("open");
    expect(matterAfter?.control).toBe("owner");
    expect(matterAfter?.heldSince).toBeDefined();

    // Stored state distinguishes take-over from drop/no-reply, and Undo is disabled once matter control changed.
    const storedAfter = must(readAll().get(cardId));
    expect(storedAfter).toBeDefined();
    expect(isTakenOverOf(storedAfter)).toBe(true);
    expect(isDroppedOf(storedAfter)).toBe(false);
    expect(draftReplyOutcomeOf(storedAfter)).toBe("take_over");
    expect(undoOf({ ...storedAfter, state: "answered" })).toBeNull();

    // Asker hears his take-over pick (with no send and no end) in `requestForOwner.answered`.
    setSystemTime(new Date(NOW.getTime() + 2000));
    const polled = pollOwnerRequests(
      OWNER_REQUEST_ANSWERED,
      beforeCursor,
      "agent_reply"
    );
    expect(polled.events).toHaveLength(1);
    expect(polled.events[0]?.data.answer?.options).toEqual([takeOver.id]);
    expect(polled.events[0]?.data.end).toBeUndefined();
    expect(polled.events[0]?.data.send).toBeUndefined();

    // Re-drafting on the same matter is refused while unchanged and held by the owner.
    const repeat = agentRequestOf(
      {
        ask: "Send updated reply",
        draft: {
          channel: "whatsapp",
          text: "Still on for six?",
          to: "Nora",
        },
        options: [{ id: "send" }, { id: "drop" }],
        push: "none",
        recommended: "send",
        subject: todo1,
      },
      [storedAfter],
      { matter: matterId }
    );
    expect(repeat.problem).toContain("handle this reply himself");

    // Once the owner explicitly hands the matter back, drafting is permitted again.
    setSystemTime(new Date(NOW.getTime() + 5000));
    recordMatterControl(matterId, { kind: "hand_back" });
    const afterHandBack = agentRequestOf(
      {
        ask: "Send updated reply",
        draft: {
          channel: "whatsapp",
          text: "Still on for six?",
          to: "Nora",
        },
        options: [{ id: "send" }, { id: "drop" }],
        push: "none",
        recommended: "send",
        subject: todo1,
      },
      [storedAfter],
      { matter: matterId }
    );
    expect(afterHandBack.problem).toBeFalsy();
  } finally {
    todoSpy.mockRestore();
  }
});

test("S2b 'No reply needed': sends nothing, closes linked step and to-do as dropped, rejects stale version", async () => {
  const matterId = "matter_2b0000000002";
  const todo1 = "entry_2b0000000002";
  const cardId = "dec_2b0000000002";

  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Reply to Theo" },
      at: "2026-12-18T09:00:00.000Z",
      id: todo1,
      target: "reminder:theo01",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      deadline: "2026-12-18T18:00:00.000Z",
      goal: "Reply to Theo's check-in",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: todo1 },
      steps: [{ kind: "todo_item", ref: todo1, text: "Reply to Theo" }],
      title: "Theo check-in",
    },
  ]);
  seedDraftCard({ id: cardId, matter: matterId, subject: todo1 });

  const todoSpy = spyOn(
    await import("../acts/change-todo-item"),
    "changeMatterTodoItems"
  ).mockResolvedValue([]);

  try {
    const cards = await readInboxCards();
    const card = must(cards.find((c) => c.ref === cardId));
    expect(card).toBeDefined();
    const noReply = must(card.options.find((o) => o.closes !== undefined));
    expect(noReply).toBeDefined();

    // Stale cardVersion refuses "No reply needed" with zero side effects.
    await expect(
      call(cardId, {
        cardVersion: "ffffffffffffffff",
        options: [noReply.id],
      })
    ).rejects.toThrow(STALE_OWNER_REQUEST);
    expect(readMatterById(matterId)?.lifecycle).toBe("open");
    expect(todoSpy).not.toHaveBeenCalled();

    // Answering "No reply needed" closes the step and matter as dropped (todo removed, not ticked).
    const beforeCursor = Buffer.from(
      JSON.stringify({ at: NOW.getTime() - 1000 })
    ).toString("base64url");
    setSystemTime(new Date(NOW.getTime() + 1000));
    const result = await call(cardId, {
      cardVersion: card.cardVersion,
      options: [noReply.id],
    });
    expect(result).toMatchObject({
      changed: {
        ended: {
          at: new Date(NOW.getTime() + 1000).toISOString(),
        },
        options: [noReply.id],
        outcome: "no_reply_needed",
        state: "answered",
      },
      send: null,
    });

    expect(todoSpy).toHaveBeenCalledTimes(1);
    expect(todoSpy.mock.calls[0]?.[0]).toEqual([todo1]);
    expect(todoSpy.mock.calls[0]?.[2]).toBe("remove");

    const matterAfter = readMatterById(matterId);
    expect(matterAfter?.lifecycle).toBe("closed");

    const storedAfter = must(readAll().get(cardId));
    expect(storedAfter).toBeDefined();
    expect(isDroppedOf(storedAfter)).toBe(true);
    expect(isTakenOverOf(storedAfter)).toBe(false);
    expect(draftReplyOutcomeOf(storedAfter)).toBe("no_reply_needed");

    setSystemTime(new Date(NOW.getTime() + 2000));
    const polled = pollOwnerRequests(
      OWNER_REQUEST_ANSWERED,
      beforeCursor,
      "agent_reply"
    );
    expect(polled.events).toHaveLength(1);
    expect(polled.events[0]?.data.answer?.options).toEqual([noReply.id]);
    expect(polled.events[0]?.data.end).toEqual({});
  } finally {
    todoSpy.mockRestore();
  }
});

test("S2b 'No reply needed' on multi-step matter closes only its step and keeps matter open; standalone draft settles cleanly", async () => {
  const matterId = "matter_2b0000000003";
  const step1 = "entry_2b0000000003";
  const step2 = "entry_2b0000000004";
  const multiCardId = "dec_2b0000000003";
  const standaloneCardId = "dec_2b0000000004";
  const typedCardId = "dec_2b0000000005";

  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Reply to Clara" },
      at: "2026-12-18T09:00:00.000Z",
      id: step1,
      target: "reminder:clara01",
    }),
    action({
      after: { list: "Home", title: "Book train ticket" },
      at: "2026-12-18T09:05:00.000Z",
      id: step2,
      target: "reminder:clara02",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      goal: "Coordinate weekend trip",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: step1 },
      steps: [
        { kind: "todo_item", ref: step1, text: "Reply to Clara" },
        { kind: "todo_item", ref: step2, text: "Book train ticket" },
      ],
      title: "Weekend trip",
    },
  ]);
  seedDraftCard({ id: multiCardId, matter: matterId, subject: step1 });
  seedDraftCard({ id: standaloneCardId });
  seedDraftCard({
    id: typedCardId,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "cancel", label: "Cancel" },
    ],
    origin: "typed",
  });

  const todoSpy = spyOn(
    await import("../acts/change-todo-item"),
    "changeMatterTodoItems"
  ).mockResolvedValue([]);

  try {
    // Owner-composed typed card does NOT get synthetic take-over / no-reply options.
    const typedStored = readAll().get(typedCardId);
    expect(typedStored?.options.some((o) => o.takesOver === true)).toBe(false);

    const cards = await readInboxCards();
    const multiCard = must(cards.find((c) => c.ref === multiCardId));
    const multiNoReply = must(
      multiCard.options.find((o) => o.closes !== undefined)
    );
    expect(multiNoReply.closes).toMatchObject({
      action: "drop",
      matter: { id: matterId },
      matterOutcome: "keeps_matter_open",
      remainingSteps: 1,
      todoItems: [{ ref: step1, text: "Reply to Clara" }],
    });

    await call(multiCardId, {
      cardVersion: multiCard.cardVersion,
      options: [multiNoReply.id],
    });
    expect(todoSpy).toHaveBeenCalledTimes(1);
    expect(todoSpy.mock.calls[0]?.[0]).toEqual([step1]);
    expect(todoSpy.mock.calls[0]?.[2]).toBe("remove");
    expect(readMatterById(matterId)?.lifecycle).toBe("open");

    // Standalone draft (no matter) still exposes `closes` for DraftAnswerBar and settles cleanly.
    const standalone = must(cards.find((c) => c.ref === standaloneCardId));
    const standaloneNoReply = must(
      standalone.options.find((o) => o.closes !== undefined)
    );
    expect(standaloneNoReply.closes).toEqual({
      action: "drop",
      matter: null,
      matterOutcome: "no_matter",
      remainingSteps: 0,
      steps: [],
      todoItems: [],
    });
    expect(
      await readSubmittedRequestVersion(must(readAll().get(standaloneCardId)))
    ).toBe(standalone.cardVersion);
    const standaloneResult = await call(standaloneCardId, {
      cardVersion: standalone.cardVersion,
      options: [standaloneNoReply.id],
    });
    expect(standaloneResult).toMatchObject({
      changed: {
        outcome: "no_reply_needed",
        state: "answered",
      },
    });
  } finally {
    todoSpy.mockRestore();
  }
});

test("S2b chat draft visibility caps a Later hold by the card's deadline", async () => {
  const cardId = "dec_2b0000000006";
  const deadline = new Date(NOW.getTime() + 4 * HOUR).toISOString();
  seedDraftCard({ deadline, id: cardId });

  // Defer well past the card's deadline (simulating a hold written before a tighter deadline).
  await recordCorrection({
    kind: "deferred",
    ref: cardId,
    until: new Date(NOW.getTime() + 2 * DAY).toISOString(),
  });

  // Immediately after deferring: hidden while before the deadline-capped return time.
  const atNow = readVisibleCards(agentQuestionsNow(NOW), NOW, new Set());
  expect([...atNow.cards.values()].flat().some((c) => c.id === cardId)).toBe(
    false
  );

  // Once past the card's deadline-capped return time (still well before +2d): visible again.
  const justBeforeDeadline = new Date(NOW.getTime() + 3.5 * HOUR);
  const laterRead = readVisibleCards(
    agentQuestionsNow(justBeforeDeadline),
    justBeforeDeadline,
    new Set()
  );
  expect(
    [...laterRead.cards.values()].flat().some((c) => c.id === cardId)
  ).toBe(true);
});

test("S2b P1 safety: draft card whose subject is the matter with several steps closes nothing on 'No reply needed' and leaves plain-no 'drop' as drop-only", async () => {
  const matterId = "matter_2b0000000007";
  const todo1 = "entry_2b0000000007";
  const todo2 = "entry_2b0000000008";
  const cardDropId = "dec_2b0000000007";
  const cardNoReplyId = "dec_2b0000000008";

  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Pay garage deposit" },
      at: "2026-12-18T09:00:00.000Z",
      id: todo1,
      target: "reminder:car01",
    }),
    action({
      after: { list: "Home", title: "Pick up car" },
      at: "2026-12-18T09:05:00.000Z",
      id: todo2,
      target: "reminder:car02",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      goal: "Handle car repair",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: todo1 },
      steps: [
        { kind: "todo_item", ref: todo1, text: "Pay garage deposit" },
        { kind: "todo_item", ref: todo2, text: "Pick up car" },
      ],
      title: "Car repair",
    },
  ]);

  // Asker gave plain-no "Don't send" (`id: "drop"`), subject is the matter itself (not an open step).
  seedDraftCard({
    id: cardDropId,
    matter: matterId,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { icon: "drop", id: "drop", label: "Don't send" },
    ],
    subject: matterId,
  });
  seedDraftCard({
    id: cardNoReplyId,
    matter: matterId,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { icon: "drop", id: "drop", label: "Don't send" },
    ],
    subject: matterId,
  });

  const todoSpy = spyOn(
    await import("../acts/change-todo-item"),
    "changeMatterTodoItems"
  ).mockResolvedValue([]);

  try {
    const cards = await readInboxCards();
    const cardDrop = must(cards.find((c) => c.ref === cardDropId));
    expect(cardDrop).toBeDefined();

    // Plain-no "Don't send" keeps its old meaning: NO `closes` slot, no `end` act, removes nothing.
    const dropOpt = cardDrop.options.find((o) => o.id === "drop");
    expect(dropOpt).toBeDefined();
    expect(dropOpt?.closes).toBeUndefined();

    // Explicit synthesized "No reply needed" has empty `closes` (`no_matter`), never `allOpen`.
    const noReplyOpt = must(
      cardDrop.options.find((o) => o.closes !== undefined)
    );
    expect(noReplyOpt.id).toBe("no-reply");
    expect(noReplyOpt.closes).toEqual({
      action: "drop",
      matter: null,
      matterOutcome: "no_matter",
      remainingSteps: 0,
      steps: [],
      todoItems: [],
    });

    // Tapping "Don't send" records a plain drop and removes zero to-dos; matter stays open.
    await call(cardDropId, {
      cardVersion: cardDrop.cardVersion,
      options: ["drop"],
    });
    expect(todoSpy).not.toHaveBeenCalled();
    expect(readMatterById(matterId)?.lifecycle).toBe("open");

    // Tapping "No reply needed" when subject is the matter also removes zero to-dos and keeps matter open.
    const cardNoReply = must(cards.find((c) => c.ref === cardNoReplyId));
    const noReplyResult = await call(cardNoReplyId, {
      cardVersion: cardNoReply.cardVersion,
      options: ["no-reply"],
    });
    expect(noReplyResult).toMatchObject({
      changed: {
        ended: undefined,
        outcome: "no_reply_needed",
        state: "answered",
      },
      send: null,
    });
    expect(todoSpy).not.toHaveBeenCalled();
    expect(readMatterById(matterId)?.lifecycle).toBe("open");
  } finally {
    todoSpy.mockRestore();
  }
});
