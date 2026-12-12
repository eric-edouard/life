import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  agentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { trackActiveTurn } from "../agent-turns/active-turns";
import { watchTurnRun } from "../agent-turns/settle-agent-turn";
import {
  openAssignment,
  register,
  setWait,
} from "../assignments/assignment-writes";
import {
  ANA,
  ahead,
  finishAtDoor,
  flush,
  on,
  seeding,
  setup,
} from "../test-support/test-desk";
import { steerRunningTurns } from "./steer-running-turns";
import { wakeDue } from "./wake-due";

// A wake for a busy worker steers its running turn; it never queues (his ruling of 4 Dec 2026): what came for its own
// assignment, and what is due on its other ones.

afterEach(() => setSystemTime());

/** A worker whose first turn is under way. */
async function running() {
  const t = setup();
  const id = register(t.desk, {
    brief: "Test brief: follow up with Ana",
    folder: t.dir,
    runtime: "fake",
  });
  await wakeDue(t.desk);
  // Its run's `begun` settles: the turn is under way.
  await flush();
  return { ...t, id, ref: agentOf(t.desk.db, id)?.session ?? "" };
}

test("an event queued mid-turn steers the running turn, once, and its end consumes it", async () => {
  const { desk, end, eventRow, fake, id, queue, ref } = await running();
  queue(id, "whatsapp:m1");
  await steerRunningTurns(desk);
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(1);
  expect(fake.steered[0]?.ref).toBe(ref);
  expect(fake.steered[0]?.text).toContain("message.received {}");
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(1);
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(eventRow(id, "whatsapp:m1")?.consumed_at).not.toBeNull();
});

test("a refused steer leaves the event queued for the next wake", async () => {
  const { desk, eventRow, fake, id, queue } = await running();
  fake.isSteerless = true;
  queue(id, "whatsapp:m1");
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(0);
  expect(eventRow(id, "whatsapp:m1")).toMatchObject({
    consumed_at: null,
    handed: 0,
  });
});

test("his own spoken ask steers the running turn too, handed to it like any event", async () => {
  const { desk, eventRow, fake, id, queue } = await running();
  queue(id, "ask_1", "ask.told");
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(1);
  expect(eventRow(id, "ask_1")?.handed).toBe(1);
});

test("a turn that already set its wait takes no steer: the event stays for its next wake", async () => {
  const { desk, eventRow, fake, id, queue } = await running();
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  queue(id, "whatsapp:m1");
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(0);
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(0);
});

// steer-taken-as-turn-acts (#2167): a steer the runtime took while its turn set its wait is that turn's, consumed by
// its end, never handed again by the next wake.
test("steer-taken-as-turn-acts: a steer taken as its turn sets its wait is consumed by that turn's end", async () => {
  const { desk, end, eventRow, fake, id, queue } = await running();
  fake.duringSteer = async () => {
    fake.duringSteer = undefined;
    await setWait(desk, on(desk, id), {
      events: [ANA],
      reason: "Ana's reply",
      until: ahead(60_000 * 60),
    });
  };
  queue(id, "whatsapp:m1");
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(1);
  await end(id);
  expect(eventRow(id, "whatsapp:m1")?.consumed_at).not.toBeNull();
});

// reaction-finished-away (#2186): his reaction that reaches no running turn refuses its `finish_assignment`, as his ask does;
// the next turn is handed it and may finish.
test("reaction-finished-away: his reaction mid-turn refuses finish_assignment; the turn it wakes is handed it and finishes", async () => {
  const { desk, end, eventRow, fake, id, queue } = await running();
  fake.isSteerless = true;
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he said more");
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(desk);
  await flush();
  expect(eventRow(id, "react_1")?.handed).toBe(1);
  await finishAtDoor(desk, id);
  expect(on(desk, id).closed_at).not.toBeNull();
});

// steered-finish-refused (round 4, gap 3): his reaction steered into a turn whose `finish_assignment` is already in flight is
// handed to it, so the unread check skipped it: `finish_assignment` is refused once, and the next try, after that step, passes.
test("steered-finish-refused: his words steered in refuse the next finish_assignment once; the one after passes", async () => {
  const { desk, fake, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(1);
  await expect(finishAtDoor(desk, id)).rejects.toThrow(
    "he spoke while you worked"
  );
  // The model's next step.
  setSystemTime(clock().getTime() + 60_000);
  await finishAtDoor(desk, id);
  expect(on(desk, id).closed_at).not.toBeNull();
});

// steered-words-kept (round 4, gap 3): his words steered in that no refusal applied are never consumed unread at
// settle: they stay queued for the next wake.
test("steered-words-kept: his steered words no refusal applied stay queued when the turn ends", async () => {
  const { desk, end, eventRow, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(eventRow(id, "react_1")?.consumed_at).toBeNull();
  await wakeDue(desk);
  await flush();
  expect(eventRow(id, "react_1")?.handed).toBe(2);
});

// steered-parallel-finish (round 5, gap 4): two `finish_assignment` calls of one step, his words steered in before them: the first
// refusal applied the words and the second passed unread. Every act of that step is refused; the next step's passes.
test("steered-parallel-finish: both finish_assignment calls of one step are refused; the next step's passes", async () => {
  const { desk, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  const step = clock().getTime();
  setSystemTime(step);
  const both = await Promise.allSettled([
    finishAtDoor(desk, id),
    finishAtDoor(desk, id),
  ]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(on(desk, id).closed_at).toBeNull();
  setSystemTime(step + 60_000);
  await finishAtDoor(desk, id);
  expect(on(desk, id).closed_at).not.toBeNull();
});

// steered-step-by-id (5 Dec 2026): "the same step" was judged by a 2 s timer, so a slow step's second act passed his
// words unread, and a fast next step's act was refused. A runtime that names its steps (Claude, pi) is judged by them.
test("steered-step-by-id: with no step named, an act 1.9 s after the refusal is refused and one 2.1 s after passes", async () => {
  const { desk, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  const at = clock().getTime();
  setSystemTime(at);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he spoke");
  setSystemTime(at + 1900);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he spoke");
  setSystemTime(at + 2100);
  await finishAtDoor(desk, id);
  expect(on(desk, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: the same step 2.1 s on is refused; the next step 1.9 s on passes", async () => {
  const { desk, fake, id, queue } = await running();
  fake.step = "msg_1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  const at = clock().getTime();
  setSystemTime(at);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he spoke");
  setSystemTime(at + 2100);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he spoke");
  fake.step = "msg_2";
  setSystemTime(at + 1900);
  await finishAtDoor(desk, id);
  expect(on(desk, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: a reminder's run starts with no refusal, though its step names repeat (pi counts from one)", async () => {
  const { desk, fake, id, queue } = await running();
  fake.step = "1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he spoke");
  const turn = openTurn(desk.db, id);
  watchTurnRun(desk, turn?.id ?? 0, {
    begun: Promise.resolve(),
    ended: new Promise(() => undefined),
    step: () => "1",
  });
  await finishAtDoor(desk, id);
  expect(on(desk, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: a parked turn keeps no refusal from its last run's step", async () => {
  const { desk, fake, id, queue } = await running();
  fake.step = "msg_1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he spoke");
  trackActiveTurn(desk.db, openTurn(desk.db, id)?.id ?? 0, {
    isWatched: false,
  });
  await finishAtDoor(desk, id);
  expect(on(desk, id).closed_at).not.toBeNull();
});

test("steered-parallel-finish: his spoken ask steered in refuses both finish_assignment calls of one step", async () => {
  const { desk, id, queue } = await running();
  queue(id, "ask_1", "ask.told");
  await steerRunningTurns(desk);
  const step = clock().getTime();
  setSystemTime(step);
  const both = await Promise.allSettled([
    finishAtDoor(desk, id),
    finishAtDoor(desk, id),
  ]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(on(desk, id).closed_at).toBeNull();
});

test("what is due on the busy agent's other assignment goes into its running turn as a fact, once, never handed: that assignment still gets its own turn", async () => {
  const { desk, end, eventRow, fake, id, queue } = await running();
  const other = openAssignment(desk, id, {
    matter: "matter_b1",
    openedBy: "owner",
  });
  seeding(desk.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'whatsapp:m2', 'message.received', '{}', ?)",
    [other, new Date().toISOString()]
  );
  queue(id, "whatsapp:m1");
  await steerRunningTurns(desk);
  await steerRunningTurns(desk);
  expect(fake.said).toHaveLength(1);
  expect(fake.steered).toHaveLength(1);
  const text = fake.steered[0]?.text ?? "";
  expect(text).toContain("This came while you were working.");
  expect(text).toContain("Your door acts stay on this assignment");
  expect(text).toContain(
    `Assignment ${other} (matter matter_b1): its first turn is due.`
  );
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(1);
  expect(
    desk.db
      .query<{ n: number }, [string]>(
        "select count(*) as n from turn_input i join turn t on t.id = i.turn_id where t.assignment_id = ?"
      )
      .get(other)?.n
  ).toBe(0);
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(desk);
  expect(fake.said).toHaveLength(2);
});

// steered-words-same-step-end (6 Dec 2026): his words steered in, then one model step calls `finish_assignment` and `set_assignment_wake_conditions`:
// the refused `finish_assignment` applied his words and `set_assignment_wake_conditions` ended the turn in that same step, so its end consumed words the
// model never read. His steered words are consumed only once a later step of the turn read them; else they stay queued.
test("steered-words-same-step-end: finish_assignment refused and set_assignment_wake_conditions in one step leave his words queued", async () => {
  for (const isFinishFirst of [true, false]) {
    // biome-ignore lint/performance/noAwaitInLoops: each order on its own desk, one at a time
    const { desk, end, eventRow, fake, id, queue } = await running();
    fake.step = "msg_1";
    queue(id, "react_1", "reply.reacted");
    await steerRunningTurns(desk);
    const wait = () =>
      setWait(desk, on(desk, id), {
        events: [ANA],
        reason: "Ana's reply",
        until: ahead(60_000 * 60),
      });
    const refused = () => finishAtDoor(desk, id);
    const both = isFinishFirst
      ? [await refused().catch(() => "refused"), await wait()]
      : [await wait(), await refused().catch(() => "refused")];
    expect(both).toContain("refused");
    await end(id);
    expect(eventRow(id, "react_1")?.consumed_at).toBeNull();
  }
});
