import { afterEach, expect, setSystemTime, test } from "bun:test";
import { utimesSync } from "node:fs";
import {
  agentOf,
  assignmentOf,
  handedSteps,
  openTurn,
  resolveNotesPath,
} from "../../agent-service-reads/agent-service-read";
import {
  PARKED_FOR,
  parkedSessionOf,
} from "../../agent-service-reads/move-read";
import { clock, DAY, HOUR, iso, MIN } from "../../core/clock";
import type { AgentChange } from "../../records/registered-agent";
import { settleAgentTurn } from "../agent-turns/settle-agent-turn";
import {
  openAssignment,
  register,
  setWait,
  writeNotes,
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
  if (notes) {
    writeNotes(agentService, on(agentService, id), notes);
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
  await setWait(t.agentService, on(t.agentService, old), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(DAY),
  });
  await t.end(old);
  return { ...t, old, other };
}

test("switching A -> B -> A resumes A's prior idle session with fresh NOTES.md on an isOwn agent", async () => {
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
  await setWait(agentService, on(agentService, id), {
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
  // The old runtime's kept process for that session is closed at the commit, not left warm.
  expect(fake.stopped).toEqual([String(first?.session)]);
  await wakeDue(agentService);
  await setWait(agentService, on(agentService, id), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(agentService, other, id);
  const otherSession = agentOf(agentService.db, id)?.session;
  expect(otherSession).toBeTruthy();

  // What the parked fake session last said, and other's session before and after it: the delta starts there.
  const ago = (h: number) => iso(clock().getTime() - h * HOUR);
  fake.exchanges.set(first?.session ?? "", [
    { at: ago(3), kind: "said", text: "Test: fake's last words" },
  ]);
  other.exchanges.set(otherSession ?? "", [
    { at: ago(4), kind: "said", text: "Test: before fake last spoke" },
    { at: ago(2), kind: "said", text: "Test: other booked the plumber" },
  ]);
  // Switch other -> fake: prior fake session is idle, so it is reopened and resumed with fresh NOTES.md.
  await commitRuntimeSwitch(
    agentService,
    id,
    "fake",
    "ask_back_to_fake",
    "Test notes: latest handoff from other"
  );
  // Notes written before both: the parked session's last word is the later watermark.
  const notes = resolveNotesPath(on(agentService, id).notes_path) ?? "";
  utimesSync(notes, new Date(ago(5)), new Date(ago(5)));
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
      .all(id)
  ).toEqual([
    {
      ended_at: null,
      ref: first?.session ?? "",
      runtime: "fake",
      why_ended: null,
    },
    {
      ended_at: expect.any(String),
      ref: otherSession ?? "",
      runtime: "other",
      why_ended: "runtime",
    },
  ]);

  await wakeDue(agentService);
  const resumed = fake.said.at(-1);
  expect(resumed?.ref).toBe(first?.session ?? "");
  expect(resumed?.message).toContain("Test notes: latest handoff from other");
  expect(resumed?.message).toContain("notes above");
  expect(resumed?.message).toContain("Test: other booked the plumber");
  expect(resumed?.message).not.toContain("Test: before fake last spoke");
});

test.each(["gone", "running"] as const)(
  "switching back falls back cleanly to a fresh session when the prior session is %s",
  async (state) => {
    const { agentService, fake, old, other } = await holding();
    const firstSession = agentOf(agentService.db, old)?.session ?? "";
    await commitRuntimeSwitch(agentService, old, "other", `ask_1_${state}`);
    await wakeDue(agentService);
    await setWait(agentService, on(agentService, old), {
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

test("a switch whose reopened session fails to resume starts fresh; only a fresh one failing rolls back, the old session kept", async () => {
  const { agentService, fake, old, other } = await holding();
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  advance(MIN);
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  await wakeDue(agentService);
  const otherSession = agentOf(agentService.db, old)?.session ?? "";
  await setWait(agentService, on(agentService, old), {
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

test("a switch whose reopened session fails to resume goes on fresh and is done when the fresh turn begins", async () => {
  const { agentService, fake, old, other } = await holding();
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  advance(MIN);
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  await wakeDue(agentService);
  await setWait(agentService, on(agentService, old), {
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

test("a parked session comes back with the model and effort it ran on, and only within a day of its end", async () => {
  const { agentService, old, other } = await holding();
  seeding(agentService.db).run(
    "update agent set model = 'made-up-model', effort = 'high' where id = ?",
    [old]
  );
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  expect(agentOf(agentService.db, old)).toMatchObject({
    effort: null,
    model: null,
  });
  expect(parkedSessionOf(agentService.db, old, "fake")).toEqual({
    effort: "high",
    link: expect.any(String),
    model: "made-up-model",
    ref: firstSession,
  });
  await wakeDue(agentService);
  await setWait(agentService, on(agentService, old), {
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
    effort: null,
    model: null,
    runtime: "fake",
    session: null,
  });
});

test("a switch back within a day reopens the parked session on the model and effort it ran on", async () => {
  const { agentService, old, other } = await holding();
  seeding(agentService.db).run(
    "update agent set model = 'made-up-model', effort = 'high' where id = ?",
    [old]
  );
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  await commitRuntimeSwitch(agentService, old, "other", "ask_to_other");
  await wakeDue(agentService);
  await setWait(agentService, on(agentService, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(agentService, other, old);
  await commitRuntimeSwitch(agentService, old, "fake", "ask_back");
  expect(agentOf(agentService.db, old)).toMatchObject({
    effort: "high",
    model: "made-up-model",
    runtime: "fake",
    session: firstSession,
  });
});

test("switching a matter holder back to its prior idle session forgets the steps it was shown and includes fresh NOTES.md without repeating firstTurnOf", async () => {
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
    await setWait(agentService, asg, {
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

test("a secondary isOwn assignment waking after move clears still receives NOTES.md when its previous turn ran on another session", async () => {
  const { agentService, fake, old, other } = await holding();
  const firstSession = agentOf(agentService.db, old)?.session ?? "";
  // Give `other` a distinct session ref sequence from `fake` (real runtimes never share session ids).
  const baseStart = other.runtime.start;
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
  await setWait(agentService, own, {
    events: [ANA],
    reason: "own wait",
    until: ahead(HOUR),
  });

  // Switch to other.
  await commitRuntimeSwitch(agentService, old, "other", "ask_sec_to_other");
  await wakeDue(agentService);
  await setWait(agentService, on(agentService, old), {
    events: [ANA],
    reason: "matter wait",
    until: ahead(DAY),
  });
  await endOn(agentService, other, old);
  // Own's next turn runs on other's session.
  advance(HOUR + MIN);
  await wakeDue(agentService);
  expect(openTurn(agentService.db, old)?.assignment_id).toBe(ownId);
  await setWait(agentService, own, {
    events: [ANA],
    reason: "own wait",
    until: ahead(2 * DAY),
  });
  await endOn(agentService, other, old);
  writeNotes(agentService, own, "Test notes: own assignment update from other");

  // Switch back to fake (reusing firstSession): own's last turn ran on other's distinct session.
  await commitRuntimeSwitch(agentService, old, "fake", "ask_sec_back");
  expect(agentOf(agentService.db, old)?.session).toBe(firstSession);
  await wakeDue(agentService);
  await setWait(agentService, on(agentService, old), {
    events: [ANA],
    reason: "matter done",
    until: ahead(5 * DAY),
  });
  await endOn(agentService, fake, old);

  // Now own wakes with move === null, but prevTurn.session !== firstSession.
  // Even if that first wake fails before beginning (`begun_at === null`), its retry must still receive NOTES.md.
  advance(2 * DAY + MIN);
  fake.isFailing = true;
  await wakeDue(agentService);
  fake.isFailing = false;
  advance(15 * MIN);
  await wakeDue(agentService);
  const ownResumed = fake.said.at(-1);
  expect(ownResumed?.ref).toBe(firstSession);
  expect(ownResumed?.message).toContain(
    "Test notes: own assignment update from other"
  );
  await setWait(agentService, own, {
    events: [ANA],
    reason: "own next",
    until: ahead(DAY),
  });
  await endOn(agentService, fake, old);

  // Next normal wake on the same session (move === null and prevTurn.session === firstSession) omits NOTES.md.
  advance(DAY + MIN);
  await wakeDue(agentService);
  expect(fake.said.at(-1)?.message).not.toContain(
    "Test notes: own assignment update from other"
  );
});
