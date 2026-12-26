import { Database } from "bun:sqlite";
import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import { join } from "node:path";

import { clock, HOUR, MIN } from "../../core/clock";
import { agentWorkOf, phoneAgentWorkOf } from "../../host/agents/agent-work";
import { register } from "../assignments/assignment-writes";
import { delegatedTasksOf } from "../runtimes/t3/t3-delegated-tasks";
import { t3EventOf } from "../runtimes/t3/t3-wire";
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
  const reminder = register(t.agentService, {
    brief: "Private instructions",
    folder: t.dir,
    runtime: "fake",
  });
  seeding(db).run("update agent set role = 'reminders' where id = ?", [
    reminder,
  ]);
  open(reminder, now - MIN, true);
  expect(phoneAgentWorkOf(db, now).running.map((row) => row.title)).toEqual([
    "Checking reminders",
  ]);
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

it("the phone counts actual child tasks, even without a child thread, only during their owning turn", () => {
  const t = setup();
  const db = t.agentService.db;
  const worker = register(t.agentService, {
    brief: "Sort receipts",
    folder: t.dir,
    runtime: "fake",
  });
  const now = clock().getTime();
  const turnId = Number(
    seeding(db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'event', ?)",
      [worker, asgOf(t.agentService, worker), iso(now)]
    ).lastInsertRowid
  );
  const noop = () => undefined;
  const tasks = delegatedTasksOf({
    changed: noop,
    client: { follow: () => noop },
    heard: noop,
    linked: noop,
    toolStarted: noop,
    turnId,
    usdOf: () => 0,
  });
  const hear = tasks.follow("root", (id) => id === "run");
  const row = (id: string, status: string, runId = "run") => ({
    childThreadId: id === "native" ? null : id,
    id,
    runId,
    status,
    origin: id === "native" ? "provider_native" : "app_owned",
    prompt: "private input",
    title: "private title",
    progress: "private progress",
    startedAt: id === "early" ? iso(now - MIN) : null,
    driver: "codex",
  });
  let sequence = 0;
  const emit = (payload: ReturnType<typeof row>) =>
    hear({
      kind: "event",
      sequence: ++sequence,
      event: t3EventOf({ type: "subagent.updated", payload }),
    });
  const phone = () => phoneAgentWorkOf(db, now).running;
  try {
    emit(row("old", "running", "previous"));
    emit(row("native", "running"));
    emit(row("child", "pending"));
    const first = phone();
    expect(first).toHaveLength(3);
    expect(new Set(first.map((w) => w.turn)).size).toBe(3);
    const child = first[2];
    if (child === undefined) {
      throw new Error("expected pending child work item");
    }
    expect(child).toMatchObject({
      isStarting: true,
      matter: null,
      since: iso(now),
    });
    expect(JSON.stringify(first)).not.toContain("private");
    expect(agentWorkOf(db, now).running).toHaveLength(1);
    emit(row("early", "running"));
    expect(phone()[0]?.since).toBe(iso(now - MIN));
    emit(row("early", "completed"));
    emit(row("child", "running"));
    emit(row("native", "idle"));
    expect(phone().map((w) => w.turn)).toEqual([turnId, child.turn]);
    emit(row("child", "completed"));
    expect(phone()).toHaveLength(1);
    emit(row("native", "running"));
    seeding(db).run("update turn set ended_at = ? where id = ?", [
      iso(now),
      turnId,
    ]);
    expect(phone()).toEqual([]);
  } finally {
    tasks.close();
  }
});

it("never leaks standing worker system prompt as a turn title when no matter, said, or doing exists", () => {
  const t = setup();
  const db = t.agentService.db;
  const worker = register(t.agentService, {
    brief:
      "You are one of Owner's agents: you take Owner's asks of Life and what is new for Owner.",
    folder: t.dir,
    runtime: "fake",
  });
  const now = clock().getTime();
  seeding(db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values (?, ?, 'event', ?, ?)",
    [worker, asgOf(t.agentService, worker), iso(now - MIN), iso(now - MIN)]
  );
  expect(agentWorkOf(db, now).running[0]?.title).toBe("Worker");
});
