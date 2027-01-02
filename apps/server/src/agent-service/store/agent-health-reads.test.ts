import { describe, expect, test as it, onTestFinished } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  failedInARowOf,
  latestTurnOfAgent,
  waitingSinceOf,
} from "../../agent-service-reads/agent-reads";
import { COMPACTION } from "../../agent-service-reads/agent-service-read";
import { tokensSince } from "../../agent-service-reads/agent-service-turn-reads";
import { lastTurns } from "../../agent-service-reads/turn-event-reads";
import {
  MESSAGE_RECEIVED,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_WITHDRAWN,
} from "../../events/events";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { seeding } from "../test-support/test-agent-service";
import { openAgentServiceStore } from "./agent-service-writes";
import { claimTurn, endSpendOnlyTurn } from "./turn-writes";

const H1 = "2026-11-22T01:00:00.000Z";
const H2 = "2026-11-22T02:00:00.000Z";
const H3 = "2026-11-22T03:00:00.000Z";
const H4 = "2026-11-22T04:00:00.000Z";
const H5 = "2026-11-22T05:00:00.000Z";
const H9 = "2026-11-22T09:00:00.000Z";

const seedClosedAndHeldMatters = (
  closedMatter: string,
  heldMatter: string
): void => {
  for (const id of [closedMatter, heldMatter]) {
    appendMatterEvent({
      at: H1,
      by: "owner",
      goal: `Made-up goal ${id}`,
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at: H1, ref: `msg:whatsapp|${id}` },
      projects: [],
    });
  }
  appendMatterEvent({
    at: H2,
    by: "code",
    ending: "done",
    kind: "closed",
    matterId: closedMatter,
    refs: [{ at: H2, ref: `msg:whatsapp|${closedMatter}-done` }],
  });
  appendMatterEvent({
    action: "take",
    at: H2,
    by: "owner",
    kind: "control",
    matterId: heldMatter,
  });
};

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
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, closed_at) values (?, 'agt_a', ?, 'owner', ?, ?)",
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
  // A stored spend-only turn (a compaction, recorded until 17 Dec 2026) is no run of the agent service's: the streak,
  // the agent's last turn and the assignment's last turns read past it; spending still counts it.
  const stored = claimTurn(db, {
    agentId: "agt_a",
    assignmentId: "asg_open",
    cause: COMPACTION,
    model: "pi:made-up",
    move: null,
    session: "s1",
    startedAt: at(6),
  });
  endSpendOnlyTurn(db, stored, at(6), {
    contextFirst: null,
    contextLast: null,
    tokensCached: 0,
    tokensIn: 10,
    tokensOut: 1,
  });
  expect(failedInARowOf(db, "agt_a")).toBe(2);
  expect(latestTurnOfAgent(db, "agt_a")?.outcome).toBe("failed");
  expect(lastTurns(db, "asg_open").map((t) => t.cause)).not.toContain(
    COMPACTION
  );
  expect(tokensSince(db, at(0)).map((t) => t.tokens_in)).toContain(10);
});

describe("waitingSinceOf wake eligibility", () => {
  it("skips closed matters, uncommitted moves, and non-owner events on held matters while still reporting his own answer on a held matter", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-health-"));
    onTestFinished(async () => {
      await rm(MATTER_LOG, { force: true });
      await rm(dir, { force: true, recursive: true });
    });
    const db = openAgentServiceStore(join(dir, "d.sqlite"));
    const closedMatter = "matter_00000000a001";
    const heldMatter = "matter_00000000a002";
    seedClosedAndHeldMatters(closedMatter, heldMatter);
    seeding(db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by, matter_id) values ('asg_closed_matter', 'agt_b', ?, 'agent_service', ?), ('asg_held_matter', 'agt_b', ?, 'agent_service', ?)",
      [H1, closedMatter, H1, heldMatter]
    );
    seeding(db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_moving', 'agt_b', ?, 'owner', ?)",
      [H1, H9]
    );
    seeding(db).run(
      "insert into agent_change (ask, agent_id, applied_at) values ('mov_pending', 'agt_b', ?)",
      [H1]
    );
    seeding(db).run(
      "insert into move (ask, agent_id, assignment_id, asked_at) values ('mov_pending', 'agt_b', 'asg_moving', ?)",
      [H1]
    );
    seeding(db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_closed_matter', 'ev_c1', ?, '{}', ?), ('asg_held_matter', 'ev_h1', ?, '{}', ?), ('asg_held_matter', 'ev_h2', ?, '{}', ?), ('asg_moving', 'ev_m1', ?, '{}', ?)",
      [
        OWNER_REQUEST_WITHDRAWN,
        H2,
        OWNER_REQUEST_WITHDRAWN,
        H3,
        MESSAGE_RECEIVED,
        H4,
        MESSAGE_RECEIVED,
        H2,
      ]
    );
    expect(waitingSinceOf(db, "agt_b")).toBeNull();

    seeding(db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_held_matter', 'ev_h3', ?, ?, ?)",
      [OWNER_REQUEST_ANSWERED, JSON.stringify({ answer: { at: H5 } }), H5]
    );
    expect(waitingSinceOf(db, "agt_b")).toBe(H5);
  });
});
