import {
  afterEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import {
  MAIN_ASK,
  SPENDING_STOP,
} from "../../agent-service-reads/turn-event-reads";
import { clock, MIN } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { OWNER_REQUEST_ANSWERED } from "../../events/events";
import { register } from "../assignments/assignment-writes";
import { repointAssignmentToMatter } from "../store/agent-session-writes";
import {
  advance,
  on,
  seeding,
  setup,
  setupWorker,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import * as spendingStop from "./spending-stop";

let restoreSpendingSpy: (() => void) | undefined;

afterEach(() => {
  restoreSpendingSpy?.();
  restoreSpendingSpy = undefined;
  setSystemTime();
  setSettings({ budget: null, agentService: null });
});

it("his own ask never stops nor counts toward the stop; the main session's background turn stops, saying used, not billed", () => {
  const { agentService } = setup();
  // A stop of 2.00: 2% of 100.
  setSettings({ budget: { monthlyUsd: 100 } });
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const s = on(agentService, agent);
  const at = clock().toISOString();
  const turn = (
    cause: string,
    ended: string | null = null,
    cost: number | null = null
  ) =>
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        agent,
        s.id,
        cause,
        at,
        at,
        ended,
        typeof ended === "string" && ended !== "" ? "ok" : null,
        cost,
      ]
    );
  // His asks and his question cost 5.00, past the stop: they count for nothing.
  turn(MAIN_ASK, at, 4);
  turn("main_question", at, 1);
  turn(MAIN_ASK);
  expect(spendingStop.spendingStopInTurn(agentService, agent, 3)).toBeNull();
  seeding(agentService.db).run(
    "update turn set ended_at = ? where ended_at is null",
    [at]
  );
  turn("event");
  expect(spendingStop.spendingStopInTurn(agentService, agent, 1)).toBeNull();
  expect(spendingStop.spendingStopInTurn(agentService, agent, 2.5)).toContain(
    "This work has used 2.50 dollars"
  );
});

const seedFailedTurn = (
  agentService: ReturnType<typeof setup>["agentService"],
  agent: string
): void => {
  const s = on(agentService, agent);
  const at = clock().toISOString();
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome, cost_usd) values (?, ?, 'first', ?, ?, ?, 'failed', 2.5)",
    [agent, s.id, at, at, at]
  );
};

// Runs `fn` as wake() finishes reading spendingGateOf(), after wake()'s first dueOf() read and before canClaim().
const duringSpendingRead = (fn: () => void): void => {
  const original = spendingStop.spendingGateOf;
  restoreSpendingSpy?.();
  const spy = spyOn(spendingStop, "spendingGateOf").mockImplementationOnce(
    (...args) => {
      restore();
      const gate = original(...args);
      fn();
      return gate;
    }
  );
  const restore = () => {
    spy.mockRestore();
    if (restoreSpendingSpy === restore) {
      restoreSpendingSpy = undefined;
    }
  };
  restoreSpendingSpy = restore;
};

it("a spending cap set while the tick asks a runtime stops the wake it was about to launch (#1590)", async () => {
  const { agent, agentService } = setupWorker();
  seedFailedTurn(agentService, agent);
  advance(10 * MIN);
  // The monthly amount is set between the tick's listing and its launch.
  const { fake } = agentService.runtimes;
  if (fake) {
    const originalBlock = fake.block;
    fake.block = () => {
      fake.block = originalBlock;
      setSettings({ budget: { monthlyUsd: 100 } });
      return Promise.resolve(undefined);
    };
  }
  await wakeDue(agentService);
  expect(openTurn(agentService.db, agent)?.cause).toBe(SPENDING_STOP);
});

// stop-loses-to-answer (life#2681): his answer arriving while the stop is read wins the claim; no spending-stop turn
// starts in its place, and the answer wakes it on the next tick.
it("stop-loses-to-answer: his answer arriving while the spending stop is read takes the turn from the stop", async () => {
  const { agentService, queue } = setup();
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  seedFailedTurn(agentService, agent);
  setSettings({ budget: { monthlyUsd: 100 } });
  advance(10 * MIN);
  duringSpendingRead(() => {
    queue(agent, "dec_1.answered", OWNER_REQUEST_ANSWERED);
  });
  await wakeDue(agentService);
  expect(openTurn(agentService.db, agent)).toBeNull();
  await wakeDue(agentService);
  // His answer is never stopped: the turn after the failed one starts, not a stop.
  expect(openTurn(agentService.db, agent)?.cause).toBe("retry");
});

describe("spending at claim", () => {
  it("agent-service-turn-matter: a switch after the spending read cancels the stale claim", async () => {
    const { agentService } = setup();
    const agent = register(agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    duringSpendingRead(() =>
      repointAssignmentToMatter(
        agentService.db,
        on(agentService, agent).id,
        "matter_000000000002"
      )
    );
    await wakeDue(agentService);
    expect(openTurn(agentService.db, agent)).toBeNull();
    await wakeDue(agentService);
    expect(openTurn(agentService.db, agent)?.matter_id).toBe(
      "matter_000000000002"
    );
  });
});
