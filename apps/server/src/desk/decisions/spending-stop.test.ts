import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { MAIN_ASK, openTurn, SPENDING_STOP } from "../../desk-store/desk-read";
import { register } from "../assignments/assignment-writes";
import { advance, on, setup } from "../test-support/test-desk";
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
    desk.db.run(
      "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, ?, ?, ?, ?, ?, ?)",
      [agent, s.id, cause, at, at, ended, ended ? "ok" : null, cost]
    );
  // His asks and his question cost 5.00, past the stop: they count for nothing.
  turn(MAIN_ASK, at, 4);
  turn("main_question", at, 1);
  turn(MAIN_ASK, null, null);
  expect(await spendingStopInTurn(desk, agent, 3)).toBeNull();
  desk.db.run("update turn set ended_at = ? where ended_at is null", [at]);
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
  desk.db.run(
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
