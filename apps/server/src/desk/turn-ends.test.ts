import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock, DAY } from "../core/clock";
import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  lastTurns,
  openTurn,
  queuedEvents,
  turnOf,
} from "../host/desk-read";
import { withdrawAnswer } from "../memory/decision-after-answer";
import { answerDecision, requestDecision } from "../memory/decisions";
import { openAssignment, register } from "./agent-actions";
import { MAIN_QUESTION } from "./agent-questions";
import { MAX_HANDED, nextWakeOf } from "./agent-wait";
import { wakeDue } from "./desk-clock";
import { openDesk, recordHandedWork } from "./desk-store";
import { setup } from "./test-desk";
import {
  endLostTurns,
  endTurnsCutByRestart,
  sessionAgentOf,
  sessionSpeedOf,
  stopWithdrawn,
  turnEnded,
  watch,
} from "./turn-ends";

// A run's end and its start are bound to its own turn: a late one never touches the turn after it (decision 78's plan,
// rule 4). Made up.

afterEach(() => {
  setSystemTime();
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

test("a run that ends late never closes the turn after its own", async () => {
  const { desk } = setup();
  const { open } = withTurn(desk);
  const first = open();
  desk.db.run("update turn set ended_at = ?, outcome = 'waited' where id = ?", [
    clock().toISOString(),
    first,
  ]);
  const next = open();
  await turnEnded(desk, first, { ok: false, why: "Test: late end" });
  expect(turnOf(desk.db, next)?.ended_at).toBeNull();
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
  watch(desk, turn, { begun, ended: new Promise(() => undefined) });
  begin();
  await Bun.sleep(0);
  expect(
    desk.db.query<{ handed: number }, []>("select handed from event").get()
      ?.handed
  ).toBe(0);
});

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
  desk.db.run("update event set handed = ?", [MAX_HANDED]);
  // The run ends; his app holds the session (it reads as running).
  await turnEnded(desk, turn, { ok: true, usage: usageOf(5) });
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

// Regression (#912): a turn that ended with neither while his app held the session lost its reminder, and could drop
// its events.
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

test("a reminded turn's tokens are both runs'", async () => {
  const { agent, desk, fake, release, turn } = await heldAtTheEnd();
  release();
  await endLostTurns(desk);
  fake.exit(agentOf(desk.db, agent)?.session ?? "", true, {
    usage: usageOf(7),
  });
  await Bun.sleep(0);
  expect(
    desk.db
      .query<{ tokens_out: number }, [number]>(
        "select tokens_out from turn where id = ?"
      )
      .get(turn)?.tokens_out
  ).toBe(12);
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
  await answerDecision(id, ["yes"]);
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

// Regression (26 Nov 2026): a desk helper killed mid-turn left its turns open, and a stopped agent's assignment never
// woke again (`nextWakeOf` is null while a turn is open).
test("at the helper's start, the turns a restart cut are closed and their wake is due again", () => {
  const { desk, path } = setup();
  const begun = withTurn(desk);
  const unbegun = withTurn(desk);
  const waited = withTurn(desk);
  desk.db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at, handed) values (?, 'evt_test', 'decision.answered', '{}', ?, 1)",
    [begun.s, clock().toISOString()]
  );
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
  // Not closed as not started, nothing dropped or consumed, and due again at once by its own cause.
  expect(assignmentOf(restarted.db, unbegun.s)?.closed_at).toBeNull();
  expect(queuedEvents(restarted.db, begun.s)).toMatchObject([
    { event_id: "evt_test", handed: 1 },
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
  // A turn that set its outcome is endLostTurns's, untouched here.
  expect(turnOf(restarted.db, set)?.ended_at).toBeNull();
});

test("sessionSpeedOf picks fast for interactive starts, cheap for background starts, and stays sticky across a session's lifetime", () => {
  const { desk } = setup();
  const main = register(desk, { brief: "Main", role: "main", runtime: "fake" });
  const mainRow = agentOf(desk.db, main);
  if (!mainRow) {
    throw new Error("Test: no main agent");
  }
  expect(sessionAgentOf(mainRow).routeSpeed).toBe("fast");
  expect(sessionSpeedOf(desk.db, mainRow, { session: null })).toBe("fast");

  // User-initiated project/matter agent starts fast and stays fast on later background wakes.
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
  // Even if a desk-opened assignment later shares the session, stickiness keeps the session on fast.
  const deskAsg = openAssignment(desk, ownerAgent, {
    openedBy: "desk",
    steps: ["obs_bg"],
  });
  expect(
    sessionSpeedOf(desk.db, ownerRow, {
      assignmentId: deskAsg,
      cause: "event",
      session: "ses_fast",
    })
  ).toBe("fast");

  // Background personal arrival starts cheap and stays cheap even if handed_work arrives later on that same assignment.
  const personal = register(desk, {
    brief: "Personal",
    role: "personal",
    runtime: "fake",
  });
  const personalRow = agentOf(desk.db, personal);
  const personalAsg = currentAssignmentOf(desk.db, personal)?.id ?? "";
  if (!personalRow) {
    throw new Error("Test: no personal agent");
  }
  expect(
    sessionSpeedOf(desk.db, personalRow, {
      assignmentId: personalAsg,
      at: "2026-12-01T10:00:00Z",
      cause: "event",
      session: null,
    })
  ).toBe("cheap");
  desk.db.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at) values (?, ?, 'ses_bg', 'event', '2026-12-01T10:00:00Z')",
    [personal, personalAsg]
  );
  // Handed work recorded AFTER the session's first turn does not flip an already-cheap session mid-stream.
  recordHandedWork(desk.db, 1, personalAsg, "other", "2026-12-01T10:05:00Z");
  expect(
    sessionSpeedOf(desk.db, personalRow, {
      assignmentId: personalAsg,
      at: "2026-12-01T10:06:00Z",
      cause: "answer",
      session: "ses_bg",
    })
  ).toBe("cheap");
  // A fresh session (session: null) started after handed_work (or on MAIN_QUESTION) starts fast.
  expect(
    sessionSpeedOf(desk.db, personalRow, {
      assignmentId: personalAsg,
      at: "2026-12-01T10:06:00Z",
      cause: "deadline",
      session: null,
    })
  ).toBe("fast");
  expect(
    sessionSpeedOf(desk.db, personalRow, {
      assignmentId: deskAsg,
      cause: MAIN_QUESTION,
      session: null,
    })
  ).toBe("fast");
});
