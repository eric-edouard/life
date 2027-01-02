import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentOf,
  currentAssignmentOf,
  heldByAgents,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { holderOfMatter } from "../../agent-service-reads/move-read";
import { clock, DAY, HOUR, iso, MIN } from "../../core/clock";
import { isHeldOf } from "../../memory/matters/held-matters";
import { tick } from "../agent-service-cycle";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import {
  endAssignment,
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import {
  BEGIN_WITHIN_MS,
  DEFAULT_SETTLE_MS,
  nextWakeOf,
} from "../contracts/wake-rule";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  advance,
  ahead,
  flush,
  on,
  seeding,
  setup,
  started,
} from "../test-support/test-agent-service";
import { wakeDue } from "./wake-due";

/** Whether the hold rule holds matter `id`, whose newest step is at `at` (the start of time by default). */
const holds = (agentService: AgentService, id: string, at = "") =>
  Boolean(isHeldOf(heldByAgents(agentService.db))({ id, steps: [{ at }] }));

test("a turn that ends before its runtime's send returns is closed, and the next deadline still fires", async () => {
  const { agentService, end, fake, turns, waiting } = setup();
  const id = await waiting();
  fake.duringSend = async () => {
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [],
      reason: "r",
      until: ahead(HOUR),
    });
    await end(id);
  };
  advance(HOUR);
  await wakeDue(agentService);
  fake.duringSend = undefined;
  expect(openTurn(agentService.db, id)).toBeNull();
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: "waited" });
  advance(HOUR);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: null });
});

test("agents whose T3 sessions already have an active turn take no place among a tick's 3 starts", async () => {
  const { agentService, fake, waiting } = setup();
  const busy = [await waiting(HOUR), await waiting(HOUR), await waiting(HOUR)];
  const id = await waiting(2 * HOUR);
  for (const b of busy) {
    const s = fake.sessions.get(agentOf(agentService.db, b)?.session ?? "");
    if (s) {
      s.running = true;
    }
  }
  advance(3 * HOUR);
  await wakeDue(agentService);
  expect(openTurn(agentService.db, id)).not.toBeNull();
});

test("with `agentService` unset, the agent service helper runs nothing: no lock, no store", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-agent-service-off-"));
  try {
    const run = Bun.spawnSync(
      ["bun", join(import.meta.dir, "..", "life-entry.ts"), "agent-service"],
      {
        env: {
          ...process.env,
          LIFE_OWNER_DATA_DIR: dir,
          LIFE_STATE_DIR: dir,
          NODE_ENV: "",
        },
      }
    );
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).toContain("Run agents is off");
    expect(existsSync(join(dir, "agent-service"))).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

// A first turn that never begins: the agent is ended, not retried (his yes of 18 Nov 2026).

test("a run reporting begun writes the turn's begun_at once", async () => {
  const { agentService, fake } = setup();
  fake.holdBegun();
  const id = await started(agentService, "matter_b001");
  const ref = agentOf(agentService.db, id)?.session ?? "";
  expect(openTurn(agentService.db, id)?.begun_at).toBeNull();
  fake.begin(ref);
  await flush();
  expect(openTurn(agentService.db, id)?.begun_at).toBe(clock().toISOString());
});

test("a runtime that cannot start ends a new agent, not started, and frees its matter", async () => {
  const { agentService, fake, turns } = setup();
  fake.isFailing = true;
  const id = await started(agentService, "matter_b002");
  expect(agentOf(agentService.db, id)?.status).toBe("ended");
  expect(currentAssignmentOf(agentService.db, id)).toMatchObject({
    outcome: null,
    why_not_started: "cannot start",
  });
  expect(holderOfMatter(agentService.db, "matter_b002")).toBeNull();
  // Not held for the open requests either: his step's card offers a Start again.
  expect(holds(agentService, "matter_b002")).toBe(false);
  expect(turns(id)).toEqual([{ cause: "deadline", outcome: "failed" }]);
});

test("a first turn whose run ends before it began ends its agent; one that had begun is retried", async () => {
  const { agentService, fake, turns } = setup();
  fake.holdBegun();
  const lost = await started(agentService, "matter_b003");
  fake.exit(agentOf(agentService.db, lost)?.session ?? "", false);
  await flush();
  expect(agentOf(agentService.db, lost)?.status).toBe("ended");
  expect(currentAssignmentOf(agentService.db, lost)?.why_not_started).toBe(
    "its first turn ended before it began"
  );

  const begun = await started(agentService, "matter_b004");
  const ref = agentOf(agentService.db, begun)?.session ?? "";
  fake.begin(ref);
  await flush();
  fake.exit(ref, false);
  await flush();
  expect(agentOf(agentService.db, begun)?.status).toBe("active");
  expect(turns(begun)).toEqual([{ cause: "deadline", outcome: "failed" }]);
});

test("a restart never ends an agent whose first turn had begun, and ends one whose first turn had not", async () => {
  const { agentService, fake, path } = setup();
  fake.holdBegun();
  const never = await started(agentService, "matter_b005");
  const did = await started(agentService, "matter_b006");
  fake.begin(agentOf(agentService.db, did)?.session ?? "");
  await flush();
  fake.sessions.clear();
  const again: AgentService = {
    ...agentService,
    db: openAgentServiceStore(path),
  };
  await endLostTurns(again);
  expect(agentOf(again.db, never)?.status).toBe("ended");
  expect(agentOf(again.db, did)?.status).toBe("active");
});

test("a first turn that began in the instant its run failed is retried, not ended as not started", async () => {
  const { agentService, fake, turns } = setup();
  fake.holdBegun();
  const id = await started(agentService, "matter_b007");
  const ref = agentOf(agentService.db, id)?.session ?? "";
  // It exits failed and `begun` settles right after `ended`.
  fake.exit(ref, false, { isBegunLate: true });
  await flush();
  expect(agentOf(agentService.db, id)?.status).toBe("active");
  expect(turns(id)).toEqual([{ cause: "deadline", outcome: "failed" }]);
});

test("a runtime that can't say a lost turn's state leaves it alone this poll: never marked begun, never ended", async () => {
  const { agentService, fake, path } = setup();
  fake.holdBegun();
  const id = await started(agentService, "matter_b009");
  const again: AgentService = {
    ...agentService,
    db: openAgentServiceStore(path),
    runtimes: {
      fake: {
        ...fake.runtime,
        state: () => Promise.reject(new Error("pgrep: no answer")),
      },
    },
  };
  await endLostTurns(again);
  expect(openTurn(again.db, id)).toMatchObject({
    begun_at: null,
    ended_at: null,
  });
});

test("a first turn not begun within its runtime's limit ends its agent not started, its run stopped and its matter freed; a later one is retried", async () => {
  const { agentService, fake, turns, waiting } = setup();
  const later = await waiting();
  fake.holdBegun();
  const id = await started(agentService, "matter_b010");
  const ref = agentOf(agentService.db, id)?.session ?? "";
  advance(BEGIN_WITHIN_MS - MIN);
  await tick(agentService, false);
  expect(agentOf(agentService.db, id)?.status).toBe("active");
  advance(2 * MIN);
  await tick(agentService, false);
  expect(agentOf(agentService.db, id)?.status).toBe("ended");
  expect(currentAssignmentOf(agentService.db, id)?.why_not_started).toBe(
    "it did not begin within 5 minutes"
  );
  expect(fake.stopped).toEqual([ref]);
  expect(holderOfMatter(agentService.db, "matter_b010")).toBeNull();
  expect(holds(agentService, "matter_b010")).toBe(false);
  // An agent that had begun before: its turn that never begins fails and is retried; it stays active.
  advance(HOUR);
  await wakeDue(agentService);
  advance(BEGIN_WITHIN_MS + MIN);
  await tick(agentService, false);
  expect(agentOf(agentService.db, later)?.status).toBe("active");
  expect(turns(later).at(-1)).toEqual({ cause: "deadline", outcome: "failed" });
});

test("an agent that finished in its own words, even 'not started: …', keeps its matter: only the agent service's field frees it", async () => {
  const { agentService } = setup();
  const id = await started(agentService, "matter_b011");
  await endAssignment(
    agentService,
    on(agentService, id),
    "not started: the client never replied"
  );
  expect(currentAssignmentOf(agentService.db, id)?.why_not_started).toBeNull();
  expect(holds(agentService, "matter_b011")).toBe(true);
});

test("an agent that finished holds its step until its matter has a newer step, however long ago it ended", async () => {
  const { agentService } = setup();
  const id = await started(agentService, "matter_b012");
  await endAssignment(agentService, on(agentService, id), "done");
  advance(8 * DAY);
  expect(holds(agentService, "matter_b012")).toBe(true);
  expect(holds(agentService, "matter_b012", clock().toISOString())).toBe(false);
});

test("an agent that finished while another's wake was launching gets no turn: each is read again as its turn is written", async () => {
  const { agentService, fake, turns, waiting } = setup();
  const first = await waiting();
  const second = await waiting();
  advance(HOUR + MIN);
  let isFinished = false;
  fake.duringSend = async () => {
    if (!isFinished) {
      isFinished = true;
      await endAssignment(
        agentService,
        on(agentService, second),
        "finished before launch"
      );
    }
  };
  await wakeDue(agentService);
  expect(turns(first)).toHaveLength(2);
  expect(turns(second)).toHaveLength(1);
});

test("an agent he stopped mid-turn gets no reminder when that turn ends without set_assignment_wake_conditions", async () => {
  const { agentService, end, fake, turns, waiting } = setup();
  const id = await waiting();
  advance(HOUR + MIN);
  await wakeDue(agentService);
  const said = fake.said.length;
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [id]
  );
  await end(id);
  expect(fake.said).toHaveLength(said);
  expect(turns(id).at(-1)?.outcome).toBe("default_wait");
});

test("a run launched whose session write fails is still watched: its turn is not failed, and ends when the run does", async () => {
  const { agentService, fake, turns } = setup();
  const run = agentService.db.run.bind(agentService.db);
  const failing = spyOn(agentService.db, "run").mockImplementation(
    (sql: string, ...rest: never[]) => {
      if (sql.startsWith("insert into session")) {
        throw new Error("database is locked");
      }
      return run(sql, ...rest);
    }
  );
  fake.holdBegun();
  const id = await started(agentService, "matter_b013");
  failing.mockRestore();
  expect(agentOf(agentService.db, id)?.status).toBe("active");
  const [ref] = [...fake.sessions.keys()];
  fake.begin(ref ?? "");
  fake.exit(ref ?? "", true);
  await flush();
  expect(turns(id)).toEqual([{ cause: "deadline", outcome: "default_wait" }]);
});

test("a lost turn's run records are forgotten when it is ended", async () => {
  const { agentService, fake, path, waiting } = setup();
  const id = await waiting();
  advance(HOUR + MIN);
  await wakeDue(agentService);
  const ref = agentOf(agentService.db, id)?.session ?? "";
  fake.sessions.clear();
  await endLostTurns({ ...agentService, db: openAgentServiceStore(path) });
  expect(fake.stopped).toEqual([ref]);
});

test("a new agent's first turn ranks with his answers, ahead of older deadlines, within a tick's 3 starts", async () => {
  const { agentService, turns, waiting } = setup();
  for (let i = 0; i < 3; i += 1) {
    await waiting();
  }
  advance(2 * HOUR);
  const id = register(agentService, {
    brief: "Test brief: a new start",
    folder: tmpdir(),
    runtime: "fake",
  });
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(1);
});

test("an event wakes once its events stop coming for his settle (60 s by default), at most 10 after the first, and 10 after the last turn", () => {
  // A burst of made-up messages: the agent drafts once it is in, not on its first line (withdrawn cards, 21 Nov 2026).
  const t0 = Date.parse("2026-11-20T10:00:00Z");
  const s = { opened_at: iso(t0 - DAY), wait_until: iso(t0 + DAY) };
  const message = (after: number) => ({
    event_id: `evt_${after}`,
    name: "message.received",
    payload: "{}",
    received_at: iso(t0 + after),
  });
  const ended = (before: number) => [
    {
      agent_id: "agt_test",
      assignment_id: "asg_test",
      begun_at: iso(t0 - before),
      cause: "event",
      context_used: null,
      ended_at: iso(t0 - before),
      heard_at: null,
      id: 1,
      matter_id: null,
      model: null,
      move: null,
      outcome: "waited",
      reminded_at: null,
      session: null,
      started_at: iso(t0 - before),
    },
  ];
  const dueAt = (turns: ReturnType<typeof ended>, ...afters: number[]) =>
    nextWakeOf(s, turns, afters.map(message))?.at;
  expect(dueAt([], 0)).toBe(t0 + DEFAULT_SETTLE_MS);
  expect(dueAt([], 0, 3 * MIN)).toBe(t0 + 4 * MIN);
  expect(dueAt([], 0, 4 * MIN, 9.5 * MIN)).toBe(t0 + 10 * MIN);
  expect(dueAt(ended(2 * MIN), 0)).toBe(t0 + 8 * MIN);
});
