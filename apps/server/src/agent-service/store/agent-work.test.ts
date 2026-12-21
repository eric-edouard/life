import { Database } from "bun:sqlite";
import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import { join } from "node:path";

import { clock, HOUR, MIN } from "../../core/clock";
import { agentWorkOf } from "../../host/agents/agent-work";
import { register } from "../assignments/assignment-writes";
import { asgOf, seeding, setup } from "../test-support/test-agent-service";
import { openAgentServiceStore, writing } from "./agent-service-writes";
import { recordTurnPlan, recordTurnPlanAtOnce } from "./turn-writes";

// The phone's overview of agents' work (glossary, "agent work overview"), over made-up agents and turns.

afterEach(() => setSystemTime());

const iso = (ms: number) => new Date(ms).toISOString();

it("lists each worker's open turn with its task list's progress and running step, never the main session's; a later turn starts with no steps; finished turns stay ten minutes", () => {
  const t = setup();
  const db = t.agentService.db;
  const worker = register(t.agentService, {
    brief: "Test: tidy the made-up recipe folder",
    folder: t.dir,
    runtime: "fake",
  });
  const main = register(t.agentService, {
    brief: "Test: the main session",
    folder: t.dir,
    runtime: "fake",
  });
  seeding(db).run("update agent set role = 'main' where id = ?", [main]);
  const now = clock().getTime();
  const open = (agent: string, at: number, begun: boolean) =>
    Number(
      seeding(db).run(
        "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values (?, ?, 'event', ?, ?)",
        [agent, asgOf(t.agentService, agent), iso(at), begun ? iso(at) : null]
      ).lastInsertRowid
    );
  open(main, now - MIN, true);
  const first = open(worker, now - 5 * MIN, true);
  recordTurnPlanAtOnce(db, worker, "Recipe index");
  expect(agentWorkOf(db, now).running[0]).toMatchObject({
    doing: "Recipe index",
    steps: null,
  });
  writing(db, () =>
    recordTurnPlan(
      db,
      worker,
      [
        { status: "completed", text: "Read the folder" },
        { status: "running", text: "Sort the 2023 recipes" },
        { status: "pending", text: "Write the index" },
      ],
      iso(now)
    )
  );
  // The main session's plan, were it to write one, never shows: only workers.
  writing(db, () =>
    recordTurnPlan(db, main, [{ status: "running", text: "x" }], iso(now))
  );

  recordTurnPlanAtOnce(db, worker, "Too late");
  const before = agentWorkOf(db, now);
  expect(before.running).toHaveLength(1);
  expect(before.running[0]).toMatchObject({
    doing: "Sort the 2023 recipes",
    isSilent: false,
    isStarting: false,
    // No T3 catalog read yet: the instance's id, no driver for a mark.
    runsOn: { driver: null, label: "fake", model: null },
    steps: { done: 1, total: 3 },
    title: "Test: tidy the made-up recipe folder",
    turn: first,
  });

  // The turn ends; a later turn on the same agent starts with no task list of its own.
  seeding(db).run(
    "update turn set ended_at = ?, outcome = 'done' where id = ?",
    [iso(now), first]
  );
  const second = open(worker, now, false);
  const after = agentWorkOf(db, now);
  expect(after.running).toEqual<unknown[]>([
    expect.objectContaining({ isStarting: true, steps: null, turn: second }),
  ]);
  expect(after.finished).toEqual<unknown[]>([
    expect.objectContaining({
      endedAt: iso(now),
      outcome: "done",
      steps: { done: 1, total: 3 },
      turn: first,
    }),
  ]);

  // Past ten minutes it leaves; an hour with no call marks the open one silent.
  expect(agentWorkOf(db, now + 11 * MIN).finished).toEqual([]);
  expect(agentWorkOf(db, now + 2 * HOUR).running[0]?.isSilent).toBe(true);
});

it("a task list update never waits for a busy store: it throws at once and the next update writes", () => {
  const t = setup();
  const db = t.agentService.db;
  const worker = register(t.agentService, {
    brief: "Test: sort the made-up receipts",
    folder: t.dir,
    runtime: "fake",
  });
  seeding(db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values (?, ?, 'event', ?, ?)",
    [worker, asgOf(t.agentService, worker), iso(Date.now()), iso(Date.now())]
  );
  const path = join(t.dir, "agent-service.sqlite");
  const holder = new Database(path);
  const own = openAgentServiceStore(path);
  const steps = [{ status: "running" as const, text: "Open the receipts" }];
  try {
    holder.run("begin immediate");
    const started = performance.now();
    expect(() => recordTurnPlanAtOnce(own, worker, steps)).toThrow();
    expect(performance.now() - started).toBeLessThan(500);
    holder.run("commit");
    recordTurnPlanAtOnce(own, worker, steps);
    expect(agentWorkOf(db, Date.now()).running[0]?.doing).toBe(
      "Open the receipts"
    );
  } finally {
    own.close();
    holder.close();
  }
});
