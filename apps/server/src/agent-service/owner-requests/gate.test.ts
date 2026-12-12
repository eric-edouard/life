import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as agentServiceRead from "../../agent-service-reads/agent-service-read";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as decisionOwners from "../../agent-service-reads/owner-request-assignment-reads";
import { clock, HOUR, iso } from "../../core/clock";
import { recordInstruction } from "../../memory/ledger/apply-instruction";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import {
  deliveryOf,
  recordDelivered,
} from "../../memory/owner-requests/owner-request-delivery";
// biome-ignore lint/performance/noNamespaceImport: a test makes one card's gating throw
import * as problems from "../../memory/owner-requests/owner-request-problems";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import {
  DECISIONS,
  DELIVERED_NOTE_MAX,
} from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { replyHourOf } from "../../memory/people/exchange-counts";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as run from "../../memory/runs/run";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { seeding } from "../test-support/test-agent-service";
import type { GateReadings } from "./gate";
import {
  checkPendingOwnerRequests,
  effectsOf,
  gateVerdictOf,
  nextBatchAtOf,
  readGate,
  SENT_BACK,
} from "./gate";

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

test("a failed call lets the card through; a good moment delivers", () => {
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
  expect(nextBatchAtOf("at 9:00 and 18:00", now, zone)).toBe(
    Date.parse("2026-11-26T02:00:00.000Z")
  );
  expect(nextBatchAtOf("whenever", now, zone)).toBeUndefined();
});

test("an earlier batch on a matter and a later one on everything both stand: the card waits for the later moment", () => {
  const line = (scope: string, text: string, day: number) => ({
    at: `2026-11-0${day}T00:00:00.000Z`,
    effect: "batch" as const,
    id: `ins_00000000000${day}`,
    said: "made up",
    schemaVersion: 1 as const,
    scope,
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

test("a failed call still keeps his quiet, his batch moment and a bad moment; only with none does it fail open", () => {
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
  ).toMatchObject({ rules: ["failed", "bad moment"], until: at(1) });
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

afterEach(() => rmSync(DECISIONS, { force: true }));

test("a failing gate never keeps a card from him nor pushes it: a failed call delivers it with no push, and so does a card whose gating throws", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  const ask = (n: number) =>
    submitOwnerRequest("desk", {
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
    [b.id, { silent: true, state: "delivered" }, ["failed: no push"]],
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
      submitOwnerRequest("desk", {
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
  const d = await submitOwnerRequest("desk", {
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
  recordInstruction({
    effect: "batch",
    said: "made up",
    scope: "all",
    text: "9:00 and 18:00",
  });
  const d = await submitOwnerRequest("desk", {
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

// Regression (gate-long-note, 6 Dec 2026): the model's send-back note ran 528 characters past the 500 the readings
// allowed; the whole reading was thrown away, and a card it meant to send back reached him with no push.
test("gate-long-note: a send-back note too long is clipped, an empty one is none; the readings stand and send the card back", async () => {
  const agentService = {
    db: openAgentServiceStore(
      join(mkdtempSync(join(tmpdir(), "life-gate-")), "d.sqlite")
    ),
    runtimes: {},
  };
  const ask = (n: number) =>
    submitOwnerRequest("desk", {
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
      title: "Book the plumber",
    });
  const note = "Say what the draft rests on. ".repeat(19);
  expect(note.length).toBeGreaterThan(DELIVERED_NOTE_MAX);
  const long = await ask(1);
  const begin = spyOn(run, "begin").mockResolvedValue({
    ask: async () => ({ ...fine, sendBack: note }),
    dir: "",
    end: () => undefined,
  } as never);
  try {
    await checkPendingOwnerRequests(agentService);
    const stored = agentQuestionsNow().find((d) => d.id === long.id);
    expect(deliveryOf(stored as never).state).toBe("sent_back");
    expect(stored?.delivered?.verdict).toBe("send_back");
    const kept = stored?.delivered?.note ?? "";
    expect(kept.length).toBeLessThanOrEqual(DELIVERED_NOTE_MAX);
    expect(kept.startsWith("Say what the draft rests on.")).toBe(true);
    expect(kept.endsWith("…")).toBe(true);
    // A blank note is none: the readings still stand.
    const blank = await ask(2);
    begin.mockResolvedValue({
      ask: async () => ({ ...fine, sendBack: " " }),
      dir: "",
      end: () => undefined,
    } as never);
    await checkPendingOwnerRequests(agentService);
    const delivered = agentQuestionsNow().find(
      (d) => d.id === blank.id
    )?.delivered;
    expect(delivered?.readings).toMatchObject({ sendBack: null });
    expect(delivered?.rules).not.toContain("failed: no push");
  } finally {
    begin.mockRestore();
  }
});

// Case gate-times-out-live: the deep tier took 4.7 to 15 s on his provider; the instant tier answers in 2 s at most.
test("the gate runs on the provider he chose: no engine pinned, so a Life with no OpenRouter key still gates", async () => {
  const begin = spyOn(run, "begin").mockRejectedValue(new Error("stop"));
  try {
    await readGate(
      {
        context: "A made-up reason.",
        deadline: iso(clock().getTime() + 48 * HOUR),
        id: "dec_made_up",
        options: [],
        question: "Test?",
        title: "a test",
      },
      [],
      0,
      "local time 10:00"
    );
    expect(begin.mock.calls[0]).toEqual([
      "desk-gate",
      "instant",
      { decision: "dec_made_up" },
    ]);
  } finally {
    begin.mockRestore();
  }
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
    const card = await submitOwnerRequest("desk", {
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
      decisionOwners,
      "requestAssignmentsOf"
    ).mockReturnValue(new Map([[card.id, "asg_x"]]));
    const turns = spyOn(agentServiceRead, "lastTurnsOf").mockReturnValue(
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

// Regression case: desk-gate-send-back-crash (a crash after recordDelivered(send_back) and before queuing SENT_BACK permanently dropped the agent's wake).
test("desk-gate-send-back-crash: top-of-tick reconcile queues SENT_BACK once from a crashed send_back card on disk", async () => {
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
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, notes_path) values (?, ?, ?, ?, ?, ?)",
      [
        assignmentId,
        agentId,
        tickTime.toISOString(),
        "owner",
        iso(tickTime.getTime() + HOUR),
        join(dir, "notes.md"),
      ]
    );
    const card = await submitOwnerRequest("desk", {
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
    // Crash state on disk: delivered(send_back) is persisted in DECISIONS, but no SENT_BACK row exists in the agent service store.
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
      event_id: `${card.id}.${SENT_BACK}`,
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
