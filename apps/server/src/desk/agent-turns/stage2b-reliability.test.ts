import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock, HOUR, MIN } from "../../core/clock";
import { DESK_AGENT } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import {
  agentOf,
  currentAssignmentOf,
  eventHeard,
  openTurn,
  SPENDING_STOP,
  selectQueuedEvents,
  turnOf,
} from "../../desk-store/desk-read";
import {
  DECISION_ANSWERED,
  decisionAnswerEventIdOf,
  decisionCursorOf,
  pollDecisions,
} from "../../events/events";
import { ENDS_WORK } from "../../host/http/tools/shared-write";
import { DECISIONS } from "../../memory/decisions/agent-question-lines";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import {
  answerAgentQuestion,
  recordDoneSeen,
} from "../../memory/decisions/answer-agent-question";
import { withdrawAnswer } from "../../memory/decisions/decision-after-answer";
import { recordDelivered } from "../../memory/decisions/decision-delivery";
import { register, setWait } from "../assignments/assignment-writes";
import { pollAnswers } from "../decisions/answer-poll";
import { askDecision } from "../decisions/decision-asks";
import { spendingStopInTurn } from "../decisions/spending-stop";
import { refusalOf } from "../door/turn-refusal";
import { askAssignment, readQuestion } from "../main-session/main-questions";
import { askMainSession } from "../main-session/main-session";
import { tellAgent } from "../main-session/main-session-handed-work";
import { askLifeRefOf } from "../main-session/main-session-turn-state";
import type { Connection } from "../runtimes/session-runtime";
import { sessionRuntime } from "../runtimes/session-runtime";
import { openDesk } from "../store/desk-writes";
import { advance, on, setup } from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { trackActiveTurn } from "./active-turns";
import {
  closeAssignment,
  endLostTurns,
  endTurnsCutByRestart,
  fenceOpenTurn,
  stopAndSettleOpenTurn,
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
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  const worker = register(t.desk, {
    brief: "Test worker for bakery quotes",
    runtime: "pi",
  });
  const ask1 = askMainSession(
    t.desk,
    { key: "ask-durable-1", words: "Ask the worker to check bakery hours" },
    () => undefined
  );
  await Bun.sleep(10);
  const mainId = t.desk.db
    .query<{ id: string }, []>("select id from agent where role = 'main'")
    .get()?.id;
  const turn1 = openTurn(t.desk.db, mainId ?? "")?.id;
  expect(turn1).toBeNumber();

  const refA = askLifeRefOf(t.desk, turn1, "tell_agent", {
    agent: worker,
    words: "check bakery hours",
  });
  expect(refA).toContain("ask:ask-durable-1");
  expect(refA).not.toContain(`:${turn1}:`);

  const told1 = await tellAgent(
    t.desk,
    worker,
    "Ask the worker to check bakery hours",
    turn1
  );
  const told2 = await tellAgent(
    t.desk,
    worker,
    "Ask the worker to check bakery hours",
    turn1
  );
  expect("ask" in told1 && "ask" in told2 && told1.ask === told2.ask).toBe(
    true
  );

  // Even if a second numeric turn ID is linked to the same thread_entry / ask_key, the ref is identical.
  const refAfter = askLifeRefOf(t.desk, (turn1 ?? 0) + 99, "tell_agent", {
    agent: worker,
    words: "check bakery hours",
  });
  expect(refAfter).toContain(`turn:${(turn1 ?? 0) + 99}`);
  t.desk.db.run("update thread_entry set turn_id = ? where ask_key = ?", [
    (turn1 ?? 0) + 99,
    "ask-durable-1",
  ]);
  expect(
    askLifeRefOf(t.desk, (turn1 ?? 0) + 99, "tell_agent", {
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
  const restarted = { ...t.desk, db: openDesk(t.path) };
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
  const { desk, path } = setup();
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const a = agentOf(desk.db, agent);
  const s = currentAssignmentOf(desk.db, agent);
  if (!(a && s)) {
    throw new Error("Test: missing agent or assignment");
  }
  const nowIso = clock().toISOString();
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_handed', 'message.received', '{}', ?)",
    [s.id, nowIso]
  );
  const selected = selectQueuedEvents(desk.db, s.id);
  const turn = claimAgentTurn(desk.db, {
    agent: a,
    assignmentId: s.id,
    cause: "event",
    selectedEvents: selected,
  });
  if (turn === null) {
    throw new Error("Test: claim failed");
  }
  expect(markTurnBegun(desk.db, turn)).toBe(true);
  // Late event arrives after turn began.
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_late', 'message.received', '{}', ?)",
    [s.id, nowIso]
  );
  // Agent sets wait, then helper restarts before watchTurnRun settles.
  await setWait(desk, s, {
    events: [],
    reason: "waiting",
    until: new Date(clock().getTime() + HOUR).toISOString(),
  });
  const restarted = { ...desk, db: openDesk(path) };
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
  const { desk } = setup();
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const start = clock();
  const card = await askDecision(desk, s, spendingCardInput("Pick a bakery"));
  // Prime the decision cursor before the first answer.
  pollAnswers(desk);

  // Answer v0 ("keep"), then pollAnswers queues dec_...answered.
  advance(1000);
  await answerAgentQuestion(card.id, ["keep_going"]);
  advance(1000);
  pollAnswers(desk);
  const v0Row = desk.db
    .query<{ event_id: string; payload: string }, [string]>(
      "select event_id, payload from event where assignment_id = ? and name = 'decision.answered'"
    )
    .all(s.id);
  expect(v0Row.map((r) => r.event_id)).toEqual([`${card.id}.answered`]);

  // Undo AND re-answer with the SAME option ("keep") BEFORE the next tick.
  advance(1000);
  withdrawAnswer(card.id);
  advance(1000);
  await answerAgentQuestion(card.id, ["keep_going"], "updated note");
  advance(1000);
  const d1 = agentQuestionsNow().find((d) => d.id === card.id);
  if (!d1) {
    throw new Error("Test: missing card");
  }
  expect(decisionAnswerEventIdOf(d1)).toBe(`${card.id}.answered#v1`);
  // Public MCP pollDecisions still exposes `${card.id}.answered`.
  const pub = pollDecisions(
    DECISION_ANSWERED,
    decisionCursorOf(start),
    DESK_AGENT
  );
  expect(pub.events.find((e) => e.data.id === card.id)?.eventId).toBe(
    `${card.id}.answered`
  );

  await stopWithdrawn(desk);
  pollAnswers(desk);
  const v1Rows = desk.db
    .query<{ event_id: string; payload: string }, [string]>(
      "select event_id, payload from event where assignment_id = ? and name = 'decision.answered'"
    )
    .all(s.id);
  expect(v1Rows.map((r) => r.event_id)).toEqual([`${card.id}.answered#v1`]);
  expect(JSON.parse(v1Rows[0]?.payload ?? "{}").answer.note).toBe(
    "updated note"
  );
  expect(eventHeard(desk.db, s.id, decisionAnswerEventIdOf(d1)).told).toBe(
    "queued"
  );

  // Undo AND re-answer with a DIFFERENT option ("stop") BEFORE the next tick.
  advance(1000);
  withdrawAnswer(card.id);
  advance(1000);
  await answerAgentQuestion(card.id, ["stop_here"]);
  advance(1000);
  await stopWithdrawn(desk);
  pollAnswers(desk);
  const v2Rows = desk.db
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
  const { desk } = setup();
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const asked = askAssignment(desk, s.id, "Did the bakery confirm?");
  if ("error" in asked) {
    throw new Error(asked.error);
  }
  const at = clock().toISOString();
  // Failed unbegun turn (begun_at = null, outcome = 'failed'): question MUST survive for retry!
  desk.db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values (?, ?, 'main_question', ?, ?, 'failed')",
    [agent, s.id, at, at]
  );
  expect(
    refusalOf(desk, ENDS_WORK, {}, { cause: "main_question" } as never, null, s)
      ?.message
  ).toContain("read it");
  expect(readQuestion(desk, s, asked.id)).toEqual({
    words: "Did the bakery confirm?",
  });

  // A second question whose begun turn failed with retries remaining also survives until its event settles.
  advance(1000);
  const q2 = askAssignment(desk, s.id, "What about delivery?");
  if ("error" in q2) {
    throw new Error(q2.error);
  }
  const at2 = clock().toISOString();
  desk.db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values (?, ?, 'main_question', ?, ?, ?, 'failed')",
    [agent, s.id, at2, at2, at2]
  );
  expect(
    refusalOf(desk, ENDS_WORK, {}, { cause: "main_question" } as never, null, s)
      ?.message
  ).toContain("read it");
  // Once its event is dropped (retries exhausted), dropExpired removes it.
  desk.db.run("update event set dropped_at = ? where event_id = ?", [
    at2,
    q2.id,
  ]);
  expect(
    refusalOf(desk, ENDS_WORK, {}, { cause: "main_question" } as never, null, s)
  ).toBeNull();
  expect(() => readQuestion(desk, s, q2.id)).toThrow("is no question");
});

test("spend-approval wait binding: unpublished, sent-back, declined, or unrelated cards never authorize spend or wedge the assignment", async () => {
  const { desk, fake } = setup();
  setSettings({ budget: { monthlyUsd: 100 } });
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const at = clock().toISOString();

  // 1. Attempted spending-stop turn with NO published card: must NOT wedge the assignment in "waits" or raise the stop.
  desk.db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd, stopped_spending) values (?, ?, ?, ?, ?, ?, 'failed', 2.5, 1)",
    [agent, s.id, SPENDING_STOP, at, at, at]
  );
  advance(10 * MIN);
  await wakeDue(desk);
  // Assignment was NOT wedged: wakeDue launched a new SPENDING_STOP turn.
  const open1 = openTurn(desk.db, agent);
  expect(open1?.cause).toBe(SPENDING_STOP);

  // 2. Agent asks a spending-stop card, then gate sends it back: must NOT wedge or authorize spend.
  const sentBackCard = await askDecision(
    desk,
    s,
    spendingCardInput("First stop card")
  );
  recordDelivered(sentBackCard.id, {
    note: "Too vague",
    rules: ["sent back once"],
    verdict: "send_back",
  });
  fake.exit(fake.said.at(-1)?.ref ?? "", false);
  await Bun.sleep(15);
  // Not wedged: spendingStopInTurn on a new turn still sees stop of 2.00 (not 4.00).
  const t2 = Number(
    desk.db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'deadline', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  expect(await spendingStopInTurn(desk, agent, 0.1)).toContain(
    "past its spending stop of 2.00"
  );
  // Calling spendingStopInTurn again in the same already-stopped turn returns null.
  expect(await spendingStopInTurn(desk, agent, 0.5)).toBeNull();

  // 3. Agent asks a real spending-stop card, owner picks "stop" (decline): must NOT authorize next step!
  const declinedCard = await askDecision(
    desk,
    s,
    spendingCardInput("Second stop card")
  );
  recordDelivered(declinedCard.id, { rules: ["test"], verdict: "deliver" });
  await settleAgentTurn(desk, t2, { ok: false });
  // While open and visible, assignment IS waiting (wakeDue does not start a non-answer wake).
  const saidBeforeWait = fake.said.length;
  await wakeDue(desk);
  expect(fake.said.length).toBe(saidBeforeWait);
  // paid-tools-at-open-stop-card: a turn woken meanwhile (his answer to another card) gets the waiting line, so its
  // runtime refuses every call but the door's; its turn binds no card.
  const woken = Number(
    desk.db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'answer', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  expect(await spendingStopInTurn(desk, agent, 0.1)).toContain(
    "still waiting for"
  );
  expect(turnOf(desk.db, woken)?.stopped_spending).toBeNull();
  desk.db.run("delete from turn where id = ?", [woken]);

  // Owner picks "stop" instead of "keep".
  await answerAgentQuestion(declinedCard.id, ["stop_here"]);
  const t3 = Number(
    desk.db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'answer', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  expect(await spendingStopInTurn(desk, agent, 0.1)).toContain(
    "past its spending stop of 2.00"
  );

  // 4. An unrelated card (asked outside a spending-stop turn) approved by owner does NOT authorize spend.
  await settleAgentTurn(desk, t3, { ok: false });
  const normalTurn = Number(
    desk.db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'event', ?)",
      [agent, s.id, clock().toISOString()]
    ).lastInsertRowid
  );
  const unrelatedCard = await askDecision(
    desk,
    s,
    spendingCardInput("Unrelated question")
  );
  recordDelivered(unrelatedCard.id, { rules: ["test"], verdict: "deliver" });
  await answerAgentQuestion(unrelatedCard.id, ["keep_going"]);
  expect(await spendingStopInTurn(desk, agent, 0.1)).toContain(
    "past its spending stop of 2.00"
  );

  // 5. Approving a real spending-stop card's `approve_option` for this assignment DOES raise the stop one step past the
  // 2.50 spent by then: 4.50.
  const approvedCard = await askDecision(
    desk,
    s,
    spendingCardInput("Approved stop card")
  );
  recordDelivered(approvedCard.id, { rules: ["test"], verdict: "deliver" });
  await settleAgentTurn(desk, normalTurn, { ok: false });
  await answerAgentQuestion(approvedCard.id, ["keep_going"]);
  desk.db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'answer', ?)",
    [agent, s.id, clock().toISOString()]
  );
  // 2.50 + 1.50 = 4.00 < 4.50 → allowed!
  expect(await spendingStopInTurn(desk, agent, 1.5)).toBeNull();
  // 2.50 + 2.00 = 4.50 >= 4.50 → stops at 4.50!
  expect(await spendingStopInTurn(desk, agent, 2)).toContain(
    "past its spending stop of 4.50"
  );
});

test("wedged begun-turn recovery: reconciles watched begun turn whose transport died while leaving healthy quiet background turn running", async () => {
  const { desk } = setup();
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
  desk.runtimes = { fake: rt };

  const agentWedged = register(desk, {
    brief: "Wedged background agent",
    runtime: "fake",
  });
  const agentHealthy = register(desk, {
    brief: "Healthy quiet background agent",
    runtime: "fake",
  });

  await wakeDue(desk);
  await Bun.sleep(15);

  const turnWedged = openTurn(desk.db, agentWedged);
  const turnHealthy = openTurn(desk.db, agentHealthy);
  expect(turnWedged?.begun_at).not.toBeNull();
  expect(turnHealthy?.begun_at).not.toBeNull();

  // While both transports are alive, endLostTurns leaves BOTH running.
  await endLostTurns(desk);
  expect(openTurn(desk.db, agentWedged)?.id).toBe(turnWedged?.id);
  expect(openTurn(desk.db, agentHealthy)?.id).toBe(turnHealthy?.id);

  // Agent A loses its transport (process exits) while its `ended` promise remains unresolved.
  exitedA.resolve();
  await Bun.sleep(10);
  expect(await rt.state("sess_wedged")).toBe("idle");
  expect(await rt.state("sess_healthy")).toBe("running");

  await endLostTurns(desk);
  // Wedged turn is reconciled and its assignment freed; healthy quiet turn stays running!
  expect(openTurn(desk.db, agentWedged)).toBeNull();
  expect(turnOf(desk.db, turnWedged?.id ?? 0)?.outcome).toBe("failed");
  expect(openTurn(desk.db, agentHealthy)?.id).toBe(turnHealthy?.id);

  // Clean up healthy run.
  endedB.resolve({ ok: true });
  exitedB.resolve();
  await Bun.sleep(10);
});

test("stopWithdrawn preserves doneSeen (state === 'seen') delivery after a prior Undo", async () => {
  const { desk } = setup();
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const card = await askDecision(desk, s, spendingCardInput("Payment check"));
  pollAnswers(desk);

  // Answer v0 then Undo.
  advance(1000);
  await answerAgentQuestion(card.id, ["keep_going"]);
  advance(1000);
  withdrawAnswer(card.id);
  // Life later sees the step done itself (state === "seen", answer === undefined, voided has undone).
  advance(1000);
  recordDoneSeen(card.id, { state: "seen" });
  advance(1000);
  await stopWithdrawn(desk);
  pollAnswers(desk);

  // Subsequent tick's stopWithdrawn must NOT delete the queued #v1 seen event.
  advance(1000);
  await stopWithdrawn(desk);
  const rows = desk.db
    .query<{ event_id: string }, [string]>(
      "select event_id from event where assignment_id = ? and name = 'decision.answered' and consumed_at is null and dropped_at is null"
    )
    .all(s.id);
  expect(rows.map((r) => r.event_id)).toEqual([`${card.id}.answered#v1`]);
});

test("a new session whose process is gone before its run ended is listed in his app, and its turn settles with real usage", async () => {
  const { desk } = setup();
  const exited = Promise.withResolvers<void>();
  const done = Promise.withResolvers<{
    ok: boolean;
    usage: {
      contextFirst: number | null;
      contextLast: number | null;
      tokensCached: number;
      tokensIn: number;
      tokensOut: number;
    };
  }>();
  // Mirror codex-app-runtime's 2-hop chain: exited.then -> resolve -> done.then -> tracked.then.
  const ended = done.promise.then((r) => r).then((r) => r);
  exited.promise.then(() => {
    done.resolve({
      ok: true,
      usage: {
        contextFirst: 100,
        contextLast: 100,
        tokensCached: 0,
        tokensIn: 50,
        tokensOut: 25,
      },
    });
  });
  const listGate = Promise.withResolvers<void>();
  let listStarted = false;

  const rt = sessionRuntime(
    {
      block: () => Promise.resolve(undefined),
      link: (ref) => `test://${ref}`,
      listInApp: async () => {
        listStarted = true;
        await listGate.promise;
      },
      readExchanges: () => Promise.resolve([]),
      readSessionState: () => Promise.resolve("idle"),
    },
    () =>
      Promise.resolve({
        close: () => Promise.resolve(),
        exited: exited.promise,
        prompt: () => ({
          begun: Promise.resolve(),
          ended,
        }),
        ref: "sess_list_race",
        steer: () => Promise.resolve(false),
        stop: () => Promise.resolve(),
      } satisfies Connection)
  );
  desk.runtimes = { fake: rt };

  const agent = register(desk, { brief: "Start race agent", runtime: "fake" });
  await wakeDue(desk);
  await Bun.sleep(15);
  const turn = openTurn(desk.db, agent);
  expect(turn?.begun_at).not.toBeNull();

  // Process exit drives the 2-hop run.ended chain.
  exited.resolve();
  await Bun.sleep(10);
  expect(listStarted).toBe(true);
  listGate.resolve();
  await Bun.sleep(15);
  expect(await rt.state("sess_list_race")).toBe("idle");
  expect(turnOf(desk.db, turn?.id ?? 0)?.outcome).toBe("default_wait");
});

test("closeAssignment cancels an opening turn without a session and settles it as finished; stopAndSettleOpenTurn closes a stalled turn as failed", async () => {
  const { desk } = setup();
  const agentA = register(desk, { brief: "Opening agent", runtime: "fake" });
  const aA = agentOf(desk.db, agentA);
  const sA = on(desk, agentA);
  if (!aA) {
    throw new Error("Test: missing agentA");
  }
  const nowIso = clock().toISOString();
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_close', 'message.received', '{}', ?)",
    [sA.id, nowIso]
  );
  const turnA = claimAgentTurn(desk.db, {
    agent: aA,
    assignmentId: sA.id,
    cause: "event",
    selectedEvents: selectQueuedEvents(desk.db, sA.id),
  });
  if (turnA === null) {
    throw new Error("Test: claim failed");
  }
  expect(markTurnBegun(desk.db, turnA)).toBe(true);
  let cancelledA = false;
  trackActiveTurn(desk.db, turnA, {
    cancel: () => {
      cancelledA = true;
    },
  });
  // No session recorded on turnA yet, yet closeAssignment cancels its in-process handle and settles as finished.
  await closeAssignment(desk, sA.id, "done by test");
  expect(cancelledA).toBe(true);
  expect(turnOf(desk.db, turnA)?.outcome).toBe("finished");
  expect(
    desk.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where assignment_id = ? and event_id = 'evt_close'"
      )
      .get(sA.id)?.consumed_at
  ).not.toBeNull();

  // stopAndSettleOpenTurn (used by agent-changes.ts stop) cancels and closes a stalled turn as failed directly.
  const agentB = register(desk, { brief: "Stalled agent", runtime: "fake" });
  const aB = agentOf(desk.db, agentB);
  const sB = on(desk, agentB);
  if (!aB) {
    throw new Error("Test: missing agentB");
  }
  const turnB = claimAgentTurn(desk.db, {
    agent: aB,
    assignmentId: sB.id,
    cause: "deadline",
  });
  if (turnB === null) {
    throw new Error("Test: claimB failed");
  }
  let cancelledB = false;
  trackActiveTurn(desk.db, turnB, {
    cancel: () => {
      cancelledB = true;
    },
  });
  await stopAndSettleOpenTurn(desk, agentB, {
    ok: false,
    why: "he stopped its agent",
  });
  expect(cancelledB).toBe(true);
  expect(turnOf(desk.db, turnB)?.outcome).toBe("failed");

  // Live watchTurnRun with a recorded session: closeAssignment settles as "finished" and consumes handed events
  // before stopOpenRun triggers run.ended({ ok: false }), and fenceOpenTurn preserves its `why`.
  const agentC = register(desk, {
    brief: "Live watched agent",
    runtime: "fake",
  });
  const sC = on(desk, agentC);
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_live_close', 'message.received', '{}', ?)",
    [sC.id, nowIso]
  );
  await wakeDue(desk);
  await Bun.sleep(15);
  const liveTurnC = openTurn(desk.db, agentC);
  expect(liveTurnC?.session).not.toBeNull();
  expect(liveTurnC?.begun_at).not.toBeNull();
  await closeAssignment(desk, sC.id, "done while live");
  await Bun.sleep(10);
  expect(turnOf(desk.db, liveTurnC?.id ?? 0)?.outcome).toBe("finished");
  expect(
    desk.db
      .query<{ consumed_at: string | null }, [string]>(
        "select consumed_at from event where assignment_id = ? and event_id = 'evt_live_close'"
      )
      .get(sC.id)?.consumed_at
  ).not.toBeNull();

  const agentD = register(desk, {
    brief: "Live unbegun agent",
    runtime: "fake",
  });
  const sD = on(desk, agentD);
  const { fake } = setup();
  fake.holdBegun();
  desk.runtimes = { fake: fake.runtime };
  await wakeDue(desk);
  await Bun.sleep(15);
  const liveTurnD = openTurn(desk.db, agentD);
  expect(liveTurnD?.session).not.toBeNull();
  expect(liveTurnD?.begun_at).toBeNull();
  await fenceOpenTurn(desk, agentD, (id) => id === sD.id, "moved to codex");
  await Bun.sleep(10);
  expect(turnOf(desk.db, liveTurnD?.id ?? 0)?.outcome).toBe("failed");
  expect(
    desk.db
      .query<{ why_not_started: string | null }, [string]>(
        "select why_not_started from assignment where id = ?"
      )
      .get(sD.id)?.why_not_started
  ).toBe("moved to codex");
});

test("a plan runtime's turns count toward the spending stop at their model's list price (R2)", async () => {
  const { desk } = setup();
  setSettings({ budget: { monthlyUsd: 100 } });
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const at = clock().toISOString();
  // A Claude turn on his plan: no bill (`cost_usd` null), a million output tokens of Opus.
  desk.db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, model, tokens_in, tokens_cached, tokens_out) values (?, ?, 'deadline', ?, ?, ?, 'finished', 'claude:opus', 0, 0, 1000000)",
    [agent, s.id, at, at, at]
  );
  desk.db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'deadline', ?)",
    [agent, s.id, clock().toISOString()]
  );
  expect(await spendingStopInTurn(desk, agent, 0)).toContain(
    "past its spending stop"
  );
});
