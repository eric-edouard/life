import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import { setSettings } from "../../core/settings";
import { isEventHandedToTurn } from "../../desk-store/agent-reads";
import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  lastTurns,
  openTurn,
  queuedEvents,
  selectQueuedEvents,
  turnOf,
} from "../../desk-store/desk-read";
import { MAIN_QUESTION } from "../../events/events";
import { answerAgentQuestion } from "../../memory/decisions/answer-agent-question";
import { withdrawAnswer } from "../../memory/decisions/decision-after-answer";
import { requestDecision } from "../../memory/decisions/decision-ask";
import {
  openAssignment,
  register,
  setWait,
} from "../assignments/assignment-writes";
import { sessionAgentFor, sessionSpeedOf } from "../assignments/session-agent";
import type { Runtime } from "../runtimes/contract";
import { SessionLive } from "../runtimes/contract";
import { openDesk, recordHandedWork } from "../store/desk-writes";
import {
  advance,
  ahead,
  asgOf,
  markHanded,
  on,
  setup,
} from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { BEGIN_WITHIN_MS, MAX_HANDED, nextWakeOf } from "../wakes/wake-rule";
import {
  endLostTurns,
  endTurnsCutByRestart,
  endUnbegunTurns,
  fenceOpenTurn,
  stopWithdrawn,
} from "./recover-agent-turns";
import {
  claimAgentTurn,
  revalidateSelectedEvents,
  runAgentTurn,
} from "./run-agent-turn";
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
      desk.db.run(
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

/** An agent whose first turn's run ends with neither a wait nor `finish` while his app holds its session (#912). */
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

test("a run that ends late never closes the turn after its own", async () => {
  const { desk } = setup();
  const { open } = withTurn(desk);
  const first = open();
  desk.db.run("update turn set ended_at = ?, outcome = 'waited' where id = ?", [
    clock().toISOString(),
    first,
  ]);
  const next = open();
  await settleAgentTurn(desk, first, { ok: false, why: "Test: late end" });
  expect(turnOf(desk.db, next)?.ended_at).toBeNull();
});

test("desk-turn-end-log-after-commit: a settle that throws and rolls back leaves its turn open and no ended line", async () => {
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
  expect(endedLines()).toEqual([]);
  await settleAgentTurn(desk, turn, { ok: false, why: "Test: a failed run" });
  expect(endedLines()).toHaveLength(1);
});

test("a run that begins after its turn was closed counts no event as handed", async () => {
  const { desk } = setup();
  const { open, s } = withTurn(desk);
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_test', 'message.received', '{}', ?)",
    [s, clock().toISOString()]
  );
  const turn = open();
  desk.db.run("update turn set ended_at = ?, outcome = 'failed' where id = ?", [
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

test("a turn ending with neither while his app holds the session is reminded once, when the session is idle", async () => {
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

test("a reminder held by his app survives a restart of the desk", async () => {
  const { agent, desk, eventRow, path, release, reminders } =
    await heldAtTheEnd();
  const restarted = { ...desk, db: openDesk(path) };
  release();
  await endLostTurns(restarted);
  expect(reminders()).toBe(1);
  expect(eventRow(agent, "evt_test")?.dropped_at).toBeNull();
});

test("a reminder held by his app is dropped when he stops the agent: its turn ends with the default wait", async () => {
  const { agent, desk, reminders, turn } = await heldAtTheEnd();
  desk.db.run("update agent set status = 'stopped' where id = ?", [agent]);
  await endLostTurns(desk);
  expect(reminders()).toBe(0);
  expect(turnOf(desk.db, turn)?.outcome).toBe("default_wait");
  expect(turnOf(desk.db, turn)?.ended_at).not.toBeNull();
});

test("a reminder held by his app ends with the agent when its session finishes it", async () => {
  const { agent, desk, reminders, turn } = await heldAtTheEnd();
  desk.db.run("update turn set outcome = 'finished' where id = ?", [turn]);
  desk.db.run("update agent set status = 'ended' where id = ?", [agent]);
  await endLostTurns(desk);
  expect(reminders()).toBe(0);
  expect(turnOf(desk.db, turn)?.outcome).toBe("finished");
  expect(turnOf(desk.db, turn)?.ended_at).not.toBeNull();
});

test("a reminded turn records each run's usage exactly once, even with racing duplicate finalizers or reminder send failure", async () => {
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
  await Bun.sleep(0);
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

test("stopWithdrawn: his Undo removes the answer's queued event, so the agent never hears it and his next answer queues anew", async () => {
  const { desk } = setup();
  const { id } = await requestDecision("desk", {
    agent: "agt_0123456789ab",
    context: "A made-up reason.",
    deadline: new Date(Date.now() + DAY).toISOString(),
    onSilence: null,
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Book it?",
    title: "Book the table",
  });
  await answerAgentQuestion(id, ["yes"]);
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_test', ?, 'decision.answered', '{}', ?)",
    [`${id}.answered`, new Date().toISOString()]
  );
  expect(await stopWithdrawn(desk)).toEqual([]);
  withdrawAnswer(id);
  expect(await stopWithdrawn(desk)).toEqual([id]);
  expect(desk.db.query("select count(*) as n from event").get()).toEqual({
    n: 0,
  });
});

test("at the helper's start, the turns a restart cut are closed and their wake is due again", () => {
  const { desk, path } = setup();
  const begun = withTurn(desk);
  const unbegun = withTurn(desk);
  const waited = withTurn(desk);
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'evt_test', 'decision.answered', '{}', ?)",
    [begun.s, clock().toISOString()]
  );
  markHanded(desk, begun.s, "evt_test");
  const cut = begun.open();
  desk.db.run("update turn set begun_at = started_at where id = ?", [cut]);
  desk.db.run("update agent set status = 'stopped' where id = ?", [
    begun.agent,
  ]);
  const notBegun = unbegun.open();
  const set = waited.open();
  desk.db.run("update turn set outcome = 'waited' where id = ?", [set]);
  const restarted = { ...desk, db: openDesk(path) };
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
  db: openDesk(path),
  runtimes: { fake: { ...fake.runtime, readSpentSince } },
});

test("cut-turn-spend-lost: a turn a restart cut keeps what its session's file says it spent since it started, read once", () => {
  const { desk, fake, path } = setup();
  const { agent, open } = withTurn(desk);
  desk.db.run("update agent set session = 'ses_test' where id = ?", [agent]);
  const cut = open();
  desk.db.run("update turn set session = 'ses_test' where id = ?", [cut]);
  const asked: string[] = [];
  const restarted = restartedWith({ desk, fake, path }, (ref, since) => {
    asked.push(`${ref} ${since}`);
    return { ...usageOf(200), billedUsd: 0.4 };
  });
  endTurnsCutByRestart(restarted);
  expect(asked).toEqual([`ses_test ${turnOf(desk.db, cut)?.started_at}`]);
  expect(
    restarted.db
      .query<
        { cost_usd: number; outcome: string; tokens_out: number },
        [number]
      >("select cost_usd, outcome, tokens_out from turn where id = ?")
      .get(cut)
  ).toEqual({ cost_usd: 0.4, outcome: "cut", tokens_out: 200 });
  // Already ended: a second start reads nothing again.
  endTurnsCutByRestart(restarted);
  expect(asked).toHaveLength(1);
});

test("a reminded turn a restart cut counts each run once: its first run was counted at the reminder", () => {
  const { desk, fake, path } = setup();
  const { agent, open } = withTurn(desk);
  desk.db.run("update agent set session = 'ses_test' where id = ?", [agent]);
  const cut = open();
  const remindedAt = new Date(clock().getTime() + 60_000).toISOString();
  desk.db.run(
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
  ).toEqual({ tokens_out: 150 });
});

test("exact event selection & settlement: late same-instant events and replacement rows stay untouched, withdrawn rows stay out of dispatch", async () => {
  const { desk, end, eventRow, fake, queue, waiting } = setup();
  const id = await waiting(DAY);
  const asg = on(desk, id);
  // Queue evt_1 at T0, then wake.
  queue(id, "evt_1");
  // Pause during send to insert a same-timestamp late event AND withdraw/replace an event.
  queue(id, "evt_withdrawn");
  const selectedBefore = selectQueuedEvents(desk.db, asg.id);
  expect(selectedBefore.map((e) => e.eventId)).toEqual([
    "evt_1",
    "evt_withdrawn",
  ]);
  // Withdraw evt_withdrawn before revalidation.
  desk.db.run(
    "delete from event where assignment_id = ? and event_id = 'evt_withdrawn'",
    [asg.id]
  );
  const revalidated = revalidateSelectedEvents(desk.db, selectedBefore);
  expect(revalidated.map((e) => e.eventId)).toEqual(["evt_1"]);

  // Advance so evt_1 wakes, and inject a late event with the EXACT same timestamp (`received_at <= started_at`) during send.
  advance(10 * MIN);
  fake.duringSend = () => {
    // Late event arriving at the exact same instant as started_at: must NOT be handed or consumed by this turn!
    queue(id, "evt_late_same_instant");
    return Promise.resolve();
  };
  await wakeDue(desk);
  fake.duringSend = undefined;
  await Bun.sleep(0);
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
  desk.db.run(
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

test("a settled event keeps its state on its own row: the turn-input ledger forgets it, and it still reads as handed", async () => {
  const { desk, end, eventRow, queue, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "evt_settled");
  advance(10 * MIN);
  await wakeDue(desk);
  await Bun.sleep(0);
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
  ).toEqual({ n: 0 });
  expect(isEventHandedToTurn(desk.db, "evt_settled")).toBe(true);
});

test("move fencing stops and settles an open turn and unbegun timeout settles once; quiet background turn stays running", async () => {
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
  await Bun.sleep(0);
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

test("runAgentTurn rolls back unstarted claim on SessionLive and settles uncertain dispatch as failed", async () => {
  const { desk } = setup();
  const id = register(desk, { brief: "Test", runtime: "fake" });
  const a = agentOf(desk.db, id);
  const s = currentAssignmentOf(desk.db, id);
  if (!(a && s)) {
    throw new Error("Test: missing agent");
  }
  const refused = await runAgentTurn(desk, {
    agent: a,
    assignmentId: s.id,
    cause: "deadline",
    dispatch: () => Promise.reject(new SessionLive("busy")),
  });
  expect(refused).toMatchObject({ kind: "refused", reason: "session_live" });
  expect(lastTurns(desk.db, s.id)).toHaveLength(0);

  const failed = await runAgentTurn(desk, {
    agent: a,
    assignmentId: s.id,
    cause: "deadline",
    dispatch: () => Promise.reject(new Error("transport dropped")),
  });
  expect(failed).toMatchObject({ kind: "settled" });
  expect(lastTurns(desk.db, s.id)[0]?.outcome).toBe("failed");
});

test("sessionSpeedOf picks fast for interactive starts, cheap for background starts, and stays sticky across a session's lifetime", () => {
  const { desk } = setup();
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
  desk.db.run(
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
  desk.db.run(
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

test("finishLaunchedTurn stops and skips recordSession when fenced/cancelled during dispatch", async () => {
  const { desk, fake } = setup();
  const id = register(desk, { brief: "Test", runtime: "fake" });
  const a = agentOf(desk.db, id);
  const s = currentAssignmentOf(desk.db, id);
  if (!(a && s)) {
    throw new Error("Test: missing agent");
  }
  const gate = Promise.withResolvers<void>();
  let cancelled = false;
  const running = runAgentTurn(desk, {
    agent: a,
    assignmentId: s.id,
    cause: "deadline",
    dispatch: async () => {
      await gate.promise;
      return {
        cancel: () => {
          cancelled = true;
        },
        isFresh: true,
        kind: "launched",
        run: {
          begun: Promise.resolve(),
          ended: new Promise(() => undefined),
        },
        session: { link: "fake://ses_late", ref: "ses_late" },
      };
    },
  });
  await Bun.sleep(5);
  await fenceOpenTurn(desk, id, () => true, "fenced before launch");
  gate.resolve();
  await running;
  expect(cancelled).toBe(true);
  expect(agentOf(desk.db, id)?.session).toBeNull();
  expect(fake.stopped).toEqual([]);

  // Without custom `cancel`, `finishLaunchedTurn` stops `session.ref` via `runtime.stop` (matching `wake-due.ts`).
  const id2 = register(desk, { brief: "Test 2", runtime: "fake" });
  const a2 = agentOf(desk.db, id2);
  const s2 = currentAssignmentOf(desk.db, id2);
  if (!(a2 && s2)) {
    throw new Error("Test: missing agent 2");
  }
  const gate2 = Promise.withResolvers<void>();
  const running2 = runAgentTurn(desk, {
    agent: a2,
    assignmentId: s2.id,
    cause: "deadline",
    dispatch: async () => {
      await gate2.promise;
      return {
        isFresh: true,
        kind: "launched",
        run: {
          begun: Promise.resolve(),
          ended: new Promise(() => undefined),
        },
        session: { link: "fake://ses_stop_me", ref: "ses_stop_me" },
      };
    },
  });
  await Bun.sleep(5);
  await fenceOpenTurn(desk, id2, () => true, "fenced before launch 2");
  gate2.resolve();
  await running2;
  expect(fake.stopped).toContain("ses_stop_me");
  expect(agentOf(desk.db, id2)?.session).toBeNull();
});

test("concurrent Run-1 settleAgentTurn during async reminder send never falls through to default_wait or doubles usage", async () => {
  const { desk, eventRow, fake, queue, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "evt_reminded");
  advance(10 * MIN);
  await wakeDue(desk);
  const turn = openTurn(desk.db, id)?.id ?? 0;
  await Bun.sleep(0);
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
  await Bun.sleep(5);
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
  await Bun.sleep(5);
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

test("SessionLive reminder park preserves handedEvents in-process so Run 2 still consumes the handed event", async () => {
  const { desk, eventRow, fake, queue, waiting } = setup();
  const id = await waiting(DAY);
  queue(id, "evt_parked");
  advance(10 * MIN);
  await wakeDue(desk);
  const turn = openTurn(desk.db, id)?.id ?? 0;
  await Bun.sleep(0);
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

  // Release session: endLostTurns resumes Run 2, and set_wait + exit consumes evt_parked!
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
  await Bun.sleep(5);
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
