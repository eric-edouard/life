import { afterEach, expect, setSystemTime, test } from "bun:test";
import { agentOf } from "../host/desk-read";
import { finish, register, setWait } from "./agent-actions";
import { steerRunningTurns } from "./agent-turns/run-agent-turn";
import { wakeDue } from "./desk-clock";
import { ANA, ahead, on, setup } from "./test-desk";

// A message arriving while a worker's turn runs steers that turn (Nod's steer), not only the main session's.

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
  await Bun.sleep(0);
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

test("his own ask is never steered: it waits for the fresh wake that reads it", async () => {
  const { desk, eventRow, fake, id, queue } = await running();
  queue(id, "ask_1", "ask.spoken");
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(0);
  expect(eventRow(id, "ask_1")?.handed).toBe(0);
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

// reaction-finished-away (#2186): his reaction that reaches no running turn refuses its `finish`, as his ask does;
// the next turn is handed it and may finish.
test("reaction-finished-away: his reaction mid-turn refuses finish; the turn it wakes is handed it and finishes", async () => {
  const { desk, end, eventRow, fake, id, queue } = await running();
  fake.isSteerless = true;
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  await expect(finish(desk, on(desk, id), "done")).rejects.toThrow(
    "he said more"
  );
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(60_000 * 60),
  });
  await end(id);
  await wakeDue(desk);
  await Bun.sleep(0);
  expect(eventRow(id, "react_1")?.handed).toBe(1);
  await finish(desk, on(desk, id), "done");
  expect(on(desk, id).closed_at).not.toBeNull();
});

// steered-finish-refused (round 4, gap 3): his reaction steered into a turn whose `finish` is already in flight is
// handed to it, so the unread check skipped it: `finish` is refused once, and the next try, after that step, passes.
test("steered-finish-refused: his words steered in refuse the next finish once; the one after passes", async () => {
  const { desk, fake, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  expect(fake.steered).toHaveLength(1);
  await expect(finish(desk, on(desk, id), "done")).rejects.toThrow(
    "he spoke while you worked"
  );
  // The model's next step.
  setSystemTime(Date.now() + 60_000);
  await finish(desk, on(desk, id), "done");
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
  await Bun.sleep(0);
  expect(eventRow(id, "react_1")?.handed).toBe(2);
});

// steered-parallel-finish (round 5, gap 4): two `finish` calls of one step, his words steered in before them: the first
// refusal applied the words and the second passed unread. Every act of that step is refused; the next step's passes.
test("steered-parallel-finish: both finish calls of one step are refused; the next step's passes", async () => {
  const { desk, id, queue } = await running();
  queue(id, "react_1", "reply.reacted");
  await steerRunningTurns(desk);
  const step = Date.now();
  setSystemTime(step);
  const both = await Promise.allSettled([
    finish(desk, on(desk, id), "done"),
    finish(desk, on(desk, id), "done"),
  ]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(on(desk, id).closed_at).toBeNull();
  setSystemTime(step + 60_000);
  await finish(desk, on(desk, id), "done");
  expect(on(desk, id).closed_at).not.toBeNull();
});
