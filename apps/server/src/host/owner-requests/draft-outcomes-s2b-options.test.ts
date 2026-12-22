import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";

import { HOUR } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import {
  optionProblemsOf,
  requestSubmissionProblemsOf,
} from "../../memory/owner-requests/owner-request-problems";
import {
  OWNER_REQUESTS,
  SubmittedRequestDetails,
} from "../../memory/owner-requests/submitted-request-events";
import {
  actOf,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { readPendingOwnerRequests } from "../inbox/inbox";
import { answerWithResult } from "./answer-result";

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
  id: string;
  options?: {
    icon?: "drop" | "no";
    id: string;
    label: string;
    outgoing?: true;
  }[];
}) => {
  const line = {
    ask: "Send reply to Nora",
    asker: "agent_reply",
    at: NOW.toISOString(),
    context: "Nora asked whether dinner is still on at six.",
    deadline: new Date(NOW.getTime() + 6 * HOUR).toISOString(),
    draft: {
      channel: "whatsapp" as const,
      chat: "whatsapp:nora@s.whatsapp.net",
      text: "Yes, see you at six.",
      to: "Nora",
    },
    id: opts.id,
    kind: "asked" as const,
    links: [],
    onSilence: null,
    options: opts.options ?? [
      { id: "send", label: "Send", outgoing: true as const },
      { icon: "drop" as const, id: "drop", label: "Don't send" },
    ],
    question: "Send this reply to Nora?",
    recommended: "send",
    schemaVersion: 3 as const,
    title: "Reply to Nora",
  };
  appendJsonl(OWNER_REQUESTS, SubmittedRequestDetails, [line]);
};

test("S2b P2 hand edit: 3-option draft card folds to 5 options on read, edits in place without hitting max-4 storage cap, and keeps take-over + no-reply on the same card", async () => {
  const cardId = "dec_2b0000000009";
  seedDraftCard({
    id: cardId,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "wait", label: "Later" },
      { id: "shorter", label: "Make shorter" },
    ],
  });

  const before = readAll().get(cardId);
  expect(before?.options).toHaveLength(5);
  expect(before?.askedOptions).toHaveLength(3);

  const edited = await editDraftByHand(
    cardId,
    { bubbles: [{ i: 0, text: "See you at seven instead." }] },
    NOW
  );
  expect(edited.id).toBe(cardId);
  expect(edited.cardVersion).toMatch(/^[0-9a-f]{16}$/);

  const copy = readAll().get(cardId);
  expect(copy?.handEditedAt).toBe(NOW.toISOString());
  expect(copy?.askedOptions).toHaveLength(3);
  expect(copy?.options.some((o) => o.takesOver === true)).toBe(true);
  expect(copy?.options.some((o) => o.id === "no-reply")).toBe(true);

  // The hand-edited card is answerable in inbox with the returned cardVersion.
  const cards = await readInboxCards();
  const inboxCopy = cards.find((c) => c.ref === cardId);
  expect(inboxCopy?.cardVersion).toBe(edited.cardVersion);
  expect(inboxCopy?.options.some((o) => o.role === "take-over")).toBe(true);
  expect(inboxCopy?.options.some((o) => o.closes !== undefined)).toBe(true);
});

test("S2b P0 security: reserved Life option ids are refused on submission and Life's draft options never resolve to send even on legacy colliding JSONL", async () => {
  for (const reservedId of ["no-reply", "take-over", "handle-it"]) {
    const ask = {
      ask: "Send reply to Nora",
      context: "Nora asked whether dinner is still on.",
      deadline: new Date(NOW.getTime() + 6 * HOUR).toISOString(),
      draft: {
        channel: "whatsapp" as const,
        text: "Yes, see you at six.",
        to: "Nora",
      },
      links: [],
      onSilence: null,
      options: [
        { id: reservedId, label: "Send", outgoing: true as const },
        { id: "later-pick", label: "Hold" },
      ],
      question: "Send this reply to Nora?",
      recommended: reservedId,
      title: "Reply to Nora",
    };
    const problems = requestSubmissionProblemsOf(ask, NOW);
    expect(problems.some((p) => p.includes("reserved for Life"))).toBe(true);
    expect(
      optionProblemsOf(ask).some((p) => p.includes("reserved for Life"))
    ).toBe(true);
  }

  // Defense in depth: even a raw legacy JSONL card containing outgoing options with reserved ids
  // gets unique non-colliding ids for Life's options and NEVER sends when "No reply needed" or "I'll handle it" is tapped.
  const cardNoReplyId = "dec_2b0000000010";
  const cardTakeOverId = "dec_2b0000000011";
  const collidingOptions = [
    { id: "no-reply", label: "Send", outgoing: true as const },
    { id: "take-over", label: "Alt A" },
    { id: "handle-it", label: "Alt B" },
  ];
  seedDraftCard({ id: cardNoReplyId, options: collidingOptions });
  seedDraftCard({ id: cardTakeOverId, options: collidingOptions });

  const sendSpy = spyOn(
    await import("../../memory/owner-requests/draft-send"),
    "sendDraft"
  ).mockResolvedValue(["$should_never_send"]);

  try {
    const cards = await readInboxCards();
    const card1 = cards.find((c) => c.ref === cardNoReplyId);
    const noReplyOpt = card1?.options.find((o) => o.closes !== undefined);
    expect(card1).toBeDefined();
    expect(noReplyOpt).toBeDefined();
    if (!card1 || !noReplyOpt) {
      throw new Error("expected no-reply option on card1");
    }
    expect(noReplyOpt.id).not.toBe("no-reply");
    expect(noReplyOpt.outgoing).toBeUndefined();

    const res1 = await call(cardNoReplyId, {
      cardVersion: card1.cardVersion,
      options: [noReplyOpt.id],
    });
    expect(res1).toMatchObject({
      changed: { outcome: "no_reply_needed", state: "answered" },
      send: null,
    });
    expect(sendSpy).not.toHaveBeenCalled();

    const card2 = cards.find((c) => c.ref === cardTakeOverId);
    const takeOverOpt = card2?.options.find((o) => o.role === "take-over");
    expect(card2).toBeDefined();
    expect(takeOverOpt).toBeDefined();
    if (!card2 || !takeOverOpt) {
      throw new Error("expected take-over option on card2");
    }
    expect(takeOverOpt.id).not.toBe("take-over");
    expect(takeOverOpt.id).not.toBe("handle-it");
    expect(takeOverOpt.outgoing).toBeUndefined();

    const res2 = await call(cardTakeOverId, {
      cardVersion: card2.cardVersion,
      options: [takeOverOpt.id],
    });
    expect(res2).toMatchObject({
      changed: { outcome: "take_over", state: "answered" },
      send: null,
    });
    expect(sendSpy).not.toHaveBeenCalled();

    // Direct `actOf` invariant: even with a synthetic duplicate-id array where an outgoing option precedes
    // Life's `closesReply` / `takesOver` option, `actOf` resolves Life's option first and NEVER returns `"send"`.
    const syntheticCard = {
      doneSeenBy: undefined,
      draft: {
        channel: "whatsapp" as const,
        chat: "whatsapp:nora@s.whatsapp.net",
        text: "Hi",
        to: "Nora",
      },
      matter: undefined,
      needs: undefined,
      options: [
        { id: "dup", label: "Send", outgoing: true as const },
        { closesReply: true as const, id: "dup", label: "No reply needed" },
      ],
      origin: undefined,
      subject: undefined,
    };
    expect(actOf(syntheticCard, ["dup"])).toBeUndefined();
    expect(
      actOf(
        {
          ...syntheticCard,
          options: [
            { id: "dup", label: "Send", outgoing: true as const },
            { id: "dup", label: "I'll handle it", takesOver: true as const },
          ],
        },
        ["dup"]
      )
    ).toBeUndefined();
  } finally {
    sendSpy.mockRestore();
  }
});

test("S2b 6-option wire shape: a 4-option stored draft card folds to 6 wire options cleanly and survives hand-edit", async () => {
  const cardId = "dec_2b0000000012";
  seedDraftCard({
    id: cardId,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "opt-a", label: "Shorter" },
      { id: "opt-b", label: "Warmer" },
      { id: "opt-c", label: "Wait" },
    ],
  });

  const cards = await readInboxCards();
  const card = cards.find((c) => c.ref === cardId);
  expect(card?.options).toHaveLength(6);
  expect(card?.options.some((o) => o.role === "take-over")).toBe(true);
  expect(card?.options.some((o) => o.closes !== undefined)).toBe(true);

  const edited = await editDraftByHand(
    cardId,
    { bubbles: [{ i: 0, text: "Updated message." }] },
    NOW
  );
  const copy = readAll().get(edited.id);
  expect(copy?.askedOptions).toHaveLength(4);
  expect(copy?.options).toHaveLength(6);
});
