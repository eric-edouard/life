import {
  afterEach,
  describe,
  expect,
  test as it,
  setSystemTime,
} from "bun:test";
import { isEventHandedToTurn } from "../../agent-service-reads/agent-reads";
import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  lastTurns,
  openTurn,
  queuedEvents,
  selectQueuedEvents,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { setSettings } from "../../core/settings";
import { MAIN_QUESTION } from "../../events/events";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { withdrawAnswer } from "../../memory/owner-requests/owner-request-after-answer";
import { requestDecision } from "../../memory/owner-requests/submit-owner-request";
import {
  openAssignment,
  register,
  setWait,
} from "../assignments/assignment-writes";
import { sessionAgentFor, sessionSpeedOf } from "../assignments/session-agent";
import { spendingGateOf } from "../owner-requests/spending-stop";
import type { Runtime } from "../runtimes/contract";
import {
  openAgentServiceStore,
  recordHandedWork,
} from "../store/agent-service-writes";
import {
  advance,
  ahead,
  asgOf,
  flush,
  markHanded,
  on,
  seeding,
  setup,
} from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { BEGIN_WITHIN_MS, MAX_HANDED, nextWakeOf } from "../wakes/wake-rule";
import {
  endLostTurns,
  endTurnsCutByRestart,
  endUnbegunTurns,
  fenceOpenTurn,
  stopAndSettleOpenTurn,
  stopWithdrawn,
} from "./recover-agent-turns";
import { claimAgentTurn, revalidateSelectedEvents } from "./run-agent-turn";
import {
  markTurnBegun,
  settleAgentTurn,
  watchTurnRun,
} from "./settle-agent-turn";

// Unified agent-turn lifecycle, atomic claim+link, exact event selection/settlement, keyed Stop, move fencing,
// recovery, and usage accounting (Stage 2A, #1975). Made-up fixtures.

afterEach(() => {
  setSystemTime();
  setSettings({ desk: null });
});

/** An agent of the made-up desk with one open turn on its own assignment: its id, its assignment's, the turn's. */
function withTurn(desk: ReturnType<typeof setup>["desk"]) {
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = currentAssignmentOf(desk.db, agent)?.id ?? "";
  const open = () =>
    Number(
      seeding(desk.db).run(
        "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'deadline', ?)",
        [agent, s, clock().toISOString()]
      ).lastInsertRowid
    );
  return { agent, open, s };
}

const usageOf = (tokensOut: number) => ({
  contextFirst: null,
  contextLast: null,
  tokensCached: 0,
  tokensIn: 1,
  tokensOut,
});

/** An agent whose first turn's run ends with neither a wait nor `finish_assignment` while his app holds its session (#912). */
async function heldAtTheEnd() {
  const made = setup();
  const { desk, fake, queue } = made;
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  await wakeDue(desk);
  const turn = openTurn(desk.db, agent)?.id ?? 0;
  queue(agent, "evt_test");
  // Handed to its last try: a turn closed now would drop it.
  markHanded(desk, asgOf(desk, agent), "evt_test", MAX_HANDED);
  // The run ends; his app holds the session (it reads as running).
  await settleAgentTurn(desk, turn, { ok: true, usage: usageOf(5) });
  const session = fake.sessions.get(agentOf(desk.db, agent)?.session ?? "");
  const reminders = () =>
    fake.said.filter((m) => m.message.startsWith("Before you stop")).length;
  const release = () => {
    if (session) {
      session.running = false;
    }
  };
  return { ...made, agent, release, reminders, turn };
}

it("a run that ends late never closes the turn after its own", async () => {
  const { desk } = setup();
  const { open } = withTurn(desk);
  const first = open();
  seeding(desk.db).run(
    "update turn set ended_at = ?, outcome = 'waited' where id = ?",
    [clock().toISOString(), first]
  );
  const next = open();
  await settleAgentTurn(desk, first, { ok: false, why: "Test: late end" });
  expect(turnOf(desk.db, next)?.ended_at).toBeNull();
});

it("desk-turn-end-log-after-commit: a settle that throws and rolls back leaves its turn open and no ended line", async () => {
  const { desk } = setup();
  const { open } = withTurn(desk);
  const turn = open();
  const endedLines = () =>
    logEvents<{ phase?: string; turn?: number }>(
      logFileOf(clock().toISOString()),
      "desk.turn"
    ).filter((l) => l.turn === turn && l.phase === "ended");
  await expect(
    settleAgentTurn(
      desk,
      turn,
      { ok: false, why: "Test: a failed run" },
      {
        settleInTx: () => {
          throw new Error("Test: the entry write failed");
        },
      }
    )
  ).rejects.toThrow("the entry write failed");
  expect(turnOf(desk.db, turn)?.ended_at).toBeNull();
  expect(endedLines()).toStrictEqual([]);
  await settleAgentTurn(desk, turn, { ok: false, why: "Test: a failed run" });
  expect(endedLines()).toHaveLength(1);
});

it("a run that begins after its turn was closed counts no event as handed", async () => {
  const { desk, seed } = setup();
  const { open, s } = withTurn(desk);
  seed.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_test', 'message.received', '{}', ?)",
    [s, clock().toISOString()]
  );
  const turn = open();
  seed.run("update turn set ended_at = ?, outcome = 'failed' where id = ?", [
    clock().toISOString(),
    turn,
  ]);
  const { promise: begun, resolve: begin } = Promise.withResolvers<void>();
  watchTurnRun(desk, turn, { begun, ended: new Promise(() => undefined) });
  begin();
  await begun; // the watcher's then, registered first, has run
  expect(
    desk.db
      .query<{ n: number }, []>("select count(*) as n from turn_input")
      .get()?.n
  ).toBe(0);
});

it("a turn ending with neither while his app holds the session is reminded once, when the session is idle", async () => {
  const { agent, desk, eventRow, release, reminders, turn } =
    await heldAtTheEnd();
  expect(turnOf(desk.db, turn)?.ended_at).toBeNull();
  await endLostTurns(desk);
  expect(reminders()).toBe(0);
  release();
  await endLostTurns(desk);
  await endLostTurns(desk);
  expect(reminders()).toBe(1);
  expect(openTurn(desk.db, agent)?.id).toBe(turn);
  expect(eventRow(agent, "evt_test")?.dropped_at).toBeNull();
});

it("a reminder held by his app survives a restart of the desk", async () => {
  const { agent, desk, eventRow, path, release, reminders } =
    await heldAtTheEnd();
  const restarted = { ...desk, db: openAgentServiceStore(path) };
  release();
  await endLostTurns(restarted);
  expect(reminders()).toBe(1);
  expect(eventRow(agent, "evt_test")?.dropped_at).toBeNull();
});

it("a reminder held by his app is dropped when he stops the agent: its turn ends with the default wait", async () => {
  const { agent, desk, reminders, seed, turn } = await heldAtTheEnd();
  seed.run("update agent set status = 'stopped' where id = ?", [agent]);
  await endLostTurns(desk);
  expect(reminders()).toBe(0);
  expect(turnOf(desk.db, turn)?.outcome).toBe("default_wait");
  expect(turnOf(desk.db, turn)?.ended_at).not.toBeNull();
});

it("a reminder held by his app ends with the agent when its session finishes it", async () => {
  const { agent, desk, reminders, seed, turn } = await heldAtTheEnd();
  seed.run("update turn set outcome = 'finished' where id = ?", [turn]);
  seed.run("update agent set status = 'ended' where id = ?", [agent]);
  await endLostTurns(desk);
  expect(reminders()).toBe(0);
  expect(turnOf(desk.db, turn)?.outcome).toBe("finished");
  expect(turnOf(desk.db, turn)?.ended_at).not.toBeNull();
});

it("a reminded turn records each run's usage exactly once, even with racing duplicate finalizers or reminder send failure", async () => {
  const { agent, desk, fake, release, turn } = await heldAtTheEnd();
  release();
  await endLostTurns(desk);
  const ref = agentOf(desk.db, agent)?.session ?? "";
  // Race duplicate finalizers on run 2.
  await Promise.all([
    settleAgentTurn(desk, turn, { ok: true, usage: usageOf(7) }),
    settleAgentTurn(desk, turn, { ok: true, usage: usageOf(7) }),
  ]);
  fake.exit(ref, true, { usage: usageOf(7) });
  await flush();
  expect(
    desk.db
      .query<{ tokens_out: number }, [number]>(
        "select tokens_out from turn where id = ?"
      )
      .get(turn)?.tokens_out
  ).toBe(12);

  // Non-SessionLive reminder send failure falls back to default_wait without doubling run 1's usage.
  const second = setup();
  const ag2 = register(second.desk, { brief: "Test 2", runtime: "fake" });
  await wakeDue(second.desk);
  const t2 = openTurn(second.desk.db, ag2)?.id ?? 0;
  const s2 = second.fake.sessions.get(
    agentOf(second.desk.db, ag2)?.session ?? ""
  );
  if (s2) {
    s2.running = false;
  }
  second.fake.isFailing = true;
  await settleAgentTurn(second.desk, t2, { ok: true, usage: usageOf(9) });
  expect(turnOf(second.desk.db, t2)?.outcome).toBe("default_wait");
  expect(
    second.desk.db
      .query<{ tokens_out: number }, [number]>(
        "select tokens_out from turn where id = ?"
      )
      .get(t2)?.tokens_out
  ).toBe(9);
});

it("stopWithdrawn: his Undo removes the answer's queued event, so the agent never hears it and his next answer queues anew", async () => {
  const { desk } = setup();
  const { id } = await requestDecision("desk", {
    agent: "agt_0123456789ab",
    context: "A made-up reason.",
    deadline: new Date(clock().getTime() + DAY).toISOString(),
    onSilence: null,
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Book it?",
    title: "Book the table",
  });
  await answerSubmittedRequest(id, ["yes"]);
  seeding(desk.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_test', ?, 'decision.answered', '{}', ?)",
    [`${id}.answered`, new Date().toISOString()]
  );
  expect(await stopWithdrawn(desk)).toStrictEqual([]);
  withdrawAnswer(id);
  expect(await stopWithdrawn(desk)).toStrictEqual([id]);
  expect(desk.db.query("select count(*) as n from event").get()).toStrictEqual({
    n: 0,
  });
});

it("at the helper's start, the turns a restart cut are closed and their wake is due again", () => {
  const { desk, path, seed } = setup();
  const begun = withTurn(desk);
  const unbegun = withTurn(desk);
  const waited = withTurn(desk);
  seed.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_test', 'decision.answered', '{}', ?)",
    [begun.s, clock().toISOString()]
  );
  markHanded(desk, begun.s, "evt_test");
  const cut = begun.open();
  seed.run("update turn set begun_at = started_at where id = ?", [cut]);
  seed.run("update agent set status = 'stopped' where id = ?", [begun.agent]);
  const notBegun = unbegun.open();
  const set = waited.open();
  seed.run("update turn set outcome = 'waited' where id = ?", [set]);
  const restarted = { ...desk, db: openAgentServiceStore(path) };
  endTurnsCutByRestart(restarted);
  for (const id of [cut, notBegun]) {
    expect(turnOf(restarted.db, id)?.outcome).toBe("cut");
    expect(turnOf(restarted.db, id)?.ended_at).not.toBeNull();
  }
  expect(assignmentOf(restarted.db, unbegun.s)?.closed_at).toBeNull();
  expect(queuedEvents(restarted.db, begun.s)).toMatchObject([
    { event_id: "evt_test" },
  ]);
  const s = assignmentOf(restarted.db, begun.s);
  if (!s) {
    throw new Error("Test: no assignment");
  }
  expect(
    nextWakeOf(
      s,
      lastTurns(restarted.db, begun.s),
      queuedEvents(restarted.db, begun.s)
    )
  ).toMatchObject({ at: clock().getTime(), cause: "answer" });
  expect(turnOf(restarted.db, set)?.ended_at).toBeNull();
});

/** The desk as the helper's next start opens it, its fake runtime reading a session's spend with `readSpentSince`. */
const restartedWith = (
  {
    desk,
    fake,
    path,
  }: Pick<ReturnType<typeof setup>, "desk" | "fake" | "path">,
  readSpentSince: Required<Runtime>["readSpentSince"]
) => ({
  ...desk,
  db: openAgentServiceStore(path),
  runtimes: { fake: { ...fake.runtime, readSpentSince } },
});

it("cut-turn-spend-lost: a turn a restart cut keeps what its session's file says it spent since it started, read once", () => {
  const { desk, fake, path, seed } = setup();
  const { agent, open } = withTurn(desk);
  seed.run("update agent set session = 'ses_test' where id = ?", [agent]);
  const cut = open();
  seed.run("update turn set session = 'ses_test' where id = ?", [cut]);
  const asked: string[] = [];
  const restarted = restartedWith({ desk, fake, path }, (ref, since) => {
    asked.push(`${ref} ${since}`);
    return { ...usageOf(200), billedUsd: 0.4 };
  });
  endTurnsCutByRestart(restarted);
  expect(asked).toStrictEqual([`ses_test ${turnOf(desk.db, cut)?.started_at}`]);
  expect(
    restarted.db
      .query<
        { cost_usd: number; outcome: string; tokens_out: number },
        [number]
      >("select cost_usd, outcome, tokens_out from turn where id = ?")
      .get(cut)
  ).toStrictEqual({ cost_usd: 0.4, outcome: "cut", tokens_out: 200 });
  // Already ended: a second start reads nothing again.
  endTurnsCutByRestart(restarted);
  expect(asked).toHaveLength(1);
});

it("a reminded turn a restart cut counts each run once: its first run was counted at the reminder", () => {
  const { desk, fake, path, seed } = setup();
  const { agent, open } = withTurn(desk);
  seed.run("update agent set session = 'ses_test' where id = ?", [agent]);
  const cut = open();
  const remindedAt = new Date(clock().getTime() + 60_000).toISOString();
  seed.run(
    "update turn set session = 'ses_test', reminded_at = ?, tokens_in = 0, tokens_cached = 0, tokens_out = 100 where id = ?",
    [remindedAt, cut]
  );
  const startedAt = turnOf(desk.db, cut)?.started_at;
  // The session's file holds both runs: 100 before the reminder, 50 after.
  const restarted = restartedWith({ desk, fake, path }, (_ref, since) =>
    usageOf(since === startedAt ? 150 : 50)
  );
  endTurnsCutByRestart(restarted);
  expect(
    restarted.db
      .query<{ tokens_out: number }, [number]>(
        "select tokens_out from turn where id = ?"
      )
      .get(cut)
  ).toStrictEqual({ tokens_out: 150 });
});

it("exact event selection & settlement: late same-instant events and replacement rows stay untouched, withdrawn rows stay out of dispatch", async () => {
  const { desk, end, eventRow, fake, queue, seed, waiting } = setup();
  const id = await waiting(DAY);
  const asg = on(desk, id);
  // Queue evt_1 at T0, then wake.
  queue(id, "evt_1");
  // Pause during send to insert a same-timestamp late event AND withdraw/replace an event.
  queue(id, "evt_withdrawn");
  const selectedBefore = selectQueuedEvents(desk.db, asg.id);
  expect(selectedBefore.map((e) => e.eventId)).toStrictEqual([
    "evt_1",
    "evt_withdrawn",
  ]);
  // Withdraw evt_withdrawn before revalidation.
  seed.run(
    "delete from event where assignment_id = ? and event_id = 'evt_withdrawn'",
    [asg.id]
  );
  const revalidated = revalidateSelectedEvents(desk.db, selectedBefore);
  expect(revalidated.map((e) => e.eventId)).toStrictEqual(["evt_1"]);

  // Advance so evt_1 wakes, and inject a late event with the EXACT same timestamp (`received_at <= started_at`) during send.
  advance(10 * MIN);
  fake.duringSend = () => {
    // Late event arriving at the exact same instant as started_at: must NOT be handed or consumed by this turn!
    queue(id, "evt_late_same_instant");
    return Promise.resolve();
  };
  await wakeDue(desk);
  fake.duringSend = undefined;
  await flush();
  // Only evt_1 was selected and handed; evt_late_same_instant has handed === 0.
  expect(eventRow(id, "evt_1")?.handed).toBe(1);
  expect(eventRow(id, "evt_late_same_instant")?.handed).toBe(0);

  // Set wait and end the turn: only evt_1 is consumed; evt_late_same_instant remains unconsumed for its own turn.
  await setWait(desk, on(desk, id), {
    events: [],
    reason: "next",
    until: ahead(HOUR),
  });
  await end(id);
  expect(eventRow(id, "evt_1")?.consumed_at).not.toBeNull();
  expect(eventRow(id, "evt_late_same_instant")?.consumed_at).toBeNull();
  expect(eventRow(id, "evt_late_same_instant")?.handed).toBe(0);

  // Replacement row test: a withdrawn event re-inserted with the same event_id after selection is untouched.
  const turn = claimAgentTurn(desk.db, {
    agent: agentOf(desk.db, id) as NonNullable<ReturnType<typeof agentOf>>,
    assignmentId: asg.id,
    cause: "event",
    selectedEvents: selectQueuedEvents(desk.db, asg.id),
  });
  expect(turn).not.toBeNull();
  // Delete and re-insert evt_late_same_instant at a new instant (replacement row).
  seed.run(
    "delete from event where assignment_id = ? and event_id = 'evt_late_same_instant'",
    [asg.id]
  );
  advance(1000);
  queue(id, "evt_late_same_instant");
  markTurnBegun(desk.db, turn ?? 0);
  expect(eventRow(id, "evt_late_same_instant")?.handed).toBe(0);
  await settleAgentTurn(desk, turn ?? 0, { ok: true });
  expect(eventRow(id, "evt_late_same_instant")?.consumed_at).toBeNull();
});

it("a settled event keeps its state on its own row: the turn-input ledger forgets it, and it still reads as handed", async () => {
  const { desk, end, eventRow, queue, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "evt_settled");
  advance(10 * MIN);
  await wakeDue(desk);
  await flush();
  expect(eventRow(id, "evt_settled")?.handed).toBe(1);
  await setWait(desk, on(desk, id), {
    events: [],
    reason: "next",
    until: ahead(HOUR),
  });
  await end(id);
  expect(eventRow(id, "evt_settled")?.consumed_at).not.toBeNull();
  expect(
    desk.db
      .query("select count(*) as n from turn_input where source = 'event'")
      .get()
  ).toStrictEqual({ n: 0 });
  expect(isEventHandedToTurn(desk.db, "evt_settled")).toBe(true);
});

it("move fencing stops and settles an open turn and unbegun timeout settles once; quiet background turn stays running", async () => {
  const { desk, fake } = setup();
  const id = register(desk, { brief: "Test", runtime: "fake" });
  fake.holdBegun();
  await wakeDue(desk);
  const t1 = openTurn(desk.db, id);
  expect(t1?.begun_at).toBeNull();

  // Move fence stops and settles open turn before transfer.
  await fenceOpenTurn(desk, id, () => true, "fenced for move");
  expect(turnOf(desk.db, t1?.id ?? 0)?.outcome).toBe("failed");
  expect(openTurn(desk.db, id)).toBeNull();

  // Quiet background turn that HAS begun stays running across endUnbegunTurns and endLostTurns.
  const id2 = register(desk, { brief: "Quiet bg", runtime: "fake" });
  await wakeDue(desk);
  const t2 = openTurn(desk.db, id2);
  fake.begin(agentOf(desk.db, id2)?.session ?? "");
  await flush();
  advance(BEGIN_WITHIN_MS + MIN);
  await endUnbegunTurns(desk);
  await endLostTurns(desk);
  expect(openTurn(desk.db, id2)?.id).toBe(t2?.id);

  // Unbegun turn past BEGIN_WITHIN_MS is settled failed and stopped.
  const id3 = register(desk, { brief: "Hung", runtime: "fake" });
  await wakeDue(desk);
  const t3 = openTurn(desk.db, id3);
  advance(BEGIN_WITHIN_MS + MIN);
  await endUnbegunTurns(desk);
  expect(turnOf(desk.db, t3?.id ?? 0)?.outcome).toBe("failed");
});

it("sessionSpeedOf picks fast for interactive starts, cheap for background starts, and stays sticky across a session's lifetime", () => {
  const { desk, seed } = setup();
  const main = register(desk, { brief: "Main", role: "main", runtime: "fake" });
  const mainRow = agentOf(desk.db, main);
  if (!mainRow) {
    throw new Error("Test: no main agent");
  }
  expect(sessionAgentFor(desk.db, mainRow).routeSpeed).toBe("fast");
  expect(sessionSpeedOf(desk.db, mainRow, { session: null })).toBe("fast");

  const ownerAgent = register(desk, { brief: "User task", runtime: "fake" });
  const ownerRow = agentOf(desk.db, ownerAgent);
  const ownerAsg = currentAssignmentOf(desk.db, ownerAgent)?.id ?? "";
  if (!ownerRow) {
    throw new Error("Test: no owner agent");
  }
  expect(
    sessionSpeedOf(desk.db, ownerRow, {
      assignmentId: ownerAsg,
      cause: "deadline",
      session: null,
    })
  ).toBe("fast");
  seed.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at) values (?, ?, 'ses_fast', 'deadline', '2026-12-01T10:00:00Z')",
    [ownerAgent, ownerAsg]
  );
  const deskAsg = openAssignment(desk, ownerAgent, {
    matter: "obs_bg",
    openedBy: "desk",
  });
  expect(
    sessionSpeedOf(desk.db, ownerRow, {
      assignmentId: deskAsg,
      cause: "event",
      session: "ses_fast",
    })
  ).toBe("fast");

  const worker = register(desk, { brief: "Worker", runtime: "fake" });
  const workerRow = agentOf(desk.db, worker);
  const workerAsg = openAssignment(desk, worker, {
    matter: "obs_bg_worker",
    openedBy: "desk",
  });
  if (!workerRow) {
    throw new Error("Test: no worker");
  }
  expect(
    sessionSpeedOf(desk.db, workerRow, {
      assignmentId: workerAsg,
      at: "2026-12-01T10:00:00Z",
      cause: "event",
      session: null,
    })
  ).toBe("cheap");
  seed.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at) values (?, ?, 'ses_bg', 'event', '2026-12-01T10:00:00Z')",
    [worker, workerAsg]
  );
  recordHandedWork(desk.db, 1, workerAsg, "other", "2026-12-01T10:05:00Z");
  expect(
    sessionSpeedOf(desk.db, workerRow, {
      assignmentId: workerAsg,
      at: "2026-12-01T10:06:00Z",
      cause: "answer",
      session: "ses_bg",
    })
  ).toBe("cheap");
  expect(
    sessionSpeedOf(desk.db, workerRow, {
      assignmentId: workerAsg,
      at: "2026-12-01T10:06:00Z",
      cause: "deadline",
      session: null,
    })
  ).toBe("fast");
  expect(
    sessionSpeedOf(desk.db, workerRow, {
      assignmentId: deskAsg,
      cause: MAIN_QUESTION,
      session: null,
    })
  ).toBe("fast");
});

it("concurrent Run-1 settleAgentTurn during async reminder send never falls through to default_wait or doubles usage", async () => {
  const { desk, eventRow, fake, queue, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "evt_reminded");
  advance(10 * MIN);
  await wakeDue(desk);
  const turn = openTurn(desk.db, id)?.id ?? 0;
  await flush();
  expect(eventRow(id, "evt_reminded")?.handed).toBe(1);

  const ref = agentOf(desk.db, id)?.session ?? "";
  const sess = fake.sessions.get(ref);
  if (sess) {
    sess.running = false;
  }
  const sendGate = Promise.withResolvers<void>();
  fake.duringSend = async () => {
    await sendGate.promise;
  };
  const first = settleAgentTurn(desk, turn, { ok: true, usage: usageOf(5) });
  await flush();
  const second = await settleAgentTurn(desk, turn, {
    ok: true,
    usage: usageOf(5),
  });
  expect(second).toBe(false);
  expect(turnOf(desk.db, turn)?.ended_at).toBeNull();
  sendGate.resolve();
  await first;
  fake.duringSend = undefined;
  expect(
    desk.db
      .query<{ tokens_out: number }, [number]>(
        "select tokens_out from turn where id = ?"
      )
      .get(turn)?.tokens_out
  ).toBe(5);
  await setWait(desk, on(desk, id), {
    events: [],
    reason: "done",
    until: ahead(HOUR),
  });
  fake.exit(ref, true, { usage: usageOf(4) });
  await flush();
  expect(turnOf(desk.db, turn)?.outcome).toBe("waited");
  expect(eventRow(id, "evt_reminded")?.consumed_at).not.toBeNull();
  expect(
    desk.db
      .query<{ tokens_out: number }, [number]>(
        "select tokens_out from turn where id = ?"
      )
      .get(turn)?.tokens_out
  ).toBe(9);
});

it("SessionLive reminder park preserves handedEvents in-process so Run 2 still consumes the handed event", async () => {
  const { desk, eventRow, fake, queue, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "evt_parked");
  advance(10 * MIN);
  await wakeDue(desk);
  const turn = openTurn(desk.db, id)?.id ?? 0;
  await flush();
  expect(eventRow(id, "evt_parked")?.handed).toBe(1);

  // Keep session running so reminder send throws SessionLive and parks the turn.
  const ref = agentOf(desk.db, id)?.session ?? "";
  await settleAgentTurn(desk, turn, { ok: true, usage: usageOf(5) });
  expect(turnOf(desk.db, turn)?.reminded_at).toBeNull();
  expect(turnOf(desk.db, turn)?.outcome).toBe("default_wait");
  expect(turnOf(desk.db, turn)?.ended_at).toBeNull();
  // While running, endLostTurns leaves it parked.
  await endLostTurns(desk);
  expect(turnOf(desk.db, turn)?.reminded_at).toBeNull();

  // Release session: endLostTurns resumes Run 2, and set_assignment_wake_conditions + exit consumes evt_parked!
  const sess = fake.sessions.get(ref);
  if (sess) {
    sess.running = false;
  }
  await endLostTurns(desk);
  await setWait(desk, on(desk, id), {
    events: [],
    reason: "done after park",
    until: ahead(HOUR),
  });
  fake.exit(ref, true, { usage: usageOf(3) });
  await flush();
  expect(turnOf(desk.db, turn)?.outcome).toBe("waited");
  expect(eventRow(id, "evt_parked")?.consumed_at).not.toBeNull();
  expect(
    desk.db
      .query<{ tokens_out: number }, [number]>(
        "select tokens_out from turn where id = ?"
      )
      .get(turn)?.tokens_out
  ).toBe(8);
});

const usage = {
  monthlyUsd: 100,
  beforeUsd: 1,
  recoveredUsd: 10,
  totalUsd: 11,
  tokens: 50,
};
const recoveredCost = (
  db: ReturnType<typeof setup>["desk"]["db"],
  id: number
): number | undefined =>
  db
    .query<{ cost: number }, [number]>(
      "select cost_usd as cost from turn where id = ?"
    )
    .get(id)?.cost;
const recovering = () => {
  const made = setup();
  const { desk, seed } = made;
  const row = withTurn(desk);
  const id = row.open();
  const reminded = clock().toISOString();
  const reads: string[] = [];
  setSettings({ budget: { monthlyUsd: usage.monthlyUsd } });
  seed.run(
    "update turn set session = 'ses_test', begun_at = started_at, reminded_at = ?, tokens_in = 0, cost_usd = ? where id = ?",
    [reminded, usage.beforeUsd, id]
  );
  return {
    desk: {
      ...desk,
      runtimes: {
        fake: {
          ...made.fake.runtime,
          state: (): Promise<"gone"> => Promise.resolve("gone"),
          readSpentSince: (_session: string, since: string) => {
            reads.push(since);
            return {
              ...usageOf(usage.tokens),
              billedUsd: usage.recoveredUsd,
            };
          },
        },
      },
    },
    row,
    id,
    reminded,
    reads,
  };
};
describe("recovered spending", () => {
  it.each(["fenced", "lost"])(
    "recover-agent-turns-counts-spend: %s counts once and stops the next wake",
    async (path) => {
      const { desk, row, id, reminded, reads } = recovering();
      if (path === "fenced") {
        await stopAndSettleOpenTurn(desk, row.agent, { ok: false });
      } else {
        await endLostTurns(desk);
      }
      const assignment = assignmentOf(desk.db, row.s);
      if (!assignment) {
        throw new Error("Test: missing assignment");
      }
      expect({
        cost: recoveredCost(desk.db, id),
        gate: spendingGateOf(desk.db, assignment, {
          cause: "deadline",
          isHisAnswer: false,
        }),
      }).toMatchObject({
        cost: usage.totalUsd,
        gate: { line: expect.stringContaining("past its spending stop") },
      });
      await stopAndSettleOpenTurn(
        desk,
        row.agent,
        { ok: false },
        turnOf(desk.db, id)
      );
      expect({ reads, cost: recoveredCost(desk.db, id) }).toStrictEqual({
        reads: [reminded],
        cost: usage.totalUsd,
      });
    }
  );
});
