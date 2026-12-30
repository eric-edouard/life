import { expect, test } from "bun:test";
import { join } from "node:path";

import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { readCannotRun } from "../../agent-service-reads/cannot-run";
import {
  latestMoveOf,
  runtimeBlocksOf,
} from "../../agent-service-reads/move-read";
import { threadEntriesAskedIn } from "../../agent-service-reads/thread-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import type { PrePromptRefusal } from "../../core/pre-prompt-refusal";
import { setSettings } from "../../core/settings";
import { agentsNow } from "../../host/agents/agents-now";
import {
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import type { Runtime } from "../contracts/contract";
import { NothingToRun, PrePromptCancelled } from "../contracts/contract";
import { advanceReassignmentsAndRuntimeSwitches } from "../moves/agent-moves";
import type { AgentService } from "../store/agent-service-writes";
import { readUnsentThreadPushes } from "../store/thread-push-queue";
import { holding, MATTER, move, STEP } from "../test-support/held-matter";
import {
  advance,
  ahead,
  ANA,
  flush,
  on,
  seeding,
  setup,
  toDo,
  withBook,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { endTurnsCutByRestart } from "./recover-agent-turns";

// He is told once, with why, when an agent's move fails or it can't run (28 Dec 2026: an agent whose folder was gone
// was refused 273,000 starts in two days, and its switch rolled back, in silence). Made-up agents and matters.

const T3_REFUSAL = "the embedded T3 server refused the turn: no such root";

/** `runtime` refuses every start and resume while `refusal()` says so: `{}` unclassified, as T3 did for a missing folder. */
function refusing(
  runtime: Pick<Runtime, "send" | "start">,
  refusal: () => { refusal?: PrePromptRefusal } | undefined
) {
  const send = runtime.send.bind(runtime);
  const start = runtime.start.bind(runtime);
  let tries = 0;
  const check = () => {
    const r = refusal();
    if (r) {
      tries += 1;
      throw new PrePromptCancelled(T3_REFUSAL, r.refusal);
    }
  };
  runtime.start = async (...args) => {
    check();
    return await start(...args);
  };
  runtime.send = async (...args) => {
    check();
    return await send(...args);
  };
  return () => tries;
}

const toldIn = ({ db }: AgentService) =>
  threadEntriesAskedIn(db, "", "9999").flatMap((e) =>
    e.words === null && e.answer !== null ? [e.answer] : []
  );

const goneFolder = (s: AgentService, id: string, dir: string) =>
  seeding(s.db).run("update agent set folder = ? where id = ?", [
    join(dir, "gone"),
    id,
  ]);

const ticks = async (s: AgentService, minutes: number) => {
  for (let i = 0; i < minutes; i += 1) {
    await advanceReassignmentsAndRuntimeSwitches(s);
    await wakeDue(s);
    advance(MIN);
  }
};

const healthOf = (s: AgentService, id: string) =>
  agentsNow(s.db, clock().getTime()).find((a) => a.id === id)?.health;

const waitOnAna = async (s: AgentService, id: string, ms = MIN) => {
  await setAssignmentWakeConditions(s, on(s, id), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(ms),
  });
};

const named = (s: AgentService, id: string, name: string) =>
  seeding(s.db).run("update agent set name = ? where id = ?", [name, id]);

test("a switch whose starts are all refused rolls back within half an hour and says so once, with why, in requests-only mode too", async () => {
  for (const isRequestsOnly of [true, false]) {
    const { agentService, dir, fake, old, other } = await holding();
    named(agentService, old, "House");
    goneFolder(agentService, old, dir);
    refusing(other.runtime, () => ({}));
    if (isRequestsOnly) {
      setSettings({ agentService: { requestedWorkSince: ahead(-HOUR) } });
    }
    move(agentService, { agent: old, runtime: "other" });
    await waitOnAna(agentService, old);
    await ticks(agentService, 29);
    expect(toldIn(agentService)).toEqual([]);
    await ticks(agentService, 5);
    expect(agentOf(agentService.db, old)?.runtime).toBe("fake");
    expect(latestMoveOf(agentService.db, { agent: old })?.failed).toBe(
      "not_started"
    );
    expect(toldIn(agentService)).toEqual([
      "“House” couldn’t switch to other, so it stays on fake. Its folder is missing from your computer.",
    ]);
    expect(readUnsentThreadPushes(agentService.db)).toHaveLength(1);
    // Its old AI finds no folder either: he knows why already.
    refusing(fake.runtime, () => ({}));
    await ticks(agentService, 40);
    expect(toldIn(agentService)).toHaveLength(1);
    setSettings({ agentService: {} });
  }
});

test("a matter's move that never starts says where the matter stays", async () => {
  await withBook([toDo(STEP, "I'll fix the boiler")], MATTER, async () => {
    const { agentService, assignment, old, other } = await holding();
    refusing(other.runtime, () => ({
      refusal: { program: "Claude", reason: "signed_out" },
    }));
    move(agentService, { runtime: "other", steps: [STEP] });
    await ticks(agentService, 33);
    expect(assignmentOf(agentService.db, assignment)?.agent_id).toBe(old);
    const told = toldIn(agentService);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(
      "couldn’t move to other, so it stays on fake. Claude is signed out. Sign in again"
    );
  });
});

test("a move whose agent he stopped says nothing", async () => {
  const { agentService, old } = await holding();
  move(agentService, { agent: old, runtime: "other" });
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [old]
  );
  await ticks(agentService, 2);
  expect(latestMoveOf(agentService.db, { agent: old })?.failed).toBe("stopped");
  expect(toldIn(agentService)).toEqual([]);
});

test("a turn a restart cut says nothing: the move goes on", async () => {
  const { agentService, old, other } = await holding();
  move(agentService, { agent: old, runtime: "other" });
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  other.holdBegun();
  await wakeDue(agentService);
  endTurnsCutByRestart(agentService);
  await flush();
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  expect(agentOf(agentService.db, old)?.runtime).toBe("other");
  expect(latestMoveOf(agentService.db, { agent: old })?.failed).toBeNull();
  expect(toldIn(agentService)).toEqual([]);
  // Cut again and again, its half hour still counts from its first try.
  advance(31 * MIN);
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  expect(latestMoveOf(agentService.db, { agent: old })?.failed).toBe(
    "not_started"
  );
  expect(toldIn(agentService)).toHaveLength(1);
});

test("an agent refused every start is told once after ten minutes, retried each minute, read as broken, and told again only after it ran", async () => {
  const t = setup();
  const s = t.agentService;
  const id = await t.waiting(MIN);
  named(s, id, "House");
  goneFolder(s, id, t.dir);
  let isRefused = true;
  const tries = refusing(t.fake.runtime, () => (isRefused ? {} : undefined));
  advance(MIN);
  await ticks(s, 10);
  expect(toldIn(s)).toEqual([]);
  await ticks(s, 1);
  const told = [
    "“House” can’t run right now. Its folder is missing from your computer.",
  ];
  expect(toldIn(s)).toEqual(told);
  expect(readUnsentThreadPushes(s.db)).toMatchObject([{ unsolicited: true }]);
  expect(healthOf(s, id)).toMatchObject({ verdict: "broken" });
  expect(healthOf(s, id)?.why[0]).toBe(
    "It can’t run: Its folder is missing from your computer."
  );
  const before = tries();
  for (let i = 0; i < 100; i += 1) {
    await wakeDue(s);
  }
  expect(tries() - before).toBeLessThanOrEqual(1);
  await ticks(s, 90);
  expect(toldIn(s)).toEqual(told);
  isRefused = false;
  // Backoff after 30+ min is 15 min: advancing 15 min lets the next retry run and clear trouble.
  advance(15 * MIN);
  await ticks(s, 1);
  await waitOnAna(s, id, 5 * MIN);
  await t.end(id);
  expect(readCannotRun(s.db, id)).toBeUndefined();
  expect(healthOf(s, id)?.verdict).not.toBe("broken");
  isRefused = true;
  advance(5 * MIN);
  await ticks(s, 12);
  expect(toldIn(s)).toHaveLength(2);
});

test("two short outages a day apart are never one long one", async () => {
  const t = setup();
  const s = t.agentService;
  const id = await t.waiting(MIN);
  refusing(t.fake.runtime, () => ({}));
  advance(MIN);
  await ticks(s, 3);
  await waitOnAna(s, id, DAY);
  advance(DAY);
  await ticks(s, 3);
  expect(toldIn(s)).toEqual([]);
});

test("a signed-out AI is told once for all its agents, and an agent's own model for itself alone", async () => {
  const t = setup();
  const s = t.agentService;
  const ids = [await t.waiting(10 * MIN), await t.waiting(10 * MIN)];
  let refusal: PrePromptRefusal | undefined = {
    program: "Claude",
    reason: "signed_out",
  };
  refusing(t.fake.runtime, () => (refusal ? { refusal } : undefined));
  advance(10 * MIN);
  await ticks(s, 30);
  expect(toldIn(s)).toEqual([
    "Your agents on fake can’t run right now. Claude is signed out. Sign in again from AI accounts in Life’s menu on your computer.",
  ]);
  refusal = undefined;
  advance(15 * MIN);
  await ticks(s, 2);
  for (const id of ids) {
    await waitOnAna(s, id, 5 * MIN);
    await t.end(id);
  }
  refusal = { model: "Test 1", program: "Claude", reason: "model_unavailable" };
  advance(5 * MIN);
  await ticks(s, 12);
  expect(toldIn(s).slice(1)).toEqual(
    Array.from(
      { length: 2 },
      () =>
        "“Test brief: follow up with Ana” can’t run right now. Claude no longer offers Test 1. Pick another model."
    )
  );
});

test("turns that fail until the retries are spent are told once; one that fails and passes is not", async () => {
  const t = setup();
  const s = t.agentService;
  const id = await t.waiting(MIN);
  advance(MIN);
  await wakeDue(s);
  await t.end(id, true);
  advance(5 * MIN);
  await wakeDue(s);
  await waitOnAna(s, id, 5 * MIN);
  await t.end(id);
  expect(toldIn(s)).toEqual([]);
  t.fake.isFailing = true;
  advance(5 * MIN);
  await ticks(s, 60);
  expect(toldIn(s)).toEqual([
    "“Test brief: follow up with Ana” can’t run right now. Something went wrong on your computer before it could start.",
  ]);
});

test("a start cancelled because nothing was left to run is no trouble of its agent's", async () => {
  const t = setup();
  const s = t.agentService;
  const id = await t.waiting(MIN);
  const nothing = () =>
    Promise.reject(new NothingToRun("the reminder is gone"));
  t.fake.runtime.start = nothing;
  t.fake.runtime.send = nothing;
  advance(MIN);
  await ticks(s, 15);
  expect(readCannotRun(s.db, id)).toBeUndefined();
  expect(toldIn(s)).toEqual([]);
});

test("an agent he stopped is never told of", async () => {
  const t = setup();
  const s = t.agentService;
  const id = register(s, { brief: "Demo", folder: t.dir, runtime: "fake" });
  refusing(t.fake.runtime, () => ({}));
  await ticks(s, 5);
  seeding(s.db).run("update agent set status = 'stopped' where id = ?", [id]);
  await ticks(s, 30);
  expect(toldIn(s)).toEqual([]);
});

test("refused agent starts back off immediately from the first refusal (15 s -> 1 m -> 5 m -> 15 m)", async () => {
  const t = setup();
  const s = t.agentService;
  await t.waiting(MIN);
  const tries = refusing(t.fake.runtime, () => ({}));
  advance(MIN);
  // First refusal runs once; rapid ticks 2 s later are held during the 15 s backoff window.
  await wakeDue(s);
  expect(tries()).toBe(1);
  advance(2000);
  await wakeDue(s);
  await wakeDue(s);
  expect(tries()).toBe(1);
  // Past 15 s, one retry runs.
  advance(15_000);
  await wakeDue(s);
  expect(tries()).toBe(2);
});

test("scoped refusals (isolated_unavailable, previous_work_unconfirmed) notify per agent without runtime-wide block or dedup", async () => {
  for (const reason of [
    "isolated_unavailable",
    "previous_work_unconfirmed",
  ] as const) {
    const t = setup();
    const s = t.agentService;
    const blockedA = await t.waiting(10 * MIN);
    const blockedB = await t.waiting(10 * MIN);
    const healthy = await t.waiting(10 * MIN);
    named(s, blockedA, "Alpha");
    named(s, blockedB, "Beta");
    named(s, healthy, "Gamma");
    const baseStart = t.fake.runtime.start.bind(t.fake.runtime);
    const baseSend = t.fake.runtime.send.bind(t.fake.runtime);
    const ranAgents: string[] = [];
    const refuseScoped = (agentId: string) => {
      if (agentId === blockedA || agentId === blockedB) {
        throw new PrePromptCancelled("SECRET_RAW_SCOPED_DETAIL", { reason });
      }
    };
    t.fake.runtime.start = async (agent, message) => {
      refuseScoped(agent.id);
      ranAgents.push(agent.id);
      return await baseStart(agent, message);
    };
    t.fake.runtime.send = async (agent, ref, message) => {
      refuseScoped(agent.id);
      ranAgents.push(agent.id);
      return await baseSend(agent, ref, message);
    };
    advance(10 * MIN);
    await ticks(s, 12);
    // Scoped refusals never set a runtime-wide block and never stop a sibling agent on the same runtime.
    expect(runtimeBlocksOf(s.db).fake ?? null).toBeNull();
    expect(ranAgents).toContain(healthy);
    expect(readCannotRun(s.db, blockedA)?.kind).toBe("agent");
    expect(readCannotRun(s.db, blockedB)?.kind).toBe("agent");
    const notices = toldIn(s);
    expect(notices).toHaveLength(2);
    expect(
      notices.some((n) => n.startsWith("“Alpha” can’t run right now."))
    ).toBe(true);
    expect(
      notices.some((n) => n.startsWith("“Beta” can’t run right now."))
    ).toBe(true);
    expect(notices.some((n) => n.includes("Your agents on"))).toBe(false);
    expect(notices.some((n) => n.includes("SECRET_RAW_SCOPED_DETAIL"))).toBe(
      false
    );
  }
});
