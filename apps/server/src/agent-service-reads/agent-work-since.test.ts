import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { MAIN_ASK } from "./agent-service-read";
import { SCHEMA } from "./agent-service-schema";
import { agentWorkSince } from "./agent-service-turn-reads";

const AT = "2026-12-19T09:00:00.000Z";

test("agentWorkSince: a worker's begun turns only, never his own asks, a turn that never began, a cut one or an older one", () => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  db.run(
    "insert into agent (id, status, created_at, runtime, folder, brief) values ('agt_x', 'active', ?, 'claude', '/x', '')",
    [AT]
  );
  const turn = (
    id: number,
    cause: string,
    begun: string | null,
    ended: string | null,
    outcome: string | null
  ) =>
    db.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values (?, 'agt_x', 'asg_x', ?, ?, ?, ?, ?)",
      [id, cause, AT, begun, ended, outcome]
    );
  turn(1, "tick", AT, "2026-12-19T10:00:00.000Z", "done");
  turn(2, MAIN_ASK, AT, "2026-12-19T10:00:00.000Z", "done");
  turn(3, "tick", null, "2026-12-19T10:00:00.000Z", "failed");
  turn(4, "tick", AT, "2026-12-19T10:00:00.000Z", "cut");
  turn(5, "tick", AT, "2026-12-18T10:00:00.000Z", "done");
  turn(6, "tick", AT, null, null);
  turn(7, "tick", null, null, null);
  const { ended, working } = agentWorkSince(db, "2026-12-19T00:00:00.000Z");
  expect(ended.map((t) => t.id)).toEqual([1]);
  expect(working).toBe(1);
  db.close();
});
