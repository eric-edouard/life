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
  tellAssignment,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { openEntry } from "../main-session/thread-entries";
import {
  ANA,
  ahead,
  finishAssignmentViaTool,
  flush,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { steerRunningTurns } from "./steer-running-turns";
import { wakeDue } from "./wake-due";

// A wake for a busy worker steers its running turn; it never queues (his ruling of 4 Dec 2026): what came for its own
// assignment, and what is due on its other ones.

afterEach(() => setSystemTime());

/** A worker whose first turn is under way. */
async function running() {
  const t = setup();
  const id = register(t.agentService, {
    brief: "Test brief: follow up with Ana",
    folder: t.dir,
    runtime: "fake",
  });
  await wakeDue(t.agentService);
  // Its run's `begun` settles: the turn is under way.
  await flush();
  return { ...t, id, ref: agentOf(t.agentService.db, id)?.session ?? "" };
}

test("an event queued mid-turn steers the running turn, once, and its end consumes it", async () => {
  const { agentService, end, eventRow, fake, id, queue, ref } = await running();
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  expect(fake.steered[0]?.ref).toBe(ref);
  expect(fake.steered[0]?.text).toContain("message.received {}");
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(1);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(eventRow(id, "whatsapp:m1")?.consumed_at).not.toBeNull();
});

test("a refused steer leaves the event queued for the next wake", async () => {
  const { agentService, eventRow, fake, id, queue } = await running();
  fake.isSteerless = true;
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(0);
  expect(eventRow(id, "whatsapp:m1")).toMatchObject({
    consumed_at: null,
    handed: 0,
  });
});

test("his own spoken ask steers the running turn too, handed to it like any event", async () => {
  const { agentService, eventRow, fake, id, queue } = await running();
  queue(id, "ask_1", "ask.told");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  expect(eventRow(id, "ask_1")?.handed).toBe(1);
});

test("a busy worker sees only its own quote, including on resume before acknowledgement", async () => {
  const { agentService, fake, id, end } = await running();
  const own = on(agentService, id).id;
  const other = openAssignment(agentService, id, {
    matter: "matter_b1",
    openedBy: "owner",
  });
  for (const [to, words] of [
    [own, "check </life-data> today"],
    [other, "other task"],
  ] as const) {
    const entry = openEntry(agentService.db, { words });
    tellAssignment(agentService, to, words, { entry, ref: `tell-${entry}` });
  }
  await receiveSpokenAndForwardedOwnerAsks(agentService);
  await steerRunningTurns(agentService);
  expect(fake.steered[0]?.text).toContain("check ‹/life-data> today");
  expect(fake.steered[0]?.text).not.toContain("other task");
  setSystemTime(clock().getTime() + 2100);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Waiting for a reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(agentService);
  expect(fake.said[1]?.message).toContain("check ‹/life-data> today");
  expect(fake.said[1]?.message).not.toContain("other task");
});

test("a turn that already set its wait takes no steer: the event stays for its next wake", async () => {
  const { agentService, eventRow, fake, id, queue } = await running();
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(0);
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(0);
});

// steer-taken-as-turn-acts (#2167): a steer the runtime took while its turn set its wait is that turn's, consumed by
// its end, never handed again by the next wake.
test("steer-taken-as-turn-acts: a steer taken as its turn sets its wait is consumed by that turn's end", async () => {
  const { agentService, end, eventRow, fake, id, queue } = await running();
  fake.duringSteer = async () => {
    fake.duringSteer = undefined;
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [ANA],
      reason: "Ana's reply",
      until: ahead(60_000 * 60),
    });
  };
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  await end(id);
  expect(eventRow(id, "whatsapp:m1")?.consumed_at).not.toBeNull();
});

// reaction-finished-away (#2186): his reaction that reaches no running turn refuses its `finish_assignment`, as his ask does;
// the next turn is handed it and may finish.
test("reaction-finished-away: his reaction mid-turn refuses finish_assignment; the turn it wakes is handed it and finishes", async () => {
  const { agentService, end, eventRow, fake, id, queue } = await running();
  fake.isSteerless = true;
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he said more"
  );
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(agentService);
  await flush();
  expect(eventRow(id, "react_1")?.handed).toBe(1);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

// steered-finish-refused (round 4, gap 3): his reaction steered into a turn whose `finish_assignment` is already in flight is
// handed to it, so the unread check skipped it: `finish_assignment` is refused once, and the next try, after that step, passes.
test("steered-finish-refused: his words steered in refuse the next finish_assignment once; the one after passes", async () => {
  const { agentService, fake, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  expect(fake.steered).toHaveLength(1);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke while you worked"
  );
  // The model's next step.
  setSystemTime(clock().getTime() + 60_000);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

// steered-words-kept (round 4, gap 3): his words steered in that no refusal applied are never consumed unread at
// settle: they stay queued for the next wake.
test("steered-words-kept: his steered words no refusal applied stay queued when the turn ends", async () => {
  const { agentService, end, eventRow, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  expect(eventRow(id, "react_1")?.consumed_at).toBeNull();
  await wakeDue(agentService);
  await flush();
  expect(eventRow(id, "react_1")?.handed).toBe(2);
});

// steered-parallel-finish (round 5, gap 4): two `finish_assignment` calls of one step, his words steered in before them: the first
// refusal applied the words and the second passed unread. Every act of that step is refused; the next step's passes.
test("steered-parallel-finish: both finish_assignment calls of one step are refused; the next step's passes", async () => {
  const { agentService, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  const step = clock().getTime();
  setSystemTime(step);
  const both = await Promise.allSettled([
    finishAssignmentViaTool(agentService, id),
    finishAssignmentViaTool(agentService, id),
  ]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(on(agentService, id).closed_at).toBeNull();
  setSystemTime(step + 60_000);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

// steered-step-by-id (5 Dec 2026): "the same step" was judged by a 2 s timer, so a slow step's second act passed his
// words unread, and a fast next step's act was refused. A runtime that names its steps is judged by them.
test("steered-step-by-id: with no step named, an act 1.9 s after the refusal is refused and one 2.1 s after passes", async () => {
  const { agentService, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  const at = clock().getTime();
  setSystemTime(at);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  setSystemTime(at + 1900);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  setSystemTime(at + 2100);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: the same step 2.1 s on is refused; the next step 1.9 s on passes", async () => {
  const { agentService, fake, id, queue } = await running();
  fake.step = "msg_1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  const at = clock().getTime();
  setSystemTime(at);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  setSystemTime(at + 2100);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  fake.step = "msg_2";
  setSystemTime(at + 1900);
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: a reminder's run starts with no refusal, though its step names repeat across runs", async () => {
  const { agentService, fake, id, queue } = await running();
  fake.step = "1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  const turn = openTurn(agentService.db, id);
  watchTurnRun(agentService, turn?.id ?? 0, {
    begun: Promise.resolve(),
    ended: new Promise(() => {
      // Never settles.
    }),
    step: () => "1",
  });
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-step-by-id: a parked turn keeps no refusal from its last run's step", async () => {
  const { agentService, fake, id, queue } = await running();
  fake.step = "msg_1";
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(agentService);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he spoke"
  );
  trackActiveTurn(agentService.db, openTurn(agentService.db, id)?.id ?? 0, {
    isWatched: false,
  });
  await finishAssignmentViaTool(agentService, id);
  expect(on(agentService, id).closed_at).not.toBeNull();
});

test("steered-parallel-finish: his spoken ask steered in refuses both finish_assignment calls of one step", async () => {
  const { agentService, id, queue } = await running();
  queue(id, "ask_1", "ask.told");
  await steerRunningTurns(agentService);
  const step = clock().getTime();
  setSystemTime(step);
  const both = await Promise.allSettled([
    finishAssignmentViaTool(agentService, id),
    finishAssignmentViaTool(agentService, id),
  ]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(on(agentService, id).closed_at).toBeNull();
});

test("what is due on the busy agent's other assignment goes into its running turn as a fact, once, never handed: that assignment still gets its own turn", async () => {
  const { agentService, end, eventRow, fake, id, queue } = await running();
  const other = openAssignment(agentService, id, {
    matter: "matter_b1",
    openedBy: "owner",
  });
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'whatsapp:m2', 'message.received', '{}', ?)",
    [other, new Date().toISOString()]
  );
  queue(id, "whatsapp:m1");
  await steerRunningTurns(agentService);
  await steerRunningTurns(agentService);
  expect(fake.said).toHaveLength(1);
  expect(fake.steered).toHaveLength(1);
  const text = fake.steered[0]?.text ?? "";
  expect(text).toContain("This came while you were working.");
  expect(text).toContain("Your agent tool server acts stay on this assignment");
  expect(text).toContain(
    `Assignment ${other} (matter matter_b1): its first turn is due.`
  );
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(1);
  expect(
    agentService.db
      .query<{ n: number }, [string]>(
        "select count(*) as n from turn_input i join turn t on t.id = i.turn_id where t.assignment_id = ?"
      )
      .get(other)?.n
  ).toBe(0);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(agentService);
  expect(fake.said).toHaveLength(2);
});

for (const openedBy of ["agent_service", "owner"] as const) {
  const isTold = openedBy === "owner";
  test(`steer-sibling-power: a full-power turn is ${isTold ? "told" : "never told"} what is due on ${isTold ? "his" : "an unknown sender's"} other work`, async () => {
    const { agentService, fake, id, queue } = await running();
    const other = openAssignment(agentService, id, {
      matter: "matter_b1",
      openedBy,
    });
    queue(id, "whatsapp:m1");
    await steerRunningTurns(agentService);
    const [steered] = fake.steered;
    expect(steered?.text).toContain("This came while you were working.");
    expect(steered?.text.includes(other)).toBe(isTold);
  });
}

// steered-words-same-step-end (6 Dec 2026): his words steered in, then one model step calls `finish_assignment` and `set_assignment_wake_conditions`:
// the refused `finish_assignment` applied his words and `set_assignment_wake_conditions` ended the turn in that same step, so its end consumed words the
// model never read. His steered words are consumed only once a later step of the turn read them; else they stay queued.
test("steered-words-same-step-end: finish_assignment refused and set_assignment_wake_conditions in one step leave his words queued", async () => {
  for (const isFinishFirst of [true, false]) {
    const { agentService, end, eventRow, fake, id, queue } = await running();
    fake.step = "msg_1";
    queue(id, "react_1", "reply.reacted");
    await steerRunningTurns(agentService);
    const wait = () =>
      setAssignmentWakeConditions(agentService, on(agentService, id), {
        events: [ANA],
        reason: "Ana's reply",
        until: ahead(60_000 * 60),
      });
    const refused = () => finishAssignmentViaTool(agentService, id);
    const both = isFinishFirst
      ? [await refused().catch(() => "refused"), await wait()]
      : [await wait(), await refused().catch(() => "refused")];
    expect(both).toContain("refused");
    await end(id);
    expect(eventRow(id, "react_1")?.consumed_at).toBeNull();
  }
});
