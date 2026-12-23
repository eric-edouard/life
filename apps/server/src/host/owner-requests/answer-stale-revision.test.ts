import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import { readMonthlyUsd, setSettings, settings } from "../../core/settings";
import { readCorrections } from "../../memory/corrections/corrections";
import {
  answerRequestForOwner,
  LATER,
} from "../../memory/needs-owner/answer-owner-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  CARD_VERSION,
  cardVersionOf,
  OwnerAnswerInput,
  STALE_OWNER_REQUEST,
} from "../../memory/owner-requests/owner-request-version";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { runCommander } from "../commands/cli-output";
import { buildMemoryCommand } from "../commands/memory-command";
import { changeSetting } from "../settings/settings-gate";
import { editDraftWithVersion } from "./answer-result";

const NOW = new Date("2026-11-18T10:00:00.000Z");

const savedBudget = settings().budget;
afterEach(() => {
  setSystemTime();
  setSettings({ budget: savedBudget ?? null });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
});

const baseOwnerRequest = (
  over: Partial<RequestForOwner> = {}
): RequestForOwner => ({
  about: [],
  asker: "life",
  at: null,
  cardVersion: "0000000000000000",
  clips: [],
  confirm: [],
  context: "Original context",
  deadline: null,
  draft: null,
  goal: null,
  group: "guessed person",
  kind: "person",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [
    { id: "this-is", label: "Yes", takes: null },
    { id: "not-relevant", label: "I don't care", takes: null },
  ],
  question: "Is this Kit?",
  ref: "person:inf_kit",
  ridesOn: { matterIds: [], matters: 0, observations: 1, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: "Know who someone is",
  ...over,
});

// Regression case: answer-stale-revision (unchanged card at two times gives one version; read-time fields excluded; stale/missing version refused with zero side effects; fix:budget raise returns cleanly; later passes; CLI enforces Zod schema).
test("answer-stale-revision: unchanged card read at two times gives one cardVersion while read-time fields vary, and act-field changes rotate it", () => {
  setSystemTime(NOW);
  const draft = {
    channel: "whatsapp",
    chat: "chat-1",
    recent: [
      {
        at: "2026-11-18T09:00:00.000Z",
        sender: { kind: "person" as const, name: "Kit", ref: "person:kit" },
        text: "First recent",
      },
    ],
    text: "See you at 8",
    to: "Kit",
  };
  const first = baseOwnerRequest({
    about: ["+33600000001"],
    context: "Context at T1",
    draft,
    likelyPeople: [{ kind: "person", name: "Kit", ref: "person:kit" }],
    matter: { id: "matter_1", name: "Boiler" },
    needs: [{ kind: "text", label: "Note", line: "First line", text: "a" }],
    onMatters: [{ id: "matter_1", name: "Boiler" }],
    said: {
      at: "2026-11-18T08:00:00.000Z",
      by: "Kit",
      channel: "whatsapp",
      text: "Hello",
      to: null,
    },
    since: {
      at: "2026-11-18T09:00:00.000Z",
      by: "Kit",
      channel: "whatsapp",
      text: "Done",
      to: null,
    },
    title: "Title at T1",
  });
  const v1 = cardVersionOf(first);
  expect(v1).toMatch(CARD_VERSION);

  // Advance clock and mutate EVERY read-time / display-only field: cardVersion must not change.
  setSystemTime(new Date("2026-11-19T15:30:00.000Z"));
  const second = baseOwnerRequest({
    ...first,
    context: "Reworded context at T2",
    draft: {
      ...draft,
      recent: [
        {
          at: "2026-11-19T14:00:00.000Z",
          sender: { kind: "person" as const, name: "Kit", ref: "person:kit" },
          text: "Different recent message",
        },
      ],
    },
    likelyPeople: [{ kind: "person", name: "Sam", ref: "person:sam" }],
    matter: { id: "matter_2", name: "Renamed matter" },
    needs: [{ kind: "text", label: "Note", line: "Second line", text: "b" }],
    onMatters: [],
    said: null,
    since: null,
    title: "Title at T2",
  });
  expect(cardVersionOf(second)).toBe(v1);

  // Mutating act-read fields MUST rotate cardVersion.
  expect(cardVersionOf({ ...first, about: ["+33699999999"] })).not.toBe(v1);
  expect(cardVersionOf({ ...first, goal: "New goal" })).not.toBe(v1);
  expect(
    cardVersionOf({ ...first, draft: { ...draft, text: "See you at 9" } })
  ).not.toBe(v1);
  expect(cardVersionOf(first, { budgetMonthly: 50 })).not.toBe(
    cardVersionOf(first, { budgetMonthly: 100 })
  );
  const emptyTodos: string[] = [];
  const baseClosure = {
    action: "done" as const,
    matterId: "matter_1",
    matterOutcome: "keeps_matter_open" as const,
    optionId: "done",
    stepRefs: ["obs_1"],
    todoItemRefs: emptyTodos,
  };
  expect(cardVersionOf(first, { closures: [baseClosure] })).not.toBe(
    cardVersionOf(first, {
      closures: [{ ...baseClosure, stepRefs: ["obs_1", "obs_2"] }],
    })
  );
  expect(cardVersionOf(first, { closures: [baseClosure] })).not.toBe(
    cardVersionOf(first, {
      closures: [{ ...baseClosure, matterOutcome: "closes_matter" }],
    })
  );
  expect(cardVersionOf(first, { closures: [baseClosure] })).not.toBe(
    cardVersionOf(first, {
      closures: [{ ...baseClosure, todoItemRefs: ["entry_1"] }],
    })
  );
  expect(cardVersionOf(first, { closures: [baseClosure] })).not.toBe(
    cardVersionOf(first, {
      closures: [{ ...baseClosure, matterId: "matter_2" }],
    })
  );
  expect(
    cardVersionOf(first, { askAgainAt: "2026-11-18T16:00:00.000Z" })
  ).not.toBe(cardVersionOf(first, { askAgainAt: "2026-11-18T17:00:00.000Z" }));
  expect(
    cardVersionOf(first, { doneSeen: { eventId: "pay_1", state: "maybe" } })
  ).not.toBe(
    cardVersionOf(first, { doneSeen: { eventId: "pay_2", state: "maybe" } })
  );
  expect(cardVersionOf(first, { endingBasis: "obs_a" })).not.toBe(
    cardVersionOf(first, { endingBasis: "obs_b" })
  );
});

test("answer-stale-revision: stale or missing cardVersion refuses with STALE_OWNER_REQUEST and zero side effects; later passes while not-yet requires cardVersion; fix:budget raise succeeds cleanly", async () => {
  setSystemTime(NOW);
  setSettings({ budget: { monthlyUsd: 50 } });

  // 1. fix:budget — stale version refuses without touching settings; matching version doubles budget cleanly (no throw from empty done[]).
  const budgetBase = baseOwnerRequest({
    group: "fix",
    kind: "fix",
    options: [
      { id: "raise", label: "Raise it", takes: null },
      { id: "keep", label: "Keep it", takes: null },
    ],
    question: "Raise this month's amount to $100?",
    ref: "fix:budget/2026-11",
    title: "Life's spending this month",
  });
  const staleBudgetVersion = cardVersionOf(budgetBase, { budgetMonthly: 25 });
  const currentBudgetCard: RequestForOwner = {
    ...budgetBase,
    cardVersion: cardVersionOf(budgetBase, { budgetMonthly: 50 }),
  };
  await expect(
    answerRequestForOwner(
      currentBudgetCard,
      { cardVersion: staleBudgetVersion, options: ["raise"] },
      "connector",
      {
        changeSetting: (changes, allowedBy) =>
          changeSetting(changes, allowedBy, "card", { by: "card" }),
      }
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readMonthlyUsd()).toBe(50);

  // Missing cardVersion also refuses.
  await expect(
    answerRequestForOwner(
      currentBudgetCard,
      { options: ["raise"] },
      "connector",
      {
        changeSetting: (changes, allowedBy) =>
          changeSetting(changes, allowedBy, "card", { by: "card" }),
      }
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readMonthlyUsd()).toBe(50);

  // Matching cardVersion doubles budget and returns non-empty done (no post-mutation throw).
  const raised = await answerRequestForOwner(
    currentBudgetCard,
    { cardVersion: currentBudgetCard.cardVersion, options: ["raise"] },
    "connector",
    {
      changeSetting: (changes, allowedBy) =>
        changeSetting(changes, allowedBy, "card", { by: "card" }),
    }
  );
  expect(raised.done.length).toBeGreaterThan(0);
  expect(readMonthlyUsd()).toBe(100);

  // 2. guessed person — stale version writes zero corrections; Later passes without cardVersion.
  const guessBase = baseOwnerRequest({ about: ["+33600000001"] });
  const guessCard: RequestForOwner = {
    ...guessBase,
    cardVersion: cardVersionOf(guessBase),
  };
  await expect(
    answerRequestForOwner(
      guessCard,
      { cardVersion: "ffffffffffffffff", options: ["this-is"] },
      "connector"
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readCorrections()).toEqual([]);

  const deferred = await answerRequestForOwner(
    guessCard,
    { options: [LATER] },
    "connector"
  );
  expect(deferred.done).toHaveLength(1);

  // 3. your move `not-yet` and `done` both refuse without matching cardVersion; matching `not-yet` writes `step-not-yet`.
  const moveBase = baseOwnerRequest({
    group: "your move",
    kind: "your move",
    options: [
      { ends: "step", id: "done", label: "Mark step done", takes: null },
      { id: "not-yet", label: "Not yet", takes: null },
    ],
    ref: "move:matter_1/obs_1",
    subject: "obs_1",
    title: "Pay invoice",
  });
  const moveCard: RequestForOwner = {
    ...moveBase,
    cardVersion: cardVersionOf(moveBase, {
      closures: [
        {
          action: "done",
          matterId: "matter_1",
          matterOutcome: "closes_matter",
          optionId: "done",
          stepRefs: ["obs_1"],
          todoItemRefs: [],
        },
      ],
    }),
  };
  let endedCalled = false;
  await expect(
    answerRequestForOwner(
      moveCard,
      { cardVersion: "0000000000000000", options: ["done"] },
      "connector",
      {
        endYourMove: () => {
          endedCalled = true;
          return Promise.resolve([{ ok: true }]);
        },
      }
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(endedCalled).toBe(false);

  await expect(
    answerRequestForOwner(moveCard, { options: ["not-yet"] }, "connector")
  ).rejects.toThrow(STALE_OWNER_REQUEST);

  const notYet = await answerRequestForOwner(
    moveCard,
    { cardVersion: moveCard.cardVersion, options: ["not-yet"] },
    "connector"
  );
  expect(notYet.done).toHaveLength(1);
  expect(notYet.done[0]).toMatchObject({ kind: "step-not-yet" });

  // 4. a your move's Hand over: a stale version does not start an agent.
  const handOverBase = baseOwnerRequest({
    goal: "Book the plumber",
    group: "your move",
    kind: "your move",
    options: [{ id: "start", label: "Hand over", takes: null }],
    ref: "move:matter_99/obs_99",
    title: "Book the plumber",
  });
  const handOverCard: RequestForOwner = {
    ...handOverBase,
    cardVersion: cardVersionOf(handOverBase),
  };
  let started = false;
  await expect(
    answerRequestForOwner(
      handOverCard,
      { cardVersion: "aaaaaaaaaaaaaaaa", options: ["start"] },
      "connector",
      {
        startAgent: () => {
          started = true;
          return Promise.resolve({ ask: "ask_1" });
        },
      }
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(started).toBe(false);

  // 5. editDraftWithVersion — stale or missing cardVersion withdraws nothing and creates no copy.
  const asked = await submitOwnerRequest(
    "owner",
    {
      ask: "Send?",
      context: "Reply",
      deadline: "2026-11-19T10:00:00.000Z",
      draft: {
        channel: "whatsapp",
        text: "See you at 8",
        to: "Kit",
      },
      onSilence: "drop",
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "drop", label: "Don't send" },
      ],
      question: "Send this to Kit?",
      title: "To Kit",
    },
    NOW,
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat: "chat-kit",
        text: "See you at 8",
        to: "Kit",
      }),
    {
      seenUpTo: { at: "2026-11-18T09:59:00.000Z", id: "m0", sameSecond: [] },
      typed: true,
    }
  );
  const countBefore = readAll().size;
  await expect(
    editDraftWithVersion(
      asked.id,
      { bubbles: [{ i: 0, text: "See you at 9" }] },
      "1111111111111111"
    )
  ).rejects.toThrow(STALE_OWNER_REQUEST);
  expect(readAll().size).toBe(countBefore);
  expect(readAll().get(asked.id)?.withdrawn).toBeUndefined();
});

test("answer-stale-revision: CLI answer-request-for-owner validates --version format via OwnerAnswerInput and enforces presence at runtime", async () => {
  expect(
    OwnerAnswerInput.safeParse({
      cardVersion: "not-hex",
      options: ["yes"],
    }).success
  ).toBe(false);
  expect(OwnerAnswerInput.safeParse({ options: [LATER] }).success).toBe(true);
  expect(
    OwnerAnswerInput.safeParse({
      cardVersion: "aaaaaaaaaaaaaaaa",
      options: ["yes"],
    }).success
  ).toBe(true);

  // CLI rejects missing --version (runtime STALE_OWNER_REQUEST / missing card) and malformed --version (Zod format).
  expect(
    await runCommander(buildMemoryCommand, [
      "answer-request-for-owner",
      "person:inf_kit",
      "this-is",
    ])
  ).toBe(1);
  expect(
    await runCommander(buildMemoryCommand, [
      "answer-request-for-owner",
      "person:inf_kit",
      "this-is",
      "--version",
      "bad",
    ])
  ).toBe(1);
});
