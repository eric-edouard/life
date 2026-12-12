import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  MAIN_ASK,
  openTurn,
  SPENDING_STOP,
} from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { DECISION_ANSWERED } from "../../events/events";
import { register } from "../assignments/assignment-writes";
import { advance, on, seeding, setup } from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { spendingStopInTurn } from "./spending-stop";

afterEach(() => {
  setSystemTime();
  setSettings({ budget: null, desk: null });
});

test("his own ask never stops nor counts toward the stop; the main session's background turn stops, saying used, not billed", async () => {
  const { desk } = setup();
  // A stop of 2.00: 2% of 100.
  setSettings({ budget: { monthlyUsd: 100 } });
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const at = clock().toISOString();
  const turn = (cause: string, ended: string | null, cost: number | null) =>
    seeding(desk.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, ?, ?, ?, ?, ?, ?)",
      [agent, s.id, cause, at, at, ended, ended ? "ok" : null, cost]
    );
  // His asks and his question cost 5.00, past the stop: they count for nothing.
  turn(MAIN_ASK, at, 4);
  turn("main_question", at, 1);
  turn(MAIN_ASK, null, null);
  expect(await spendingStopInTurn(desk, agent, 3)).toBeNull();
  seeding(desk.db).run("update turn set ended_at = ? where ended_at is null", [
    at,
  ]);
  turn("event", null, null);
  expect(await spendingStopInTurn(desk, agent, 1)).toBeNull();
  expect(await spendingStopInTurn(desk, agent, 2.5)).toContain(
    "This work has used 2.50 dollars"
  );
});

test("a spending cap set while the tick asks a runtime stops the wake it was about to launch (#1590)", async () => {
  const { desk } = setup();
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const at = clock().toISOString();
  seeding(desk.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, 'first', ?, ?, ?, 'failed', 2.5)",
    [agent, s.id, at, at, at]
  );
  advance(10 * MIN);
  // The monthly amount is set between the tick's listing and its launch.
  const { fake } = desk.runtimes;
  if (fake) {
    fake.paused = () => {
      setSettings({ budget: { monthlyUsd: 100 } });
    };
  }
  await wakeDue(desk);
  expect(openTurn(desk.db, agent)?.cause).toBe(SPENDING_STOP);
});

// stop-loses-to-answer (life#2681): his answer arriving while the stop is read wins the claim; no spending-stop turn
// starts in its place, and the answer wakes it on the next tick.
test("stop-loses-to-answer: his answer arriving while the spending stop is read takes the turn from the stop", async () => {
  const { desk, queue } = setup();
  const agent = register(desk, { brief: "Test brief", runtime: "fake" });
  const s = on(desk, agent);
  const at = clock().toISOString();
  seeding(desk.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, 'first', ?, ?, ?, 'failed', 2.5)",
    [agent, s.id, at, at, at]
  );
  setSettings({ budget: { monthlyUsd: 100 } });
  advance(10 * MIN);
  const { fake } = desk.runtimes;
  if (fake) {
    // Lands after the wake's first read, while the stop is read.
    fake.paused = () => {
      fake.paused = undefined;
      queueMicrotask(() => queue(agent, "dec_1.answered", DECISION_ANSWERED));
    };
  }
  await wakeDue(desk);
  expect(openTurn(desk.db, agent)).toBeNull();
  await wakeDue(desk);
  // His answer is never stopped: the turn after the failed one starts, not a stop.
  expect(openTurn(desk.db, agent)?.cause).toBe("retry");
});
