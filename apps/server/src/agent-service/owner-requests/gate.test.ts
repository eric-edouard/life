import {
  afterEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as requestAssignments from "../../agent-service-reads/owner-request-assignment-reads";
import { clock, HOUR, iso, MIN } from "../../core/clock";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import type { GateFacts } from "../../memory/owner-requests/gate-verdict";
import {
  ALREADY_TOLD,
  effectsOf,
  gateVerdictOf,
} from "../../memory/owner-requests/gate-verdict";
import { nextTimeOfDayAt } from "../../memory/owner-requests/later-time";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import * as problems from "../../memory/owner-requests/owner-request-problems";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { replyHourOf } from "../../memory/people/exchange-counts";
import * as run from "../../memory/runs/run";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { checkPendingOwnerRequests } from "./gate";

const turnReads: typeof import("../../agent-service-reads/agent-service-turn-reads") =
  await import("../../agent-service-reads/agent-service-turn-reads");

const now = new Date("2026-11-25T12:00:00.000Z");
const at = (hours: number) => iso(now.getTime() + hours * HOUR);
const hoursOn = (hours: number) => now.getTime() + hours * HOUR;

/** `push`, `silent` or `hold <hours>` with what decided, for one row. */
const saidOf = (f: Partial<GateFacts>) => {
  const v = gateVerdictOf({ deadline: at(48), now, ...f });
  const how =
    v.verdict === "hold"
      ? `hold ${(Date.parse(v.until) - now.getTime()) / HOUR}`
      : v.silent
        ? "silent"
        : "push";
  return `${how}: ${v.rules.join(", ")}`;
};

const LEVELS = ["asked", "high", "medium"] as const;
const PUSHES = ["now", "good_moment", "none", undefined] as const;
/** What each `push` (now, good_moment, none, unset) does under `f`, at Only what I ask, Urgent only, then Life decides. */
const tableOf = (f: Partial<GateFacts> = {}) =>
  LEVELS.map((level) =>
    PUSHES.map((push) => saidOf({ ...f, level, ...(push ? { push } : {}) }))
  );
const everywhere = (said: string) => LEVELS.map(() => PUSHES.map(() => said));
/** Every row at Only what I ask of a card he did not ask for, due in `hours`: it waits in Life to its deadline. */
const onlyAsked = (hours: number, unset = "silent: no push asked") => [
  `hold ${hours}: only what he asks`,
  `hold ${hours}: only what he asks`,
  "silent: no push",
  unset,
];

describe("the interruption level: when each card pushes", () => {
  it("a free moment, two days ahead", () => {
    expect(tableOf()).toEqual([
      onlyAsked(48),
      [
        "push: urgent",
        "hold 45: urgent only",
        "silent: no push",
        "silent: no push asked",
      ],
      [
        "push: urgent",
        "push: good moment",
        "silent: no push",
        "silent: no push asked",
      ],
    ]);
    // His default level is Life decides.
    expect(saidOf({ push: "good_moment" })).toBe("push: good moment");
  });

  it("no push asked reads as `now` once due within his longest hold", () => {
    expect(LEVELS.map((level) => saidOf({ deadline: at(12), level }))).toEqual([
      "hold 12: only what he asks",
      "push: urgent",
      "push: urgent",
    ]);
    expect(saidOf({ deadline: at(13) })).toBe("silent: no push asked");
  });

  it("a sensitive subject, a passed deadline never push, whatever his words say; a matter he marked not useful only by his interrupt", () => {
    const interrupt = { effect: "interrupt", isFollowUp: false } as const;
    expect(tableOf({ isSensitive: true })).toEqual(
      everywhere("silent: sensitive: no push")
    );
    expect(tableOf({ ...interrupt, isSensitive: true })).toEqual(
      everywhere("silent: sensitive: no push")
    );
    expect(tableOf({ effect: "quiet", isSensitive: true })).toEqual(
      everywhere("silent: sensitive: no push")
    );
    expect(tableOf({ isNotUseful: true })).toEqual(
      everywhere("silent: not useful: no push")
    );
    expect(tableOf({ ...interrupt, isNotUseful: true })).toEqual(
      everywhere("push: interrupt")
    );
    expect(tableOf({ ...interrupt, deadline: at(0) })).toEqual(
      everywhere("silent: deadline passed: no push")
    );
  });

  it("his quiet holds every push while it lasts, the deadline's margin and a follow-up included", () => {
    expect(tableOf({ effect: "quiet", quietUntil: hoursOn(20) })).toEqual(
      everywhere("hold 20: quiet")
    );
    // No end named: until his words end it (the card is read again then), at most to its deadline.
    expect(tableOf({ effect: "quiet" })).toEqual(everywhere("hold 48: quiet"));
    expect(tableOf({ deadline: at(1), effect: "quiet" })).toEqual(
      everywhere("hold 1: quiet")
    );
    expect(tableOf({ effect: "quiet", isFollowUp: true })).toEqual(
      everywhere("hold 48: quiet")
    );
  });

  it("his interrupt pushes at any level, in a bad moment and before a batch", () => {
    expect(
      tableOf({
        badUntil: hoursOn(2),
        batchAt: hoursOn(6),
        effect: "interrupt",
      })
    ).toEqual(everywhere("push: interrupt"));
  });

  it("a follow-up to what he just did skips the level and the moment, on a matter he marked not useful too; one asked `none` stays quiet; never a sensitive subject", () => {
    for (const push of ["now", "good_moment", undefined] as const) {
      for (const level of LEVELS) {
        expect(
          saidOf({
            badUntil: hoursOn(2),
            isFollowUp: true,
            isNotUseful: true,
            level,
            ...(push ? { push } : {}),
          })
        ).toBe("push: follow-up");
      }
    }
    // The asker's `none` reads as on any other card, its matter not useful included.
    const quiet = { isFollowUp: true, push: "none" } as const;
    expect(LEVELS.map((level) => saidOf({ ...quiet, level }))).toEqual(
      LEVELS.map((level) => saidOf({ level, push: "none" }))
    );
    expect(saidOf({ ...quiet, isNotUseful: true, level: "medium" })).toBe(
      "silent: not useful: no push"
    );
    expect(tableOf({ isFollowUp: true, isSensitive: true })).toEqual(
      everywhere("silent: sensitive: no push")
    );
  });

  it("a card that answers an ask of his goes at a good moment at every level; his `none`, quiet and limits hold as ever", () => {
    const his = { isHisAsk: true } as const;
    const row = [
      "push: urgent",
      "push: good moment",
      "silent: no push",
      "silent: no push asked",
    ];
    expect(tableOf(his)).toEqual([row, row, row]);
    // Its moment, his batch and his reply hour still hold it, and its deadline's margin ends the wait.
    for (const [wait, said] of [
      [{ badUntil: hoursOn(2) }, "hold 2: bad moment"],
      [{ batchAt: hoursOn(20) }, "hold 20: batch"],
      [{ replyAt: hoursOn(5) }, "hold 5: reply time"],
      [
        { badUntil: hoursOn(2), deadline: at(3) },
        "push: bad moment, deadline near",
      ],
    ] as const) {
      for (const level of LEVELS) {
        expect(saidOf({ ...his, ...wait, level, push: "good_moment" })).toBe(
          said
        );
      }
    }
    for (const [limit, said] of [
      [{ isSensitive: true }, "silent: sensitive: no push"],
      [{ isNotUseful: true }, "silent: not useful: no push"],
      [{ deadline: at(0) }, "silent: deadline passed: no push"],
      [{ effect: "quiet" }, "hold 48: quiet"],
    ] as const) {
      expect(tableOf({ ...his, ...limit })).toEqual(everywhere(said));
    }
    // Its result came in his thread first: he is told once, a follow-up included; only his `interrupt` pushes it too.
    const told = { isAlreadyTold: true, isFollowUp: true };
    const silent = `silent: ${ALREADY_TOLD}`;
    expect(tableOf(told)).toEqual(everywhere(silent));
    expect(tableOf({ ...told, effect: "interrupt" })).not.toEqual(
      everywhere(silent)
    );
  });

  it("his batch moment holds what pushes, past his longest hold too", () => {
    expect(tableOf({ batchAt: hoursOn(20) })).toEqual([
      onlyAsked(48),
      [
        "hold 20: batch",
        "hold 45: urgent only",
        "silent: no push",
        "silent: no push asked",
      ],
      [
        "hold 20: batch",
        "hold 20: batch",
        "silent: no push",
        "silent: no push asked",
      ],
    ]);
    // One that came is no wait: his card is never held for the next.
    expect(saidOf({ batchAt: hoursOn(-1), push: "now" })).toBe("push: urgent");
  });

  it("a bad moment holds what pushes until it ends", () => {
    expect(tableOf({ badUntil: hoursOn(2) })).toEqual([
      onlyAsked(48),
      [
        "hold 2: bad moment",
        "hold 45: urgent only",
        "silent: no push",
        "silent: no push asked",
      ],
      [
        "hold 2: bad moment",
        "hold 2: bad moment",
        "silent: no push",
        "silent: no push asked",
      ],
    ]);
  });

  it("a bad moment holds a push for his longest hold at most, from when it began to hold it: a three-day event pushes at 12 h", () => {
    const event = { badUntil: hoursOn(72), deadline: at(96) };
    expect(saidOf({ ...event, push: "now" })).toBe("hold 12: bad moment");
    expect(
      saidOf({ ...event, badSince: hoursOn(-11), push: "good_moment" })
    ).toBe("hold 1: bad moment");
    expect(saidOf({ ...event, badSince: hoursOn(-12), push: "now" })).toBe(
      "push: urgent"
    );
    // Held for its batch since yesterday, a meeting now is a new wait.
    expect(
      saidOf({
        askedAt: hoursOn(-30),
        badUntil: hoursOn(1),
        batchAt: hoursOn(0),
        push: "good_moment",
      })
    ).toBe("hold 1: bad moment");
  });

  it("at the deadline's margin a waiting push goes out, in a bad moment too; no wait but his quiet reaches past it", () => {
    const near = { deadline: at(3) };
    expect(tableOf({ ...near, badUntil: hoursOn(2) })).toEqual([
      onlyAsked(3, "hold 3: only what he asks"),
      [
        "push: bad moment, deadline near",
        "push: bad moment, deadline near",
        "silent: no push",
        "push: bad moment, deadline near",
      ],
      [
        "push: bad moment, deadline near",
        "push: bad moment, deadline near",
        "silent: no push",
        "push: bad moment, deadline near",
      ],
    ]);
    expect(saidOf({ ...near, level: "high", push: "good_moment" })).toBe(
      "push: urgent only, deadline near"
    );
    for (const waiting of [
      { badUntil: hoursOn(10) },
      { batchAt: hoursOn(10) },
      { replyAt: hoursOn(10) },
      { level: "high" },
    ] as const) {
      expect(
        saidOf({ deadline: at(12), push: "good_moment", ...waiting })
      ).toStartWith("hold 9: ");
    }
  });

  it("`now` waits for no moment its deadline comes before", () => {
    const late = { badUntil: hoursOn(6), deadline: at(5) };
    expect(saidOf({ ...late, push: "now" })).toBe("push: urgent");
    expect(saidOf({ ...late, push: "good_moment" })).toBe("hold 2: bad moment");
    // Each wait on its own: its batch comes too late, the meeting ends in time.
    expect(
      saidOf({
        badUntil: hoursOn(1),
        batchAt: hoursOn(9),
        deadline: at(8),
        push: "now",
      })
    ).toBe("hold 1: bad moment");
  });

  it("a draft into a chat he answers in batches waits for his reply hour within his longest hold; `now` doesn't", () => {
    const reply = { push: "good_moment", replyAt: hoursOn(5) } as const;
    expect(saidOf(reply)).toBe("hold 5: reply time");
    expect(saidOf({ ...reply, replyAt: hoursOn(14) })).toBe(
      "push: good moment"
    );
    expect(saidOf({ ...reply, push: "now" })).toBe("push: urgent");
    expect(saidOf({ ...reply, deadline: at(6) })).toBe("hold 3: reply time");
  });

  it("his deadline margin is what the gate uses; a margin of 0 still pushes before the deadline", () => {
    const f = { badUntil: hoursOn(20), push: "good_moment" } as const;
    expect(saidOf({ ...f, marginHours: 3 })).toBe(saidOf(f));
    expect(saidOf({ ...f, deadline: at(4), marginHours: 1 })).toBe(
      "hold 3: bad moment"
    );
    const last = gateVerdictOf({
      deadline: at(48),
      level: "high",
      marginHours: 0,
      now,
      push: "good_moment",
    });
    expect(last).toEqual({
      rules: ["urgent only"],
      until: iso(hoursOn(48) - 5 * MIN),
      verdict: "hold",
    });
  });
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

test("a batch counts from the later of the ask and his words; a quiet's end is the first of those that hold it", () => {
  const line = (
    kind: "batch" | "quiet",
    said: string,
    more: { times?: string[]; until?: string } = {}
  ) => ({
    at: said,
    effect: {
      about: kind === "batch" ? "all" : `matter:${said}`,
      kind,
      ...(more.times ? { times: more.times } : {}),
    },
    id: "ins_000000000001",
    said: "made up",
    schemaVersion: 2 as const,
    scope: "all",
    text: "made up",
    ...(typeof more.until === "string" && more.until !== ""
      ? { until: more.until }
      : {}),
  });
  const times = ["09:00", "18:00"];
  const askedAt = new Date(at(-30));
  expect(effectsOf([line("batch", at(-60), { times })], askedAt)).toEqual({
    batchAt: nextTimeOfDayAt(times, askedAt) ?? 0,
    decidedBy: { batch: ["ins_000000000001"] },
  });
  expect(effectsOf([line("batch", at(-1), { times })], askedAt)).toEqual({
    batchAt: nextTimeOfDayAt(times, new Date(at(-1))) ?? 0,
    decidedBy: { batch: ["ins_000000000001"] },
  });
  expect(
    effectsOf(
      [
        line("quiet", at(-3), { until: at(9) }),
        line("quiet", at(-2), { until: at(4) }),
      ],
      askedAt
    )
  ).toMatchObject({ effect: "quiet", quietUntil: hoursOn(4) });
});

afterEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("a failing gate never keeps a card from him, pushes it nor loses its push: a card whose gating throws shows and is read again; a card with no push asked is delivered with no push", async () => {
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
  expect(
    lines.map((d) => [d.id, deliveryOf(d), d.delivered?.rules])
  ).toMatchObject([
    [
      a.id,
      {
        state: "held",
        visibleInLife: true,
      },
      ["gate failed"],
    ],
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
    [{ silent: true, state: "delivered" }, ["no push"]],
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
    agentQuestionsNow().filter(
      (d) => ids.has(d.id) && d.delivered !== undefined
    ).length
  ).toBe(15);
});

test("a bad moment's hold that ended is read again in code, on the card's own push, never on what an older line stored: no second model call", async () => {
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
    push: "good_moment",
    recommended: "tue",
    title: "Book the plumber",
  });
  recordDelivered(d.id, {
    readings: { canActNow: false, importance: "low", urgency: "low" },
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

test("ended-hold-held-again: a batch hold that ended pushes, never held for the next batch moment by its own rule", async () => {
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
  const askedAt = clock();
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
    push: "good_moment",
    recommended: "tue",
    title: "Book the plumber",
  });
  const batchAt = nextTimeOfDayAt(["09:00", "18:00"], askedAt) ?? 0;
  recordDelivered(d.id, {
    rules: ["batch"],
    until: iso(batchAt),
    verdict: "hold",
  });
  setSystemTime(new Date(batchAt + 1000));
  const calls = spyOn(run, "begin");
  try {
    const cardNow = agentQuestionsNow().find((x) => x.id === d.id);
    if (!cardNow) {
      throw new Error("missing card");
    }
    expect(deliveryOf(cardNow)).toEqual({
      state: "pending",
      visibleInLife: true,
    });
    await checkPendingOwnerRequests(agentService);
    expect(calls).not.toHaveBeenCalled();
  } finally {
    calls.mockRestore();
    setSystemTime();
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
test("gate-deterministic-no-second-judge: checkPendingOwnerRequests makes zero model calls and defaults to silent delivery", async () => {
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
              agent_id: "agt_0123456789ab",
              assignment_id: "asg_x",
              begun_at: null,
              cause: "answer",
              context_used: null,
              ended_at: null,
              heard_at: null,
              id: 1,
              matter_id: null,
              model: null,
              move: null,
              outcome: null,
              reminded_at: null,
              session: null,
              started_at: iso(tickStart.getTime() - HOUR),
            },
          ],
        ],
      ])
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
