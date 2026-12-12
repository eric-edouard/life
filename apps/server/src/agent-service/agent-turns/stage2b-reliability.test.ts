import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  agentOf,
  currentAssignmentOf,
  eventHeard,
  openTurn,
  SPENDING_STOP,
  selectQueuedEvents,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, HOUR, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import {
  DECISION_ANSWERED,
  ownerRequestCursorOf,
  pollOwnerRequests,
  requestAnswerEventIdOf,
} from "../../events/events";
import { ENDS_WORK } from "../../host/http/tools/shared-write";
import {
  answerSubmittedRequest,
  recordDoneSeen,
} from "../../memory/owner-requests/answer-submitted-request";
import { withdrawAnswer } from "../../memory/owner-requests/owner-request-after-answer";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { DECISIONS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { register, setWait } from "../assignments/assignment-writes";
import { askAssignment, readQuestion } from "../main-session/main-questions";
import { askMainSession } from "../main-session/main-session";
import { tellAgent } from "../main-session/main-session-handed-work";
import { askLifeRefOf } from "../main-session/main-session-turn-state";
import { pollAnswers } from "../owner-requests/answer-poll";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { spendingStopInTurn } from "../owner-requests/spending-stop";
import { refusalOf } from "../registered-agent-tools/turn-refusal";
import type { Connection } from "../runtimes/session-runtime";
import { sessionRuntime } from "../runtimes/session-runtime";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  advance,
  flush,
  on,
  seeding,
  setup,
  setupWorker,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import {
  endLostTurns,
  endTurnsCutByRestart,
  stopWithdrawn,
} from "./recover-agent-turns";
import { claimAgentTurn } from "./run-agent-turn";
import { markTurnBegun, settleAgentTurn } from "./settle-agent-turn";

// Stage 2B execution reliability regressions (#1976): durable ask/handoff receipts, durable turn-input membership
// across restart, versioned card re-answers behind the public event ID, question lifetime across failed unbegun turns,
// spend-approval wait binding, and wedged begun-turn recovery. Made-up fixtures only.

afterEach(() => {
  setSystemTime();
  setSettings({ budget: null, desk: null });
  rmSync(DECISIONS, { force: true });
});

const spendingCardInput = (title = "Test bakery spending stop") => ({
  ask: "Keep working on the bakery search?",
  context: "Spent 2.50 of 2.00; next stop 4.00.",
  deadline: new Date(clock().getTime() + 24 * HOUR).toISOString(),
  options: [
    { id: "keep_going", label: "Keep going" },
    { id: "stop_here", label: "Stop here" },
  ],
  question: "Keep working on the bakery search?",
  recommended: "keep_going",
  title,
});

test("durable askLifeRefOf keys handoffs by durable ask key rather than numeric turn, and Ask Life retries never duplicate handoffs", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  const worker = register(t.agentService, {
    brief: "Test worker for bakery quotes",
    runtime: "pi",
  });
  const ask1 = askMainSession(
    t.agentService,
    { key: "ask-durable-1", words: "Ask the worker to check bakery hours" },
    () => undefined
  );
  await flush();
  const mainId = t.agentService.db
    .query<{ id: string }, []>("select id from agent where role = 'main'")
    .get()?.id;
  const turn1 = openTurn(t.agentService.db, mainId ?? "")?.id;
  expect(turn1).toBeNumber();

  const refA = askLifeRefOf(t.agentService, turn1, "tell_agent", {
    agent: worker,
    words: "check bakery hours",
  });
  expect(refA).toContain("ask:ask-durable-1");
  expect(refA).not.toContain(`:${turn1}:`);

  const told1 = await tellAgent(
    t.agentService,
    worker,
    "Ask the worker to check bakery hours",
    turn1
  );
  const told2 = await tellAgent(
    t.agentService,
    worker,
    "Ask the worker to check bakery hours",
    turn1
  );
  expect("ask" in told1 && "ask" in told2 && told1.ask === told2.ask).toBe(
    true
  );

  // Even if a second numeric turn ID is linked to the same thread_entry / ask_key, the ref is identical.
  const laterTurn = (turn1 ?? 0) + 99;
  const refAfter = askLifeRefOf(t.agentService, laterTurn, "tell_agent", {
    agent: worker,
    words: "check bakery hours",
  });
  expect(refAfter).toContain(`turn:${(turn1 ?? 0) + 99}`);
  seeding(t.agentService.db).run(
    "update thread_entry set turn_id = ? where ask_key = ?",
    [(turn1 ?? 0) + 99, "ask-durable-1"]
  );
  expect(
    askLifeRefOf(t.agentService, (turn1 ?? 0) + 99, "tell_agent", {
      agent: worker,
      words: "check bakery hours",
    })
  ).toBe(refA);

  // Settle the ask and retry after restart (outside in-memory byKey): stored reply replays, no second turn runs.
  const ref = t.fake.said[0]?.ref ?? "";
  t.fake.hear(ref, { kind: "words", text: "Handed to the worker." });
  t.fake.exit(ref);
  expect(await ask1).toMatchObject({
    kind: "reply",
    text: "Handed to the worker.",
  });
  const restarted = { ...t.agentService, db: openAgentServiceStore(t.path) };
  expect(
    await askMainSession(
      restarted,
      { key: "ask-durable-1", words: "Ask the worker to check bakery hours" },
      () => undefined
    )
  ).toMatchObject({ kind: "reply", text: "Handed to the worker." });
  expect(t.fake.said).toHaveLength(1);
});

test("durable turn-input membership settles exact handed events after restart while leaving late events untouched", async () => {
  const { agentService, path } = setup();
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const a = agentOf(agentService.db, agent);
  const s = currentAssignmentOf(agentService.db, agent);
  if (!(a && s)) {
    throw new Error("Test: missing agent or assignment");
  }
  const nowIso = clock().toISOString();
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_handed', 'message.received', '{}', ?)",
    [s.id, nowIso]
  );
  const selected = selectQueuedEvents(agentService.db, s.id);
  const turn = claimAgentTurn(agentService.db, {
    agent: a,
    assignmentId: s.id,
    cause: "event",
    selectedEvents: selected,
  });
  if (turn === null) {
    throw new Error("Test: claim failed");
  }
  expect(markTurnBegun(agentService.db, turn)).toBe(true);
  // Late event arrives after turn began.
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_late', 'message.received', '{}', ?)",
    [s.id, nowIso]
  );
  // Agent sets wait, then helper restarts before watchTurnRun settles.
  await setWait(agentService, s, {
    events: [],
    reason: "waiting",
    until: new Date(clock().getTime() + HOUR).toISOString(),
  });
  const restarted = { ...agentService, db: openAgentServiceStore(path) };
  await endLostTurns(restarted);
  expect(turnOf(restarted.db, turn)?.outcome).toBe("waited");
  const rows = restarted.db
    .query<{ consumed_at: string | null; event_id: string }, [string]>(
      "select event_id, consumed_at from event where assignment_id = ? order by rowid"
    )
    .all(s.id);
  expect(rows[0]?.event_id).toBe("evt_handed");
  expect(rows[0]?.consumed_at).not.toBeNull();
  expect(rows[1]?.event_id).toBe("evt_late");
  expect(rows[1]?.consumed_at).toBeNull();
  // Settled, the event keeps its state on its row: the ledger forgets it.
  expect(
    restarted.db
      .query<{ ref: string }, [number]>(
        "select ref from turn_input where turn_id = ?"
      )
      .all(turn)
  ).toEqual([]);

  // A cut turn leaves its event unsettled for retry.
  const selected2 = selectQueuedEvents(restarted.db, s.id);
  const turn2 = claimAgentTurn(restarted.db, {
    agent: a,
    assignmentId: s.id,
    cause: "event",
    selectedEvents: selected2,
  });
  if (turn2 === null) {
    throw new Error("Test: second claim failed");
  }
  expect(markTurnBegun(restarted.db, turn2)).toBe(true);
  endTurnsCutByRestart(restarted);
  expect(
    restarted.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where assignment_id = ? and event_id = 'evt_late'"
      )
      .get(s.id)?.consumed_at
  ).toBeNull();
});

test("versioned card re-answers: Undo + re-answer before the tick delivers both same-option and different-option re-answers behind the public event ID", async () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  const start = clock();
  const card = await submitAgentRequest(
    agentService,
    s,
    spendingCardInput("Pick a bakery")
  );
  // Prime the decision cursor before the first answer.
  pollAnswers(agentService);

  // Answer v0 ("keep"), then pollAnswers queues dec_...answered.
  advance(1000);
  await answerSubmittedRequest(card.id, ["keep_going"]);
  advance(1000);
  pollAnswers(agentService);
  const v0Row = agentService.db
    .query<{ event_id: string; payload: string }, [string]>(
      "select event_id, payload from event where assignment_id = ? and name = 'decision.answered'"
    )
    .all(s.id);
  expect(v0Row.map((r) => r.event_id)).toEqual([`${card.id}.answered`]);

  // Undo AND re-answer with the SAME option ("keep") BEFORE the next tick.
  advance(1000);
  withdrawAnswer(card.id);
  advance(1000);
  await answerSubmittedRequest(card.id, ["keep_going"], "updated note");
  advance(1000);
  const d1 = agentQuestionsNow().find((d) => d.id === card.id);
  if (!d1) {
    throw new Error("Test: missing card");
  }
  expect(requestAnswerEventIdOf(d1)).toBe(`${card.id}.answered#v1`);
  // Public MCP pollOwnerRequests still exposes `${card.id}.answered`.
  const pub = pollOwnerRequests(
    DECISION_ANSWERED,
    ownerRequestCursorOf(start),
    AGENT_SERVICE_ID
  );
  expect(pub.events.find((e) => e.data.id === card.id)?.eventId).toBe(
    `${card.id}.answered`
  );

  await stopWithdrawn(agentService);
  pollAnswers(agentService);
  const v1Rows = agentService.db
    .query<{ event_id: string; payload: string }, [string]>(
      "select event_id, payload from event where assignment_id = ? and name = 'decision.answered'"
    )
    .all(s.id);
  expect(v1Rows.map((r) => r.event_id)).toEqual([`${card.id}.answered#v1`]);
  expect(JSON.parse(v1Rows[0]?.payload ?? "{}").answer.note).toBe(
    "updated note"
  );
  expect(
    eventHeard(agentService.db, s.id, requestAnswerEventIdOf(d1)).told
  ).toBe("queued");

  // Undo AND re-answer with a DIFFERENT option ("stop") BEFORE the next tick.
  advance(1000);
  withdrawAnswer(card.id);
  advance(1000);
  await answerSubmittedRequest(card.id, ["stop_here"]);
  advance(1000);
  await stopWithdrawn(agentService);
  pollAnswers(agentService);
  const v2Rows = agentService.db
    .query<{ event_id: string; payload: string }, [string]>(
      "select event_id, payload from event where assignment_id = ? and name = 'decision.answered'"
    )
    .all(s.id);
  expect(v2Rows.map((r) => r.event_id)).toEqual([`${card.id}.answered#v2`]);
  expect(JSON.parse(v2Rows[0]?.payload ?? "{}").answer.options).toEqual([
    "stop_here",
  ]);
});

test("question lifetime: failed unbegun turn retains main_question row for retry, while settled delivery expires it", () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  const asked = askAssignment(agentService, s.id, "Did the bakery confirm?");
  if ("error" in asked) {
    throw new Error(asked.error);
  }
  const finishRefusal = () =>
    refusalOf(
      agentService,
      ENDS_WORK,
      {},
      { cause: "main_question" } as never,
      null,
      s
    );
  const at = clock().toISOString();
  // Failed unbegun turn (begun_at = null, outcome = 'failed'): question MUST survive for retry!
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?, ?, 'main_question', ?, ?, 'failed')",
    [agent, s.id, at, at]
  );
  expect(finishRefusal()?.message).toContain("read it");
  expect(readQuestion(agentService, s, asked.id)).toEqual({
    words: "Did the bakery confirm?",
  });

  // A second question whose begun turn failed with retries remaining also survives until its event settles.
  advance(1000);
  const q2 = askAssignment(agentService, s.id, "What about delivery?");
  if ("error" in q2) {
    throw new Error(q2.error);
  }
  const at2 = clock().toISOString();
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values (?, ?, 'main_question', ?, ?, ?, 'failed')",
    [agent, s.id, at2, at2, at2]
  );
  expect(finishRefusal()?.message).toContain("read it");
  // Once its event is dropped (retries exhausted), dropExpired removes it.
  seeding(agentService.db).run(
    "update event set dropped_at = ? where event_id = ?",
    [at2, q2.id]
  );
  expect(finishRefusal()).toBeNull();
  expect(() => readQuestion(agentService, s, q2.id)).toThrow("is no question");
});

test("spend-approval wait binding: unpublished, sent-back, declined, or unrelated cards never authorize spend or wedge the assignment", async () => {
  const { agentService, fake } = setup();
  setSettings({ budget: { monthlyUsd: 100 } });
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const s = on(agentService, agent);
  const at = clock().toISOString();

  // 1. Attempted spending-stop turn with NO published card: must NOT wedge the assignment in "waits" or raise the stop.
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd, stopped_spending) values (?, ?, ?, ?, ?, ?, 'failed', 2.5, 1)",
    [agent, s.id, SPENDING_STOP, at, at, at]
  );
  advance(10 * MIN);
  await wakeDue(agentService);
  // Assignment was NOT wedged: wakeDue launched a new SPENDING_STOP turn.
  const open1 = openTurn(agentService.db, agent);
  expect(open1?.cause).toBe(SPENDING_STOP);

  // 2. Agent asks a spending-stop card, then gate sends it back: must NOT wedge or authorize spend.
  const sentBackCard = await submitAgentRequest(
    agentService,
    s,
    spendingCardInput("First stop card")
  );
  recordDelivered(sentBackCard.id, {
    note: "Too vague",
    rules: ["sent back once"],
    verdict: "send_back",
  });
  fake.exit(fake.said.at(-1)?.ref ?? "", false);
  await flush();
  // Not wedged: spendingStopInTurn on a new turn still sees stop of 2.00 (not 4.00).
  const t2 = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'deadline', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  expect(await spendingStopInTurn(agentService, agent, 0.1)).toContain(
    "past its spending stop of 2.00"
  );
  // Calling spendingStopInTurn again in the same already-stopped turn returns null.
  expect(await spendingStopInTurn(agentService, agent, 0.5)).toBeNull();

  // 3. Agent asks a real spending-stop card, owner picks "stop" (decline): must NOT authorize next step!
  const declinedCard = await submitAgentRequest(
    agentService,
    s,
    spendingCardInput("Second stop card")
  );
  recordDelivered(declinedCard.id, { rules: ["test"], verdict: "deliver" });
  await settleAgentTurn(agentService, t2, { ok: false });
  // While open and visible, assignment IS waiting (wakeDue does not start a non-answer wake).
  const saidBeforeWait = fake.said.length;
  await wakeDue(agentService);
  expect(fake.said.length).toBe(saidBeforeWait);
  // paid-tools-at-open-stop-card: a turn woken meanwhile (his answer to another card) gets the waiting line, so its
  // runtime refuses every call but the agent tool server's; its turn binds no card.
  const woken = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'answer', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  expect(await spendingStopInTurn(agentService, agent, 0.1)).toContain(
    "still waiting for"
  );
  expect(turnOf(agentService.db, woken)?.stopped_spending).toBeNull();
  seeding(agentService.db).run("delete from turn where id = ?", [woken]);

  // Owner picks "stop" instead of "keep".
  await answerSubmittedRequest(declinedCard.id, ["stop_here"]);
  const t3 = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'answer', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  expect(await spendingStopInTurn(agentService, agent, 0.1)).toContain(
    "past its spending stop of 2.00"
  );

  // 4. An unrelated card (asked outside a spending-stop turn) approved by owner does NOT authorize spend.
  await settleAgentTurn(agentService, t3, { ok: false });
  const normalTurn = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'event', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  const unrelatedCard = await submitAgentRequest(
    agentService,
    s,
    spendingCardInput("Unrelated question")
  );
  recordDelivered(unrelatedCard.id, { rules: ["test"], verdict: "deliver" });
  await answerSubmittedRequest(unrelatedCard.id, ["keep_going"]);
  expect(await spendingStopInTurn(agentService, agent, 0.1)).toContain(
    "past its spending stop of 2.00"
  );

  // 5. Approving a real spending-stop card's `approve_option` for this assignment DOES raise the stop one step past the
  // 2.50 spent by then: 4.50.
  const approvedCard = await submitAgentRequest(
    agentService,
    s,
    spendingCardInput("Approved stop card")
  );
  recordDelivered(approvedCard.id, { rules: ["test"], verdict: "deliver" });
  await settleAgentTurn(agentService, normalTurn, { ok: false });
  await answerSubmittedRequest(approvedCard.id, ["keep_going"]);
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'answer', ?)",
    [agent, s.id, clock().toISOString()]
  );
  // 2.50 + 1.50 = 4.00 < 4.50 → allowed!
  expect(await spendingStopInTurn(agentService, agent, 1.5)).toBeNull();
  // 2.50 + 2.00 = 4.50 >= 4.50 → stops at 4.50!
  expect(await spendingStopInTurn(agentService, agent, 2)).toContain(
    "past its spending stop of 4.50"
  );
});

test("wedged begun-turn recovery: reconciles watched begun turn whose transport died while leaving healthy quiet background turn running", async () => {
  const { agentService } = setup();
  const exitedA = Promise.withResolvers<void>();
  const endedA = Promise.withResolvers<{ ok: boolean }>();
  const exitedB = Promise.withResolvers<void>();
  const endedB = Promise.withResolvers<{ ok: boolean }>();
  let openCount = 0;

  const rt = sessionRuntime(
    {
      block: () => Promise.resolve(undefined),
      link: (ref) => `test://${ref}`,
      readExchanges: () => Promise.resolve([]),
      readSessionState: () => Promise.resolve("idle"),
    },
    () => {
      openCount += 1;
      const isA = openCount === 1;
      const ref = isA ? "sess_wedged" : "sess_healthy";
      const exited = isA ? exitedA.promise : exitedB.promise;
      const ended = isA ? endedA.promise : endedB.promise;
      const conn: Connection = {
        close: () => Promise.resolve(),
        exited,
        prompt: () => ({
          begun: Promise.resolve(),
          ended,
        }),
        ref,
        steer: () => Promise.resolve(false),
        stop: () => Promise.resolve(),
      };
      return Promise.resolve(conn);
    }
  );
  agentService.runtimes = { fake: rt };

  const agentWedged = register(agentService, {
    brief: "Wedged background agent",
    runtime: "fake",
  });
  const agentHealthy = register(agentService, {
    brief: "Healthy quiet background agent",
    runtime: "fake",
  });

  await wakeDue(agentService);
  await flush();

  const turnWedged = openTurn(agentService.db, agentWedged);
  const turnHealthy = openTurn(agentService.db, agentHealthy);
  expect(turnWedged?.begun_at).not.toBeNull();
  expect(turnHealthy?.begun_at).not.toBeNull();

  // While both transports are alive, endLostTurns leaves BOTH running.
  await endLostTurns(agentService);
  expect(openTurn(agentService.db, agentWedged)?.id).toBe(turnWedged?.id);
  expect(openTurn(agentService.db, agentHealthy)?.id).toBe(turnHealthy?.id);

  // Agent A loses its transport (process exits) while its `ended` promise remains unresolved.
  exitedA.resolve();
  await flush();
  expect(await rt.state("sess_wedged")).toBe("idle");
  expect(await rt.state("sess_healthy")).toBe("running");

  await endLostTurns(agentService);
  // Wedged turn is reconciled and its assignment freed; healthy quiet turn stays running!
  expect(openTurn(agentService.db, agentWedged)).toBeNull();
  expect(turnOf(agentService.db, turnWedged?.id ?? 0)?.outcome).toBe("failed");
  expect(openTurn(agentService.db, agentHealthy)?.id).toBe(turnHealthy?.id);

  // Clean up healthy run.
  endedB.resolve({ ok: true });
  exitedB.resolve();
  await flush();
});

test("stopWithdrawn preserves doneSeen (state === 'seen') delivery after a prior Undo", async () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  const card = await submitAgentRequest(
    agentService,
    s,
    spendingCardInput("Payment check")
  );
  pollAnswers(agentService);

  // Answer v0 then Undo.
  advance(1000);
  await answerSubmittedRequest(card.id, ["keep_going"]);
  advance(1000);
  withdrawAnswer(card.id);
  // Life later sees the step done itself (state === "seen", answer === undefined, voided has undone).
  advance(1000);
  recordDoneSeen(card.id, { state: "seen" });
  advance(1000);
  await stopWithdrawn(agentService);
  pollAnswers(agentService);

  // Subsequent tick's stopWithdrawn must NOT delete the queued #v1 seen event.
  advance(1000);
  await stopWithdrawn(agentService);
  const rows = agentService.db
    .query<{ event_id: string }, [string]>(
      "select event_id from event where assignment_id = ? and name = 'decision.answered' and consumed_at is null and dropped_at is null"
    )
    .all(s.id);
  expect(rows.map((r) => r.event_id)).toEqual([`${card.id}.answered#v1`]);
});
