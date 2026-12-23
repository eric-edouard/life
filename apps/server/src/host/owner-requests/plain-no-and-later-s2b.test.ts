import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY, HOUR } from "../../core/clock";
import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { HOME_ARRIVAL } from "../../memory/intake/arrival-home";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import { laterOf } from "../../memory/owner-requests/later-time";
import {
  OWNER_REQUESTS,
  SubmittedRequestDetails,
} from "../../memory/owner-requests/submitted-request-events";
import {
  isDroppedOf,
  isPlainNoOf,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readPendingOwnerRequests } from "../open-requests/open-requests";
import { answerWithResult } from "./answer-result";

const NOW = new Date("2026-12-18T10:00:00.000Z");

const clean = (): void => {
  setSystemTime();
  rmSync(CORRECTIONS, { force: true });
  rmSync(HOME_ARRIVAL, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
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

const callAnswer = (
  ref: string,
  answer: Parameters<typeof answerWithResult>[1]
) =>
  answerWithResult(ref, answer, {
    isHisPhone: true,
    reader: { clientId: "phone", kind: "app" as const },
    report: () => undefined,
  });

const seedCard = (card: {
  askAgainAt?: string;
  deadline?: string;
  draft?: { channel: "whatsapp"; chat: string; text: string; to: string };
  id: string;
  multiSelect?: true;
  options: {
    icon?: "done" | "drop" | "no" | "send";
    id: string;
    label: string;
    outgoing?: true;
  }[];
}): void => {
  appendJsonl(OWNER_REQUESTS, SubmittedRequestDetails, [
    {
      ask: "Review this request.",
      ...(card.askAgainAt === undefined ? {} : { askAgainAt: card.askAgainAt }),
      asker: "agent_service",
      at: NOW.toISOString(),
      context: "Context for test.",
      deadline:
        card.deadline ?? new Date(NOW.getTime() + 2 * DAY).toISOString(),
      ...(card.draft === undefined ? {} : { draft: card.draft }),
      id: card.id,
      kind: "asked",
      links: [],
      ...(card.multiSelect === true ? { multiSelect: true } : {}),
      onSilence: null,
      options: card.options,
      question: "What should Life do?",
      recommended: card.options[0]?.id ?? "yes",
      schemaVersion: 3,
      title: "Test card",
    },
  ]);
};

const readOpenCards = async () => {
  const res = await readPendingOwnerRequests(50, { his: true });
  return "requestsForOwner" in res ? res.requestsForOwner : [];
};

test("S2b follow-up: wire never sets plainNo by id alone on draft cards", async () => {
  const draft = {
    channel: "whatsapp" as const,
    chat: "whatsapp:33600000001@s.whatsapp.net",
    text: "On my way.",
    to: "Clara",
  };
  const plainNoIds = [
    "no",
    "skip",
    "cancel",
    "decline",
    "dismiss",
    "dont",
    "dont-send",
    "stop",
    "drop",
  ] as const;

  for (const [index, plainId] of plainNoIds.entries()) {
    seedCard({
      draft,
      id: `dec_2bf0000000${String(index).padStart(2, "0")}`,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: plainId, label: "Leave it" },
      ],
    });
  }

  const cards = await readOpenCards();

  for (const [index, plainId] of plainNoIds.entries()) {
    const id = `dec_2bf0000000${String(index).padStart(2, "0")}`;
    const card = cards.find((c) => c.ref === id);
    expect(card).toBeDefined();
    const byId = new Map(card?.options.map((o) => [o.id, o]));
    expect(byId.get("send")?.plainNo).toBeUndefined();
    // An id alone never makes a plain no: "cancel" or "stop" may be an act ("Cancel it").
    expect(byId.get(plainId)?.plainNo).toBeUndefined();
    expect(byId.get("discard")?.plainNo).toBeUndefined();
    expect(byId.get("discard")?.role).toBe("discard");
    expect(byId.get("no-reply")?.plainNo).toBeUndefined();
    expect(byId.get("no-reply")?.role).toBe("no-reply");
  }
});

test("S2b follow-up: wire sets plainNo for asker plain-nos by icon alone, role no-reply for Life's No reply needed (even minted no-reply-2), and lets put-off win over plainNo", async () => {
  const draft = {
    channel: "whatsapp" as const,
    chat: "whatsapp:33600000001@s.whatsapp.net",
    text: "On my way.",
    to: "Clara",
  };
  // Draft card whose plain-no option uses an arbitrary id with icon "no".
  seedCard({
    draft,
    id: "dec_2bf000000090",
    options: [
      { id: "send", label: "Send", outgoing: true },
      { icon: "no", id: "leave-unsent", label: "Leave it" },
    ],
  });
  // Legacy stored draft card already using id "no-reply": Life mints "no-reply-2" which still gets role: "no-reply" and no plainNo.
  seedCard({
    draft,
    id: "dec_2bf000000093",
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "no-reply", label: "Legacy opt" },
    ],
  });
  // Put-off option whose id is also a plain-no id ("Not now"): put-off role wins, plainNo is NOT set.
  seedCard({
    draft,
    id: "dec_2bf000000094",
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "no", label: "Not now" },
    ],
  });
  // Single-select non-draft card: Life's added Drop carries plainNo.
  seedCard({
    id: "dec_2bf000000091",
    options: [
      { id: "go", label: "Book it" },
      { id: "wait", label: "Ask Monday" },
    ],
  });
  // Multi-select card: plainNo marks only its plain-no option.
  seedCard({
    id: "dec_2bf000000092",
    multiSelect: true,
    options: [
      { id: "a", label: "Venue A" },
      { id: "b", label: "Venue B" },
      { icon: "no", id: "skip", label: "Neither" },
    ],
  });

  const cards = await readOpenCards();

  const iconNoCard = cards.find((c) => c.ref === "dec_2bf000000090");
  expect(
    iconNoCard?.options.find((o) => o.id === "leave-unsent")?.plainNo
  ).toBe(true);
  expect(
    iconNoCard?.options.find((o) => o.id === "send")?.plainNo
  ).toBeUndefined();
  expect(
    iconNoCard?.options.find((o) => o.id === "discard")?.plainNo
  ).toBeUndefined();
  expect(
    iconNoCard?.options.find((o) => o.id === "no-reply")?.plainNo
  ).toBeUndefined();
  expect(iconNoCard?.options.find((o) => o.id === "no-reply")?.role).toBe(
    "no-reply"
  );

  // Minted "no-reply-2" still carries Life's role: "no-reply" and no plainNo.
  const mintedCard = cards.find((c) => c.ref === "dec_2bf000000093");
  const mintedNoReply = mintedCard?.options.find((o) => o.id === "no-reply-2");
  expect(mintedNoReply?.role).toBe("no-reply");
  expect(mintedNoReply?.plainNo).toBeUndefined();

  // Put-off role ("Not now" with id "no") wins over plainNo.
  const putOffCard = cards.find((c) => c.ref === "dec_2bf000000094");
  const putOffOpt = putOffCard?.options.find((o) => o.id === "no");
  expect(putOffOpt?.role).toBe("put-off");
  expect(putOffOpt?.plainNo).toBeUndefined();

  const singleCard = cards.find((c) => c.ref === "dec_2bf000000091");
  expect(
    singleCard?.options.find((o) => o.id === "go")?.plainNo
  ).toBeUndefined();
  expect(singleCard?.options.find((o) => o.id === "drop")?.plainNo).toBe(true);

  const multiCard = cards.find((c) => c.ref === "dec_2bf000000092");
  expect(multiCard?.options.find((o) => o.id === "a")?.plainNo).toBeUndefined();
  expect(multiCard?.options.find((o) => o.id === "b")?.plainNo).toBeUndefined();
  expect(multiCard?.options.find((o) => o.id === "skip")?.plainNo).toBe(true);

  // Outgoing options are never classified as plainNo, even with a plain-no id or icon.
  expect(isPlainNoOf({ icon: "no", outgoing: true })).toBe(false);
});

test("an act option whose id is `cancel` or `stop` is no Drop: his pick of it drops nothing, and Life still offers its own Drop", async () => {
  for (const [index, id] of ["cancel", "stop"].entries()) {
    const ref = `dec_2bf00000020${index}`;
    seedCard({
      id: ref,
      options: [
        { id, label: id === "cancel" ? "Cancel it" : "Stop it" },
        { id: "keep", label: "Keep it" },
      ],
    });
    const card = (await readOpenCards()).find((c) => c.ref === ref);
    expect(card?.options.find((o) => o.id === id)?.plainNo).toBeUndefined();
    expect(card?.options.find((o) => o.id === "drop")?.plainNo).toBe(true);
    await callAnswer(ref, { cardVersion: card?.cardVersion, options: [id] });
    const stored = readAll().get(ref);
    expect(stored?.answer?.options).toEqual([id]);
    expect(stored && isDroppedOf(stored)).toBe(false);
  }
});

test("S2b follow-up: Later with no until uses the card's persisted askAgainAt on draft and your move cards", async () => {
  const draftAskAgainAt = new Date(NOW.getTime() + 6 * HOUR).toISOString();
  const draftId = "dec_2bf000000101";
  seedCard({
    askAgainAt: draftAskAgainAt,
    deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
    draft: {
      channel: "whatsapp",
      chat: "whatsapp:33600000001@s.whatsapp.net",
      text: "Will confirm soon.",
      to: "Clara",
    },
    id: draftId,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "dont-send", label: "Don't send" },
    ],
  });

  const matterId = "matter_2bf000000102";
  const stepRef = "entry_2bf000000102";
  const stepAskAgainAt = new Date(NOW.getTime() + 8 * HOUR).toISOString();
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Send signed form" },
      at: "2026-12-18T09:00:00.000Z",
      id: stepRef,
      target: "reminder:form01",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      deadline: new Date(NOW.getTime() + 3 * DAY).toISOString(),
      goal: "Send signed form",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: stepRef },
      steps: [
        {
          askAgainAt: stepAskAgainAt,
          due: "2026-12-21",
          kind: "todo_item",
          ref: stepRef,
          text: "Send signed form",
        },
      ],
      title: "Signed form",
    },
  ]);

  const before = await readOpenCards();
  const draftCard = before.find((c) => c.ref === draftId);
  const moveCard = before.find(
    (c) => c.group === "your move" && c.matter?.id === matterId
  );
  expect(draftCard?.askAgainAt).toBe(draftAskAgainAt);
  expect(moveCard?.askAgainAt).toBe(stepAskAgainAt);

  // Answer Later with NO `until` and NO `cardVersion` on the draft card.
  const draftLater = await callAnswer(draftId, { options: ["later"] });
  expect(draftLater).toMatchObject({
    changed: {
      answer: "later",
      until: draftAskAgainAt,
    },
  });
  expect(readLaterUntil(NOW)(draftId)).toBe(draftAskAgainAt);
  expect(readAll().get(draftId)?.answer).toBeUndefined();

  // Answer Later with NO `until` on the `your move` card.
  const moveRef = moveCard?.ref ?? "";
  const moveLater = await callAnswer(moveRef, { options: ["later"] });
  expect(moveLater).toMatchObject({
    changed: {
      answer: "later",
      until: stepAskAgainAt,
    },
  });

  // Both cards are held until their exact `askAgainAt` times (and released immediately after).
  expect(readLaterUntil(NOW)(moveRef)).toBe(stepAskAgainAt);
  expect(
    readLaterUntil(new Date(Date.parse(draftAskAgainAt) + 1))(draftId)
  ).toBeUndefined();
  expect(
    readLaterUntil(new Date(Date.parse(stepAskAgainAt) + 1))(moveRef)
  ).toBeUndefined();
  const after = await readOpenCards();
  expect(after.some((c) => c.ref === moveRef)).toBe(false);
});

test("S2b follow-up: overdue matter card with no askAgainAt snoozes until tomorrow instead of deferring indefinitely", async () => {
  const matterId = "matter_2bf000000201";
  const stepRef = "entry_2bf000000201";
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { due: "2026-12-17", list: "Home", title: "Pay utility bill" },
      at: "2026-12-16T09:00:00.000Z",
      id: stepRef,
      target: "reminder:bill01",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-16T09:00:00.000Z",
      deadline: "2026-12-17T10:00:00.000Z",
      goal: "Pay utility bill",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-16T09:00:00.000Z", ref: stepRef },
      steps: [
        {
          due: "2026-12-17",
          kind: "todo_item",
          ref: stepRef,
          text: "Pay utility bill",
        },
      ],
      title: "Utility bill",
    },
  ]);

  const cards = await readOpenCards();
  const overdueCard = cards.find(
    (c) => c.group === "your move" && c.matter?.id === matterId
  );
  expect(overdueCard).toBeDefined();
  expect(overdueCard?.deadline).not.toBeNull();
  expect(Date.parse(overdueCard?.deadline ?? "")).toBeLessThan(NOW.getTime());
  expect(overdueCard?.askAgainAt).toBeUndefined();

  const expectedTomorrow = laterOf({ deadline: null, matter: null }, NOW);
  const res = await callAnswer(overdueCard?.ref ?? "", { options: ["later"] });
  expect(res).toMatchObject({
    changed: {
      answer: "later",
      until: expectedTomorrow,
    },
  });
  const after = readMatterById(matterId);
  expect(after?.snoozedUntil).toBe(expectedTomorrow);
  expect(after?.deferredAt).toBeUndefined();
});

test("S2b follow-up: 'when I'm home' Later with askAgainAt returns at arrival or askAgainAt, whichever comes first", async () => {
  appendOwnerInstruction({
    effect: "later",
    home: true,
    said: "Wait until I'm home",
    scope: "all",
    text: "when I'm home",
  });

  const askAgainAt = new Date(NOW.getTime() + 6 * HOUR).toISOString();
  const cardId = "dec_2bf000000301";
  seedCard({
    askAgainAt,
    deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
    draft: {
      channel: "whatsapp",
      chat: "whatsapp:33600000001@s.whatsapp.net",
      text: "Checking now.",
      to: "Clara",
    },
    id: cardId,
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "dont-send", label: "Don't send" },
    ],
  });

  const res = await callAnswer(cardId, { options: ["later"] });
  expect(res).toMatchObject({
    changed: {
      answer: "later",
      until: askAgainAt,
    },
  });
  // Without arrival home: held until askAgainAt, released right after askAgainAt.
  expect(readLaterUntil(new Date(NOW.getTime() + 2 * HOUR))(cardId)).toBe(
    askAgainAt
  );
  expect(
    readLaterUntil(new Date(Date.parse(askAgainAt) + 1))(cardId)
  ).toBeUndefined();

  // With arrival home 2 hours later (before askAgainAt): released at arrival home.
  writeJson(HOME_ARRIVAL, {
    at: new Date(NOW.getTime() + 2 * HOUR).toISOString(),
  });
  expect(
    readLaterUntil(new Date(NOW.getTime() + 3 * HOUR))(cardId)
  ).toBeUndefined();
});

test("S2b follow-up: Later with no until handles missing, past, and at/after-deadline askAgainAt plus undated matter", async () => {
  const missingId = "dec_2bf000000401";
  const pastId = "dec_2bf000000402";
  const afterDeadlineId = "dec_2bf000000403";
  const tightDeadline = new Date(NOW.getTime() + 5 * HOUR).toISOString();

  seedCard({
    deadline: new Date(NOW.getTime() + 3 * DAY).toISOString(),
    id: missingId,
    options: [
      { id: "go", label: "Proceed" },
      { id: "skip", label: "Skip" },
    ],
  });
  seedCard({
    askAgainAt: new Date(NOW.getTime() - HOUR).toISOString(),
    deadline: new Date(NOW.getTime() + 3 * DAY).toISOString(),
    id: pastId,
    options: [
      { id: "go", label: "Proceed" },
      { id: "skip", label: "Skip" },
    ],
  });
  seedCard({
    askAgainAt: tightDeadline,
    deadline: tightDeadline,
    id: afterDeadlineId,
    options: [
      { id: "go", label: "Proceed" },
      { id: "skip", label: "Skip" },
    ],
  });

  // Undated matter with no deadline and no askAgainAt: Later defers the matter.
  const undatedMatterId = "matter_2bf000000404";
  const undatedStepRef = "entry_2bf000000404";
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Sort garage shelf" },
      at: "2026-12-18T09:00:00.000Z",
      id: undatedStepRef,
      target: "reminder:shelf01",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      goal: "Sort garage shelf",
      id: undatedMatterId,
      matterKey: undatedMatterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: undatedStepRef },
      steps: [
        {
          kind: "todo_item",
          ref: undatedStepRef,
          text: "Sort garage shelf",
        },
      ],
      title: "Garage shelf",
    },
  ]);

  const cards = await readOpenCards();
  const undatedMove = cards.find(
    (c) => c.group === "your move" && c.matter?.id === undatedMatterId
  );
  expect(undatedMove).toBeDefined();

  const expectedTomorrow = laterOf({ deadline: null, matter: null }, NOW);
  const missingLater = await callAnswer(missingId, { options: ["later"] });
  expect(missingLater).toMatchObject({
    changed: { answer: "later", until: expectedTomorrow },
  });

  const pastLater = await callAnswer(pastId, { options: ["later"] });
  expect(pastLater).toMatchObject({
    changed: { answer: "later", until: expectedTomorrow },
  });

  // askAgainAt === deadline is ignored; fallback is strictly before tightDeadline.
  const cappedLater = await callAnswer(afterDeadlineId, { options: ["later"] });
  const cappedUntil = readLaterUntil(NOW)(afterDeadlineId);
  expect(cappedUntil).toBeDefined();
  expect(Date.parse(cappedUntil ?? "")).toBeLessThan(Date.parse(tightDeadline));
  expect(cappedLater).toMatchObject({
    changed: { answer: "later", until: cappedUntil },
  });

  // Undated matter with no deadline and no askAgainAt writes a defer control (no snoozedUntil).
  await callAnswer(undatedMove?.ref ?? "", { options: ["later"] });
  const undatedAfter = readMatterById(undatedMatterId);
  expect(undatedAfter?.deferredAt).toBeDefined();
  expect(undatedAfter?.snoozedUntil).toBeUndefined();
});
