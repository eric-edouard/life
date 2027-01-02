import { afterEach, expect, test as it, setSystemTime } from "bun:test";

import {
  agentOf,
  assignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import {
  PARKED_FOR,
  parkedSessionOf,
} from "../../agent-service-reads/move-read";
import { handedSteps } from "../../agent-service-reads/turn-event-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import type { AgentChange } from "../../records/registered-agent";
import { settleAgentTurn } from "../agent-turns/settle-agent-turn";
import {
  openAssignment,
  register,
  replaceMatterWorkNotes,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import {
  ANA,
  advance,
  ahead,
  on,
  seeding,
  setup,
  toDo,
  withBook,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import {
  advanceReassignmentsAndRuntimeSwitches,
  recordReassignmentOrRuntimeSwitch,
} from "./agent-moves";

// Lossless runtime switches: reusing an idle prior session on the target runtime, falling back to fresh when gone or
// running, carrying fresh NOTES.md on resumed isOwn wakes, and preserving prior 'runtime' session rows on rollback.

afterEach(() => {
  setSystemTime();
});

const STEP = "obs_00000000a078";

/** His `hand_over` as the agent service applies it (`applyAgentChanges`): the change and its `agent_change` row, in one transaction. */
function move(
  agentService: AgentService,
  c: Omit<AgentChange, "action">,
  ask: string
) {
  return agentService.db.transaction(() => {
    const r = recordReassignmentOrRuntimeSwitch(
      agentService,
      ask,
      { action: "hand_over", ...c },
      {}
    );
    seeding(agentService.db).run(
      "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
      [
        ask,
        "id" in r ? r.id : null,
        "error" in r ? r.error : null,
        clock().toISOString(),
      ]
    );
    return r;
  })();
}

/** Ends `id`'s open turn on `rt` deterministically (as `test-agent-service.ts`'s `end` does for `fake`). */
async function endOn(
  agentService: AgentService,
  rt: ReturnType<typeof fakeRuntime>,
  id: string
) {
  const s = rt.sessions.get(agentOf(agentService.db, id)?.session ?? "");
  if (s) {
    s.running = false;
  }
  await settleAgentTurn(agentService, openTurn(agentService.db, id)?.id ?? 0, {
    ok: true,
  });
}

/** Runs a runtime switch for `id` to `to` through its commit, optionally writing `notes` just before it. */
async function commitRuntimeSwitch(
  agentService: AgentService,
  id: string,
  to: string,
  ask: string,
  notes?: string
) {
  if (typeof notes === "string" && notes !== "") {
    replaceMatterWorkNotes(agentService, on(agentService, id), notes);
  }
  expect(move(agentService, { agent: id, runtime: to }, ask)).toEqual({ id });
  await advanceReassignmentsAndRuntimeSwitches(agentService);
}

/** An agent service with `fake` and `other` runtimes, and an agent holding a matter, waiting after its first turn. */
async function holding() {
  const t = setup();
  t.agentService.embedder = null;
  const other = fakeRuntime();
  t.agentService.runtimes.other = other.runtime;
  const old = register(t.agentService, {
    brief: "Test brief: the boiler",
    folder: t.dir,
    matter: "matter_00000000a078",
    runtime: "fake",
  });
  await wakeDue(t.agentService);
  await setAssignmentWakeConditions(t.agentService, on(t.agentService, old), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(DAY),
  });
  await t.end(old);
  return { ...t, old, other };
}

it("switching A -> B -> A resumes A's prior idle session with fresh NOTES.md on an isOwn agent", async () => {
  const { agentService, dir, fake } = setup();
  agentService.embedder = null;
  const other = fakeRuntime();
  agentService.runtimes.other = other.runtime;
  const id = register(agentService, {
    brief: "Test brief: own subject",
    folder: dir,
    runtime: "fake",
  });
  await wakeDue(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "waiting",
    until: ahead(DAY),
  });
  await endOn(agentService, fake, id);
  const first = agentOf(agentService.db, id);
  expect(first?.session).toBeTruthy();

  // Switch fake -> other (no prior session on other: starts fresh).
  await commitRuntimeSwitch(agentService, id, "other", "ask_to_other");
  expect(agentOf(agentService.db, id)).toMatchObject({
    runtime: "other",
    session: null,
  });
  // The old runtime's session is stopped at the commit.
  expect(fake.stopped).toEqual([String(first?.session)]);
  await wakeDue(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(agentService, other, id);
  const otherSession = agentOf(agentService.db, id)?.session;
  expect(otherSession).toBeTruthy();

  // Switch other -> fake: prior fake session is idle, so it is reopened and resumed.
  await commitRuntimeSwitch(
    agentService,
    id,
    "fake",
    "ask_back_to_fake",
    "Test notes: latest handoff from other"
  );
  expect(agentOf(agentService.db, id)).toMatchObject({
    link: first?.link,
    runtime: "fake",
    session: first?.session,
  });
  expect(
    agentService.db
      .query<
        {
          ended_at: string | null;
          ref: string;
          runtime: string;
          why_ended: string | null;
        },
        [string]
      >(
        "select runtime, ref, ended_at, why_ended from session where agent_id = ? order by rowid"
      )
      .all(id) as unknown
  ).toEqual([
    {
      ended_at: null,
      ref: first?.session ?? "",
      runtime: "fake",
      why_ended: null,
    },
    {
      ended_at: expect.any(String) as unknown,
      ref: otherSession ?? "",
      runtime: "other",
      why_ended: "runtime",
    },
  ]);

  await wakeDue(agentService);
  const resumed = fake.said.at(-1);
  expect(resumed?.ref).toBe(first?.session ?? "");
  expect(resumed?.message).toContain("you now run on");
  expect(resumed?.message).toContain("read `git status` and `git diff` first");
});

it.each(["gone", "running"] as const)(
  "switching back falls back cleanly to a fresh session when the prior session is %s",
  async (state) => {
    const { agentService, fake, old, other } = await holding();
    const firstSession = agentOf(agentService.db, old)?.session ?? "";
    await commitRuntimeSwitch(agentService, old, "other", `ask_1_${state}`);
    await wakeDue(agentService);
    await setAssignmentWakeConditions(agentService, on(agentService, old), {
      events: [ANA],
      reason: "waiting on other",
      until: ahead(DAY),
    });
    await endOn(agentService, other, old);

    if (state === "gone") {
      fake.sessions.delete(firstSession);
    } else {
      fake.sessions.set(firstSession, { running: true });
    }

    await commitRuntimeSwitch(agentService, old, "fake", `ask_2_${state}`);
    expect(agentOf(agentService.db, old)).toMatchObject({
      runtime: "fake",
      session: null,
    });
    await wakeDue(agentService);
    const freshSession = agentOf(agentService.db, old)?.session;
    expect(freshSession).toBeTruthy();
    expect(freshSession).not.toBe(firstSession);
  }
);

it("a switch whose reopened session fails to resume starts fresh; only a fresh one failing rolls back, the old session kept", async () => {
  const { agentService, fake, old, other } = await holding();
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  advance(MIN);
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  await wakeDue(agentService);
  const otherSession = agentOf(agentService.db, old)?.session ?? "";
  await setAssignmentWakeConditions(agentService, on(agentService, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(agentService, other, old);

  // Switch back to fake, reopening firstSession, whose resume fails: the switch goes on with a fresh session.
  await commitRuntimeSwitch(agentService, old, "fake", "ask_back_fail");
  expect(agentOf(agentService.db, old)?.session).toBe(firstSession);
  fake.isFailing = true;
  await wakeDue(agentService);
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  expect(agentOf(agentService.db, old)).toMatchObject({
    runtime: "fake",
    session: null,
  });
  expect(parkedSessionOf(agentService.db, old, "fake")).toBeNull();
  // The failed resume is not the move's latest turn: the switch waits for the fresh one, never rolled back on it.
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  expect(agentOf(agentService.db, old)?.runtime).toBe("fake");

  // The fresh one fails too (after the failed turn's retry gap): the switch rolls back to other's session.
  advance(6 * MIN);
  await wakeDue(agentService);
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  expect(agentOf(agentService.db, old)).toMatchObject({
    runtime: "other",
    session: otherSession,
  });
  expect(
    agentService.db
      .query<{ ref: string; why_ended: string | null }, [string]>(
        "select ref, why_ended from session where agent_id = ? and runtime = 'fake' order by rowid limit 1"
      )
      .get(old)
  ).toEqual({ ref: firstSession, why_ended: "resume failed" });

  // Once fake runs again, a switch back starts fresh there and is done when its turn begins.
  fake.isFailing = false;
  await commitRuntimeSwitch(agentService, old, "fake", "ask_back_ok");
  // After the failed turns' retry gap.
  advance(HOUR);
  await wakeDue(agentService);
  const fresh = agentOf(agentService.db, old)?.session;
  expect(fresh).toBeTruthy();
  expect(fresh).not.toBe(firstSession);
});

it("a switch whose reopened session fails to resume goes on fresh and is done when the fresh turn begins", async () => {
  const { agentService, fake, old, other } = await holding();
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  advance(MIN);
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  await wakeDue(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(agentService, other, old);
  await commitRuntimeSwitch(agentService, old, "fake", "ask_back");
  fake.isFailing = true;
  await wakeDue(agentService);
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  expect(agentOf(agentService.db, old)).toMatchObject({
    runtime: "fake",
    session: null,
  });

  fake.isFailing = false;
  advance(6 * MIN);
  await wakeDue(agentService);
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  const fresh = agentOf(agentService.db, old)?.session;
  expect(agentOf(agentService.db, old)?.runtime).toBe("fake");
  expect(fresh).toBeTruthy();
  expect(fresh).not.toBe(firstSession);
  expect(
    agentService.db
      .query<{ failed: string | null }, [string]>(
        "select failed from move where ask = ?"
      )
      .get("ask_back")
  ).toEqual({ failed: null });
});

it("a parked session comes back with the model and options it ran on, and only within a day of its end", async () => {
  const { agentService, old, other } = await holding();
  seeding(agentService.db).run(
    `update agent set model = 'made-up-model', options = '[{"id":"effort","value":"high"}]' where id = ?`,
    [old]
  );
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  expect(agentOf(agentService.db, old)).toMatchObject({
    model: null,
    options: null,
  });
  expect(parkedSessionOf(agentService.db, old, "fake") as unknown).toEqual({
    link: expect.any(String) as unknown,
    model: "made-up-model",
    options: '[{"id":"effort","value":"high"}]',
    ref: firstSession,
  });
  await wakeDue(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(agentService, other, old);
  // A day and more later, the parked session has gone stale: the switch back starts fresh (within it, see below).
  advance(PARKED_FOR + MIN);
  expect(parkedSessionOf(agentService.db, old, "fake")).toBeNull();
  await commitRuntimeSwitch(agentService, old, "fake", "ask_back_late");
  expect(agentOf(agentService.db, old)).toMatchObject({
    model: null,
    options: null,
    runtime: "fake",
    session: null,
  });
});

it("a switch back within a day reopens the parked session on the model and options it ran on", async () => {
  const { agentService, old, other } = await holding();
  seeding(agentService.db).run(
    `update agent set model = 'made-up-model', options = '[{"id":"effort","value":"high"}]' where id = ?`,
    [old]
  );
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  await wakeDue(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(agentService, other, old);
  await commitRuntimeSwitch(agentService, old, "fake", "ask_back");
  expect(agentOf(agentService.db, old)).toMatchObject({
    model: "made-up-model",
    options: '[{"id":"effort","value":"high"}]',
    runtime: "fake",
    session: firstSession,
  });
});

it("switching a matter holder back to its prior idle session forgets the steps it was shown and includes fresh NOTES.md without repeating firstTurnOf", async () => {
  const matter = { id: "matter_00000000a078", steps: [STEP] };
  await withBook([toDo(STEP, "I'll fix the boiler")], matter, async () => {
    const { agentService, fake, old, other } = await holding();
    const firstSession = agentOf(agentService.db, old)?.session ?? "";
    const asg = on(agentService, old);

    await commitRuntimeSwitch(
      agentService,
      old,
      "other",
      "ask_matter_to_other"
    );
    await wakeDue(agentService);
    await setAssignmentWakeConditions(agentService, asg, {
      events: [ANA],
      reason: "waiting on other",
      until: ahead(DAY),
    });
    await endOn(agentService, other, old);
    expect([...handedSteps(agentService.db, asg.id)]).toEqual([STEP]);

    await commitRuntimeSwitch(
      agentService,
      old,
      "fake",
      "ask_matter_back",
      "Test notes: plumber confirmed Friday"
    );
    expect(agentOf(agentService.db, old)?.session).toBe(firstSession);
    expect([...handedSteps(agentService.db, asg.id)]).toEqual([]);

    await wakeDue(agentService);
    const resumed = fake.said.at(-1);
    expect(resumed?.ref).toBe(firstSession);
    expect(resumed?.message).toContain("Test notes: plumber confirmed Friday");
    expect(resumed?.message).toContain(STEP);
    expect(resumed?.message).toContain("notes above");
    expect(resumed?.message).not.toContain("Your first turn");
  });
});

it("a secondary isOwn assignment waking after move clears still receives NOTES.md when its previous turn ran on another session", async () => {
  const { agentService, fake, old, other } = await holding();
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  // Give `other` a distinct session ref sequence from `fake` (real runtimes never share session ids).
  const baseStart = other.runtime.start.bind(other.runtime);
  other.runtime.start = async (agent, brief) => {
    const started = await baseStart(agent, brief);
    const ref = `other-${started.ref}`;
    const state = other.sessions.get(started.ref);
    if (state) {
      other.sessions.delete(started.ref);
      other.sessions.set(ref, state);
    }
    return { ...started, link: `other://${ref}`, ref };
  };
  const ownId = openAssignment(agentService, old, { openedBy: "owner" });
  const own = assignmentOf(agentService.db, ownId);
  if (!own) {
    throw new Error("missing own assignment");
  }
  await setAssignmentWakeConditions(agentService, own, {
    events: [ANA],
    reason: "own wait",
    until: ahead(HOUR),
  });

  // Switch to other.
  await commitRuntimeSwitch(agentService, old, "other", "ask_sec_to_other");
  await wakeDue(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, old), {
    events: [ANA],
    reason: "matter wait",
    until: ahead(DAY),
  });
  await endOn(agentService, other, old);
  // Own's next turn runs on other's session.
  advance(HOUR + MIN);
  await wakeDue(agentService);
  expect(openTurn(agentService.db, old)?.assignment_id).toBe(ownId);
  await setAssignmentWakeConditions(agentService, own, {
    events: [ANA],
    reason: "own wait",
    until: ahead(2 * DAY),
  });
  await endOn(agentService, other, old);
  replaceMatterWorkNotes(
    agentService,
    own,
    "Test notes: own assignment update from other"
  );

  // Switch back to fake (reusing firstSession): own's last turn ran on other's distinct session.
  await commitRuntimeSwitch(agentService, old, "fake", "ask_sec_back");
  expect(agentOf(agentService.db, old)?.session).toBe(firstSession);
  await wakeDue(agentService);
  await setAssignmentWakeConditions(agentService, on(agentService, old), {
    events: [ANA],
    reason: "matter done",
    until: ahead(5 * DAY),
  });
  await endOn(agentService, fake, old);

  // Now own wakes with move === null, never borrowing the matter's firstSession.
  // Even if that first wake fails before beginning (`begun_at === null`), its retry still receives NOTES.md.
  advance(2 * DAY + MIN);
  fake.isFailing = true;
  await wakeDue(agentService);
  fake.isFailing = false;
  advance(15 * MIN);
  await wakeDue(agentService);
  const ownResumed = fake.said.at(-1);
  expect(ownResumed?.ref).toBeTruthy();
  expect(ownResumed?.ref).not.toBe(firstSession);
  await setAssignmentWakeConditions(agentService, own, {
    events: [ANA],
    reason: "own next",
    until: ahead(DAY),
  });
  await endOn(agentService, fake, old);

  // Next normal wake on the same session omits NOTES.md and resumes own's session.
  advance(DAY + MIN);
  await wakeDue(agentService);
  expect(fake.said.at(-1)?.ref).toBe(ownResumed?.ref);
  expect(fake.said.at(-1)?.message).not.toContain(
    "Test notes: own assignment update from other"
  );
});
