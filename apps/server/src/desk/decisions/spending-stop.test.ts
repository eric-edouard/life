import { afterEach, expect, setSystemTime, test } from "bun:test";
import { clock } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { MAIN_ASK } from "../../desk-store/desk-read";
import { register } from "../assignments/assignment-writes";
import { on, setup } from "../test-support/test-desk";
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
