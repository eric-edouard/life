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
} from "../test-support/test-desk";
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

/** His `hand_over` as the desk applies it (`applyAgentChanges`): the change and its `agent_change` row, in one transaction. */
function move(desk: AgentService, c: Omit<AgentChange, "action">, ask: string) {
  return desk.db.transaction(() => {
    const r = recordReassignmentOrRuntimeSwitch(
      desk,
      ask,
      { action: "hand_over", ...c },
      {}
    );
    seeding(desk.db).run(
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

/** Ends `id`'s open turn on `rt` deterministically (as `test-desk.ts`'s `end` does for `fake`). */
async function endOn(
  desk: AgentService,
  rt: ReturnType<typeof fakeRuntime>,
  id: string
) {
  const s = rt.sessions.get(agentOf(desk.db, id)?.session ?? "");
  if (s) {
    s.running = false;
  }
  await settleAgentTurn(desk, openTurn(desk.db, id)?.id ?? 0, { ok: true });
}

/** Runs a runtime switch for `id` to `to` through its commit, optionally writing `notes` just before it. */
async function commitRuntimeSwitch(
  desk: AgentService,
  id: string,
  to: string,
  ask: string,
  notes?: string
) {
  if (notes) {
    writeNotes(desk, on(desk, id), notes);
  }
  expect(move(desk, { agent: id, runtime: to }, ask)).toEqual({ id });
  await advanceReassignmentsAndRuntimeSwitches(desk);
}

/** A desk with `fake` and `other` runtimes, and an agent holding a matter, waiting after its first turn. */
async function holding() {
  const t = setup();
  t.desk.embedder = null;
  const other = fakeRuntime();
  t.desk.runtimes.other = other.runtime;
  const old = register(t.desk, {
    brief: "Test brief: the boiler",
    folder: t.dir,
    matter: "matter_00000000a078",
    runtime: "fake",
  });
  await wakeDue(t.desk);
  await setWait(t.desk, on(t.desk, old), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(DAY),
  });
  await t.end(old);
  return { ...t, old, other };
}

test("switching A -> B -> A resumes A's prior idle session with fresh NOTES.md on an isOwn agent", async () => {
  const { desk, dir, fake } = setup();
  desk.embedder = null;
  const other = fakeRuntime();
  desk.runtimes.other = other.runtime;
  const id = register(desk, {
    brief: "Test brief: own subject",
    folder: dir,
    runtime: "fake",
  });
  await wakeDue(desk);
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "waiting",
    until: ahead(DAY),
  });
  await endOn(desk, fake, id);
  const first = agentOf(desk.db, id);
  expect(first?.session).toBeTruthy();

  // Switch fake -> other (no prior session on other: starts fresh).
  await commitRuntimeSwitch(desk, id, "other", "ask_to_other");
  expect(agentOf(desk.db, id)).toMatchObject({
    runtime: "other",
    session: null,
  });
  // The old runtime's kept process for that session is closed at the commit, not left warm.
  expect(fake.stopped).toEqual([String(first?.session)]);
  await wakeDue(desk);
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(desk, other, id);
  const otherSession = agentOf(desk.db, id)?.session;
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
    desk,
    id,
    "fake",
    "ask_back_to_fake",
    "Test notes: latest handoff from other"
  );
  // Notes written before both: the parked session's last word is the later watermark.
  const notes = resolveNotesPath(on(desk, id).notes_path) ?? "";
  utimesSync(notes, new Date(ago(5)), new Date(ago(5)));
  expect(agentOf(desk.db, id)).toMatchObject({
    link: first?.link,
    runtime: "fake",
    session: first?.session,
  });
  expect(
    desk.db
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

  await wakeDue(desk);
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
    const { desk, fake, old, other } = await holding();
    const firstSession = agentOf(desk.db, old)?.session ?? "";
    await commitRuntimeSwitch(desk, old, "other", `ask_1_${state}`);
    await wakeDue(desk);
    await setWait(desk, on(desk, old), {
      events: [ANA],
      reason: "waiting on other",
      until: ahead(DAY),
    });
    await endOn(desk, other, old);

    if (state === "gone") {
      fake.sessions.delete(firstSession);
    } else {
      fake.sessions.set(firstSession, { running: true });
    }

    await commitRuntimeSwitch(desk, old, "fake", `ask_2_${state}`);
    expect(agentOf(desk.db, old)).toMatchObject({
      runtime: "fake",
      session: null,
    });
    await wakeDue(desk);
    const freshSession = agentOf(desk.db, old)?.session;
    expect(freshSession).toBeTruthy();
    expect(freshSession).not.toBe(firstSession);
  }
);

test("a switch whose reopened session fails to resume starts fresh; only a fresh one failing rolls back, the old session kept", async () => {
  const { desk, fake, old, other } = await holding();
  const firstSession = agentOf(desk.db, old)?.session ?? "";
  advance(MIN);
  await commitRuntimeSwitch(desk, old, "other", "ask_to_other");
  await wakeDue(desk);
  const otherSession = agentOf(desk.db, old)?.session ?? "";
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(desk, other, old);

  // Switch back to fake, reopening firstSession, whose resume fails: the switch goes on with a fresh session.
  await commitRuntimeSwitch(desk, old, "fake", "ask_back_fail");
  expect(agentOf(desk.db, old)?.session).toBe(firstSession);
  fake.isFailing = true;
  await wakeDue(desk);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)).toMatchObject({
    runtime: "fake",
    session: null,
  });
  expect(parkedSessionOf(desk.db, old, "fake")).toBeNull();
  // The failed resume is not the move's latest turn: the switch waits for the fresh one, never rolled back on it.
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)?.runtime).toBe("fake");

  // The fresh one fails too (after the failed turn's retry gap): the switch rolls back to other's session.
  advance(6 * MIN);
  await wakeDue(desk);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)).toMatchObject({
    runtime: "other",
    session: otherSession,
  });
  expect(
    desk.db
      .query<{ ref: string; why_ended: string | null }, [string]>(
        "select ref, why_ended from session where agent_id = ? and runtime = 'fake' order by rowid limit 1"
      )
      .get(old)
  ).toEqual({ ref: firstSession, why_ended: "resume failed" });

  // Once fake runs again, a switch back starts fresh there and is done when its turn begins.
  fake.isFailing = false;
  await commitRuntimeSwitch(desk, old, "fake", "ask_back_ok");
  // After the failed turns' retry gap.
  advance(HOUR);
  await wakeDue(desk);
  const fresh = agentOf(desk.db, old)?.session;
  expect(fresh).toBeTruthy();
  expect(fresh).not.toBe(firstSession);
});

test("a switch whose reopened session fails to resume goes on fresh and is done when the fresh turn begins", async () => {
  const { desk, fake, old, other } = await holding();
  const firstSession = agentOf(desk.db, old)?.session ?? "";
  advance(MIN);
  await commitRuntimeSwitch(desk, old, "other", "ask_to_other");
  await wakeDue(desk);
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(desk, other, old);
  await commitRuntimeSwitch(desk, old, "fake", "ask_back");
  fake.isFailing = true;
  await wakeDue(desk);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  expect(agentOf(desk.db, old)).toMatchObject({
    runtime: "fake",
    session: null,
  });

  fake.isFailing = false;
  advance(6 * MIN);
  await wakeDue(desk);
  await advanceReassignmentsAndRuntimeSwitches(desk);
  const fresh = agentOf(desk.db, old)?.session;
  expect(agentOf(desk.db, old)?.runtime).toBe("fake");
  expect(fresh).toBeTruthy();
  expect(fresh).not.toBe(firstSession);
  expect(
    desk.db
      .query<{ failed: string | null }, [string]>(
        "select failed from move where ask = ?"
      )
      .get("ask_back")
  ).toEqual({ failed: null });
});

test("a parked session comes back with the model and effort it ran on, and only within a day of its end", async () => {
  const { desk, old, other } = await holding();
  seeding(desk.db).run(
    "update agent set model = 'made-up-model', effort = 'high' where id = ?",
    [old]
  );
  const firstSession = agentOf(desk.db, old)?.session ?? "";
  await commitRuntimeSwitch(desk, old, "other", "ask_to_other");
  expect(agentOf(desk.db, old)).toMatchObject({ effort: null, model: null });
  expect(parkedSessionOf(desk.db, old, "fake")).toEqual({
    effort: "high",
    link: expect.any(String),
    model: "made-up-model",
    ref: firstSession,
  });
  await wakeDue(desk);
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(desk, other, old);
  // A day and more later, the parked session has gone stale: the switch back starts fresh (within it, see below).
  advance(PARKED_FOR + MIN);
  expect(parkedSessionOf(desk.db, old, "fake")).toBeNull();
  await commitRuntimeSwitch(desk, old, "fake", "ask_back_late");
  expect(agentOf(desk.db, old)).toMatchObject({
    effort: null,
    model: null,
    runtime: "fake",
    session: null,
  });
});

test("a switch back within a day reopens the parked session on the model and effort it ran on", async () => {
  const { desk, old, other } = await holding();
  seeding(desk.db).run(
    "update agent set model = 'made-up-model', effort = 'high' where id = ?",
    [old]
  );
  const firstSession = agentOf(desk.db, old)?.session ?? "";
  await commitRuntimeSwitch(desk, old, "other", "ask_to_other");
  await wakeDue(desk);
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "waiting on other",
    until: ahead(DAY),
  });
  await endOn(desk, other, old);
  await commitRuntimeSwitch(desk, old, "fake", "ask_back");
  expect(agentOf(desk.db, old)).toMatchObject({
    effort: "high",
    model: "made-up-model",
    runtime: "fake",
    session: firstSession,
  });
});

test("switching a matter holder back to its prior idle session forgets the steps it was shown and includes fresh NOTES.md without repeating firstTurnOf", async () => {
  const matter = { id: "matter_00000000a078", steps: [STEP] };
  await withBook([toDo(STEP, "I'll fix the boiler")], matter, async () => {
    const { desk, fake, old, other } = await holding();
    const firstSession = agentOf(desk.db, old)?.session ?? "";
    const asg = on(desk, old);

    await commitRuntimeSwitch(desk, old, "other", "ask_matter_to_other");
    await wakeDue(desk);
    await setWait(desk, asg, {
      events: [ANA],
      reason: "waiting on other",
      until: ahead(DAY),
    });
    await endOn(desk, other, old);
    expect([...handedSteps(desk.db, asg.id)]).toEqual([STEP]);

    await commitRuntimeSwitch(
      desk,
      old,
      "fake",
      "ask_matter_back",
      "Test notes: plumber confirmed Friday"
    );
    expect(agentOf(desk.db, old)?.session).toBe(firstSession);
    expect([...handedSteps(desk.db, asg.id)]).toEqual([]);

    await wakeDue(desk);
    const resumed = fake.said.at(-1);
    expect(resumed?.ref).toBe(firstSession);
    expect(resumed?.message).toContain("Test notes: plumber confirmed Friday");
    expect(resumed?.message).toContain(STEP);
    expect(resumed?.message).toContain("notes above");
    expect(resumed?.message).not.toContain("Your first turn");
  });
});

test("a secondary isOwn assignment waking after move clears still receives NOTES.md when its previous turn ran on another session", async () => {
  const { desk, fake, old, other } = await holding();
  const firstSession = agentOf(desk.db, old)?.session ?? "";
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
  const ownId = openAssignment(desk, old, { openedBy: "owner" });
  const own = assignmentOf(desk.db, ownId);
  if (!own) {
    throw new Error("missing own assignment");
  }
  await setWait(desk, own, {
    events: [ANA],
    reason: "own wait",
    until: ahead(HOUR),
  });

  // Switch to other.
  await commitRuntimeSwitch(desk, old, "other", "ask_sec_to_other");
  await wakeDue(desk);
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "matter wait",
    until: ahead(DAY),
  });
  await endOn(desk, other, old);
  // Own's next turn runs on other's session.
  advance(HOUR + MIN);
  await wakeDue(desk);
  expect(openTurn(desk.db, old)?.assignment_id).toBe(ownId);
  await setWait(desk, own, {
    events: [ANA],
    reason: "own wait",
    until: ahead(2 * DAY),
  });
  await endOn(desk, other, old);
  writeNotes(desk, own, "Test notes: own assignment update from other");

  // Switch back to fake (reusing firstSession): own's last turn ran on other's distinct session.
  await commitRuntimeSwitch(desk, old, "fake", "ask_sec_back");
  expect(agentOf(desk.db, old)?.session).toBe(firstSession);
  await wakeDue(desk);
  await setWait(desk, on(desk, old), {
    events: [ANA],
    reason: "matter done",
    until: ahead(5 * DAY),
  });
  await endOn(desk, fake, old);

  // Now own wakes with move === null, but prevTurn.session !== firstSession.
  // Even if that first wake fails before beginning (`begun_at === null`), its retry must still receive NOTES.md.
  advance(2 * DAY + MIN);
  fake.isFailing = true;
  await wakeDue(desk);
  fake.isFailing = false;
  advance(15 * MIN);
  await wakeDue(desk);
  const ownResumed = fake.said.at(-1);
  expect(ownResumed?.ref).toBe(firstSession);
  expect(ownResumed?.message).toContain(
    "Test notes: own assignment update from other"
  );
  await setWait(desk, own, {
    events: [ANA],
    reason: "own next",
    until: ahead(DAY),
  });
  await endOn(desk, fake, old);

  // Next normal wake on the same session (move === null and prevTurn.session === firstSession) omits NOTES.md.
  advance(DAY + MIN);
  await wakeDue(desk);
  expect(fake.said.at(-1)?.message).not.toContain(
    "Test notes: own assignment update from other"
  );
});
