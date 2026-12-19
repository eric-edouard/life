import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as agentServiceRead from "../../agent-service-reads/agent-service-read";
import * as requestAssignments from "../../agent-service-reads/owner-request-assignment-reads";
import { clock, HOUR, iso } from "../../core/clock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { SENT_BACK } from "../../events/events";
import { appendOwnerInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { nextTimeOfDayAt } from "../../memory/owner-requests/later-time";
import {
  deliveryOf,
  recordDelivered,
} from "../../memory/owner-requests/owner-request-delivery";
import * as problems from "../../memory/owner-requests/owner-request-problems";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import {
  DELIVERED_NOTE_MAX,
  OWNER_REQUESTS,
} from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { replyHourOf } from "../../memory/people/exchange-counts";
import * as run from "../../memory/runs/run";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { seeding } from "../test-support/test-agent-service";
import {
  cardHoldsOf,
  checkPendingOwnerRequests,
  effectsOf,
  GateReadings,
  gateVerdictOf,
} from "./gate";

const turnReads: typeof import("../../agent-service-reads/agent-service-turn-reads") =
  await import("../../agent-service-reads/agent-service-turn-reads");

const now = new Date("2026-11-25T12:00:00.000Z");
const at = (hours: number) => iso(now.getTime() + hours * HOUR);
const fine: GateReadings = {
  canActNow: true,
  evidence: "strong",
  goodMoment: true,
  importance: "normal",
  sendBack: null,
  sensitive: false,
  urgency: "normal",
};
const verdict = (
  readings: Partial<GateReadings> | null,
  more: {
    badUntil?: number;
    batchAt?: number;
    deadline?: string;
    effect?: "interrupt" | "quiet";
    wasSentBack?: boolean;
  } = {}
) =>
  gateVerdictOf({
    deadline: more.deadline ?? at(48),
    now,
    readings: readings && { ...fine, ...readings },
    wasSentBack: more.wasSentBack ?? false,
    ...(more.batchAt === undefined ? {} : { batchAt: more.batchAt }),
    ...(more.badUntil === undefined ? {} : { badUntil: more.badUntil }),
    ...(more.effect ? { effect: more.effect } : {}),
  }).verdict;

// The owner's decision of 19 Dec 2026: the gate's hold numbers are his preferences, today's values by default.
test("card holds: his defaults (12 h longest, 3 h not now, 3 h margin) hold, and his own values are what the gate uses", () => {
  const notNow = { goodMoment: false };
  const holdOf = (holds?: ReturnType<typeof cardHoldsOf>, deadline = at(48)) =>
    gateVerdictOf({
      deadline,
      ...(holds ? { holds } : {}),
      now,
      readings: { ...fine, ...notNow },
      wasSentBack: false,
    });
  expect(holdOf()).toMatchObject({ until: at(3), verdict: "hold" });
  expect(holdOf(cardHoldsOf(PREFERENCE_DEFAULTS))).toEqual(holdOf());
  const his = cardHoldsOf({
    cardDeadlineMarginHours: 1,
    cardMaxHoldHours: 6,
    notNowHoldHours: 5,
  });
  expect(holdOf(his)).toMatchObject({ until: at(5), verdict: "hold" });
  // His margin: a card due in 4 h waits to 3 h before it, not 2 h (the default 3 h margin's 1 h).
  expect(holdOf(his, at(4))).toMatchObject({ until: at(3), verdict: "hold" });
  expect(holdOf(undefined, at(4))).toMatchObject({
    until: at(1),
    verdict: "hold",
  });
  // His longest hold caps a low-urgency card's wait.
  const low = gateVerdictOf({
    deadline: at(48),
    holds: his,
    now,
    readings: { ...fine, ...notNow, urgency: "low" },
    wasSentBack: false,
  });
  expect(low).toMatchObject({ until: at(6), verdict: "hold" });
});

test("no push asked lets the card through; a good moment delivers", () => {
  expect(verdict(null)).toBe("deliver");
  expect(verdict({})).toBe("deliver");
});

test("a send-back only once per piece of work; a sensitive card is sent back once, then delivered with no push", () => {
  expect(verdict({ sendBack: "Do the search yourself." })).toBe("send_back");
  expect(verdict({ sendBack: "Do it yourself." }, { wasSentBack: true })).toBe(
    "deliver"
  );
  expect(verdict({ sensitive: true })).toBe("send_back");
  expect(
    gateVerdictOf({
      deadline: at(48),
      now,
      readings: { ...fine, sensitive: true },
      wasSentBack: true,
    })
  ).toMatchObject({ silent: true, verdict: "deliver" });
});

test("not a good moment holds: 3 hours when urgency is normal, 12 when low; high urgency and interrupt pass", () => {
  expect(
    gateVerdictOf({
      deadline: at(48),
      now,
      readings: { ...fine, goodMoment: false },
      wasSentBack: false,
    })
  ).toMatchObject({ until: at(3), verdict: "hold" });
  expect(
    gateVerdictOf({
      deadline: at(48),
      now,
      readings: { ...fine, canActNow: false, urgency: "low" },
      wasSentBack: false,
    })
  ).toMatchObject({ until: at(12), verdict: "hold" });
  expect(verdict({ goodMoment: false, urgency: "high" })).toBe("deliver");
  expect(verdict({ goodMoment: false }, { effect: "interrupt" })).toBe(
    "deliver"
  );
});

test("never held past 12 hours (or the batch moment), nor into the 3 hours before its deadline; a hold that would end now delivers", () => {
  expect(
    gateVerdictOf({
      batchAt: now.getTime() + 20 * HOUR,
      deadline: at(48),
      now,
      readings: fine,
      wasSentBack: false,
    })
  ).toMatchObject({ until: at(20) });
  expect(
    gateVerdictOf({
      deadline: at(48),
      effect: "quiet",
      now,
      readings: fine,
      wasSentBack: false,
    })
  ).toMatchObject({ until: at(12) });
  expect(
    gateVerdictOf({
      deadline: at(5),
      now,
      readings: { ...fine, goodMoment: false },
      wasSentBack: false,
    })
  ).toMatchObject({ until: at(2) });
  expect(verdict({ goodMoment: false }, { deadline: at(2) })).toBe("deliver");
  expect(verdict({}, { effect: "quiet" })).toBe("hold");
});

test("a draft into a chat he answers in batches waits for his reply hour, within 12 hours; Life's app open is a free moment", () => {
  const facts = { deadline: at(48), now, wasSentBack: false };
  expect(
    gateVerdictOf({
      ...facts,
      readings: fine,
      replyAt: now.getTime() + 5 * HOUR,
    })
  ).toMatchObject({ rules: ["reply time"], until: at(5), verdict: "hold" });
  expect(
    gateVerdictOf({
      ...facts,
      readings: fine,
      replyAt: now.getTime() + 14 * HOUR,
    })
  ).toMatchObject({ verdict: "deliver" });
  expect(
    gateVerdictOf({
      ...facts,
      deadline: at(6),
      readings: fine,
      replyAt: now.getTime() + 5 * HOUR,
    })
  ).toMatchObject({ until: at(3) });
  expect(
    gateVerdictOf({
      ...facts,
      readings: { ...fine, urgency: "high" },
      replyAt: now.getTime() + 5 * HOUR,
    }).verdict
  ).toBe("deliver");
  expect(
    gateVerdictOf({
      ...facts,
      isAppOpen: true,
      readings: { ...fine, goodMoment: false },
    }).verdict
  ).toBe("deliver");
});

test("his reply hour: a median of his answers' hours, only when he answers in batches", () => {
  const row = (hour: number, wait: number) => ({
    days: ["2026-11-20"],
    got: 1,
    gotDeleted: 0,
    heOpened: false,
    hisAnswerHours: [hour],
    hisWaits: [wait],
    sent: 1,
    sentDeleted: 0,
    start: at(-24),
    theirWaits: [],
  });
  const batched = [20, 21, 21, 22, 21].map((h) => row(h, 300));
  expect(replyHourOf(batched, now)).toBe(21);
  expect(replyHourOf(batched.slice(0, 4), now)).toBeUndefined();
  expect(
    replyHourOf(
      [20, 21, 21, 22, 21].map((h) => row(h, 10)),
      now
    )
  ).toBeUndefined();
});

test("a batch instruction's next moment, in his zone", () => {
  const zone = "Asia/Bangkok";
  // 12:00Z is 19:00 in Bangkok: the next of 9:00 and 18:00 is tomorrow's 9:00.
  expect(nextTimeOfDayAt(["09:00", "18:00"], now, zone)).toBe(
    Date.parse("2026-11-26T02:00:00.000Z")
  );
  expect(nextTimeOfDayAt([], now, zone)).toBeUndefined();
});

test("an earlier batch on a matter and a later one on everything both stand: the card waits for the later moment", () => {
  const line = (about: string, text: string, day: number) => ({
    at: `2026-11-0${day}T00:00:00.000Z`,
    effect: { about, kind: "batch" as const, times: [text.slice(3)] },
    id: `ins_00000000000${day}`,
    said: "made up",
    schemaVersion: 2 as const,
    scope: about,
    text,
  });
  const both = effectsOf(
    [line("matter:m1", "at 23:00", 1), line("all", "at 13:00", 2)],
    now
  ).batchAt;
  const alone = [
    effectsOf([line("matter:m1", "at 23:00", 1)], now).batchAt ?? 0,
    effectsOf([line("all", "at 13:00", 2)], now).batchAt ?? 0,
  ];
  expect(both).toBe(Math.max(...alone));
});

test("his quiet beats the model's urgency: held, unless the deadline is within 3 hours", () => {
  const urgent = { ...fine, urgency: "high" as const };
  expect(verdict(urgent, { effect: "quiet" })).toBe("hold");
  expect(verdict(urgent, { deadline: at(2), effect: "quiet" })).toBe("deliver");
  expect(verdict(urgent)).toBe("deliver");
});

test("his batch moment holds an urgent card, unless its deadline comes first", () => {
  // Regression (review of the card push field): an asker's `push: now` went out ahead of his batch moment.
  const urgent = { importance: "high" as const, urgency: "high" as const };
  const batchAt = now.getTime() + 6 * HOUR;
  expect(verdict(urgent, { batchAt })).toBe("hold");
  expect(verdict(urgent, { batchAt, deadline: at(5) })).toBe("deliver");
  expect(verdict(urgent)).toBe("deliver");
});

test("no push asked still keeps his quiet, his batch moment and a bad moment", () => {
  expect(verdict(null, { effect: "quiet" })).toBe("hold");
  expect(verdict(null, { batchAt: now.getTime() + 2 * HOUR })).toBe("hold");
  expect(
    gateVerdictOf({
      badUntil: now.getTime() + HOUR,
      deadline: at(48),
      now,
      readings: null,
      wasSentBack: false,
    })
  ).toMatchObject({ rules: ["no push asked", "bad moment"], until: at(1) });
  expect(verdict(null, { effect: "interrupt" })).toBe("deliver");
  expect(verdict(null, { deadline: at(2), effect: "quiet" })).toBe("deliver");
});

test("a card on a matter he marked not useful is delivered with no push, even an urgent one; his interrupt still pushes it", () => {
  expect(
    gateVerdictOf({
      deadline: at(48),
      isNotUseful: true,
      now,
      readings: { ...fine, urgency: "high" },
      wasSentBack: false,
    })
  ).toMatchObject({
    rules: ["not useful: no push"],
    silent: true,
    verdict: "deliver",
  });
  expect(
    gateVerdictOf({
      deadline: at(48),
      effect: "interrupt",
      isNotUseful: true,
      now,
      readings: fine,
      wasSentBack: false,
    })
  ).toMatchObject({ rules: ["interrupt"], verdict: "deliver" });
});

test("low importance and weak evidence never push; weak evidence is sent back once first; his interrupt still pushes a low one", () => {
  expect(
    gateVerdictOf({
      deadline: at(48),
      now,
      readings: { ...fine, importance: "low" },
      wasSentBack: false,
    })
  ).toMatchObject({ silent: true, verdict: "deliver" });
  expect(verdict({ evidence: "weak" })).toBe("send_back");
  expect(
    gateVerdictOf({
      deadline: at(48),
      now,
      readings: { ...fine, evidence: "weak" },
      wasSentBack: true,
    })
  ).toMatchObject({ rules: ["weak evidence: no push"], silent: true });
  expect(
    gateVerdictOf({
      deadline: at(48),
      effect: "interrupt",
      now,
      readings: { ...fine, importance: "low" },
      wasSentBack: false,
    })
  ).toMatchObject({ rules: ["interrupt"], verdict: "deliver" });
  // A sensitive card never pushes, even under his interrupt.
  expect(
    gateVerdictOf({
      deadline: at(48),
      effect: "interrupt",
      now,
      readings: { ...fine, sensitive: true },
      wasSentBack: true,
    })
  ).toMatchObject({ silent: true });
});

test('a bad moment holds a card until it ends, never stretched by the model\'s own "not now"', () => {
  expect(verdict({}, { badUntil: now.getTime() + 2 * HOUR })).toBe("hold");
  expect(
    gateVerdictOf({
      badUntil: now.getTime() + HOUR / 4,
      deadline: at(48),
      now,
      readings: { ...fine, goodMoment: false },
      wasSentBack: false,
    })
  ).toMatchObject({
    rules: ["bad moment"],
    until: iso(now.getTime() + HOUR / 4),
  });
  // Past its 12 hours in a bad moment (Focus left on, re-read every 15 minutes): delivered, never held on nor pushed.
  expect(
    gateVerdictOf({
      askedAt: now.getTime() - 13 * HOUR,
      badUntil: now.getTime() + HOUR / 4,
      deadline: at(48),
      now,
      readings: fine,
      wasSentBack: false,
    })
  ).toMatchObject({
    rules: ["bad moment", "longest hold"],
    silent: true,
    verdict: "deliver",
  });
  // A high urgency passes a meeting or Focus only for a deadline before it ends (Nod's interruption rule).
  expect(
    verdict({ urgency: "high" }, { badUntil: now.getTime() + 2 * HOUR })
  ).toBe("hold");
  expect(
    verdict(
      { urgency: "high" },
      { badUntil: now.getTime() + 2 * HOUR, deadline: at(1) }
    )
  ).toBe("deliver");
});

afterEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("a failing gate never keeps a card from him nor pushes it: a card with no push asked is delivered with no push, and so is a card whose gating throws", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  const ask = (n: number) =>
    submitOwnerRequest("agent_service", {
      agent: "agt_0123456789ab",
      ask: `Pick a day ${n}`,
      context: "A made-up reason to ask.",
      // The real clock: submitOwnerRequest checks the deadline against now.
      deadline: iso(clock().getTime() + 48 * HOUR),
      options: [
        { id: "tue", label: "Tuesday" },
        { id: "wed", label: "Wednesday" },
      ],
      question: `Which day suits you, ${n}?`,
      recommended: "tue",
      title: "Book the plumber",
    });
  const [a, b] = [await ask(1), await ask(2)];
  const failing = spyOn(run, "begin").mockRejectedValue(new Error("down"));
  // The first card's instructions can't be read: its gating throws.
  const real = problems.requestInstructionsOf;
  let calls = 0;
  const turns = spyOn(problems, "requestInstructionsOf").mockImplementation(
    (on) => {
      calls += 1;
      if (calls === 1) {
        throw new Error("a broken ledger");
      }
      return real(on);
    }
  );
  try {
    await checkPendingOwnerRequests(agentService);
  } finally {
    failing.mockRestore();
    turns.mockRestore();
  }
  const lines = agentQuestionsNow().filter(
    (d) => d.id === a.id || d.id === b.id
  );
  expect(lines.map((d) => [d.id, deliveryOf(d), d.delivered?.rules])).toEqual([
    [a.id, { silent: true, state: "delivered" }, ["gate failed"]],
    [b.id, { silent: true, state: "delivered" }, ["no push asked"]],
  ]);
});

test("the asker's push decides how a card far from its deadline is told: now and good_moment push, none and unset land with no push, never logged as failed", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  // Regression (audit 2026-12-19 #4): with no way to say how much a card matters, every card due beyond 12 hours
  // arrived silently, logged `failed: no push`.
  const pushes = ["now", "good_moment", "none", undefined] as const;
  const cards = await Promise.all(
    pushes.map((push, n) =>
      submitOwnerRequest("agent_service", {
        agent: "agt_0123456789ab",
        ask: `Pay the bill ${n}`,
        context: "A made-up bill due in two days.",
        deadline: iso(clock().getTime() + 48 * HOUR),
        options: [
          { id: "pay", label: "Pay it" },
          { id: "later", label: "Not yet" },
        ],
        question: `Pay this bill now, ${n}?`,
        ...(push ? { push } : {}),
        recommended: "pay",
        title: `Pay the bill ${n}`,
      })
    )
  );
  await checkPendingOwnerRequests(agentService);
  const byId = new Map(agentQuestionsNow().map((d) => [d.id, d] as const));
  expect(
    cards.map((c) => {
      const d = byId.get(c.id);
      return d && [deliveryOf(d), d.delivered?.rules];
    })
  ).toEqual([
    [{ state: "delivered" }, ["urgent"]],
    [{ state: "delivered" }, ["good moment"]],
    [{ silent: true, state: "delivered" }, ["low importance: no push"]],
    [{ silent: true, state: "delivered" }, ["no push asked"]],
  ]);
});

test("a burst is gated in one tick: every pending card gets its verdict, none left to pass ungated", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  const cards = await Promise.all(
    Array.from({ length: 15 }, (_, n) =>
      submitOwnerRequest("agent_service", {
        agent: "agt_0123456789ab",
        ask: `Pick a day ${n}`,
        context: "A made-up reason to ask.",
        deadline: iso(clock().getTime() + 48 * HOUR),
        options: [
          { id: "tue", label: "Tuesday" },
          { id: "wed", label: "Wednesday" },
        ],
        question: `Which day suits you, ${n}?`,
        recommended: "tue",
        title: `Book the plumber ${n}`,
      })
    )
  );
  const failing = spyOn(run, "begin").mockRejectedValue(new Error("down"));
  try {
    await checkPendingOwnerRequests(agentService);
  } finally {
    failing.mockRestore();
  }
  const ids = new Set(cards.map((c) => c.id));
  expect(
    agentQuestionsNow().filter((d) => ids.has(d.id) && d.delivered).length
  ).toBe(15);
});

test("a bad moment's hold that ended is read again in code, on its stored readings: no second model call", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  const d = await submitOwnerRequest("agent_service", {
    agent: "agt_0123456789ab",
    ask: "Pick a day",
    context: "A made-up reason to ask.",
    deadline: iso(clock().getTime() + 48 * HOUR),
    options: [
      { id: "tue", label: "Tuesday" },
      { id: "wed", label: "Wednesday" },
    ],
    question: "Which day suits you?",
    recommended: "tue",
    title: "Book the plumber",
  });
  recordDelivered(d.id, {
    // Its moment readings were of the bad moment: they never hold it again.
    readings: { ...fine, canActNow: false, goodMoment: false },
    rules: ["bad moment"],
    until: iso(clock().getTime() - 1000),
    verdict: "hold",
  });
  const calls = spyOn(run, "begin");
  try {
    await checkPendingOwnerRequests(agentService);
    expect(calls).not.toHaveBeenCalled();
  } finally {
    calls.mockRestore();
  }
  expect(
    agentQuestionsNow().find((x) => x.id === d.id)?.delivered
  ).toMatchObject({
    rules: ["good moment"],
    verdict: "deliver",
  });
});

test("a batch hold that ended is read against the moment now only, never held again by its own batch rule", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  // Regression (case ended-hold-held-again): re-running his `batch` line on the read again found the next batch moment
  // and held it for good.
  appendOwnerInstruction({
    effect: "batch",
    said: "made up",
    scope: "all",
    text: "9:00 and 18:00",
    times: ["09:00", "18:00"],
  });
  const d = await submitOwnerRequest("agent_service", {
    agent: "agt_0123456789ab",
    ask: "Pick a day",
    context: "A made-up reason to ask.",
    deadline: iso(clock().getTime() + 48 * HOUR),
    options: [
      { id: "tue", label: "Tuesday" },
      { id: "wed", label: "Wednesday" },
    ],
    question: "Which day suits you?",
    recommended: "tue",
    title: "Book the plumber",
  });
  recordDelivered(d.id, {
    readings: fine,
    rules: ["batch"],
    until: iso(clock().getTime() - 1000),
    verdict: "hold",
  });
  const calls = spyOn(run, "begin");
  try {
    expect(
      deliveryOf(agentQuestionsNow().find((x) => x.id === d.id) as never)
    ).toEqual({
      state: "pending",
    });
    await checkPendingOwnerRequests(agentService);
    expect(calls).not.toHaveBeenCalled();
  } finally {
    calls.mockRestore();
    rmSync(INSTRUCTIONS, { force: true });
  }
  expect(
    agentQuestionsNow().find((x) => x.id === d.id)?.delivered
  ).toMatchObject({
    rules: ["good moment"],
    verdict: "deliver",
  });
});

// Regression cases: gate-deterministic-no-second-judge, gate-times-out-live: pending cards are gated deterministically
// with zero LLM call (so the gate can never time out on a live model), defaulting to silent when no urgency reading is provided.
test("gate-deterministic-no-second-judge: checkPendingOwnerRequests makes zero model calls and defaults to silent delivery; long sendBack notes clip cleanly", async () => {
  const note = "Say what the draft rests on. ".repeat(19);
  expect(note.length).toBeGreaterThan(DELIVERED_NOTE_MAX);
  const clipped = GateReadings.parse({ ...fine, sendBack: note });
  expect((clipped.sendBack ?? "").length).toBeLessThanOrEqual(
    DELIVERED_NOTE_MAX
  );
  expect(clipped.sendBack?.endsWith("…")).toBe(true);
  expect(GateReadings.parse({ ...fine, sendBack: " " }).sendBack).toBeNull();

  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  const card = await submitOwnerRequest("agent_service", {
    agent: "agt_0123456789ab",
    ask: "Pick a day",
    context: "A made-up reason to ask.",
    deadline: iso(clock().getTime() + 48 * HOUR),
    options: [
      { id: "tue", label: "Tuesday" },
      { id: "wed", label: "Wednesday" },
    ],
    question: "Which day suits you?",
    recommended: "tue",
    title: "Book the plumber",
  });
  const calls = spyOn(run, "begin");
  try {
    await checkPendingOwnerRequests(agentService);
    expect(calls).not.toHaveBeenCalled();
  } finally {
    calls.mockRestore();
  }
  const delivered = agentQuestionsNow().find(
    (d) => d.id === card.id
  )?.delivered;
  expect(delivered?.verdict).toBe("deliver");
  expect(delivered?.silent).toBe(true);
});

test("thread-card-above-ask: a follow-up card is delivered at the moment its line is written, not the tick's start: an ask during the tick's wait still sees it next", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  const tickStart = new Date("2026-12-04T08:00:00.000Z");
  try {
    setSystemTime(tickStart);
    const card = await submitOwnerRequest("agent_service", {
      agent: "agt_0123456789ab",
      ask: "Pick a day",
      context: "A made-up reason to ask.",
      deadline: iso(tickStart.getTime() + 48 * HOUR),
      options: [
        { id: "tue", label: "Tuesday" },
        { id: "wed", label: "Wednesday" },
      ],
      question: "Which day suits you?",
      recommended: "tue",
      title: "Book the plumber",
    });
    const assignment = spyOn(
      requestAssignments,
      "requestAssignmentsOf"
    ).mockReturnValue(new Map([[card.id, "asg_x"]]));
    const turns = spyOn(turnReads, "lastTurnsOf").mockReturnValue(
      new Map([
        [
          "asg_x",
          [
            {
              cause: "answer",
              ended_at: null,
              started_at: iso(tickStart.getTime() - HOUR),
            },
          ],
        ],
      ]) as never
    );
    // The tick began at `tickStart`; its line is written five minutes on.
    setSystemTime(new Date(tickStart.getTime() + 5 * 60_000));
    try {
      await checkPendingOwnerRequests(agentService, tickStart);
    } finally {
      assignment.mockRestore();
      turns.mockRestore();
    }
    const d = agentQuestionsNow().find((x) => x.id === card.id);
    expect(d?.delivered?.rules).toEqual(["follow-up"]);
    expect(d?.delivered?.at).toBe("2026-12-04T08:05:00.000Z");
  } finally {
    setSystemTime();
  }
});

// Regression case: agent-service-gate-send-back-crash (a crash after recordDelivered(send_back) and before queuing SENT_BACK permanently dropped the agent's wake).
test("agent-service-gate-send-back-crash: top-of-tick reconcile queues SENT_BACK once from a crashed send_back card on disk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-gate-crash-"));
  const agentService = {
    db: openAgentServiceStore(join(dir, "d.sqlite")),
    runtimes: {},
  };
  const tickTime = new Date("2026-12-05T09:00:00.000Z");
  try {
    setSystemTime(tickTime);
    const agentId = "agt_000000000001";
    const assignmentId = "asg_000000000001";
    seeding(agentService.db).run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values (?, ?, ?, ?, ?, ?)",
      [agentId, "brief", "fake", dir, "active", tickTime.toISOString()]
    );
    seeding(agentService.db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values (?, ?, ?, ?, ?)",
      [
        assignmentId,
        agentId,
        tickTime.toISOString(),
        "owner",
        iso(tickTime.getTime() + HOUR),
      ]
    );
    const card = await submitOwnerRequest("agent_service", {
      agent: agentId,
      ask: "Send a note",
      context: "A made-up reason to ask.",
      deadline: iso(tickTime.getTime() + 48 * HOUR),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Send it?",
      recommended: "yes",
      title: "Send a note",
    });
    // Crash state on disk: delivered(send_back) is persisted in OWNER_REQUESTS, but no SENT_BACK row exists in the agent service store.
    recordDelivered(
      card.id,
      { note: "Add the source.", rules: ["send back"], verdict: "send_back" },
      tickTime
    );
    expect(
      agentServiceRead.queuedEvents(agentService.db, assignmentId)
    ).toEqual([]);

    await checkPendingOwnerRequests(agentService, tickTime);
    const afterFirst = agentServiceRead.queuedEvents(
      agentService.db,
      assignmentId
    );
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]).toMatchObject({
      event_id: `${card.id}.decision.sent_back`,
      name: SENT_BACK,
    });

    // A second tick is a no-op: never double-queues SENT_BACK.
    await checkPendingOwnerRequests(agentService, tickTime);
    expect(
      agentServiceRead.queuedEvents(agentService.db, assignmentId)
    ).toHaveLength(1);
  } finally {
    setSystemTime();
    agentService.db.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
