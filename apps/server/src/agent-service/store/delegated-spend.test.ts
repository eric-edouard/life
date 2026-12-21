import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import {
  assignmentSpendOf,
  turnsEndedIn,
} from "../../agent-service-reads/agent-service-turn-reads";
import { spendingOf } from "../../host/status/spending";
import { spendOfTurn } from "../../memory/runs/spends";
import { recordTurnUsage } from "./turn-writes";

// Regression case: delegated-task-spend-stored. A turn whose run delegated a task records what the child cost
// (`Usage.delegatedUsd`, priced at the child's own model by the runtime) with its own usage; the day's totals and its
// assignment's spending stop read it beside the turn's own list price.

const CHILD_USD = 0.75;

test("delegated-task-spend-stored: after a turn with a child, the day's total and the assignment's spend include the child's priced usage", () => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  db.run(
    "insert into turn (id, agent_id, assignment_id, cause, started_at, model) values (1, 'agt_test', 'asg_test', 'tick', '2026-12-19T09:00:00.000Z', 'claude:opus')"
  );
  const usage = {
    contextFirst: null,
    contextLast: null,
    tokensCached: 0,
    tokensIn: 1000,
    tokensOut: 100,
  };
  recordTurnUsage(db, 1, null, { ...usage, delegatedUsd: CHILD_USD });
  db.run("update turn set ended_at = '2026-12-19T09:05:00.000Z' where id = 1");

  const turns = turnsEndedIn(
    db,
    "2026-12-19T00:00:00.000Z",
    "2026-12-20T00:00:00.000Z"
  );
  expect(turns.map((t) => t.delegated_usd)).toEqual([CHILD_USD]);
  const firstTurn = turns[0];
  if (!firstTurn) {
    throw new Error("missing turn");
  }
  const own = spendOfTurn({ ...firstTurn, delegated_usd: null }).equivalentUsd;
  expect(own).toBeGreaterThan(0);
  const day = spendingOf(turns.map(spendOfTurn));
  expect(
    day.byKind.find((k) => k.kind === "agents")?.equivalentUsd
  ).toBeCloseTo((own ?? 0) + CHILD_USD);
  expect(assignmentSpendOf(db, "asg_test").usd).toBeCloseTo(
    (own ?? 0) + CHILD_USD
  );
  db.close();
});
