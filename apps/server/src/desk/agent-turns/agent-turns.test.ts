import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  lastTurns,
  MAIN_ASK,
  openTurn,
  queuedEvents,
  turnOf,
} from "../../host/desk-read";
import { MAIN_SESSION_PATH } from "../../host/http/http";
import { localKey } from "../../host/http/local-key";
import { withdrawAnswer } from "../../memory/decision-after-answer";
import { answerDecision, requestDecision } from "../../memory/decisions";
import { openAssignment, register, setWait } from "../agent-actions";
import { MAIN_QUESTION } from "../agent-questions";
import { BEGIN_WITHIN_MS, MAX_HANDED, nextWakeOf } from "../agent-wait";
import { wakeDue } from "../desk-clock";
import { doorFetch } from "../desk-door";
import { openDesk, recordHandedWork } from "../desk-store";
import { askMainSession, isAsking, stopMainSession } from "../main-session";
import { SessionLive } from "../runtimes/contract";
import { sessionRuntime } from "../runtimes/session-runtime";
import { advance, ahead, on, setup } from "../test-desk";
import { askEntryOf, openEntry } from "../thread-entries";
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
  rollbackUnstartedTurn,
  runAgentTurn,
  selectQueuedEvents,
} from "./run-agent-turn";
import {
  markTurnBegun,
  sessionAgentOf,
  sessionSpeedOf,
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
  desk.db.run("update event set handed = ?", [MAX_HANDED]);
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
  await Bun.sleep(0);
  expect(
    desk.db.query<{ handed: number }, []>("select handed from event").get()
      ?.handed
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
  expect(turnOf(restarted.db, set)?.ended_at).toBeNull();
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

test("atomic claim + link and SessionLive rollback: clears thread_entry.turn_id so numeric turn ID reuse never attaches a dangling link", () => {
  const { desk } = setup();
  const mainId = register(desk, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const a = agentOf(desk.db, mainId);
  const s = currentAssignmentOf(desk.db, mainId);
  if (!(a && s)) {
    throw new Error("Test: missing main agent");
  }
  const entryA = openEntry(desk.db, { key: "ask-a", words: "First" });
  const turn1 = claimAgentTurn(desk.db, {
    agent: a,
    assignmentId: s.id,
    cause: MAIN_ASK,
    threadEntryId: entryA,
  });
  expect(turn1).not.toBeNull();
  expect(askEntryOf(desk.db, "ask-a")?.turn_id).toBe(turn1);

  // Proven pre-prompt rollback deletes the turn AND clears thread_entry.turn_id in the same transaction.
  expect(rollbackUnstartedTurn(desk.db, turn1 ?? 0, s.id)).toBe(true);
  expect(turnOf(desk.db, turn1 ?? 0)).toBeNull();
  expect(askEntryOf(desk.db, "ask-a")?.turn_id).toBeNull();

  // Next ask claims a turn (SQLite reuses numeric turn ID 1): entryA stays unlinked!
  const entryB = openEntry(desk.db, { key: "ask-b", words: "Second" });
  const turn2 = claimAgentTurn(desk.db, {
    agent: a,
    assignmentId: s.id,
    cause: MAIN_ASK,
    threadEntryId: entryB,
  });
  expect(turn2).toBe(turn1);
  expect(askEntryOf(desk.db, "ask-a")?.turn_id).toBeNull();
  expect(askEntryOf(desk.db, "ask-b")?.turn_id).toBe(turn2);
});

test("post-dispatch restart: cut main_ask turn leaves turn_id intact so retry refuses auto-replay and endLostTurns settles unwatched main_ask as failed", async () => {
  const t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
  const inFlight = askMainSession(
    t.desk,
    { key: "k-cut", words: "Book the flight" },
    () => undefined
  );
  await Bun.sleep(10);
  expect(t.fake.said).toHaveLength(1);

  // Simulate process restart on the same SQLite store.
  const restarted = { ...t.desk, db: openDesk(t.path) };
  endTurnsCutByRestart(restarted);
  const entry = askEntryOf(restarted.db, "k-cut");
  expect(entry?.turn_id).not.toBeNull();
  expect(entry?.answered_at).toBeNull();
  expect(turnOf(restarted.db, entry?.turn_id ?? 0)?.outcome).toBe("cut");

  // Retry under the same key refuses auto-replay (does not call runtime.talk again!).
  const retried = await askMainSession(
    restarted,
    { key: "k-cut", words: "Book the flight" },
    () => undefined
  );
  expect(retried).toMatchObject({ kind: "error" });
  expect(t.fake.said).toHaveLength(1);

  // Clean up original in-flight promise.
  t.fake.exit(t.fake.said[0]?.ref ?? "", false, { why: "cancelled" });
  await inFlight;

  // Unwatched main_ask turn seen by endLostTurns settles as failed (never replied).
  const t2 = setup();
  const mainId = register(t2.desk, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const s = currentAssignmentOf(t2.desk.db, mainId);
  const tid = Number(
    t2.desk.db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at, outcome) values (?, ?, ?, ?, 'replied')",
      [mainId, s?.id ?? "", MAIN_ASK, clock().toISOString()]
    ).lastInsertRowid
  );
  await endLostTurns(t2.desk);
  expect(turnOf(t2.desk.db, tid)?.outcome).toBe("failed");
});

test("keyed Stop: cancels queued ask immediately, cancels opening ask before prompt starts, leaves next ask alone on stale key, and preserves legacy keyless Stop", async () => {
  const t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });

  // 1. Queued ask cancelled immediately by keyed Stop without waiting for ask 1.
  const ask1 = askMainSession(
    t.desk,
    { key: "k-1", words: "First" },
    () => undefined
  );
  await Bun.sleep(10);
  const ref = t.fake.said[0]?.ref ?? "";
  const ask2 = askMainSession(
    t.desk,
    { key: "k-2", words: "Second" },
    () => undefined
  );
  expect(isAsking(t.desk, "k-2")).toBe(true);
  expect(await stopMainSession(t.desk, "k-2")).toBeUndefined();
  expect(await ask2).toMatchObject({ kind: "error", what: "cancelled" });
  // Ask 1 is still running and finishes normally!
  t.fake.hear(ref, { kind: "words", text: "Done 1." });
  t.fake.exit(ref);
  expect(await ask1).toMatchObject({ kind: "reply", text: "Done 1." });
  expect(t.fake.said).toHaveLength(1);

  // 2. Stale keyed Stop for already-settled k-1 leaves running k-3 untouched.
  const ask3 = askMainSession(
    t.desk,
    { key: "k-3", words: "Third" },
    () => undefined
  );
  await Bun.sleep(10);
  expect(await stopMainSession(t.desk, "k-1")).toBe(
    "Life is not answering anything now."
  );
  t.fake.hear(ref, { kind: "words", text: "Done 3." });
  t.fake.exit(ref);
  expect(await ask3).toMatchObject({ kind: "reply", text: "Done 3." });

  // 3. Keyed Stop during opening (before prompt dispatch) cancels and never starts prompt later.
  const openingGate = Promise.withResolvers<void>();
  t.fake.duringTalk = async () => {
    await openingGate.promise;
  };
  const ask4 = askMainSession(
    t.desk,
    { key: "k-4", words: "Fourth" },
    () => undefined
  );
  await Bun.sleep(10);
  const saidBefore = t.fake.said.length;
  expect(await stopMainSession(t.desk, "k-4")).toBeUndefined();
  openingGate.resolve();
  expect(await ask4).toMatchObject({ kind: "error", what: "cancelled" });
  expect(t.fake.said.length).toBe(saidBefore);
  expect(askEntryOf(t.desk.db, "k-4")?.turn_id).toBeNull();
  t.fake.duringTalk = undefined;

  // 4. Legacy keyless Stop stops the currently running ask via /main-session door too.
  const ask5 = askMainSession(
    t.desk,
    { key: "k-5", words: "Fifth" },
    () => undefined
  );
  await Bun.sleep(10);
  const res = await doorFetch(t.desk)(
    new Request(`http://127.0.0.1${MAIN_SESSION_PATH}`, {
      body: JSON.stringify({ key: "k-5", stop: true }),
      headers: {
        authorization: `Bearer ${localKey()}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  expect(await res.json()).toEqual({ done: true });
  expect(await ask5).toMatchObject({ kind: "error", what: "cancelled" });

  // Legacy keyless Stop (no key field).
  const ask6 = askMainSession(t.desk, { words: "Sixth" }, () => undefined);
  await Bun.sleep(10);
  expect(await stopMainSession(t.desk)).toBeUndefined();
  expect(await ask6).toMatchObject({ kind: "error", what: "cancelled" });
});

test("sessionRuntime.talk aborts during open when signal fires and never prompts", async () => {
  const opened = Promise.withResolvers<void>();
  let prompted = false;
  let closed = false;
  const rt = sessionRuntime(
    {
      block: async () => undefined,
      link: (r) => `test://${r}`,
      readSessionState: async () => "idle",
    },
    async (_a, _resume, _opening) => {
      await opened.promise;
      return {
        close: () => {
          closed = true;
          return Promise.resolve();
        },
        exited: new Promise(() => undefined),
        prompt: () => {
          prompted = true;
          return {
            begun: Promise.resolve(),
            ended: Promise.resolve({ ok: true }),
          };
        },
        ref: "ses_new",
        stop: async () => undefined,
      };
    }
  );
  const ac = new AbortController();
  const talking = rt.talk(
    {
      door: { key: "k", url: "http://127.0.0.1" },
      effort: null,
      folder: "/tmp",
      id: "agt_1",
      model: null,
      title: "Agent: Ask Life",
    },
    null,
    "Hello",
    () => undefined,
    ac.signal
  );
  ac.abort();
  opened.resolve();
  await expect(talking).rejects.toThrow("cancelled");
  expect(prompted).toBe(false);
  expect(closed).toBe(true);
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
  expect(sessionAgentOf(mainRow).routeSpeed).toBe("fast");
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
  recordHandedWork(desk.db, 1, personalAsg, "other", "2026-12-01T10:05:00Z");
  expect(
    sessionSpeedOf(desk.db, personalRow, {
      assignmentId: personalAsg,
      at: "2026-12-01T10:06:00Z",
      cause: "answer",
      session: "ses_bg",
    })
  ).toBe("cheap");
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
