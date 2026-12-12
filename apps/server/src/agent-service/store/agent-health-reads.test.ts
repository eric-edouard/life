import { expect, test as it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  failedInARowOf,
  latestTurnOfAgent,
  waitingSinceOf,
} from "../../agent-service-reads/agent-reads";
import {
  CONTINUED_ON_MAC,
  lastTurns,
} from "../../agent-service-reads/agent-service-read";
import { tokensSince } from "../../agent-service-reads/agent-service-turn-reads";
import { recordSpendTurn } from "../agent-turns/settle-agent-turn";
import { seeding } from "../test-support/test-agent-service";
import { openAgentServiceStore } from "./agent-service-writes";

// What the agents' health reads from the agent service's store, on made-up rows: the oldest event no turn was handed (handed,
// consumed, dropped and closed assignments' left out), and the failed turns in a row, stopping at the first that was not.

it("waiting since its oldest unheard event; failures in a row up to the first that was not", () => {
  const db = openAgentServiceStore(
    join(mkdtempSync(join(tmpdir(), "life-health-")), "d.sqlite")
  );
  const at = (h: number) => `2026-11-22T0${h}:00:00.000Z`;
  for (const [id, closed] of [
    ["asg_open", null],
    ["asg_closed", at(1)],
  ] as const) {
    seeding(db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by, notes_path, wait_until, closed_at) values (?, 'agt_a', ?, 'owner', '', ?, ?)",
      [id, at(1), at(1), closed]
    );
  }
  const event = (s: string, id: string, h: number, isHanded = false) => {
    seeding(db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, 'message.received', '{}', ?)",
      [s, id, at(h)]
    );
    if (isHanded) {
      seeding(db).run(
        "insert into turn (id, agent_id, assignment_id, cause, started_at) values (-1, 'agt_a', ?1, 'event', ?2)",
        [s, at(h)]
      );
      seeding(db).run(
        "insert into turn_input values (-1, 'event', ?1, ?2, ?2)",
        [`${id}@${at(h)}`, at(h)]
      );
    }
  };
  expect(waitingSinceOf(db, "agt_a")).toBeNull();
  event("asg_closed", "e1", 1);
  event("asg_open", "e2", 2, true);
  event("asg_open", "e3", 3);
  event("asg_open", "e4", 4);
  expect(waitingSinceOf(db, "agt_a")).toBe(at(3));
  const turn = (outcome: string) =>
    seeding(db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, ended_at, outcome) values ('agt_a', 'asg_open', 'event', ?, ?, ?)",
      [at(5), at(5), outcome]
    );
  turn("failed");
  turn("waited");
  expect(failedInARowOf(db, "agt_a")).toBe(0);
  turn("failed");
  turn("failed");
  expect(failedInARowOf(db, "agt_a")).toBe(2);
  // A spend-only turn (his run on his Mac) is no run of the agent service's: the streak, the agent's last turn and the
  // assignment's last turns read past it; spending still counts it.
  recordSpendTurn(
    db,
    { effort: null, id: "agt_a", model: null, runtime: "pi", session: "s1" },
    {
      contextFirst: null,
      contextLast: null,
      tokensCached: 0,
      tokensIn: 10,
      tokensOut: 1,
    }
  );
  expect(failedInARowOf(db, "agt_a")).toBe(2);
  expect(latestTurnOfAgent(db, "agt_a")?.outcome).toBe("failed");
  expect(lastTurns(db, "asg_open").map((t) => t.cause)).not.toContain(
    CONTINUED_ON_MAC
  );
  expect(tokensSince(db, at(0)).map((t) => t.tokens_in)).toContain(10);
});
