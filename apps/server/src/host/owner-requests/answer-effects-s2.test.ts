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
import { readCorrections } from "../../memory/corrections/corrections";
import { deliveriesFileOf } from "../../memory/matters/matter-delivery";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { answerRequestForOwner } from "../../memory/needs-owner/answer-owner-request";
import { ownerRequestsAndKeyNow } from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/submitted-request-version-reads";
import {
  laterUntilOf,
  readLaterUntil,
} from "../../memory/owner-requests/defer-owner-request";
import { effectiveAskAgainAtOf } from "../../memory/owner-requests/later-time";
import {
  cardVersionOf,
  STALE_OWNER_REQUEST,
} from "../../memory/owner-requests/owner-request-version";
import { LIFE_OWNER_REQUESTS } from "../../memory/owner-requests/requests-for-owner";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import {
  CORRECTIONS,
  LEDGER,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import {
  readOpenRequestForOwner,
  readPendingOwnerRequests,
} from "../open-requests/open-requests";
import { answerWithResult } from "./answer-result";

const must = <T>(value: T | undefined): T => {
  if (value === undefined) {
    throw new Error("expected defined value");
  }
  return value;
};

// Consumer-level tests for vertical 1 S2:
// 1. Closure effects (step, linked to-dos, matter outcome) exposed on the wire before the tap and bound into cardVersion.
// 2. "Not yet" as its own effect (keeps step open and due date untouched, distinct from matter deferral/snooze).
// 3. Return times persisted per answer, never after a known future deadline, never fabricated on the wire.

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

const readOpenCards = async () => {
  const res = await readPendingOwnerRequests(20, { his: true });
  if ("unchanged" in res) {
    throw new Error("expected full read");
  }
  return res.requestsForOwner;
};

test("S2 closure on wire + cardVersion binding: stale replay rejected when linked to-dos or matter outcome change", async () => {
  const matterId = "matter_200000000001";
  const todo1 = "entry_200000000001";
  const todo2 = "entry_200000000002";

  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Pay Garage Lenoir" },
      at: "2026-12-18T09:00:00.000Z",
      id: todo1,
      target: "reminder:g01",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      deadline: "2026-12-18T18:00:00.000Z",
      goal: "Pay the clutch repair",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: todo1 },
      steps: [{ kind: "todo_item", ref: todo1, text: "Pay Garage Lenoir" }],
      title: "Clutch repair",
    },
  ]);

  const refsSpy = spyOn(
    await import("../../memory/lookups/find-refs"),
    "readRequestRefsProblem"
  ).mockResolvedValue(undefined);
  const tickSpy = spyOn(
    await import("../acts/change-todo-item"),
    "changeMatterTodoItems"
  ).mockResolvedValue([]);

  try {
    const { id } = await submitOwnerRequest("planner", {
      ask: "Close the clutch repair?",
      context: `Garage confirmed receipt for [Pay Garage Lenoir](life:${todo1}).`,
      deadline: "2026-12-18T18:00:00.000Z",
      onSilence: null,
      options: [
        { ends: "matter", id: "done", label: "Done" },
        { id: "keep", label: "Keep open" },
      ],
      question: "Did you pay Garage Lenoir?",
      recommended: "done",
      subject: todo1,
      title: "Clutch repair",
    });

    // 1. Pre-tap wire exposes `closes` (step, linked to-dos, matter outcome); `askAgainAt` stays hidden when not persisted.
    const cardV1 = must((await readOpenCards()).find((c) => c.ref === id));
    expect(cardV1).toBeDefined();
    expect(cardV1.askAgainAt).toBeUndefined();
    expect(cardV1.options.find((o) => o.id === "done")?.closes).toEqual({
      action: "done",
      matter: { id: matterId, name: "Clutch repair" },
      matterOutcome: "closes_matter",
      remainingSteps: 0,
      steps: [{ kind: "todo_item", ref: todo1, text: "Pay Garage Lenoir" }],
      todoItems: [{ ref: todo1, text: "Pay Garage Lenoir" }],
    });

    // `readSubmittedRequestVersion` matches `readPendingOwnerRequests`'s `cardVersion`.
    const stored = must(readAll().get(id));
    expect(stored).toBeDefined();
    expect(await readSubmittedRequestVersion(stored)).toBe(cardV1.cardVersion);

    // 2. A second linked to-do item appears on the matter before his tap lands -> `closes` and `cardVersion` change.
    appendJsonl(LEDGER, LedgerEntry, [
      action({
        after: { list: "Home", title: "Pick up car" },
        at: "2026-12-18T09:30:00.000Z",
        id: todo2,
        target: "reminder:g02",
      }),
    ]);
    appendMatterEvent({
      at: "2026-12-18T09:31:00.000Z",
      by: "owner",
      kind: "step",
      matterId,
      owes: "owner",
      refs: [{ at: "2026-12-18T09:30:00.000Z", ref: todo2 }],
      stepKind: "todo_item",
      text: "Pick up car",
    });

    const cardV2 = must((await readOpenCards()).find((c) => c.ref === id));
    expect(cardV2.cardVersion).not.toBe(cardV1.cardVersion);
    expect(cardV2.options.find((o) => o.id === "done")?.closes).toEqual({
      action: "done",
      matter: { id: matterId, name: "Clutch repair" },
      matterOutcome: "closes_matter",
      remainingSteps: 0,
      steps: [
        { kind: "todo_item", ref: todo1, text: "Pay Garage Lenoir" },
        { kind: "todo_item", ref: todo2, text: "Pick up car" },
      ],
      todoItems: [
        { ref: todo1, text: "Pay Garage Lenoir" },
        { ref: todo2, text: "Pick up car" },
      ],
    });

    // 3. Replaying with stale V1 cardVersion is rejected with zero side effects.
    await expect(
      call(
        id,
        { cardVersion: cardV1.cardVersion, options: ["done"] },
        "tap-stale"
      )
    ).rejects.toThrow(STALE_OWNER_REQUEST);
    expect(tickSpy).not.toHaveBeenCalled();
    expect(readCorrections()).toEqual([]);

    // 4. Answering with the fresh V2 cardVersion succeeds and closes both linked to-dos.
    const res = await call(
      id,
      { cardVersion: cardV2.cardVersion, options: ["done"] },
      "tap-fresh"
    );
    expect(res).toMatchObject({
      changed: { ended: {}, requestForOwner: id, state: "answered" },
    });
    expect(tickSpy).toHaveBeenCalledWith(
      [todo1, todo2],
      expect.any(String),
      "done",
      expect.any(Function)
    );
  } finally {
    refsSpy.mockRestore();
    tickSpy.mockRestore();
  }
});

test("S2 your move card through readPendingOwnerRequests: exposes closes + askAgainAt, rejects stale replay when matter outcome flips, Not yet keeps step open and due date untouched", async () => {
  const matterId = "matter_200000000004";
  const todo1 = "entry_200000000004";
  const todo2 = "entry_200000000005";
  const due = "2026-12-18";
  const askAgainAt = "2026-12-18T16:00:00.000Z";

  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { due, list: "Home", title: "Pay Banque Nova arrears" },
      at: "2026-12-18T09:12:00.000Z",
      id: todo1,
      target: "reminder:b01",
    }),
  ]);
  seedMatterEvents([
    {
      askAgainAt,
      at: "2026-12-18T09:12:00.000Z",
      deadline: "2026-12-18T18:00:00.000Z",
      goal: "Pay Banque Nova arrears",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:12:00.000Z", ref: todo1 },
      steps: [
        {
          askAgainAt,
          due,
          kind: "todo_item",
          ref: todo1,
          text: "Pay Banque Nova arrears",
        },
      ],
      title: "Banque Nova arrears",
    },
  ]);

  const v1 = must(
    (await readOpenCards()).find((c) => c.ref === `move:${matterId}/${todo1}`)
  );
  expect(v1).toBeDefined();
  expect(v1.askAgainAt).toBe(askAgainAt);
  expect(v1.options.find((o) => o.id === "not-yet")).toMatchObject({
    askAgainAt,
    id: "not-yet",
    label: "Not yet",
    role: "not-yet",
  });
  // Single open step -> Done closes the whole matter and its to-do; Drop drops it.
  expect(v1.options.find((o) => o.id === "done")?.closes).toEqual({
    action: "done",
    matter: { id: matterId, name: "Banque Nova arrears" },
    matterOutcome: "closes_matter",
    remainingSteps: 0,
    steps: [{ kind: "todo_item", ref: todo1, text: "Pay Banque Nova arrears" }],
    todoItems: [{ ref: todo1, text: "Pay Banque Nova arrears" }],
  });
  expect(v1.options.find((o) => o.id === "drop")?.closes?.action).toBe("drop");

  // Add a second open step -> Done now keeps the matter open (matterOutcome flips!) and cardVersion rotates.
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Send payment receipt" },
      at: "2026-12-18T09:20:00.000Z",
      id: todo2,
      target: "reminder:b02",
    }),
  ]);
  appendMatterEvent({
    at: "2026-12-18T09:21:00.000Z",
    by: "owner",
    kind: "step",
    matterId,
    owes: "owner",
    refs: [{ at: "2026-12-18T09:20:00.000Z", ref: todo2 }],
    stepKind: "todo_item",
    text: "Send payment receipt",
  });

  const v2 = must(
    (await readOpenCards()).find((c) => c.ref === `move:${matterId}/${todo1}`)
  );
  expect(v2.cardVersion).not.toBe(v1.cardVersion);
  expect(v2.options.find((o) => o.id === "done")?.closes).toEqual({
    action: "done",
    matter: { id: matterId, name: "Banque Nova arrears" },
    matterOutcome: "keeps_matter_open",
    remainingSteps: 1,
    steps: [{ kind: "todo_item", ref: todo1, text: "Pay Banque Nova arrears" }],
    todoItems: [{ ref: todo1, text: "Pay Banque Nova arrears" }],
  });

  // Stale V1 replay for `not-yet` or `done` is rejected with zero side effects.
  await expect(
    call(v1.ref, { cardVersion: v1.cardVersion, options: ["not-yet"] })
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readCorrections()).toEqual([]);

  // Fresh V2 `not-yet` persists `step-not-yet` with `askAgainAt`, keeps step + matter open and due date untouched.
  const res = await call(v2.ref, {
    cardVersion: v2.cardVersion,
    options: ["not-yet"],
  });
  expect(res).toMatchObject({
    changed: {
      answer: "not-yet",
      matter: { id: matterId },
      step: todo1,
      until: askAgainAt,
    },
    kind: "your move",
  });
  const after = readMatterById(matterId);
  expect(after?.lifecycle).toBe("open");
  expect(after?.deferredAt).toBeUndefined();
  expect(after?.snoozedUntil).toBeUndefined();
  expect(after?.deadline).toBe("2026-12-18T18:00:00.000Z");
  expect(after?.steps.find((s) => s.refs[0]?.ref === todo1)?.due).toBe(due);
  expect(laterUntilOf(v2.ref)).toBe(askAgainAt);
});

test("S2 return time validation: refuses askAgainAt after deadline, allows future return time on overdue ending card", async () => {
  const matterId = "matter_200000000002";
  const deadline = "2026-12-18T18:00:00.000Z";
  const askAgainAt = "2026-12-18T16:00:00.000Z";

  seedMatterEvents([
    {
      askAgainAt,
      at: "2026-12-18T09:12:00.000Z",
      deadline,
      goal: "Pay Banque Nova arrears",
      id: matterId,
      matterKey: matterId,
      primary: {
        at: "2026-12-18T09:12:00.000Z",
        quote: "Dernier avis avant saisie. Réglez avant 18h.",
        ref: "msg:sms|s1",
      },
      title: "Banque Nova arrears",
    },
  ]);

  expect(readMatterById(matterId)?.askAgainAt).toBe(askAgainAt);
  const revisedAskAgainAt = "2026-12-18T15:30:00.000Z";
  appendMatterEvent({
    askAgainAt: revisedAskAgainAt,
    at: "2026-12-18T09:15:00.000Z",
    by: "owner",
    kind: "revised",
    matterId,
    refs: [],
  });
  expect(readMatterById(matterId)?.askAgainAt).toBe(revisedAskAgainAt);

  // `effectiveAskAgainAtOf` filters out `askAgainAt` at/after `deadline` or in the past.
  expect(
    effectiveAskAgainAtOf(
      "2026-12-18T18:00:00.000Z",
      "2026-12-18T18:00:00.000Z",
      NOW
    )
  ).toBeNull();
  expect(
    effectiveAskAgainAtOf(
      "2026-12-18T09:00:00.000Z",
      "2026-12-18T18:00:00.000Z",
      NOW
    )
  ).toBeNull();
  expect(
    effectiveAskAgainAtOf(
      "2026-12-18T15:30:00.000Z",
      "2026-12-18T18:00:00.000Z",
      NOW
    )
  ).toBe("2026-12-18T15:30:00.000Z");

  // Overdue ending card: future return time IS allowed, reopens matter, keeps deadline intact.
  const overdueId = "matter_200000000003";
  seedMatterEvents([
    {
      askAgainAt: "2026-12-19T09:00:00.000Z",
      at: "2026-12-10T09:00:00.000Z",
      closingRefs: [{ at: "2026-12-17T09:00:00.000Z", ref: "msg:whatsapp|w2" }],
      deadline: "2026-12-12T23:59:59.000Z",
      goal: "Pay clutch repair",
      id: overdueId,
      matterKey: overdueId,
      primary: {
        at: "2026-12-10T09:00:00.000Z",
        quote: "Due 12 Dec",
        ref: "msg:whatsapp|w1",
      },
      title: "Clutch repair",
    },
  ]);

  const endingBase = {
    about: [],
    askAgainAt: "2026-12-19T09:00:00.000Z",
    asker: "life",
    at: "2026-12-17T10:00:00.000Z",
    clips: [],
    confirm: [],
    context: LIFE_OWNER_REQUESTS.ending.context,
    deadline: "2026-12-12T23:59:59.000Z",
    draft: null,
    goal: null,
    group: "ending" as const,
    kind: "ending" as const,
    lifeLinks: [],
    likelyPeople: [],
    links: [],
    matter: { id: overdueId, name: "Clutch repair" },
    notSent: null,
    onMatters: [],
    onSilence: null,
    options: [...LIFE_OWNER_REQUESTS.ending.options],
    question: "Is this done?",
    ref: overdueId,
    ridesOn: { matterIds: [overdueId], matters: 1, observations: 0, pages: 0 },
    said: null,
    since: null,
    subject: null,
    title: "Clutch repair",
  };
  const endingCard = {
    ...endingBase,
    cardVersion: cardVersionOf(endingBase, {
      askAgainAt: endingBase.askAgainAt,
      endingBasis: "msg:whatsapp|w2",
    }),
  };

  const res = await answerRequestForOwner(
    endingCard,
    { cardVersion: endingCard.cardVersion, options: ["false"] },
    "connector"
  );
  expect(res.done).toHaveLength(2);
  const afterOverdue = readMatterById(overdueId);
  expect(afterOverdue?.lifecycle).toBe("open");
  expect(afterOverdue?.deferredAt).toBeUndefined();
  expect(afterOverdue?.snoozedUntil).toBeUndefined();
  expect(afterOverdue?.deadline).toBe("2026-12-12T23:59:59.000Z");
  expect(laterUntilOf(overdueId)).toBe("2026-12-19T09:00:00.000Z");
  expect(laterUntilOf(`move:${overdueId}/obs_any`)).toBe(
    "2026-12-19T09:00:00.000Z"
  );
  expect(
    laterUntilOf(
      `move:${overdueId}/obs_any`,
      new Date(Date.parse("2026-12-19T09:00:00.000Z") + 1)
    )
  ).toBeUndefined();
  expect(Date.parse(askAgainAt) - NOW.getTime()).toBe(6 * HOUR);
  expect(Date.parse("2026-12-19T09:00:00.000Z") - NOW.getTime()).toBeLessThan(
    DAY
  );
});

test("S2 read-time deadline cap: Not yet with no deadline is cut short when a deadline later arrives, and ending Not yet respects each step's own due", async () => {
  // Trigger 1 (bank-and-bailiff): tap Not yet at 10:00 with no deadline -> stored until tomorrow 09:00.
  const matterId = "matter_200000000004";
  const stepRef = "entry_200000000041";
  const moveRef = `move:${matterId}/${stepRef}`;
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Pay Banque Nova arrears" },
      at: "2026-12-18T09:00:00.000Z",
      id: stepRef,
      target: "reminder:bn41",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-18T09:00:00.000Z",
      goal: "Pay Banque Nova",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: stepRef },
      steps: [
        {
          kind: "todo_item",
          ref: stepRef,
          text: "Pay Banque Nova arrears",
        },
      ],
      title: "Banque Nova arrears",
    },
  ]);

  const cards = await readOpenCards();
  const moveCard = cards.find((c) => c.ref === moveRef);
  expect(moveCard).toBeDefined();
  await call(moveRef, {
    cardVersion: moveCard?.cardVersion,
    options: ["not-yet"],
  });
  const storedUntil = laterUntilOf(moveRef, NOW);
  expect(storedUntil).toBeDefined();
  expect(Date.parse(storedUntil ?? "")).toBeGreaterThan(
    Date.parse("2026-12-18T18:00:00.000Z")
  );

  // At 12:00 a demand arrives: "avant 18h" today -> deadline lands on the matter.
  const demandDeadline = "2026-12-18T18:00:00.000Z";
  appendMatterEvent({
    at: "2026-12-18T12:00:00.000Z",
    by: "owner",
    deadline: demandDeadline,
    kind: "revised",
    matterId,
    refs: [],
  });
  // At 12:00, readLaterUntil caps the hold 3h before 18:00 (15:00) instead of tomorrow 09:00.
  expect(readLaterUntil(new Date("2026-12-18T12:00:00.000Z"))(moveRef)).toBe(
    "2026-12-18T15:00:00.000Z"
  );
  // At 15:00 (and 16:00), the hold ends so the card shows BEFORE 18:00.
  expect(
    readLaterUntil(new Date("2026-12-18T15:00:00.000Z"))(moveRef)
  ).toBeUndefined();

  // Trigger 2: ending card with overdue matter deadline, but an open step due today -> ending Not yet cannot outlast that step's due.
  const endingId = "matter_200000000005";
  const urgentStep = "entry_200000000051";
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: {
        due: "2026-12-18",
        list: "Home",
        title: "Upload tax receipt today",
      },
      at: "2026-12-17T08:00:00.000Z",
      id: urgentStep,
      target: "reminder:tx51",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-10T09:00:00.000Z",
      deadline: "2026-12-12T23:59:59.000Z",
      goal: "Send tax papers",
      id: endingId,
      matterKey: endingId,
      primary: { at: "2026-12-10T09:00:00.000Z", ref: urgentStep },
      steps: [
        {
          due: "2026-12-18",
          kind: "todo_item",
          ref: urgentStep,
          text: "Upload tax receipt today",
        },
      ],
      title: "Tax papers",
    },
  ]);
  appendMatterEvent({
    ask: true,
    at: "2026-12-17T09:00:00.000Z",
    by: "owner",
    kind: "closing",
    matterId: endingId,
    refs: [{ at: "2026-12-17T09:00:00.000Z", ref: "msg:whatsapp|e2" }],
  });

  const endingCard = await readOpenRequestForOwner(endingId);
  expect(endingCard.group).toBe("ending");
  // Write-time: refuses `until` past the open step's today due date.
  await expect(
    call(endingId, {
      cardVersion: endingCard.cardVersion,
      options: ["false"],
      until: "2026-12-19T12:00:00.000Z",
    })
  ).rejects.toThrow("`until` must be before the deadline");
  // Default Not yet on that ending card writes an `until` strictly before the step's due date.
  await call(endingId, {
    cardVersion: endingCard.cardVersion,
    options: ["false"],
  });
  const stepHold = readLaterUntil(NOW)(`move:${endingId}/${urgentStep}`);
  expect(stepHold).toBeDefined();
  expect(Date.parse(stepHold ?? "")).toBeLessThan(
    Date.parse("2026-12-19T00:00:00.000Z")
  );
});

test("S2 ending Yes, done through readPendingOwnerRequests + answerWithResult: exposes closes.todoItems, rejects stale version, ticks exact to-dos and closes matter", async () => {
  const matterId = "matter_200000000006";
  const todo1Ref = "entry_200000000061";
  const todo2Ref = "entry_200000000062";
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Send signed quote" },
      at: "2026-12-15T09:00:00.000Z",
      id: todo1Ref,
      target: "reminder:end01",
    }),
  ]);
  seedMatterEvents([
    {
      at: "2026-12-15T09:00:00.000Z",
      goal: "Sign garage quote",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-15T09:00:00.000Z", ref: todo1Ref },
      steps: [
        {
          kind: "todo_item",
          ref: todo1Ref,
          text: "Send signed quote",
        },
      ],
      title: "Garage quote",
    },
  ]);
  appendMatterEvent({
    ask: true,
    at: "2026-12-18T09:00:00.000Z",
    by: "owner",
    kind: "closing",
    matterId,
    refs: [{ at: "2026-12-18T09:00:00.000Z", ref: "msg:whatsapp|q2" }],
  });

  const tickSpy = spyOn(
    await import("../acts/change-todo-item"),
    "changeMatterTodoItems"
  ).mockResolvedValue([]);

  try {
    const endingV1 = await readOpenRequestForOwner(matterId);
    expect(endingV1.group).toBe("ending");
    const outdatedV1 = endingV1.options.find((o) => o.id === "outdated");
    expect(outdatedV1?.closes).toEqual({
      action: "done",
      matter: { id: matterId, name: "Garage quote" },
      matterOutcome: "closes_matter",
      remainingSteps: 0,
      steps: [{ kind: "todo_item", ref: todo1Ref, text: "Send signed quote" }],
      todoItems: [{ ref: todo1Ref, text: "Send signed quote" }],
    });
    expect(endingV1.options.find((o) => o.id === "false")?.role).toBe(
      "not-yet"
    );

    // A second linked to-do arrives before his tap -> stale version must refuse with zero side effects.
    appendJsonl(LEDGER, LedgerEntry, [
      action({
        after: { list: "Home", title: "Pay garage deposit" },
        at: "2026-12-18T09:30:00.000Z",
        id: todo2Ref,
        target: "reminder:end02",
      }),
    ]);
    appendMatterEvent({
      at: "2026-12-18T09:30:00.000Z",
      by: "owner",
      kind: "step",
      matterId,
      owes: "owner",
      refs: [{ at: "2026-12-18T09:30:00.000Z", ref: todo2Ref }],
      stepKind: "todo_item",
      text: "Pay garage deposit",
    });

    await expect(
      call(matterId, {
        cardVersion: endingV1.cardVersion,
        options: ["outdated"],
      })
    ).rejects.toThrow(STALE_OWNER_REQUEST);
    expect(tickSpy).not.toHaveBeenCalled();
    expect(readMatterById(matterId)?.lifecycle).toBe("closing");

    // Re-read shows both to-dos; answering with fresh cardVersion ticks exactly those two and closes the matter.
    const endingV2 = await readOpenRequestForOwner(matterId);
    expect(endingV2.cardVersion).not.toBe(endingV1.cardVersion);
    expect(
      endingV2.options.find((o) => o.id === "outdated")?.closes?.todoItems
    ).toEqual([
      { ref: todo1Ref, text: "Send signed quote" },
      { ref: todo2Ref, text: "Pay garage deposit" },
    ]);

    await call(matterId, {
      cardVersion: endingV2.cardVersion,
      options: ["outdated"],
    });
    expect(tickSpy).toHaveBeenCalledTimes(1);
    const [tickedKeys, , tickedKind] = tickSpy.mock.calls[0] ?? [];
    expect([...(tickedKeys ?? [])].sort((a, b) => a.localeCompare(b))).toEqual([
      todo1Ref,
      todo2Ref,
    ]);
    expect(tickedKind).toBe("done");
    expect(readMatterById(matterId)?.lifecycle).toBe("closed");
  } finally {
    tickSpy.mockRestore();
  }
});

test("S2 Not yet tapped after shown askAgainAt passes: open requests cache key rotates and stale tap returns STALE_OWNER_REQUEST instead of past-time error", async () => {
  const matterId = "matter_200000000007";
  const stepRef = "entry_200000000071";
  const moveRef = `move:${matterId}/${stepRef}`;
  const askAgainAt = "2026-12-18T14:00:00.000Z";
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: {
        due: "2026-12-18",
        list: "Home",
        title: "Email signed contract",
      },
      at: "2026-12-18T09:00:00.000Z",
      id: stepRef,
      target: "reminder:ct71",
    }),
  ]);
  seedMatterEvents([
    {
      askAgainAt,
      at: "2026-12-18T09:00:00.000Z",
      deadline: "2026-12-18T18:00:00.000Z",
      goal: "Send contract",
      id: matterId,
      matterKey: matterId,
      primary: { at: "2026-12-18T09:00:00.000Z", ref: stepRef },
      steps: [
        {
          askAgainAt,
          due: "2026-12-18",
          kind: "todo_item",
          ref: stepRef,
          text: "Email signed contract",
        },
      ],
      title: "Signed contract",
    },
  ]);

  const readAt10 = await ownerRequestsAndKeyNow(null);
  const cardAt10 = readAt10.requestsForOwner.find((c) => c.ref === moveRef);
  expect(cardAt10?.askAgainAt).toBe(askAgainAt);

  // Advance clock past `askAgainAt` (15:00) with zero disk writes: cache key must rotate and `askAgainAt` drops off.
  setSystemTime(new Date("2026-12-18T15:00:00.000Z"));
  const readAt15 = await ownerRequestsAndKeyNow(null);
  expect(readAt15.key).not.toBe(readAt10.key);
  const cardAt15 = readAt15.requestsForOwner.find((c) => c.ref === moveRef);
  expect(cardAt15?.askAgainAt).toBeUndefined();
  expect(cardAt15?.cardVersion).not.toBe(cardAt10?.cardVersion);

  // Tapping Not yet with the stale 10:00 version (with or without echoed past `until`) returns `card_moved` (re-show), never a past-time error.
  await expect(
    call(moveRef, {
      cardVersion: cardAt10?.cardVersion,
      options: ["not-yet"],
    })
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  await expect(
    call(moveRef, {
      cardVersion: cardAt10?.cardVersion,
      options: ["not-yet"],
      until: askAgainAt,
    })
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readCorrections()).toEqual([]);
});
